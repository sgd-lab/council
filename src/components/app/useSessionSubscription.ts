import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { appendAuthTokenToUrl } from '../../council/apiAuth';
import { councilClient, type CouncilUsage } from '../../council/client';
import type { StreamHealthInfo } from '../../council/longChatTypes';
import {
  applyChatTokenDelta,
  applyChatTokenDeltaBatch,
  applySessionDelta,
  type ChatTokenDeltaPacket,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../council/sseDelta';
import type {
  BoardMessage,
  ChatMessage,
  CouncilSession,
  CouncilSummary,
  ProviderRoutingMode,
  ResearchMode,
  SessionUsageSummary,
  ThinkingLevelOption,
} from '../../council/types';
import type { WorkspaceTab } from '../WorkspaceTabBar';
import { updateSummariesFromSession } from './workspaceNavigation';

export interface SessionStreamState {
  session: CouncilSession | null;
  lastSeq: number | null;
}

export interface StreamReductionResult {
  nextState: SessionStreamState;
  needsResync: boolean;
  ignoredStale?: boolean;
  error?: string;
}

const DEGRADED_FAILURE_THRESHOLD = 2;
const RESYNC_DEBOUNCE_MS = 250;
const INITIAL_SSE_FALLBACK_MS = 4_000;
export const TOKEN_RENDER_COALESCE_MS = 33;

/**
 * Returns whether `es.onopen` after a reconnect must fall back to a full REST
 * `GET /api/councils/:id` resync. When the client already holds a session and
 * cursor (`lastSeq`), EventSource sends `Last-Event-ID` automatically and the
 * server replays missed deltas (or emits a fresh `session_snapshot` on eviction),
 * so an unconditional REST fetch would cause a redundant full-session storm.
 */
export function shouldResyncOnSseOpen(
  state: SessionStreamState,
  wasReconnecting: boolean,
): boolean {
  if (!wasReconnecting) return false;
  return state.session === null || state.lastSeq === null;
}

/**
 * Builds the SSE stream URL, passing `lastEventId` when the client already has
 * an authoritative cursor for the target council so reconnects/re-mounts replay
 * compact deltas instead of re-shipping a full snapshot.
 */
export function buildStreamUrl(
  councilId: string,
  lastSeq?: number | null,
  apiToken?: string | null,
): string {
  const base = `/api/councils/${encodeURIComponent(councilId)}/stream`;
  const normalized = normalizeSeq(lastSeq);
  const url = normalized !== null ? `${base}?lastEventId=${normalized}` : base;
  return appendAuthTokenToUrl(url, apiToken);
}

export function resolveInitialActiveId(routeCouncilId: string | null | undefined): string {
  const trimmed = typeof routeCouncilId === 'string' ? routeCouncilId.trim() : '';
  return trimmed;
}

export function selectPreferredSessionId(
  councils: ReadonlyArray<{ id: string }>,
  routeCouncilId: string | null | undefined,
): string {
  if (councils.length === 0) return '';
  const trimmed = resolveInitialActiveId(routeCouncilId);
  if (trimmed && councils.some((c) => c.id === trimmed)) {
    return trimmed;
  }
  return councils[0].id;
}

export function shouldSubscribeToSession(activeId: string, isDraftNewChat: boolean): boolean {
  return activeId.trim().length > 0 && !isDraftNewChat;
}

function normalizeSeq(seq: number | null | undefined): number | null {
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : null;
}

/**
 * Single-writer seq reconciliation: ignores stale updates where incomingSeq < state.lastSeq
 * and preserves existing `lastSeq` when an incoming update lacks an authoritative seq (C-23, C-25).
 */
export function reconcileServerSession(
  state: SessionStreamState,
  incomingSession: CouncilSession,
  incomingSeq?: number | null,
): StreamReductionResult {
  const authSeq = normalizeSeq(incomingSeq ?? incomingSession.streamSeq);
  if (
    state.session &&
    state.session.id === incomingSession.id &&
    authSeq !== null &&
    state.lastSeq !== null &&
    authSeq < state.lastSeq
  ) {
    return { nextState: state, needsResync: false, ignoredStale: true };
  }

  // Merge any older paginated messages/board already prepended into the client cache
  let mergedSession = incomingSession;
  if (state.session && state.session.id === incomingSession.id) {
    const incomingMsgIds = new Set(incomingSession.chat.map((m) => m.id));
    const olderMsgs = state.session.chat.filter(
      (m) =>
        !incomingMsgIds.has(m.id) &&
        typeof m.seq === 'number' &&
        incomingSession.chat.length > 0 &&
        typeof incomingSession.chat[0].seq === 'number' &&
        m.seq < (incomingSession.chat[0].seq ?? 0),
    );
    const incomingBoardSeqs = new Set(incomingSession.board.map((b) => b.seq));
    const olderBoard = state.session.board.filter(
      (b) =>
        !incomingBoardSeqs.has(b.seq) &&
        incomingSession.board.length > 0 &&
        b.seq < incomingSession.board[0].seq,
    );
    if (olderMsgs.length > 0 || olderBoard.length > 0) {
      mergedSession = {
        ...incomingSession,
        chat: olderMsgs.length > 0 ? [...olderMsgs, ...incomingSession.chat] : incomingSession.chat,
        board: olderBoard.length > 0 ? [...olderBoard, ...incomingSession.board] : incomingSession.board,
      };
    }
  }

  const nextLastSeq =
    authSeq !== null
      ? state.lastSeq !== null && state.session?.id === incomingSession.id
        ? Math.max(state.lastSeq, authSeq)
        : authSeq
      : state.session?.id === incomingSession.id
        ? state.lastSeq
        : null;

  return {
    nextState: {
      session: nextLastSeq !== null ? { ...mergedSession, streamSeq: nextLastSeq } : mergedSession,
      lastSeq: nextLastSeq,
    },
    needsResync: false,
  };
}

export function applySnapshotPacket(
  packet: SessionSnapshotPacket,
  currentState?: SessionStreamState,
): StreamReductionResult {
  const pktSeq = normalizeSeq(packet.seq);
  if (
    currentState?.session &&
    currentState.session.id === packet.councilId &&
    currentState.lastSeq !== null &&
    pktSeq !== null &&
    pktSeq < currentState.lastSeq
  ) {
    return { nextState: currentState, needsResync: false, ignoredStale: true };
  }
  const baseState = currentState ?? { session: null, lastSeq: null };
  return reconcileServerSession(baseState, packet.session, pktSeq);
}

export function applyDeltaPacket(
  state: SessionStreamState,
  packet: SessionDeltaPacket,
): StreamReductionResult {
  if (!state.session) {
    return { nextState: state, needsResync: true };
  }
  const pktSeq = normalizeSeq(packet.seq);
  if (pktSeq === null) {
    return { nextState: state, needsResync: true, error: 'Missing or invalid delta seq.' };
  }
  if (state.lastSeq !== null && pktSeq <= state.lastSeq) {
    return { nextState: state, needsResync: false, ignoredStale: true };
  }
  if (state.lastSeq !== null && packet.prevSeq !== state.lastSeq) {
    return { nextState: state, needsResync: true };
  }
  try {
    const updated = packet.hasChanges
      ? applySessionDelta(state.session, packet)
      : state.session;
    return {
      nextState: {
        session: { ...updated, streamSeq: pktSeq },
        lastSeq: pktSeq,
      },
      needsResync: false,
    };
  } catch (err) {
    return {
      nextState: state,
      needsResync: true,
      error: err instanceof Error ? err.message : 'Failed to apply session delta.',
    };
  }
}

export function applyTokenDeltaPacket(
  state: SessionStreamState,
  packet: ChatTokenDeltaPacket,
): StreamReductionResult {
  if (!state.session) {
    return { nextState: state, needsResync: true };
  }
  try {
    const result = applyChatTokenDelta(state.session, packet);
    if (result.needsResync) {
      return { nextState: state, needsResync: true };
    }
    const pktSeq = normalizeSeq(packet.seq);
    const nextSeq =
      pktSeq !== null && state.lastSeq !== null
        ? Math.max(state.lastSeq, pktSeq)
        : pktSeq ?? state.lastSeq;
    return {
      nextState: {
        session: result.applied ? result.session : state.session,
        lastSeq: nextSeq,
      },
      needsResync: false,
    };
  } catch (err) {
    return {
      nextState: state,
      needsResync: true,
      error: err instanceof Error ? err.message : 'Failed to apply chat token delta.',
    };
  }
}

export function applyTokenDeltaBatch(
  state: SessionStreamState,
  packets: readonly ChatTokenDeltaPacket[],
): StreamReductionResult {
  if (packets.length === 0) {
    return { nextState: state, needsResync: false };
  }
  if (packets.length === 1) {
    return applyTokenDeltaPacket(state, packets[0]);
  }
  if (!state.session) {
    return { nextState: state, needsResync: true };
  }
  try {
    const result = applyChatTokenDeltaBatch(state.session, packets);
    if (result.needsResync) {
      return { nextState: state, needsResync: true };
    }
    let nextSeq = state.lastSeq;
    for (const packet of packets) {
      const pktSeq = normalizeSeq(packet.seq);
      if (pktSeq !== null) {
        nextSeq = nextSeq !== null ? Math.max(nextSeq, pktSeq) : pktSeq;
      }
    }
    return {
      nextState: {
        session: result.applied ? result.session : state.session,
        lastSeq: nextSeq,
      },
      needsResync: false,
    };
  } catch (err) {
    return {
      nextState: state,
      needsResync: true,
      error: err instanceof Error ? err.message : 'Failed to apply chat token delta batch.',
    };
  }
}

export function mergePrependedMessages(
  current: ChatMessage[],
  older: ChatMessage[],
): ChatMessage[] {
  if (older.length === 0) return current;
  const byId = new Map<string, ChatMessage>();
  for (const m of older) byId.set(m.id, m);
  for (const m of current) byId.set(m.id, m);
  const merged = Array.from(byId.values());
  merged.sort((a, b) => {
    const sa = typeof a.seq === 'number' ? a.seq : Number.MAX_SAFE_INTEGER;
    const sb = typeof b.seq === 'number' ? b.seq : Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    return Date.parse(a.timestamp || '') - Date.parse(b.timestamp || '');
  });
  return merged;
}

export function mergePrependedBoard(
  current: BoardMessage[],
  older: BoardMessage[],
): BoardMessage[] {
  if (older.length === 0) return current;
  const bySeq = new Map<number, BoardMessage>();
  for (const b of older) bySeq.set(b.seq, b);
  for (const b of current) bySeq.set(b.seq, b);
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

interface UseSessionSubscriptionOptions {
  activeId: string;
  isDraftNewChat: boolean;
  setSession: Dispatch<SetStateAction<CouncilSession | null>>;
  setSessionUsage: Dispatch<SetStateAction<CouncilUsage | SessionUsageSummary | null>>;
  setSummaries: Dispatch<SetStateAction<CouncilSummary[]>>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  setSseStatus: Dispatch<SetStateAction<'connected' | 'reconnecting' | 'idle'>>;
  setSelectedModel: Dispatch<SetStateAction<string>>;
  setSelectedThinking: Dispatch<SetStateAction<ThinkingLevelOption>>;
  setSelectedProvider: Dispatch<SetStateAction<ProviderRoutingMode>>;
  setSelectedResearchMode: Dispatch<SetStateAction<ResearchMode>>;
  setLoadError: Dispatch<SetStateAction<string | null>>;
}

export interface SessionSubscriptionController {
  applyServerUpdate: (incoming: CouncilSession, streamSeq?: number | null) => boolean;
  applySessionPatch: (
    councilId: string,
    updater: (prev: CouncilSession) => CouncilSession,
    streamSeq?: number | null,
  ) => void;
  prependOlderMessages: (councilId: string, older: ChatMessage[]) => void;
  prependOlderBoard: (councilId: string, older: BoardMessage[]) => void;
  resyncNow: () => void;
  streamHealth: StreamHealthInfo;
  activeCouncilIdRef: React.RefObject<string>;
}

export function useSessionSubscription({
  activeId,
  isDraftNewChat,
  setSession,
  setSessionUsage,
  setSummaries,
  setTabs,
  setSseStatus,
  setSelectedModel,
  setSelectedThinking,
  setSelectedProvider,
  setSelectedResearchMode,
  setLoadError,
}: UseSessionSubscriptionOptions): SessionSubscriptionController {
  const activeCouncilIdRef = useRef<string>(activeId.trim());
  const streamStateRef = useRef<SessionStreamState>({ session: null, lastSeq: null });
  const resyncTriggerRef = useRef<(() => void) | null>(null);
  const [streamHealth, setStreamHealth] = useState<StreamHealthInfo>({
    status: 'idle',
    lastSeq: null,
    lastEventAt: null,
    consecutiveFailures: 0,
    lastError: null,
  });

  useEffect(() => {
    activeCouncilIdRef.current = isDraftNewChat ? '' : activeId.trim();
  }, [activeId, isDraftNewChat]);

  const commitSession = useCallback(
    (updated: CouncilSession, nextSeq: number | null) => {
      setSession(updated);
      if (updated.usageSummary) {
        setSessionUsage(updated.usageSummary);
      }
      setSummaries((prev) => updateSummariesFromSession(prev, updated));
      setStreamHealth((prev) => ({
        ...prev,
        lastSeq: nextSeq ?? prev.lastSeq,
        lastEventAt: new Date().toISOString(),
      }));
    },
    [setSession, setSessionUsage, setSummaries],
  );

  /**
   * Single state owner entry point for REST responses and local session updates (C-25).
   * Strictly ignores stale writes whose `streamSeq` precedes `streamStateRef.current.lastSeq`.
   */
  const applyServerUpdate = useCallback(
    (incoming: CouncilSession, streamSeq?: number | null): boolean => {
      const currentActive = activeCouncilIdRef.current;
      // Allow adopting a freshly created session when caller switches activeId right before/after.
      if (currentActive && incoming.id !== currentActive) {
        return false;
      }
      if (!currentActive) {
        activeCouncilIdRef.current = incoming.id;
      }
      const res = reconcileServerSession(streamStateRef.current, incoming, streamSeq);
      if (res.ignoredStale || !res.nextState.session) {
        return false;
      }
      streamStateRef.current = res.nextState;
      commitSession(res.nextState.session, res.nextState.lastSeq);
      return true;
    },
    [commitSession],
  );

  const applySessionPatch = useCallback(
    (
      councilId: string,
      updater: (prev: CouncilSession) => CouncilSession,
      streamSeq?: number | null,
    ) => {
      if (activeCouncilIdRef.current !== councilId) return;
      const base = streamStateRef.current.session;
      if (!base || base.id !== councilId) return;
      const next = updater(base);
      const authSeq = normalizeSeq(streamSeq);
      const nextSeq =
        authSeq !== null && streamStateRef.current.lastSeq !== null
          ? Math.max(streamStateRef.current.lastSeq, authSeq)
          : authSeq ?? streamStateRef.current.lastSeq;
      streamStateRef.current = {
        session: nextSeq !== null ? { ...next, streamSeq: nextSeq } : next,
        lastSeq: nextSeq,
      };
      commitSession(streamStateRef.current.session!, nextSeq);
    },
    [commitSession],
  );

  const prependOlderMessages = useCallback(
    (councilId: string, older: ChatMessage[]) => {
      if (older.length === 0 || activeCouncilIdRef.current !== councilId) return;
      const base = streamStateRef.current.session;
      if (!base || base.id !== councilId) return;
      const mergedChat = mergePrependedMessages(base.chat, older);
      if (mergedChat.length === base.chat.length) return;
      const nextSession = { ...base, chat: mergedChat };
      streamStateRef.current = { ...streamStateRef.current, session: nextSession };
      setSession(nextSession);
    },
    [setSession],
  );

  const prependOlderBoard = useCallback(
    (councilId: string, older: BoardMessage[]) => {
      if (older.length === 0 || activeCouncilIdRef.current !== councilId) return;
      const base = streamStateRef.current.session;
      if (!base || base.id !== councilId) return;
      const mergedBoard = mergePrependedBoard(base.board, older);
      if (mergedBoard.length === base.board.length) return;
      const nextSession = { ...base, board: mergedBoard };
      streamStateRef.current = { ...streamStateRef.current, session: nextSession };
      setSession(nextSession);
    },
    [setSession],
  );

  const resyncNow = useCallback(() => {
    resyncTriggerRef.current?.();
  }, []);

  useEffect(() => {
    const trimmedId = activeId.trim();
    if (!shouldSubscribeToSession(trimmedId, isDraftNewChat)) {
      resyncTriggerRef.current = null;
      streamStateRef.current = { session: null, lastSeq: null };
      setSseStatus('idle');
      setStreamHealth({
        status: 'idle',
        lastSeq: null,
        lastEventAt: null,
        consecutiveFailures: 0,
        lastError: null,
      });
      if (!trimmedId) {
        setSession(null);
        setSessionUsage(null);
        setLoadError(null);
      }
      return;
    }

    let cancelled = false;
    activeCouncilIdRef.current = trimmedId;
    if (streamStateRef.current.session?.id !== trimmedId) {
      streamStateRef.current = { session: null, lastSeq: null };
    }
    let resyncInFlight = false;
    let resyncTimer: number | null = null;
    let initialFallbackTimer: number | null = null;
    let tokenFlushRafId: number | null = null;
    let tokenFlushTimerId: number | null = null;
    const pendingTokenPackets: ChatTokenDeltaPacket[] = [];
    let consecutiveFailures = 0;
    let wasReconnecting = false;
    let syncedInitialMeta = false;
    let usageRequested = false;

    const clearInitialFallbackTimer = () => {
      if (initialFallbackTimer !== null) {
        window.clearTimeout(initialFallbackTimer);
        initialFallbackTimer = null;
      }
    };

    const clearTokenFlushSchedule = () => {
      if (tokenFlushRafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(tokenFlushRafId);
        tokenFlushRafId = null;
      }
      if (tokenFlushTimerId !== null) {
        window.clearTimeout(tokenFlushTimerId);
        tokenFlushTimerId = null;
      }
    };

    const syncInitialSessionMeta = (data: CouncilSession) => {
      clearInitialFallbackTimer();
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === 'session' && t.councilId === data.id && t.title !== data.title
            ? { ...t, title: data.title }
            : t,
        ),
      );
      setLoadError(null);
      if (!syncedInitialMeta) {
        syncedInitialMeta = true;
        setSessionUsage(data.usageSummary ?? null);
        setSelectedModel(data.defaultModel || 'gemini-4-hydrogen');
        setSelectedThinking(data.defaultThinkingLevel || 'AUTO');
        setSelectedProvider(data.providerPolicy?.mode ?? 'auto');
        if (data.researchMode) {
          setSelectedResearchMode(data.researchMode);
        }
      }
      // Only fetch /usage over REST when the snapshot does not already embed usageSummary
      if (!usageRequested && !data.usageSummary) {
        usageRequested = true;
        const usageFetchStartSeq = streamStateRef.current.lastSeq;
        councilClient
          .getUsage(trimmedId)
          .then((u) => {
            if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
            const currentSeq = streamStateRef.current.lastSeq;
            const sseAdvancedPastFetch =
              usageFetchStartSeq !== null && currentSeq !== null && currentSeq > usageFetchStartSeq;
            if (sseAdvancedPastFetch && streamStateRef.current.session?.usageSummary) {
              return;
            }
            setSessionUsage(u);
          })
          .catch((err) => {
            if (!cancelled && activeCouncilIdRef.current === trimmedId) {
              console.warn(`[Council Usage:${trimmedId}] Failed to fetch usage:`, err);
            }
          });
      }
    };

    const recordStreamHealthy = (seq: number | null) => {
      if (cancelled) return;
      consecutiveFailures = 0;
      wasReconnecting = false;
      setSseStatus('connected');
      setStreamHealth((prev) => ({
        status: 'connected',
        lastSeq: seq ?? prev.lastSeq,
        lastEventAt: new Date().toISOString(),
        consecutiveFailures: 0,
        lastError: null,
      }));
    };

    const recordStreamFailure = (reason: string, shouldScheduleResync: boolean) => {
      if (cancelled) return;
      consecutiveFailures += 1;
      wasReconnecting = true;
      const degraded = consecutiveFailures >= DEGRADED_FAILURE_THRESHOLD;
      setSseStatus('reconnecting');
      setStreamHealth((prev) => ({
        ...prev,
        status: degraded ? 'degraded' : 'reconnecting',
        consecutiveFailures,
        lastError: reason,
      }));
      console.warn(`[Council SSE:${trimmedId}] ${reason} (failure #${consecutiveFailures})`);
      if (shouldScheduleResync) {
        scheduleResync();
      }
    };

    const resyncFromServer = () => {
      if (cancelled || resyncInFlight || activeCouncilIdRef.current !== trimmedId) return;
      resyncInFlight = true;
      councilClient
        .getCouncil(trimmedId)
        .then((fresh) => {
          if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
          // NEVER reset lastSeq = null (C-23): reconcile strictly against authoritative streamSeq
          const freshSeq = normalizeSeq(fresh.streamSeq);
          const result = reconcileServerSession(streamStateRef.current, fresh, freshSeq);
          if (!result.ignoredStale && result.nextState.session) {
            streamStateRef.current = result.nextState;
            commitSession(result.nextState.session, result.nextState.lastSeq);
            syncInitialSessionMeta(result.nextState.session);
          }
          recordStreamHealthy(result.nextState.lastSeq);
          setLoadError(null);
        })
        .catch((err) => {
          if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
          const msg = err instanceof Error ? err.message : 'Unable to resync session from server.';
          if (!streamStateRef.current.session) {
            setLoadError(msg);
          }
          recordStreamFailure(`Resync failed: ${msg}`, false);
        })
        .finally(() => {
          resyncInFlight = false;
        });
    };

    const scheduleResync = () => {
      if (cancelled || resyncTimer !== null) return;
      resyncTimer = window.setTimeout(() => {
        resyncTimer = null;
        resyncFromServer();
      }, RESYNC_DEBOUNCE_MS);
    };

    const flushPendingTokenDeltas = () => {
      clearTokenFlushSchedule();
      if (pendingTokenPackets.length === 0) return;
      const batch = pendingTokenPackets.splice(0, pendingTokenPackets.length);
      if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
      const result = applyTokenDeltaBatch(streamStateRef.current, batch);
      if (result.needsResync) {
        if (result.error) {
          recordStreamFailure(`Token delta error: ${result.error}`, true);
        } else {
          scheduleResync();
        }
        return;
      }
      const sessionChanged =
        result.nextState.session !== null &&
        result.nextState.session !== streamStateRef.current.session;
      const seqChanged = result.nextState.lastSeq !== streamStateRef.current.lastSeq;
      if (sessionChanged || seqChanged) {
        streamStateRef.current = result.nextState;
        if (sessionChanged && result.nextState.session) {
          setSession(result.nextState.session);
        }
        setStreamHealth((prev) => ({
          ...prev,
          status: 'connected',
          lastSeq: result.nextState.lastSeq ?? prev.lastSeq,
          lastEventAt: new Date().toISOString(),
          consecutiveFailures: 0,
          lastError: null,
        }));
      }
    };

    const scheduleTokenDeltaFlush = () => {
      if (tokenFlushRafId !== null || tokenFlushTimerId !== null) return;
      const canUseRaf =
        typeof window !== 'undefined' &&
        typeof window.requestAnimationFrame === 'function' &&
        (typeof document === 'undefined' || document.visibilityState !== 'hidden');
      if (canUseRaf) {
        tokenFlushRafId = window.requestAnimationFrame(() => {
          tokenFlushRafId = null;
          flushPendingTokenDeltas();
        });
      }
      // Guarantee bounded ~33ms flush even if RAF is throttled in a background tab
      tokenFlushTimerId = window.setTimeout(() => {
        tokenFlushTimerId = null;
        flushPendingTokenDeltas();
      }, TOKEN_RENDER_COALESCE_MS);
    };

    resyncTriggerRef.current = resyncFromServer;

    // Open SSE directly without a duplicate parallel GET /api/councils/:id.
    // If we already have a cached session + cursor for this council, pass lastEventId
    // so the server replays only compact deltas instead of re-shipping a full snapshot.
    const existingCursor =
      streamStateRef.current.session?.id === trimmedId ? streamStateRef.current.lastSeq : null;
    const streamUrl = buildStreamUrl(trimmedId, existingCursor);
    const es = new EventSource(streamUrl);

    // Fallback to REST only if SSE fails to deliver initial state within INITIAL_SSE_FALLBACK_MS
    if (!streamStateRef.current.session) {
      initialFallbackTimer = window.setTimeout(() => {
        initialFallbackTimer = null;
        if (!cancelled && !streamStateRef.current.session) {
          resyncFromServer();
        }
      }, INITIAL_SSE_FALLBACK_MS);
    }

    const handleSnapshot = (evt: Event) => {
      if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
      flushPendingTokenDeltas();
      try {
        const packet = JSON.parse((evt as MessageEvent).data) as SessionSnapshotPacket;
        const result = applySnapshotPacket(packet, streamStateRef.current);
        if (!result.ignoredStale && result.nextState.session) {
          streamStateRef.current = result.nextState;
          commitSession(result.nextState.session, result.nextState.lastSeq);
          syncInitialSessionMeta(result.nextState.session);
        }
        recordStreamHealthy(result.nextState.lastSeq);
      } catch (err) {
        recordStreamFailure(
          `Corrupt session_snapshot frame: ${err instanceof Error ? err.message : 'parse error'}`,
          true,
        );
      }
    };

    const handleDelta = (evt: Event) => {
      if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
      // Flush buffered token deltas synchronously before applying state delta so prevSeq stays contiguous
      flushPendingTokenDeltas();
      try {
        const packet = JSON.parse((evt as MessageEvent).data) as SessionDeltaPacket;
        const result = applyDeltaPacket(streamStateRef.current, packet);
        if (result.needsResync) {
          if (result.error) {
            recordStreamFailure(`Delta integrity error: ${result.error}`, true);
          } else {
            scheduleResync();
          }
          return;
        }
        if (!result.ignoredStale && result.nextState.session) {
          streamStateRef.current = result.nextState;
          commitSession(result.nextState.session, result.nextState.lastSeq);
          if (!syncedInitialMeta) {
            syncInitialSessionMeta(result.nextState.session);
          }
        }
        recordStreamHealthy(result.nextState.lastSeq);
      } catch (err) {
        recordStreamFailure(
          `Corrupt session_delta frame: ${err instanceof Error ? err.message : 'parse error'}`,
          true,
        );
      }
    };

    const handleTokenDelta = (evt: Event) => {
      if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
      try {
        const packet = JSON.parse((evt as MessageEvent).data) as ChatTokenDeltaPacket;
        pendingTokenPackets.push(packet);
        scheduleTokenDeltaFlush();
      } catch (err) {
        recordStreamFailure(
          `Corrupt chat_token_delta frame: ${err instanceof Error ? err.message : 'parse error'}`,
          true,
        );
      }
    };

    const handleLegacyState = (evt: Event) => {
      if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
      flushPendingTokenDeltas();
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as CouncilSession;
        const result = reconcileServerSession(streamStateRef.current, parsed, parsed.streamSeq);
        if (!result.ignoredStale && result.nextState.session) {
          streamStateRef.current = result.nextState;
          commitSession(result.nextState.session, result.nextState.lastSeq);
          syncInitialSessionMeta(result.nextState.session);
        }
        recordStreamHealthy(result.nextState.lastSeq);
      } catch (err) {
        recordStreamFailure(
          `Corrupt legacy state frame: ${err instanceof Error ? err.message : 'parse error'}`,
          true,
        );
      }
    };

    es.onopen = () => {
      if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
      const shouldCatchUp = shouldResyncOnSseOpen(streamStateRef.current, wasReconnecting);
      wasReconnecting = false;
      consecutiveFailures = 0;
      setSseStatus('connected');
      setStreamHealth((prev) => ({
        ...prev,
        status: 'connected',
        consecutiveFailures: 0,
        lastError: null,
        lastEventAt: new Date().toISOString(),
      }));
      // Skip redundant full REST resync when SSE reconnects with a valid cursor:
      // EventSource sends Last-Event-ID and server replays missed deltas / snapshot cleanly.
      if (shouldCatchUp) {
        resyncFromServer();
      }
    };

    es.onerror = () => {
      if (cancelled || activeCouncilIdRef.current !== trimmedId) return;
      flushPendingTokenDeltas();
      const missingInitial = !streamStateRef.current.session;
      recordStreamFailure('Live SSE connection interrupted', missingInitial);
    };

    es.addEventListener('session_snapshot', handleSnapshot);
    es.addEventListener('session_delta', handleDelta);
    es.addEventListener('chat_token_delta', handleTokenDelta);
    es.addEventListener('state', handleLegacyState);

    return () => {
      cancelled = true;
      resyncTriggerRef.current = null;
      clearInitialFallbackTimer();
      clearTokenFlushSchedule();
      pendingTokenPackets.length = 0;
      if (resyncTimer !== null) {
        window.clearTimeout(resyncTimer);
        resyncTimer = null;
      }
      es.removeEventListener('session_snapshot', handleSnapshot);
      es.removeEventListener('session_delta', handleDelta);
      es.removeEventListener('chat_token_delta', handleTokenDelta);
      es.removeEventListener('state', handleLegacyState);
      es.onopen = null;
      es.onerror = null;
      es.close();
    };
  }, [
    activeId,
    isDraftNewChat,
    commitSession,
    setSession,
    setSessionUsage,
    setTabs,
    setSseStatus,
    setSelectedModel,
    setSelectedThinking,
    setSelectedProvider,
    setSelectedResearchMode,
    setLoadError,
  ]);

  return {
    applyServerUpdate,
    applySessionPatch,
    prependOlderMessages,
    prependOlderBoard,
    resyncNow,
    streamHealth,
    activeCouncilIdRef,
  };
}
