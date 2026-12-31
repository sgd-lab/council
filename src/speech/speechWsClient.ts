/**
 * Shared wire contract client for Council Speech (Local On-Device + Cloud BYOK):
 *  - `GET /api/speech/providers`
 *  - `GET /api/speech/status`
 *  - `PUT /api/speech/settings`
 *  - `POST /api/speech/models/download`
 *  - `POST /api/speech/models/cancel`
 *  - `DELETE /api/speech/models/:modelId`
 *  - `GET /api/speech/models/events` (SSE live download progress)
 *  - `POST /api/speech/transcribe`
 *  - `POST /api/speech/transcribe-file` (multipart audio upload)
 *  - `WS /ws/speech` (`start`, binary `Int16Array` PCM s16le @ 16 kHz, `stop`, `cancel`)
 */

import { appendAuthTokenToUrl, withAuthFetchInit } from '../council/apiAuth';

export type LocalSpeechProviderId = 'local-tinyasr' | 'local-cohere-nano';
export type CloudSpeechProviderId = 'openai' | 'xai' | 'openrouter' | 'elevenlabs';
export type SpeechProviderId = LocalSpeechProviderId | CloudSpeechProviderId;
export type OpenAiSpeechModel = 'gpt-transcribe' | 'whisper-1';

export const LOCAL_SPEECH_PROVIDER_IDS: ReadonlyArray<LocalSpeechProviderId> = [
  'local-tinyasr',
  'local-cohere-nano',
];

export const CLOUD_SPEECH_PROVIDER_IDS: ReadonlyArray<CloudSpeechProviderId> = [
  'openai',
  'xai',
  'openrouter',
  'elevenlabs',
];

export function isLocalSpeechProviderId(value: unknown): value is LocalSpeechProviderId {
  return value === 'local-tinyasr' || value === 'local-cohere-nano';
}

export function isSpeechProviderId(value: unknown): value is SpeechProviderId {
  return (
    value === 'local-tinyasr' ||
    value === 'local-cohere-nano' ||
    value === 'openai' ||
    value === 'xai' ||
    value === 'openrouter' ||
    value === 'elevenlabs'
  );
}

export type SpeechModelDownloadPhase =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'error'
  | 'cancelled';

export interface SpeechModelDownloadState {
  readonly modelId: LocalSpeechProviderId;
  readonly packId?: string;
  readonly phase: SpeechModelDownloadPhase;
  readonly bytesDownloaded: number;
  readonly totalBytes: number;
  readonly percent: number;
  readonly currentFile: string;
  readonly message: string;
  readonly error?: string;
  readonly updatedAt: number;
}

export type CloudFallbackMode = 'ask' | 'allow' | 'never';

export interface SpeechFallbackSuggestion {
  readonly failedProvider: SpeechProviderId;
  readonly suggestedProvider: SpeechProviderId;
  readonly suggestedLabel: string;
  readonly suggestedKind: 'local' | 'cloud';
  readonly requiresConsent: boolean;
}

export class SpeechClientError extends Error {
  readonly code?: string;
  readonly provider?: string;
  readonly retryable?: boolean;
  readonly fallbackSuggestion?: SpeechFallbackSuggestion;

  constructor(input: {
    message: string;
    code?: string;
    provider?: string;
    retryable?: boolean;
    fallbackSuggestion?: SpeechFallbackSuggestion;
  }) {
    super(input.message);
    this.name = 'SpeechClientError';
    this.code = input.code;
    this.provider = input.provider;
    this.retryable = input.retryable;
    this.fallbackSuggestion = input.fallbackSuggestion;
  }
}

export interface SpeechSettingsConfig {
  readonly defaultProviderId: SpeechProviderId | null;
  readonly defaultLanguage: string;
  readonly tinyAsrPackId: string;
  readonly openaiModel: OpenAiSpeechModel;
  readonly removeFillers: boolean;
  readonly postProcess: boolean;
  readonly cohereTranscriptMode: 'clean' | 'verbatim';
  readonly localFallbackEnabled: boolean;
  readonly cloudFallbackMode: CloudFallbackMode;
}

export interface SpeechProviderInfo {
  readonly id: SpeechProviderId;
  readonly kind: 'local' | 'cloud';
  readonly model: string;
  readonly label: string;
  readonly configured: boolean;
  readonly installed?: boolean;
  readonly installedBytes?: number;
  readonly activePackId?: string;
  readonly installedPacks?: ReadonlyArray<string>;
  readonly zdr?: boolean;
  readonly supportsStreaming: boolean;
  readonly supportsWordStreaming?: boolean;
  readonly supportsFileUpload?: boolean;
  readonly sizeLabel?: string;
  readonly languagesCount?: number;
  readonly recommendedFor?: string;
  readonly downloadState?: SpeechModelDownloadState;
}

export interface TinyAsrPackInfo {
  readonly id: string;
  readonly label: string;
  readonly languages: ReadonlyArray<string>;
  readonly languageNames: ReadonlyArray<string>;
  readonly sizeMb: number;
  readonly featured?: boolean;
  readonly installed: boolean;
}

export interface LocalSpeechModelCatalogEntry {
  readonly id: LocalSpeechProviderId;
  readonly name: string;
  readonly shortName: string;
  readonly vendor: string;
  readonly tagline: string;
  readonly description: string;
  readonly recommendedFor: string;
  readonly parametersLabel: string;
  readonly sizeLabel: string;
  readonly approxBytes: number;
  readonly languagesCount: number;
  readonly supportsWordStreaming: boolean;
  readonly supportsFileUpload: boolean;
  readonly license: string;
  readonly repoUrl: string;
}

export interface SpeechProvidersResponse {
  readonly providers: ReadonlyArray<SpeechProviderInfo>;
  readonly defaultProviderId: SpeechProviderId | null;
  readonly anyConfigured: boolean;
  readonly settings: SpeechSettingsConfig;
}

export interface SpeechStatusResponse extends SpeechProvidersResponse {
  readonly tinyAsrPacks: ReadonlyArray<TinyAsrPackInfo>;
  readonly cohereLanguages: ReadonlyArray<{ readonly code: string; readonly name: string }>;
  readonly localCatalog: Record<LocalSpeechProviderId, LocalSpeechModelCatalogEntry>;
}

export const SPEECH_WS_PATH = '/ws/speech';

export const DEFAULT_SPEECH_SETTINGS: SpeechSettingsConfig = {
  defaultProviderId: null,
  defaultLanguage: 'en',
  tinyAsrPackId: 'en-ru-uk',
  openaiModel: 'gpt-transcribe',
  removeFillers: true,
  postProcess: false,
  cohereTranscriptMode: 'clean',
  localFallbackEnabled: true,
  cloudFallbackMode: 'ask',
};

export const DEFAULT_SPEECH_PROVIDERS: ReadonlyArray<SpeechProviderInfo> = [
  {
    id: 'local-tinyasr',
    kind: 'local',
    model: 'telegram-tinyasr',
    label: 'Telegram TinyASR · Local 34 MB',
    configured: false,
    installed: false,
    installedBytes: 0,
    activePackId: 'en-ru-uk',
    installedPacks: [],
    supportsStreaming: true,
    supportsWordStreaming: true,
    supportsFileUpload: true,
    sizeLabel: '~34 MB',
    languagesCount: 74,
    recommendedFor: 'Recommended · Runs on every CPU',
  },
  {
    id: 'local-cohere-nano',
    kind: 'local',
    model: 'cohere-transcribe-2.0-nano',
    label: 'Cohere Transcribe 2.0 Nano · Local 450M',
    configured: false,
    installed: false,
    installedBytes: 0,
    supportsStreaming: true,
    supportsWordStreaming: false,
    supportsFileUpload: true,
    sizeLabel: '~370 MB',
    languagesCount: 14,
    recommendedFor: 'Higher Accuracy · Modern Laptop',
  },
  {
    id: 'openai',
    kind: 'cloud',
    model: 'gpt-transcribe',
    label: 'OpenAI · gpt-transcribe',
    configured: false,
    supportsStreaming: true,
    supportsFileUpload: true,
  },
  {
    id: 'xai',
    kind: 'cloud',
    model: 'grok-voice-transcribe-2.0',
    label: 'xAI · grok-voice-transcribe-2.0',
    configured: false,
    supportsStreaming: true,
    supportsFileUpload: true,
  },
  {
    id: 'openrouter',
    kind: 'cloud',
    model: 'openrouter-zdr-transcribe',
    label: 'OpenRouter ZDR',
    configured: false,
    zdr: true,
    supportsStreaming: true,
    supportsFileUpload: true,
  },
  {
    id: 'elevenlabs',
    kind: 'cloud',
    model: 'scribe_v3',
    label: 'ElevenLabs · scribe_v3',
    configured: false,
    supportsStreaming: true,
    supportsFileUpload: true,
  },
];

export type SpeechServerMessage =
  | {
      readonly type: 'ready';
      readonly sessionId: string;
      readonly provider: string;
      readonly model: string;
      readonly fallbackFrom?: SpeechProviderId;
    }
  | { readonly type: 'partial'; readonly sessionId: string; readonly text: string }
  | {
      readonly type: 'final';
      readonly sessionId: string;
      readonly text: string;
      readonly rawText: string;
      readonly provider: string;
      readonly model: string;
      readonly durationMs: number;
      readonly fallbackUsed?: boolean;
      readonly fallbackFrom?: SpeechProviderId;
    }
  | {
      readonly type: 'error';
      readonly sessionId?: string;
      readonly code: string;
      readonly message: string;
      readonly retryable?: boolean;
      readonly fallbackSuggestion?: SpeechFallbackSuggestion;
    };

export interface SpeechStartOptions {
  readonly sessionId: string;
  readonly provider?: SpeechProviderId;
  readonly model?: string;
  readonly language?: string;
  readonly packId?: string;
  readonly removeFillers?: boolean;
  readonly postProcess?: boolean;
  readonly customWords?: ReadonlyArray<string>;
  readonly contextPrompt?: string;
  readonly allowCloudFallback?: boolean;
}

export interface SpeechSocketLike {
  readonly readyState: number;
  binaryType: string;
  send: (data: string | ArrayBuffer | ArrayBufferView) => void;
  close: () => void;
  onopen: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
}

export type SpeechWsFactory = (url: string) => SpeechSocketLike;

export function defaultSpeechWsUrl(): string {
  if (typeof window === 'undefined') return `ws://127.0.0.1:3000${SPEECH_WS_PATH}`;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${SPEECH_WS_PATH}`;
}

export async function fetchSpeechProviders(): Promise<SpeechProvidersResponse> {
  try {
    const res = await fetch('/api/speech/providers', withAuthFetchInit());
    if (!res.ok) {
      return {
        providers: DEFAULT_SPEECH_PROVIDERS,
        defaultProviderId: null,
        anyConfigured: false,
        settings: DEFAULT_SPEECH_SETTINGS,
      };
    }
    const data = (await res.json()) as Partial<SpeechProvidersResponse>;
    if (!Array.isArray(data.providers) || data.providers.length === 0) {
      return {
        providers: DEFAULT_SPEECH_PROVIDERS,
        defaultProviderId: null,
        anyConfigured: false,
        settings: DEFAULT_SPEECH_SETTINGS,
      };
    }
    return {
      providers: data.providers,
      defaultProviderId: data.defaultProviderId ?? null,
      anyConfigured:
        typeof data.anyConfigured === 'boolean'
          ? data.anyConfigured
          : data.providers.some((p) => p.configured),
      settings: data.settings ?? DEFAULT_SPEECH_SETTINGS,
    };
  } catch {
    return {
      providers: DEFAULT_SPEECH_PROVIDERS,
      defaultProviderId: null,
      anyConfigured: false,
      settings: DEFAULT_SPEECH_SETTINGS,
    };
  }
}

export async function fetchSpeechStatus(signal?: AbortSignal): Promise<SpeechStatusResponse> {
  const res = await fetch('/api/speech/status', withAuthFetchInit({ signal }));
  if (!res.ok) {
    throw new Error(`Failed to load speech status (HTTP ${res.status}).`);
  }
  return (await res.json()) as SpeechStatusResponse;
}

export async function updateSpeechSettings(
  patch: Partial<SpeechSettingsConfig>,
): Promise<{ settings: SpeechSettingsConfig; status: SpeechStatusResponse }> {
  const res = await fetch(
    '/api/speech/settings',
    withAuthFetchInit({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Failed to save speech settings (HTTP ${res.status}).`);
  }
  return (await res.json()) as { settings: SpeechSettingsConfig; status: SpeechStatusResponse };
}

export async function startSpeechModelDownload(
  modelId: LocalSpeechProviderId,
  packId?: string,
): Promise<{ accepted: boolean; downloadState: SpeechModelDownloadState }> {
  const res = await fetch(
    '/api/speech/models/download',
    withAuthFetchInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(packId ? { modelId, packId } : { modelId }),
    }),
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Failed to start model download (HTTP ${res.status}).`);
  }
  return (await res.json()) as { accepted: boolean; downloadState: SpeechModelDownloadState };
}

export async function cancelSpeechModelDownload(
  modelId: LocalSpeechProviderId,
): Promise<{ cancelled: boolean; status: SpeechStatusResponse }> {
  const res = await fetch(
    '/api/speech/models/cancel',
    withAuthFetchInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId }),
    }),
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Failed to cancel model download (HTTP ${res.status}).`);
  }
  return (await res.json()) as { cancelled: boolean; status: SpeechStatusResponse };
}

export async function deleteSpeechModel(
  modelId: LocalSpeechProviderId,
  packId?: string,
): Promise<{ deleted: boolean; status: SpeechStatusResponse }> {
  const qs = packId ? `?packId=${encodeURIComponent(packId)}` : '';
  const res = await fetch(
    `/api/speech/models/${encodeURIComponent(modelId)}${qs}`,
    withAuthFetchInit({ method: 'DELETE' }),
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Failed to delete speech model (HTTP ${res.status}).`);
  }
  return (await res.json()) as { deleted: boolean; status: SpeechStatusResponse };
}

export interface SpeechFileTranscriptionResult {
  readonly text: string;
  readonly rawText: string;
  readonly provider: string;
  readonly model: string;
  readonly durationMs: number;
  readonly fileName?: string;
  readonly language?: string;
  readonly fallbackUsed?: boolean;
  readonly fallbackFrom?: SpeechProviderId;
}

export async function transcribeAudioFile(
  file: File,
  options?: {
    readonly provider?: SpeechProviderId;
    readonly language?: string;
    readonly packId?: string;
    readonly removeFillers?: boolean;
    readonly contextPrompt?: string;
    readonly allowCloudFallback?: boolean;
    readonly signal?: AbortSignal;
  },
): Promise<SpeechFileTranscriptionResult> {
  const form = new FormData();
  form.append('file', file, file.name);
  if (options?.provider) form.append('provider', options.provider);
  if (options?.language) form.append('language', options.language);
  if (options?.packId) form.append('packId', options.packId);
  if (options?.removeFillers !== undefined) {
    form.append('removeFillers', options.removeFillers ? 'true' : 'false');
  }
  if (options?.contextPrompt) form.append('contextPrompt', options.contextPrompt);
  if (options?.allowCloudFallback) form.append('allowCloudFallback', 'true');

  const res = await fetch(
    '/api/speech/transcribe-file',
    withAuthFetchInit({
      method: 'POST',
      body: form,
      signal: options?.signal,
    }),
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      provider?: string;
      retryable?: boolean;
      fallbackSuggestion?: SpeechFallbackSuggestion;
    };
    throw new SpeechClientError({
      message: body.error || `Audio transcription failed (HTTP ${res.status}).`,
      code: body.code,
      provider: body.provider,
      retryable: body.retryable,
      fallbackSuggestion: body.fallbackSuggestion,
    });
  }
  return (await res.json()) as SpeechFileTranscriptionResult;
}

export interface SpeechModelEventsHandlers {
  readonly onSnapshot?: (payload: {
    downloads: Record<string, SpeechModelDownloadState>;
    status: SpeechStatusResponse;
  }) => void;
  readonly onProgress?: (state: SpeechModelDownloadState) => void;
  readonly onError?: () => void;
}

export function subscribeSpeechModelEvents(handlers: SpeechModelEventsHandlers): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }
  const source = new EventSource(appendAuthTokenToUrl('/api/speech/models/events'));

  const handleSnapshot = (ev: MessageEvent) => {
    try {
      const data = JSON.parse(String(ev.data)) as {
        downloads: Record<string, SpeechModelDownloadState>;
        status: SpeechStatusResponse;
      };
      handlers.onSnapshot?.(data);
    } catch {
      // ignore malformed frame
    }
  };

  const handleProgress = (ev: MessageEvent) => {
    try {
      const data = JSON.parse(String(ev.data)) as SpeechModelDownloadState;
      handlers.onProgress?.(data);
    } catch {
      // ignore malformed frame
    }
  };

  source.addEventListener('snapshot', handleSnapshot as EventListener);
  source.addEventListener('progress', handleProgress as EventListener);
  source.onerror = () => {
    handlers.onError?.();
  };

  return () => {
    source.removeEventListener('snapshot', handleSnapshot as EventListener);
    source.removeEventListener('progress', handleProgress as EventListener);
    source.close();
  };
}

export interface SpeechStreamFinalResult {
  readonly text: string;
  readonly rawText: string;
  readonly provider: string;
  readonly model: string;
  readonly durationMs: number;
  readonly fallbackUsed?: boolean;
  readonly fallbackFrom?: SpeechProviderId;
}

export interface SpeechStreamHandle {
  readonly sendPcm: (pcm: Int16Array) => void;
  readonly stop: () => Promise<SpeechStreamFinalResult>;
  readonly cancel: () => void;
}

export interface OpenSpeechStreamParams extends SpeechStartOptions {
  readonly url?: string;
  readonly wsFactory?: SpeechWsFactory;
  readonly signal?: AbortSignal;
  readonly onReady?: (info: { provider: string; model: string; fallbackFrom?: SpeechProviderId }) => void;
  readonly onPartial?: (text: string) => void;
  readonly onError?: (err: {
    code: string;
    message: string;
    retryable?: boolean;
    fallbackSuggestion?: SpeechFallbackSuggestion;
  }) => void;
}

/**
 * Opens `/ws/speech` and executes the `start` handshake.
 * Callers MUST obtain microphone permission before invoking this function.
 */
export function openSpeechWsStream(params: OpenSpeechStreamParams): Promise<SpeechStreamHandle> {
  const url = appendAuthTokenToUrl(params.url ?? defaultSpeechWsUrl());
  const factory: SpeechWsFactory =
    params.wsFactory ?? ((target) => new WebSocket(target) as unknown as SpeechSocketLike);

  return new Promise<SpeechStreamHandle>((resolveOpen, rejectOpen) => {
    let settledOpen = false;
    let settledFinal = false;
    let finalResolve: ((val: SpeechStreamFinalResult) => void) | null = null;
    let finalReject: ((err: Error) => void) | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    let ws: SpeechSocketLike;

    const openTimer = setTimeout(() => {
      if (settledOpen) return;
      settledOpen = true;
      try { ws?.close(); } catch { /* ignore */ }
      rejectOpen(new Error('Speech service connection timed out.'));
    }, 15_000);

    const onAbortOpen = () => {
      if (settledOpen) return;
      try { ws?.close(); } catch { /* ignore */ }
      rejectOpenOnce(new Error('Speech stream cancelled.'));
    };

    const resolveOpenOnce = (h: SpeechStreamHandle) => {
      if (settledOpen) return;
      settledOpen = true;
      clearTimeout(openTimer);
      params.signal?.removeEventListener('abort', onAbortOpen);
      resolveOpen(h);
    };
    const rejectOpenOnce = (err: Error) => {
      if (settledOpen) return;
      settledOpen = true;
      clearTimeout(openTimer);
      params.signal?.removeEventListener('abort', onAbortOpen);
      rejectOpen(err);
    };

    if (params.signal?.aborted) {
      rejectOpenOnce(new Error('Speech stream cancelled.'));
      return;
    }
    params.signal?.addEventListener('abort', onAbortOpen, { once: true });

    try {
      ws = factory(url);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      rejectOpenOnce(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const handle: SpeechStreamHandle = {
      sendPcm: (pcm: Int16Array) => {
        if (ws.readyState !== 1) return;
        try {
          const view: ArrayBuffer =
            pcm.buffer instanceof ArrayBuffer &&
            pcm.byteOffset === 0 &&
            pcm.byteLength === pcm.buffer.byteLength
              ? pcm.buffer
              : new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength).slice().buffer;
          ws.send(view);
        } catch {
          // Socket may close mid-stream.
        }
      },
      stop: () => {
        if (settledFinal) {
          return Promise.reject(new Error('Speech stream already finished.'));
        }
        if (finalResolve || finalReject) {
          return Promise.reject(new Error('Speech stream stop already in progress.'));
        }
        return new Promise((res, rej) => {
          stopTimer = setTimeout(() => {
            stopTimer = null;
            if (settledFinal) return;
            settledFinal = true;
            finalResolve = null;
            finalReject = null;
            try { ws.close(); } catch { /* ignore */ }
            rej(new Error('Speech transcription timed out.'));
          }, 90_000);
          finalResolve = (value) => {
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            res(value);
          };
          finalReject = (err) => {
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            rej(err);
          };
          if (ws.readyState !== 1) {
            settledFinal = true;
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            finalResolve = null;
            finalReject = null;
            rej(new Error('Speech socket closed before stop.'));
            return;
          }
          try {
            ws.send(JSON.stringify({ type: 'stop' }));
          } catch (err) {
            settledFinal = true;
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            finalResolve = null;
            finalReject = null;
            rej(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
      cancel: () => {
        settledFinal = true;
        if (stopTimer !== null) {
          clearTimeout(stopTimer);
          stopTimer = null;
        }
        const pendingReject = finalReject;
        finalResolve = null;
        finalReject = null;
        pendingReject?.(new Error('Speech stream cancelled.'));
        rejectOpenOnce(new Error('Speech stream cancelled.'));
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'cancel' }));
          }
          ws.close();
        } catch {
          // ignore
        }
      },
    };

    ws.onopen = () => {
      const startFrame = {
        type: 'start',
        sessionId: params.sessionId,
        ...(params.provider ? { provider: params.provider } : {}),
        ...(params.model ? { model: params.model } : {}),
        ...(params.language ? { language: params.language } : {}),
        ...(params.packId ? { packId: params.packId } : {}),
        sampleRate: 16000,
        encoding: 'pcm_s16le',
        ...(params.removeFillers !== undefined ? { removeFillers: params.removeFillers } : {}),
        ...(params.postProcess !== undefined ? { postProcess: params.postProcess } : {}),
        ...(params.customWords ? { customWords: params.customWords } : {}),
        ...(params.contextPrompt ? { contextPrompt: params.contextPrompt } : {}),
        ...(params.allowCloudFallback ? { allowCloudFallback: true } : {}),
      };
      try {
        ws.send(JSON.stringify(startFrame));
      } catch (err) {
        rejectOpenOnce(err instanceof Error ? err : new Error(String(err)));
      }
    };

    ws.onmessage = (ev: MessageEvent) => {
      let msg: SpeechServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as SpeechServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        params.onReady?.({
          provider: msg.provider,
          model: msg.model,
          ...(msg.fallbackFrom ? { fallbackFrom: msg.fallbackFrom } : {}),
        });
        resolveOpenOnce(handle);
        return;
      }

      if (msg.type === 'partial') {
        params.onPartial?.(msg.text);
        return;
      }

      if (msg.type === 'final') {
        settledFinal = true;
        finalResolve?.({
          text: msg.text,
          rawText: msg.rawText,
          provider: msg.provider,
          model: msg.model,
          durationMs: msg.durationMs,
          ...(msg.fallbackUsed ? { fallbackUsed: true, fallbackFrom: msg.fallbackFrom } : {}),
        });
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }

      if (msg.type === 'error') {
        params.onError?.({
          code: msg.code,
          message: msg.message,
          retryable: msg.retryable,
          ...(msg.fallbackSuggestion ? { fallbackSuggestion: msg.fallbackSuggestion } : {}),
        });
        const err = new SpeechClientError({
          message: msg.message || msg.code,
          code: msg.code,
          retryable: msg.retryable,
          fallbackSuggestion: msg.fallbackSuggestion,
        });
        if (!settledOpen) {
          rejectOpenOnce(err);
        } else if (!settledFinal) {
          settledFinal = true;
          finalReject?.(err);
        }
        try { ws.close(); } catch { /* ignore */ }
      }
    };

    ws.onerror = () => {
      const err = new Error('Speech WebSocket connection failed.');
      if (!settledOpen) {
        rejectOpenOnce(err);
      } else if (!settledFinal) {
        settledFinal = true;
        finalReject?.(err);
      }
    };

    ws.onclose = () => {
      if (!settledOpen) {
        rejectOpenOnce(new Error('Speech WebSocket closed before ready.'));
      } else if (!settledFinal && finalReject) {
        settledFinal = true;
        finalReject(new Error('Speech WebSocket closed before final transcript.'));
      }
    };
  });
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let base64PairTable: string[] | null = null;

function getBase64PairTable(): string[] {
  if (!base64PairTable) {
    const table = new Array<string>(4096);
    for (let i = 0; i < 4096; i += 1) {
      table[i] = BASE64_ALPHABET[i >>> 6]! + BASE64_ALPHABET[i & 63]!;
    }
    base64PairTable = table;
  }
  return base64PairTable;
}

/**
 * Pure-JS chunked Base64 encoder using a 12-bit lookup table and array-join.
 * Avoids `String.fromCharCode(...subarray)` spread deoptimization and O(n^2) string concat.
 */
export function encodeBytesToBase64Sync(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const maybeNative = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof maybeNative.toBase64 === 'function') {
    return maybeNative.toBase64();
  }
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  return encodeBytesToBase64PureJs(bytes);
}

export function encodeBytesToBase64PureJs(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const pair = getBase64PairTable();
  const fullTriplesEnd = len - (len % 3);
  const chunkTriples = 16_384; // 48 KiB input -> 64 KiB output per chunk
  const chunkByteStep = chunkTriples * 3;
  const parts: string[] = [];

  for (let start = 0; start < fullTriplesEnd; start += chunkByteStep) {
    const end = Math.min(fullTriplesEnd, start + chunkByteStep);
    const sub: string[] = new Array(((end - start) / 3) * 2);
    let out = 0;
    for (let i = start; i < end; i += 3) {
      const triple = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
      sub[out++] = pair[triple >>> 12]!;
      sub[out++] = pair[triple & 0xfff]!;
    }
    parts.push(sub.join(''));
  }

  const rem = len - fullTriplesEnd;
  if (rem === 1) {
    const b0 = bytes[fullTriplesEnd]!;
    parts.push(BASE64_ALPHABET[b0 >>> 2]! + BASE64_ALPHABET[(b0 & 3) << 4]! + '==');
  } else if (rem === 2) {
    const b0 = bytes[fullTriplesEnd]!;
    const b1 = bytes[fullTriplesEnd + 1]!;
    parts.push(
      BASE64_ALPHABET[b0 >>> 2]! +
        BASE64_ALPHABET[((b0 & 3) << 4) | (b1 >>> 4)]! +
        BASE64_ALPHABET[(b1 & 15) << 2]! +
        '=',
    );
  }

  return parts.length === 1 ? parts[0]! : parts.join('');
}

/**
 * Encodes binary audio bytes to Base64 without blocking the browser UI thread:
 * uses native `Uint8Array.prototype.toBase64`, Node `Buffer`, async `FileReader`
 * off-main-thread Blob encoding in browsers, or chunked lookup-table JS fallback.
 */
export async function encodeBytesToBase64(bytes: Uint8Array): Promise<string> {
  if (bytes.length === 0) return '';
  const maybeNative = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof maybeNative.toBase64 === 'function') {
    return maybeNative.toBase64();
  }
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  if (typeof FileReader !== 'undefined' && typeof Blob !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to base64-encode audio payload.'));
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      reader.readAsDataURL(new Blob([copy], { type: 'application/octet-stream' }));
    });
  }
  return encodeBytesToBase64PureJs(bytes);
}

export async function transcribeAudioFallback(params: {
  pcmChunks: ReadonlyArray<Int16Array>;
  provider?: SpeechProviderId;
  model?: string;
  language?: string;
  packId?: string;
  removeFillers?: boolean;
  postProcess?: boolean;
  allowCloudFallback?: boolean;
}): Promise<SpeechStreamFinalResult> {
  let merged: Int16Array;
  if (params.pcmChunks.length === 1) {
    merged = params.pcmChunks[0]!;
  } else {
    let totalSamples = 0;
    for (const c of params.pcmChunks) totalSamples += c.length;
    merged = new Int16Array(totalSamples);
    let offset = 0;
    for (const c of params.pcmChunks) {
      merged.set(c, offset);
      offset += c.length;
    }
  }
  const bytes = new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
  const audioBase64 = await encodeBytesToBase64(bytes);

  const res = await fetch(
    '/api/speech/transcribe',
    withAuthFetchInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64,
        sampleRate: 16000,
        provider: params.provider,
        model: params.model,
        language: params.language,
        packId: params.packId,
        removeFillers: params.removeFillers,
        postProcess: params.postProcess,
        ...(params.allowCloudFallback ? { allowCloudFallback: true } : {}),
      }),
    }),
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      provider?: string;
      retryable?: boolean;
      fallbackSuggestion?: SpeechFallbackSuggestion;
    };
    throw new SpeechClientError({
      message: body.error || `Transcription failed (HTTP ${res.status}).`,
      code: body.code,
      provider: body.provider,
      retryable: body.retryable,
      fallbackSuggestion: body.fallbackSuggestion,
    });
  }
  return (await res.json()) as SpeechStreamFinalResult;
}
