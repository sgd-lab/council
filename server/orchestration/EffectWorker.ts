import type { DelegateLaunches, LaunchSlot } from './DelegateLaunches';
import {
  EFFECT_LANES,
  type DelegateClaimFilter,
  type EffectLane,
  type EffectOutbox,
  type OrchestrationEffect,
} from './EffectOutbox';

export interface OrchestrationEffectLaneOptions {
  readonly concurrency: number;
  readonly hardCap: number;
  readonly slotWaitMs: number;
}

/**
 * Council Phase 1 lane tuning:
 * - `turns` scaled to `concurrency: 100, hardCap: 160` for 100-150 parallel BYOK subagents
 *   while preserving foreground slot reservation (`free <= 1` -> `'foreground'` only).
 * - `control` isolated so Stop/Interrupt/delegated-tasks.stop never wait behind busy turns.
 */
export const DEFAULT_EFFECT_LANE_OPTIONS: Record<EffectLane, OrchestrationEffectLaneOptions> = {
  control: { concurrency: 8, hardCap: 16, slotWaitMs: 30_000 },
  turns: { concurrency: 100, hardCap: 160, slotWaitMs: 10_000 },
  titles: { concurrency: 3, hardCap: 3, slotWaitMs: 30_000 },
  housekeeping: { concurrency: 4, hardCap: 8, slotWaitMs: 30_000 },
};

export const DEFAULT_MAX_EFFECT_ATTEMPTS = 5;
export const DEFAULT_EFFECT_LIVENESS_POLL_MS = 30_000;
export const DELEGATED_TASKS_STOP_TIMEOUT_MS = 30_000;

export function isNonRetryableTurnControlFailure(effectType: string, errorText: string): boolean {
  if (effectType !== 'provider-turn.interrupt') return false;
  return (
    /is not active/i.test(errorText) ||
    /hard teardown is already in progress/i.test(errorText) ||
    /treating as already interrupted/i.test(errorText) ||
    /treating as already stopped/i.test(errorText)
  );
}

export function computeEffectRetryDelayMs(attemptCount: number): number {
  return Math.min(30_000, 100 * 2 ** Math.max(0, attemptCount - 1));
}

export interface EffectExecutor {
  readonly execute: (
    effect: OrchestrationEffect,
    options: {
      readonly willRetry: boolean;
      readonly signal: AbortSignal;
      readonly launchSlot?: LaunchSlot;
    },
  ) => Promise<void>;
}

export interface EffectWorkerOptions {
  readonly workerId?: string;
  readonly maxAttempts?: number;
  readonly livenessPollIntervalMs?: number;
  readonly lanes?: Partial<Record<EffectLane, Partial<OrchestrationEffectLaneOptions>>>;
  readonly launches?: DelegateLaunches;
  readonly onError?: (err: unknown, context: { lane?: EffectLane; effect?: OrchestrationEffect }) => void;
}

class AsyncSemaphore {
  private permits: number;
  private readonly waiters: Array<() => void> = [];

  constructor(permits: number) {
    this.permits = Math.max(1, Math.floor(permits));
  }

  async take(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    if (this.permits > 0) {
      this.permits -= 1;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        const idx = this.waiters.indexOf(onGrant);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve(false);
      };
      const onGrant = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve(true);
      };
      this.waiters.push(onGrant);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.permits += 1;
  }
}

export function computeDelegateFilter(
  lane: EffectLane,
  hardCap: number,
  free: number,
  launches?: DelegateLaunches,
): DelegateClaimFilter {
  if (lane !== 'turns' || hardCap <= 1) return undefined;
  if (free <= 1) return 'foreground';
  if (free === 2 && hardCap > 2) return launches ? launches.quotaBlocks() : [];
  return undefined;
}

export class EffectWorker {
  readonly workerId: string;
  readonly maxAttempts: number;
  readonly livenessPollIntervalMs: number;
  readonly laneConfigs: Record<EffectLane, OrchestrationEffectLaneOptions>;

  private readonly outbox: EffectOutbox;
  private readonly executor: EffectExecutor;
  private readonly launches?: DelegateLaunches;
  private readonly onError?: EffectWorkerOptions['onError'];

  private daemonAbort: AbortController | null = null;
  private readonly activeExecAborts = new Set<AbortController>();
  private daemonPromise: Promise<void> | null = null;
  private readonly laneInFlight: Record<EffectLane, number> = {
    control: 0,
    turns: 0,
    titles: 0,
    housekeeping: 0,
  };
  private readonly lanePeakInFlight: Record<EffectLane, number> = {
    control: 0,
    turns: 0,
    titles: 0,
    housekeeping: 0,
  };

  constructor(
    outbox: EffectOutbox,
    executor: EffectExecutor,
    options?: EffectWorkerOptions,
  ) {
    this.outbox = outbox;
    this.executor = executor;
    this.workerId = options?.workerId ?? `council-orchestration:${process.pid}`;
    this.maxAttempts = Math.max(1, Math.floor(options?.maxAttempts ?? DEFAULT_MAX_EFFECT_ATTEMPTS));
    const poll = options?.livenessPollIntervalMs ?? DEFAULT_EFFECT_LIVENESS_POLL_MS;
    this.livenessPollIntervalMs = Number.isFinite(poll)
      ? Math.max(10, Math.floor(poll))
      : DEFAULT_EFFECT_LIVENESS_POLL_MS;
    this.launches = options?.launches;
    this.onError = options?.onError;
    this.laneConfigs = {
      control: { ...DEFAULT_EFFECT_LANE_OPTIONS.control, ...options?.lanes?.control },
      turns: { ...DEFAULT_EFFECT_LANE_OPTIONS.turns, ...options?.lanes?.turns },
      titles: { ...DEFAULT_EFFECT_LANE_OPTIONS.titles, ...options?.lanes?.titles },
      housekeeping: { ...DEFAULT_EFFECT_LANE_OPTIONS.housekeeping, ...options?.lanes?.housekeeping },
    };
  }

  getLaneConfig(lane: EffectLane): OrchestrationEffectLaneOptions {
    return this.laneConfigs[lane];
  }

  getStats() {
    return {
      workerId: this.workerId,
      running: this.daemonAbort !== null,
      lanes: this.laneConfigs,
      inFlight: { ...this.laneInFlight },
      peakInFlight: { ...this.lanePeakInFlight },
    };
  }

  async runOnce(options?: {
    readonly lane?: EffectLane;
    readonly delegateFilter?: DelegateClaimFilter;
    readonly excludeRestartContinuations?: boolean;
    readonly launchSlot?: LaunchSlot;
  }): Promise<boolean> {
    const effect = await this.outbox.claimNext({
      workerId: this.workerId,
      lane: options?.lane,
      delegateFilter: options?.delegateFilter,
      excludeRestartContinuations: options?.excludeRestartContinuations,
    });
    if (!effect) return false;

    const execAbort = new AbortController();
    this.activeExecAborts.add(execAbort);
    let cancelled = false;
    const unsubCancel = this.outbox.onCancellation(effect.id, () => {
      cancelled = true;
      execAbort.abort(new Error(`Effect ${effect.id} cancelled`));
    });

    try {
      // Double-check durable state after registering listener to close the claim-to-cancel race.
      const current = await this.outbox.get(effect.id);
      if (!current || current.status === 'cancelled' || cancelled) {
        return true;
      }

      const willRetry = effect.attemptCount < this.maxAttempts;
      await this.executor.execute(effect, {
        willRetry,
        signal: execAbort.signal,
        launchSlot: options?.launchSlot,
      });

      if (cancelled || execAbort.signal.aborted) {
        return true;
      }
      await this.outbox.succeed({ effectId: effect.id, workerId: this.workerId });
      return true;
    } catch (err) {
      if (cancelled) return true;
      const errText = err instanceof Error ? err.message : String(err ?? 'Effect failed');
      const nonRetryable =
        isNonRetryableTurnControlFailure(effect.request.type, errText) ||
        (err as { code?: string })?.code === 'BUDGET_EXCEEDED' ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'BudgetExceededError'));
      if (nonRetryable) {
        await this.outbox.fail({
          effectId: effect.id,
          workerId: this.workerId,
          error: errText,
        });
      } else if (effect.attemptCount >= this.maxAttempts) {
        await this.outbox.fail({
          effectId: effect.id,
          workerId: this.workerId,
          error: errText,
        });
      } else {
        await this.outbox.retry({
          effectId: effect.id,
          workerId: this.workerId,
          error: errText,
          delayMs: computeEffectRetryDelayMs(effect.attemptCount),
        });
      }
      this.onError?.(err, { lane: options?.lane, effect });
      return true;
    } finally {
      unsubCancel();
      this.activeExecAborts.delete(execAbort);
      this.outbox.clearCancellation(effect.id);
    }
  }

  async drain(maxEffects = Number.MAX_SAFE_INTEGER): Promise<number> {
    let count = 0;
    while (count < maxEffects && (await this.runOnce())) {
      count += 1;
    }
    return count;
  }

  start(): void {
    if (this.daemonAbort) return;
    const ctrl = new AbortController();
    this.daemonAbort = ctrl;
    this.daemonPromise = Promise.all(
      EFFECT_LANES.map((lane) => this.runLane(lane, ctrl.signal)),
    ).then(() => undefined);
  }

  private async runLane(lane: EffectLane, signal: AbortSignal): Promise<void> {
    const config = this.laneConfigs[lane];
    const hardSemaphore = new AsyncSemaphore(config.hardCap);

    const runWorker = async () => {
      while (!signal.aborted) {
        const acquired = await hardSemaphore.take(signal);
        if (!acquired || signal.aborted) return;

        const free = config.hardCap - this.laneInFlight[lane];
        this.laneInFlight[lane] += 1;
        if (this.laneInFlight[lane] > this.lanePeakInFlight[lane]) {
          this.lanePeakInFlight[lane] = this.laneInFlight[lane];
        }

        const delegateFilter = computeDelegateFilter(lane, config.hardCap, free, this.launches);

        let resolveSlot!: (outcome: 'worked' | 'idle' | 'failed') => void;
        const slotDone = new Promise<'worked' | 'idle' | 'failed'>((resolve) => {
          resolveSlot = resolve;
        });
        let slotReleased = false;
        const releaseSlotEarly = () => {
          if (!slotReleased) {
            slotReleased = true;
            resolveSlot('worked');
          }
        };

        const launchSlot: LaunchSlot | undefined =
          lane === 'turns'
            ? {
                capacity: Math.max(1, Math.min(config.concurrency, config.hardCap) - 1),
                release: releaseSlotEarly,
              }
            : undefined;

        void this.runOnce({ lane, delegateFilter, launchSlot })
          .then((worked) => {
            if (!slotReleased) {
              slotReleased = true;
              resolveSlot(worked ? 'worked' : 'idle');
            }
          })
          .catch((err) => {
            this.onError?.(err, { lane });
            if (!slotReleased) {
              slotReleased = true;
              resolveSlot('failed');
            }
          })
          .finally(() => {
            this.laneInFlight[lane] = Math.max(0, this.laneInFlight[lane] - 1);
            hardSemaphore.release();
          });

        const outcome = await new Promise<'worked' | 'idle' | 'failed'>((resolve) => {
          const timer = setTimeout(() => resolve('worked'), config.slotWaitMs);
          timer.unref?.();
          void slotDone.then((res) => {
            clearTimeout(timer);
            resolve(res);
          });
        });

        if (signal.aborted) return;
        if (outcome === 'worked') {
          await new Promise<void>((r) => setImmediate(r));
          continue;
        }
        if (outcome === 'failed') {
          await new Promise<void>((r) => setTimeout(r, Math.min(1_000, this.livenessPollIntervalMs)));
          continue;
        }

        const nextAt = await this.outbox
          .nextClaimableAt({
            lane,
            delegateFilter: computeDelegateFilter(
              lane,
              config.hardCap,
              config.hardCap - this.laneInFlight[lane],
              this.launches,
            ),
          })
          .catch(() => null);
        const now = Date.now();
        const sleepMs =
          nextAt === null
            ? this.livenessPollIntervalMs
            : Math.min(this.livenessPollIntervalMs, Math.max(20, Date.parse(nextAt) - now));
        await this.outbox.awaitAvailable(lane, sleepMs, signal);
      }
    };

    await Promise.all(Array.from({ length: config.concurrency }, () => runWorker()));
  }

  async stop(): Promise<void> {
    if (!this.daemonAbort) return;
    const ctrl = this.daemonAbort;
    const done = this.daemonPromise;
    this.daemonAbort = null;
    this.daemonPromise = null;
    ctrl.abort();
    for (const ac of this.activeExecAborts) {
      ac.abort(new Error('EffectWorker stopped'));
    }
    this.outbox.wakeAllStop();
    if (done) {
      await Promise.race([
        done.catch(() => {}),
        new Promise<void>((r) => {
          const t = setTimeout(r, 2_000);
          t.unref?.();
        }),
      ]);
    }
  }
}
