import {
  getResolvedApiKey,
  getResolvedProviderBaseUrl,
  isProviderConfiguredInStore,
} from '../providerKeyStore';
import { redactProviderFailureText } from '../providers/ByokProviderAdapter';
import type { DnsLookupAllFn } from '../ssrfGuard';
import { effectiveSpeechLanguage, toWavBytes } from './audio';
import { applySpeechAliases, speechRecognitionWords } from './customWords';
import { removeSpeechFillerWords } from './fillerWords';
import {
  CLOUD_SPEECH_PROVIDER_IDS,
  CloudSpeechError,
  DEFAULT_SPEECH_MODELS,
  MAX_SPEECH_AUDIO_BYTES,
  SPEECH_PROVIDER_LABELS,
  SPEECH_REQUEST_TIMEOUT_MS,
  SPEECH_SAMPLE_RATE,
  isCloudSpeechProviderId,
  normalizeCustomWordEntries,
  type CloudSpeechProviderId,
  type SpeechCustomWordEntry,
  type SpeechProviderId,
  type SpeechProviderInfo,
  type SpeechProvidersResponse,
  type SpeechTranscribeRequest,
  type SpeechTranscribeResponse,
} from './types';
import { DEFAULT_SPEECH_SETTINGS } from './localModelManager';
import { assertSafeSpeechOutboundUrl } from './urlGuard';

const DEFAULT_ENDPOINTS: Readonly<Record<CloudSpeechProviderId, string>> = {
  openai: 'https://api.openai.com/v1/audio/transcriptions',
  xai: 'https://api.x.ai/v1/stt',
  openrouter: 'https://openrouter.ai/api/v1/audio/transcriptions',
  elevenlabs: 'https://api.elevenlabs.io/v1/speech-to-text',
};

const OPENROUTER_ZDR_CATALOG_PATH = '/models?output_modalities=transcription&zdr=true';
const CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;

export interface CloudSpeechModelEntry {
  readonly id: string;
  readonly name: string;
}

export interface CloudSpeechOptions {
  readonly fetchImpl?: typeof fetch;
  readonly lookupImpl?: DnsLookupAllFn;
  readonly timeoutMs?: number;
  /** Strictly false in production; only loopback unit tests may enable. */
  readonly allowLoopbackForTests?: boolean;
}

function joinBaseUrl(baseUrl: string | undefined, suffixPath: string, fallback: string): string {
  if (!baseUrl) return fallback;
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return fallback;
  // Avoid double `/v1/v1` when vault baseUrl already ends with `/v1` or `/api/v1`.
  if (suffixPath.startsWith('/v1/') && clean.endsWith('/v1')) {
    return `${clean}${suffixPath.slice(3)}`;
  }
  if (suffixPath.startsWith('/api/v1/') && clean.endsWith('/api/v1')) {
    return `${clean}${suffixPath.slice(7)}`;
  }
  return `${clean}${suffixPath}`;
}

export function resolveSpeechEndpoint(provider: CloudSpeechProviderId): string {
  const baseUrl = getResolvedProviderBaseUrl(provider);
  switch (provider) {
    case 'openai':
      return joinBaseUrl(baseUrl, '/v1/audio/transcriptions', DEFAULT_ENDPOINTS.openai);
    case 'xai':
      return joinBaseUrl(baseUrl, '/v1/stt', DEFAULT_ENDPOINTS.xai);
    case 'openrouter':
      return joinBaseUrl(baseUrl, '/api/v1/audio/transcriptions', DEFAULT_ENDPOINTS.openrouter);
    case 'elevenlabs':
      return joinBaseUrl(baseUrl, '/v1/speech-to-text', DEFAULT_ENDPOINTS.elevenlabs);
  }
}

export function resolveOpenRouterZdrCatalogUrl(): string {
  const baseUrl = getResolvedProviderBaseUrl('openrouter');
  return joinBaseUrl(
    baseUrl,
    `/api/v1${OPENROUTER_ZDR_CATALOG_PATH}`,
    `https://openrouter.ai/api/v1${OPENROUTER_ZDR_CATALOG_PATH}`,
  );
}

function sanitizeErrorBody(raw: string): string {
  return redactProviderFailureText(raw).slice(0, 1_000);
}

function mapHttpErrorCode(provider: CloudSpeechProviderId, status: number): CloudSpeechError['code'] {
  if (status === 429) return 'rate_limit';
  if (status === 401 || status === 402 || status === 403) return 'rejected_key';
  if (status === 404 && provider === 'openrouter') return 'model_unavailable';
  return 'unavailable';
}

function buildAuthHeaders(provider: CloudSpeechProviderId, apiKey: string): Record<string, string> {
  if (provider === 'elevenlabs') {
    return { 'xi-api-key': apiKey };
  }
  return { Authorization: `Bearer ${apiKey}` };
}

function buildElevenLabsForm(
  audioFile: File,
  model: string,
  language: string,
  customWords: ReadonlyArray<SpeechCustomWordEntry>,
  hints: ReadonlyArray<string>,
): FormData {
  const form = new FormData();
  form.set('model_id', model);
  if (language !== 'auto') form.set('language_code', language);
  for (const term of speechRecognitionWords(
    hints,
    customWords.map((w) => w.term),
    (t) => t.length <= 50 && t.split(/\s+/).length <= 5,
  )) {
    form.append('keyterms', term);
  }
  form.set('tag_audio_events', 'false');
  form.set('file', audioFile);
  return form;
}

function buildMultipartForm(
  provider: 'openai' | 'xai',
  audioFile: File,
  model: string,
  language: string,
  customWords: ReadonlyArray<SpeechCustomWordEntry>,
  hints: ReadonlyArray<string>,
  options: { removeFillers: boolean; correctionCue?: string; silenceFiltering?: boolean },
): FormData {
  const form = new FormData();
  form.set('model', model);
  const isWhisper1 = provider === 'openai' && model === 'whisper-1';
  if (language !== 'auto') {
    form.set(provider === 'openai' && !isWhisper1 ? 'languages[]' : 'language', language);
  }
  const recognizedWords = speechRecognitionWords(
    hints,
    customWords.map((w) => w.term),
    provider === 'openai' ? (t) => !/[<>\r\n]/.test(t) : undefined,
  );
  if (isWhisper1 && recognizedWords.length > 0) {
    form.set('prompt', recognizedWords.join(', '));
  } else {
    for (const term of recognizedWords) {
      form.append(provider === 'openai' ? 'keywords[]' : 'keyterm', term);
    }
  }
  if (provider === 'xai') {
    if (language !== 'auto') form.set('format', 'true');
    form.set(
      'filler_words',
      String(!options.removeFillers || Boolean(options.correctionCue?.trim())),
    );
    if (options.silenceFiltering === false) {
      form.set('vad_threshold', '0');
    }
  }
  // xAI ignores options that follow the file part.
  form.set('file', audioFile);
  return form;
}

export function buildOpenRouterZdrPayload(input: {
  readonly model: string;
  readonly wavBytes: Uint8Array;
  readonly language: string;
  readonly prompt?: string;
}): Record<string, unknown> {
  return {
    model: input.model,
    input_audio: {
      data: Buffer.from(input.wavBytes.buffer, input.wavBytes.byteOffset, input.wavBytes.byteLength).toString('base64'),
      format: 'wav',
    },
    ...(input.language !== 'auto' ? { language: input.language } : {}),
    ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}),
    // Strictly enforce Zero Data Retention + deny data collection on every OpenRouter STT call.
    provider: {
      zdr: true,
      data_collection: 'deny',
    },
  };
}

export class CloudSpeech {
  private readonly fetchImpl: typeof fetch;
  private readonly lookupImpl?: DnsLookupAllFn;
  private readonly timeoutMs: number;
  private readonly allowLoopbackForTests: boolean;
  private openRouterCatalogCache: { expiresAt: number; models: CloudSpeechModelEntry[] } | null = null;

  constructor(options?: CloudSpeechOptions) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.lookupImpl = options?.lookupImpl;
    this.timeoutMs = Math.max(500, Math.floor(options?.timeoutMs ?? SPEECH_REQUEST_TIMEOUT_MS));
    this.allowLoopbackForTests = Boolean(options?.allowLoopbackForTests);
  }

  listProviders(): SpeechProvidersResponse {
    const providers: SpeechProviderInfo[] = CLOUD_SPEECH_PROVIDER_IDS.map((id) => ({
      id,
      kind: 'cloud',
      model: DEFAULT_SPEECH_MODELS[id],
      label: SPEECH_PROVIDER_LABELS[id],
      configured: isProviderConfiguredInStore(id) && Boolean(getResolvedApiKey(id)),
      ...(id === 'openrouter' ? { zdr: true } : {}),
      supportsStreaming: true,
      supportsWordStreaming: false,
      supportsFileUpload: true,
    }));
    const firstConfigured = providers.find((p) => p.configured)?.id ?? null;
    return {
      providers,
      defaultProviderId: firstConfigured,
      anyConfigured: firstConfigured !== null,
      settings: { ...DEFAULT_SPEECH_SETTINGS, defaultProviderId: firstConfigured },
    };
  }

  resolveDefaultProvider(): CloudSpeechProviderId | null {
    const def = this.listProviders().defaultProviderId;
    return isCloudSpeechProviderId(def) ? def : null;
  }

  async fetchOpenRouterZdrModels(signal?: AbortSignal): Promise<ReadonlyArray<CloudSpeechModelEntry>> {
    const now = Date.now();
    if (this.openRouterCatalogCache && this.openRouterCatalogCache.expiresAt > now) {
      return this.openRouterCatalogCache.models;
    }
    const url = resolveOpenRouterZdrCatalogUrl();
    await assertSafeSpeechOutboundUrl(url, {
      provider: 'openrouter',
      lookupImpl: this.lookupImpl,
      allowLoopbackForTests: this.allowLoopbackForTests,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(10_000, this.timeoutMs));
    timer.unref?.();
    const onOuter = () => controller.abort(signal?.reason);
    if (signal?.aborted) onOuter();
    else signal?.addEventListener('abort', onOuter, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new CloudSpeechError({
          provider: 'openrouter',
          code: 'unavailable',
          message: `OpenRouter ZDR catalog returned HTTP ${res.status}.`,
          status: res.status,
        });
      }
      const json = (await res.json()) as { data?: Array<{ id?: unknown; name?: unknown }> };
      const models = (Array.isArray(json?.data) ? json.data : []).flatMap((item) => {
        if (typeof item?.id !== 'string' || !item.id.trim()) return [];
        const id = item.id.trim();
        const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
        return [{ id, name }];
      });
      this.openRouterCatalogCache = { expiresAt: now + CATALOG_CACHE_TTL_MS, models };
      return models;
    } catch (err) {
      if (err instanceof CloudSpeechError) throw err;
      throw new CloudSpeechError({
        provider: 'openrouter',
        code: controller.signal.aborted && signal?.aborted ? 'aborted' : 'unavailable',
        message: 'Failed to load OpenRouter ZDR transcription catalog.',
        cause: err,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onOuter);
    }
  }

  async transcribe(
    input: SpeechTranscribeRequest,
  ): Promise<SpeechTranscribeResponse> {
    const startedAt = Date.now();
    const requestedProvider = input.provider ?? this.resolveDefaultProvider();
    if (!requestedProvider || !isCloudSpeechProviderId(requestedProvider)) {
      throw new CloudSpeechError({
        provider: requestedProvider ?? 'openai',
        code: 'missing_key',
        message: 'No cloud speech provider API key is configured. Install a local speech model or add an OpenAI, xAI, OpenRouter, or ElevenLabs key in Settings > Voice & Speech.',
        retryable: false,
      });
    }
    const provider: CloudSpeechProviderId = requestedProvider;

    const apiKey = getResolvedApiKey(provider);
    if (!apiKey) {
      throw new CloudSpeechError({
        provider,
        code: 'missing_key',
        message: `Missing API key for speech provider "${provider}". Configure it in Settings > Voice & Speech.`,
        retryable: false,
      });
    }

    if (!input.audio || input.audio.byteLength === 0) {
      throw new CloudSpeechError({
        provider,
        code: 'invalid_audio',
        message: 'Audio payload is empty.',
        retryable: false,
      });
    }
    if (input.audio.byteLength > MAX_SPEECH_AUDIO_BYTES) {
      throw new CloudSpeechError({
        provider,
        code: 'invalid_audio',
        message: `Audio payload exceeds the ${MAX_SPEECH_AUDIO_BYTES / (1024 * 1024)} MiB limit.`,
        retryable: false,
      });
    }

    const sampleRate = input.sampleRate ?? SPEECH_SAMPLE_RATE;
    let wavBytes: Uint8Array<ArrayBuffer>;
    try {
      wavBytes = toWavBytes(input.audio, input.encoding ?? 'pcm_s16le', sampleRate);
    } catch (err) {
      throw new CloudSpeechError({
        provider,
        code: 'invalid_audio',
        message: err instanceof Error ? err.message : 'Invalid audio encoding.',
        retryable: false,
        cause: err,
      });
    }

    const model = (input.model?.trim() || DEFAULT_SPEECH_MODELS[provider]).trim();
    const language = effectiveSpeechLanguage(input.language);
    const customWords = normalizeCustomWordEntries(input.customWords);
    const hints = input.contextPrompt
      ? input.contextPrompt
          .split(/[,\n]+/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s.length <= 50)
          .slice(0, 20)
      : [];

    const endpoint = resolveSpeechEndpoint(provider);
    await assertSafeSpeechOutboundUrl(endpoint, {
      provider,
      lookupImpl: this.lookupImpl,
      allowLoopbackForTests: this.allowLoopbackForTests,
    });

    // Re-read key right before sending in case vault rotated during URL/catalog checks.
    const activeKey = getResolvedApiKey(provider);
    if (!activeKey || activeKey !== apiKey) {
      throw new CloudSpeechError({
        provider,
        code: activeKey ? 'rejected_key' : 'missing_key',
        message: activeKey
          ? `API key for "${provider}" changed during transcription.`
          : `API key for "${provider}" was removed during transcription.`,
        retryable: false,
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Speech transcription timed out.')), this.timeoutMs);
    timer.unref?.();
    const onOuterAbort = () => controller.abort(input.signal?.reason ?? new Error('Speech transcription aborted.'));
    if (input.signal?.aborted) onOuterAbort();
    else input.signal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const headers: Record<string, string> = buildAuthHeaders(provider, activeKey);
      let body: BodyInit;

      if (provider === 'openrouter') {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(
          buildOpenRouterZdrPayload({
            model,
            wavBytes,
            language,
            prompt: typeof input.contextPrompt === 'string' ? input.contextPrompt.trim().slice(0, 1000) : undefined,
          }),
        );
      } else {
        const audioFile = new File([wavBytes], 'dictation.wav', { type: 'audio/wav' });
        body =
          provider === 'elevenlabs'
            ? buildElevenLabsForm(audioFile, model, language, customWords, hints)
            : buildMultipartForm(provider, audioFile, model, language, customWords, hints, {
                removeFillers: input.removeFillers !== false,
                correctionCue: input.correctionCue,
                silenceFiltering: input.silenceFiltering,
              });
      }

      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: controller.signal,
      });

      if (!response.ok) {
        let errorBody = '';
        try {
          errorBody = sanitizeErrorBody(await response.text());
        } catch {
          errorBody = '';
        }
        const code = mapHttpErrorCode(provider, response.status);
        throw new CloudSpeechError({
          provider,
          code,
          status: response.status,
          retryable: code === 'rate_limit' || code === 'unavailable',
          message: `Speech provider "${provider}" failed (HTTP ${response.status})${errorBody ? `: ${errorBody}` : '.'}`,
        });
      }

      const json = (await response.json()) as { text?: unknown };
      if (typeof json?.text !== 'string') {
        throw new CloudSpeechError({
          provider,
          code: 'unavailable',
          message: `Speech provider "${provider}" returned an invalid response without a text field.`,
        });
      }

      const rawText = json.text.trim();
      const aliased = applySpeechAliases(rawText, customWords);
      const text = (
        input.removeFillers === false
          ? aliased
          : removeSpeechFillerWords(aliased, language, input.correctionCue)
      ).trim();

      return {
        text,
        rawText,
        provider,
        model,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (err) {
      if (err instanceof CloudSpeechError) throw err;
      if (input.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new CloudSpeechError({
          provider,
          code: 'aborted',
          message: 'Speech transcription aborted.',
          retryable: false,
          cause: err,
        });
      }
      throw new CloudSpeechError({
        provider,
        code: 'unavailable',
        message: redactProviderFailureText(
          err instanceof Error ? err.message : `Speech provider "${provider}" request failed.`,
        ),
        cause: err,
      });
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onOuterAbort);
    }
  }
}

export const defaultCloudSpeech = new CloudSpeech();
