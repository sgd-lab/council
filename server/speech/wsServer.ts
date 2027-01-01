import crypto from 'node:crypto';
import type http from 'node:http';
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { getResolvedApiKey } from '../providerKeyStore';
import { CloudSpeech } from './CloudSpeech';
import { SpeechService, defaultSpeechService } from './SpeechService';
import { effectiveSpeechLanguage } from './audio';
import { applySpeechAliases } from './customWords';
import { removeSpeechFillerWords } from './fillerWords';
import { SpeechPostProcessing, defaultSpeechPostProcessing } from './postProcessing';
import type { TinyAsrStreamingSession } from './tinyAsrEngine';
import {
  CloudSpeechError,
  DEFAULT_SPEECH_MODELS,
  MAX_SPEECH_AUDIO_BYTES,
  MAX_SPEECH_SESSION_MS,
  SPEECH_SAMPLE_RATE,
  isLocalSpeechProviderId,
  isSpeechProviderId,
  normalizeCustomWordEntries,
  type SpeechCustomWordEntry,
  type SpeechProviderId,
  type SpeechWsClientMessage,
  type SpeechWsServerMessage,
} from './types';

export const SPEECH_WS_PATH = '/ws/speech';

export interface AttachedSpeechWs {
  readonly wss: WebSocketServer;
  readonly close: () => Promise<void>;
}

interface ActiveSpeechSession {
  readonly sessionId: string;
  provider: SpeechProviderId;
  model: string;
  readonly language?: string;
  readonly packId?: string;
  readonly sampleRate: number;
  readonly removeFillers?: boolean;
  readonly postProcess: boolean;
  readonly customWords?: ReadonlyArray<string | SpeechCustomWordEntry>;
  readonly contextPrompt?: string;
  readonly correctionCue?: string;
  readonly councilId?: string;
  readonly budgetCapUsd?: number | null;
  readonly allowCloudFallback?: boolean;
  readonly retainChunksForLocalFallback: boolean;
  fallbackFrom?: SpeechProviderId;
  readonly abortController: AbortController;
  readonly startedAt: number;
  readonly chunks: Buffer[];
  totalBytes: number;
  finalizing: boolean;
  cancelled: boolean;
  readonly maxTimer: ReturnType<typeof setTimeout>;
  tinyAsrStream?: TinyAsrStreamingSession;
  lastPartialText?: string;
}

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const hashA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function isAllowedWsOrigin(req: IncomingMessage): boolean {
  const hostHeader = String(req.headers.host ?? '').trim().toLowerCase();
  const requestHostname = hostHeader.startsWith('[')
    ? hostHeader.slice(1, hostHeader.indexOf(']'))
    : hostHeader.split(':')[0] ?? '';
  const allowRemoteBind = process.env.COUNCIL_ALLOW_REMOTE_ORIGIN === '1' || process.env.COUNCIL_ALLOW_REMOTE_ORIGIN === 'true';
  if (requestHostname && !isLoopbackHostname(requestHostname) && !allowRemoteBind) {
    return false;
  }
  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  try {
    const parsedOrigin = new URL(originHeader);
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
      return false;
    }
    const originHost = parsedOrigin.hostname.toLowerCase();
    if (isLoopbackHostname(originHost)) {
      return !requestHostname || isLoopbackHostname(requestHostname);
    }
    return allowRemoteBind && Boolean(requestHostname) && originHost === requestHostname;
  } catch {
    return false;
  }
}

function sendJson(ws: WebSocket, payload: SpeechWsServerMessage): void {
  if (ws.readyState !== 1 /* OPEN */) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Socket may have closed concurrently.
  }
}

export interface AttachSpeechWsOptions {
  readonly path?: string;
  readonly apiToken?: string;
  readonly speechService?: SpeechService;
  readonly cloudSpeech?: CloudSpeech;
  readonly postProcessing?: SpeechPostProcessing;
  readonly maxAudioBytes?: number;
  readonly maxSessionMs?: number;
}

/**
 * Mounts `/ws/speech` cleanly alongside `/ws/orchestration`, leaving unrelated upgrade
 * paths (including Vite HMR) untouched. Supports real-time word streaming for local
 * Telegram TinyASR, local Cohere Transcribe 2.0 Nano, and cloud BYOK providers.
 */
export function attachSpeechWebSocket(
  httpServer: http.Server,
  options?: AttachSpeechWsOptions,
): AttachedSpeechWs {
  const wsPath = options?.path ?? SPEECH_WS_PATH;
  const speechService =
    options?.speechService ??
    (options?.cloudSpeech
      ? new SpeechService({ cloudSpeech: options.cloudSpeech })
      : defaultSpeechService);
  const postProcessing = options?.postProcessing ?? defaultSpeechPostProcessing;
  const maxAudioBytes = options?.maxAudioBytes ?? MAX_SPEECH_AUDIO_BYTES;
  const maxSessionMs = options?.maxSessionMs ?? MAX_SPEECH_SESSION_MS;

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  const onUpgrade = (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    let pathname = '';
    let queryToken = '';
    try {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      pathname = parsed.pathname;
      queryToken = parsed.searchParams.get('token')?.trim() ?? '';
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== wsPath) {
      return;
    }

    if (!isAllowedWsOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (options?.apiToken) {
      const authHeader = String(req.headers.authorization ?? '');
      const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? '';
      const supplied = bearer || queryToken;
      if (!supplied || !timingSafeTokenMatch(supplied, options.apiToken)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  };

  httpServer.on('upgrade', onUpgrade);

  wss.on('connection', (ws) => {
    let session: ActiveSpeechSession | null = null;

    const cleanupSession = (abort: boolean) => {
      if (!session) return;
      const active = session;
      session = null;
      clearTimeout(active.maxTimer);
      active.cancelled = active.cancelled || abort;
      if (abort && !active.abortController.signal.aborted) {
        active.abortController.abort(new Error('Speech session cancelled.'));
      }
      if (active.tinyAsrStream) {
        try {
          active.tinyAsrStream.dispose();
        } catch {
          // ignore
        }
        active.tinyAsrStream = undefined;
      }
      active.chunks.length = 0;
    };

    const finalizeSession = async () => {
      if (!session || session.finalizing || session.cancelled) return;
      const active = session;
      active.finalizing = true;
      clearTimeout(active.maxTimer);

      if (active.totalBytes === 0) {
        if (active.tinyAsrStream) {
          active.tinyAsrStream.dispose();
          active.tinyAsrStream = undefined;
        }
        session = null;
        sendJson(ws, {
          type: 'error',
          sessionId: active.sessionId,
          code: 'invalid_audio',
          message: 'No audio frames were received before stop.',
          retryable: false,
        });
        return;
      }

      try {
        let result: {
          text: string;
          rawText: string;
          provider: SpeechProviderId;
          model: string;
          durationMs: number;
          fallbackUsed?: boolean;
          fallbackFrom?: SpeechProviderId;
        };

        if (active.provider === 'local-tinyasr' && active.tinyAsrStream) {
          const streamHandle = active.tinyAsrStream;
          active.tinyAsrStream = undefined;
          try {
            const rawText = streamHandle.finish().trim();
            const customWords = normalizeCustomWordEntries(active.customWords);
            const aliased = applySpeechAliases(rawText, customWords);
            const effLang = effectiveSpeechLanguage(streamHandle.language);
            const text = (
              active.removeFillers === false
                ? aliased
                : removeSpeechFillerWords(aliased, effLang, active.correctionCue)
            ).trim();
            result = {
              text,
              rawText,
              provider: 'local-tinyasr',
              model: `tinyasr:${streamHandle.packId}`,
              durationMs: Math.max(0, Date.now() - active.startedAt),
              ...(active.fallbackFrom ? { fallbackUsed: true, fallbackFrom: active.fallbackFrom } : {}),
            };
            active.chunks.length = 0;
          } catch (tinyFinishErr) {
            const fallbackLocal = active.retainChunksForLocalFallback
              ? speechService.getLocalFallbackProvider('local-tinyasr')
              : null;
            if (!fallbackLocal || active.chunks.length === 0) {
              active.chunks.length = 0;
              throw tinyFinishErr;
            }
            const combined = Buffer.concat(active.chunks, active.totalBytes);
            active.chunks.length = 0;
            const fallbackRes = await speechService.transcribe({
              audio: new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
              sampleRate: active.sampleRate,
              encoding: 'pcm_s16le',
              provider: fallbackLocal,
              language: active.language,
              removeFillers: active.removeFillers,
              customWords: active.customWords,
              contextPrompt: active.contextPrompt,
              correctionCue: active.correctionCue,
              councilId: active.councilId,
              budgetCapUsd: active.budgetCapUsd,
              signal: active.abortController.signal,
            });
            result = {
              ...fallbackRes,
              fallbackUsed: true,
              fallbackFrom: 'local-tinyasr',
            };
          }
        } else {
          const combined = Buffer.concat(active.chunks, active.totalBytes);
          active.chunks.length = 0;
          const transcribed = await speechService.transcribe({
            audio: new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
            sampleRate: active.sampleRate,
            encoding: 'pcm_s16le',
            provider: active.provider,
            model: active.model,
            language: active.language,
            packId: active.packId,
            removeFillers: active.removeFillers,
            customWords: active.customWords,
            contextPrompt: active.contextPrompt,
            correctionCue: active.correctionCue,
            councilId: active.councilId,
            budgetCapUsd: active.budgetCapUsd,
            allowCloudFallback: active.allowCloudFallback,
            signal: active.abortController.signal,
          });
          result = {
            ...transcribed,
            ...(active.fallbackFrom && !transcribed.fallbackUsed
              ? { fallbackUsed: true, fallbackFrom: active.fallbackFrom }
              : {}),
          };
        }

        if (active.cancelled || active.abortController.signal.aborted) {
          return;
        }

        let finalText = result.text;
        if (active.postProcess && finalText.trim().length > 0) {
          const cleaned = await postProcessing.process({
            transcript: finalText,
            provider: result.provider,
            customWords: active.customWords,
            correctionCue: active.correctionCue,
            councilId: active.councilId,
            budgetCapUsd: active.budgetCapUsd,
            signal: active.abortController.signal,
          });
          if (active.cancelled || active.abortController.signal.aborted) {
            return;
          }
          finalText = cleaned.text;
        }

        sendJson(ws, {
          type: 'final',
          sessionId: active.sessionId,
          text: finalText,
          rawText: result.rawText,
          provider: result.provider,
          model: result.model,
          durationMs: result.durationMs,
          ...(result.fallbackUsed ? { fallbackUsed: true, fallbackFrom: result.fallbackFrom } : {}),
        });
      } catch (err) {
        if (active.cancelled || active.abortController.signal.aborted) {
          return;
        }
        if (err instanceof CloudSpeechError) {
          sendJson(ws, {
            type: 'error',
            sessionId: active.sessionId,
            code: err.code,
            message: err.message,
            retryable: err.retryable,
            ...(err.fallbackSuggestion ? { fallbackSuggestion: err.fallbackSuggestion } : {}),
          });
        } else {
          sendJson(ws, {
            type: 'error',
            sessionId: active.sessionId,
            code: 'unavailable',
            message: err instanceof Error ? err.message : 'Speech transcription failed.',
            retryable: true,
          });
        }
      } finally {
        if (session === active) session = null;
      }
    };

    ws.on('close', () => cleanupSession(true));
    ws.on('error', () => cleanupSession(true));

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (!session || session.finalizing || session.cancelled) return;
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        if (buf.byteLength === 0) return;
        if (buf.byteLength % Int16Array.BYTES_PER_ELEMENT !== 0) {
          const sid = session.sessionId;
          cleanupSession(true);
          sendJson(ws, {
            type: 'error',
            sessionId: sid,
            code: 'invalid_audio',
            message: 'PCM16 binary frame must have an even byte length.',
            retryable: false,
          });
          return;
        }
        if (session.totalBytes + buf.byteLength > maxAudioBytes) {
          const sid = session.sessionId;
          cleanupSession(true);
          sendJson(ws, {
            type: 'error',
            sessionId: sid,
            code: 'invalid_audio',
            message: 'Audio session exceeded maximum allowed byte length.',
            retryable: false,
          });
          return;
        }

        session.totalBytes += buf.byteLength;

        if (session.tinyAsrStream) {
          if (session.retainChunksForLocalFallback) {
            session.chunks.push(buf);
          }
          try {
            const update = session.tinyAsrStream.pushPcm16(
              new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
            );
            const liveText = update.fullText.trim();
            if (liveText && liveText !== session.lastPartialText) {
              session.lastPartialText = liveText;
              sendJson(ws, {
                type: 'partial',
                sessionId: session.sessionId,
                text: liveText,
              });
            }
          } catch (err) {
            const fallbackLocal = session.retainChunksForLocalFallback
              ? speechService.getLocalFallbackProvider('local-tinyasr')
              : null;
            if (fallbackLocal) {
              try {
                session.tinyAsrStream.dispose();
              } catch {
                // ignore
              }
              session.tinyAsrStream = undefined;
              session.fallbackFrom = 'local-tinyasr';
              session.provider = fallbackLocal;
              session.model = DEFAULT_SPEECH_MODELS[fallbackLocal];
              return;
            }
            const sid = session.sessionId;
            cleanupSession(true);
            sendJson(ws, {
              type: 'error',
              sessionId: sid,
              code: 'unavailable',
              message: err instanceof Error ? err.message : 'TinyASR streaming failed.',
              retryable: true,
            });
          }
          return;
        }

        session.chunks.push(buf);
        return;
      }

      let msg: SpeechWsClientMessage;
      try {
        const parsed: unknown = JSON.parse(String(data));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          sendJson(ws, {
            type: 'error',
            code: 'invalid_request',
            message: 'JSON frame must be an object.',
            retryable: false,
          });
          return;
        }
        msg = parsed as SpeechWsClientMessage;
      } catch {
        sendJson(ws, {
          type: 'error',
          code: 'invalid_request',
          message: 'Invalid JSON frame.',
          retryable: false,
        });
        return;
      }

      if (msg.type === 'start') {
        cleanupSession(true);
        const sessionId = typeof msg.sessionId === 'string' && msg.sessionId.trim()
          ? msg.sessionId.trim()
          : '';
        if (!sessionId) {
          sendJson(ws, {
            type: 'error',
            code: 'invalid_request',
            message: 'sessionId is required in start frame.',
            retryable: false,
          });
          return;
        }
        if (msg.sampleRate !== SPEECH_SAMPLE_RATE || msg.encoding !== 'pcm_s16le') {
          sendJson(ws, {
            type: 'error',
            sessionId,
            code: 'invalid_request',
            message: `Only sampleRate=${SPEECH_SAMPLE_RATE} and encoding="pcm_s16le" are supported.`,
            retryable: false,
          });
          return;
        }

        let provider: SpeechProviderId | null = null;
        if (msg.provider !== undefined) {
          if (!isSpeechProviderId(msg.provider)) {
            sendJson(ws, {
              type: 'error',
              sessionId,
              code: 'invalid_request',
              message: `Unsupported speech provider "${String(msg.provider)}".`,
              retryable: false,
            });
            return;
          }
          provider = msg.provider;
        } else {
          provider = speechService.resolveDefaultProvider();
        }

        if (!provider) {
          sendJson(ws, {
            type: 'error',
            sessionId,
            code: 'model_not_installed',
            message:
              'No speech engine is configured yet. Download TinyASR or Cohere Transcribe 2.0 Nano, or add a cloud API key.',
            retryable: false,
          });
          return;
        }

        const settings = speechService.modelManager.loadSettings();
        let fallbackFrom: SpeechProviderId | undefined;

        if (isLocalSpeechProviderId(provider)) {
          if (!speechService.modelManager.isModelInstalled(provider)) {
            const localFallback = settings.localFallbackEnabled
              ? speechService.getLocalFallbackProvider(provider)
              : null;
            if (localFallback) {
              fallbackFrom = provider;
              provider = localFallback;
            } else {
              sendJson(ws, {
                type: 'error',
                sessionId,
                code: 'model_not_installed',
                message:
                  provider === 'local-tinyasr'
                    ? 'Telegram TinyASR is not downloaded yet. Open Voice & Speech settings to download it (~34 MB).'
                    : 'Cohere Transcribe 2.0 Nano is not downloaded yet. Open Voice & Speech settings to download it.',
                retryable: false,
              });
              return;
            }
          }
        } else if (!getResolvedApiKey(provider)) {
          const cloudFallback = speechService.getCloudFallbackProvider(provider);
          if (
            cloudFallback &&
            (settings.cloudFallbackMode === 'allow' || msg.allowCloudFallback === true)
          ) {
            fallbackFrom = provider;
            provider = cloudFallback.id;
          } else if (cloudFallback && settings.cloudFallbackMode === 'ask') {
            sendJson(ws, {
              type: 'error',
              sessionId,
              code: 'missing_key',
              message: `Missing API key for speech provider "${provider}".`,
              retryable: true,
              fallbackSuggestion: {
                failedProvider: provider,
                suggestedProvider: cloudFallback.id,
                suggestedLabel: cloudFallback.label,
                suggestedKind: cloudFallback.kind,
                requiresConsent: true,
              },
            });
            return;
          } else {
            sendJson(ws, {
              type: 'error',
              sessionId,
              code: 'missing_key',
              message: `Missing API key for speech provider "${provider}".`,
              retryable: false,
            });
            return;
          }
        }

        let tinyAsrStream: TinyAsrStreamingSession | undefined;
        let model =
          (typeof msg.model === 'string' && !fallbackFrom ? msg.model.trim() : '') ||
          (provider === 'openai' ? settings.openaiModel : DEFAULT_SPEECH_MODELS[provider]);

        if (provider === 'local-tinyasr') {
          try {
            tinyAsrStream = speechService.createTinyAsrStreamingSession({
              packId: typeof msg.packId === 'string' ? msg.packId : settings.tinyAsrPackId,
              language: typeof msg.language === 'string' ? msg.language : settings.defaultLanguage,
              contextPrompt: typeof msg.contextPrompt === 'string' ? msg.contextPrompt : undefined,
            });
            model = `tinyasr:${tinyAsrStream.packId}`;
          } catch (err) {
            const localFallback = settings.localFallbackEnabled
              ? speechService.getLocalFallbackProvider('local-tinyasr')
              : null;
            if (localFallback) {
              fallbackFrom = 'local-tinyasr';
              provider = localFallback;
              model = DEFAULT_SPEECH_MODELS[localFallback];
            } else {
              sendJson(ws, {
                type: 'error',
                sessionId,
                code: err instanceof CloudSpeechError ? err.code : 'unavailable',
                message: err instanceof Error ? err.message : 'Unable to start TinyASR stream.',
                retryable: false,
              });
              return;
            }
          }
        }

        const retainChunksForLocalFallback = Boolean(
          provider === 'local-tinyasr' &&
            settings.localFallbackEnabled &&
            speechService.getLocalFallbackProvider('local-tinyasr'),
        );

        const abortController = new AbortController();
        const maxTimer = setTimeout(() => {
          void finalizeSession();
        }, maxSessionMs);
        maxTimer.unref?.();

        session = {
          sessionId,
          provider,
          model,
          language: typeof msg.language === 'string' ? msg.language : settings.defaultLanguage,
          packId: typeof msg.packId === 'string' ? msg.packId : settings.tinyAsrPackId,
          sampleRate: msg.sampleRate,
          removeFillers: msg.removeFillers ?? settings.removeFillers,
          postProcess: msg.postProcess ?? settings.postProcess,
          customWords: Array.isArray(msg.customWords) ? msg.customWords : undefined,
          contextPrompt:
            typeof msg.contextPrompt === 'string' ? msg.contextPrompt.trim().slice(0, 1000) || undefined : undefined,
          correctionCue:
            typeof msg.correctionCue === 'string' ? msg.correctionCue.trim().slice(0, 500) || undefined : undefined,
          councilId: typeof msg.councilId === 'string' ? msg.councilId : undefined,
          budgetCapUsd:
            typeof msg.budgetCapUsd === 'number' && Number.isFinite(msg.budgetCapUsd) && msg.budgetCapUsd >= 0
              ? msg.budgetCapUsd
              : undefined,
          allowCloudFallback: msg.allowCloudFallback === true ? true : undefined,
          retainChunksForLocalFallback,
          fallbackFrom,
          abortController,
          startedAt: Date.now(),
          chunks: [],
          totalBytes: 0,
          finalizing: false,
          cancelled: false,
          maxTimer,
          tinyAsrStream,
        };

        sendJson(ws, {
          type: 'ready',
          sessionId,
          provider,
          model,
          ...(fallbackFrom ? { fallbackFrom } : {}),
        });
        return;
      }

      if (msg.type === 'stop') {
        void finalizeSession();
        return;
      }

      if (msg.type === 'cancel') {
        cleanupSession(true);
        return;
      }

      sendJson(ws, {
        type: 'error',
        sessionId: session?.sessionId,
        code: 'invalid_request',
        message: `Unknown speech WS message type "${String((msg as { type?: unknown }).type)}".`,
        retryable: false,
      });
    });
  });

  return {
    wss,
    close: async () => {
      httpServer.off('upgrade', onUpgrade);
      for (const client of wss.clients) {
        try {
          client.close();
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
