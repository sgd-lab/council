import express, { Router } from 'express';
import { CloudSpeech, defaultCloudSpeech } from './CloudSpeech';
import { SpeechPostProcessing, defaultSpeechPostProcessing } from './postProcessing';
import {
  CloudSpeechError,
  MAX_SPEECH_AUDIO_BYTES,
  SPEECH_SAMPLE_RATE,
  isSpeechProviderId,
  type SpeechCustomWordEntry,
  type SpeechProviderId,
} from './types';

function errorStatusForCode(code: CloudSpeechError['code']): number {
  switch (code) {
    case 'missing_key':
    case 'rejected_key':
      return 401;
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

export interface SpeechRouterOptions {
  readonly cloudSpeech?: CloudSpeech;
  readonly postProcessing?: SpeechPostProcessing;
}

export function createSpeechRouter(options?: SpeechRouterOptions): Router {
  const router = Router();
  const cloudSpeech = options?.cloudSpeech ?? defaultCloudSpeech;
  const postProcessing = options?.postProcessing ?? defaultSpeechPostProcessing;

  const rawAudioParser = express.raw({
    type: ['audio/pcm', 'audio/wav', 'audio/x-wav', 'audio/wave', 'application/octet-stream'],
    limit: `${Math.ceil(MAX_SPEECH_AUDIO_BYTES / (1024 * 1024))}mb`,
  });

  router.get('/api/speech/providers', (_req, res) => {
    res.json(cloudSpeech.listProviders());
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
      let removeFillers: boolean | undefined;
      let postProcess = false;
      let customWords: ReadonlyArray<string | SpeechCustomWordEntry> | undefined;
      let contextPrompt: string | undefined;
      let correctionCue: string | undefined;
      let councilId: string | undefined;
      let budgetCapUsd: number | null | undefined;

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
        if (req.query.removeFillers === 'false' || req.query.removeFillers === '0') {
          removeFillers = false;
        }
        if (req.query.postProcess === 'true' || req.query.postProcess === '1') {
          postProcess = true;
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
        if (typeof body.removeFillers === 'boolean') removeFillers = body.removeFillers;
        if (body.postProcess === true) postProcess = true;
        if (Array.isArray(body.customWords)) {
          customWords = body.customWords as ReadonlyArray<string | SpeechCustomWordEntry>;
        }
        if (typeof body.contextPrompt === 'string') contextPrompt = body.contextPrompt;
        if (typeof body.correctionCue === 'string') correctionCue = body.correctionCue;
        if (typeof body.councilId === 'string') councilId = body.councilId;
        if (typeof body.budgetCapUsd === 'number') budgetCapUsd = body.budgetCapUsd;
      }

      const abortController = new AbortController();
      const onClose = () => {
        // `req.close` also fires after a normal, fully buffered request body.
        // Abort only when the client disconnected before the request completed.
        if (!req.complete && !res.writableEnded) abortController.abort();
      };
      req.on('close', onClose);
      let result;
      let finalText: string;
      try {
        result = await cloudSpeech.transcribe({
          audio,
          sampleRate,
          encoding,
          provider,
          model,
          language,
          removeFillers,
          customWords,
          contextPrompt,
          correctionCue,
          councilId,
          budgetCapUsd,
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
        req.off('close', onClose);
      }
      if (abortController.signal.aborted || res.writableEnded) return;

      res.json({
        text: finalText,
        rawText: result.rawText,
        provider: result.provider,
        model: result.model,
        durationMs: result.durationMs,
      });
    } catch (err) {
      if (err instanceof CloudSpeechError) {
        res.status(errorStatusForCode(err.code)).json({
          error: err.message,
          code: err.code,
          provider: err.provider,
          retryable: err.retryable,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Speech transcription failed.',
        code: 'unavailable',
      });
    }
  });

  return router;
}
