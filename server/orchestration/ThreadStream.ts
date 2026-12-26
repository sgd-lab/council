import { estimateSerializedBytes } from './LiveStreamBudget';
import type {
  ConversationMessage,
  MessageId,
  PlanArtifact,
  PlanId,
  ThreadEventStreamItem,
  ThreadProjection,
  ThreadSnapshotStreamItem,
  ThreadStreamItem,
  ThreadTextDelta,
  TurnItem,
  TurnItemId,
} from './types';

export const THREAD_RESUME_MAX_REPLAY_EVENTS = 128;
export const THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES = 1_048_576;
const THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES = 1_048_576;
export const LIVE_TEXT_DELTA_MEMORY = 32;

export function isThreadReplayRawPayloadSafe(rawPayloadBytes: number): boolean {
  return rawPayloadBytes <= THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES;
}

export function threadReplayEncodedBytes(
  items: ReadonlyArray<unknown>,
  limit: number = THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES,
): number {
  let total = 0;
  for (const item of items) {
    if (item !== null && typeof item === 'object') {
      total += estimateSerializedBytes(item);
    } else {
      const encoded = JSON.stringify(item);
      total += Buffer.byteLength(encoded ?? '', 'utf8');
    }
    if (total > limit) break;
  }
  return total;
}

export type ThreadResumePlan =
  | {
      readonly mode: 'replay';
      readonly afterSequence: number;
      readonly throughSequence: number;
    }
  | { readonly mode: 'snapshot' };

/** Bound event count and encoded bytes; replace excessive replay with one current snapshot. */
export function decideThreadResume(input: {
  readonly afterSequence: number;
  readonly highWater: number;
  readonly replayEventCount: number;
  readonly replayEncodedBytes: number;
}): ThreadResumePlan {
  if (
    input.afterSequence > input.highWater ||
    input.replayEventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    input.replayEncodedBytes > THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES
  ) {
    return { mode: 'snapshot' };
  }
  return {
    mode: 'replay',
    afterSequence: input.afterSequence,
    throughSequence: input.highWater,
  };
}

export function buildBoundedThreadStreamSnapshot(input: {
  readonly snapshotSequence: number;
  readonly projection: ThreadProjection;
  readonly maxMessages?: number;
  readonly maxTurnItems?: number;
}): ThreadSnapshotStreamItem {
  const maxMessages = Math.max(1, input.maxMessages ?? 200);
  const maxTurnItems = Math.max(1, input.maxTurnItems ?? 400);
  const messages =
    input.projection.messages.length > maxMessages
      ? input.projection.messages.slice(-maxMessages)
      : input.projection.messages;
  const turnItems =
    input.projection.turnItems.length > maxTurnItems
      ? input.projection.turnItems.slice(-maxTurnItems)
      : input.projection.turnItems;
  const visibleTurnItems =
    input.projection.visibleTurnItems.length > maxTurnItems
      ? input.projection.visibleTurnItems.slice(-maxTurnItems)
      : input.projection.visibleTurnItems;
  const hasMoreHistory =
    input.projection.messages.length > maxMessages ||
    input.projection.turnItems.length > maxTurnItems;
  const latestLocalTurnOrdinal = input.projection.runs.reduce(
    (max, run) => Math.max(max, run.ordinal),
    0,
  );
  const firstMsg = messages[0];
  return {
    kind: 'snapshot',
    snapshotSequence: input.snapshotSequence,
    projection: {
      ...input.projection,
      messages,
      turnItems,
      visibleTurnItems,
    },
    historyCursor: hasMoreHistory && firstMsg ? firstMsg.id : null,
    hasMoreHistory,
    latestLocalTurnOrdinal,
  };
}

const EXACT_PREFIX_CHECK_THRESHOLD = 1024;

interface TrackedDeltaEntry<T> {
  record: T;
  lastVerifiedLen: number;
}

function extendsPrefixTracked(
  nextText: string,
  previousText: string,
  entry: TrackedDeltaEntry<unknown>,
  forceExact: boolean,
): boolean {
  const prevLen = previousText.length;
  const nextLen = nextText.length;
  if (nextLen < prevLen) return false;
  if (prevLen === 0 || nextText === previousText) return true;

  if (
    forceExact ||
    prevLen <= EXACT_PREFIX_CHECK_THRESHOLD ||
    nextLen >= entry.lastVerifiedLen * 2
  ) {
    if (!nextText.startsWith(previousText)) return false;
    entry.lastVerifiedLen = Math.max(EXACT_PREFIX_CHECK_THRESHOLD, nextLen);
    return true;
  }

  // O(1) boundary + interior anchor probes between geometric full-prefix verifications
  // (full check also runs unconditionally on final `done` chunk and every 2x length growth -> amortized O(N)).
  if (
    nextText.charCodeAt(prevLen - 1) !== previousText.charCodeAt(prevLen - 1) ||
    nextText.charCodeAt(0) !== previousText.charCodeAt(0) ||
    nextText.charCodeAt(prevLen >>> 1) !== previousText.charCodeAt(prevLen >>> 1)
  ) {
    return false;
  }
  return true;
}

function deltaValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!deltaValuesEqual(left[index], right[index])) return false;
    }
    return true;
  }
  const leftObj = left as Readonly<Record<string, unknown>>;
  const rightObj = right as Readonly<Record<string, unknown>>;
  let leftCount = 0;
  for (const key in leftObj) {
    if (!Object.prototype.hasOwnProperty.call(leftObj, key)) continue;
    leftCount += 1;
    if (
      !Object.prototype.hasOwnProperty.call(rightObj, key) ||
      !deltaValuesEqual(leftObj[key], rightObj[key])
    ) {
      return false;
    }
  }
  let rightCount = 0;
  for (const key in rightObj) {
    if (Object.prototype.hasOwnProperty.call(rightObj, key)) rightCount += 1;
  }
  return leftCount === rightCount;
}

type StreamableTextTurnItem = Extract<
  TurnItem,
  { readonly type: 'assistant_message' | 'reasoning' | 'proposed_plan' }
>;
type StreamableProposedPlan = PlanArtifact & { readonly kind: 'proposed_plan' };

function rememberBounded<K, V>(memory: Map<K, V>, key: K, value: V): void {
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > LIVE_TEXT_DELTA_MEMORY) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
}

function sameInstant(left: string, right: string): boolean {
  if (left === right) return true;
  const lm = Date.parse(left);
  const rm = Date.parse(right);
  return Number.isFinite(lm) && Number.isFinite(rm) && lm === rm;
}

function sameNullableInstant(left: string | null, right: string | null): boolean {
  return left === right || (left !== null && right !== null && sameInstant(left, right));
}

function isStreamableTextTurnItem(item: TurnItem): item is StreamableTextTurnItem {
  return (
    item.type === 'assistant_message' || item.type === 'reasoning' || item.type === 'proposed_plan'
  );
}

function isStreamableProposedPlan(plan: PlanArtifact): plan is StreamableProposedPlan {
  return plan.kind === 'proposed_plan' && (plan.status === 'draft' || plan.status === 'active');
}

function turnItemText(item: StreamableTextTurnItem): string {
  return item.type === 'proposed_plan' ? item.markdown : item.text;
}

function sameAttachments(
  left: ConversationMessage['attachments'],
  right: ConversationMessage['attachments'],
): boolean {
  if (left === right) return true;
  if (left.length === 0 && right.length === 0) return true;
  return deltaValuesEqual(left, right);
}

function sameMessageExceptStreamingFields(
  previous: ConversationMessage,
  next: ConversationMessage,
): boolean {
  return (
    previous.id === next.id &&
    previous.threadId === next.threadId &&
    previous.runId === next.runId &&
    previous.role === next.role &&
    previous.createdBy === next.createdBy &&
    previous.creationSource === next.creationSource &&
    previous.senderThreadId === next.senderThreadId &&
    previous.scheduledTaskId === next.scheduledTaskId &&
    previous.context === next.context &&
    previous.usageLimitResume === next.usageLimitResume &&
    previous.compactionCommand === next.compactionCommand &&
    previous.createdAt === next.createdAt &&
    sameAttachments(previous.attachments, next.attachments)
  );
}

function sameTurnItemExceptStreamingFields(
  previous: StreamableTextTurnItem,
  next: StreamableTextTurnItem,
): boolean {
  if (previous.type !== next.type) return false;
  if (
    previous.id !== next.id ||
    previous.threadId !== next.threadId ||
    previous.runId !== next.runId ||
    previous.nodeId !== next.nodeId ||
    previous.providerThreadId !== next.providerThreadId ||
    previous.providerTurnId !== next.providerTurnId ||
    previous.nativeItemRef !== next.nativeItemRef ||
    previous.parentItemId !== next.parentItemId ||
    previous.ordinal !== next.ordinal ||
    previous.title !== next.title ||
    previous.startedAt !== next.startedAt
  ) {
    return false;
  }
  if (previous.type === 'proposed_plan') {
    return previous.planId === (next as Extract<StreamableTextTurnItem, { type: 'proposed_plan' }>).planId;
  }
  if (previous.type === 'assistant_message') {
    const nextMsg = next as Extract<StreamableTextTurnItem, { type: 'assistant_message' }>;
    return previous.messageId === nextMsg.messageId && previous.textOmitted === nextMsg.textOmitted;
  }
  return true;
}

function samePlanExceptMarkdown(
  previous: StreamableProposedPlan,
  next: StreamableProposedPlan,
): boolean {
  return (
    previous.id === next.id &&
    previous.threadId === next.threadId &&
    previous.runId === next.runId &&
    previous.kind === next.kind &&
    previous.status === next.status &&
    previous.title === next.title &&
    previous.createdAt === next.createdAt &&
    previous.updatedAt === next.updatedAt
  );
}

function matchMessageDelta(
  entry: TrackedDeltaEntry<ConversationMessage> | undefined,
  next: ConversationMessage,
  occurredAt: string,
) {
  if (entry === undefined) return null;
  const previous = entry.record;
  if (
    !previous.streaming ||
    previous.id !== next.id ||
    previous.role !== next.role ||
    !sameMessageExceptStreamingFields(previous, next) ||
    !extendsPrefixTracked(next.text, previous.text, entry, !next.streaming)
  ) {
    return null;
  }
  return {
    offset: previous.text.length,
    chunk: next.text.slice(previous.text.length),
    done: !next.streaming,
    occurredAt,
    updatedAt: next.updatedAt,
    previousText: previous.text,
    nextText: next.text,
    next,
  } as const;
}

function matchTurnItemDelta(
  entry: TrackedDeltaEntry<StreamableTextTurnItem> | undefined,
  next: TurnItem,
  occurredAt: string,
  knownMirror?: {
    readonly previousText: string;
    readonly nextText: string;
    readonly offset: number;
    readonly chunk: string;
  },
) {
  if (entry === undefined) return null;
  const previous = entry.record;
  if (
    !isStreamableTextTurnItem(next) ||
    previous.type !== next.type ||
    !previous.streaming ||
    previous.status !== 'running' ||
    (next.type === 'assistant_message' && next.textOmitted === true)
  ) {
    return null;
  }
  let done = false;
  if (next.streaming) {
    if (next.status !== 'running' || !sameNullableInstant(next.completedAt, previous.completedAt)) {
      return null;
    }
  } else {
    if (
      next.status !== 'completed' ||
      next.completedAt === null ||
      !sameInstant(next.completedAt, next.updatedAt)
    ) {
      return null;
    }
    done = true;
  }
  if (!sameTurnItemExceptStreamingFields(previous, next)) {
    return null;
  }
  const previousText = turnItemText(previous);
  const nextText = turnItemText(next);
  if (
    knownMirror !== undefined &&
    previousText === knownMirror.previousText &&
    nextText === knownMirror.nextText
  ) {
    return {
      offset: knownMirror.offset,
      chunk: knownMirror.chunk,
      done,
      occurredAt,
      updatedAt: next.updatedAt,
      next,
    } as const;
  }
  if (!extendsPrefixTracked(nextText, previousText, entry, done)) {
    return null;
  }
  return {
    offset: previousText.length,
    chunk: nextText.slice(previousText.length),
    done,
    occurredAt,
    updatedAt: next.updatedAt,
    next,
  } as const;
}

function matchPlanDelta(
  entry: TrackedDeltaEntry<StreamableProposedPlan> | undefined,
  next: PlanArtifact,
  occurredAt: string,
) {
  if (entry === undefined) return null;
  const previous = entry.record;
  if (
    !isStreamableProposedPlan(next) ||
    previous.status !== next.status ||
    !samePlanExceptMarkdown(previous, next) ||
    !extendsPrefixTracked(next.markdown, previous.markdown, entry, false)
  ) {
    return null;
  }
  return {
    offset: previous.markdown.length,
    chunk: next.markdown.slice(previous.markdown.length),
    occurredAt,
    previousText: previous.markdown,
    nextText: next.markdown,
    next,
  } as const;
}

/**
 * Stateful per-subscriber encoder replacing append-only streaming text/reasoning/plan updates
 * with compact `text-delta` frames and fusing adjacent mirrored record+turn-item updates.
 */
export function makeLiveTextDeltaBatchEncoder(): (
  items: ReadonlyArray<ThreadStreamItem>,
) => Array<ThreadStreamItem> {
  const messages = new Map<MessageId, TrackedDeltaEntry<ConversationMessage>>();
  const turnItems = new Map<TurnItemId, TrackedDeltaEntry<StreamableTextTurnItem>>();
  const plans = new Map<PlanId, TrackedDeltaEntry<StreamableProposedPlan>>();

  const clear = () => {
    messages.clear();
    turnItems.clear();
    plans.clear();
  };

  const recordMessage = (message: ConversationMessage, existing?: TrackedDeltaEntry<ConversationMessage>) => {
    if (message.streaming) {
      if (existing) {
        existing.record = message;
        rememberBounded(messages, message.id, existing);
      } else {
        rememberBounded(messages, message.id, {
          record: message,
          lastVerifiedLen: Math.max(EXACT_PREFIX_CHECK_THRESHOLD, message.text.length),
        });
      }
    } else {
      messages.delete(message.id);
    }
  };

  const recordTurnItem = (
    turnItem: TurnItem,
    existing?: TrackedDeltaEntry<StreamableTextTurnItem>,
  ) => {
    if (
      isStreamableTextTurnItem(turnItem) &&
      turnItem.streaming &&
      turnItem.status === 'running' &&
      !(turnItem.type === 'assistant_message' && turnItem.textOmitted === true)
    ) {
      if (existing) {
        existing.record = turnItem;
        rememberBounded(turnItems, turnItem.id, existing);
      } else {
        rememberBounded(turnItems, turnItem.id, {
          record: turnItem,
          lastVerifiedLen: Math.max(EXACT_PREFIX_CHECK_THRESHOLD, turnItemText(turnItem).length),
        });
      }
      return;
    }
    turnItems.delete(turnItem.id);
  };

  const recordPlan = (plan: PlanArtifact, existing?: TrackedDeltaEntry<StreamableProposedPlan>) => {
    if (isStreamableProposedPlan(plan)) {
      if (existing) {
        existing.record = plan;
        rememberBounded(plans, plan.id, existing);
      } else {
        rememberBounded(plans, plan.id, {
          record: plan,
          lastVerifiedLen: Math.max(EXACT_PREFIX_CHECK_THRESHOLD, plan.markdown.length),
        });
      }
    } else {
      plans.delete(plan.id);
    }
  };

  const seedFromSnapshot = (snapshot: ThreadSnapshotStreamItem) => {
    clear();
    const messageTextById = new Map(
      snapshot.projection.messages.map((message) => [message.id, message.text] as const),
    );
    for (const message of snapshot.projection.messages) {
      if (message.streaming) recordMessage(message);
    }
    for (const plan of snapshot.projection.plans) {
      if (isStreamableProposedPlan(plan)) recordPlan(plan);
    }
    const seedTurnItem = (turnItem: TurnItem) => {
      if (
        !isStreamableTextTurnItem(turnItem) ||
        !turnItem.streaming ||
        turnItem.status !== 'running'
      ) {
        return;
      }
      if (turnItem.type === 'assistant_message' && turnItem.textOmitted === true) {
        const restoredText = messageTextById.get(turnItem.messageId);
        if (restoredText === undefined) return;
        const { textOmitted: _omitted, ...rest } = turnItem;
        recordTurnItem({ ...rest, text: restoredText });
        return;
      }
      recordTurnItem(turnItem);
    };
    for (const turnItem of snapshot.projection.turnItems) seedTurnItem(turnItem);
    if (snapshot.turnItemsOmitLocalVisible === true) {
      for (const row of snapshot.projection.visibleTurnItems) {
        if (row.visibility === 'local' || row.sourceThreadId === snapshot.projection.thread.id) {
          seedTurnItem(row.item);
        }
      }
    }
  };

  return (items) => {
    const out: Array<ThreadStreamItem> = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;
      if (item.kind === 'snapshot') {
        seedFromSnapshot(item);
        out.push(item);
        continue;
      }
      if (item.kind !== 'event') {
        out.push(item);
        continue;
      }
      const { event } = item;
      if (event.type === 'thread.deleted') {
        clear();
        out.push(item);
        continue;
      }
      if (event.type === 'message.updated') {
        const msgEntry = messages.get(event.payload.id);
        const matched = matchMessageDelta(msgEntry, event.payload, event.occurredAt);
        if (matched === null) {
          recordMessage(event.payload);
          out.push(item);
          continue;
        }
        const nextItem = items[index + 1];
        if (
          nextItem !== undefined &&
          nextItem.kind === 'event' &&
          nextItem.event.type === 'turn-item.updated' &&
          nextItem.event.threadId === event.threadId &&
          nextItem.sequence >= item.sequence &&
          nextItem.event.payload.type === 'assistant_message' &&
          nextItem.event.payload.messageId === event.payload.id
        ) {
          const tiEntry = turnItems.get(nextItem.event.payload.id);
          const mirror = matchTurnItemDelta(
            tiEntry,
            nextItem.event.payload,
            nextItem.event.occurredAt,
            matched,
          );
          if (
            mirror !== null &&
            mirror.offset === matched.offset &&
            mirror.chunk === matched.chunk &&
            mirror.done === matched.done
          ) {
            recordMessage(matched.next, msgEntry);
            recordTurnItem(mirror.next, tiEntry);
            const occurredAt = mirror.occurredAt;
            const delta: ThreadTextDelta = {
              kind: 'text-delta',
              sequence: nextItem.sequence,
              target: 'message',
              id: matched.next.id,
              mirrorItemId: mirror.next.id,
              offset: matched.offset,
              chunk: matched.chunk,
              occurredAt,
              ...(sameInstant(matched.updatedAt, occurredAt)
                ? {}
                : { updatedAt: matched.updatedAt }),
              ...(sameInstant(mirror.updatedAt, matched.updatedAt)
                ? {}
                : { mirrorUpdatedAt: mirror.updatedAt }),
              ...(matched.done ? { done: true as const } : {}),
            };
            out.push(delta);
            index += 1;
            continue;
          }
        }
        recordMessage(matched.next, msgEntry);
        const delta: ThreadTextDelta = {
          kind: 'text-delta',
          sequence: item.sequence,
          target: 'message',
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
          ...(sameInstant(matched.updatedAt, matched.occurredAt)
            ? {}
            : { updatedAt: matched.updatedAt }),
          ...(matched.done ? { done: true as const } : {}),
        };
        out.push(delta);
        continue;
      }
      if (event.type === 'plan.updated') {
        const planEntry = plans.get(event.payload.id);
        const matched = matchPlanDelta(planEntry, event.payload, event.occurredAt);
        if (matched === null) {
          recordPlan(event.payload);
          out.push(item);
          continue;
        }
        const nextItem = items[index + 1];
        if (
          nextItem !== undefined &&
          nextItem.kind === 'event' &&
          nextItem.event.type === 'turn-item.updated' &&
          nextItem.event.threadId === event.threadId &&
          nextItem.sequence >= item.sequence &&
          nextItem.event.payload.type === 'proposed_plan' &&
          nextItem.event.payload.planId === event.payload.id
        ) {
          const tiEntry = turnItems.get(nextItem.event.payload.id);
          const mirror = matchTurnItemDelta(
            tiEntry,
            nextItem.event.payload,
            nextItem.event.occurredAt,
            matched,
          );
          if (
            mirror !== null &&
            !mirror.done &&
            mirror.offset === matched.offset &&
            mirror.chunk === matched.chunk
          ) {
            recordPlan(matched.next, planEntry);
            recordTurnItem(mirror.next, tiEntry);
            const occurredAt = mirror.occurredAt;
            const delta: ThreadTextDelta = {
              kind: 'text-delta',
              sequence: nextItem.sequence,
              target: 'plan',
              id: matched.next.id,
              mirrorItemId: mirror.next.id,
              offset: matched.offset,
              chunk: matched.chunk,
              occurredAt,
              ...(sameInstant(mirror.updatedAt, occurredAt)
                ? {}
                : { mirrorUpdatedAt: mirror.updatedAt }),
            };
            out.push(delta);
            index += 1;
            continue;
          }
        }
        recordPlan(matched.next, planEntry);
        const delta: ThreadTextDelta = {
          kind: 'text-delta',
          sequence: item.sequence,
          target: 'plan',
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
        };
        out.push(delta);
        continue;
      }
      if (event.type === 'turn-item.updated') {
        const tiEntry = turnItems.get(event.payload.id);
        const matched = matchTurnItemDelta(tiEntry, event.payload, event.occurredAt);
        if (matched === null) {
          recordTurnItem(event.payload);
          out.push(item);
          continue;
        }
        recordTurnItem(matched.next, tiEntry);
        const delta: ThreadTextDelta = {
          kind: 'text-delta',
          sequence: item.sequence,
          target: 'turn-item',
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
          ...(sameInstant(matched.updatedAt, matched.occurredAt)
            ? {}
            : { updatedAt: matched.updatedAt }),
          ...(matched.done ? { done: true as const } : {}),
        };
        out.push(delta);
        continue;
      }
      out.push(item);
    }
    return out;
  };
}

/**
 * Wraps an async iterable of `ThreadStreamItem` with per-subscriber live text-delta encoding.
 */
export async function* withLiveTextDeltas(
  source: AsyncIterable<ThreadStreamItem>,
): AsyncIterable<ThreadStreamItem> {
  const encodeBatch = makeLiveTextDeltaBatchEncoder();
  for await (const item of source) {
    const encoded = encodeBatch([item]);
    for (const out of encoded) {
      yield out;
    }
  }
}
