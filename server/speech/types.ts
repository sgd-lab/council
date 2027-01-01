export const LOCAL_SPEECH_PROVIDER_IDS = ['local-tinyasr', 'local-cohere-nano'] as const;
export type LocalSpeechProviderId = (typeof LOCAL_SPEECH_PROVIDER_IDS)[number];

export const CLOUD_SPEECH_PROVIDER_IDS = ['openai', 'xai', 'openrouter', 'elevenlabs'] as const;
export type CloudSpeechProviderId = (typeof CLOUD_SPEECH_PROVIDER_IDS)[number];

export const SPEECH_PROVIDER_IDS = [
  ...LOCAL_SPEECH_PROVIDER_IDS,
  ...CLOUD_SPEECH_PROVIDER_IDS,
] as const;
export type SpeechProviderId = (typeof SPEECH_PROVIDER_IDS)[number];

export type SpeechProviderKind = 'local' | 'cloud';

export const DEFAULT_SPEECH_MODELS: Readonly<Record<SpeechProviderId, string>> = {
  'local-tinyasr': 'tinyasr-int4',
  'local-cohere-nano': 'cohere-transcribe-2.0-nano',
  openai: 'gpt-transcribe',
  xai: 'grok-voice-transcribe-2.0',
  openrouter: 'google/gemini-2.5-flash',
  elevenlabs: 'scribe_v3',
};

export const OPENAI_SPEECH_MODELS = ['gpt-transcribe', 'whisper-1'] as const;
export type OpenAiSpeechModel = (typeof OPENAI_SPEECH_MODELS)[number];

export const SPEECH_PROVIDER_LABELS: Readonly<Record<SpeechProviderId, string>> = {
  'local-tinyasr': 'TinyASR (Local · 34 MB)',
  'local-cohere-nano': 'Cohere Transcribe 2.0 Nano (Local · 450M)',
  openai: 'OpenAI (Whisper / gpt-transcribe)',
  xai: 'xAI (grok-voice-transcribe-2.0)',
  openrouter: 'OpenRouter (ZDR)',
  elevenlabs: 'ElevenLabs (scribe_v3)',
};

export const SPEECH_SAMPLE_RATE = 16_000;
export const MAX_SPEECH_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MiB raw PCM/WAV
export const MAX_SPEECH_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MiB audio file upload
export const MAX_SPEECH_SESSION_MS = 10 * 60 * 1000; // 10 minutes
export const SPEECH_REQUEST_TIMEOUT_MS = 120_000;

export interface SpeechCustomWordEntry {
  readonly term: string;
  readonly aliases: ReadonlyArray<string>;
}

export type SpeechCustomWords = ReadonlyArray<SpeechCustomWordEntry>;

export type SpeechDownloadPhase = 'idle' | 'downloading' | 'extracting' | 'verifying' | 'ready' | 'error' | 'cancelled';

export interface SpeechModelDownloadState {
  readonly modelId: LocalSpeechProviderId;
  readonly packId?: string;
  readonly phase: SpeechDownloadPhase;
  readonly bytesDownloaded: number;
  readonly totalBytes: number;
  readonly percent: number;
  readonly currentFile: string;
  readonly message: string;
  readonly error?: string;
  readonly updatedAt: number;
}

export interface SpeechProviderInfo {
  readonly id: SpeechProviderId;
  readonly kind: SpeechProviderKind;
  readonly model: string;
  readonly label: string;
  readonly configured: boolean;
  readonly zdr?: boolean;
  readonly supportsStreaming: boolean;
  readonly supportsWordStreaming?: boolean;
  readonly supportsFileUpload?: boolean;
  readonly sizeLabel?: string;
  readonly languagesCount?: number;
  readonly recommendedFor?: string;
  readonly installed?: boolean;
  readonly installedBytes?: number;
  readonly activePackId?: string;
  readonly installedPacks?: ReadonlyArray<string>;
  readonly downloadState?: SpeechModelDownloadState | null;
}

export const CLOUD_FALLBACK_MODES = ['ask', 'allow', 'never'] as const;
export type CloudFallbackMode = (typeof CLOUD_FALLBACK_MODES)[number];

export interface SpeechFallbackSuggestion {
  readonly failedProvider: SpeechProviderId;
  readonly suggestedProvider: SpeechProviderId;
  readonly suggestedLabel: string;
  readonly suggestedKind: SpeechProviderKind;
  readonly requiresConsent: boolean;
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

export interface SpeechProvidersResponse {
  readonly providers: ReadonlyArray<SpeechProviderInfo>;
  readonly defaultProviderId: SpeechProviderId | null;
  readonly anyConfigured: boolean;
  readonly settings: SpeechSettingsConfig;
}

export interface SpeechTranscribeRequest {
  readonly audio: Uint8Array;
  readonly sampleRate?: number;
  readonly encoding?: 'pcm_s16le' | 'wav' | 'float32';
  readonly provider?: SpeechProviderId;
  readonly model?: string;
  readonly language?: string;
  readonly packId?: string;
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
  readonly allowCloudFallback?: boolean;
  readonly signal?: AbortSignal;
}

export interface SpeechTranscribeResponse {
  readonly text: string;
  readonly rawText: string;
  readonly provider: SpeechProviderId;
  readonly model: string;
  readonly durationMs: number;
  readonly language?: string;
  readonly fallbackUsed?: boolean;
  readonly fallbackFrom?: SpeechProviderId;
}

export type SpeechErrorCode =
  | 'missing_key'
  | 'model_not_installed'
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
  readonly fallbackSuggestion?: SpeechFallbackSuggestion;

  constructor(input: {
    provider: SpeechProviderId;
    code: SpeechErrorCode;
    message: string;
    retryable?: boolean;
    status?: number;
    fallbackSuggestion?: SpeechFallbackSuggestion;
    cause?: unknown;
  }) {
    super(input.message);
    this.name = 'CloudSpeechError';
    this.provider = input.provider;
    this.code = input.code;
    this.retryable = input.retryable ?? (input.code === 'rate_limit' || input.code === 'unavailable');
    this.status = input.status;
    this.fallbackSuggestion = input.fallbackSuggestion;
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
      readonly packId?: string;
      readonly sampleRate: 16000;
      readonly encoding: 'pcm_s16le';
      readonly removeFillers?: boolean;
      readonly postProcess?: boolean;
      readonly customWords?: ReadonlyArray<string | SpeechCustomWordEntry>;
      readonly contextPrompt?: string;
      readonly correctionCue?: string;
      readonly councilId?: string;
      readonly budgetCapUsd?: number | null;
      readonly allowCloudFallback?: boolean;
    }
  | { readonly type: 'stop' }
  | { readonly type: 'cancel' };

export type SpeechWsServerMessage =
  | {
      readonly type: 'ready';
      readonly sessionId: string;
      readonly provider: SpeechProviderId;
      readonly model: string;
      readonly fallbackFrom?: SpeechProviderId;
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

export function isSpeechProviderId(value: unknown): value is SpeechProviderId {
  return typeof value === 'string' && (SPEECH_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isLocalSpeechProviderId(value: unknown): value is LocalSpeechProviderId {
  return typeof value === 'string' && (LOCAL_SPEECH_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isCloudSpeechProviderId(value: unknown): value is CloudSpeechProviderId {
  return typeof value === 'string' && (CLOUD_SPEECH_PROVIDER_IDS as readonly string[]).includes(value);
}

export function normalizeCustomWordEntries(
  raw: ReadonlyArray<string | SpeechCustomWordEntry> | undefined,
): SpeechCustomWordEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const MAX_ENTRIES = 100;
  const MAX_ALIASES = 8;
  const MAX_LEN = 64;
  const out: SpeechCustomWordEntry[] = [];
  for (const item of raw) {
    if (out.length >= MAX_ENTRIES) break;
    if (typeof item === 'string') {
      const term = item.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
      if (term) out.push({ term, aliases: [] });
    } else if (item && typeof item.term === 'string') {
      const term = item.term.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
      if (!term) continue;
      const aliases = Array.isArray(item.aliases)
        ? item.aliases
            .filter((a: unknown): a is string => typeof a === 'string' && a.trim().length > 0)
            .slice(0, MAX_ALIASES)
            .map((a: string) => a.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN))
        : [];
      out.push({ term, aliases });
    }
  }
  return out;
}
