import type {
  OrchestrationProviderFailure,
  OrchestrationProviderRetry,
  ProviderInstanceId,
  RunAttemptId,
  ThreadId,
} from './types';

export const OBSERVATION_MS = 30_000;
export const DEFAULT_MAX_RECOVERY_WINDOW = 24;
export const BACKOFF_MS = 2_000;

export const PRESSURE_CODES = new Set([
  'serverOverloaded',
  '429',
  'api_error_529',
  'overloaded',
  'rate_limit',
  'PROVIDER_RATE_LIMIT',
  'RESOURCE_EXHAUSTED',
]);

const PRESSURE_MESSAGE_RE =
  /\b(?:HTTP(?: status)?[: ]+429|429 Too Many Requests|rate limit exceeded|too many requests|resource_exhausted)\b/i;

export type PressureState =
  | { readonly phase: 'healthy' }
  | {
      readonly phase: 'probing' | 'recovering';
      readonly limit: number;
      readonly nextAt: number;
      readonly blockedUntil: number;
      readonly reducedAt: number;
    };

export interface LimitSignalItem {
  readonly id: string;
  readonly providerThreadId?: string | null;
  readonly startedAt?: string | null;
  readonly status: 'running' | 'failed' | 'completed' | 'interrupted' | 'cancelled';
  readonly failure: OrchestrationProviderFailure;
  readonly retry?: OrchestrationProviderRetry;
  readonly updatedAt: string;
}

export function isPressureSignal(item: LimitSignalItem, rateLimited = false): boolean {
  if (rateLimited) return true;
  if (item.failure.class === 'usage_limit') return true;
  if (item.failure.code && PRESSURE_CODES.has(item.failure.code)) return true;
  return PRESSURE_MESSAGE_RE.test(item.failure.message);
}

export function parseRetryTiming(
  item: LimitSignalItem,
  rateLimited: boolean,
  backoffMs: number = BACKOFF_MS,
  timedRetries?: Map<string, number>,
): { at: number; reset: number; until: number } | undefined {
  const key =
    item.providerThreadId && item.startedAt
      ? `${item.providerThreadId}\u0000${Date.parse(item.startedAt)}`
      : item.id;
  if (item.status !== 'failed') {
    timedRetries?.delete(key);
  }
  if (item.status !== 'failed' && !(item.status === 'running' && item.retry)) {
    return undefined;
  }
  if (!isPressureSignal(item, rateLimited)) {
    return undefined;
  }
  const at = Date.parse(item.updatedAt) || Date.now();
  const reset = item.failure.resetAt == null ? 0 : Date.parse(item.failure.resetAt) || 0;
  if (item.retry?.retryDelayMs != null) {
    if (item.status === 'running') {
      timedRetries?.set(key, item.retry.attempt);
      return { at, reset, until: at + item.retry.retryDelayMs };
    }
    if (timedRetries?.get(key) === item.retry.attempt) {
      return { at, reset, until: at };
    }
  }
  return { at, reset, until: reset > at ? at : at + backoffMs };
}

export type PressureEvent =
  | { readonly type: 'probe' }
  | { readonly type: 'limited'; readonly until: number; readonly recent: number }
  | { readonly type: 'quota-opened' }
  | { readonly type: 'launch' }
  | { readonly type: 'success'; readonly launchedAt: number };

export function transitionPressure(
  state: PressureState,
  now: number,
  event: PressureEvent,
  options?: {
    readonly observationMs?: number;
    readonly maxRecoveryWindow?: number;
    readonly backoffMs?: number;
  },
): PressureState {
  const observationMs = Math.max(100, options?.observationMs ?? OBSERVATION_MS);
  const maxRecoveryWindow = Math.max(2, Math.floor(options?.maxRecoveryWindow ?? DEFAULT_MAX_RECOVERY_WINDOW));
  const backoffMs = Math.max(10, options?.backoffMs ?? BACKOFF_MS);

  if (event.type === 'probe') {
    return state.phase === 'healthy'
      ? { phase: 'probing', limit: 1, reducedAt: now, blockedUntil: now, nextAt: now }
      : state;
  }
  if (event.type === 'limited') {
    const limit = state.phase === 'healthy' ? maxRecoveryWindow : state.limit;
    const blockedUntil = state.phase === 'healthy' ? 0 : state.blockedUntil;
    const until = Math.max(blockedUntil, event.until);
    const reduce = state.phase === 'healthy' || now - state.reducedAt >= observationMs;
    return {
      phase: 'recovering',
      // Discount the refused start and reserve a foreground request. Concurrent
      // reports in the same observation window only extend the deadline.
      limit: reduce ? Math.max(1, Math.min(limit - 1, event.recent - 2)) : limit,
      reducedAt: reduce ? now : state.reducedAt,
      blockedUntil: until,
      nextAt: Math.max(until, state.phase === 'healthy' ? 0 : state.nextAt),
    };
  }
  if (state.phase === 'healthy') return state;
  if (event.type === 'quota-opened') {
    return state.phase === 'probing'
      ? { phase: 'healthy' }
      : { ...state, blockedUntil: Math.max(now, state.blockedUntil) };
  }
  if (event.type === 'launch') {
    return { ...state, nextAt: now + Math.ceil(backoffMs / state.limit) };
  }
  if (event.launchedAt < state.blockedUntil) return state;
  return state.limit >= maxRecoveryWindow - 1
    ? { phase: 'healthy' }
    : { ...state, limit: state.limit + 1 };
}

export interface LaunchSlot {
  readonly capacity: number;
  readonly release?: () => void;
  readonly setResendWaiting?: (waiting: boolean) => Promise<void>;
}

interface QuotaHold {
  readonly model?: string;
  readonly at: number;
  readonly reset: number;
}

interface LaunchJob {
  readonly instanceId: ProviderInstanceId;
  readonly providerKey: string;
  readonly model: string | undefined;
  readonly checkout: string | undefined;
  account: AccountState;
  readonly attemptId: RunAttemptId;
  readonly slot: LaunchSlot;
  readonly parent: ThreadId;
  readonly arrival: number;
  parentTurn: number;
  grantOrder?: number;
  resolveReady: () => void;
  rejectReady: (err: Error) => void;
  cancelled: boolean;
}

interface LaunchRecord {
  launchedAt: number;
  acceptedAt?: number;
  phase: 'granted' | 'starting' | 'stale';
  checkout: string | undefined;
}

interface AccountState {
  readonly key: string;
  instanceId: ProviderInstanceId;
  quota?: QuotaHold;
  pressure: PressureState;
  readonly modelResets: Map<string, QuotaHold>;
  readonly pending: Set<LaunchJob>;
  readonly launches: Map<RunAttemptId, LaunchRecord>;
}

export interface DelegateLaunchesOptions {
  readonly observationMs?: number;
  readonly defaultMaxRecoveryWindow?: number;
  readonly backoffMs?: number;
  /** Optional per-provider-key MAX_RECOVERY_WINDOW overrides. */
  readonly maxRecoveryWindowByProviderKey?: Readonly<Record<string, number>>;
  readonly resolveProviderKey?: (instanceId: ProviderInstanceId, model?: string) => string;
  readonly nowFn?: () => number;
}

export interface DelegateLaunchLease {
  readonly attemptId: RunAttemptId;
  readonly providerKey: string;
  readonly waitForGrant: (signal?: AbortSignal) => Promise<boolean>;
  readonly markAccepted: () => void;
  readonly release: (succeeded: boolean) => void;
}

function recentLaunchesCount(account: AccountState): number {
  let count = 0;
  for (const launch of account.launches.values()) {
    if (launch.phase === 'starting') count += 1;
  }
  return count;
}

function isModelBlocked(account: AccountState, model: string | undefined, now: number): boolean {
  if (!model || account.modelResets.size === 0) return false;
  const hold = account.modelResets.get(model);
  return hold !== undefined && hold.reset > now;
}

/**
 * Fair queue selection:
 * 1. Retries with prior `grantOrder` run first (lowest `grantOrder`).
 * 2. Otherwise pick earliest arrival per parent thread, then lowest `parentTurn` (round-robin).
 */
export function selectNextLaunchJob(
  pending: Iterable<LaunchJob>,
  waitingCheckouts: ReadonlySet<string>,
  account: AccountState,
  now: number,
): LaunchJob | undefined {
  const heads = new Map<ThreadId, LaunchJob>();
  let retry: LaunchJob | undefined;
  for (const job of pending) {
    if (job.cancelled) continue;
    if (job.checkout && waitingCheckouts.has(job.checkout)) continue;
    if (isModelBlocked(account, job.model, now)) continue;
    if (job.grantOrder !== undefined) {
      if (job.grantOrder < (retry?.grantOrder ?? Infinity)) {
        retry = job;
      }
      continue;
    }
    const first = heads.get(job.parent);
    if (!first || job.arrival < first.arrival) {
      heads.set(job.parent, job);
    }
  }
  if (retry) return retry;
  let selected: LaunchJob | undefined;
  for (const job of heads.values()) {
    if (!selected || job.parentTurn < selected.parentTurn) {
      selected = job;
    }
  }
  return selected;
}

export class DelegateLaunches {
  readonly observationMs: number;
  readonly defaultMaxRecoveryWindow: number;
  readonly backoffMs: number;

  private readonly maxRecoveryWindowByKey = new Map<string, number>();
  private readonly resolveProviderKey: (instanceId: ProviderInstanceId, model?: string) => string;
  private readonly nowFn: () => number;
  private readonly accounts = new Map<string, AccountState>();
  private readonly attemptToAccount = new Map<RunAttemptId, AccountState>();
  private readonly timedRetries = new Map<string, number>();
  private sequence = 0;
  private dispatchTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(options?: DelegateLaunchesOptions) {
    this.observationMs = Math.max(100, Math.floor(options?.observationMs ?? OBSERVATION_MS));
    this.defaultMaxRecoveryWindow = Math.max(
      2,
      Math.floor(options?.defaultMaxRecoveryWindow ?? DEFAULT_MAX_RECOVERY_WINDOW),
    );
    this.backoffMs = Math.max(10, Math.floor(options?.backoffMs ?? BACKOFF_MS));
    this.resolveProviderKey =
      options?.resolveProviderKey ?? ((instanceId) => `instance:${instanceId}`);
    this.nowFn = options?.nowFn ?? (() => Date.now());
    if (options?.maxRecoveryWindowByProviderKey) {
      for (const [key, value] of Object.entries(options.maxRecoveryWindowByProviderKey)) {
        this.setMaxRecoveryWindow(key, value);
      }
    }
  }

  setMaxRecoveryWindow(providerKey: string, windowSize: number): void {
    const clean = providerKey.trim();
    if (!clean || !Number.isFinite(windowSize)) return;
    this.maxRecoveryWindowByKey.set(clean, Math.max(2, Math.floor(windowSize)));
  }

  getMaxRecoveryWindow(providerKey: string): number {
    return this.maxRecoveryWindowByKey.get(providerKey) ?? this.defaultMaxRecoveryWindow;
  }

  private getOrCreateAccount(key: string, instanceId: ProviderInstanceId): AccountState {
    let account = this.accounts.get(key);
    if (!account) {
      account = {
        key,
        instanceId,
        pressure: { phase: 'healthy' },
        modelResets: new Map(),
        pending: new Set(),
        launches: new Map(),
      };
      this.accounts.set(key, account);
    } else {
      account.instanceId = instanceId;
    }
    return account;
  }

  quotaBlocks(now = this.nowFn()): Array<[ProviderInstanceId, string | null]> {
    const blocked: Array<[ProviderInstanceId, string | null]> = [];
    for (const account of this.accounts.values()) {
      const instanceId = account.instanceId;
      if (account.quota && account.quota.reset > now) {
        blocked.push([instanceId, null]);
        continue;
      }
      for (const [model, hold] of account.modelResets) {
        if (hold.reset > now) {
          blocked.push([instanceId, model]);
        }
      }
    }
    return blocked;
  }

  private scheduleDispatch(delayMs: number): void {
    if (this.closed) return;
    if (this.dispatchTimer !== null) {
      clearTimeout(this.dispatchTimer);
      this.dispatchTimer = null;
    }
    const clamped = Math.min(86_400_000, Math.max(1, Math.floor(delayMs)));
    this.dispatchTimer = setTimeout(() => {
      this.dispatchTimer = null;
      this.pump();
    }, clamped);
    this.dispatchTimer.unref?.();
  }

  pump(now = this.nowFn()): void {
    if (this.closed) return;
    let deadline = Infinity;
    let occupied = 0;
    const starting = new Map<AccountState, number>();
    const waitingCheckouts = new Set<string>();

    for (const account of this.accounts.values()) {
      const maxWindow = this.getMaxRecoveryWindow(account.key);
      for (const [attemptId, launch] of account.launches) {
        if (launch.checkout) waitingCheckouts.add(launch.checkout);
        const until = (launch.acceptedAt ?? launch.launchedAt) + this.observationMs;
        if (until > now) deadline = Math.min(deadline, until);
        if (launch.acceptedAt === undefined) {
          if (until > now) occupied += 1;
          else if (launch.phase === 'granted') {
            account.launches.delete(attemptId);
            this.attemptToAccount.delete(attemptId);
            continue;
          }
          if (launch.phase === 'stale') continue;
          starting.set(account, (starting.get(account) ?? 0) + 1);
        } else if (until <= now) {
          account.launches.delete(attemptId);
          this.attemptToAccount.delete(attemptId);
          account.pressure = transitionPressure(
            account.pressure,
            now,
            { type: 'success', launchedAt: launch.launchedAt },
            {
              observationMs: this.observationMs,
              maxRecoveryWindow: maxWindow,
              backoffMs: this.backoffMs,
            },
          );
        }
      }
    }

    for (const [key, account] of Array.from(this.accounts.entries())) {
      const maxWindow = this.getMaxRecoveryWindow(key);
      for (const [model, hold] of account.modelResets) {
        if (hold.reset > now) {
          deadline = Math.min(deadline, hold.reset);
        } else {
          account.modelResets.delete(model);
          if (account.pending.size > 0) {
            account.pressure = transitionPressure(
              account.pressure,
              now,
              { type: 'limited', until: now, recent: recentLaunchesCount(account) },
              {
                observationMs: this.observationMs,
                maxRecoveryWindow: maxWindow,
                backoffMs: this.backoffMs,
              },
            );
          }
        }
      }

      if (account.quota && account.quota.reset > now) {
        deadline = Math.min(deadline, account.quota.reset);
        continue;
      }
      if (account.quota?.reset && account.quota.reset <= now) {
        delete account.quota;
        account.pressure = transitionPressure(
          account.pressure,
          now,
          { type: 'quota-opened' },
          {
            observationMs: this.observationMs,
            maxRecoveryWindow: maxWindow,
            backoffMs: this.backoffMs,
          },
        );
      }

      if (account.pending.size === 0) {
        if (recentLaunchesCount(account) === 0 && account.modelResets.size === 0) {
          const idleAt =
            account.pressure.phase === 'healthy'
              ? now
              : account.pressure.blockedUntil + 5 * 60_000;
          if (idleAt > now) {
            deadline = Math.min(deadline, idleAt);
          } else {
            account.pressure = { phase: 'healthy' };
            if (account.launches.size === 0) {
              this.accounts.delete(key);
            }
          }
        }
        continue;
      }

      if (account.pressure.phase !== 'healthy') {
        if (recentLaunchesCount(account) >= account.pressure.limit) {
          continue;
        }
        let nextAt = account.pressure.nextAt;
        for (const launch of account.launches.values()) {
          if (launch.phase === 'granted') {
            nextAt = Math.max(
              nextAt,
              launch.launchedAt + Math.ceil(this.backoffMs / account.pressure.limit),
            );
          }
        }
        if (nextAt > now) {
          deadline = Math.min(deadline, nextAt);
          continue;
        }
      }

      // Grant jobs while capacity permits.
      while (account.pending.size > 0) {
        const job = selectNextLaunchJob(account.pending, waitingCheckouts, account, now);
        if (!job) break;
        const local = starting.get(account) ?? 0;
        if (occupied >= job.slot.capacity || local >= job.slot.capacity) break;

        if (account.pressure.phase !== 'healthy') {
          if (recentLaunchesCount(account) + local >= account.pressure.limit) break;
          account.pressure = transitionPressure(
            account.pressure,
            now,
            { type: 'launch' },
            {
              observationMs: this.observationMs,
              maxRecoveryWindow: maxWindow,
              backoffMs: this.backoffMs,
            },
          );
        }

        account.pending.delete(job);
        if (job.grantOrder === undefined) {
          job.grantOrder = ++this.sequence;
          for (const sibling of account.pending) {
            if (sibling.parent === job.parent) sibling.parentTurn = job.grantOrder;
          }
        }

        // Rotate account insertion order for fairness across keys.
        this.accounts.delete(key);
        this.accounts.set(key, account);

        occupied += 1;
        starting.set(account, local + 1);
        if (job.checkout) waitingCheckouts.add(job.checkout);
        account.launches.set(job.attemptId, {
          launchedAt: now,
          phase: 'granted',
          checkout: job.checkout,
        });
        this.attemptToAccount.set(job.attemptId, account);
        deadline = Math.min(deadline, now + this.observationMs);
        job.resolveReady();

        if (account.pressure.phase !== 'healthy') {
          deadline = Math.min(deadline, account.pressure.nextAt);
          break;
        }
      }
    }

    if (Number.isFinite(deadline) && deadline < Infinity) {
      this.scheduleDispatch(deadline - now);
    }
  }

  acquire(input: {
    readonly instanceId: ProviderInstanceId;
    readonly parentThreadId: ThreadId;
    readonly attemptId: RunAttemptId;
    readonly slot: LaunchSlot;
    readonly model?: string;
    readonly checkout?: string;
    readonly providerKey?: string;
  }): DelegateLaunchLease {
    const providerKey = input.providerKey ?? this.resolveProviderKey(input.instanceId, input.model);
    const account = this.getOrCreateAccount(providerKey, input.instanceId);
    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const arrival = ++this.sequence;
    const job: LaunchJob = {
      instanceId: input.instanceId,
      providerKey,
      model: input.model,
      checkout: input.checkout,
      account,
      attemptId: input.attemptId,
      slot: input.slot,
      parent: input.parentThreadId,
      arrival,
      parentTurn: arrival,
      resolveReady,
      rejectReady,
      cancelled: false,
    };

    account.pending.add(job);
    this.pump();

    return {
      attemptId: input.attemptId,
      providerKey,
      waitForGrant: async (signal?: AbortSignal): Promise<boolean> => {
        if (signal?.aborted) {
          job.cancelled = true;
          account.pending.delete(job);
          job.resolveReady();
          return false;
        }
        const onAbort = () => {
          job.cancelled = true;
          const wasPending = account.pending.delete(job);
          if (!wasPending && account.launches.has(input.attemptId)) {
            this.finish(input.attemptId, false);
          }
          job.resolveReady();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          await ready;
          return !job.cancelled && !this.closed;
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      },
      markAccepted: () => {
        this.accepted(input.attemptId);
      },
      release: (succeeded: boolean) => {
        job.cancelled = true;
        account.pending.delete(job);
        this.finish(input.attemptId, succeeded);
      },
    };
  }

  accepted(attemptId: RunAttemptId, now = this.nowFn()): void {
    const account = this.attemptToAccount.get(attemptId);
    if (!account) return;
    const launch = account.launches.get(attemptId);
    if (!launch || launch.acceptedAt !== undefined) return;
    launch.acceptedAt = now;
    launch.phase = 'starting';
    this.pump(now);
  }

  observe(
    instanceId: ProviderInstanceId,
    item: LimitSignalItem,
    context?: {
      readonly providerKey?: string;
      readonly model?: string;
      readonly rateLimited?: boolean;
      readonly modelCooldown?: {
        readonly model: string;
        readonly resetAt: string | null;
        readonly accountResetAt?: string | null;
      };
    },
  ): void {
    const now = this.nowFn();
    const providerKey = context?.providerKey ?? this.resolveProviderKey(instanceId, context?.model);
    const account = this.getOrCreateAccount(providerKey, instanceId);
    const maxWindow = this.getMaxRecoveryWindow(providerKey);
    const timing = parseRetryTiming(item, Boolean(context?.rateLimited), this.backoffMs, this.timedRetries);
    if (timing) {
      account.pressure = transitionPressure(
        account.pressure,
        now,
        { type: 'limited', until: timing.until, recent: recentLaunchesCount(account) },
        {
          observationMs: this.observationMs,
          maxRecoveryWindow: maxWindow,
          backoffMs: this.backoffMs,
        },
      );
      if (timing.reset > now && !context?.modelCooldown) {
        account.quota = { at: timing.at, reset: timing.reset };
      }
    }
    if (context?.modelCooldown) {
      const resetMs = context.modelCooldown.resetAt
        ? Date.parse(context.modelCooldown.resetAt)
        : now + this.backoffMs;
      if (Number.isFinite(resetMs) && resetMs > now) {
        account.modelResets.set(context.modelCooldown.model, {
          model: context.modelCooldown.model,
          at: now,
          reset: resetMs,
        });
      }
      if (context.modelCooldown.accountResetAt) {
        const acctResetMs = Date.parse(context.modelCooldown.accountResetAt);
        if (Number.isFinite(acctResetMs) && acctResetMs > now) {
          account.quota = { at: now, reset: acctResetMs };
        }
      }
    }
    this.pump(now);
  }

  finish(attemptId: RunAttemptId, succeeded: boolean, now = this.nowFn()): void {
    const account = this.attemptToAccount.get(attemptId);
    if (!account) return;
    const launch = account.launches.get(attemptId);
    account.launches.delete(attemptId);
    this.attemptToAccount.delete(attemptId);
    if (launch && succeeded) {
      const maxWindow = this.getMaxRecoveryWindow(account.key);
      account.pressure = transitionPressure(
        account.pressure,
        now,
        { type: 'success', launchedAt: launch.launchedAt },
        {
          observationMs: this.observationMs,
          maxRecoveryWindow: maxWindow,
          backoffMs: this.backoffMs,
        },
      );
    }
    this.pump(now);
  }

  getSnapshot() {
    const now = this.nowFn();
    const accounts: Array<{
      key: string;
      phase: PressureState['phase'];
      limit: number;
      maxRecoveryWindow: number;
      pending: number;
      inFlight: number;
      blockedUntil: number | null;
      quotaResetAt: string | null;
      modelCooldowns: Record<string, string>;
    }> = [];
    for (const [key, account] of this.accounts) {
      const maxRecoveryWindow = this.getMaxRecoveryWindow(key);
      const modelCooldowns: Record<string, string> = {};
      for (const [m, hold] of account.modelResets) {
        if (hold.reset > now) modelCooldowns[m] = new Date(hold.reset).toISOString();
      }
      accounts.push({
        key,
        phase: account.pressure.phase,
        limit: account.pressure.phase === 'healthy' ? maxRecoveryWindow : account.pressure.limit,
        maxRecoveryWindow,
        pending: account.pending.size,
        inFlight: account.launches.size,
        blockedUntil:
          account.pressure.phase !== 'healthy' && account.pressure.blockedUntil > now
            ? account.pressure.blockedUntil
            : null,
        quotaResetAt:
          account.quota && account.quota.reset > now
            ? new Date(account.quota.reset).toISOString()
            : null,
        modelCooldowns,
      });
    }
    return {
      observationMs: this.observationMs,
      defaultMaxRecoveryWindow: this.defaultMaxRecoveryWindow,
      backoffMs: this.backoffMs,
      accounts,
    };
  }

  close(): void {
    this.closed = true;
    if (this.dispatchTimer !== null) {
      clearTimeout(this.dispatchTimer);
      this.dispatchTimer = null;
    }
    for (const account of this.accounts.values()) {
      for (const job of account.pending) {
        job.cancelled = true;
        job.resolveReady();
      }
      account.pending.clear();
      account.launches.clear();
    }
    this.accounts.clear();
    this.attemptToAccount.clear();
    this.timedRetries.clear();
  }
}
