/**
 * Zustand store managing the WebSocket `ThreadStream` client (`/ws/orchestration`).
 * Handles `snapshot`, `event`, `text-delta`, and `synchronized` frames, live subagent tree
 * state, and automatic exponential-backoff reconnect with `afterSequence` resume.
 */

import { create } from 'zustand';
import { appendAuthTokenToUrl } from '../council/apiAuth';
import {
  applyThreadStreamBatch,
  buildSubagentTree,
  emptyReducedThreadStreamState,
  type ReducedThreadStreamState,
} from './threadStreamReducer';
import type {
  AppThread,
  OrchestrationChatAttachment,
  OrchestrationModelSelection,
  RuntimeRequest,
  SubagentRecord,
  SubagentThreadSummary,
  SubagentTreeNode,
  ThreadId,
  ThreadStreamItem,
} from './orchestrationTypes';

export const ORCHESTRATION_WS_PATH = '/ws/orchestration';
export const MAX_RETAINED_UNSUBSCRIBED_THREADS = 8;
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 15_000;

export type WsStreamStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export interface OrchestrationWsFrame {
  readonly id?: string | number;
  readonly ok?: boolean;
  readonly result?: unknown;
  readonly error?: string;
  readonly type?: string;
  readonly subscriptionId?: string;
  readonly threadId?: string;
  readonly items?: ReadonlyArray<ThreadStreamItem>;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface WebSocketLike {
  readonly readyState: number;
  send: (data: string) => void;
  close: () => void;
  onopen: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
}

export interface OrchestrationStreamState {
  status: WsStreamStatus;
  activeThreadId: ThreadId | null;
  threadsById: Record<ThreadId, AppThread>;
  streamsByThread: Record<ThreadId, ReducedThreadStreamState>;
  subagentsByThread: Record<ThreadId, ReadonlyArray<SubagentRecord>>;
  subagentSummariesByRoot: Record<string, ReadonlyArray<SubagentThreadSummary>>;
  pendingRequestsByThread: Record<ThreadId, ReadonlyArray<RuntimeRequest>>;
  subagentTree: ReadonlyArray<SubagentTreeNode>;
  reconnectAttempts: number;
  lastError: string | null;
  wsUrl: string | null;

  connect: (options?: { url?: string; token?: string; wsFactory?: (url: string) => WebSocketLike }) => void;
  disconnect: () => void;
  subscribeThread: (threadId: ThreadId, afterSequence?: number) => Promise<void>;
  unsubscribeThread: (threadId: ThreadId) => Promise<void>;
  ingestStreamItems: (threadId: ThreadId, items: ReadonlyArray<ThreadStreamItem>) => void;
  upsertThreads: (threads: ReadonlyArray<AppThread>) => void;
  upsertSubagents: (threadId: ThreadId, subagents: ReadonlyArray<SubagentRecord>) => void;
  setSubagentSummaries: (rootThreadId: string, summaries: ReadonlyArray<SubagentThreadSummary>) => void;
  setPendingRequests: (threadId: ThreadId, requests: ReadonlyArray<RuntimeRequest>) => void;
  rebuildSubagentTree: (rootThreadId?: ThreadId | null) => void;
  sendRpc: <T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
  dispatchCommand: (command: Record<string, unknown>) => Promise<unknown>;
  delegateTasks: (params: {
    parentThreadId: ThreadId;
    councilId?: string;
    tasks: ReadonlyArray<{ title: string; brief: string; role?: string; model?: string }>;
    defaultModelSelection?: OrchestrationModelSelection;
  }) => Promise<unknown>;
  steerThread: (params: {
    threadId: ThreadId;
    text: string;
    attachments?: ReadonlyArray<OrchestrationChatAttachment>;
    modelSelection?: OrchestrationModelSelection;
    commandId?: string;
    messageId?: string;
  }) => Promise<unknown>;
  retrySubagent: (params: {
    threadId: ThreadId;
    modelSelection?: OrchestrationModelSelection;
    promptOverride?: string;
    commandId?: string;
  }) => Promise<unknown>;
  stopSubagent: (threadId: ThreadId, reason?: string, commandId?: string) => Promise<unknown>;
  stopWave: (threadId: ThreadId, wavePhase?: string, reason?: string, commandId?: string) => Promise<unknown>;
  respondToRequest: (params: {
    threadId: ThreadId;
    requestId: string;
    decision: 'approved' | 'rejected' | 'answered';
    response?: string;
    answeredBy?: string;
    attachments?: ReadonlyArray<OrchestrationChatAttachment>;
    commandId?: string;
  }) => Promise<unknown>;
  listSubagents: (params: { threadId?: ThreadId; councilId?: string }) => Promise<unknown>;
  interruptThread: (threadId: ThreadId, reason?: string) => Promise<unknown>;
  forceStopThread: (threadId: ThreadId, reason?: string) => Promise<unknown>;
  reset: () => void;
}

function defaultWsUrl(): string {
  if (typeof window === 'undefined') return `ws://127.0.0.1:3000${ORCHESTRATION_WS_PATH}`;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${ORCHESTRATION_WS_PATH}`;
}

function stripTokenQueryParam(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000');
    if (!parsed.searchParams.has('token')) return rawUrl;
    parsed.searchParams.delete('token');
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

let socket: WebSocketLike | null = null;
let explicitConnectToken: string | undefined;
let socketFactory: ((url: string) => WebSocketLike) | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let manualClose = false;
let rpcSeq = 0;
const pendingRpcs = new Map<string, PendingRpc>();
const desiredSubscriptions = new Map<ThreadId, string>();
const unsubscribedThreadLru = new Set<ThreadId>();

function isThreadTreeMetaEqual(prev: AppThread | undefined, next: AppThread): boolean {
  if (!prev) return false;
  return (
    prev.id === next.id &&
    prev.title === next.title &&
    prev.status === next.status &&
    prev.parentThreadId === next.parentThreadId &&
    prev.role === next.role &&
    prev.modelSelection?.model === next.modelSelection?.model &&
    prev.lastErrorClass === next.lastErrorClass &&
    Boolean(prev.activeRunId) === Boolean(next.activeRunId)
  );
}

function resolveScopeRoot(
  threadsById: Record<ThreadId, AppThread>,
  subagentsByThread: Record<ThreadId, ReadonlyArray<SubagentRecord>>,
  explicitRoot?: ThreadId | null,
  activeThreadId?: ThreadId | null,
): ThreadId | null {
  if (explicitRoot !== undefined) return explicitRoot;
  if (!activeThreadId) return null;
  if (threadsById[activeThreadId] || subagentsByThread[activeThreadId]) {
    // Walk up to top-level root if activeThreadId is a child thread
    let root = activeThreadId;
    const seen = new Set<string>();
    while (root && !seen.has(root)) {
      seen.add(root);
      const parent = threadsById[root]?.parentThreadId;
      if (parent && threadsById[parent]) root = parent;
      else break;
    }
    return root;
  }
  return null;
}

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function rejectAllPendingRpcs(message: string): void {
  for (const [id, pending] of pendingRpcs.entries()) {
    clearTimeout(pending.timer);
    pending.reject(new Error(message));
    pendingRpcs.delete(id);
  }
}

function computeSubagentTreeFromState(
  threadsById: Record<ThreadId, AppThread>,
  subagentsByThread: Record<ThreadId, ReadonlyArray<SubagentRecord>>,
  rootThreadId?: ThreadId | null,
): SubagentTreeNode[] {
  if (rootThreadId) {
    // Scoped collection: only gather the connected subtree rooted at `rootThreadId`
    const scopedIds = new Set<string>([rootThreadId]);
    const scopedThreads: AppThread[] = [];
    const rootThr = threadsById[rootThreadId];
    if (rootThr) scopedThreads.push(rootThr);

    // Collect descendants in one pass over parent pointers
    let added = true;
    const allThreads = Object.values(threadsById);
    while (added) {
      added = false;
      for (let i = 0; i < allThreads.length; i += 1) {
        const t = allThreads[i]!;
        if (!scopedIds.has(t.id) && t.parentThreadId && scopedIds.has(t.parentThreadId)) {
          scopedIds.add(t.id);
          scopedThreads.push(t);
          added = true;
        }
      }
    }

    const scopedSubagents: SubagentRecord[] = [];
    for (const id of scopedIds) {
      const list = subagentsByThread[id];
      if (list) {
        for (let i = 0; i < list.length; i += 1) {
          scopedSubagents.push(list[i]!);
        }
      }
    }
    return buildSubagentTree(scopedThreads, scopedSubagents, rootThreadId);
  }

  const allThreads = Object.values(threadsById);
  const allSubagents: SubagentRecord[] = [];
  for (const list of Object.values(subagentsByThread)) {
    for (let i = 0; i < list.length; i += 1) allSubagents.push(list[i]!);
  }
  return buildSubagentTree(allThreads, allSubagents, null);
}

export const useOrchestrationStreamStore = create<OrchestrationStreamState>((set, get) => {
  const openSocket = (url: string) => {
    clearReconnectTimer();
    const factory =
      socketFactory ?? ((targetUrl: string) => new WebSocket(targetUrl) as unknown as WebSocketLike);
    const cleanUrl = stripTokenQueryParam(url);
    const authedUrl = appendAuthTokenToUrl(cleanUrl, explicitConnectToken);
    let nextSocket: WebSocketLike;
    try {
      nextSocket = factory(authedUrl);
    } catch (err) {
      set({
        status: 'error',
        lastError: err instanceof Error ? err.message : 'Unable to open orchestration WebSocket.',
      });
      return;
    }

    socket = nextSocket;
    const isReconnect = get().reconnectAttempts > 0;
    set({ status: isReconnect ? 'reconnecting' : 'connecting', wsUrl: cleanUrl });

    nextSocket.onopen = () => {
      if (socket !== nextSocket) return;
      set({ status: 'connected', reconnectAttempts: 0, lastError: null });

      // Automatically resume every subscribed thread from its last received sequence.
      for (const [threadId, subId] of desiredSubscriptions.entries()) {
        const lastSeq = get().streamsByThread[threadId]?.lastSequence ?? 0;
        const params: Record<string, unknown> = {
          threadId,
          subscriptionId: subId,
          requestCompletionMarker: true,
          acceptTextDeltas: true,
        };
        if (lastSeq > 0) params.afterSequence = lastSeq;
        void get()
          .sendRpc('subscribeThread', params)
          .catch(() => {
            // Will retry on next reconnect cycle.
          });
      }
    };

    nextSocket.onmessage = (event: MessageEvent) => {
      if (socket !== nextSocket) return;
      let frame: OrchestrationWsFrame;
      try {
        frame = JSON.parse(String(event.data)) as OrchestrationWsFrame;
      } catch {
        return;
      }

      if (frame.type === 'thread.stream' && frame.threadId && Array.isArray(frame.items)) {
        get().ingestStreamItems(frame.threadId, frame.items);
        return;
      }

      if (frame.type === 'thread.stream.error' && frame.threadId) {
        set({ lastError: frame.error ?? `Stream error on ${frame.threadId}` });
        // Force a fresh snapshot resume (afterSequence omitted) when stream falls behind.
        const subId = desiredSubscriptions.get(frame.threadId) ?? `sub:${frame.threadId}`;
        void get()
          .sendRpc('subscribeThread', {
            threadId: frame.threadId,
            subscriptionId: subId,
            requestCompletionMarker: true,
            acceptTextDeltas: true,
          })
          .catch(() => {});
        return;
      }

      if (frame.id !== undefined) {
        const key = String(frame.id);
        const pending = pendingRpcs.get(key);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingRpcs.delete(key);
        if (frame.ok) {
          pending.resolve(frame.result);
        } else {
          pending.reject(new Error(frame.error ?? 'Orchestration RPC failed.'));
        }
      }
    };

    nextSocket.onerror = () => {
      if (socket !== nextSocket) return;
      set({ lastError: 'Orchestration WebSocket transport error.' });
    };

    nextSocket.onclose = () => {
      if (socket !== nextSocket) return;
      socket = null;
      rejectAllPendingRpcs('Orchestration WebSocket closed.');
      if (manualClose) {
        set({ status: 'closed' });
        return;
      }
      const attempts = get().reconnectAttempts + 1;
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (attempts - 1));
      set({ status: 'reconnecting', reconnectAttempts: attempts });
      reconnectTimer = setTimeout(() => {
        if (!manualClose && get().wsUrl) {
          openSocket(get().wsUrl!);
        }
      }, delay);
    };
  };

  return {
    status: 'idle',
    activeThreadId: null,
    threadsById: {},
    streamsByThread: {},
    subagentsByThread: {},
    subagentSummariesByRoot: {},
    pendingRequestsByThread: {},
    subagentTree: [],
    reconnectAttempts: 0,
    lastError: null,
    wsUrl: null,

    connect: (options) => {
      if (typeof WebSocket === 'undefined' && !options?.wsFactory) return;
      manualClose = false;
      socketFactory = options?.wsFactory ?? socketFactory;
      explicitConnectToken = options?.token;
      const targetUrl = stripTokenQueryParam(options?.url ?? defaultWsUrl());
      if (socket && (socket.readyState === 0 || socket.readyState === 1) && get().wsUrl === targetUrl) {
        return;
      }
      if (socket) {
        const prev = socket;
        socket = null;
        try {
          prev.close();
        } catch {
          // ignore
        }
      }
      openSocket(targetUrl);
    },

    disconnect: () => {
      manualClose = true;
      clearReconnectTimer();
      desiredSubscriptions.clear();
      if (socket) {
        const prev = socket;
        socket = null;
        try {
          prev.close();
        } catch {
          // ignore
        }
      }
      rejectAllPendingRpcs('Orchestration WebSocket disconnected.');
      set({ status: 'closed', reconnectAttempts: 0 });
    },

    subscribeThread: async (threadId, afterSequence) => {
      const cleanId = threadId.trim();
      if (!cleanId) return;
      const subId = `sub:${cleanId}`;
      desiredSubscriptions.set(cleanId, subId);
      unsubscribedThreadLru.delete(cleanId);
      set((state) => {
        if (state.activeThreadId === cleanId) return state;
        const scopeRoot = resolveScopeRoot(state.threadsById, state.subagentsByThread, undefined, cleanId);
        return {
          activeThreadId: cleanId,
          subagentTree:
            scopeRoot !== null
              ? computeSubagentTreeFromState(state.threadsById, state.subagentsByThread, scopeRoot)
              : state.subagentTree,
        };
      });

      if (!socket || socket.readyState !== 1) {
        const status = get().status;
        if (status === 'idle' || status === 'closed') {
          get().connect();
        }
        return;
      }

      const existingSeq = afterSequence ?? get().streamsByThread[cleanId]?.lastSequence ?? 0;
      const params: Record<string, unknown> = {
        threadId: cleanId,
        subscriptionId: subId,
        requestCompletionMarker: true,
        acceptTextDeltas: true,
      };
      if (existingSeq > 0) params.afterSequence = existingSeq;

      await get().sendRpc('subscribeThread', params);
    },

    unsubscribeThread: async (threadId) => {
      const cleanId = threadId.trim();
      if (!cleanId) return;
      const subId = desiredSubscriptions.get(cleanId);
      desiredSubscriptions.delete(cleanId);

      // Record in LRU of unsubscribed threads and evict oldest entries beyond MAX_RETAINED_UNSUBSCRIBED_THREADS
      unsubscribedThreadLru.delete(cleanId);
      unsubscribedThreadLru.add(cleanId);

      if (unsubscribedThreadLru.size > MAX_RETAINED_UNSUBSCRIBED_THREADS) {
        const toEvict: ThreadId[] = [];
        for (const candidate of unsubscribedThreadLru) {
          if (unsubscribedThreadLru.size - toEvict.length <= MAX_RETAINED_UNSUBSCRIBED_THREADS) {
            break;
          }
          if (!desiredSubscriptions.has(candidate)) {
            toEvict.push(candidate);
          }
        }
        if (toEvict.length > 0) {
          for (const id of toEvict) unsubscribedThreadLru.delete(id);
          const evictSet = new Set<ThreadId>(toEvict);
          set((state) => {
            const nextStreams = { ...state.streamsByThread };
            const nextThreads = { ...state.threadsById };
            const nextSubagents = { ...state.subagentsByThread };
            const nextSummaries = { ...state.subagentSummariesByRoot };
            const nextPending = { ...state.pendingRequestsByThread };
            let mutated = false;
            let treeMutated = false;

            for (const id of evictSet) {
              if (id in nextStreams) {
                delete nextStreams[id];
                mutated = true;
              }
              if (id in nextSubagents) {
                delete nextSubagents[id];
                mutated = true;
                treeMutated = true;
              }
              if (id in nextSummaries) {
                delete nextSummaries[id];
                mutated = true;
              }
              if (id in nextPending) {
                delete nextPending[id];
                mutated = true;
              }
              if (id in nextThreads) {
                delete nextThreads[id];
                mutated = true;
                treeMutated = true;
              }
            }

            // Also evict orphaned child threads whose parent was evicted and aren't subscribed
            for (const [tid, thr] of Object.entries(nextThreads)) {
              if (
                thr.parentThreadId &&
                evictSet.has(thr.parentThreadId) &&
                !desiredSubscriptions.has(tid)
              ) {
                delete nextThreads[tid];
                delete nextStreams[tid];
                delete nextSubagents[tid];
                delete nextPending[tid];
                mutated = true;
                treeMutated = true;
              }
            }

            if (!mutated) return state;
            const nextActive =
              state.activeThreadId && evictSet.has(state.activeThreadId)
                ? null
                : state.activeThreadId;
            const scopeRoot = resolveScopeRoot(nextThreads, nextSubagents, undefined, nextActive);
            return {
              activeThreadId: nextActive,
              streamsByThread: nextStreams,
              threadsById: nextThreads,
              subagentsByThread: nextSubagents,
              subagentSummariesByRoot: nextSummaries,
              pendingRequestsByThread: nextPending,
              subagentTree: treeMutated
                ? computeSubagentTreeFromState(nextThreads, nextSubagents, scopeRoot)
                : state.subagentTree,
            };
          });
        }
      }

      if (subId && socket && socket.readyState === 1) {
        await get().sendRpc('unsubscribeThread', { subscriptionId: subId }).catch(() => {});
      }
    },

    ingestStreamItems: (threadId, items) => {
      if (items.length === 0) return;
      set((state) => {
        const prev = state.streamsByThread[threadId] ?? emptyReducedThreadStreamState();
        const next = applyThreadStreamBatch(prev, items);
        if (next === prev) return state;

        let nextThreadsById = state.threadsById;
        let nextSubagentsByThread = state.subagentsByThread;
        let nextPendingRequestsByThread = state.pendingRequestsByThread;
        let treeDirty = false;

        if (next.projection) {
          const thr = next.projection.thread;
          const prevThr = state.threadsById[thr.id];
          if (prevThr !== thr) {
            nextThreadsById = { ...state.threadsById, [thr.id]: thr };
            if (!isThreadTreeMetaEqual(prevThr, thr)) {
              treeDirty = true;
            }
          }
          if (next.projection.subagents !== state.subagentsByThread[threadId]) {
            nextSubagentsByThread = {
              ...state.subagentsByThread,
              [threadId]: next.projection.subagents,
            };
            treeDirty = true;
          }
          if (
            next.projection.pendingRequests &&
            next.projection.pendingRequests !== state.pendingRequestsByThread[threadId]
          ) {
            nextPendingRequestsByThread = {
              ...state.pendingRequestsByThread,
              [threadId]: next.projection.pendingRequests,
            };
          }
        }

        // If a gap was detected during live text-delta application, schedule snapshot resync once per transition.
        if (!prev.needsSnapshot && next.needsSnapshot && socket && socket.readyState === 1) {
          const subId = desiredSubscriptions.get(threadId) ?? `sub:${threadId}`;
          queueMicrotask(() => {
            if (!desiredSubscriptions.has(threadId)) return;
            void get()
              .sendRpc('subscribeThread', {
                threadId,
                subscriptionId: subId,
                requestCompletionMarker: true,
                acceptTextDeltas: true,
              })
              .catch(() => {});
          });
        }

        const scopeRoot = treeDirty
          ? resolveScopeRoot(nextThreadsById, nextSubagentsByThread, undefined, state.activeThreadId)
          : null;

        return {
          streamsByThread: {
            ...state.streamsByThread,
            [threadId]: next,
          },
          threadsById: nextThreadsById,
          subagentsByThread: nextSubagentsByThread,
          pendingRequestsByThread: nextPendingRequestsByThread,
          subagentTree: treeDirty
            ? computeSubagentTreeFromState(nextThreadsById, nextSubagentsByThread, scopeRoot)
            : state.subagentTree,
        };
      });
    },

    upsertThreads: (threads) => {
      if (threads.length === 0) return;
      set((state) => {
        const nextThreads = { ...state.threadsById };
        let treeDirty = false;
        for (const t of threads) {
          if (!isThreadTreeMetaEqual(nextThreads[t.id], t)) {
            treeDirty = true;
          }
          nextThreads[t.id] = t;
        }
        const scopeRoot = treeDirty
          ? resolveScopeRoot(nextThreads, state.subagentsByThread, undefined, state.activeThreadId)
          : null;
        return {
          threadsById: nextThreads,
          subagentTree: treeDirty
            ? computeSubagentTreeFromState(nextThreads, state.subagentsByThread, scopeRoot)
            : state.subagentTree,
        };
      });
    },

    upsertSubagents: (threadId, subagents) => {
      set((state) => {
        const nextSubagents = { ...state.subagentsByThread, [threadId]: subagents };
        const scopeRoot = resolveScopeRoot(
          state.threadsById,
          nextSubagents,
          undefined,
          state.activeThreadId,
        );
        return {
          subagentsByThread: nextSubagents,
          subagentTree: computeSubagentTreeFromState(state.threadsById, nextSubagents, scopeRoot),
        };
      });
    },

    setSubagentSummaries: (rootThreadId, summaries) => {
      set((state) => ({
        subagentSummariesByRoot: {
          ...state.subagentSummariesByRoot,
          [rootThreadId]: summaries,
        },
      }));
    },

    setPendingRequests: (threadId, requests) => {
      set((state) => ({
        pendingRequestsByThread: {
          ...state.pendingRequestsByThread,
          [threadId]: requests,
        },
      }));
    },

    rebuildSubagentTree: (rootThreadId) => {
      set((state) => ({
        subagentTree: computeSubagentTreeFromState(
          state.threadsById,
          state.subagentsByThread,
          rootThreadId,
        ),
      }));
    },

    sendRpc: (method, params = {}, timeoutMs = 15_000) => {
      if (!socket || socket.readyState !== 1) {
        return Promise.reject(new Error('Orchestration WebSocket is not connected.'));
      }
      rpcSeq += 1;
      const id = `rpc-${rpcSeq}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingRpcs.delete(id);
          reject(new Error(`Orchestration RPC "${method}" timed out.`));
        }, timeoutMs);
        pendingRpcs.set(id, {
          resolve: resolve as (value: unknown) => void,
          reject,
          timer,
        });
        try {
          socket!.send(JSON.stringify({ id, method, params }));
        } catch (err) {
          clearTimeout(timer);
          pendingRpcs.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    },

    dispatchCommand: (command) => get().sendRpc('dispatchCommand', { command }),

    delegateTasks: (params) => get().sendRpc('delegateTasks', params as unknown as Record<string, unknown>),

    steerThread: (params) => get().sendRpc('steerThread', params as unknown as Record<string, unknown>),

    retrySubagent: (params) => get().sendRpc('retrySubagent', params as unknown as Record<string, unknown>),

    stopSubagent: (threadId, reason, commandId) =>
      get().sendRpc('stopSubagent', {
        threadId,
        ...(reason ? { reason } : {}),
        ...(commandId ? { commandId } : {}),
      }),

    stopWave: (threadId, wavePhase, reason, commandId) =>
      get().sendRpc('stopWave', {
        threadId,
        ...(wavePhase ? { wavePhase } : {}),
        ...(reason ? { reason } : {}),
        ...(commandId ? { commandId } : {}),
      }),

    respondToRequest: (params) =>
      get().sendRpc('respondToRequest', params as unknown as Record<string, unknown>),

    listSubagents: (params) =>
      get().sendRpc('listSubagents', params as unknown as Record<string, unknown>),

    interruptThread: (threadId, reason) =>
      get().sendRpc('interruptThread', { threadId, ...(reason ? { reason } : {}) }),

    forceStopThread: (threadId, reason) =>
      get().sendRpc('forceStopThread', { threadId, ...(reason ? { reason } : {}) }),

    reset: () => {
      manualClose = true;
      clearReconnectTimer();
      desiredSubscriptions.clear();
      unsubscribedThreadLru.clear();
      if (socket) {
        const prev = socket;
        socket = null;
        try {
          prev.close();
        } catch {
          // ignore
        }
      }
      socketFactory = null;
      explicitConnectToken = undefined;
      rejectAllPendingRpcs('Store reset.');
      set({
        status: 'idle',
        activeThreadId: null,
        threadsById: {},
        streamsByThread: {},
        subagentsByThread: {},
        subagentSummariesByRoot: {},
        pendingRequestsByThread: {},
        subagentTree: [],
        reconnectAttempts: 0,
        lastError: null,
        wsUrl: null,
      });
    },
  };
});
