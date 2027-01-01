import type { DelegateLaunches, LaunchSlot } from './DelegateLaunches';
import {
  EFFECT_LANES,
  EFFECT_LANE_BY_TYPE,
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

  private async executeClaimedEffect(
    effect: OrchestrationEffect,
    options?: {
      readonly lane?: EffectLane;
      readonly launchSlot?: LaunchSlot;
    },
  ): Promise<void> {
    const execAbort = new AbortController();
    this.activeExecAborts.add(execAbort);
    let cancelled = false;
    const unsubCancel = this.outbox.onCancellation(effect.id, () => {
      cancelled = true;
      execAbort.abort(new Error(`Effect ${effect.id} cancelled`));
    });

    try {
      // onCancellation synchronously checks outbox.cancelledIds, closing the claim-to-cancel race
      // without an extra writer-worker SQLite round-trip on every claimed effect.
      if (cancelled || execAbort.signal.aborted) {
        return;
      }

      const willRetry = effect.attemptCount < this.maxAttempts;
      await this.executor.execute(effect, {
        willRetry,
        signal: execAbort.signal,
        launchSlot: options?.launchSlot,
      });

      if (cancelled || execAbort.signal.aborted) {
        return;
      }
      await this.outbox.succeed({ effectId: effect.id, workerId: this.workerId });
    } catch (err) {
      if (cancelled) return;
      const errText = err instanceof Error ? err.message : String(err ?? 'Effect failed');
      const nonRetryable =
        isNonRetryableTurnControlFailure(effect.request.type, errText) ||
        (err as { code?: string })?.code === 'BUDGET_EXCEEDED' ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'BudgetExceededError'));
      if (nonRetryable || effect.attemptCount >= this.maxAttempts) {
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
          lane: options?.lane ?? EFFECT_LANE_BY_TYPE[effect.request.type],
        });
      }
      this.onError?.(err, { lane: options?.lane, effect });
    } finally {
      unsubCancel();
      this.activeExecAborts.delete(execAbort);
      this.outbox.clearCancellation(effect.id);
    }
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
    await this.executeClaimedEffect(effect, {
      lane: options?.lane,
      launchSlot: options?.launchSlot,
    });
    return true;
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
    let activeSlots = 0;
    let slotWaiter: (() => void) | null = null;
    const notifySlotFree = () => {
      const fn = slotWaiter;
      if (fn) {
        slotWaiter = null;
        fn();
      }
    };
    const waitForSlotFree = (): Promise<void> =>
      new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          if (slotWaiter === onFree) slotWaiter = null;
          resolve();
        };
        const onFree = () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        slotWaiter = onFree;
        signal.addEventListener('abort', onAbort, { once: true });
      });

    while (!signal.aborted) {
      const availConcurrency = config.concurrency - activeSlots;
      const free = config.hardCap - this.laneInFlight[lane];
      const avail = Math.min(availConcurrency, free);
      if (avail <= 0) {
        await waitForSlotFree();
        continue;
      }

      const seqBeforeClaim = this.outbox.getNotifySeq(lane);
      const delegateFilter = computeDelegateFilter(lane, config.hardCap, free, this.launches);
      // Cap batch size so a single claim never crosses the `free === 2` quotaBlocks
      // or `free <= 1` foreground-only reservation thresholds on the `turns` lane.
      const batchLimit =
        lane === 'turns' && config.hardCap > 1
          ? free <= 2
            ? 1
            : Math.min(avail, free - 2)
          : avail;

      let claimed: OrchestrationEffect[];
      try {
        claimed = await this.outbox.claimBatch({
          lane,
          workerId: this.workerId,
          delegateFilter,
          limit: batchLimit,
        });
      } catch (err) {
        this.onError?.(err, { lane });
        await new Promise<void>((r) => {
          const t = setTimeout(r, Math.min(1_000, this.livenessPollIntervalMs));
          t.unref?.();
        });
        continue;
      }

      if (signal.aborted) {
        for (const effect of claimed) {
          try {
            await this.outbox.retry({
              effectId: effect.id,
              workerId: this.workerId,
              error: 'Worker aborted before dispatch; requeued immediately.',
              delayMs: 0,
              lane,
            });
          } catch {
            // best-effort release on shutdown
          }
        }
        return;
      }

      for (const effect of claimed) {
        activeSlots += 1;
        this.laneInFlight[lane] += 1;
        if (this.laneInFlight[lane] > this.lanePeakInFlight[lane]) {
          this.lanePeakInFlight[lane] = this.laneInFlight[lane];
        }

        let slotReleased = false;
        let slotTimer: ReturnType<typeof setTimeout> | null = null;
        const releaseConcurrencySlot = () => {
          if (slotReleased) return;
          slotReleased = true;
          if (slotTimer) {
            clearTimeout(slotTimer);
            slotTimer = null;
          }
          activeSlots = Math.max(0, activeSlots - 1);
          notifySlotFree();
        };

        slotTimer = setTimeout(releaseConcurrencySlot, config.slotWaitMs);
        slotTimer.unref?.();

        const launchSlot: LaunchSlot | undefined =
          lane === 'turns'
            ? {
                capacity: Math.max(1, Math.min(config.concurrency, config.hardCap) - 1),
                release: releaseConcurrencySlot,
              }
            : undefined;

        void this.executeClaimedEffect(effect, { lane, launchSlot })
          .catch((err) => {
            this.onError?.(err, { lane, effect });
          })
          .finally(() => {
            this.laneInFlight[lane] = Math.max(0, this.laneInFlight[lane] - 1);
            releaseConcurrencySlot();
            notifySlotFree();
          });
      }

      if (claimed.length >= batchLimit) {
        await new Promise<void>((r) => setImmediate(r));
        continue;
      }

      const seqBeforeNextAt = this.outbox.getNotifySeq(lane);
      if (seqBeforeNextAt !== seqBeforeClaim) {
        continue;
      }

      const currentFree = config.hardCap - this.laneInFlight[lane];
      const nextFilter = computeDelegateFilter(lane, config.hardCap, currentFree, this.launches);
      const nextAt = await this.outbox
        .nextClaimableAt({
          lane,
          delegateFilter: nextFilter,
        })
        .catch(() => null);
      if (signal.aborted) return;

      let sleepMs = this.livenessPollIntervalMs;
      if (nextAt !== null) {
        const delayMs = Date.parse(nextAt) - Date.now();
        if (delayMs <= 0) {
          await new Promise<void>((r) => setImmediate(r));
          continue;
        }
        sleepMs = Math.min(this.livenessPollIntervalMs, Math.max(1, delayMs));
      }

      if (nextFilter !== undefined) {
        const sleepCtrl = new AbortController();
        const onOuterAbort = () => sleepCtrl.abort();
        signal.addEventListener('abort', onOuterAbort, { once: true });
        const slotPromise = new Promise<void>((resolve) => {
          const prevWaiter = slotWaiter;
          const wake = () => {
            prevWaiter?.();
            sleepCtrl.abort();
            resolve();
          };
          slotWaiter = wake;
        });
        try {
          await Promise.race([
            this.outbox.awaitAvailable(lane, sleepMs, sleepCtrl.signal, seqBeforeNextAt),
            slotPromise,
          ]);
        } finally {
          slotWaiter = null;
          sleepCtrl.abort();
          signal.removeEventListener('abort', onOuterAbort);
        }
      } else {
        await this.outbox.awaitAvailable(lane, sleepMs, signal, seqBeforeNextAt);
      }
    }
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
