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

function upsertById<T extends { readonly id: string }>(
  list: ReadonlyArray<T>,
  nextItem: T,
): ReadonlyArray<T> {
  const idx = list.findIndex((item) => item.id === nextItem.id);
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
    const idx = projection.messages.findIndex((m) => m.id === delta.id);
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
      const mIdx = projection.turnItems.findIndex((ti) => ti.id === delta.mirrorItemId);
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
    const idx = projection.turnItems.findIndex((ti) => ti.id === delta.id);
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
    const idx = projection.plans.findIndex((p) => p.id === delta.id);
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

export function applyThreadStreamBatch(
  state: ReducedThreadStreamState,
  items: ReadonlyArray<ThreadStreamItem>,
): ReducedThreadStreamState {
  let next = state;
  for (const item of items) {
    next = applyThreadStreamItem(next, item);
  }
  return next;
}

export function mapRawStatusToSubagentDisplay(
  rawStatus: string,
  opts?: { readonly streaming?: boolean; readonly lastErrorClass?: string | null },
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
      return 'waiting';
    case 'running':
    case 'starting':
    case 'active':
    case 'synthesizing':
    case 'researching':
      return 'running';
    case 'queued':
    case 'pending':
    case 'idle':
      return 'queued';
    case 'completed':
    case 'done':
    case 'complete':
      return 'completed';
    case 'failed':
    case 'error':
      return 'failed';
    case 'cancelled':
    case 'killed':
      return 'cancelled';
    case 'interrupted':
    case 'stopped':
      return 'interrupted';
    default:
      return 'queued';
  }
}

export function isActiveSubagentStatus(status: SubagentDisplayStatus): boolean {
  return (
    status === 'running' ||
    status === 'streaming' ||
    status === 'waiting' ||
    status === 'queued' ||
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
    role?: string | null;
    model?: string | null;
    status: SubagentDisplayStatus;
    threadId?: ThreadId | null;
    children: MutableNode[];
  }

  const nodesById = new Map<string, MutableNode>();

  for (const t of threads) {
    const subMeta = subagentByChildId.get(t.id);
    const parentId =
      t.parentThreadId && threadById.has(t.parentThreadId) ? t.parentThreadId : null;
    nodesById.set(t.id, {
      id: t.id,
      parentId,
      label: subMeta?.label || t.title || t.id,
      role: t.role ?? null,
      model: subMeta?.model ?? t.modelSelection.model,
      status: mapRawStatusToSubagentDisplay(subMeta?.status ?? t.status, {
        lastErrorClass: t.lastErrorClass,
        streaming: t.status === 'running' && Boolean(t.activeRunId),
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
      model: s.model ?? null,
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
      role: node.role,
      model: node.model,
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
