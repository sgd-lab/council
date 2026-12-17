import { useEffect } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { councilClient, type CouncilUsage } from '../../council/client';
import {
  applySessionDelta,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../council/sseDelta';
import type {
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

export function applySnapshotPacket(
  packet: SessionSnapshotPacket,
): StreamReductionResult {
  return {
    nextState: {
      session: packet.session,
      lastSeq: packet.seq,
    },
    needsResync: false,
  };
}

export function applyDeltaPacket(
  state: SessionStreamState,
  packet: SessionDeltaPacket,
): StreamReductionResult {
  if (!state.session) {
    return { nextState: state, needsResync: true };
  }
  if (state.lastSeq !== null && packet.prevSeq !== state.lastSeq) {
    return { nextState: state, needsResync: true };
  }
  const updated = packet.hasChanges
    ? applySessionDelta(state.session, packet)
    : state.session;
  return {
    nextState: {
      session: updated,
      lastSeq: packet.seq,
    },
    needsResync: false,
  };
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
}: UseSessionSubscriptionOptions) {
  useEffect(() => {
    const trimmedId = activeId.trim();
    if (!shouldSubscribeToSession(trimmedId, isDraftNewChat)) {
      setSseStatus('idle');
      if (!trimmedId) {
        setSession(null);
        setSessionUsage(null);
        setLoadError(null);
      }
      return;
    }
    let cancelled = false;
    let streamState: SessionStreamState = { session: null, lastSeq: null };
    let resyncInFlight = false;

    const applyIncomingSession = (updated: CouncilSession) => {
      if (cancelled) return;
      setSession(updated);
      if (updated.usageSummary) {
        setSessionUsage(updated.usageSummary);
      }
      setSummaries((prev) => updateSummariesFromSession(prev, updated));
    };

    const resyncFromServer = () => {
      if (cancelled || resyncInFlight) return;
      resyncInFlight = true;
      councilClient
        .getCouncil(trimmedId)
        .then((fresh) => {
          if (!cancelled) {
            streamState = { session: fresh, lastSeq: null };
            applyIncomingSession(fresh);
          }
        })
        .catch(() => {})
        .finally(() => {
          resyncInFlight = false;
        });
    };

    councilClient
      .getCouncil(trimmedId)
      .then((data) => {
        if (!cancelled) {
          if (streamState.lastSeq === null) {
            streamState = { session: data, lastSeq: null };
            setSession(data);
          }
          setSessionUsage(data.usageSummary ?? null);
          setSelectedModel(data.defaultModel || 'gemini-4-hydrogen');
          setSelectedThinking(data.defaultThinkingLevel || 'AUTO');
          setSelectedProvider(data.providerPolicy?.mode ?? 'auto');
          if (data.researchMode) {
            setSelectedResearchMode(data.researchMode);
          }
          setTabs((prev) =>
            prev.map((t) =>
              t.kind === 'session' && t.councilId === data.id && t.title !== data.title
                ? { ...t, title: data.title }
                : t,
            ),
          );
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load workspace.');
        }
      });

    councilClient
      .getUsage(trimmedId)
      .then((u) => {
        if (!cancelled) setSessionUsage(u);
      })
      .catch(() => {});

    const streamUrl = `/api/councils/${encodeURIComponent(trimmedId)}/stream`;
    const es = new EventSource(streamUrl);

    const handleSnapshot = (evt: Event) => {
      try {
        const packet = JSON.parse((evt as MessageEvent).data) as SessionSnapshotPacket;
        if (!cancelled) setSseStatus('connected');
        const result = applySnapshotPacket(packet);
        streamState = result.nextState;
        if (result.nextState.session) {
          applyIncomingSession(result.nextState.session);
        }
      } catch {}
    };

    const handleDelta = (evt: Event) => {
      try {
        const packet = JSON.parse((evt as MessageEvent).data) as SessionDeltaPacket;
        if (!cancelled) setSseStatus('connected');
        const result = applyDeltaPacket(streamState, packet);
        if (result.needsResync) {
          resyncFromServer();
          return;
        }
        streamState = result.nextState;
        if (result.nextState.session) {
          applyIncomingSession(result.nextState.session);
        }
      } catch {}
    };

    const handleLegacyState = (evt: Event) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as CouncilSession;
        if (!cancelled) setSseStatus('connected');
        streamState = { session: parsed, lastSeq: null };
        applyIncomingSession(parsed);
      } catch {}
    };

    es.onopen = () => {
      if (!cancelled) setSseStatus('connected');
    };
    es.onerror = () => {
      if (!cancelled) setSseStatus('reconnecting');
    };
    es.addEventListener('session_snapshot', handleSnapshot);
    es.addEventListener('session_delta', handleDelta);
    es.addEventListener('state', handleLegacyState);

    return () => {
      cancelled = true;
      es.removeEventListener('session_snapshot', handleSnapshot);
      es.removeEventListener('session_delta', handleDelta);
      es.removeEventListener('state', handleLegacyState);
      es.onopen = null;
      es.onerror = null;
      es.close();
    };
  }, [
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
  ]);
}
