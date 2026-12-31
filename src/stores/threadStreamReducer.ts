/**
 * Pure deterministic reducer for Phase 1 `/ws/orchestration` `ThreadStream` frames
 * (`snapshot`, `event`, `text-delta`, `synchronized`) plus nested subagent tree builder.
 */

import type {
  AppThread,
  ConversationMessage,
  ExecutionNode,
  PlanArtifact,
  RuntimeRequest,
  SubagentDisplayStatus,
  SubagentRecord,
  SubagentTreeNode,
  ThreadId,
  ThreadProjection,
  ThreadStreamItem,
  ThreadTextDelta,
  TurnItem,
} from './orchestrationTypes';

export interface ReducedThreadStreamState {
  readonly projection: ThreadProjection | null;
  readonly lastSequence: number;
  readonly synchronized: boolean;
  readonly needsSnapshot: boolean;
  readonly textDeltasApplied: number;
}

export function emptyReducedThreadStreamState(): ReducedThreadStreamState {
  return {
    projection: null,
    lastSequence: 0,
    synchronized: false,
    needsSnapshot: false,
    textDeltasApplied: 0,
  };
}

function findIndexFromEnd<T extends { readonly id: string }>(
  list: ReadonlyArray<T>,
  id: string,
): number {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]!.id === id) return i;
  }
  return -1;
}

function upsertById<T extends { readonly id: string }>(
  list: ReadonlyArray<T>,
  nextItem: T,
): ReadonlyArray<T> {
  const idx = findIndexFromEnd(list, nextItem.id);
  if (idx === -1) return [...list, nextItem];
  const copy = list.slice();
  copy[idx] = nextItem;
  return copy;
}

function applyTextChunkAtOffset(existing: string, offset: number, chunk: string): string | null {
  if (offset < 0 || offset > existing.length) {
    return null;
  }
  if (offset === existing.length) {
    return existing + chunk;
  }
  return existing.slice(0, offset) + chunk;
}

function applyTextDeltaToProjection(
  projection: ThreadProjection,
  delta: ThreadTextDelta,
): { projection: ThreadProjection; gapDetected: boolean } {
  if (delta.target === 'message') {
    const idx = findIndexFromEnd(projection.messages, delta.id);
    if (idx === -1) return { projection, gapDetected: true };
    const existing = projection.messages[idx]!;
    const mergedText = applyTextChunkAtOffset(existing.text, delta.offset, delta.chunk);
    if (mergedText === null) return { projection, gapDetected: true };
    const nextMessages = projection.messages.slice();
    nextMessages[idx] = {
      ...existing,
      text: mergedText,
      streaming: delta.done ? false : existing.streaming,
      updatedAt: delta.updatedAt ?? delta.occurredAt,
    };

    let nextTurnItems = projection.turnItems;
    if (delta.mirrorItemId) {
      const mIdx = findIndexFromEnd(projection.turnItems, delta.mirrorItemId);
      if (mIdx !== -1) {
        const ti = projection.turnItems[mIdx]!;
        if (ti.type === 'assistant_message') {
          const mirrorText = applyTextChunkAtOffset(ti.text, delta.offset, delta.chunk);
          if (mirrorText !== null) {
            const copy = projection.turnItems.slice();
            copy[mIdx] = {
              ...ti,
              text: mirrorText,
              streaming: delta.done ? false : ti.streaming,
              status: delta.done ? 'completed' : ti.status,
              completedAt: delta.done ? (delta.mirrorUpdatedAt ?? delta.occurredAt) : ti.completedAt,
              updatedAt: delta.mirrorUpdatedAt ?? delta.occurredAt,
            };
            nextTurnItems = copy;
          }
        }
      }
    }

    return {
      projection: {
        ...projection,
        messages: nextMessages,
        turnItems: nextTurnItems,
      },
      gapDetected: false,
    };
  }

  if (delta.target === 'turn-item') {
    const idx = findIndexFromEnd(projection.turnItems, delta.id);
    if (idx === -1) return { projection, gapDetected: true };
    const existing = projection.turnItems[idx]!;
    const nextTurnItems = projection.turnItems.slice();
    if (existing.type === 'proposed_plan') {
      const merged = applyTextChunkAtOffset(existing.markdown, delta.offset, delta.chunk);
      if (merged === null) return { projection, gapDetected: true };
      nextTurnItems[idx] = {
        ...existing,
        markdown: merged,
        streaming: delta.done ? false : existing.streaming,
        status: delta.done ? 'completed' : existing.status,
        completedAt: delta.done ? (delta.updatedAt ?? delta.occurredAt) : existing.completedAt,
        updatedAt: delta.updatedAt ?? delta.occurredAt,
      };
    } else if (existing.type === 'assistant_message' || existing.type === 'reasoning') {
      const merged = applyTextChunkAtOffset(existing.text, delta.offset, delta.chunk);
      if (merged === null) return { projection, gapDetected: true };
      nextTurnItems[idx] = {
        ...existing,
        text: merged,
        streaming: delta.done ? false : existing.streaming,
        status: delta.done ? 'completed' : existing.status,
        completedAt: delta.done ? (delta.updatedAt ?? delta.occurredAt) : existing.completedAt,
        updatedAt: delta.updatedAt ?? delta.occurredAt,
      };
    }
    return {
      projection: {
        ...projection,
        turnItems: nextTurnItems,
      },
      gapDetected: false,
    };
  }

  if (delta.target === 'plan') {
    const idx = findIndexFromEnd(projection.plans, delta.id);
    if (idx === -1) return { projection, gapDetected: true };
    const existing = projection.plans[idx]!;
    const merged = applyTextChunkAtOffset(existing.markdown, delta.offset, delta.chunk);
    if (merged === null) return { projection, gapDetected: true };
    const nextPlans = projection.plans.slice();
    nextPlans[idx] = {
      ...existing,
      markdown: merged,
      updatedAt: delta.updatedAt ?? delta.occurredAt,
    };
    return {
      projection: {
        ...projection,
        plans: nextPlans,
      },
      gapDetected: false,
    };
  }

  return { projection, gapDetected: false };
}

export function applyThreadStreamItem(
  state: ReducedThreadStreamState,
  item: ThreadStreamItem,
): ReducedThreadStreamState {
  if (item.kind === 'snapshot') {
    if (item.snapshotSequence < state.lastSequence && state.projection !== null) {
      return state;
    }
    return {
      projection: item.projection,
      lastSequence: Math.max(state.lastSequence, item.snapshotSequence),
      synchronized: state.synchronized,
      needsSnapshot: false,
      textDeltasApplied: state.textDeltasApplied,
    };
  }

  if (item.kind === 'synchronized') {
    return {
      ...state,
      synchronized: true,
    };
  }

  if (item.kind === 'text-delta') {
    if (item.sequence <= state.lastSequence) return state;
    if (!state.projection) {
      return { ...state, needsSnapshot: true };
    }
    const { projection, gapDetected } = applyTextDeltaToProjection(state.projection, item);
    if (gapDetected) {
      return { ...state, needsSnapshot: true };
    }
    return {
      ...state,
      projection,
      lastSequence: item.sequence,
      textDeltasApplied: state.textDeltasApplied + 1,
    };
  }

  // item.kind === 'event'
  if (item.sequence <= state.lastSequence) return state;
  if (!state.projection) {
    return { ...state, needsSnapshot: true };
  }

  const ev = item.event;
  let nextProjection = state.projection;
  switch (ev.type) {
    case 'thread.created':
    case 'thread.updated':
      nextProjection = { ...nextProjection, thread: ev.payload as AppThread };
      break;
    case 'thread.model-selection-updated': {
      const payload = ev.payload as { modelSelection: AppThread['modelSelection'] };
      nextProjection = {
        ...nextProjection,
        thread: {
          ...nextProjection.thread,
          modelSelection: payload.modelSelection,
          updatedAt: ev.occurredAt,
        },
      };
      break;
    }
    case 'node.updated':
      nextProjection = {
        ...nextProjection,
        nodes: upsertById(nextProjection.nodes, ev.payload as ExecutionNode),
      };
      break;
    case 'subagent.updated':
      nextProjection = {
        ...nextProjection,
        subagents: upsertById(nextProjection.subagents, ev.payload as SubagentRecord),
      };
      break;
    case 'message.updated':
      nextProjection = {
        ...nextProjection,
        messages: upsertById(nextProjection.messages, ev.payload as ConversationMessage),
      };
      break;
    case 'turn-item.updated':
      nextProjection = {
        ...nextProjection,
        turnItems: upsertById(nextProjection.turnItems, ev.payload as TurnItem),
      };
      break;
    case 'plan.updated':
      nextProjection = {
        ...nextProjection,
        plans: upsertById(nextProjection.plans, ev.payload as PlanArtifact),
      };
      break;
    case 'runtime-request.updated': {
      const req = ev.payload as RuntimeRequest;
      const existing = nextProjection.pendingRequests ?? [];
      nextProjection = {
        ...nextProjection,
        pendingRequests: upsertById(existing, req),
      };
      break;
    }
    default:
      break;
  }

  return {
    ...state,
    projection: nextProjection,
    lastSequence: item.sequence,
  };
}

interface DraftList<T extends { readonly id: string }> {
  list: T[];
  indexMap: Map<string, number> | null;
  ownedIndices: Set<number> | null;
  ops: number;
}

function createDraftList<T extends { readonly id: string }>(source: ReadonlyArray<T>): DraftList<T> {
  return {
    list: source.slice(),
    indexMap: null,
    ownedIndices: null,
    ops: 0,
  };
}

function findInDraft<T extends { readonly id: string }>(draft: DraftList<T>, id: string): number {
  const list = draft.list;
  const len = list.length;
  // O(1) fast path for active tail element (streaming deltas & recent updates)
  if (len > 0 && list[len - 1]!.id === id) {
    return len - 1;
  }
  if (draft.indexMap !== null) {
    const idx = draft.indexMap.get(id);
    return idx === undefined ? -1 : idx;
  }
  draft.ops += 1;
  // Lazily build O(1) index map once a batch touches multiple non-tail items on a non-trivial list
  if (draft.ops >= 4 && len >= 16) {
    const map = new Map<string, number>();
    for (let i = 0; i < len; i += 1) {
      map.set(list[i]!.id, i);
    }
    draft.indexMap = map;
    const idx = map.get(id);
    return idx === undefined ? -1 : idx;
  }
  return findIndexFromEnd(list, id);
}

function upsertInDraft<T extends { readonly id: string }>(draft: DraftList<T>, nextItem: T): void {
  const idx = findInDraft(draft, nextItem.id);
  if (idx === -1) {
    const nextIdx = draft.list.length;
    draft.list.push(nextItem);
    if (draft.indexMap !== null) {
      draft.indexMap.set(nextItem.id, nextIdx);
    }
    if (draft.ownedIndices !== null) {
      draft.ownedIndices.delete(nextIdx);
    }
  } else {
    draft.list[idx] = nextItem;
    if (draft.ownedIndices !== null) {
      draft.ownedIndices.delete(idx);
    }
  }
}

export function applyThreadStreamBatch(
  state: ReducedThreadStreamState,
  items: ReadonlyArray<ThreadStreamItem>,
): ReducedThreadStreamState {
  if (items.length === 0) return state;
  if (items.length === 1) return applyThreadStreamItem(state, items[0]!);

  let projection: ThreadProjection | null = state.projection;
  let lastSequence = state.lastSequence;
  let synchronized = state.synchronized;
  let needsSnapshot = state.needsSnapshot;
  let textDeltasApplied = state.textDeltasApplied;
  let changed = false;

  // Copy-on-write batch drafts: each collection is cloned at most ONCE per batch.
  const drafts: {
    thread: AppThread | null;
    messages: DraftList<ConversationMessage> | null;
    turnItems: DraftList<TurnItem> | null;
    nodes: DraftList<ExecutionNode> | null;
    subagents: DraftList<SubagentRecord> | null;
    plans: DraftList<PlanArtifact> | null;
    pendingRequests: DraftList<RuntimeRequest> | null;
  } = {
    thread: null,
    messages: null,
    turnItems: null,
    nodes: null,
    subagents: null,
    plans: null,
    pendingRequests: null,
  };

  const resetDrafts = () => {
    drafts.thread = null;
    drafts.messages = null;
    drafts.turnItems = null;
    drafts.nodes = null;
    drafts.subagents = null;
    drafts.plans = null;
    drafts.pendingRequests = null;
  };

  const ensureMessagesDraft = (): DraftList<ConversationMessage> => {
    if (drafts.messages === null) drafts.messages = createDraftList(projection!.messages);
    return drafts.messages;
  };
  const ensureTurnItemsDraft = (): DraftList<TurnItem> => {
    if (drafts.turnItems === null) drafts.turnItems = createDraftList(projection!.turnItems);
    return drafts.turnItems;
  };
  const ensureNodesDraft = (): DraftList<ExecutionNode> => {
    if (drafts.nodes === null) drafts.nodes = createDraftList(projection!.nodes);
    return drafts.nodes;
  };
  const ensureSubagentsDraft = (): DraftList<SubagentRecord> => {
    if (drafts.subagents === null) drafts.subagents = createDraftList(projection!.subagents);
    return drafts.subagents;
  };
  const ensurePlansDraft = (): DraftList<PlanArtifact> => {
    if (drafts.plans === null) drafts.plans = createDraftList(projection!.plans);
    return drafts.plans;
  };
  const ensurePendingRequestsDraft = (): DraftList<RuntimeRequest> => {
    if (drafts.pendingRequests === null) {
      drafts.pendingRequests = createDraftList(projection!.pendingRequests ?? []);
    }
    return drafts.pendingRequests;
  };

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;

    if (item.kind === 'snapshot') {
      if (item.snapshotSequence < lastSequence && projection !== null) {
        continue;
      }
      projection = item.projection;
      lastSequence = Math.max(lastSequence, item.snapshotSequence);
      needsSnapshot = false;
      resetDrafts();
      changed = true;
      continue;
    }

    if (item.kind === 'synchronized') {
      if (!synchronized) {
        synchronized = true;
        changed = true;
      }
      continue;
    }

    if (item.sequence <= lastSequence) continue;

    if (projection === null) {
      if (!needsSnapshot) {
        needsSnapshot = true;
        changed = true;
      }
      continue;
    }

    if (item.kind === 'text-delta') {
      if (item.target === 'message') {
        const msgList = drafts.messages ? drafts.messages.list : projection.messages;
        const idx = drafts.messages
          ? findInDraft(drafts.messages, item.id)
          : findIndexFromEnd(msgList, item.id);
        if (idx === -1) {
          needsSnapshot = true;
          changed = true;
          continue;
        }
        const existing = msgList[idx]!;
        const mergedText = applyTextChunkAtOffset(existing.text, item.offset, item.chunk);
        if (mergedText === null) {
          needsSnapshot = true;
          changed = true;
          continue;
        }
        const mDraft = ensureMessagesDraft();
        if (mDraft.ownedIndices === null) mDraft.ownedIndices = new Set<number>();
        if (mDraft.ownedIndices.has(idx)) {
          const mutableMsg = mDraft.list[idx] as {
            text: string;
            streaming?: boolean;
            updatedAt?: string;
          };
          mutableMsg.text = mergedText;
          if (item.done) mutableMsg.streaming = false;
          mutableMsg.updatedAt = item.updatedAt ?? item.occurredAt;
        } else {
          mDraft.list[idx] = {
            ...existing,
            text: mergedText,
            streaming: item.done ? false : existing.streaming,
            updatedAt: item.updatedAt ?? item.occurredAt,
          };
          mDraft.ownedIndices.add(idx);
        }

        if (item.mirrorItemId) {
          const tiList = drafts.turnItems ? drafts.turnItems.list : projection.turnItems;
          const mIdx = drafts.turnItems
            ? findInDraft(drafts.turnItems, item.mirrorItemId)
            : findIndexFromEnd(tiList, item.mirrorItemId);
          if (mIdx !== -1) {
            const ti = tiList[mIdx]!;
            if (ti.type === 'assistant_message') {
              const mirrorText = applyTextChunkAtOffset(ti.text, item.offset, item.chunk);
              if (mirrorText !== null) {
                const tDraft = ensureTurnItemsDraft();
                if (tDraft.ownedIndices === null) tDraft.ownedIndices = new Set<number>();
                if (tDraft.ownedIndices.has(mIdx)) {
                  const mutableTi = tDraft.list[mIdx] as {
                    text: string;
                    streaming?: boolean;
                    status: string;
                    completedAt?: string | null;
                    updatedAt: string;
                  };
                  mutableTi.text = mirrorText;
                  if (item.done) {
                    mutableTi.streaming = false;
                    mutableTi.status = 'completed';
                    mutableTi.completedAt = item.mirrorUpdatedAt ?? item.occurredAt;
                  }
                  mutableTi.updatedAt = item.mirrorUpdatedAt ?? item.occurredAt;
                } else {
                  tDraft.list[mIdx] = {
                    ...ti,
                    text: mirrorText,
                    streaming: item.done ? false : ti.streaming,
                    status: item.done ? 'completed' : ti.status,
                    completedAt: item.done
                      ? (item.mirrorUpdatedAt ?? item.occurredAt)
                      : ti.completedAt,
                    updatedAt: item.mirrorUpdatedAt ?? item.occurredAt,
                  };
                  tDraft.ownedIndices.add(mIdx);
                }
              }
            }
          }
        }

        lastSequence = item.sequence;
        textDeltasApplied += 1;
        changed = true;
        continue;
      }

      if (item.target === 'turn-item') {
        const tiList = drafts.turnItems ? drafts.turnItems.list : projection.turnItems;
        const idx = drafts.turnItems
          ? findInDraft(drafts.turnItems, item.id)
          : findIndexFromEnd(tiList, item.id);
        if (idx === -1) {
          needsSnapshot = true;
          changed = true;
          continue;
        }
        const existing = tiList[idx]!;
        if (existing.type === 'proposed_plan') {
          const merged = applyTextChunkAtOffset(existing.markdown, item.offset, item.chunk);
          if (merged === null) {
            needsSnapshot = true;
            changed = true;
            continue;
          }
          const tDraft = ensureTurnItemsDraft();
          if (tDraft.ownedIndices === null) tDraft.ownedIndices = new Set<number>();
          if (tDraft.ownedIndices.has(idx)) {
            const mutableTi = tDraft.list[idx] as {
              markdown: string;
              streaming?: boolean;
              status: string;
              completedAt?: string | null;
              updatedAt: string;
            };
            mutableTi.markdown = merged;
            if (item.done) {
              mutableTi.streaming = false;
              mutableTi.status = 'completed';
              mutableTi.completedAt = item.updatedAt ?? item.occurredAt;
            }
            mutableTi.updatedAt = item.updatedAt ?? item.occurredAt;
          } else {
            tDraft.list[idx] = {
              ...existing,
              markdown: merged,
              streaming: item.done ? false : existing.streaming,
              status: item.done ? 'completed' : existing.status,
              completedAt: item.done ? (item.updatedAt ?? item.occurredAt) : existing.completedAt,
              updatedAt: item.updatedAt ?? item.occurredAt,
            };
            tDraft.ownedIndices.add(idx);
          }
        } else if (existing.type === 'assistant_message' || existing.type === 'reasoning') {
          const merged = applyTextChunkAtOffset(existing.text, item.offset, item.chunk);
          if (merged === null) {
            needsSnapshot = true;
            changed = true;
            continue;
          }
          const tDraft = ensureTurnItemsDraft();
          if (tDraft.ownedIndices === null) tDraft.ownedIndices = new Set<number>();
          if (tDraft.ownedIndices.has(idx)) {
            const mutableTi = tDraft.list[idx] as {
              text: string;
              streaming?: boolean;
              status: string;
              completedAt?: string | null;
              updatedAt: string;
            };
            mutableTi.text = merged;
            if (item.done) {
              mutableTi.streaming = false;
              mutableTi.status = 'completed';
              mutableTi.completedAt = item.updatedAt ?? item.occurredAt;
            }
            mutableTi.updatedAt = item.updatedAt ?? item.occurredAt;
          } else {
            tDraft.list[idx] = {
              ...existing,
              text: merged,
              streaming: item.done ? false : existing.streaming,
              status: item.done ? 'completed' : existing.status,
              completedAt: item.done ? (item.updatedAt ?? item.occurredAt) : existing.completedAt,
              updatedAt: item.updatedAt ?? item.occurredAt,
            };
            tDraft.ownedIndices.add(idx);
          }
        }

        lastSequence = item.sequence;
        textDeltasApplied += 1;
        changed = true;
        continue;
      }

      if (item.target === 'plan') {
        const planList = drafts.plans ? drafts.plans.list : projection.plans;
        const idx = drafts.plans
          ? findInDraft(drafts.plans, item.id)
          : findIndexFromEnd(planList, item.id);
        if (idx === -1) {
          needsSnapshot = true;
          changed = true;
          continue;
        }
        const existing = planList[idx]!;
        const merged = applyTextChunkAtOffset(existing.markdown, item.offset, item.chunk);
        if (merged === null) {
          needsSnapshot = true;
          changed = true;
          continue;
        }
        const pDraft = ensurePlansDraft();
        if (pDraft.ownedIndices === null) pDraft.ownedIndices = new Set<number>();
        if (pDraft.ownedIndices.has(idx)) {
          const mutablePlan = pDraft.list[idx] as { markdown: string; updatedAt: string };
          mutablePlan.markdown = merged;
          mutablePlan.updatedAt = item.updatedAt ?? item.occurredAt;
        } else {
          pDraft.list[idx] = {
            ...existing,
            markdown: merged,
            updatedAt: item.updatedAt ?? item.occurredAt,
          };
          pDraft.ownedIndices.add(idx);
        }

        lastSequence = item.sequence;
        textDeltasApplied += 1;
        changed = true;
        continue;
      }

      lastSequence = item.sequence;
      textDeltasApplied += 1;
      changed = true;
      continue;
    }

    // item.kind === 'event'
    const ev = item.event;
    switch (ev.type) {
      case 'thread.created':
      case 'thread.updated':
        drafts.thread = ev.payload as AppThread;
        break;
      case 'thread.model-selection-updated': {
        const payload = ev.payload as { modelSelection: AppThread['modelSelection'] };
        const baseThread: AppThread = drafts.thread ?? projection.thread;
        drafts.thread = {
          ...baseThread,
          modelSelection: payload.modelSelection,
          updatedAt: ev.occurredAt,
        };
        break;
      }
      case 'node.updated':
        upsertInDraft(ensureNodesDraft(), ev.payload as ExecutionNode);
        break;
      case 'subagent.updated':
        upsertInDraft(ensureSubagentsDraft(), ev.payload as SubagentRecord);
        break;
      case 'message.updated':
        upsertInDraft(ensureMessagesDraft(), ev.payload as ConversationMessage);
        break;
      case 'turn-item.updated':
        upsertInDraft(ensureTurnItemsDraft(), ev.payload as TurnItem);
        break;
      case 'plan.updated':
        upsertInDraft(ensurePlansDraft(), ev.payload as PlanArtifact);
        break;
      case 'runtime-request.updated':
        upsertInDraft(ensurePendingRequestsDraft(), ev.payload as RuntimeRequest);
        break;
      default:
        break;
    }

    lastSequence = item.sequence;
    changed = true;
  }

  if (!changed) return state;

  const hasProjectionDrafts =
    drafts.thread !== null ||
    drafts.messages !== null ||
    drafts.turnItems !== null ||
    drafts.nodes !== null ||
    drafts.subagents !== null ||
    drafts.plans !== null ||
    drafts.pendingRequests !== null;

  const finalProjection =
    projection !== null && hasProjectionDrafts
      ? {
          ...projection,
          ...(drafts.thread !== null ? { thread: drafts.thread } : {}),
          ...(drafts.messages !== null ? { messages: drafts.messages.list } : {}),
          ...(drafts.turnItems !== null ? { turnItems: drafts.turnItems.list } : {}),
          ...(drafts.nodes !== null ? { nodes: drafts.nodes.list } : {}),
          ...(drafts.subagents !== null ? { subagents: drafts.subagents.list } : {}),
          ...(drafts.plans !== null ? { plans: drafts.plans.list } : {}),
          ...(drafts.pendingRequests !== null
            ? { pendingRequests: drafts.pendingRequests.list }
            : {}),
        }
      : projection;

  return {
    projection: finalProjection,
    lastSequence,
    synchronized,
    needsSnapshot,
    textDeltasApplied,
  };
}

export function mapRawStatusToSubagentDisplay(
  rawStatus: string,
  opts?: {
    readonly streaming?: boolean;
    readonly lastErrorClass?: string | null;
    readonly sessionActive?: boolean;
  },
): SubagentDisplayStatus {
  if (opts?.lastErrorClass === 'usage_limit') return 'rate-limited';
  if (opts?.streaming) return 'streaming';
  switch (rawStatus) {
    case 'streaming':
      return 'streaming';
    case 'rate_limited':
    case 'rate-limited':
      return 'rate-limited';
    case 'waiting':
      // Council members default to `waiting` when on standby with no live run.
      // Only show amber `waiting` when a session is actively executing or waiting on input.
      return opts?.sessionActive === false ? 'idle' : 'waiting';
    case 'working':
    case 'running':
    case 'starting':
    case 'active':
    case 'synthesizing':
    case 'researching':
      return 'running';
    case 'idle':
    case 'standby':
      return 'idle';
    case 'queued':
    case 'pending':
      return opts?.sessionActive === false ? 'idle' : 'queued';
    case 'completed':
    case 'done':
    case 'complete':
      return 'completed';
    case 'failed':
    case 'error':
      return 'failed';
    case 'stalled':
      return opts?.sessionActive === false ? 'idle' : 'waiting';
    case 'cancelled':
    case 'killed':
      return 'cancelled';
    case 'interrupted':
    case 'stopped':
      return opts?.sessionActive === false ? 'idle' : 'interrupted';
    default:
      return 'idle';
  }
}

export function isActiveSubagentStatus(status: SubagentDisplayStatus): boolean {
  return (
    status === 'running' ||
    status === 'streaming' ||
    status === 'waiting' ||
    status === 'rate-limited'
  );
}

/**
 * Builds a nested subagent tree from orchestration threads + subagent records.
 * Handles 100+ arbitrarily nested child subagents in O(N) time with cycle protection.
 */
export function buildSubagentTree(
  threads: ReadonlyArray<AppThread>,
  subagents: ReadonlyArray<SubagentRecord> = [],
  rootThreadId?: ThreadId | null,
): SubagentTreeNode[] {
  const threadById = new Map<string, AppThread>();
  for (const t of threads) threadById.set(t.id, t);

  const subagentByChildId = new Map<string, SubagentRecord>();
  for (const s of subagents) {
    if (s.childThreadId) subagentByChildId.set(s.childThreadId, s);
  }

  interface MutableNode {
    id: string;
    parentId: string | null;
    label: string;
    displayName?: string | null;
    role?: string | null;
    model?: string | null;
    currentAction?: string | null;
    status: SubagentDisplayStatus;
    threadId?: ThreadId | null;
    children: MutableNode[];
  }

  const nodesById = new Map<string, MutableNode>();

  for (const t of threads) {
    const subMeta = subagentByChildId.get(t.id);
    const parentId =
      t.parentThreadId && threadById.has(t.parentThreadId) ? t.parentThreadId : null;
    const isThreadActive =
      t.status === 'running' ||
      t.status === 'starting' ||
      t.status === 'waiting' ||
      Boolean(t.activeRunId);
    nodesById.set(t.id, {
      id: t.id,
      parentId,
      label: subMeta?.label || t.title || t.id,
      displayName: t.title || subMeta?.label || null,
      role: t.role ?? null,
      model: subMeta?.model ?? t.modelSelection.model,
      currentAction: subMeta?.currentActionPreview ?? null,
      status: mapRawStatusToSubagentDisplay(subMeta?.status ?? t.status, {
        lastErrorClass: t.lastErrorClass,
        streaming: t.status === 'running' && Boolean(t.activeRunId),
        sessionActive: isThreadActive,
      }),
      threadId: t.id,
      children: [],
    });
  }

  for (const s of subagents) {
    if (s.childThreadId && nodesById.has(s.childThreadId)) continue;
    const nodeId = `sub:${s.id}`;
    if (nodesById.has(nodeId)) continue;
    const parentId = nodesById.has(s.threadId) ? s.threadId : null;
    nodesById.set(nodeId, {
      id: nodeId,
      parentId,
      label: s.label || s.nativeTaskId,
      displayName: s.label || null,
      model: s.model ?? null,
      currentAction: s.currentActionPreview ?? null,
      status: mapRawStatusToSubagentDisplay(s.status),
      threadId: s.childThreadId ?? s.threadId,
      children: [],
    });
  }

  const roots: MutableNode[] = [];
  for (const node of nodesById.values()) {
    if (node.parentId && nodesById.has(node.parentId) && node.parentId !== node.id) {
      nodesById.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const visited = new Set<string>();
  const finalize = (node: MutableNode, depth: number): SubagentTreeNode => {
    visited.add(node.id);
    const children: SubagentTreeNode[] = [];
    let totalDescendants = 0;
    let activeDescendants = 0;
    for (const child of node.children) {
      if (visited.has(child.id)) continue;
      const fin = finalize(child, depth + 1);
      children.push(fin);
      totalDescendants += 1 + fin.totalDescendants;
      activeDescendants += fin.activeDescendants + (isActiveSubagentStatus(fin.status) ? 1 : 0);
    }
    return {
      id: node.id,
      parentId: node.parentId,
      label: node.label,
      displayName: node.displayName ?? null,
      role: node.role,
      model: node.model,
      currentAction: node.currentAction ?? null,
      status: node.status,
      threadId: node.threadId,
      depth,
      children,
      totalDescendants,
      activeDescendants,
    };
  };

  if (rootThreadId && nodesById.has(rootThreadId)) {
    return [finalize(nodesById.get(rootThreadId)!, 0)];
  }
  return roots.map((r) => finalize(r, 0));
}

export interface FlatSubagentRow {
  readonly node: SubagentTreeNode;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

/** Flattens visible tree nodes according to `expandedIds` for high-speed virtualized rendering. */
export function flattenSubagentTree(
  roots: ReadonlyArray<SubagentTreeNode>,
  expandedIds: ReadonlySet<string>,
  autoExpandRoot = true,
): FlatSubagentRow[] {
  const out: FlatSubagentRow[] = [];
  const walk = (nodes: ReadonlyArray<SubagentTreeNode>) => {
    for (const node of nodes) {
      const hasChildren = node.children.length > 0;
      const expanded =
        hasChildren && (expandedIds.has(node.id) || (autoExpandRoot && node.depth === 0));
      out.push({ node, hasChildren, expanded });
      if (expanded) {
        walk(node.children);
      }
    }
  };
  walk(roots);
  return out;
}
