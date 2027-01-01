import express, { Router } from 'express';
import { z } from 'zod';
import { cleanupUploadedFiles, createDiskUploadMiddleware } from '../uploadTemp';
import { CloudSpeech } from './CloudSpeech';
import { SpeechService, defaultSpeechService } from './SpeechService';
import { decodeAudioFileToPcm16WithFfmpeg } from './audioDecode';
import { getTinyAsrPackById } from './localModelCatalog';
import { SpeechPostProcessing, defaultSpeechPostProcessing } from './postProcessing';
import {
  CLOUD_FALLBACK_MODES,
  CloudSpeechError,
  LOCAL_SPEECH_PROVIDER_IDS,
  MAX_SPEECH_AUDIO_BYTES,
  MAX_SPEECH_UPLOAD_BYTES,
  OPENAI_SPEECH_MODELS,
  SPEECH_PROVIDER_IDS,
  SPEECH_SAMPLE_RATE,
  isLocalSpeechProviderId,
  isSpeechProviderId,
  type SpeechCustomWordEntry,
  type SpeechProviderId,
} from './types';

function errorStatusForCode(code: CloudSpeechError['code']): number {
  switch (code) {
    case 'missing_key':
    case 'rejected_key':
      return 401;
    case 'model_not_installed':
      return 412;
    case 'budget_exceeded':
      return 402;
    case 'air_gap_blocked':
    case 'ssrf_blocked':
      return 403;
    case 'model_unavailable':
      return 404;
    case 'rate_limit':
      return 429;
    case 'invalid_audio':
    case 'invalid_request':
      return 400;
    case 'aborted':
      return 499;
    default:
      return 502;
  }
}

const updateSettingsSchema = z.object({
  defaultProviderId: z.enum(SPEECH_PROVIDER_IDS).nullable().optional(),
  defaultLanguage: z.string().trim().min(1).max(16).optional(),
  tinyAsrPackId: z.string().trim().min(1).max(40).optional(),
  openaiModel: z.enum(OPENAI_SPEECH_MODELS).optional(),
  removeFillers: z.boolean().optional(),
  postProcess: z.boolean().optional(),
  cohereTranscriptMode: z.enum(['clean', 'verbatim']).optional(),
  localFallbackEnabled: z.boolean().optional(),
  cloudFallbackMode: z.enum(CLOUD_FALLBACK_MODES).optional(),
});

const downloadModelSchema = z.object({
  modelId: z.enum(LOCAL_SPEECH_PROVIDER_IDS),
  packId: z.string().trim().min(1).max(40).optional(),
});

const cancelDownloadSchema = z.object({
  modelId: z.enum(LOCAL_SPEECH_PROVIDER_IDS),
});

export interface SpeechRouterOptions {
  readonly speechService?: SpeechService;
  readonly cloudSpeech?: CloudSpeech;
  readonly postProcessing?: SpeechPostProcessing;
}

export function createSpeechRouter(options?: SpeechRouterOptions): Router {
  const router = Router();
  const speechService =
    options?.speechService ??
    (options?.cloudSpeech
      ? new SpeechService({ cloudSpeech: options.cloudSpeech })
      : defaultSpeechService);
  const postProcessing = options?.postProcessing ?? defaultSpeechPostProcessing;

  const rawAudioParser = express.raw({
    type: ['audio/pcm', 'audio/wav', 'audio/x-wav', 'audio/wave', 'application/octet-stream'],
    limit: `${Math.ceil(MAX_SPEECH_AUDIO_BYTES / (1024 * 1024))}mb`,
  });

  const audioFileUpload = createDiskUploadMiddleware({
    maxFileBytes: MAX_SPEECH_UPLOAD_BYTES,
    maxFiles: 1,
  });

  router.get('/api/speech/providers', (_req, res) => {
    res.json(speechService.listProviders());
  });

  router.get('/api/speech/status', (_req, res) => {
    res.json(speechService.getStatus());
  });

  router.put('/api/speech/settings', (req, res) => {
    const parsed = updateSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid speech settings payload.',
        details: parsed.error.issues.map((i) => i.message),
      });
      return;
    }
    if (parsed.data.tinyAsrPackId && !getTinyAsrPackById(parsed.data.tinyAsrPackId)) {
      res.status(400).json({ error: `Unknown TinyASR pack "${parsed.data.tinyAsrPackId}".` });
      return;
    }
    const settings = speechService.updateSettings(parsed.data);
    res.json({
      settings,
      status: speechService.getStatus(),
    });
  });

  router.post('/api/speech/models/download', (req, res) => {
    const parsed = downloadModelSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid model download request.',
        details: parsed.error.issues.map((i) => i.message),
      });
      return;
    }
    const { modelId, packId } = parsed.data;
    if (modelId === 'local-tinyasr' && packId && !getTinyAsrPackById(packId)) {
      res.status(400).json({ error: `Unknown TinyASR language pack "${packId}".` });
      return;
    }

    const manager = speechService.modelManager;
    if (manager.isDownloadBlockedByAirGap()) {
      const airGapMsg =
        'Air-Gap Mode is active — outbound model downloads are blocked. Disable Air-Gap Mode in Settings → Privacy to download local speech models, then re-enable it afterward.';
      res.status(403).json({
        error: airGapMsg,
        code: 'ERR_AIR_GAP_VIOLATION',
      });
      return;
    }

    const promise =
      modelId === 'local-tinyasr'
        ? manager.downloadTinyAsr(packId)
        : manager.downloadCohereNano();

    // Let download run asynchronously; clients follow live progress via SSE or status polling.
    void promise.catch((err) => {
      console.warn(`[speech] Background model download (${modelId}) failed:`, err);
    });

    const state = manager.getDownloadState(modelId) ?? {
      modelId,
      packId,
      phase: 'downloading' as const,
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 0,
      currentFile: '',
      message: 'Starting download…',
      updatedAt: Date.now(),
    };
    res.status(202).json({ accepted: true, downloadState: state });
  });

  router.post('/api/speech/models/cancel', (req, res) => {
    const parsed = cancelDownloadSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid cancel request.' });
      return;
    }
    const cancelled = speechService.modelManager.cancelDownload(parsed.data.modelId);
    res.json({ cancelled, status: speechService.getStatus() });
  });

  router.delete('/api/speech/models/:modelId', async (req, res) => {
    const modelId = req.params.modelId;
    if (!isLocalSpeechProviderId(modelId)) {
      res.status(400).json({ error: `Unknown local speech model "${modelId}".` });
      return;
    }
    const packId =
      typeof req.query.packId === 'string' && req.query.packId.trim()
        ? req.query.packId.trim()
        : undefined;
    if (packId && !getTinyAsrPackById(packId)) {
      res.status(400).json({ error: `Unknown TinyASR pack "${packId}".` });
      return;
    }
    try {
      await speechService.modelManager.deleteModel(modelId, packId);
      res.json({ deleted: true, status: speechService.getStatus() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to remove local speech model.',
      });
    }
  });

  router.get('/api/speech/models/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const buildDownloadsRecord = () => {
      const record: Record<string, ReturnType<typeof speechService.modelManager.getAllDownloadStates>[number]> = {};
      for (const item of speechService.modelManager.getAllDownloadStates()) {
        record[item.modelId] = item;
      }
      return record;
    };

    writeEvent('snapshot', {
      downloads: buildDownloadsRecord(),
      status: speechService.getStatus(),
    });

    const unsubscribe = speechService.modelManager.subscribeProgress((state) => {
      writeEvent('progress', state);
      if (state.phase === 'ready' || state.phase === 'error' || state.phase === 'cancelled') {
        writeEvent('snapshot', {
          downloads: buildDownloadsRecord(),
          status: speechService.getStatus(),
        });
      }
    });

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 20_000);
    heartbeat.unref?.();

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  router.post('/api/speech/transcribe', rawAudioParser, async (req, res) => {
    try {
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      let audio: Uint8Array;
      let encoding: 'pcm_s16le' | 'wav' | 'float32' = 'pcm_s16le';
      let sampleRate = SPEECH_SAMPLE_RATE;
      let provider: SpeechProviderId | undefined;
      let model: string | undefined;
      let language: string | undefined;
      let packId: string | undefined;
      let removeFillers: boolean | undefined;
      let postProcess = false;
      let customWords: ReadonlyArray<string | SpeechCustomWordEntry> | undefined;
      let contextPrompt: string | undefined;
      let correctionCue: string | undefined;
      let councilId: string | undefined;
      let budgetCapUsd: number | null | undefined;
      let allowCloudFallback: boolean | undefined;

      if (Buffer.isBuffer(req.body)) {
        audio = new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength);
        if (contentType.includes('wav')) encoding = 'wav';
        const qRate = Number(req.query.sampleRate ?? req.headers['x-sample-rate'] ?? SPEECH_SAMPLE_RATE);
        if (Number.isFinite(qRate) && qRate > 0) sampleRate = Math.floor(qRate);
        const qProv = req.query.provider ?? req.headers['x-speech-provider'];
        if (typeof qProv === 'string' && qProv.trim()) {
          if (!isSpeechProviderId(qProv.trim())) {
            res.status(400).json({ error: `Unsupported speech provider "${qProv}".` });
            return;
          }
          provider = qProv.trim() as SpeechProviderId;
        }
        const qModel = req.query.model ?? req.headers['x-speech-model'];
        if (typeof qModel === 'string' && qModel.trim()) model = qModel.trim();
        const qLang = req.query.language;
        if (typeof qLang === 'string' && qLang.trim()) language = qLang.trim();
        const qPack = req.query.packId;
        if (typeof qPack === 'string' && qPack.trim()) packId = qPack.trim();
        if (req.query.removeFillers === 'false' || req.query.removeFillers === '0') {
          removeFillers = false;
        }
        if (req.query.postProcess === 'true' || req.query.postProcess === '1') {
          postProcess = true;
        }
        if (req.query.allowCloudFallback === 'true' || req.query.allowCloudFallback === '1') {
          allowCloudFallback = true;
        }
        if (typeof req.query.contextPrompt === 'string') contextPrompt = req.query.contextPrompt;
      } else {
        const body = (req.body ?? {}) as Record<string, unknown>;
        if (typeof body.audioBase64 !== 'string' || !body.audioBase64.trim()) {
          res.status(400).json({ error: 'audioBase64 or raw audio/pcm|audio/wav body is required.' });
          return;
        }
        audio = Buffer.from(body.audioBase64, 'base64');
        if (body.encoding === 'wav' || body.encoding === 'float32' || body.encoding === 'pcm_s16le') {
          encoding = body.encoding;
        }
        if (typeof body.sampleRate === 'number' && Number.isFinite(body.sampleRate) && body.sampleRate > 0) {
          sampleRate = Math.floor(body.sampleRate);
        }
        if (body.provider !== undefined && body.provider !== null && body.provider !== '') {
          if (!isSpeechProviderId(body.provider)) {
            res.status(400).json({ error: `Unsupported speech provider "${String(body.provider)}".` });
            return;
          }
          provider = body.provider;
        }
        if (typeof body.model === 'string' && body.model.trim()) model = body.model.trim();
        if (typeof body.language === 'string' && body.language.trim()) language = body.language.trim();
        if (typeof body.packId === 'string' && body.packId.trim()) packId = body.packId.trim();
        if (typeof body.removeFillers === 'boolean') removeFillers = body.removeFillers;
        if (body.postProcess === true) postProcess = true;
        if (body.allowCloudFallback === true) allowCloudFallback = true;
        if (Array.isArray(body.customWords)) {
          customWords = body.customWords as ReadonlyArray<string | SpeechCustomWordEntry>;
        }
        if (typeof body.contextPrompt === 'string') contextPrompt = body.contextPrompt;
        if (typeof body.correctionCue === 'string') correctionCue = body.correctionCue;
        if (typeof body.councilId === 'string') councilId = body.councilId;
        if (typeof body.budgetCapUsd === 'number' && Number.isFinite(body.budgetCapUsd) && body.budgetCapUsd >= 0) {
          budgetCapUsd = body.budgetCapUsd;
        }
      }

      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) abortController.abort();
      };
      res.on('close', onClose);
      let result;
      let finalText: string;
      try {
        result = await speechService.transcribe({
          audio,
          sampleRate,
          encoding,
          provider,
          model,
          language,
          packId,
          removeFillers,
          customWords,
          contextPrompt,
          correctionCue,
          councilId,
          budgetCapUsd,
          allowCloudFallback,
          signal: abortController.signal,
        });

        finalText = result.text;
        if (postProcess && finalText.trim().length > 0 && !abortController.signal.aborted) {
          const cleaned = await postProcessing.process({
            transcript: finalText,
            provider: result.provider,
            customWords,
            correctionCue,
            councilId,
            budgetCapUsd,
            signal: abortController.signal,
          });
          finalText = cleaned.text;
        }
      } finally {
        res.off('close', onClose);
      }
      if (abortController.signal.aborted || res.writableEnded) return;

      res.json({
        text: finalText,
        rawText: result.rawText,
        provider: result.provider,
        model: result.model,
        durationMs: result.durationMs,
        ...(result.language ? { language: result.language } : {}),
        ...(result.fallbackUsed ? { fallbackUsed: true, fallbackFrom: result.fallbackFrom } : {}),
      });
    } catch (err) {
      if (res.headersSent || res.writableEnded) return;
      if (err instanceof CloudSpeechError) {
        res.status(errorStatusForCode(err.code)).json({
          error: err.message,
          code: err.code,
          provider: err.provider,
          retryable: err.retryable,
          ...(err.fallbackSuggestion ? { fallbackSuggestion: err.fallbackSuggestion } : {}),
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Speech transcription failed.',
        code: 'unavailable',
      });
    }
  });

  /**
   * Multipart audio file upload transcription (`.wav`, `.mp3`, `.m4a`, `.ogg`, `.webm`, `.flac`).
   * Streams uploaded file to disk via `server/uploadTemp.ts`, decodes to 16 kHz mono PCM16 via
   * ffmpeg (`shell: false`), transcribes with TinyASR / Cohere Nano / Cloud, and unlinks temp file.
   */
  router.post(
    '/api/speech/transcribe-file',
    audioFileUpload.single('file'),
    async (req, res) => {
      const file = req.file;
      try {
        if (!file || !file.path) {
          res.status(400).json({ error: 'An audio file upload ("file") is required.' });
          return;
        }

        const body = (req.body ?? {}) as Record<string, unknown>;
        let provider: SpeechProviderId | undefined;
        if (typeof body.provider === 'string' && body.provider.trim()) {
          if (!isSpeechProviderId(body.provider.trim())) {
            res.status(400).json({ error: `Unsupported speech provider "${body.provider}".` });
            return;
          }
          provider = body.provider.trim() as SpeechProviderId;
        }
        const language =
          typeof body.language === 'string' && body.language.trim() ? body.language.trim() : undefined;
        const packId =
          typeof body.packId === 'string' && body.packId.trim() ? body.packId.trim() : undefined;
        const removeFillers =
          body.removeFillers === 'false' || body.removeFillers === false ? false : undefined;
        const contextPrompt =
          typeof body.contextPrompt === 'string' ? body.contextPrompt : undefined;
        const allowCloudFallback =
          body.allowCloudFallback === 'true' || body.allowCloudFallback === true ? true : undefined;

        const abortController = new AbortController();
        const onClose = () => {
          if (!res.writableEnded) abortController.abort();
        };
        res.on('close', onClose);

        try {
          const pcm16 = await decodeAudioFileToPcm16WithFfmpeg(file.path, {
            signal: abortController.signal,
          });
          if (abortController.signal.aborted || res.writableEnded || res.headersSent) return;
          if (pcm16.byteLength === 0) {
            res.status(400).json({ error: 'Uploaded audio file contains no decodable audio.' });
            return;
          }

          const result = await speechService.transcribe({
            audio: pcm16,
            sampleRate: SPEECH_SAMPLE_RATE,
            encoding: 'pcm_s16le',
            provider,
            language,
            packId,
            removeFillers,
            contextPrompt,
            allowCloudFallback,
            signal: abortController.signal,
          });

          if (abortController.signal.aborted || res.writableEnded) return;
          res.json({
            text: result.text,
            rawText: result.rawText,
            provider: result.provider,
            model: result.model,
            durationMs: result.durationMs,
            fileName: file.originalname,
            ...(result.language ? { language: result.language } : {}),
            ...(result.fallbackUsed ? { fallbackUsed: true, fallbackFrom: result.fallbackFrom } : {}),
          });
        } finally {
          res.off('close', onClose);
        }
      } catch (err) {
        if (res.headersSent || res.writableEnded) return;
        if (err instanceof CloudSpeechError) {
          res.status(errorStatusForCode(err.code)).json({
            error: err.message,
            code: err.code,
            provider: err.provider,
            retryable: err.retryable,
            ...(err.fallbackSuggestion ? { fallbackSuggestion: err.fallbackSuggestion } : {}),
          });
          return;
        }
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Audio file transcription failed.',
          code: 'unavailable',
        });
      } finally {
        if (file) {
          await cleanupUploadedFiles([file]);
        }
      }
    },
  );

  return router;
}
