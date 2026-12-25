import type { Response } from 'express';
import type { CouncilSession } from '../../src/council/types';
import {
  computeSessionDelta,
  type ChatTokenDeltaPacket,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../src/council/sseDelta';

export const DEFAULT_SSE_HISTORY_LIMIT = 200;
export const DEFAULT_SSE_HISTORY_MAX_BYTES = 8 * 1024 * 1024;
export const DEFAULT_SSE_HEARTBEAT_MS = 20_000;
export const SSE_WINDOW_MAX_CHAT_TURNS = 60;
export const SSE_WINDOW_MAX_BOARD_POSTS = 100;
export const SSE_MAX_BACKPRESSURE_FRAMES = 200;
export const SSE_MAX_BACKPRESSURE_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_TOOL_PAYLOAD_CHARS = 400;

export interface SseHubOptions {
  historyLimit?: number;
  maxHistoryBytes?: number;
  heartbeatIntervalMs?: number;
  windowChatLimit?: number;
  windowBoardLimit?: number;
  onSeqAdvance?: (councilId: string, seq: number) => void;
}

export interface SseRegisterOptions {
  legacy?: boolean;
  lastEventId?: number | string | null;
  initialSeq?: number;
}

export interface SseBufferedEvent {
  seq: number;
  eventName: 'session_snapshot' | 'session_delta' | 'chat_token_delta';
  payloadJson: string;
  bytes: number;
}

interface PendingClientFrame {
  seq: number;
  eventName: string;
  payloadJson: string;
  bytes: number;
}

export interface SseClientEntry {
  res: Response;
  legacy: boolean;
  backpressured: boolean;
  needsSnapshotResync: boolean;
  pendingFrames: PendingClientFrame[];
  pendingBytes: number;
  onDrain: (() => void) | null;
  cleanup: () => void;
}

export interface SseFlushStats {
  seq: number;
  prevSeq: number;
  clientCount: number;
  deltaBytes: number;
  snapshotBytes: number;
  skipped: boolean;
}

export interface SseTokenDeltaInput {
  councilId: string;
  messageId: string;
  runId: string;
  offset: number;
  delta: string;
}

export interface SseSessionHub {
  registerClient: (
    session: CouncilSession,
    res: Response,
    options?: SseRegisterOptions,
  ) => () => void;
  hasClients: (councilId: string) => boolean;
  flushBroadcast: (session: CouncilSession) => SseFlushStats | null;
  scheduleBroadcast: (
    session: CouncilSession,
    options?: { immediate?: boolean; debounceMs?: number },
  ) => void;
  emitTokenDelta: (input: SseTokenDeltaInput) => number;
  closeCouncilClients: (councilId: string) => void;
  getSeq: (councilId: string) => number;
  setInitialSeq: (councilId: string, seq: number) => void;
  getHistorySize: (councilId: string) => number;
  getHistoryBytes: (councilId: string) => number;
  getActiveHeartbeatCount: () => number;
}

export function parseLastEventId(raw: number | string | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function slimToolPayload(val: unknown): unknown {
  if (val === undefined || val === null) return val;
  if (typeof val === 'object' && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    if (typeof obj.artifactId === 'string' && typeof obj.preview === 'string') {
      return { artifactId: obj.artifactId, preview: obj.preview.slice(0, MAX_INLINE_TOOL_PAYLOAD_CHARS) };
    }
  }
  return val;
}

export function buildWindowedWireSession(
  session: CouncilSession,
  options?: { chatLimit?: number; boardLimit?: number },
): CouncilSession {
  const chatLimit = Math.max(1, options?.chatLimit ?? SSE_WINDOW_MAX_CHAT_TURNS);
  const boardLimit = Math.max(1, options?.boardLimit ?? SSE_WINDOW_MAX_BOARD_POSTS);

  const chatWindow =
    Array.isArray(session.chat) && session.chat.length > chatLimit
      ? session.chat.slice(-chatLimit)
      : session.chat;
  const boardWindow =
    Array.isArray(session.board) && session.board.length > boardLimit
      ? session.board.slice(-boardLimit)
      : session.board;

  const slimMembers = Array.isArray(session.members)
    ? session.members.map((m) => {
        if (!Array.isArray(m.conversation) || m.conversation.length === 0) return m;
        let mutated = false;
        const nextConv = m.conversation.map((entry) => {
          const nextArgs = slimToolPayload(entry.toolArgs);
          const nextRes = slimToolPayload(entry.toolResult);
          if (nextArgs !== entry.toolArgs || nextRes !== entry.toolResult) {
            mutated = true;
            return {
              ...entry,
              toolArgs: nextArgs as Record<string, unknown> | undefined,
              toolResult: nextRes,
            };
          }
          return entry;
        });
        return mutated ? { ...m, conversation: nextConv } : m;
      })
    : session.members;

  const shallowWindow: CouncilSession = {
    ...session,
    chat: chatWindow,
    board: boardWindow,
    members: slimMembers,
  };

  try {
    return structuredClone(shallowWindow);
  } catch {
    return JSON.parse(JSON.stringify(shallowWindow)) as CouncilSession;
  }
}

function formatSseFrame(seq: number, eventName: string, payloadJson: string): string {
  return `id: ${seq}\nevent: ${eventName}\ndata: ${payloadJson}\n\n`;
}

function writeRawSseFrame(
  res: Response,
  frame: string,
): { ok: boolean; backpressured: boolean } {
  if (res.writableEnded || res.destroyed) return { ok: false, backpressured: false };
  try {
    const flushed = res.write(frame);
    return { ok: true, backpressured: flushed === false };
  } catch {
    return { ok: false, backpressured: false };
  }
}

function writeSseHeartbeat(res: Response): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(': keep-alive\n\n');
    return true;
  } catch {
    return false;
  }
}

export function createSseSessionHub(hubOptions?: SseHubOptions): SseSessionHub {
  const historyLimit = Math.max(1, Math.floor(hubOptions?.historyLimit ?? DEFAULT_SSE_HISTORY_LIMIT));
  const maxHistoryBytes = Math.max(1024, Math.floor(hubOptions?.maxHistoryBytes ?? DEFAULT_SSE_HISTORY_MAX_BYTES));
  const heartbeatIntervalMs =
    hubOptions?.heartbeatIntervalMs !== undefined
      ? Math.max(0, Math.floor(hubOptions.heartbeatIntervalMs))
      : DEFAULT_SSE_HEARTBEAT_MS;
  const windowChatLimit = Math.max(1, Math.floor(hubOptions?.windowChatLimit ?? SSE_WINDOW_MAX_CHAT_TURNS));
  const windowBoardLimit = Math.max(1, Math.floor(hubOptions?.windowBoardLimit ?? SSE_WINDOW_MAX_BOARD_POSTS));

  const clientsByCouncil = new Map<string, Set<SseClientEntry>>();
  const seqByCouncil = new Map<string, number>();
  const lastSnapshotByCouncil = new Map<string, CouncilSession>();
  const historyByCouncil = new Map<string, SseBufferedEvent[]>();
  const historyBytesByCouncil = new Map<string, number>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingSessions = new Map<string, CouncilSession>();
  const activeHeartbeats = new Set<ReturnType<typeof setInterval>>();
  const idleCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const IDLE_RETENTION_MS = 5 * 60 * 1000;

  const advanceSeq = (councilId: string, nextSeq: number): void => {
    seqByCouncil.set(councilId, nextSeq);
    hubOptions?.onSeqAdvance?.(councilId, nextSeq);
  };

  const cancelIdleCleanup = (councilId: string): void => {
    const timer = idleCleanupTimers.get(councilId);
    if (timer) {
      clearTimeout(timer);
      idleCleanupTimers.delete(councilId);
    }
  };

  const scheduleIdleCleanup = (councilId: string): void => {
    cancelIdleCleanup(councilId);
    const timer = setTimeout(() => {
      idleCleanupTimers.delete(councilId);
      const active = clientsByCouncil.get(councilId);
      if (active && active.size > 0) return;
      lastSnapshotByCouncil.delete(councilId);
      cancelIdleCleanup(councilId);
      historyByCouncil.delete(councilId);
      historyBytesByCouncil.delete(councilId);
      seqByCouncil.delete(councilId);
      pendingSessions.delete(councilId);
    }, IDLE_RETENTION_MS);
    timer.unref?.();
    idleCleanupTimers.set(councilId, timer);
  };

  const appendHistory = (councilId: string, entry: Omit<SseBufferedEvent, 'bytes'>): void => {
    let buffer = historyByCouncil.get(councilId);
    if (!buffer) {
      buffer = [];
      historyByCouncil.set(councilId, buffer);
    }
    const bytes = Buffer.byteLength(entry.payloadJson, 'utf8');
    const prevBytes = historyBytesByCouncil.get(councilId) ?? 0;
    buffer.push({ ...entry, bytes });
    let totalBytes = prevBytes + bytes;

    while (buffer.length > historyLimit || (buffer.length > 1 && totalBytes > maxHistoryBytes)) {
      const removed = buffer.shift();
      if (removed) {
        totalBytes = Math.max(0, totalBytes - removed.bytes);
      }
    }
    historyBytesByCouncil.set(councilId, totalBytes);
  };

  const attachDrainHandler = (councilId: string, entry: SseClientEntry): void => {
    if (entry.onDrain) return;
    const emitter = entry.res as unknown as {
      once?: (event: string, listener: () => void) => void;
      on?: (event: string, listener: () => void) => void;
    };
    const drainHandler = () => {
      entry.onDrain = null;
      entry.backpressured = false;

      if (entry.res.writableEnded || entry.res.destroyed) {
        entry.cleanup();
        return;
      }

      if (entry.needsSnapshotResync) {
        entry.pendingFrames = [];
        entry.pendingBytes = 0;
        entry.needsSnapshotResync = false;
        const latest = lastSnapshotByCouncil.get(councilId);
        const latestSeq = seqByCouncil.get(councilId) ?? 0;
        if (latest) {
          const snapshotJson = entry.legacy
            ? JSON.stringify(latest)
            : JSON.stringify({
                kind: 'session_snapshot',
                councilId,
                seq: latestSeq,
                session: latest,
              } satisfies SessionSnapshotPacket);
          const frame = formatSseFrame(
            latestSeq,
            entry.legacy ? 'state' : 'session_snapshot',
            snapshotJson,
          );
          const res = writeRawSseFrame(entry.res, frame);
          if (!res.ok) {
            entry.cleanup();
            return;
          }
          if (res.backpressured) {
            entry.backpressured = true;
            attachDrainHandler(councilId, entry);
            return;
          }
        }
        return;
      }

      while (entry.pendingFrames.length > 0) {
        const next = entry.pendingFrames.shift()!;
        entry.pendingBytes = Math.max(0, entry.pendingBytes - next.bytes);
        const frame = formatSseFrame(next.seq, next.eventName, next.payloadJson);
        const res = writeRawSseFrame(entry.res, frame);
        if (!res.ok) {
          entry.cleanup();
          return;
        }
        if (res.backpressured) {
          entry.backpressured = true;
          attachDrainHandler(councilId, entry);
          return;
        }
      }
    };

    entry.onDrain = drainHandler;
    if (typeof emitter.once === 'function') {
      emitter.once('drain', drainHandler);
    } else if (typeof emitter.on === 'function') {
      emitter.on('drain', drainHandler);
    }
  };

  const enqueueClientFrame = (
    councilId: string,
    entry: SseClientEntry,
    seq: number,
    eventName: string,
    payloadJson: string,
  ): boolean => {
    const bytes = Buffer.byteLength(payloadJson, 'utf8');
    if (entry.backpressured) {
      if (eventName === 'session_snapshot' || eventName === 'state') {
        entry.pendingFrames = [{ seq, eventName, payloadJson, bytes }];
        entry.pendingBytes = bytes;
        entry.needsSnapshotResync = false;
        return true;
      }
      if (
        entry.pendingFrames.length >= SSE_MAX_BACKPRESSURE_FRAMES ||
        entry.pendingBytes + bytes > SSE_MAX_BACKPRESSURE_BYTES
      ) {
        entry.pendingFrames = [];
        entry.pendingBytes = 0;
        entry.needsSnapshotResync = true;
        return true;
      }
      // Coalesce consecutive token deltas for the same message while backpressured
      if (eventName === 'chat_token_delta' && entry.pendingFrames.length > 0) {
        const last = entry.pendingFrames[entry.pendingFrames.length - 1];
        if (last.eventName === 'chat_token_delta') {
          try {
            const prevPkt = JSON.parse(last.payloadJson) as ChatTokenDeltaPacket;
            const curPkt = JSON.parse(payloadJson) as ChatTokenDeltaPacket;
            const contiguousOffset =
              prevPkt.offset === undefined ||
              curPkt.offset === undefined ||
              curPkt.offset === prevPkt.offset + prevPkt.delta.length;
            if (prevPkt.messageId === curPkt.messageId && prevPkt.runId === curPkt.runId && contiguousOffset) {
              const merged: ChatTokenDeltaPacket = {
                ...prevPkt,
                seq: curPkt.seq,
                delta: prevPkt.delta + curPkt.delta,
              };
              const mergedJson = JSON.stringify(merged);
              const mergedBytes = Buffer.byteLength(mergedJson, 'utf8');
              entry.pendingBytes = Math.max(0, entry.pendingBytes - last.bytes) + mergedBytes;
              last.seq = curPkt.seq;
              last.payloadJson = mergedJson;
              last.bytes = mergedBytes;
              return true;
            }
          } catch {}
        }
      }
      entry.pendingFrames.push({ seq, eventName, payloadJson, bytes });
      entry.pendingBytes += bytes;
      return true;
    }

    const frame = formatSseFrame(seq, eventName, payloadJson);
    const res = writeRawSseFrame(entry.res, frame);
    if (!res.ok) return false;
    if (res.backpressured) {
      entry.backpressured = true;
      attachDrainHandler(councilId, entry);
    }
    return true;
  };

  const deliverToClients = (
    councilId: string,
    clients: Set<SseClientEntry> | undefined,
    seq: number,
    eventName: 'session_snapshot' | 'session_delta',
    payloadJson: string,
    snapshot: CouncilSession,
    precomputedLegacyJson?: string,
  ): { delivered: number; legacyBytes: number } => {
    if (!clients || clients.size === 0) {
      return { delivered: 0, legacyBytes: 0 };
    }
    let legacyJson: string | null = precomputedLegacyJson ?? null;
    let delivered = 0;
    for (const entry of Array.from(clients)) {
      let ok = false;
      if (entry.legacy) {
        if (legacyJson === null) {
          legacyJson = JSON.stringify(snapshot);
        }
        ok = enqueueClientFrame(councilId, entry, seq, 'state', legacyJson);
      } else {
        ok = enqueueClientFrame(councilId, entry, seq, eventName, payloadJson);
      }
      if (!ok) {
        entry.cleanup();
      } else {
        delivered++;
      }
    }
    return {
      delivered,
      legacyBytes: legacyJson ? Buffer.byteLength(legacyJson, 'utf8') : 0,
    };
  };

  const flushBroadcast = (session: CouncilSession): SseFlushStats | null => {
    const clients = clientsByCouncil.get(session.id);
    const hasClientsNow = Boolean(clients && clients.size > 0);
    const prevSnapshot = lastSnapshotByCouncil.get(session.id);
    if (!hasClientsNow && !prevSnapshot) return null;

    const currentSnapshot = buildWindowedWireSession(session, {
      chatLimit: windowChatLimit,
      boardLimit: windowBoardLimit,
    });
    const prevSeq = seqByCouncil.get(session.id) ?? 0;

    if (!prevSnapshot) {
      const nextSeq = prevSeq + 1;
      advanceSeq(session.id, nextSeq);
      lastSnapshotByCouncil.set(session.id, currentSnapshot);
      const snapshotPacket: SessionSnapshotPacket = {
        kind: 'session_snapshot',
        councilId: session.id,
        seq: nextSeq,
        session: currentSnapshot,
      };
      const snapshotJson = JSON.stringify(snapshotPacket);
      const legacyJson = JSON.stringify(currentSnapshot);
      appendHistory(session.id, {
        seq: nextSeq,
        eventName: 'session_snapshot',
        payloadJson: snapshotJson,
      });
      const { delivered } = deliverToClients(
        session.id,
        clients,
        nextSeq,
        'session_snapshot',
        snapshotJson,
        currentSnapshot,
        legacyJson,
      );
      return {
        seq: nextSeq,
        prevSeq,
        clientCount: delivered,
        deltaBytes: Buffer.byteLength(snapshotJson, 'utf8'),
        snapshotBytes: Buffer.byteLength(legacyJson, 'utf8'),
        skipped: false,
      };
    }

    const nextSeq = prevSeq + 1;
    const delta: SessionDeltaPacket = computeSessionDelta(prevSnapshot, currentSnapshot, {
      seq: nextSeq,
      prevSeq,
    });

    if (!delta.hasChanges) {
      return {
        seq: prevSeq,
        prevSeq,
        clientCount: clients?.size ?? 0,
        deltaBytes: 0,
        snapshotBytes: 0,
        skipped: true,
      };
    }

    advanceSeq(session.id, nextSeq);
    lastSnapshotByCouncil.set(session.id, currentSnapshot);

    const deltaJson = JSON.stringify(delta);
    const deltaBytes = Buffer.byteLength(deltaJson, 'utf8');
    appendHistory(session.id, {
      seq: nextSeq,
      eventName: 'session_delta',
      payloadJson: deltaJson,
    });

    const { delivered, legacyBytes } = deliverToClients(
      session.id,
      clients,
      nextSeq,
      'session_delta',
      deltaJson,
      currentSnapshot,
    );

    return {
      seq: nextSeq,
      prevSeq,
      clientCount: delivered,
      deltaBytes,
      snapshotBytes: legacyBytes,
      skipped: false,
    };
  };

  const emitTokenDelta = (input: SseTokenDeltaInput): number => {
    const clients = clientsByCouncil.get(input.councilId);
    if (!clients || clients.size === 0 || !input.delta) {
      return seqByCouncil.get(input.councilId) ?? 0;
    }
    const nextSeq = (seqByCouncil.get(input.councilId) ?? 0) + 1;
    advanceSeq(input.councilId, nextSeq);
    const packet: ChatTokenDeltaPacket = {
      kind: 'chat_token_delta',
      councilId: input.councilId,
      messageId: input.messageId,
      runId: input.runId,
      offset: input.offset,
      delta: input.delta,
      seq: nextSeq,
    };
    const payloadJson = JSON.stringify(packet);
    appendHistory(input.councilId, {
      seq: nextSeq,
      eventName: 'chat_token_delta',
      payloadJson,
    });
    for (const entry of Array.from(clients)) {
      if (entry.legacy) continue;
      if (!enqueueClientFrame(input.councilId, entry, nextSeq, 'chat_token_delta', payloadJson)) {
        entry.cleanup();
      }
    }
    return nextSeq;
  };

  const registerClient = (
    session: CouncilSession,
    res: Response,
    options?: SseRegisterOptions,
  ): (() => void) => {
    cancelIdleCleanup(session.id);
    if (options?.initialSeq !== undefined && options.initialSeq > (seqByCouncil.get(session.id) ?? 0)) {
      seqByCouncil.set(session.id, options.initialSeq);
    }
    const legacy = Boolean(options?.legacy);
    const requestedCursor = parseLastEventId(options?.lastEventId);
    const wasInitialized = lastSnapshotByCouncil.has(session.id);

    let set = clientsByCouncil.get(session.id);
    if (!set) {
      set = new Set();
      clientsByCouncil.set(session.id, set);
    }

    if (wasInitialized) {
      flushBroadcast(session);
    }

    let seq = seqByCouncil.get(session.id) ?? 0;
    let baseline = lastSnapshotByCouncil.get(session.id);
    if (!baseline) {
      seq = seq + 1;
      baseline = buildWindowedWireSession(session, {
        chatLimit: windowChatLimit,
        boardLimit: windowBoardLimit,
      });
      advanceSeq(session.id, seq);
      lastSnapshotByCouncil.set(session.id, baseline);
      const snapshotPacket: SessionSnapshotPacket = {
        kind: 'session_snapshot',
        councilId: session.id,
        seq,
        session: baseline,
      };
      appendHistory(session.id, {
        seq,
        eventName: 'session_snapshot',
        payloadJson: JSON.stringify(snapshotPacket),
      });
    }

    const history = historyByCouncil.get(session.id) ?? [];
    const oldestSeq = history.length > 0 ? history[0].seq : null;
    const newestSeq = history.length > 0 ? history[history.length - 1].seq : null;

    const canReplayCursor =
      wasInitialized &&
      requestedCursor !== null &&
      requestedCursor <= seq &&
      (requestedCursor === seq ||
        (oldestSeq !== null && newestSeq === seq && requestedCursor >= oldestSeq - 1));

    let cleaned = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const entry: SseClientEntry = {
      res,
      legacy,
      backpressured: false,
      needsSnapshotResync: false,
      pendingFrames: [],
      pendingBytes: 0,
      onDrain: null,
      cleanup: () => {
        if (cleaned) return;
        cleaned = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          activeHeartbeats.delete(heartbeatTimer);
          heartbeatTimer = null;
        }
        const emitter = res as unknown as {
          off?: (event: string, listener: () => void) => void;
          removeListener?: (event: string, listener: () => void) => void;
        };
        if (typeof emitter.off === 'function') {
          emitter.off('close', entry.cleanup);
          if (entry.onDrain) emitter.off('drain', entry.onDrain);
        } else if (typeof emitter.removeListener === 'function') {
          emitter.removeListener('close', entry.cleanup);
          if (entry.onDrain) emitter.removeListener('drain', entry.onDrain);
        }
        entry.onDrain = null;
        entry.pendingFrames = [];
        entry.pendingBytes = 0;
        set?.delete(entry);
        if (set && set.size === 0) {
          clientsByCouncil.delete(session.id);
          scheduleIdleCleanup(session.id);
        }
      },
    };

    let writeOk = true;
    if (canReplayCursor) {
      if (requestedCursor < seq) {
        if (legacy) {
          writeOk = enqueueClientFrame(session.id, entry, seq, 'state', JSON.stringify(baseline));
        } else {
          for (const ev of history) {
            if (ev.seq <= requestedCursor) continue;
            if (!enqueueClientFrame(session.id, entry, ev.seq, ev.eventName, ev.payloadJson)) {
              writeOk = false;
              break;
            }
          }
        }
      }
    } else if (legacy) {
      writeOk = enqueueClientFrame(session.id, entry, seq, 'state', JSON.stringify(baseline));
    } else {
      const snapshotPacket: SessionSnapshotPacket = {
        kind: 'session_snapshot',
        councilId: session.id,
        seq,
        session: baseline,
      };
      writeOk = enqueueClientFrame(
        session.id,
        entry,
        seq,
        'session_snapshot',
        JSON.stringify(snapshotPacket),
      );
    }

    if (!writeOk) {
      entry.cleanup();
      if (set.size === 0) {
        clientsByCouncil.delete(session.id);
      }
      return () => {};
    }

    const emitter = res as unknown as {
      on?: (event: string, listener: () => void) => void;
    };
    if (typeof emitter.on === 'function') {
      emitter.on('close', entry.cleanup);
    }

    if (heartbeatIntervalMs > 0) {
      heartbeatTimer = setInterval(() => {
        if (!entry.backpressured && !writeSseHeartbeat(res)) {
          entry.cleanup();
        }
      }, heartbeatIntervalMs);
      heartbeatTimer.unref?.();
      activeHeartbeats.add(heartbeatTimer);
    }

    set.add(entry);
    return entry.cleanup;
  };

  const scheduleBroadcast = (
    session: CouncilSession,
    options?: { immediate?: boolean; debounceMs?: number },
  ): void => {
    const clients = clientsByCouncil.get(session.id);
    const hasClientsNow = Boolean(clients && clients.size > 0);
    if (!hasClientsNow && !lastSnapshotByCouncil.has(session.id)) return;

    const existing = pendingTimers.get(session.id);
    const isTerminal =
      options?.immediate ||
      session.orchestrationStage === 'done' ||
      session.orchestrationStage === 'stopped' ||
      session.orchestrationStage === 'error';

    if (isTerminal) {
      if (existing) {
        clearTimeout(existing);
        pendingTimers.delete(session.id);
      }
      pendingSessions.delete(session.id);
      flushBroadcast(session);
      return;
    }

    pendingSessions.set(session.id, session);
    if (!existing) {
      const delay = options?.debounceMs ?? 120;
      const timer = setTimeout(() => {
        pendingTimers.delete(session.id);
        const latest = pendingSessions.get(session.id);
        pendingSessions.delete(session.id);
        if (latest) flushBroadcast(latest);
      }, delay);
      timer.unref?.();
      pendingTimers.set(session.id, timer);
    }
  };

  const closeCouncilClients = (councilId: string): void => {
    const pendingTimer = pendingTimers.get(councilId);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimers.delete(councilId);
    }
    pendingSessions.delete(councilId);
    lastSnapshotByCouncil.delete(councilId);
    seqByCouncil.delete(councilId);
    cancelIdleCleanup(councilId);
    historyByCouncil.delete(councilId);
    historyBytesByCouncil.delete(councilId);

    const clients = clientsByCouncil.get(councilId);
    if (!clients) return;
    for (const entry of Array.from(clients)) {
      entry.cleanup();
      try {
        entry.res.end();
      } catch {}
    }
    clients.clear();
    clientsByCouncil.delete(councilId);
    cancelIdleCleanup(councilId);
  };

  return {
    registerClient,
    hasClients: (councilId: string) => {
      const set = clientsByCouncil.get(councilId);
      return Boolean(set && set.size > 0);
    },
    flushBroadcast,
    scheduleBroadcast,
    emitTokenDelta,
    closeCouncilClients,
    getSeq: (councilId: string) => seqByCouncil.get(councilId) ?? 0,
    setInitialSeq: (councilId: string, seq: number) => {
      if (Number.isSafeInteger(seq) && seq > (seqByCouncil.get(councilId) ?? 0)) {
        seqByCouncil.set(councilId, seq);
      }
    },
    getHistorySize: (councilId: string) => historyByCouncil.get(councilId)?.length ?? 0,
    getHistoryBytes: (councilId: string) => historyBytesByCouncil.get(councilId) ?? 0,
    getActiveHeartbeatCount: () => activeHeartbeats.size,
  };
}
