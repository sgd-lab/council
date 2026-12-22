import {
  LiveStreamBudget,
  type LiveStreamBufferError,
  type LiveStreamLimits,
  type LiveStreamUsage,
  type RetainedLiveItem,
} from './LiveStreamBudget';
import type { ThreadEventStreamItem, ThreadSynchronizedStreamItem } from './types';

export const COALESCE_WINDOW_MS = 50;
export const MAX_PENDING_UPDATES = 512;

export type ThreadLiveInput = ThreadEventStreamItem | ThreadSynchronizedStreamItem;

export function coalescibleUpdateKey(input: ThreadEventStreamItem): string | null {
  const { event } = input;
  const prefix = `${event.threadId}\u0000${event.runId ?? ''}\u0000${event.type}`;
  if (event.type === 'message.updated') {
    return event.payload.role === 'assistant' && event.payload.streaming
      ? `${prefix}\u0000${event.payload.id}`
      : null;
  }
  if (event.type !== 'turn-item.updated' || event.payload.status !== 'running') {
    return null;
  }
  switch (event.payload.type) {
    case 'assistant_message':
    case 'reasoning':
      if (!event.payload.streaming) return null;
      break;
    case 'command_execution':
    case 'file_change':
    case 'file_search':
    case 'web_search':
    case 'dynamic_tool':
    case 'resource_read':
    case 'search':
    case 'file_edit':
    case 'draft_write':
    case 'tool_call':
    case 'question_answer':
      break;
    default:
      return null;
  }
  return `${prefix}\u0000${event.payload.type}\u0000${event.payload.id}`;
}

/**
 * Coalesces whole-entity streaming snapshot updates inside a batch.
 * Keeps each survivor at its final position so a resume cursor cannot skip an unrelated earlier update.
 */
export function coalesceLiveUpdatedEvents(
  events: ReadonlyArray<ThreadEventStreamItem>,
): ReadonlyArray<ThreadEventStreamItem> {
  const latestUpdates = new Map<string, number>();
  const superseded = new Set<number>();
  const pendingKeys = new Map<ThreadEventStreamItem['event']['type'], string>();

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    const key = coalescibleUpdateKey(event);
    if (key === null) {
      latestUpdates.clear();
      pendingKeys.clear();
      continue;
    }
    const pendingKey = pendingKeys.get(event.event.type);
    if (pendingKey !== undefined && pendingKey !== key) {
      latestUpdates.clear();
    }
    pendingKeys.set(event.event.type, key);
    const previous = latestUpdates.get(key);
    if (previous !== undefined) {
      superseded.add(previous);
    }
    latestUpdates.set(key, index);
  }
  return events.filter((_, index) => !superseded.has(index));
}

export interface ThreadLiveEventCoalescerOptions extends LiveStreamLimits {
  readonly windowMs?: number;
  readonly maxPendingUpdates?: number;
  readonly onFlush: (items: ReadonlyArray<ThreadLiveInput>) => void;
  readonly onOverflow?: (err: LiveStreamBufferError) => void;
}

export class ThreadLiveEventCoalescer {
  private readonly budget: LiveStreamBudget;
  private readonly windowMs: number;
  private readonly maxPendingUpdates: number;
  private readonly onFlush: (items: ReadonlyArray<ThreadLiveInput>) => void;
  private readonly onOverflow?: (err: LiveStreamBufferError) => void;

  private readonly pendingUpdates = new Set<RetainedLiveItem<ThreadLiveInput>>();
  private readonly latestUpdates = new Map<string, RetainedLiveItem<ThreadLiveInput>>();
  private readonly pendingKeys = new Map<ThreadEventStreamItem['event']['type'], string>();
  private windowTimer: ReturnType<typeof setTimeout> | null = null;
  private windowGeneration = 0;
  private closed = false;

  constructor(options: ThreadLiveEventCoalescerOptions) {
    this.budget = new LiveStreamBudget({
      maxItems: options.maxItems,
      maxSerializedBytes: options.maxSerializedBytes,
    });
    this.windowMs = Math.max(1, Math.floor(options.windowMs ?? COALESCE_WINDOW_MS));
    this.maxPendingUpdates = Math.max(
      1,
      Math.floor(options.maxPendingUpdates ?? MAX_PENDING_UPDATES),
    );
    this.onFlush = options.onFlush;
    this.onOverflow = options.onOverflow;
    this.budget.onFailure((err) => {
      this.close();
      this.onOverflow?.(err);
    });
  }

  private cancelWindow(): void {
    if (this.windowTimer !== null) {
      clearTimeout(this.windowTimer);
      this.windowTimer = null;
    }
  }

  flush(): void {
    if (this.closed || this.pendingUpdates.size === 0) return;
    const retained = Array.from(this.pendingUpdates);
    this.pendingUpdates.clear();
    this.latestUpdates.clear();
    this.pendingKeys.clear();
    const values = retained.map((item) => item.value);
    this.budget.release(retained);
    this.onFlush(values);
  }

  offer(input: ThreadLiveInput): void {
    this.offerAll([input]);
  }

  offerAll(inputs: ReadonlyArray<ThreadLiveInput>): void {
    if (this.closed) return;
    for (const input of inputs) {
      this.budget.check();
      const startsWindow = this.pendingUpdates.size === 0;
      const key = input.kind === 'event' ? coalescibleUpdateKey(input) : null;
      if (input.kind === 'event' && key !== null) {
        const pendingKey = this.pendingKeys.get(input.event.type);
        if (pendingKey !== undefined && pendingKey !== key) {
          this.latestUpdates.clear();
        }
        this.pendingKeys.set(input.event.type, key);
        const previous = this.latestUpdates.get(key);
        const [item] = this.budget.replace(previous ? [previous] : [], [input]);
        if (previous) {
          this.pendingUpdates.delete(previous);
        }
        this.pendingUpdates.add(item!);
        this.latestUpdates.set(key, item!);
        if (startsWindow) {
          const generation = ++this.windowGeneration;
          this.windowTimer = setTimeout(() => {
            if (generation !== this.windowGeneration) return;
            this.windowTimer = null;
            this.flush();
          }, this.windowMs);
          this.windowTimer.unref?.();
        }
        if (this.pendingUpdates.size >= this.maxPendingUpdates) {
          this.cancelWindow();
          this.windowGeneration += 1;
          this.flush();
        }
        continue;
      }

      if (input.kind === 'event') {
        const retained = this.budget.retain(input);
        this.pendingUpdates.add(retained);
      }
      this.cancelWindow();
      this.windowGeneration += 1;
      this.flush();
      if (input.kind === 'synchronized') {
        const marker = this.budget.retain({ kind: 'synchronized' as const });
        this.budget.release([marker]);
        this.onFlush([marker.value]);
      }
    }
  }

  end(): void {
    if (this.closed) return;
    this.cancelWindow();
    this.windowGeneration += 1;
    this.flush();
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.windowGeneration += 1;
    this.cancelWindow();
    this.pendingUpdates.clear();
    this.latestUpdates.clear();
    this.pendingKeys.clear();
    this.budget.releaseAll();
  }

  usage(): LiveStreamUsage {
    return this.budget.usage();
  }
}

export function makeThreadLiveEventCoalescer(
  options: ThreadLiveEventCoalescerOptions,
): ThreadLiveEventCoalescer {
  return new ThreadLiveEventCoalescer(options);
}
