import { estimateSerializedBytes } from './LiveStreamBudget';

export const PROVIDER_COMMIT_BATCH_MAX_EVENTS = 64;
export const PROVIDER_COMMIT_BATCH_MAX_BYTES = 1024 * 1024; // 1 MiB
export const PROVIDER_COMMIT_BATCH_MAX_HOLD_MS = 100;
export const PROVIDER_COMMIT_BATCH_STARVATION_MS = 30_000;
export const PROVIDER_COMMIT_BATCH_MAX_QUEUED = 4 * PROVIDER_COMMIT_BATCH_MAX_EVENTS; // 256

export function isProviderCommitBatchingEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.COUNCIL_PROVIDER_COMMIT_BATCHING?.trim().toLowerCase();
  if (!raw) return true;
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false;
  return true;
}

export class CommitBatchError extends Error {
  readonly code = 'COMMIT_BATCH_ERROR';
  readonly causeError: unknown;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause ?? 'Commit batch failed'));
    this.name = 'CommitBatchError';
    this.causeError = cause;
  }
}

export function isCommitBatchError(err: unknown): err is CommitBatchError {
  return err instanceof CommitBatchError;
}

export interface StreamPriority {
  readonly threadId: string;
  /** Delegated subagents yield to viewed and foreground main threads. */
  readonly delegated: boolean;
}

export type SnapshotEvent =
  | {
      readonly type: 'node.updated';
      readonly node: { readonly id: string; readonly threadId: string };
    }
  | {
      readonly type: 'message.updated';
      readonly message: { readonly id: string; readonly threadId: string };
    }
  | {
      readonly type: 'turn_item.updated';
      readonly turnItem: { readonly id: string; readonly threadId: string };
    }
  | {
      readonly type: 'plan.updated';
      readonly plan: { readonly id: string; readonly threadId: string };
    };

export function isBatchableSnapshot(event: { readonly type: string }): event is SnapshotEvent {
  return (
    event.type === 'node.updated' ||
    event.type === 'message.updated' ||
    event.type === 'turn_item.updated' ||
    event.type === 'plan.updated'
  );
}

export function snapshotEntityKey(event: SnapshotEvent): {
  readonly key: string;
  readonly threadId: string;
} {
  const entity =
    event.type === 'node.updated'
      ? event.node
      : event.type === 'message.updated'
        ? event.message
        : event.type === 'turn_item.updated'
          ? event.turnItem
          : event.plan;
  return { key: `${event.type}:${entity.id}`, threadId: entity.threadId };
}

interface StreamState {
  readonly owner: { active: boolean };
  readonly priority: StreamPriority | undefined;
  readonly jobs: Array<BatchJob>;
  unsettled: number;
  servedAt: number;
  finishing: boolean;
}

interface BatchJob {
  readonly stream: StreamState;
  queued: boolean;
  readonly key: string;
  readonly threadId: string;
  readonly queuedAt: number;
  readonly bytes: number;
  readonly event: unknown;
  readonly run: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
  settled: Promise<void>;
}

export interface CoalescedUnit<T extends { readonly key: string }> {
  readonly job: T;
  readonly superseded: ReadonlyArray<T>;
}

/**
 * Snapshots carry an entity's full state, so an earlier one is dropped when a later one of the
 * same entity follows it in this stream with NO first appearance of another entity in between.
 * Kept jobs stay in stream order, and entities first appear in the same order as before.
 */
export function coalesceBatchJobs<T extends { readonly key: string }>(
  jobs: ReadonlyArray<T>,
): Array<CoalescedUnit<T>> {
  const firstSeen = new Map<string, number>();
  jobs.forEach((job, index) => {
    if (!firstSeen.has(job.key)) firstSeen.set(job.key, index);
  });
  const survivor: number[] = Array.from({ length: jobs.length }, (_, index) => index);
  const nextOfKey = new Map<string, number>();
  for (let index = jobs.length - 1; index >= 0; index -= 1) {
    const job = jobs[index]!;
    const next = nextOfKey.get(job.key);
    nextOfKey.set(job.key, index);
    if (next === undefined) continue;
    let replaced = true;
    for (let between = index + 1; replaced && between < next; between += 1) {
      if ((firstSeen.get(jobs[between]!.key) ?? 0) > index) replaced = false;
    }
    if (replaced) survivor[index] = survivor[next]!;
  }
  const superseded = new Map<number, Array<T>>();
  jobs.forEach((job, index) => {
    const kept = survivor[index]!;
    if (kept !== index) {
      const list = superseded.get(kept);
      if (list) list.push(job);
      else superseded.set(kept, [job]);
    }
  });
  const out: Array<CoalescedUnit<T>> = [];
  for (let index = 0; index < jobs.length; index += 1) {
    if (survivor[index] === index) {
      out.push({ job: jobs[index]!, superseded: superseded.get(index) ?? [] });
    }
  }
  return out;
}

export interface BatchCommitMetrics {
  readonly workItemCount: number;
  readonly coalescedCount: number;
  readonly deferredCount: number;
  readonly rawJsonBytes: number;
  readonly reason: 'ready' | 'limit' | 'timer' | 'barrier';
  readonly flushWaitMs: number;
}

export interface ProviderCommitBatchOptions {
  readonly enabled?: boolean;
  readonly maxEvents?: number;
  readonly maxBytes?: number;
  readonly maxHoldMs?: number;
  readonly starvationMs?: number;
  readonly maxQueued?: number;
  readonly isViewed?: (threadId: string) => boolean;
  readonly nowFn?: () => number;
  readonly onCommitMetrics?: (metrics: BatchCommitMetrics) => void;
  /** Commits a coalesced array of snapshot jobs inside a single atomic SQLite transaction. */
  readonly commitBatch: (work: () => Promise<void>) => Promise<void>;
  /** Optional unit wrapper that rolls back partial batch mutations if a unit throws in a multi-unit batch. */
  readonly runUnit?: (work: () => Promise<void>) => Promise<void>;
}

export class ProviderCommitBatch {
  readonly enabled: boolean;
  readonly maxEvents: number;
  readonly maxBytes: number;
  readonly maxHoldMs: number;
  readonly starvationMs: number;
  readonly maxQueued: number;

  private readonly isViewed: (threadId: string) => boolean;
  private readonly nowFn: () => number;
  private readonly onCommitMetrics?: (metrics: BatchCommitMetrics) => void;
  private readonly commitBatch: (work: () => Promise<void>) => Promise<void>;
  private readonly runUnit?: (work: () => Promise<void>) => Promise<void>;

  private readonly streams = new Set<StreamState>();
  private readonly pending = new Set<BatchJob>();
  private readonly waitingWrites = new Map<ReadonlySet<BatchJob>, 'command' | 'background'>();
  private readonly backlogWaiters: Array<() => void> = [];
  private queuedCount = 0;
  private servings = 0;
  private closed = false;
  private flushing = false;
  private flushScheduled = false;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private totalCommitted = 0;
  private totalCoalesced = 0;
  private totalFlushes = 0;

  constructor(options: ProviderCommitBatchOptions) {
    this.enabled = options.enabled ?? isProviderCommitBatchingEnabled();
    this.maxEvents = Math.max(1, Math.floor(options.maxEvents ?? PROVIDER_COMMIT_BATCH_MAX_EVENTS));
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? PROVIDER_COMMIT_BATCH_MAX_BYTES));
    this.maxHoldMs = Math.max(1, Math.floor(options.maxHoldMs ?? PROVIDER_COMMIT_BATCH_MAX_HOLD_MS));
    this.starvationMs = Math.max(
      100,
      Math.floor(options.starvationMs ?? PROVIDER_COMMIT_BATCH_STARVATION_MS),
    );
    this.maxQueued = Math.max(this.maxEvents, Math.floor(options.maxQueued ?? PROVIDER_COMMIT_BATCH_MAX_QUEUED));
    this.isViewed = options.isViewed ?? (() => false);
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.onCommitMetrics = options.onCommitMetrics;
    this.commitBatch = options.commitBatch;
    this.runUnit = options.runUnit;
  }

  getStats() {
    return {
      enabled: this.enabled,
      queuedCount: this.queuedCount,
      pendingCount: this.pending.size,
      totalCommitted: this.totalCommitted,
      totalCoalesced: this.totalCoalesced,
      totalFlushes: this.totalFlushes,
    };
  }

  private releaseBacklog(count: number): void {
    this.queuedCount = Math.max(0, this.queuedCount - count);
    while (this.queuedCount < this.maxQueued && this.backlogWaiters.length > 0) {
      const wake = this.backlogWaiters.shift()!;
      wake();
    }
  }

  private async waitForBacklogSlot(): Promise<void> {
    while (this.queuedCount >= this.maxQueued && !this.closed) {
      await new Promise<void>((resolve) => {
        this.backlogWaiters.push(resolve);
      });
    }
  }

  private rankStream(stream: StreamState, now: number): [number, number, number] {
    for (const [jobs, priority] of this.waitingWrites) {
      if (priority === 'command' && stream.jobs.some((job) => jobs.has(job))) {
        return [-1, 0, stream.servedAt];
      }
    }
    const tier =
      stream.priority === undefined
        ? 1
        : this.isViewed(stream.priority.threadId)
          ? 0
          : stream.priority.delegated
            ? 2
            : 1;
    const first = stream.jobs[0];
    const starved = first !== undefined && now - first.queuedAt >= this.starvationMs;
    return [starved ? Math.min(tier, 1) : tier, stream.finishing ? 0 : 1, stream.servedAt];
  }

  private nextBatch(now: number): {
    units: Array<CoalescedUnit<BatchJob>>;
    reason: 'ready' | 'limit';
    dequeued: number;
  } | null {
    const ready: Array<{ stream: StreamState; rank: [number, number, number] }> = [];
    for (const stream of this.streams) {
      if (stream.jobs.length > 0) {
        ready.push({ stream, rank: this.rankStream(stream, now) });
      }
    }
    if (ready.length === 0) return null;
    ready.sort((left, right) => {
      for (let i = 0; i < left.rank.length; i += 1) {
        const diff = left.rank[i]! - right.rank[i]!;
        if (diff !== 0) return diff;
      }
      return 0;
    });

    const units: Array<CoalescedUnit<BatchJob>> = [];
    let bytes = 0;
    let dequeued = 0;
    let reason: 'ready' | 'limit' = 'ready';

    for (const { stream } of ready) {
      let take = 0;
      while (take < stream.jobs.length && take < this.maxEvents - units.length) {
        const nextBytes = stream.jobs[take]!.bytes;
        if (units.length + take > 0 && bytes + nextBytes > this.maxBytes) break;
        bytes += nextBytes;
        take += 1;
      }
      if (take < stream.jobs.length) reason = 'limit';
      if (take === 0) break;
      const taken = stream.jobs.splice(0, take);
      for (const job of taken) job.queued = false;
      dequeued += take;
      units.push(...coalesceBatchJobs(taken));
      stream.servedAt = ++this.servings;
      if (units.length >= this.maxEvents || bytes >= this.maxBytes) break;
    }

    return { units, reason, dequeued };
  }

  private scheduleFlush(immediate = false): void {
    if (this.closed) return;
    if (immediate) {
      if (this.holdTimer) {
        clearTimeout(this.holdTimer);
        this.holdTimer = null;
      }
      if (!this.flushScheduled) {
        this.flushScheduled = true;
        queueMicrotask(() => {
          this.flushScheduled = false;
          void this.drainLoop();
        });
      }
      return;
    }
    if (this.holdTimer !== null || this.flushing) return;
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      void this.drainLoop();
    }, this.maxHoldMs);
    this.holdTimer.unref?.();
  }

  private async drainLoop(): Promise<void> {
    if (this.flushing || this.closed) return;
    this.flushing = true;
    try {
      while (!this.closed) {
        const now = this.nowFn();
        const batch = this.nextBatch(now);
        if (!batch) break;

        let taken = 0;
        let batchErr: unknown = null;
        const startedAt = this.nowFn();
        const failures = new Map<BatchJob, unknown>();

        try {
          await this.commitBatch(async () => {
            failures.clear();
            taken = 0;
            for (const { job, superseded } of batch.units) {
              if (taken > 0 && this.waitingWrites.size > 0) {
                const elapsed = this.nowFn() - startedAt;
                for (const [jobs, priority] of this.waitingWrites) {
                  if (priority !== 'command' && elapsed < this.maxHoldMs) continue;
                  const neededLater = batch.units.some(
                    (unit, idx) =>
                      idx >= taken &&
                      (priority !== 'command' || unit.job.stream === job.stream) &&
                      (jobs.has(unit.job) || unit.superseded.some((s) => jobs.has(s))),
                  );
                  if (!neededLater) return;
                }
              }
              taken += 1;
              if (!job.stream.owner.active) {
                continue;
              }
              try {
                if (this.runUnit) {
                  await this.runUnit(job.run);
                } else {
                  await job.run();
                }
              } catch (err) {
                job.stream.owner.active = false;
                failures.set(job, err);
                if (batch.units.length === 1) throw err;
              }
            }
          });
        } catch (err) {
          batchErr = err instanceof CommitBatchError ? err : new CommitBatchError(err);
        }

        const committedUnits = taken === 0 ? batch.units : batch.units.slice(0, taken);
        const allJobsInCommitted: BatchJob[] = [];
        for (const u of committedUnits) {
          allJobsInCommitted.push(u.job, ...u.superseded);
        }
        const coalescedCount = allJobsInCommitted.length - committedUnits.length;
        const rawJsonBytes = allJobsInCommitted.reduce((sum, j) => sum + j.bytes, 0);
        const oldestQueuedAt = allJobsInCommitted.reduce(
          (min, j) => Math.min(min, j.queuedAt),
          now,
        );

        this.totalFlushes += 1;
        this.totalCommitted += committedUnits.length;
        this.totalCoalesced += coalescedCount;

        this.onCommitMetrics?.({
          workItemCount: committedUnits.length,
          coalescedCount,
          deferredCount: batch.units.length - committedUnits.length,
          rawJsonBytes,
          reason: this.waitingWrites.size > 0 ? 'barrier' : batch.reason,
          flushWaitMs: Math.max(0, this.nowFn() - oldestQueuedAt),
        });

        for (const { job, superseded } of committedUnits) {
          if (this.pending.delete(job)) job.stream.unsettled -= 1;
          const ownFailure = failures.get(job);
          const finalErr = batchErr ?? ownFailure ?? null;
          if (finalErr !== null) {
            job.stream.owner.active = false;
            job.reject(finalErr);
          } else {
            job.resolve();
          }
          for (const replaced of superseded) {
            if (this.pending.delete(replaced)) replaced.stream.unsettled -= 1;
            if (finalErr !== null) replaced.reject(finalErr);
            else replaced.resolve();
          }
        }

        let released = batch.dequeued;
        if (taken < batch.units.length) {
          for (const job of Array.from(this.pending).reverse()) {
            if (job.queued) continue;
            if (!job.stream.owner.active) {
              this.pending.delete(job);
              job.stream.unsettled -= 1;
              job.resolve();
              continue;
            }
            job.queued = true;
            job.stream.jobs.unshift(job);
            released -= 1;
          }
        }
        this.releaseBacklog(released);
      }
    } finally {
      this.flushing = false;
      if (this.queuedCount > 0 && !this.closed) {
        this.scheduleFlush(this.waitingWrites.size > 0 || this.queuedCount >= this.maxEvents);
      }
    }
  }

  /**
   * Runs `work` after all queued snapshots for `threadIds` commit (or all snapshots if omitted).
   */
  async barrier<T>(
    work: () => Promise<T>,
    threadIds?: ReadonlyArray<string>,
    priority: 'command' | 'background' = 'background',
  ): Promise<T> {
    if (this.closed) {
      throw new Error('ProviderCommitBatch is closed');
    }
    if (!this.enabled || this.pending.size === 0) {
      return work();
    }
    const threadSet = threadIds ? new Set(threadIds) : null;
    const waited = new Set<BatchJob>();
    for (const job of this.pending) {
      if (!threadSet || threadSet.has(job.threadId)) {
        waited.add(job);
      }
    }
    if (waited.size === 0) {
      return work();
    }
    this.waitingWrites.set(waited, priority);
    this.scheduleFlush(true);
    try {
      await Promise.all(Array.from(waited, (j) => j.settled.catch(() => {})));
      if (this.closed) {
        throw new Error('ProviderCommitBatch is closed');
      }
      return await work();
    } finally {
      this.waitingWrites.delete(waited);
    }
  }

  /**
   * Consumes a provider event stream, batching & coalescing snapshot updates (including
   * streaming text updates) BEFORE committing them to SQLite. Control, failure, and EOF
   * act as per-stream barriers so they always follow that stream's earlier snapshots.
   */
  async consume<A extends { readonly type: string }>(
    source: AsyncIterable<A>,
    process: (event: A) => Promise<void>,
    options?: {
      readonly priority?: StreamPriority;
      readonly canBatch?: (event: A) => boolean;
      readonly afterEvent?: () => Promise<boolean>;
    },
  ): Promise<void> {
    const canBatch = options?.canBatch ?? (() => true);
    const afterEvent = options?.afterEvent ?? (async () => false);

    if (!this.enabled) {
      for await (const event of source) {
        await process(event);
        if (await afterEvent()) return;
      }
      return;
    }

    const stream: StreamState = {
      owner: { active: true },
      priority: options?.priority,
      jobs: [],
      unsettled: 0,
      servedAt: 0,
      finishing: false,
    };
    this.streams.add(stream);
    const inFlightReplies: Array<Promise<void>> = [];

    try {
      for await (const event of source) {
        if (this.closed || !stream.owner.active) break;

        if (isBatchableSnapshot(event) && canBatch(event)) {
          await this.waitForBacklogSlot();
          if (this.closed || !stream.owner.active) break;

          const { key, threadId } = snapshotEntityKey(event);
          const bytes = estimateSerializedBytes(event);
          let resolveFn!: () => void;
          let rejectFn!: (err: unknown) => void;
          const settled = new Promise<void>((resolve, reject) => {
            resolveFn = resolve;
            rejectFn = reject;
          });
          // Prevent unhandled rejection when caller awaits at barrier/stream end.
          settled.catch(() => {});

          const job: BatchJob = {
            stream,
            queued: true,
            key,
            threadId,
            queuedAt: this.nowFn(),
            bytes,
            event,
            run: () => process(event),
            resolve: resolveFn,
            reject: rejectFn,
            settled,
          };

          this.pending.add(job);
          stream.unsettled += 1;
          stream.jobs.push(job);
          this.queuedCount += 1;
          inFlightReplies.push(settled);

          if (this.queuedCount >= this.maxEvents || bytes >= this.maxBytes) {
            this.scheduleFlush(true);
          } else {
            this.scheduleFlush(false);
          }
          continue;
        }

        // Control / non-batchable event acts as a barrier for THIS stream's prior snapshots.
        if (stream.unsettled > 0) {
          stream.finishing = true;
          this.scheduleFlush(true);
          await Promise.all(inFlightReplies.splice(0));
          stream.finishing = false;
        }
        await process(event);
        if (await afterEvent()) {
          stream.owner.active = false;
          return;
        }
      }

      if (stream.unsettled > 0) {
        stream.finishing = true;
        this.scheduleFlush(true);
      }
      if (inFlightReplies.length > 0) {
        await Promise.all(inFlightReplies);
      }
    } finally {
      stream.owner.active = false;
      this.streams.delete(stream);
      for (const job of stream.jobs.splice(0)) {
        this.pending.delete(job);
        stream.unsettled -= 1;
        this.releaseBacklog(1);
        job.resolve();
      }
    }
  }

  /**
   * Flushes all currently queued snapshot batches immediately.
   */
  async flush(): Promise<void> {
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    await this.drainLoop();
    while (this.pending.size > 0 && !this.closed) {
      await new Promise((r) => setTimeout(r, 5));
      await this.drainLoop();
    }
  }

  close(): void {
    this.closed = true;
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    for (const job of this.pending) {
      job.reject(new Error('ProviderCommitBatch closed'));
    }
    this.pending.clear();
    for (const stream of this.streams) {
      stream.owner.active = false;
      stream.jobs.length = 0;
      stream.unsettled = 0;
    }
    this.streams.clear();
    this.releaseBacklog(this.queuedCount);
  }
}
