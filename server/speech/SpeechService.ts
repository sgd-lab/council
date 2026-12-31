import { CloudSpeech, defaultCloudSpeech } from './CloudSpeech';
import { CohereNanoEngine, defaultCohereNanoEngine } from './cohereNanoEngine';
import {
  COHERE_NANO_LANGUAGES,
  LOCAL_SPEECH_MODEL_CATALOG,
  TINYASR_LANGUAGE_PACKS,
} from './localModelCatalog';
import {
  LocalSpeechModelManager,
  defaultLocalSpeechModelManager,
} from './localModelManager';
import {
  TinyAsrEngine,
  defaultTinyAsrEngine,
  type TinyAsrStreamingSession,
} from './tinyAsrEngine';
import { toFloat32Pcm16k } from './audioDecode';
import { effectiveSpeechLanguage } from './audio';
import { applySpeechAliases } from './customWords';
import { removeSpeechFillerWords } from './fillerWords';
import {
  CloudSpeechError,
  DEFAULT_SPEECH_MODELS,
  MAX_SPEECH_AUDIO_BYTES,
  SPEECH_PROVIDER_LABELS,
  SPEECH_SAMPLE_RATE,
  isLocalSpeechProviderId,
  normalizeCustomWordEntries,
  type CloudSpeechProviderId,
  type LocalSpeechProviderId,
  type SpeechFallbackSuggestion,
  type SpeechProviderId,
  type SpeechProviderInfo,
  type SpeechProvidersResponse,
  type SpeechSettingsConfig,
  type SpeechTranscribeRequest,
  type SpeechTranscribeResponse,
} from './types';

export interface SpeechServiceOptions {
  readonly cloudSpeech?: CloudSpeech;
  readonly modelManager?: LocalSpeechModelManager;
  readonly tinyAsrEngine?: TinyAsrEngine;
  readonly cohereNanoEngine?: CohereNanoEngine;
}

export interface SpeechStatusResponse extends SpeechProvidersResponse {
  readonly tinyAsrPacks: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly languages: ReadonlyArray<string>;
    readonly languageNames: ReadonlyArray<string>;
    readonly sizeMb: number;
    readonly featured?: boolean;
    readonly installed: boolean;
  }>;
  readonly cohereLanguages: ReadonlyArray<{ readonly code: string; readonly name: string }>;
  readonly localCatalog: typeof LOCAL_SPEECH_MODEL_CATALOG;
}

export class SpeechService {
  readonly cloudSpeech: CloudSpeech;
  readonly modelManager: LocalSpeechModelManager;
  readonly tinyAsrEngine: TinyAsrEngine;
  readonly cohereNanoEngine: CohereNanoEngine;

  constructor(options?: SpeechServiceOptions) {
    this.cloudSpeech = options?.cloudSpeech ?? defaultCloudSpeech;
    this.modelManager = options?.modelManager ?? defaultLocalSpeechModelManager;
    this.tinyAsrEngine = options?.tinyAsrEngine ?? (options?.modelManager ? new TinyAsrEngine(options.modelManager) : defaultTinyAsrEngine);
    this.cohereNanoEngine =
      options?.cohereNanoEngine ??
      (options?.modelManager ? new CohereNanoEngine(options.modelManager) : defaultCohereNanoEngine);
  }

  listProviders(): SpeechProvidersResponse {
    const settings = this.modelManager.loadSettings();
    const installedTinyPacks = this.modelManager.listInstalledTinyAsrPacks();
    const tinyInstalled = this.modelManager.isModelInstalled('local-tinyasr');
    const cohereInstalled = this.modelManager.isModelInstalled('local-cohere-nano');

    const localProviders: SpeechProviderInfo[] = [
      {
        id: 'local-tinyasr',
        kind: 'local',
        model: DEFAULT_SPEECH_MODELS['local-tinyasr'],
        label: SPEECH_PROVIDER_LABELS['local-tinyasr'],
        configured: tinyInstalled,
        installed: tinyInstalled,
        installedBytes: tinyInstalled ? this.modelManager.getInstalledBytes('local-tinyasr') : 0,
        activePackId: settings.tinyAsrPackId,
        installedPacks: installedTinyPacks,
        supportsStreaming: true,
        supportsWordStreaming: true,
        supportsFileUpload: true,
        sizeLabel: LOCAL_SPEECH_MODEL_CATALOG['local-tinyasr'].sizeLabel,
        languagesCount: LOCAL_SPEECH_MODEL_CATALOG['local-tinyasr'].languagesCount,
        recommendedFor: LOCAL_SPEECH_MODEL_CATALOG['local-tinyasr'].recommendedFor,
        downloadState: this.modelManager.getDownloadState('local-tinyasr'),
      },
      {
        id: 'local-cohere-nano',
        kind: 'local',
        model: DEFAULT_SPEECH_MODELS['local-cohere-nano'],
        label: SPEECH_PROVIDER_LABELS['local-cohere-nano'],
        configured: cohereInstalled,
        installed: cohereInstalled,
        installedBytes: cohereInstalled ? this.modelManager.getInstalledBytes('local-cohere-nano') : 0,
        supportsStreaming: true,
        supportsWordStreaming: false,
        supportsFileUpload: true,
        sizeLabel: LOCAL_SPEECH_MODEL_CATALOG['local-cohere-nano'].sizeLabel,
        languagesCount: LOCAL_SPEECH_MODEL_CATALOG['local-cohere-nano'].languagesCount,
        recommendedFor: LOCAL_SPEECH_MODEL_CATALOG['local-cohere-nano'].recommendedFor,
        downloadState: this.modelManager.getDownloadState('local-cohere-nano'),
      },
    ];

    const cloudList = this.cloudSpeech.listProviders().providers.map((p) =>
      p.id === 'openai'
        ? {
            ...p,
            model: settings.openaiModel,
            label:
              settings.openaiModel === 'whisper-1'
                ? 'OpenAI · whisper-1'
                : 'OpenAI · gpt-transcribe',
          }
        : p,
    );

    const providers = [...localProviders, ...cloudList];

    // Pick saved default if it is still configured; otherwise prefer first configured provider (local first, then cloud).
    let defaultProviderId: SpeechProviderId | null = null;
    if (settings.defaultProviderId) {
      const saved = providers.find((p) => p.id === settings.defaultProviderId && p.configured);
      if (saved) defaultProviderId = saved.id;
    }
    if (!defaultProviderId) {
      defaultProviderId = providers.find((p) => p.configured)?.id ?? null;
    }

    return {
      providers,
      defaultProviderId,
      anyConfigured: defaultProviderId !== null,
      settings: {
        ...settings,
        defaultProviderId,
      },
    };
  }

  getStatus(): SpeechStatusResponse {
    const base = this.listProviders();
    const installedSet = new Set(this.modelManager.listInstalledTinyAsrPacks());
    return {
      ...base,
      tinyAsrPacks: TINYASR_LANGUAGE_PACKS.map((pack) => ({
        id: pack.id,
        label: pack.label,
        languages: pack.languages,
        languageNames: pack.languageNames,
        sizeMb: pack.sizeMb,
        featured: pack.featured,
        installed: installedSet.has(pack.id),
      })),
      cohereLanguages: COHERE_NANO_LANGUAGES,
      localCatalog: LOCAL_SPEECH_MODEL_CATALOG,
    };
  }

  resolveDefaultProvider(): SpeechProviderId | null {
    return this.listProviders().defaultProviderId;
  }

  isProviderReady(providerId: SpeechProviderId): boolean {
    const info = this.listProviders().providers.find((p) => p.id === providerId);
    return Boolean(info?.configured);
  }

  updateSettings(patch: Partial<SpeechSettingsConfig>): SpeechSettingsConfig {
    return this.modelManager.saveSettings(patch);
  }

  createTinyAsrStreamingSession(options?: {
    readonly packId?: string;
    readonly language?: string;
    readonly contextPrompt?: string;
  }): TinyAsrStreamingSession {
    return this.tinyAsrEngine.createStreamingSession(options);
  }

  /**
   * Returns the alternate installed LOCAL speech engine when a local engine fails.
   * STRICT PRIVACY INVARIANT: Never returns a cloud provider.
   */
  getLocalFallbackProvider(failed: LocalSpeechProviderId): LocalSpeechProviderId | null {
    const alternate: LocalSpeechProviderId =
      failed === 'local-tinyasr' ? 'local-cohere-nano' : 'local-tinyasr';
    return this.modelManager.isModelInstalled(alternate) ? alternate : null;
  }

  /**
   * Returns the best working fallback provider when a CLOUD provider fails.
   * Prefers an installed local engine first, then another configured cloud provider.
   */
  getCloudFallbackProvider(failed: CloudSpeechProviderId): SpeechProviderInfo | null {
    const { providers } = this.listProviders();
    const candidate = providers.find((p) => p.id !== failed && p.configured);
    return candidate ?? null;
  }

  buildCloudFallbackSuggestion(
    failed: CloudSpeechProviderId,
  ): SpeechFallbackSuggestion | null {
    const target = this.getCloudFallbackProvider(failed);
    if (!target) return null;
    return {
      failedProvider: failed,
      suggestedProvider: target.id,
      suggestedLabel: target.label,
      suggestedKind: target.kind,
      requiresConsent: true,
    };
  }

  private isFallbackEligibleError(err: unknown, signal?: AbortSignal): boolean {
    if (signal?.aborted) return false;
    if (err instanceof CloudSpeechError) {
      if (
        err.code === 'aborted' ||
        err.code === 'invalid_audio' ||
        err.code === 'invalid_request'
      ) {
        return false;
      }
    }
    return true;
  }

  async transcribe(input: SpeechTranscribeRequest): Promise<SpeechTranscribeResponse> {
    const settings = this.modelManager.loadSettings();
    const provider = input.provider ?? this.resolveDefaultProvider();
    if (!provider) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'model_not_installed',
        message:
          'No speech-to-text engine is set up yet. Download Telegram TinyASR (34 MB) or Cohere Transcribe 2.0 Nano, or add a cloud API key in Settings > Voice & Speech.',
        retryable: false,
      });
    }

    // ── Local engine path: STRICTLY local-to-local failover only ─────────────
    if (isLocalSpeechProviderId(provider)) {
      try {
        return await this.transcribeLocal(provider, input, settings);
      } catch (primaryErr) {
        if (
          settings.localFallbackEnabled &&
          this.isFallbackEligibleError(primaryErr, input.signal)
        ) {
          const fallbackLocal = this.getLocalFallbackProvider(provider);
          if (fallbackLocal) {
            try {
              const fallbackRes = await this.transcribeLocal(fallbackLocal, input, settings);
              return {
                ...fallbackRes,
                fallbackUsed: true,
                fallbackFrom: provider,
              };
            } catch (secondaryErr) {
              const primaryMsg =
                primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
              const secondaryMsg =
                secondaryErr instanceof Error ? secondaryErr.message : String(secondaryErr);
              throw new CloudSpeechError({
                provider: fallbackLocal,
                code:
                  secondaryErr instanceof CloudSpeechError ? secondaryErr.code : 'unavailable',
                message: `Both local speech models failed (${SPEECH_PROVIDER_LABELS[provider]}: ${primaryMsg}; ${SPEECH_PROVIDER_LABELS[fallbackLocal]}: ${secondaryMsg}). Local voice audio was not sent to any cloud provider.`,
                retryable: true,
                cause: secondaryErr,
              });
            }
          }
        }
        throw primaryErr;
      }
    }

    // ── Cloud engine path: ask-once consent before switching to working model ──
    const modelOverride =
      input.model ?? (provider === 'openai' ? settings.openaiModel : undefined);
    try {
      return await this.cloudSpeech.transcribe({
        ...input,
        provider,
        model: modelOverride,
        language: input.language ?? settings.defaultLanguage,
        removeFillers: input.removeFillers ?? settings.removeFillers,
      });
    } catch (cloudErr) {
      if (!this.isFallbackEligibleError(cloudErr, input.signal)) {
        throw cloudErr;
      }

      const fallbackTarget = this.getCloudFallbackProvider(provider);
      if (!fallbackTarget) {
        throw cloudErr;
      }

      if (settings.cloudFallbackMode === 'allow' || input.allowCloudFallback === true) {
        const res = isLocalSpeechProviderId(fallbackTarget.id)
          ? await this.transcribeLocal(fallbackTarget.id, input, settings)
          : await this.cloudSpeech.transcribe({
              ...input,
              provider: fallbackTarget.id,
              model:
                fallbackTarget.id === 'openai'
                  ? settings.openaiModel
                  : DEFAULT_SPEECH_MODELS[fallbackTarget.id],
              language: input.language ?? settings.defaultLanguage,
              removeFillers: input.removeFillers ?? settings.removeFillers,
            });
        return {
          ...res,
          fallbackUsed: true,
          fallbackFrom: provider,
        };
      }

      if (settings.cloudFallbackMode === 'ask') {
        const suggestion: SpeechFallbackSuggestion = {
          failedProvider: provider,
          suggestedProvider: fallbackTarget.id,
          suggestedLabel: fallbackTarget.label,
          suggestedKind: fallbackTarget.kind,
          requiresConsent: true,
        };
        if (cloudErr instanceof CloudSpeechError) {
          throw new CloudSpeechError({
            provider: cloudErr.provider,
            code: cloudErr.code,
            message: cloudErr.message,
            retryable: true,
            status: cloudErr.status,
            fallbackSuggestion: suggestion,
            cause: cloudErr,
          });
        }
        throw new CloudSpeechError({
          provider,
          code: 'unavailable',
          message:
            cloudErr instanceof Error ? cloudErr.message : 'Cloud speech transcription failed.',
          retryable: true,
          fallbackSuggestion: suggestion,
          cause: cloudErr,
        });
      }

      throw cloudErr;
    }
  }

  private async transcribeLocal(
    provider: LocalSpeechProviderId,
    input: SpeechTranscribeRequest,
    settings: SpeechSettingsConfig,
  ): Promise<SpeechTranscribeResponse> {
    const startedAt = Date.now();
    if (!input.audio || input.audio.byteLength === 0) {
      throw new CloudSpeechError({
        provider,
        code: 'invalid_audio',
        message: 'Audio payload is empty.',
        retryable: false,
      });
    }
    if (input.audio.byteLength > MAX_SPEECH_AUDIO_BYTES * 2) {
      throw new CloudSpeechError({
        provider,
        code: 'invalid_audio',
        message: 'Audio payload exceeds maximum allowed size.',
        retryable: false,
      });
    }

    let pcm: Float32Array;
    try {
      pcm = toFloat32Pcm16k(
        input.audio,
        input.encoding ?? 'pcm_s16le',
        input.sampleRate ?? SPEECH_SAMPLE_RATE,
      );
    } catch (err) {
      throw new CloudSpeechError({
        provider,
        code: 'invalid_audio',
        message: err instanceof Error ? err.message : 'Invalid audio encoding.',
        retryable: false,
        cause: err,
      });
    }

    const customWords = normalizeCustomWordEntries(input.customWords);
    const requestedLanguage = input.language ?? settings.defaultLanguage;
    const removeFillers = input.removeFillers ?? settings.removeFillers;

    let rawText = '';
    let detectedLang: string | undefined;
    let modelLabel = DEFAULT_SPEECH_MODELS[provider];

    if (provider === 'local-tinyasr') {
      const res = this.tinyAsrEngine.transcribeFloat32({
        pcm,
        packId: input.packId ?? settings.tinyAsrPackId,
        language: requestedLanguage,
        contextPrompt: input.contextPrompt,
      });
      rawText = res.text.trim();
      detectedLang = res.language;
      modelLabel = `tinyasr:${res.packId}`;
    } else {
      const res = await this.cohereNanoEngine.transcribeFloat32({
        pcm,
        language: requestedLanguage,
        transcriptMode: settings.cohereTranscriptMode,
        signal: input.signal,
      });
      rawText = res.text.trim();
      detectedLang = res.language;
      modelLabel = DEFAULT_SPEECH_MODELS['local-cohere-nano'];
    }

    const effectiveLang = effectiveSpeechLanguage(detectedLang ?? requestedLanguage);
    const aliased = applySpeechAliases(rawText, customWords);
    const text = (
      removeFillers === false
        ? aliased
        : removeSpeechFillerWords(aliased, effectiveLang, input.correctionCue)
    ).trim();

    return {
      text,
      rawText,
      provider,
      model: modelLabel,
      durationMs: Math.max(0, Date.now() - startedAt),
      language: detectedLang,
    };
  }
}

export const defaultSpeechService = new SpeechService();
