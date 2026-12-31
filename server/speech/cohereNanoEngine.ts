import { COHERE_NANO_LANGUAGES, COHERE_NANO_REPO_ID } from './localModelCatalog';
import {
  LocalSpeechModelManager,
  defaultLocalSpeechModelManager,
} from './localModelManager';
import { CloudSpeechError } from './types';

const IDLE_EVICT_MS = 10 * 60 * 1000; // Free ONNX weights from RAM after 10 min idle
const SUPPORTED_LANG_SET = new Set(COHERE_NANO_LANGUAGES.map((l) => l.code));

type AsrPipelineFn = ((
  audio: Float32Array,
  options?: Record<string, unknown>,
) => Promise<{ text?: string } | Array<{ text?: string }>>) & {
  dispose: () => Promise<void>;
};

export class CohereNanoEngine {
  private readonly manager: LocalSpeechModelManager;
  private pipelinePromise: Promise<AsrPipelineFn> | null = null;
  private activePipeline: AsrPipelineFn | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(manager: LocalSpeechModelManager = defaultLocalSpeechModelManager) {
    this.manager = manager;
    this.manager.registerDisposeHook('local-cohere-nano', () => this.dispose());
  }

  private bumpIdleEviction(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.dispose();
    }, IDLE_EVICT_MS);
    this.idleTimer.unref?.();
  }

  private async ensurePipeline(): Promise<AsrPipelineFn> {
    const manifest = this.manager.readCohereManifest();
    if (!manifest) {
      throw new CloudSpeechError({
        provider: 'local-cohere-nano',
        code: 'model_not_installed',
        message: 'Cohere Transcribe 2.0 Nano is not installed yet. Download it in Settings > Voice & Speech.',
        retryable: false,
      });
    }

    if (this.activePipeline) {
      this.bumpIdleEviction();
      return this.activePipeline;
    }

    if (!this.pipelinePromise) {
      this.pipelinePromise = (async () => {
        const transformers = await import('@huggingface/transformers');
        const pipe = (await transformers.pipeline(
          'automatic-speech-recognition',
          COHERE_NANO_REPO_ID,
          {
            dtype: manifest.dtype,
            cache_dir: this.manager.getCohereNanoDir(),
            local_files_only: true,
          },
        )) as unknown as AsrPipelineFn;
        this.activePipeline = pipe;
        this.bumpIdleEviction();
        return pipe;
      })().catch((err) => {
        this.pipelinePromise = null;
        throw new CloudSpeechError({
          provider: 'local-cohere-nano',
          code: 'unavailable',
          message: `Failed to load Cohere Transcribe 2.0 Nano: ${
            err instanceof Error ? err.message : String(err)
          }`,
          retryable: false,
          cause: err,
        });
      });
    }

    return this.pipelinePromise;
  }

  async transcribeFloat32(options: {
    readonly pcm: Float32Array;
    readonly language?: string;
    readonly transcriptMode?: 'clean' | 'verbatim';
    readonly signal?: AbortSignal;
  }): Promise<{ readonly text: string; readonly language?: string }> {
    if (options.signal?.aborted) {
      throw new CloudSpeechError({
        provider: 'local-cohere-nano',
        code: 'aborted',
        message: 'Transcription aborted.',
        retryable: false,
      });
    }

    const pipe = await this.ensurePipeline();
    if (options.signal?.aborted) {
      throw new CloudSpeechError({
        provider: 'local-cohere-nano',
        code: 'aborted',
        message: 'Transcription aborted.',
        retryable: false,
      });
    }

    const cleanLang = (options.language ?? '').trim().toLowerCase().split(/[-_]/, 1)[0] ?? '';
    const langOption =
      cleanLang && cleanLang !== 'auto' && SUPPORTED_LANG_SET.has(cleanLang)
        ? cleanLang
        : undefined;

    const callOptions: Record<string, unknown> = {
      transcript_mode: options.transcriptMode ?? 'clean',
      ...(langOption ? { language: langOption } : {}),
    };

    const output = await pipe(options.pcm, callOptions);
    this.bumpIdleEviction();

    const text = Array.isArray(output)
      ? output
          .map((o) => (typeof o?.text === 'string' ? o.text.trim() : ''))
          .filter(Boolean)
          .join(' ')
          .trim()
      : typeof output?.text === 'string'
        ? output.text.trim()
        : '';

    return {
      text,
      language: langOption,
    };
  }

  async dispose(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const pipe = this.activePipeline;
    this.activePipeline = null;
    this.pipelinePromise = null;
    if (pipe) {
      try {
        await pipe.dispose();
      } catch {
        // ignore dispose errors
      }
    }
  }
}

export const defaultCohereNanoEngine = new CohereNanoEngine();
