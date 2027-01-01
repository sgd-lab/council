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
export const DEFAULT_SSE_IDLE_RETENTION_MS = 60_000;
export const DEFAULT_SSE_MAX_DISCONNECTED_COUNCILS = 16;
export const DEFAULT_SSE_TOKEN_COALESCE_MS = 40;
export const DEFAULT_SSE_SEQ_PERSIST_DEBOUNCE_MS = 250;
export const SSE_WINDOW_MAX_CHAT_TURNS = 60;
export const SSE_WINDOW_MAX_BOARD_POSTS = 100;
export const SSE_MAX_BACKPRESSURE_FRAMES = 200;
export const SSE_MAX_BACKPRESSURE_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_TOOL_PAYLOAD_CHARS = 400;

export interface SseHubOptions {
  historyLimit?: number;
  maxHistoryBytes?: number;
  heartbeatIntervalMs?: number;
  idleRetentionMs?: number;
  maxDisconnectedCouncils?: number;
  tokenCoalesceMs?: number;
  seqPersistDebounceMs?: number;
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
  flushTokenDeltas: (councilId: string) => void;
  closeCouncilClients: (councilId: string) => void;
  getSeq: (councilId: string) => number;
  setInitialSeq: (councilId: string, seq: number) => void;
  getHistorySize: (councilId: string) => number;
  getHistoryBytes: (councilId: string) => number;
  getActiveHeartbeatCount: () => number;
  getRetainedCouncilCount: () => number;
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

/**
 * Fast snapshot clone that preserves V8 string/primitive pointer identity
 * while detaching every mutable array/object from live session mutations.
 */
function cloneSnapshotValue<T>(value: T, depth = 0): T {
  if (value === null || typeof value !== 'object') return value;
  if (depth > 64) {
    try {
      return structuredClone(value);
    } catch {
      return JSON.parse(JSON.stringify(value)) as T;
    }
  }
  if (Array.isArray(value)) {
    const len = value.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = cloneSnapshotValue(value[i], depth + 1);
    }
    return out as unknown as T;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in src) {
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    const v = src[key];
    if (v !== undefined) {
      out[key] = cloneSnapshotValue(v, depth + 1);
    }
  }
  return out as T;
}

function reconcileArrayWithSharing(prev: unknown[], live: unknown[]): unknown[] {
  const len = live.length;
  const prevLen = prev.length;
  let out: unknown[] | null = null;

  if (len !== prevLen) {
    out = new Array(len);
    for (let i = 0; i < len; i++) {
      const liveItem = live[i];
      if (i < prevLen) {
        const prevItem = prev[i];
        out[i] = reconcileValue(prevItem, liveItem);
      } else {
        out[i] = cloneSnapshotValue(liveItem);
      }
    }
    return out;
  }

  for (let i = 0; i < len; i++) {
    const prevItem = prev[i];
    const liveItem = live[i];
    const reconciled = reconcileValue(prevItem, liveItem);
    if (out !== null) {
      out[i] = reconciled;
    } else if (!Object.is(reconciled, prevItem)) {
      out = new Array(len);
      for (let j = 0; j < i; j++) out[j] = prev[j];
      out[i] = reconciled;
    }
  }
  return out ?? prev;
}

function reconcileObjectWithSharing(
  prev: Record<string, unknown>,
  live: Record<string, unknown>,
): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  let prevDefinedCount = 0;
  let liveDefinedCount = 0;

  for (const key in prev) {
    if (prev[key] !== undefined) {
      prevDefinedCount++;
      if (live[key] === undefined) {
        if (out === null) out = {};
      }
    }
  }

  if (out !== null) {
    for (const key in live) {
      const liveVal = live[key];
      if (liveVal === undefined) continue;
      const prevVal = prev[key];
      out[key] = prevVal !== undefined ? reconcileValue(prevVal, liveVal) : cloneSnapshotValue(liveVal);
    }
    return out;
  }

  for (const key in live) {
    const liveVal = live[key];
    if (liveVal === undefined) continue;
    liveDefinedCount++;
    const prevVal = prev[key];
    if (prevVal === undefined) {
      if (out === null) {
        out = {};
        for (const pk in prev) {
          if (prev[pk] !== undefined) out[pk] = prev[pk];
        }
      }
      out[key] = cloneSnapshotValue(liveVal);
      continue;
    }
    const reconciled = reconcileValue(prevVal, liveVal);
    if (out !== null) {
      out[key] = reconciled;
    } else if (!Object.is(reconciled, prevVal)) {
      out = {};
      for (const pk in prev) {
        if (prev[pk] !== undefined) out[pk] = prev[pk];
      }
      out[key] = reconciled;
    }
  }

  if (out !== null) return out;
  if (liveDefinedCount !== prevDefinedCount) {
    const rebuilt: Record<string, unknown> = {};
    for (const key in live) {
      const liveVal = live[key];
      if (liveVal !== undefined) rebuilt[key] = cloneSnapshotValue(liveVal);
    }
    return rebuilt;
  }
  return prev;
}

function reconcileValue(prev: unknown, live: unknown): unknown {
  if (Object.is(prev, live)) return prev;
  if (prev === null || live === null || typeof prev !== typeof live) {
    return cloneSnapshotValue(live);
  }
  if (typeof prev !== 'object') {
    return live;
  }
  if (Array.isArray(prev)) {
    return Array.isArray(live)
      ? reconcileArrayWithSharing(prev, live)
      : cloneSnapshotValue(live);
  }
  if (Array.isArray(live)) {
    return cloneSnapshotValue(live);
  }
  if (prev instanceof Date || live instanceof Date) {
    if (prev instanceof Date && live instanceof Date && Object.is(prev.getTime(), live.getTime())) {
      return prev;
    }
    return cloneSnapshotValue(live);
  }
  return reconcileObjectWithSharing(
    prev as Record<string, unknown>,
    live as Record<string, unknown>,
  );
}

/**
 * Single-pass immutable snapshot reconciliation: reuses every unchanged top-level slice
 * (and unchanged array elements / nested objects inside mutated slices) from `prevSnapshot`
 * with zero allocations on unchanged subtrees. Unchanged slices keep identical references
 * so `computeSessionDelta` skips them in O(1).
 */
function buildSharedNextSnapshot(
  prevSnapshot: CouncilSession,
  liveWindow: CouncilSession,
): { nextSnapshot: CouncilSession; changed: boolean } {
  const reconciled = reconcileObjectWithSharing(
    prevSnapshot as unknown as Record<string, unknown>,
    liveWindow as unknown as Record<string, unknown>,
  );
  const changed = reconciled !== (prevSnapshot as unknown as Record<string, unknown>);
  return {
    nextSnapshot: changed ? (reconciled as unknown as CouncilSession) : prevSnapshot,
    changed,
  };
}

function buildWindowedShallowView(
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

  return {
    ...session,
    chat: chatWindow,
    board: boardWindow,
    members: slimMembers,
  };
}

export function buildWindowedWireSession(
  session: CouncilSession,
  options?: { chatLimit?: number; boardLimit?: number },
): CouncilSession {
  const shallowWindow = buildWindowedShallowView(session, options);
  return cloneSnapshotValue(shallowWindow);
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
  const idleRetentionMs =
    hubOptions?.idleRetentionMs !== undefined
      ? Math.max(0, Math.floor(hubOptions.idleRetentionMs))
      : DEFAULT_SSE_IDLE_RETENTION_MS;
  const maxDisconnectedCouncils = Math.max(
    0,
    Math.floor(hubOptions?.maxDisconnectedCouncils ?? DEFAULT_SSE_MAX_DISCONNECTED_COUNCILS),
  );
  const tokenCoalesceMs =
    hubOptions?.tokenCoalesceMs !== undefined
      ? Math.max(0, Math.floor(hubOptions.tokenCoalesceMs))
      : DEFAULT_SSE_TOKEN_COALESCE_MS;
  const seqPersistDebounceMs =
    hubOptions?.seqPersistDebounceMs !== undefined
      ? Math.max(0, Math.floor(hubOptions.seqPersistDebounceMs))
      : DEFAULT_SSE_SEQ_PERSIST_DEBOUNCE_MS;
  const windowChatLimit = Math.max(1, Math.floor(hubOptions?.windowChatLimit ?? SSE_WINDOW_MAX_CHAT_TURNS));
  const windowBoardLimit = Math.max(1, Math.floor(hubOptions?.windowBoardLimit ?? SSE_WINDOW_MAX_BOARD_POSTS));

  interface PendingTokenDeltaBuffer {
    messageId: string;
    runId: string;
    offset: number;
    chunks: string[];
    totalLength: number;
    timer: ReturnType<typeof setTimeout> | null;
  }

  const clientsByCouncil = new Map<string, Set<SseClientEntry>>();
  const seqByCouncil = new Map<string, number>();
  const lastSnapshotByCouncil = new Map<string, CouncilSession>();
  const lastSnapshotSeqByCouncil = new Map<string, number>();
  const historyByCouncil = new Map<string, SseBufferedEvent[]>();
  const historyBytesByCouncil = new Map<string, number>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingSessions = new Map<string, CouncilSession>();
  const activeHeartbeats = new Set<ReturnType<typeof setInterval>>();
  const idleCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const disconnectedLru = new Set<string>();
  const pendingTokenDeltas = new Map<string, PendingTokenDeltaBuffer>();
  const lastTokenFlushMeta = new Map<string, { messageId: string; runId: string; at: number }>();
  const pendingSeqPersist = new Map<string, number>();
  const seqPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const flushSeqPersist = (councilId: string): void => {
    const timer = seqPersistTimers.get(councilId);
    if (timer) {
      clearTimeout(timer);
      seqPersistTimers.delete(councilId);
    }
    const pendingSeq = pendingSeqPersist.get(councilId);
    if (pendingSeq === undefined) return;
    pendingSeqPersist.delete(councilId);
    hubOptions?.onSeqAdvance?.(councilId, pendingSeq);
  };

  const advanceSeq = (councilId: string, nextSeq: number, persistImmediately = false): void => {
    seqByCouncil.set(councilId, nextSeq);
    if (!hubOptions?.onSeqAdvance) return;
    if (persistImmediately || seqPersistDebounceMs <= 0) {
      const timer = seqPersistTimers.get(councilId);
      if (timer) {
        clearTimeout(timer);
        seqPersistTimers.delete(councilId);
      }
      pendingSeqPersist.delete(councilId);
      hubOptions.onSeqAdvance(councilId, nextSeq);
      return;
    }
    pendingSeqPersist.set(councilId, nextSeq);
    if (!seqPersistTimers.has(councilId)) {
      const timer = setTimeout(() => {
        seqPersistTimers.delete(councilId);
        flushSeqPersist(councilId);
      }, seqPersistDebounceMs);
      timer.unref?.();
      seqPersistTimers.set(councilId, timer);
    }
  };

  const clearPendingTokenDelta = (councilId: string): void => {
    const buf = pendingTokenDeltas.get(councilId);
    if (buf) {
      if (buf.timer) clearTimeout(buf.timer);
      pendingTokenDeltas.delete(councilId);
    }
  };

  const cancelIdleCleanup = (councilId: string): void => {
    const timer = idleCleanupTimers.get(councilId);
    if (timer) {
      clearTimeout(timer);
      idleCleanupTimers.delete(councilId);
    }
  };

  const evictDisconnectedCouncil = (councilId: string): void => {
    cancelIdleCleanup(councilId);
    disconnectedLru.delete(councilId);
    const active = clientsByCouncil.get(councilId);
    if (active && active.size > 0) return;
    const pendingTimer = pendingTimers.get(councilId);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimers.delete(councilId);
    }
    clearPendingTokenDelta(councilId);
    flushSeqPersist(councilId);
    lastSnapshotByCouncil.delete(councilId);
    lastSnapshotSeqByCouncil.delete(councilId);
    historyByCouncil.delete(councilId);
    historyBytesByCouncil.delete(councilId);
    seqByCouncil.delete(councilId);
    pendingSessions.delete(councilId);
    lastTokenFlushMeta.delete(councilId);
  };

  const scheduleIdleCleanup = (councilId: string): void => {
    cancelIdleCleanup(councilId);
    if (maxDisconnectedCouncils <= 0) {
      evictDisconnectedCouncil(councilId);
      return;
    }
    disconnectedLru.delete(councilId);
    disconnectedLru.add(councilId);
    while (disconnectedLru.size > maxDisconnectedCouncils) {
      const oldest = disconnectedLru.values().next().value;
      if (!oldest) break;
      evictDisconnectedCouncil(oldest);
    }
    const timer = setTimeout(() => {
      evictDisconnectedCouncil(councilId);
    }, idleRetentionMs);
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
        const snapshotSeq = lastSnapshotSeqByCouncil.get(councilId) ?? (seqByCouncil.get(councilId) ?? 0);
        if (latest) {
          const snapshotJson = entry.legacy
            ? JSON.stringify(latest)
            : JSON.stringify({
                kind: 'session_snapshot',
                councilId,
                seq: snapshotSeq,
                session: latest,
              } satisfies SessionSnapshotPacket);
          const frame = formatSseFrame(
            snapshotSeq,
            entry.legacy ? 'state' : 'session_snapshot',
            snapshotJson,
          );
          const res = writeRawSseFrame(entry.res, frame);
          if (!res.ok) {
            entry.cleanup();
            return;
          }
          if (!entry.legacy) {
            const history = historyByCouncil.get(councilId);
            if (history && history.length > 0) {
              for (const h of history) {
                if (h.seq > snapshotSeq) {
                  entry.pendingFrames.push({
                    seq: h.seq,
                    eventName: h.eventName,
                    payloadJson: h.payloadJson,
                    bytes: h.bytes,
                  });
                  entry.pendingBytes += h.bytes;
                }
              }
            }
          }
          if (res.backpressured) {
            entry.backpressured = true;
            attachDrainHandler(councilId, entry);
            return;
          }
        }
        if (entry.pendingFrames.length === 0) return;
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

  const emitTokenDeltaNow = (
    councilId: string,
    messageId: string,
    runId: string,
    offset: number,
    delta: string,
  ): number => {
    const clients = clientsByCouncil.get(councilId);
    const hasClientsNow = Boolean(clients && clients.size > 0);
    if ((!hasClientsNow && !lastSnapshotByCouncil.has(councilId)) || !delta) {
      return seqByCouncil.get(councilId) ?? 0;
    }
    const nextSeq = (seqByCouncil.get(councilId) ?? 0) + 1;
    // Defer SQLite stream_seq persistence during rapid token streaming
    advanceSeq(councilId, nextSeq, false);
    const packet: ChatTokenDeltaPacket = {
      kind: 'chat_token_delta',
      councilId,
      messageId,
      runId,
      offset,
      delta,
      seq: nextSeq,
    };
    const payloadJson = JSON.stringify(packet);
    appendHistory(councilId, {
      seq: nextSeq,
      eventName: 'chat_token_delta',
      payloadJson,
    });
    if (clients && clients.size > 0) {
      for (const entry of Array.from(clients)) {
        if (entry.legacy) continue;
        if (!enqueueClientFrame(councilId, entry, nextSeq, 'chat_token_delta', payloadJson)) {
          entry.cleanup();
        }
      }
    }
    lastTokenFlushMeta.set(councilId, { messageId, runId, at: Date.now() });
    return nextSeq;
  };

  const flushTokenDeltas = (councilId: string): void => {
    const buf = pendingTokenDeltas.get(councilId);
    if (!buf) return;
    if (buf.timer) clearTimeout(buf.timer);
    pendingTokenDeltas.delete(councilId);
    const mergedDelta = buf.chunks.length === 1 ? buf.chunks[0] : buf.chunks.join('');
    if (!mergedDelta) return;
    emitTokenDeltaNow(councilId, buf.messageId, buf.runId, buf.offset, mergedDelta);
  };

  const flushBroadcast = (session: CouncilSession): SseFlushStats | null => {
    // Always flush coalesced token deltas before state diffs so frame ordering & prevSeq stay contiguous
    flushTokenDeltas(session.id);

    const clients = clientsByCouncil.get(session.id);
    const hasClientsNow = Boolean(clients && clients.size > 0);
    const prevSnapshot = lastSnapshotByCouncil.get(session.id);
    if (!hasClientsNow && !prevSnapshot) return null;

    const isTerminal =
      session.orchestrationStage === 'done' ||
      session.orchestrationStage === 'stopped' ||
      session.orchestrationStage === 'error';

    const liveWindow = buildWindowedShallowView(session, {
      chatLimit: windowChatLimit,
      boardLimit: windowBoardLimit,
    });
    const prevSeq = seqByCouncil.get(session.id) ?? 0;

    if (!prevSnapshot) {
      const currentSnapshot = cloneSnapshotValue(liveWindow);
      const nextSeq = prevSeq + 1;
      advanceSeq(session.id, nextSeq, true);
      lastSnapshotByCouncil.set(session.id, currentSnapshot);
      lastSnapshotSeqByCouncil.set(session.id, nextSeq);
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

    const { nextSnapshot, changed } = buildSharedNextSnapshot(prevSnapshot, liveWindow);
    if (!changed) {
      if (isTerminal) flushSeqPersist(session.id);
      return {
        seq: prevSeq,
        prevSeq,
        clientCount: clients?.size ?? 0,
        deltaBytes: 0,
        snapshotBytes: 0,
        skipped: true,
      };
    }

    const nextSeq = prevSeq + 1;
    const delta: SessionDeltaPacket = computeSessionDelta(prevSnapshot, nextSnapshot, {
      seq: nextSeq,
      prevSeq,
    });

    if (!delta.hasChanges) {
      if (isTerminal) flushSeqPersist(session.id);
      return {
        seq: prevSeq,
        prevSeq,
        clientCount: clients?.size ?? 0,
        deltaBytes: 0,
        snapshotBytes: 0,
        skipped: true,
      };
    }

    advanceSeq(session.id, nextSeq, isTerminal);
    lastSnapshotByCouncil.set(session.id, nextSnapshot);
    lastSnapshotSeqByCouncil.set(session.id, nextSeq);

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
      nextSnapshot,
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
    const hasClientsNow = Boolean(clients && clients.size > 0);
    if ((!hasClientsNow && !lastSnapshotByCouncil.has(input.councilId)) || !input.delta) {
      return seqByCouncil.get(input.councilId) ?? 0;
    }

    if (tokenCoalesceMs <= 0) {
      return emitTokenDeltaNow(
        input.councilId,
        input.messageId,
        input.runId,
        input.offset,
        input.delta,
      );
    }

    const existing = pendingTokenDeltas.get(input.councilId);
    if (existing) {
      if (
        existing.messageId === input.messageId &&
        existing.runId === input.runId &&
        input.offset === existing.offset + existing.totalLength
      ) {
        existing.chunks.push(input.delta);
        existing.totalLength += input.delta.length;
        return seqByCouncil.get(input.councilId) ?? 0;
      }
      // Boundary change (new message/run or non-contiguous offset): flush prior buffer first
      flushTokenDeltas(input.councilId);
    }

    const now = Date.now();
    const lastMeta = lastTokenFlushMeta.get(input.councilId);
    const isLeadingEdge =
      !lastMeta ||
      lastMeta.messageId !== input.messageId ||
      lastMeta.runId !== input.runId ||
      now - lastMeta.at >= tokenCoalesceMs;

    if (isLeadingEdge) {
      return emitTokenDeltaNow(
        input.councilId,
        input.messageId,
        input.runId,
        input.offset,
        input.delta,
      );
    }

    const delay = Math.max(1, tokenCoalesceMs - (now - lastMeta.at));
    const buf: PendingTokenDeltaBuffer = {
      messageId: input.messageId,
      runId: input.runId,
      offset: input.offset,
      chunks: [input.delta],
      totalLength: input.delta.length,
      timer: null,
    };
    const timer = setTimeout(() => {
      buf.timer = null;
      flushTokenDeltas(input.councilId);
    }, delay);
    timer.unref?.();
    buf.timer = timer;
    pendingTokenDeltas.set(input.councilId, buf);
    return seqByCouncil.get(input.councilId) ?? 0;
  };

  const registerClient = (
    session: CouncilSession,
    res: Response,
    options?: SseRegisterOptions,
  ): (() => void) => {
    cancelIdleCleanup(session.id);
    disconnectedLru.delete(session.id);
    flushTokenDeltas(session.id);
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
      advanceSeq(session.id, seq, true);
      lastSnapshotByCouncil.set(session.id, baseline);
      lastSnapshotSeqByCouncil.set(session.id, seq);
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
    clearPendingTokenDelta(councilId);
    flushSeqPersist(councilId);
    disconnectedLru.delete(councilId);
    pendingSessions.delete(councilId);
    lastSnapshotByCouncil.delete(councilId);
    lastSnapshotSeqByCouncil.delete(councilId);
    seqByCouncil.delete(councilId);
    lastTokenFlushMeta.delete(councilId);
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
    disconnectedLru.delete(councilId);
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
    flushTokenDeltas,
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
    getRetainedCouncilCount: () => lastSnapshotByCouncil.size,
  };
}
