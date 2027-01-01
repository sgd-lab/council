import crypto from 'node:crypto';
import type http from 'node:http';
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Orchestrator, ThreadStreamSubscription } from './Orchestrator';
import type { OrchestrationCommand, ThreadId, ThreadStreamItem } from './types';

export const ORCHESTRATION_WS_PATH = '/ws/orchestration';

export interface OrchestrationWsRequest {
  readonly id?: string | number;
  readonly method:
    | 'ping'
    | 'dispatchCommand'
    | 'getThreadProjection'
    | 'getThreadFamily'
    | 'listSubagents'
    | 'listThreads'
    | 'delegateTasks'
    | 'steerThread'
    | 'retrySubagent'
    | 'stopSubagent'
    | 'stopWave'
    | 'respondToRequest'
    | 'interruptThread'
    | 'forceStopThread'
    | 'subscribeThread'
    | 'unsubscribeThread'
    | 'getStats';
  readonly params?: Record<string, unknown>;
}

export interface AttachedOrchestrationWs {
  readonly wss: WebSocketServer;
  readonly close: () => Promise<void>;
}

const MAX_WS_SUBSCRIPTIONS = 64;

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

const MAX_WS_BUFFERED_BYTES = 8 * 1024 * 1024;

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState !== 1 /* OPEN */) return;
  if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
    try {
      ws.close(1011, 'Backpressure exceeded');
    } catch {
      // Socket may have closed concurrently.
    }
    return;
  }
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Socket may have closed concurrently.
  }
}

export function attachOrchestrationWebSocket(
  httpServer: http.Server,
  orchestrator: Orchestrator,
  options?: {
    readonly path?: string;
    readonly apiToken?: string;
  },
): AttachedOrchestrationWs {
  const wsPath = options?.path ?? ORCHESTRATION_WS_PATH;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 4 * 1024 * 1024,
    perMessageDeflate: {
      zlibDeflateOptions: {
        chunkSize: 1024,
        memLevel: 7,
        level: 1,
      },
      zlibInflateOptions: {
        chunkSize: 10 * 1024,
      },
      clientNoContextTakeover: true,
      serverNoContextTakeover: true,
      concurrencyLimit: 10,
      threshold: 1024,
    },
  });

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
      // Leave unrelated upgrades (e.g. Vite HMR) completely untouched.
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
    const subscriptions = new Map<string, ThreadStreamSubscription>();
    const subscriptionGen = new Map<string, number>();
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      for (const sub of subscriptions.values()) {
        sub.unsubscribe();
      }
      subscriptions.clear();
      subscriptionGen.clear();
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);

    ws.on('message', (raw) => {
      void (async () => {
        let req: OrchestrationWsRequest;
        try {
          req = JSON.parse(String(raw)) as OrchestrationWsRequest;
        } catch {
          sendJson(ws, { ok: false, error: 'Invalid JSON frame.' });
          return;
        }
        const id = req.id;
        const params = req.params ?? {};
        try {
          switch (req.method) {
            case 'ping':
              sendJson(ws, { id, ok: true, result: { pong: true, ts: Date.now() } });
              return;

            case 'getStats':
              sendJson(ws, { id, ok: true, result: orchestrator.getStats() });
              return;

            case 'dispatchCommand': {
              const command = params.command as OrchestrationCommand | undefined;
              if (!command || typeof command.type !== 'string') {
                throw new Error('params.command with valid type is required.');
              }
              const result = await orchestrator.dispatch(command);
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'getThreadProjection': {
              const threadId = String(params.threadId ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              const projection = await orchestrator.getThreadProjection(threadId);
              sendJson(ws, { id, ok: true, result: projection });
              return;
            }

            case 'getThreadFamily': {
              const threadId = String(params.threadId ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              const family = await orchestrator.getThreadFamily(threadId);
              sendJson(ws, { id, ok: true, result: family });
              return;
            }

            case 'listSubagents': {
              const threadId = typeof params.threadId === 'string' ? params.threadId.trim() : '';
              const councilId = typeof params.councilId === 'string' ? params.councilId.trim() : '';
              const result = threadId
                ? await orchestrator.getSubagentFamily(threadId)
                : councilId
                  ? await orchestrator.getCouncilSubagents(councilId)
                  : null;
              if (!result) throw new Error('params.threadId or params.councilId is required.');
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'steerThread': {
              const threadId = String(params.threadId ?? '').trim();
              const text = String(params.text ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              if (!text) throw new Error('params.text is required.');
              const result = await orchestrator.dispatch({
                type: 'thread.steer',
                commandId:
                  typeof params.commandId === 'string' && params.commandId.trim()
                    ? params.commandId.trim()
                    : `ws-steer-${crypto.randomBytes(4).toString('hex')}`,
                threadId,
                messageId:
                  typeof params.messageId === 'string' && params.messageId.trim()
                    ? params.messageId.trim()
                    : `msg-${crypto.randomBytes(6).toString('hex')}`,
                text,
                attachments: Array.isArray(params.attachments)
                  ? (params.attachments as Parameters<Orchestrator['dispatch']>[0] extends infer C
                      ? C extends { type: 'thread.steer'; attachments?: infer A }
                        ? A
                        : never
                      : never)
                  : undefined,
                modelSelection: params.modelSelection as
                  | (OrchestrationCommand extends infer C
                      ? C extends { type: 'thread.steer'; modelSelection?: infer M }
                        ? M
                        : never
                      : never)
                  | undefined,
              });
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'retrySubagent': {
              const threadId = String(params.threadId ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              const result = await orchestrator.retrySubagentThread({
                threadId,
                modelSelection: params.modelSelection as Parameters<Orchestrator['retrySubagentThread']>[0]['modelSelection'],
                promptOverride:
                  typeof params.promptOverride === 'string' ? params.promptOverride : undefined,
                commandId:
                  typeof params.commandId === 'string' && params.commandId.trim()
                    ? params.commandId.trim()
                    : `ws-retry-${crypto.randomBytes(4).toString('hex')}`,
              });
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'stopSubagent': {
              const threadId = String(params.threadId ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              const result = await orchestrator.dispatch({
                type: 'thread.interrupt',
                commandId:
                  typeof params.commandId === 'string' && params.commandId.trim()
                    ? params.commandId.trim()
                    : `ws-stop-${crypto.randomBytes(4).toString('hex')}`,
                threadId,
                reason: typeof params.reason === 'string' ? params.reason : 'Stopped by user',
                cascadeChildren: false,
              });
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'stopWave': {
              const threadId = String(params.threadId ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              const wavePhase =
                typeof params.wavePhase === 'string' && params.wavePhase.trim()
                  ? params.wavePhase.trim()
                  : undefined;
              const result = await orchestrator.dispatch({
                type: 'thread.interrupt',
                commandId:
                  typeof params.commandId === 'string' && params.commandId.trim()
                    ? params.commandId.trim()
                    : `ws-wave-${crypto.randomBytes(4).toString('hex')}`,
                threadId,
                reason: typeof params.reason === 'string' ? params.reason : 'Wave stopped by user',
                cascadeChildren: true,
                wavePhase,
              });
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'respondToRequest': {
              const threadId = String(params.threadId ?? '').trim();
              const requestId = String(params.requestId ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              if (!requestId) throw new Error('params.requestId is required.');
              const rawDecision = String(params.decision ?? 'answered').trim();
              const decision: 'approved' | 'rejected' | 'answered' =
                rawDecision === 'approved' || rawDecision === 'rejected' ? rawDecision : 'answered';
              const result = await orchestrator.dispatch({
                type: 'runtime-request.respond',
                commandId:
                  typeof params.commandId === 'string' && params.commandId.trim()
                    ? params.commandId.trim()
                    : `ws-rreq-${crypto.randomBytes(4).toString('hex')}`,
                threadId,
                requestId,
                decision,
                response: typeof params.response === 'string' ? params.response : undefined,
                answeredBy: typeof params.answeredBy === 'string' ? params.answeredBy : 'user',
              });
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'listThreads': {
              const threads = await orchestrator.listThreads({
                councilId: typeof params.councilId === 'string' ? params.councilId : undefined,
                parentThreadId:
                  typeof params.parentThreadId === 'string' ? params.parentThreadId : undefined,
                limit: typeof params.limit === 'number' ? params.limit : undefined,
              });
              sendJson(ws, { id, ok: true, result: threads });
              return;
            }

            case 'interruptThread':
            case 'forceStopThread': {
              const threadId = String(params.threadId ?? '').trim();
              if (!threadId) throw new Error('params.threadId is required.');
              const result = await orchestrator.dispatch({
                type: req.method === 'forceStopThread' ? 'thread.force-stop' : 'thread.interrupt',
                commandId:
                  typeof params.commandId === 'string' && params.commandId.trim()
                    ? params.commandId.trim()
                    : `ws-int-${crypto.randomBytes(4).toString('hex')}`,
                threadId,
                reason: typeof params.reason === 'string' ? params.reason : undefined,
              });
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'delegateTasks': {
              const result = await orchestrator.delegateTasks(params as unknown as Parameters<Orchestrator['delegateTasks']>[0]);
              sendJson(ws, { id, ok: true, result });
              return;
            }

            case 'subscribeThread': {
              const threadId = String(params.threadId ?? '').trim() as ThreadId;
              if (!threadId) throw new Error('params.threadId is required.');
              const subId =
                typeof params.subscriptionId === 'string' && params.subscriptionId.trim()
                  ? params.subscriptionId.trim()
                  : `sub:${threadId}`;
              if (!subscriptions.has(subId) && subscriptions.size >= MAX_WS_SUBSCRIPTIONS) {
                throw new Error(`Maximum concurrent subscriptions (${MAX_WS_SUBSCRIPTIONS}) exceeded.`);
              }
              subscriptions.get(subId)?.unsubscribe();
              subscriptions.delete(subId);
              const nextGen = (subscriptionGen.get(subId) ?? 0) + 1;
              subscriptionGen.set(subId, nextGen);
              const sub = await orchestrator.subscribeThread(
                {
                  threadId,
                  afterSequence:
                    typeof params.afterSequence === 'number' ? params.afterSequence : undefined,
                  requestCompletionMarker: params.requestCompletionMarker !== false,
                  acceptTextDeltas: params.acceptTextDeltas !== false,
                },
                (items: ReadonlyArray<ThreadStreamItem>) => {
                  sendJson(ws, {
                    type: 'thread.stream',
                    subscriptionId: subId,
                    threadId,
                    items,
                  });
                },
                (err) => {
                  sendJson(ws, {
                    type: 'thread.stream.error',
                    subscriptionId: subId,
                    threadId,
                    error: err.message,
                  });
                },
              );
              if (closed || ws.readyState !== 1 || subscriptionGen.get(subId) !== nextGen) {
                sub.unsubscribe();
                return;
              }
              subscriptions.set(subId, sub);
              sendJson(ws, { id, ok: true, result: { subscriptionId: subId, threadId } });
              return;
            }

            case 'unsubscribeThread': {
              const subId = String(params.subscriptionId ?? '').trim();
              if (subId) {
                subscriptionGen.set(subId, (subscriptionGen.get(subId) ?? 0) + 1);
              }
              const existing = subscriptions.get(subId);
              if (existing) {
                existing.unsubscribe();
                subscriptions.delete(subId);
              }
              sendJson(ws, { id, ok: true, result: { unsubscribed: Boolean(existing) } });
              return;
            }

            default:
              sendJson(ws, { id, ok: false, error: `Unknown method: ${String(req.method)}` });
          }
        } catch (err) {
          sendJson(ws, {
            id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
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
