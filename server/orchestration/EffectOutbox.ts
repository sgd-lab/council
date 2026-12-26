import type { SqlQuery, SqliteWorkerClient } from './SqliteWorkerClient';
import type {
  CommandId,
  ModelSelection,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from './types';

export const EFFECT_LANES = ['control', 'turns', 'titles', 'housekeeping'] as const;
export type EffectLane = (typeof EFFECT_LANES)[number];

export type OrchestrationEffectStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type OrchestrationEffectRequest =
  | { readonly type: 'provider-runtime.continue'; readonly sourceRunId: RunId }
  | {
      readonly type: 'provider-session.detach';
      readonly providerSessionId: ProviderSessionId;
      readonly detail?: string;
    }
  | {
      readonly type: 'provider-session.apply-model-selection';
      readonly providerSessionId: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly modelSelection: ModelSelection;
    }
  | {
      readonly type: 'provider-session.apply-thread-title';
      readonly title: string;
    }
  | {
      readonly type: 'provider-turn.start';
      readonly runId: RunId;
      readonly delegated?: boolean;
      readonly providerInstanceId?: string;
      readonly modelId?: string;
    }
  | {
      readonly type: 'provider-turn.interrupt';
      readonly providerSessionId: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
      readonly subagent?: { readonly id: NodeId; readonly nativeTaskId: string };
    }
  | {
      readonly type: 'provider-turn.steer';
      readonly providerSessionId: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
      readonly messageId: string;
      readonly modelSelection?: ModelSelection;
    }
  | {
      readonly type: 'provider-turn.restart';
      readonly runId: RunId;
      readonly providerSessionId: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
    }
  | {
      readonly type: 'runtime-request.respond';
      readonly providerSessionId: ProviderSessionId;
      readonly requestId: RuntimeRequestId;
      readonly decision?: string;
      readonly feedback?: string;
      readonly answeredBy?: string;
      readonly sourceThreadId?: string;
    }
  | {
      readonly type: 'provider-thread.rollback';
      readonly providerThreadId: ProviderThreadId;
      readonly targetRunOrdinal: number;
    }
  | {
      readonly type: 'checkpoint.capture';
      readonly runId: RunId;
    }
  | { readonly type: 'scheduled-tasks.cleanup' }
  | { readonly type: 'terminal.cleanup' }
  | { readonly type: 'preview.cleanup' }
  | { readonly type: 'attachment.cleanup'; readonly attachmentIds: ReadonlyArray<string> }
  | { readonly type: 'thread-content.purge' }
  | { readonly type: 'thread-title.generate'; readonly messageId?: string }
  | { readonly type: 'delegated-tasks.stop'; readonly reason?: string; readonly wavePhase?: string };

export const REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS = [
  'provider-runtime.continue',
  'provider-session.detach',
  'provider-thread.rollback',
  'checkpoint.capture',
  'scheduled-tasks.cleanup',
  'terminal.cleanup',
  'preview.cleanup',
  'attachment.cleanup',
  'thread-content.purge',
  'thread-title.generate',
  'delegated-tasks.stop',
] as const;

export const PROCESS_BOUND_EFFECT_TYPES = [
  'provider-session.apply-model-selection',
  'provider-session.apply-thread-title',
  'provider-turn.start',
  'provider-turn.interrupt',
  'provider-turn.steer',
  'provider-turn.restart',
  'runtime-request.respond',
] as const;

// Each lane owns its own worker pool so slow turns can never starve Stop/control or cleanup.
export const EFFECT_LANE_BY_TYPE: Record<OrchestrationEffectRequest['type'], EffectLane> = {
  'provider-turn.interrupt': 'control',
  'runtime-request.respond': 'control',
  'provider-session.detach': 'control',
  'provider-session.apply-model-selection': 'control',
  'provider-session.apply-thread-title': 'control',
  'delegated-tasks.stop': 'control',
  'provider-turn.start': 'turns',
  'provider-turn.restart': 'turns',
  'provider-turn.steer': 'turns',
  'provider-runtime.continue': 'turns',
  'thread-title.generate': 'titles',
  'checkpoint.capture': 'housekeeping',
  'provider-thread.rollback': 'housekeeping',
  'scheduled-tasks.cleanup': 'housekeeping',
  'terminal.cleanup': 'housekeeping',
  'preview.cleanup': 'housekeeping',
  'attachment.cleanup': 'housekeeping',
  'thread-content.purge': 'housekeeping',
};

export const EFFECT_TYPES_BY_LANE: Record<
  EffectLane,
  ReadonlyArray<OrchestrationEffectRequest['type']>
> = (() => {
  const grouped: Record<EffectLane, Array<OrchestrationEffectRequest['type']>> = {
    control: [],
    turns: [],
    titles: [],
    housekeeping: [],
  };
  for (const [effectType, lane] of Object.entries(EFFECT_LANE_BY_TYPE) as Array<
    [OrchestrationEffectRequest['type'], EffectLane]
  >) {
    grouped[lane].push(effectType);
  }
  return grouped;
})();

export function lanesForEffects(
  effects: ReadonlyArray<{ readonly request: { readonly type: OrchestrationEffectRequest['type'] } }>,
): Array<EffectLane> {
  const seen = new Set<EffectLane>();
  for (const effect of effects) {
    seen.add(EFFECT_LANE_BY_TYPE[effect.request.type]);
  }
  return Array.from(seen);
}

export const SETTLED_EFFECT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const PRUNE_BATCH_SIZE = 500;

export interface OrchestrationEffect {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequest;
  readonly status: OrchestrationEffectStatus;
  readonly attemptCount: number;
  readonly availableAt: string;
  readonly leaseOwner: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly lastError: string | null;
}

export interface PendingOrchestrationEffect {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequest;
  readonly delegated?: boolean;
  readonly providerInstanceId?: string | null;
  readonly modelId?: string | null;
  readonly availableAt?: string;
}

export type DelegateClaimFilter =
  | 'foreground'
  | ReadonlyArray<readonly [string, string | null]>
  | undefined;

export interface ClaimOptions {
  readonly lane?: EffectLane;
  readonly workerId: string;
  readonly delegateFilter?: DelegateClaimFilter;
  readonly excludeRestartContinuations?: boolean;
}

type EffectRow = {
  effect_id: string;
  command_id: string;
  thread_id: string;
  effect_type: string;
  payload_json: string;
  status: string;
  attempt_count: number;
  available_at: string;
  lease_owner: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  last_error: string | null;
};

function rowToEffect(row: EffectRow): OrchestrationEffect {
  return {
    id: row.effect_id,
    commandId: row.command_id,
    threadId: row.thread_id,
    request: JSON.parse(row.payload_json) as OrchestrationEffectRequest,
    status: row.status as OrchestrationEffectStatus,
    attemptCount: Number(row.attempt_count),
    availableAt: row.available_at,
    leaseOwner: row.lease_owner,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    lastError: row.last_error,
  };
}

export function buildEnqueueEffectQueries(
  effects: ReadonlyArray<PendingOrchestrationEffect>,
  nowIso = new Date().toISOString(),
): SqlQuery[] {
  return effects.map((effect) => {
    const lane = EFFECT_LANE_BY_TYPE[effect.request.type];
    const delegated =
      effect.delegated ??
      (effect.request.type === 'provider-turn.start' ? Boolean(effect.request.delegated) : false);
    const providerInstanceId =
      effect.providerInstanceId ??
      (effect.request.type === 'provider-turn.start'
        ? (effect.request.providerInstanceId ?? null)
        : null);
    const modelId =
      effect.modelId ??
      (effect.request.type === 'provider-turn.start' ? (effect.request.modelId ?? null) : null);
    const availableAt = effect.availableAt ?? nowIso;
    return {
      sql: `INSERT OR IGNORE INTO orch_effect_outbox (
              effect_id, command_id, thread_id, effect_type, lane, delegated,
              provider_instance_id, model_id, payload_json, status, attempt_count,
              available_at, lease_owner, resend_waiting, created_at, updated_at, completed_at, last_error
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, 0, ?, ?, NULL, NULL)`,
      params: [
        effect.id,
        effect.commandId,
        effect.threadId,
        effect.request.type,
        lane,
        delegated ? 1 : 0,
        providerInstanceId,
        modelId,
        JSON.stringify(effect.request),
        availableAt,
        nowIso,
        nowIso,
      ],
      returnsRows: false,
    };
  });
}

function buildDelegateFilterClause(filter: DelegateClaimFilter): {
  clause: string;
  params: Array<string>;
} {
  if (filter === 'foreground') {
    return { clause: 'AND delegated = 0', params: [] };
  }
  if (Array.isArray(filter) && filter.length > 0) {
    const checks: string[] = [];
    const params: string[] = [];
    for (const [instanceId, modelId] of filter) {
      if (modelId === null) {
        checks.push('(provider_instance_id = ?)');
        params.push(instanceId);
      } else {
        checks.push('(provider_instance_id = ? AND model_id = ?)');
        params.push(instanceId, modelId);
      }
    }
    return {
      clause: `AND (delegated = 0 OR NOT (${checks.join(' OR ')}))`,
      params,
    };
  }
  return { clause: '', params: [] };
}

export class EffectOutbox {
  private readonly db: SqliteWorkerClient;
  private readonly laneWaiters: Record<EffectLane, Array<() => void>> = {
    control: [],
    turns: [],
    titles: [],
    housekeeping: [],
  };
  private readonly laneNotifySeq: Record<EffectLane, number> = {
    control: 0,
    turns: 0,
    titles: 0,
    housekeeping: 0,
  };
  private readonly laneDelayedWakeup: Record<
    EffectLane,
    { timer: ReturnType<typeof setTimeout>; atMs: number; count: number } | null
  > = {
    control: null,
    turns: null,
    titles: null,
    housekeeping: null,
  };
  private readonly pendingSettlements: Array<{
    query: SqlQuery;
    onSettled: (changes: number) => void;
    resolve: (ok: boolean) => void;
    reject: (err: unknown) => void;
  }> = [];
  private settlementFlushScheduled = false;
  private settlementFlushInFlight = false;
  private readonly cancellationWaiters = new Map<string, Array<() => void>>();
  private readonly cancelledIds = new Set<string>();
  private readonly settledWaiters = new Map<string, Array<() => void>>();
  private readonly claimMutexByLane: Record<EffectLane | 'any', Promise<void>> = {
    control: Promise.resolve(),
    turns: Promise.resolve(),
    titles: Promise.resolve(),
    housekeeping: Promise.resolve(),
    any: Promise.resolve(),
  };

  constructor(db: SqliteWorkerClient) {
    this.db = db;
  }

  private withClaimLock<T>(lane: EffectLane | 'any', fn: () => Promise<T>): Promise<T> {
    const prev = this.claimMutexByLane[lane];
    let release!: () => void;
    this.claimMutexByLane[lane] = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn).finally(() => release());
  }

  getNotifySeq(lane: EffectLane): number {
    return this.laneNotifySeq[lane];
  }

  notifyAvailable(lanes: ReadonlyArray<EffectLane> = EFFECT_LANES, count = 1): void {
    const n = Math.min(200, Math.max(1, Math.floor(count)));
    for (const lane of lanes) {
      this.laneNotifySeq[lane] += 1;
      const queue = this.laneWaiters[lane];
      for (let i = 0; i < n && queue.length > 0; i += 1) {
        const wake = queue.shift()!;
        wake();
      }
    }
  }

  scheduleWakeupAt(lane: EffectLane, atMs: number, count = 1): void {
    const delayMs = atMs - Date.now();
    if (delayMs <= 0) {
      this.notifyAvailable([lane], count);
      return;
    }
    const cur = this.laneDelayedWakeup[lane];
    if (cur && cur.atMs <= atMs) {
      if (atMs - cur.atMs <= 50) {
        cur.count = Math.min(200, cur.count + count);
      }
      return;
    }
    if (cur) {
      clearTimeout(cur.timer);
    }
    const entry = {
      atMs,
      count: Math.min(200, Math.max(1, Math.floor(count))),
      timer: null as unknown as ReturnType<typeof setTimeout>,
    };
    entry.timer = setTimeout(() => {
      if (this.laneDelayedWakeup[lane] === entry) {
        this.laneDelayedWakeup[lane] = null;
      }
      this.notifyAvailable([lane], entry.count);
    }, Math.max(1, Math.ceil(delayMs)));
    entry.timer.unref?.();
    this.laneDelayedWakeup[lane] = entry;
  }

  awaitAvailable(
    lane: EffectLane,
    timeoutMs: number,
    signal?: AbortSignal,
    sinceSeq?: number,
  ): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    if (sinceSeq !== undefined && this.laneNotifySeq[lane] !== sinceSeq) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (notified: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const idx = this.laneWaiters[lane].indexOf(onNotify);
        if (idx >= 0) this.laneWaiters[lane].splice(idx, 1);
        resolve(notified);
      };
      const onNotify = () => done(true);
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(false), Math.max(1, Math.floor(timeoutMs)));
      timer.unref?.();
      this.laneWaiters[lane].push(onNotify);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async enqueue(effects: ReadonlyArray<PendingOrchestrationEffect>): Promise<void> {
    if (effects.length === 0) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    await this.db.batch(buildEnqueueEffectQueries(effects, nowIso), { atomic: true });
    const readyByLane = new Map<EffectLane, number>();
    const earliestFutureByLane = new Map<EffectLane, { atMs: number; count: number }>();
    for (const e of effects) {
      const lane = EFFECT_LANE_BY_TYPE[e.request.type];
      const availMs = e.availableAt ? Date.parse(e.availableAt) : nowMs;
      if (Number.isFinite(availMs) && availMs > nowMs) {
        const prev = earliestFutureByLane.get(lane);
        if (!prev) {
          earliestFutureByLane.set(lane, { atMs: availMs, count: 1 });
        } else {
          earliestFutureByLane.set(lane, {
            atMs: Math.min(prev.atMs, availMs),
            count: prev.count + 1,
          });
        }
      } else {
        readyByLane.set(lane, (readyByLane.get(lane) ?? 0) + 1);
      }
    }
    for (const [lane, cnt] of readyByLane) {
      this.notifyAvailable([lane], cnt);
    }
    for (const [lane, future] of earliestFutureByLane) {
      this.scheduleWakeupAt(lane, future.atMs, future.count);
    }
  }

  async get(effectId: string): Promise<OrchestrationEffect | null> {
    const row = await this.db.get<EffectRow>(
      'SELECT * FROM orch_effect_outbox WHERE effect_id = ?',
      [effectId],
      { fromWriter: true },
    );
    return row ? rowToEffect(row) : null;
  }

  async listByCommandId(commandId: CommandId): Promise<Array<OrchestrationEffect>> {
    const rows = await this.db.all<EffectRow>(
      'SELECT * FROM orch_effect_outbox WHERE command_id = ? ORDER BY created_at ASC',
      [commandId],
      { fromWriter: true },
    );
    return rows.map(rowToEffect);
  }

  async listByThread(
    threadId: ThreadId,
    statuses?: ReadonlyArray<OrchestrationEffectStatus>,
  ): Promise<Array<OrchestrationEffect>> {
    if (statuses && statuses.length > 0) {
      const placeholders = statuses.map(() => '?').join(',');
      const rows = await this.db.all<EffectRow>(
        `SELECT * FROM orch_effect_outbox WHERE thread_id = ? AND status IN (${placeholders}) ORDER BY created_at ASC`,
        [threadId, ...statuses],
        { fromWriter: true },
      );
      return rows.map(rowToEffect);
    }
    const rows = await this.db.all<EffectRow>(
      'SELECT * FROM orch_effect_outbox WHERE thread_id = ? ORDER BY created_at ASC',
      [threadId],
      { fromWriter: true },
    );
    return rows.map(rowToEffect);
  }

  async claimBatch(
    options: ClaimOptions & { readonly limit?: number },
  ): Promise<Array<OrchestrationEffect>> {
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 1)));
    return this.withClaimLock(options.lane ?? 'any', async () => {
      const nowIso = new Date().toISOString();
      const clauses: string[] = ["status = 'pending'", 'available_at <= ?'];
      const params: Array<string | number> = [nowIso];
      if (options.lane) {
        clauses.push('lane = ?');
        params.push(options.lane);
      }
      if (options.excludeRestartContinuations) {
        clauses.push("effect_type != 'provider-runtime.continue'");
      }
      const del = buildDelegateFilterClause(options.delegateFilter);
      if (del.clause) {
        clauses.push(del.clause.replace(/^AND /, ''));
        params.push(...del.params);
      }
      params.push(limit);

      // Single atomic UPDATE ... WHERE effect_id IN (SELECT ... LIMIT ?) RETURNING * ensures zero double-claims.
      const res = await this.db.batch(
        [
          {
            sql: `UPDATE orch_effect_outbox
                  SET status = 'running',
                      lease_owner = ?,
                      attempt_count = attempt_count + 1,
                      updated_at = ?
                  WHERE effect_id IN (
                    SELECT effect_id FROM orch_effect_outbox
                    WHERE ${clauses.join(' AND ')}
                    ORDER BY available_at ASC, created_at ASC
                    LIMIT ?
                  )
                  AND status = 'pending'
                  RETURNING *`,
            params: [options.workerId, nowIso, ...params],
            returnsRows: true,
          },
        ],
        { atomic: true },
      );
      const effects = (res.rows as unknown as EffectRow[]).map(rowToEffect);
      if (effects.length > 1) {
        effects.sort((a, b) =>
          a.availableAt !== b.availableAt
            ? a.availableAt.localeCompare(b.availableAt)
            : a.createdAt.localeCompare(b.createdAt),
        );
      }
      return effects;
    });
  }

  async claimNext(options: ClaimOptions): Promise<OrchestrationEffect | null> {
    const rows = await this.claimBatch({ ...options, limit: 1 });
    return rows[0] ?? null;
  }

  async nextClaimableAt(options?: {
    readonly lane?: EffectLane;
    readonly delegateFilter?: DelegateClaimFilter;
  }): Promise<string | null> {
    const clauses: string[] = ["status = 'pending'"];
    const params: Array<string> = [];
    if (options?.lane) {
      clauses.push('lane = ?');
      params.push(options.lane);
    }
    const del = buildDelegateFilterClause(options?.delegateFilter);
    if (del.clause) {
      clauses.push(del.clause.replace(/^AND /, ''));
      params.push(...del.params);
    }
    const row = await this.db.get<{ next_at: string | null }>(
      `SELECT MIN(available_at) AS next_at FROM orch_effect_outbox WHERE ${clauses.join(' AND ')}`,
      params,
      { fromWriter: true },
    );
    return row?.next_at ?? null;
  }

  async setResendWaiting(input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly waiting: boolean;
  }): Promise<void> {
    await this.db.run(
      `UPDATE orch_effect_outbox
       SET resend_waiting = ?, updated_at = ?
       WHERE effect_id = ? AND lease_owner = ? AND status = 'running'`,
      [input.waiting ? 1 : 0, new Date().toISOString(), input.effectId, input.workerId],
    );
  }

  private resolveSettled(effectId: string): void {
    const waiters = this.settledWaiters.get(effectId);
    if (!waiters) return;
    this.settledWaiters.delete(effectId);
    for (const fn of waiters) fn();
  }

  async awaitSettled(effectId: string, timeoutMs = 30_000): Promise<void> {
    let settled = false;
    let triggerDone: () => void = () => {};
    const waitPromise = new Promise<void>((resolve) => {
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const list = this.settledWaiters.get(effectId);
        if (list) {
          const idx = list.indexOf(done);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) this.settledWaiters.delete(effectId);
        }
        resolve();
      };
      triggerDone = done;
      const timer = setTimeout(done, timeoutMs);
      timer.unref?.();
      const existing = this.settledWaiters.get(effectId);
      if (existing) existing.push(done);
      else this.settledWaiters.set(effectId, [done]);
    });
    const current = await this.get(effectId);
    if (!current || (current.status !== 'pending' && current.status !== 'running')) {
      triggerDone();
      return;
    }
    await waitPromise;
  }

  private enqueueSettlement(
    query: SqlQuery,
    onSettled: (changes: number) => void,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      this.pendingSettlements.push({ query, onSettled, resolve, reject });
      if (!this.settlementFlushScheduled && !this.settlementFlushInFlight) {
        this.settlementFlushScheduled = true;
        queueMicrotask(() => {
          this.settlementFlushScheduled = false;
          void this.flushSettlements();
        });
      }
    });
  }

  private async flushSettlements(): Promise<void> {
    if (this.settlementFlushInFlight || this.pendingSettlements.length === 0) return;
    this.settlementFlushInFlight = true;
    try {
      while (this.pendingSettlements.length > 0) {
        const batch = this.pendingSettlements.splice(0, 200);
        try {
          const res = await this.db.batch(
            batch.map((item) => item.query),
            { atomic: true },
          );
          for (let i = 0; i < batch.length; i += 1) {
            const item = batch[i]!;
            const changes = res.results[i]?.changes ?? 0;
            if (changes > 0) item.onSettled(changes);
            item.resolve(changes > 0);
          }
        } catch (err) {
          for (const item of batch) {
            item.reject(err);
          }
        }
      }
    } finally {
      this.settlementFlushInFlight = false;
      if (this.pendingSettlements.length > 0 && !this.settlementFlushScheduled) {
        this.settlementFlushScheduled = true;
        queueMicrotask(() => {
          this.settlementFlushScheduled = false;
          void this.flushSettlements();
        });
      }
    }
  }

  async succeed(input: { readonly effectId: string; readonly workerId: string }): Promise<boolean> {
    const nowIso = new Date().toISOString();
    return this.enqueueSettlement(
      {
        sql: `UPDATE orch_effect_outbox
              SET status = 'succeeded', lease_owner = NULL, completed_at = ?, updated_at = ?, last_error = NULL
              WHERE effect_id = ? AND status = 'running' AND lease_owner = ?`,
        params: [nowIso, nowIso, input.effectId, input.workerId],
        returnsRows: false,
      },
      () => {
        this.resolveSettled(input.effectId);
      },
    );
  }

  async retry(input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
    readonly delayMs: number;
    readonly lane?: EffectLane;
  }): Promise<boolean> {
    const nowMs = Date.now();
    const delayMs = Math.max(0, Math.floor(input.delayMs));
    const availableAtMs = nowMs + delayMs;
    const nowIso = new Date(nowMs).toISOString();
    const availableAt = new Date(availableAtMs).toISOString();
    if (input.lane) {
      const lane = input.lane;
      return this.enqueueSettlement(
        {
          sql: `UPDATE orch_effect_outbox
                SET status = 'pending', lease_owner = NULL, resend_waiting = 0, available_at = ?, updated_at = ?, last_error = ?
                WHERE effect_id = ? AND status = 'running' AND lease_owner = ?`,
          params: [availableAt, nowIso, input.error.slice(0, 2000), input.effectId, input.workerId],
          returnsRows: false,
        },
        () => {
          if (delayMs <= 0) {
            this.notifyAvailable([lane], 1);
          } else {
            this.scheduleWakeupAt(lane, availableAtMs, 1);
          }
        },
      );
    }
    const res = await this.db.batch(
      [
        {
          sql: `UPDATE orch_effect_outbox
                SET status = 'pending', lease_owner = NULL, resend_waiting = 0, available_at = ?, updated_at = ?, last_error = ?
                WHERE effect_id = ? AND status = 'running' AND lease_owner = ?
                RETURNING lane`,
          params: [availableAt, nowIso, input.error.slice(0, 2000), input.effectId, input.workerId],
          returnsRows: true,
        },
      ],
      { atomic: true },
    );
    if (res.rows.length > 0) {
      const lane = String(res.rows[0]!.lane) as EffectLane;
      if (delayMs <= 0) {
        this.notifyAvailable([lane], 1);
      } else {
        this.scheduleWakeupAt(lane, availableAtMs, 1);
      }
      return true;
    }
    return false;
  }

  async fail(input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
  }): Promise<boolean> {
    const nowIso = new Date().toISOString();
    return this.enqueueSettlement(
      {
        sql: `UPDATE orch_effect_outbox
              SET status = 'failed', lease_owner = NULL, completed_at = ?, updated_at = ?, last_error = ?
              WHERE effect_id = ? AND status = 'running' AND lease_owner = ?`,
        params: [nowIso, nowIso, input.error.slice(0, 2000), input.effectId, input.workerId],
        returnsRows: false,
      },
      () => {
        this.resolveSettled(input.effectId);
      },
    );
  }

  async cancelUnsettled(input: {
    readonly threadId: ThreadId;
    readonly threadIds?: ReadonlyArray<ThreadId>;
    readonly effectTypes: ReadonlyArray<OrchestrationEffectRequest['type']>;
    readonly excludeEffectIds?: ReadonlyArray<string>;
    readonly reason: string;
  }): Promise<Array<string>> {
    const targetThreads = input.threadIds && input.threadIds.length > 0 ? input.threadIds : [input.threadId];
    if (input.effectTypes.length === 0 || targetThreads.length === 0) return [];
    const nowIso = new Date().toISOString();
    const threadPh = targetThreads.map(() => '?').join(',');
    const typePh = input.effectTypes.map(() => '?').join(',');
    const excluded = input.excludeEffectIds?.filter(Boolean) ?? [];
    const excludeClause =
      excluded.length > 0
        ? `
                  AND effect_id NOT IN (${excluded.map(() => '?').join(',')})`
        : '';
    const res = await this.db.batch(
      [
        {
          sql: `UPDATE orch_effect_outbox
                SET status = 'cancelled', lease_owner = NULL, completed_at = ?, updated_at = ?, last_error = ?
                WHERE thread_id IN (${threadPh})
                  AND effect_type IN (${typePh})
                  AND status IN ('pending', 'running')${excludeClause}
                RETURNING effect_id`,
          params: [
            nowIso,
            nowIso,
            input.reason.slice(0, 2000),
            ...targetThreads,
            ...input.effectTypes,
            ...excluded,
          ],
          returnsRows: true,
        },
      ],
      { atomic: true },
    );
    const ids = res.rows.map((r) => String(r.effect_id));
    if (ids.length > 0) {
      this.signalCancellations(ids);
      for (const id of ids) this.resolveSettled(id);
    }
    return ids;
  }

  signalCancellations(effectIds: ReadonlyArray<string>): void {
    for (const id of effectIds) {
      this.cancelledIds.add(id);
      if (this.cancelledIds.size > 5_000) {
        const oldest = this.cancelledIds.values().next().value;
        if (oldest !== undefined) this.cancelledIds.delete(oldest);
      }
      const waiters = this.cancellationWaiters.get(id);
      if (waiters) {
        this.cancellationWaiters.delete(id);
        for (const fn of waiters) fn();
      }
    }
  }

  onCancellation(effectId: string, callback: () => void): () => void {
    if (this.cancelledIds.has(effectId)) {
      callback();
      return () => {};
    }
    const list = this.cancellationWaiters.get(effectId);
    if (list) list.push(callback);
    else this.cancellationWaiters.set(effectId, [callback]);
    return () => {
      const cur = this.cancellationWaiters.get(effectId);
      if (!cur) return;
      const idx = cur.indexOf(callback);
      if (idx >= 0) cur.splice(idx, 1);
      if (cur.length === 0) this.cancellationWaiters.delete(effectId);
    };
  }

  clearCancellation(effectId: string): void {
    this.cancelledIds.delete(effectId);
    this.cancellationWaiters.delete(effectId);
  }

  async reconcileAfterProcessLoss(): Promise<{ readonly requeued: number; readonly cancelled: number }> {
    const nowIso = new Date().toISOString();
    const replayPh = REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS.map(() => '?').join(',');
    const processPh = PROCESS_BOUND_EFFECT_TYPES.map(() => '?').join(',');
    const res = await this.db.batch(
      [
        {
          sql: `UPDATE orch_effect_outbox
                SET status = 'pending', lease_owner = NULL, resend_waiting = 0, available_at = ?, updated_at = ?,
                    last_error = 'Requeued after process restart'
                WHERE status = 'running' AND effect_type IN (${replayPh})`,
          params: [nowIso, nowIso, ...REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS],
          returnsRows: false,
        },
        {
          sql: `UPDATE orch_effect_outbox
                SET status = 'cancelled', lease_owner = NULL, completed_at = ?, updated_at = ?,
                    last_error = 'Cancelled process-bound effect after process restart'
                WHERE status = 'running' AND effect_type IN (${processPh})`,
          params: [nowIso, nowIso, ...PROCESS_BOUND_EFFECT_TYPES],
          returnsRows: false,
        },
      ],
      { atomic: true },
    );
    const requeued = res.results[0]?.changes ?? 0;
    const cancelled = res.results[1]?.changes ?? 0;
    if (requeued > 0) this.notifyAvailable(EFFECT_LANES, requeued);
    return { requeued, cancelled };
  }

  async pruneSettled(nowMs = Date.now()): Promise<number> {
    const cutoff = new Date(nowMs - SETTLED_EFFECT_RETENTION_MS).toISOString();
    const res = await this.db.run(
      `DELETE FROM orch_effect_outbox
       WHERE effect_id IN (
         SELECT effect_id FROM orch_effect_outbox
         WHERE status IN ('succeeded', 'failed', 'cancelled')
           AND completed_at IS NOT NULL
           AND completed_at <= ?
         LIMIT ?
       )`,
      [cutoff, PRUNE_BATCH_SIZE],
    );
    return res.changes;
  }

  wakeAllStop(): void {
    for (const lane of EFFECT_LANES) {
      const pendingTimer = this.laneDelayedWakeup[lane];
      if (pendingTimer) {
        clearTimeout(pendingTimer.timer);
        this.laneDelayedWakeup[lane] = null;
      }
      const queue = this.laneWaiters[lane].splice(0);
      for (const fn of queue) fn();
    }
  }
}
