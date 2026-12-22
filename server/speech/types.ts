export const SPEECH_PROVIDER_IDS = ['openai', 'xai', 'openrouter', 'elevenlabs'] as const;
export type SpeechProviderId = (typeof SPEECH_PROVIDER_IDS)[number];

export const DEFAULT_SPEECH_MODELS: Readonly<Record<SpeechProviderId, string>> = {
  openai: 'gpt-transcribe',
  xai: 'grok-voice-transcribe-2.0',
  openrouter: 'google/gemini-2.5-flash',
  elevenlabs: 'scribe_v3',
};

export const SPEECH_PROVIDER_LABELS: Readonly<Record<SpeechProviderId, string>> = {
  openai: 'OpenAI (gpt-transcribe)',
  xai: 'xAI (grok-voice-transcribe-2.0)',
  openrouter: 'OpenRouter (ZDR)',
  elevenlabs: 'ElevenLabs (scribe_v3)',
};

export const SPEECH_SAMPLE_RATE = 16_000;
export const MAX_SPEECH_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_SPEECH_SESSION_MS = 10 * 60 * 1000; // 10 minutes
export const SPEECH_REQUEST_TIMEOUT_MS = 120_000;

export interface SpeechCustomWordEntry {
  readonly term: string;
  readonly aliases: ReadonlyArray<string>;
}

export type SpeechCustomWords = ReadonlyArray<SpeechCustomWordEntry>;

export interface SpeechProviderInfo {
  readonly id: SpeechProviderId;
  readonly model: string;
  readonly label: string;
  readonly configured: boolean;
  readonly zdr?: boolean;
  readonly supportsStreaming: boolean;
}

export interface SpeechProvidersResponse {
  readonly providers: ReadonlyArray<SpeechProviderInfo>;
  readonly defaultProviderId: SpeechProviderId | null;
}

export interface SpeechTranscribeRequest {
  readonly audio: Uint8Array;
  readonly sampleRate?: number;
  readonly encoding?: 'pcm_s16le' | 'wav' | 'float32';
  readonly provider?: SpeechProviderId;
  readonly model?: string;
  readonly language?: string;
  readonly removeFillers?: boolean;
  readonly postProcess?: boolean;
  readonly customWords?: ReadonlyArray<string | SpeechCustomWordEntry>;
  readonly contextPrompt?: string;
  readonly correctionCue?: string;
  readonly draftText?: string;
  readonly draftSelection?: { readonly start: number; readonly end: number };
  readonly silenceFiltering?: boolean;
  readonly councilId?: string;
  readonly budgetCapUsd?: number | null;
  readonly signal?: AbortSignal;
}

export interface SpeechTranscribeResponse {
  readonly text: string;
  readonly rawText: string;
  readonly provider: SpeechProviderId;
  readonly model: string;
  readonly durationMs: number;
}

export type SpeechErrorCode =
  | 'missing_key'
  | 'rejected_key'
  | 'rate_limit'
  | 'model_unavailable'
  | 'invalid_audio'
  | 'invalid_request'
  | 'air_gap_blocked'
  | 'ssrf_blocked'
  | 'budget_exceeded'
  | 'aborted'
  | 'unavailable'
  | 'post_processing_failed';

export class CloudSpeechError extends Error {
  readonly provider: SpeechProviderId;
  readonly code: SpeechErrorCode;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(input: {
    provider: SpeechProviderId;
    code: SpeechErrorCode;
    message: string;
    retryable?: boolean;
    status?: number;
    cause?: unknown;
  }) {
    super(input.message);
    this.name = 'CloudSpeechError';
    this.provider = input.provider;
    this.code = input.code;
    this.retryable = input.retryable ?? (input.code === 'rate_limit' || input.code === 'unavailable');
    this.status = input.status;
    if (input.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = input.cause;
    }
  }
}

export type SpeechWsClientMessage =
  | {
      readonly type: 'start';
      readonly sessionId: string;
      readonly provider?: SpeechProviderId;
      readonly model?: string;
      readonly language?: string;
      readonly sampleRate: 16000;
      readonly encoding: 'pcm_s16le';
      readonly removeFillers?: boolean;
      readonly postProcess?: boolean;
      readonly customWords?: ReadonlyArray<string | SpeechCustomWordEntry>;
      readonly contextPrompt?: string;
      readonly correctionCue?: string;
      readonly councilId?: string;
      readonly budgetCapUsd?: number | null;
    }
  | { readonly type: 'stop' }
  | { readonly type: 'cancel' };

export type SpeechWsServerMessage =
  | {
      readonly type: 'ready';
      readonly sessionId: string;
      readonly provider: SpeechProviderId;
      readonly model: string;
    }
  | {
      readonly type: 'partial';
      readonly sessionId: string;
      readonly text: string;
    }
  | {
      readonly type: 'final';
      readonly sessionId: string;
      readonly text: string;
      readonly rawText: string;
      readonly provider: SpeechProviderId;
      readonly model: string;
      readonly durationMs: number;
    }
  | {
      readonly type: 'error';
      readonly sessionId?: string;
      readonly code: string;
      readonly message: string;
      readonly retryable?: boolean;
    };

export function isSpeechProviderId(value: unknown): value is SpeechProviderId {
  return typeof value === 'string' && (SPEECH_PROVIDER_IDS as readonly string[]).includes(value);
}

export function normalizeCustomWordEntries(
  raw: ReadonlyArray<string | SpeechCustomWordEntry> | undefined,
): SpeechCustomWordEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: SpeechCustomWordEntry[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const term = item.replace(/\s+/g, ' ').trim();
      if (term) out.push({ term, aliases: [] });
    } else if (item && typeof item.term === 'string') {
      const term = item.term.replace(/\s+/g, ' ').trim();
      if (!term) continue;
      const aliases = Array.isArray(item.aliases)
        ? item.aliases.filter((a: unknown): a is string => typeof a === 'string' && a.trim().length > 0)
        : [];
      out.push({ term, aliases });
    }
  }
  return out;
}
