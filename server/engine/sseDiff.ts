import type { Response } from 'express';
import type { CouncilSession } from '../../src/council/types';
import {
  computeSessionDelta,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../src/council/sseDelta';

export const DEFAULT_SSE_HISTORY_LIMIT = 200;
export const DEFAULT_SSE_HEARTBEAT_MS = 20_000;

export interface SseHubOptions {
  historyLimit?: number;
  heartbeatIntervalMs?: number;
}

export interface SseRegisterOptions {
  legacy?: boolean;
  lastEventId?: number | string | null;
}

export interface SseBufferedEvent {
  seq: number;
  eventName: 'session_snapshot' | 'session_delta';
  payloadJson: string;
}

export interface SseClientEntry {
  res: Response;
  legacy: boolean;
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
  closeCouncilClients: (councilId: string) => void;
  getSeq: (councilId: string) => number;
  getHistorySize: (councilId: string) => number;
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

function cloneWireSession(session: CouncilSession): CouncilSession {
  return JSON.parse(JSON.stringify(session)) as CouncilSession;
}

function writeSseFrame(
  res: Response,
  seq: number,
  eventName: string,
  payloadJson: string,
): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(`id: ${seq}\nevent: ${eventName}\ndata: ${payloadJson}\n\n`);
    return true;
  } catch {
    return false;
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
  const heartbeatIntervalMs =
    hubOptions?.heartbeatIntervalMs !== undefined
      ? Math.max(0, Math.floor(hubOptions.heartbeatIntervalMs))
      : DEFAULT_SSE_HEARTBEAT_MS;

  const clientsByCouncil = new Map<string, Set<SseClientEntry>>();
  const seqByCouncil = new Map<string, number>();
  const lastSnapshotByCouncil = new Map<string, CouncilSession>();
  const historyByCouncil = new Map<string, SseBufferedEvent[]>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingSessions = new Map<string, CouncilSession>();
  const activeHeartbeats = new Set<ReturnType<typeof setInterval>>();
  const idleCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const IDLE_RETENTION_MS = 5 * 60 * 1000;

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
      seqByCouncil.delete(councilId);
      pendingSessions.delete(councilId);
    }, IDLE_RETENTION_MS);
    timer.unref?.();
    idleCleanupTimers.set(councilId, timer);
  };

  const appendHistory = (councilId: string, entry: SseBufferedEvent): void => {
    let buffer = historyByCouncil.get(councilId);
    if (!buffer) {
      buffer = [];
      historyByCouncil.set(councilId, buffer);
    }
    buffer.push(entry);
    if (buffer.length > historyLimit) {
      buffer.splice(0, buffer.length - historyLimit);
    }
  };

  const deliverToClients = (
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
        ok = writeSseFrame(entry.res, seq, 'state', legacyJson);
      } else {
        ok = writeSseFrame(entry.res, seq, eventName, payloadJson);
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

    const currentSnapshot = cloneWireSession(session);
    const prevSeq = seqByCouncil.get(session.id) ?? 0;

    if (!prevSnapshot) {
      const nextSeq = prevSeq + 1;
      seqByCouncil.set(session.id, nextSeq);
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

    seqByCouncil.set(session.id, nextSeq);
    lastSnapshotByCouncil.set(session.id, currentSnapshot);

    const deltaJson = JSON.stringify(delta);
    const deltaBytes = Buffer.byteLength(deltaJson, 'utf8');
    appendHistory(session.id, {
      seq: nextSeq,
      eventName: 'session_delta',
      payloadJson: deltaJson,
    });

    const { delivered, legacyBytes } = deliverToClients(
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

  const registerClient = (
    session: CouncilSession,
    res: Response,
    options?: SseRegisterOptions,
  ): (() => void) => {
    cancelIdleCleanup(session.id);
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
      baseline = cloneWireSession(session);
      seqByCouncil.set(session.id, seq);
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

    let writeOk = true;
    if (canReplayCursor) {
      if (requestedCursor < seq) {
        if (legacy) {
          writeOk = writeSseFrame(res, seq, 'state', JSON.stringify(baseline));
        } else {
          for (const ev of history) {
            if (ev.seq <= requestedCursor) continue;
            if (!writeSseFrame(res, ev.seq, ev.eventName, ev.payloadJson)) {
              writeOk = false;
              break;
            }
          }
        }
      }
    } else if (legacy) {
      writeOk = writeSseFrame(res, seq, 'state', JSON.stringify(baseline));
    } else {
      const snapshotPacket: SessionSnapshotPacket = {
        kind: 'session_snapshot',
        councilId: session.id,
        seq,
        session: baseline,
      };
      writeOk = writeSseFrame(res, seq, 'session_snapshot', JSON.stringify(snapshotPacket));
    }

    if (!writeOk) {
      if (set.size === 0) {
        clientsByCouncil.delete(session.id);
        scheduleIdleCleanup(session.id);
      }
      return () => {};
    }

    let cleaned = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const entry: SseClientEntry = {
      res,
      legacy,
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
        } else if (typeof emitter.removeListener === 'function') {
          emitter.removeListener('close', entry.cleanup);
        }
        set?.delete(entry);
        if (set && set.size === 0) {
          clientsByCouncil.delete(session.id);
          if (lastSnapshotByCouncil.has(session.id) || historyByCouncil.has(session.id)) {
            scheduleIdleCleanup(session.id);
          }
        }
      },
    };

    const emitter = res as unknown as {
      on?: (event: string, listener: () => void) => void;
    };
    if (typeof emitter.on === 'function') {
      emitter.on('close', entry.cleanup);
    }

    if (heartbeatIntervalMs > 0) {
      heartbeatTimer = setInterval(() => {
        if (!writeSseHeartbeat(res)) {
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
    closeCouncilClients,
    getSeq: (councilId: string) => seqByCouncil.get(councilId) ?? 0,
    getHistorySize: (councilId: string) => historyByCouncil.get(councilId)?.length ?? 0,
    getActiveHeartbeatCount: () => activeHeartbeats.size,
  };
}
