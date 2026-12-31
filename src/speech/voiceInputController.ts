/**
 * 6-phase `VoiceInputController` FSM:
 *   idle -> preparing -> recording -> transcribing -> post-processing -> idle (or error)
 *
 * Non-negotiable invariants:
 *  1. Permission-first WS open: `requestPermission()` MUST resolve `{ granted: true }`
 *     BEFORE `openStream()` / `/ws/speech` is ever called. Denied permission NEVER opens WS.
 *  2. Draft-only insertion: transcripts are ALWAYS committed via `commitDraft(...)` and NEVER auto-send.
 *  3. Cancellation immediately aborts active WS & capture without inserting partial/final text.
 */

import {
  SpeechClientError,
  type SpeechFallbackSuggestion,
  type SpeechProviderId,
  type SpeechStreamHandle,
} from './speechWsClient';

export type VoiceInputPhase =
  | 'idle'
  | 'preparing'
  | 'recording'
  | 'transcribing'
  | 'post-processing'
  | 'error';

export type VoiceInputErrorCode =
  | 'microphone-blocked'
  | 'microphone-missing'
  | 'draft-unavailable'
  | 'already-recording'
  | 'unavailable'
  | 'start-failed'
  | 'finish-failed'
  | 'transcription-failed'
  | 'no-speech'
  | 'microphone-failed'
  | 'microphone-disconnected';

export interface VoiceInputState {
  readonly phase: VoiceInputPhase;
  readonly error: string | null;
  readonly errorAction: 'retry' | 'settings' | null;
  readonly errorCode?: VoiceInputErrorCode;
  readonly partialText: string;
  readonly provider?: string;
  readonly model?: string;
  readonly fallbackSuggestion?: SpeechFallbackSuggestion | null;
}

export interface VoiceDraftSnapshot {
  readonly ownerKey: string;
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
}

export interface VoiceInputControllerDependencies {
  readonly requestPermission: (signal: AbortSignal) => Promise<{
    readonly granted: boolean;
    readonly canAskAgain: boolean;
    readonly errorName?: string;
  }>;
  readonly startCapture: () => void;
  readonly stopCapture: () => Promise<void>;
  readonly cancelCapture: () => void;
  readonly openStream: (params: {
    readonly sessionId: string;
    readonly provider?: SpeechProviderId;
    readonly signal?: AbortSignal;
    readonly onPartial: (text: string) => void;
    readonly onError: (err: {
      code: string;
      message: string;
      fallbackSuggestion?: SpeechFallbackSuggestion;
    }) => void;
  }) => Promise<SpeechStreamHandle>;
  readonly getProvider?: () => SpeechProviderId | undefined;
  readonly postProcess?: (
    transcript: string,
    signal: AbortSignal,
  ) => Promise<string>;
  readonly readDraft: () => VoiceDraftSnapshot | null;
  readonly commitDraft: (text: string, selection: VoiceDraftSnapshot['selection']) => void;
  readonly onDraftCommitted?: () => void;
  readonly onStateChange: (state: VoiceInputState) => void;
}

export const IDLE_VOICE_STATE: VoiceInputState = {
  phase: 'idle',
  error: null,
  errorAction: null,
  partialText: '',
};

export function voiceInputBlocksSubmission(state: VoiceInputState): boolean {
  return (
    state.phase === 'preparing' ||
    state.phase === 'recording' ||
    state.phase === 'transcribing' ||
    state.phase === 'post-processing'
  );
}

/** Merges a transcript into a captured draft snapshot without clobbering concurrent edits. */
export function resolveTranscriptCommit(
  captured: VoiceDraftSnapshot,
  current: VoiceDraftSnapshot | null,
  transcript: string,
): { readonly kind: 'commit'; readonly text: string; readonly selection: { readonly start: number; readonly end: number } } | { readonly kind: 'stale' | 'empty' } {
  if (!current || current.ownerKey !== captured.ownerKey) {
    return { kind: 'stale' };
  }
  const clean = transcript.trim();
  if (!clean) return { kind: 'empty' };

  const baseText = current.text;
  const unchanged = baseText === captured.text;
  const start = unchanged ? Math.max(0, Math.min(captured.selection.start, baseText.length)) : baseText.length;
  const end = unchanged ? Math.max(start, Math.min(captured.selection.end, baseText.length)) : baseText.length;
  const before = baseText.slice(0, start);
  const after = baseText.slice(end);
  const needsLeftSpace = before.length > 0 && !/\s$/.test(before);
  const needsRightSpace = after.length > 0 && !/^\s/.test(after);
  const inserted = `${needsLeftSpace ? ' ' : ''}${clean}${needsRightSpace ? ' ' : ''}`;
  const nextText = `${before}${inserted}${after}`;
  const caret = before.length + inserted.length;
  return {
    kind: 'commit',
    text: nextText,
    selection: { start: caret, end: caret },
  };
}

const MAX_RETRY_BUFFER_BYTES = 16 * 1024 * 1024; // 16 MiB cap for ask-once cloud fallback retry

export class VoiceInputController {
  private readonly deps: VoiceInputControllerDependencies;
  private state: VoiceInputState = IDLE_VOICE_STATE;
  private stream: SpeechStreamHandle | null = null;
  private abortController: AbortController | null = null;
  private capturedDraft: VoiceDraftSnapshot | null = null;
  private recordedChunks: Int16Array[] = [];
  private recordedBytes = 0;
  private generation = 0;

  constructor(deps: VoiceInputControllerDependencies) {
    this.deps = deps;
  }

  getState(): VoiceInputState {
    return this.state;
  }

  getLastRecordedChunks(): ReadonlyArray<Int16Array> {
    return this.recordedChunks;
  }

  clearRecordedChunks(): void {
    this.recordedChunks = [];
    this.recordedBytes = 0;
  }

  setTranscribingForFallback(provider: SpeechProviderId): void {
    this.setState({
      phase: 'transcribing',
      error: null,
      errorAction: null,
      partialText: '',
      provider,
      fallbackSuggestion: null,
    });
  }

  commitExternalTranscript(transcript: string): void {
    const currentDraft = this.deps.readDraft();
    const baseDraft = this.capturedDraft ?? currentDraft;
    if (baseDraft && currentDraft) {
      const resolved = resolveTranscriptCommit(baseDraft, currentDraft, transcript);
      if (resolved.kind === 'commit') {
        this.deps.commitDraft(resolved.text, resolved.selection);
        this.deps.onDraftCommitted?.();
      }
    }
    this.capturedDraft = null;
    this.clearRecordedChunks();
    this.setState(IDLE_VOICE_STATE);
  }

  private setState(next: VoiceInputState): void {
    this.state = next;
    this.deps.onStateChange(next);
  }

  sendPcmChunk(chunk: Int16Array): void {
    if (this.state.phase !== 'recording' || !this.stream) return;
    if (this.recordedBytes + chunk.byteLength <= MAX_RETRY_BUFFER_BYTES) {
      this.recordedChunks.push(chunk.slice());
      this.recordedBytes += chunk.byteLength;
    }
    this.stream.sendPcm(chunk);
  }

  async start(): Promise<void> {
    if (this.state.phase !== 'idle' && this.state.phase !== 'error') {
      return;
    }
    this.clearRecordedChunks();

    const draft = this.deps.readDraft();
    if (!draft) {
      this.setState({
        phase: 'error',
        error: 'No editable text field is active for dictation.',
        errorAction: null,
        errorCode: 'draft-unavailable',
        partialText: '',
      });
      return;
    }

    const gen = ++this.generation;
    const ac = new AbortController();
    this.abortController = ac;
    this.capturedDraft = draft;
    this.setState({
      phase: 'preparing',
      error: null,
      errorAction: null,
      partialText: '',
    });

    // STRICT INVARIANT: Request microphone permission FIRST before opening `/ws/speech`.
    let perm: { granted: boolean; canAskAgain: boolean; errorName?: string };
    try {
      perm = await this.deps.requestPermission(ac.signal);
    } catch (err) {
      if (gen !== this.generation || ac.signal.aborted) return;
      const errName = (err as { name?: string })?.name;
      const isDenied = errName === 'NotAllowedError' || errName === 'PermissionDeniedError';
      const isMissing = errName === 'NotFoundError' || errName === 'DevicesNotFoundError';
      this.deps.cancelCapture();
      this.setState({
        phase: 'error',
        error: isDenied
          ? 'Microphone access is required for voice input. Allow access in your browser settings.'
          : isMissing
            ? 'No microphone device was detected.'
            : err instanceof Error
              ? err.message
              : 'Unable to access microphone.',
        errorAction: isDenied ? 'settings' : 'retry',
        errorCode: isDenied ? 'microphone-blocked' : isMissing ? 'microphone-missing' : 'start-failed',
        partialText: '',
      });
      return;
    }

    if (gen !== this.generation || ac.signal.aborted) {
      this.deps.cancelCapture();
      return;
    }

    if (!perm.granted) {
      const isMissing = perm.errorName === 'NotFoundError';
      this.deps.cancelCapture();
      this.setState({
        phase: 'error',
        error: isMissing
          ? 'No microphone device was detected.'
          : 'Microphone permission was denied. Enable access and try again.',
        errorAction: perm.canAskAgain ? 'retry' : 'settings',
        errorCode: isMissing ? 'microphone-missing' : 'microphone-blocked',
        partialText: '',
      });
      return;
    }

    // Permission succeeded — NOW open `/ws/speech`.
    const sessionId = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const provider = this.deps.getProvider?.();
    let streamHandle: SpeechStreamHandle;
    try {
      streamHandle = await this.deps.openStream({
        sessionId,
        provider,
        signal: ac.signal,
        onPartial: (partialText) => {
          if (gen !== this.generation || this.state.phase !== 'recording') return;
          this.setState({ ...this.state, partialText });
        },
        onError: (err) => {
          if (gen !== this.generation) return;
          this.reportFailure(
            'transcription-failed',
            err.message,
            'retry',
            err.fallbackSuggestion,
          );
        },
      });
    } catch (err) {
      if (gen !== this.generation || ac.signal.aborted) return;
      this.deps.cancelCapture();
      const suggestion =
        err instanceof SpeechClientError ? err.fallbackSuggestion ?? null : null;
      this.setState({
        phase: 'error',
        error: err instanceof Error ? err.message : 'Unable to connect to speech transcription service.',
        errorAction: 'retry',
        errorCode: 'start-failed',
        partialText: '',
        fallbackSuggestion: suggestion,
      });
      return;
    }

    if (gen !== this.generation || ac.signal.aborted) {
      streamHandle.cancel();
      this.deps.cancelCapture();
      return;
    }

    this.stream = streamHandle;
    this.deps.startCapture();
    this.setState({
      phase: 'recording',
      error: null,
      errorAction: null,
      partialText: '',
      provider,
    });
  }

  async stop(): Promise<void> {
    if (this.state.phase === 'preparing') {
      this.cancel();
      return;
    }
    if (this.state.phase !== 'recording') return;
    const gen = this.generation;
    const stream = this.stream;
    const captured = this.capturedDraft;
    const ac = this.abortController;

    this.setState({
      ...this.state,
      phase: 'transcribing',
      error: null,
      errorAction: null,
    });

    try {
      await this.deps.stopCapture();
    } catch {
      // Proceed to finalize stream even if capture stop timed out.
    }

    if (gen !== this.generation || ac?.signal.aborted) {
      stream?.cancel();
      return;
    }

    if (!stream || !captured) {
      this.setState(IDLE_VOICE_STATE);
      return;
    }

    let finalResult: { text: string; rawText: string; provider: string; model: string; durationMs: number };
    try {
      finalResult = await stream.stop();
    } catch (err) {
      if (gen !== this.generation || ac?.signal.aborted) return;
      this.stream = null;
      this.abortController = null;
      const suggestion =
        err instanceof SpeechClientError ? err.fallbackSuggestion ?? null : null;
      if (!suggestion) {
        this.capturedDraft = null;
        this.clearRecordedChunks();
      }
      this.setState({
        phase: 'error',
        error: err instanceof Error ? err.message : 'Transcription failed.',
        errorAction: 'retry',
        errorCode: 'transcription-failed',
        partialText: '',
        fallbackSuggestion: suggestion,
      });
      return;
    }

    this.stream = null;
    if (gen !== this.generation || ac?.signal.aborted) return;

    let finalText = finalResult.text.trim();
    if (!finalText) {
      this.capturedDraft = null;
      this.abortController = null;
      this.setState({
        phase: 'error',
        error: 'No speech detected in recording.',
        errorAction: 'retry',
        errorCode: 'no-speech',
        partialText: '',
      });
      return;
    }

    if (this.deps.postProcess && ac) {
      this.setState({
        phase: 'post-processing',
        error: null,
        errorAction: null,
        partialText: finalText,
        provider: finalResult.provider,
        model: finalResult.model,
      });
      try {
        const cleaned = await this.deps.postProcess(finalText, ac.signal);
        if (cleaned && cleaned.trim()) {
          finalText = cleaned.trim();
        }
      } catch {
        // Gracefully fall back to un-cleaned transcript.
      }
      if (gen !== this.generation || ac.signal.aborted) return;
    }

    // Draft-only commit — NEVER auto-send!
    const currentDraft = this.deps.readDraft();
    const resolved = resolveTranscriptCommit(captured, currentDraft, finalText);
    if (resolved.kind === 'commit') {
      this.deps.commitDraft(resolved.text, resolved.selection);
      this.deps.onDraftCommitted?.();
    }
    this.capturedDraft = null;
    this.abortController = null;
    this.clearRecordedChunks();
    this.setState(IDLE_VOICE_STATE);
  }

  cancel(): void {
    this.generation += 1;
    const ac = this.abortController;
    this.abortController = null;
    ac?.abort();
    this.stream?.cancel();
    this.stream = null;
    this.deps.cancelCapture();
    this.capturedDraft = null;
    this.clearRecordedChunks();
    this.setState(IDLE_VOICE_STATE);
  }

  reportFailure(
    code: VoiceInputErrorCode,
    message: string,
    action: 'retry' | 'settings' | null = 'retry',
    fallbackSuggestion?: SpeechFallbackSuggestion | null,
  ): void {
    this.generation += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.stream?.cancel();
    this.stream = null;
    this.deps.cancelCapture();
    if (!fallbackSuggestion) {
      this.capturedDraft = null;
      this.clearRecordedChunks();
    }
    this.setState({
      phase: 'error',
      error: message,
      errorAction: action,
      errorCode: code,
      partialText: '',
      fallbackSuggestion: fallbackSuggestion ?? null,
    });
  }
}
