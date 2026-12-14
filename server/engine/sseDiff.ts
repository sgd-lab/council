import type { Response } from 'express';
import type { CouncilSession } from '../../src/council/types';
import {
  computeSessionDelta,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../src/council/sseDelta';

export interface SseClientEntry {
  res: Response;
  legacy: boolean;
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
    options?: { legacy?: boolean },
  ) => () => void;
  hasClients: (councilId: string) => boolean;
  flushBroadcast: (session: CouncilSession) => SseFlushStats | null;
  scheduleBroadcast: (
    session: CouncilSession,
    options?: { immediate?: boolean; debounceMs?: number },
  ) => void;
  closeCouncilClients: (councilId: string) => void;
  getSeq: (councilId: string) => number;
}

function cloneWireSession(session: CouncilSession): CouncilSession {
  return JSON.parse(JSON.stringify(session)) as CouncilSession;
}

function writeSseFrame(res: Response, eventName: string, payloadJson: string): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(`event: ${eventName}\ndata: ${payloadJson}\n\n`);
    return true;
  } catch {
    return false;
  }
}

export function createSseSessionHub(): SseSessionHub {
  const clientsByCouncil = new Map<string, Set<SseClientEntry>>();
  const seqByCouncil = new Map<string, number>();
  const lastSnapshotByCouncil = new Map<string, CouncilSession>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingSessions = new Map<string, CouncilSession>();

  const flushBroadcast = (session: CouncilSession): SseFlushStats | null => {
    const clients = clientsByCouncil.get(session.id);
    if (!clients || clients.size === 0) return null;

    const currentSnapshot = cloneWireSession(session);
    const prevSnapshot = lastSnapshotByCouncil.get(session.id);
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
      let delivered = 0;
      for (const entry of clients) {
        const ok = entry.legacy
          ? writeSseFrame(entry.res, 'state', legacyJson)
          : writeSseFrame(entry.res, 'session_snapshot', snapshotJson);
        if (!ok) {
          clients.delete(entry);
        } else {
          delivered++;
        }
      }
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
        clientCount: clients.size,
        deltaBytes: 0,
        snapshotBytes: 0,
        skipped: true,
      };
    }

    seqByCouncil.set(session.id, nextSeq);
    lastSnapshotByCouncil.set(session.id, currentSnapshot);

    const deltaJson = JSON.stringify(delta);
    const deltaBytes = Buffer.byteLength(deltaJson, 'utf8');
    let legacyJson: string | null = null;
    let delivered = 0;

    for (const entry of clients) {
      let ok = false;
      if (entry.legacy) {
        if (legacyJson === null) {
          legacyJson = JSON.stringify(currentSnapshot);
        }
        ok = writeSseFrame(entry.res, 'state', legacyJson);
      } else {
        ok = writeSseFrame(entry.res, 'session_delta', deltaJson);
      }
      if (!ok) {
        clients.delete(entry);
      } else {
        delivered++;
      }
    }

    return {
      seq: nextSeq,
      prevSeq,
      clientCount: delivered,
      deltaBytes,
      snapshotBytes: legacyJson ? Buffer.byteLength(legacyJson, 'utf8') : 0,
      skipped: false,
    };
  };

  const registerClient = (
    session: CouncilSession,
    res: Response,
    options?: { legacy?: boolean },
  ): (() => void) => {
    const legacy = Boolean(options?.legacy);
    let set = clientsByCouncil.get(session.id);
    if (!set) {
      set = new Set();
      clientsByCouncil.set(session.id, set);
    }

    if (set.size > 0) {
      flushBroadcast(session);
    }

    let seq = seqByCouncil.get(session.id) ?? 0;
    let baseline = lastSnapshotByCouncil.get(session.id);
    if (!baseline) {
      seq = seq + 1;
      baseline = cloneWireSession(session);
      seqByCouncil.set(session.id, seq);
      lastSnapshotByCouncil.set(session.id, baseline);
    }

    if (legacy) {
      writeSseFrame(res, 'state', JSON.stringify(baseline));
    } else {
      const snapshotPacket: SessionSnapshotPacket = {
        kind: 'session_snapshot',
        councilId: session.id,
        seq,
        session: baseline,
      };
      writeSseFrame(res, 'session_snapshot', JSON.stringify(snapshotPacket));
    }

    const entry: SseClientEntry = { res, legacy };
    set.add(entry);

    return () => {
      set?.delete(entry);
      if (set && set.size === 0) {
        clientsByCouncil.delete(session.id);
        lastSnapshotByCouncil.delete(session.id);
      }
    };
  };

  const scheduleBroadcast = (
    session: CouncilSession,
    options?: { immediate?: boolean; debounceMs?: number },
  ): void => {
    const clients = clientsByCouncil.get(session.id);
    if (!clients || clients.size === 0) return;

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

    const clients = clientsByCouncil.get(councilId);
    if (!clients) return;
    for (const entry of clients) {
      try {
        entry.res.end();
      } catch {}
    }
    clients.clear();
    clientsByCouncil.delete(councilId);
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
  };
}
