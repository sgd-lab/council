import type { LlmProviderId } from '../../src/council/types';

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface ProviderCircuitBreakerConfig {
  /** Number of consecutive 429 / rate-limit failures before opening the circuit. */
  failureThreshold: number;
  /** Base cooldown duration when circuit opens (ms). */
  openDurationMs: number;
  /** Maximum open duration after repeated half-open probe failures (ms). */
  maxOpenDurationMs: number;
  /** Maximum concurrent probes allowed while HALF_OPEN. */
  halfOpenMaxProbes: number;
  /** Sliding window after which stale failures decay if no new 429 occurs (ms). */
  failureResetWindowMs: number;
}

export const DEFAULT_CIRCUIT_BREAKER_CONFIG: ProviderCircuitBreakerConfig = {
  failureThreshold: 3,
  openDurationMs: 15_000,
  maxOpenDurationMs: 120_000,
  halfOpenMaxProbes: 1,
  failureResetWindowMs: 60_000,
};

export interface ProviderCircuitSnapshot {
  provider: LlmProviderId;
  state: CircuitBreakerState;
  consecutiveFailures: number;
  openCount: number;
  openedUntilMs: number | null;
  halfOpenInFlight: number;
  lastFailureAtMs: number | null;
  lastError?: string;
}

export class CircuitBreakerOpenError extends Error {
  readonly code = 'CIRCUIT_OPEN';
  readonly provider: LlmProviderId;
  readonly retryAfterMs: number;
  readonly state: CircuitBreakerState;

  constructor(provider: LlmProviderId, retryAfterMs: number, state: CircuitBreakerState = 'OPEN') {
    super(
      `Circuit breaker ${state} for provider "${provider}" after repeated HTTP 429 rate limits; retry after ${Math.ceil(Math.max(0, retryAfterMs) / 1000)}s.`,
    );
    this.name = 'CircuitBreakerOpenError';
    this.provider = provider;
    this.retryAfterMs = Math.max(0, Math.round(retryAfterMs));
    this.state = state;
  }
}

export interface ExponentialBackoffJitterParams {
  attempt: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  retryAfterMs?: number | null;
  jitterMode?: 'full' | 'equal';
  random?: () => number;
}

/**
 * Computes exponential backoff with jitter for HTTP 429 retries.
 * - `equal` jitter (default): `cap / 2 + rand * (cap / 2)` (guarantees non-zero spacing while breaking thundering herds)
 * - `full` jitter: `rand * cap`
 * Honors provider `retryAfterMs` as a minimum floor (clamped to `maxDelayMs`), plus bounded jitter.
 */
export function computeExponentialBackoffWithJitterMs(
  params: ExponentialBackoffJitterParams,
): number {
  const attempt = Math.max(0, Math.floor(params.attempt));
  const baseDelayMs = Math.max(10, params.baseDelayMs ?? 500);
  const maxDelayMs = Math.max(baseDelayMs, params.maxDelayMs ?? 30_000);
  const jitterMode = params.jitterMode ?? 'equal';
  const randRaw = (params.random ?? Math.random)();
  const rand = Number.isFinite(randRaw) ? Math.min(1, Math.max(0, randRaw)) : 0.5;

  const expCap = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
  const retryFloor =
    typeof params.retryAfterMs === 'number' && Number.isFinite(params.retryAfterMs) && params.retryAfterMs > 0
      ? Math.min(maxDelayMs, Math.round(params.retryAfterMs))
      : 0;

  if (retryFloor > 0) {
    const jitterSpread = Math.min(Math.round(retryFloor * 0.25), Math.max(25, maxDelayMs - retryFloor));
    return Math.min(maxDelayMs, Math.round(retryFloor + rand * jitterSpread));
  }

  if (jitterMode === 'full') {
    return Math.max(1, Math.round(rand * expCap));
  }

  const half = expCap / 2;
  return Math.max(1, Math.round(half + rand * half));
}

export function isRateLimit429Error(err: unknown): boolean {
  if (err instanceof CircuitBreakerOpenError) return false;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b429\b|too many requests|resource_exhausted|rate[ _-]?limit/i.test(msg);
}

export function createAbortError(message = 'Operation aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function sleepWithImmediateAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface ProviderCircuitEntry {
  state: CircuitBreakerState;
  consecutiveFailures: number;
  openCount: number;
  openedUntilMs: number;
  halfOpenInFlight: number;
  lastFailureAtMs: number;
  lastError?: string;
}

export class ProviderCircuitBreaker {
  private readonly config: ProviderCircuitBreakerConfig;
  private readonly entries = new Map<LlmProviderId, ProviderCircuitEntry>();
  private readonly nowFn: () => number;

  constructor(
    config?: Partial<ProviderCircuitBreakerConfig>,
    options?: { nowFn?: () => number },
  ) {
    this.config = { ...DEFAULT_CIRCUIT_BREAKER_CONFIG, ...config };
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  private getOrCreate(provider: LlmProviderId): ProviderCircuitEntry {
    let entry = this.entries.get(provider);
    if (!entry) {
      entry = {
        state: 'CLOSED',
        consecutiveFailures: 0,
        openCount: 0,
        openedUntilMs: 0,
        halfOpenInFlight: 0,
        lastFailureAtMs: 0,
      };
      this.entries.set(provider, entry);
    }
    return entry;
  }

  private refreshState(entry: ProviderCircuitEntry, nowMs: number): void {
    if (entry.state === 'OPEN' && nowMs >= entry.openedUntilMs) {
      entry.state = 'HALF_OPEN';
      entry.halfOpenInFlight = 0;
    } else if (
      entry.state === 'CLOSED' &&
      entry.consecutiveFailures > 0 &&
      entry.lastFailureAtMs > 0 &&
      nowMs - entry.lastFailureAtMs > this.config.failureResetWindowMs
    ) {
      entry.consecutiveFailures = 0;
    }
  }

  /**
   * Acquires permission to execute an upstream provider call.
   * Throws `CircuitBreakerOpenError` immediately when the circuit is OPEN or HALF_OPEN probe capacity is saturated.
   */
  public acquire(provider: LlmProviderId, nowMs = this.nowFn()): { isHalfOpenProbe: boolean } {
    const entry = this.getOrCreate(provider);
    this.refreshState(entry, nowMs);

    if (entry.state === 'OPEN') {
      throw new CircuitBreakerOpenError(provider, Math.max(0, entry.openedUntilMs - nowMs), 'OPEN');
    }

    if (entry.state === 'HALF_OPEN') {
      if (entry.halfOpenInFlight >= this.config.halfOpenMaxProbes) {
        throw new CircuitBreakerOpenError(provider, 1_000, 'HALF_OPEN');
      }
      entry.halfOpenInFlight += 1;
      return { isHalfOpenProbe: true };
    }

    return { isHalfOpenProbe: false };
  }

  /**
   * Non-throwing inspection of whether a call can currently proceed.
   */
  public canExecute(provider: LlmProviderId, nowMs = this.nowFn()): boolean {
    const entry = this.getOrCreate(provider);
    this.refreshState(entry, nowMs);
    if (entry.state === 'OPEN') return false;
    if (entry.state === 'HALF_OPEN' && entry.halfOpenInFlight >= this.config.halfOpenMaxProbes) {
      return false;
    }
    return true;
  }

  /**
   * Releases a HALF_OPEN probe slot without mutating failure counters (e.g., on user abort).
   */
  public releaseAbortedProbe(provider: LlmProviderId, isHalfOpenProbe: boolean): void {
    if (!isHalfOpenProbe) return;
    const entry = this.entries.get(provider);
    if (!entry) return;
    entry.halfOpenInFlight = Math.max(0, entry.halfOpenInFlight - 1);
  }

  /**
   * Records a successful response from the provider. Closes HALF_OPEN circuits and clears failure streak.
   */
  public recordSuccess(provider: LlmProviderId, nowMs = this.nowFn()): void {
    const entry = this.getOrCreate(provider);
    this.refreshState(entry, nowMs);
    // Do not let a stale in-flight success prematurely close an actively OPEN circuit.
    if (entry.state === 'OPEN') return;
    entry.state = 'CLOSED';
    entry.consecutiveFailures = 0;
    entry.openCount = 0;
    entry.openedUntilMs = 0;
    entry.halfOpenInFlight = 0;
    entry.lastError = undefined;
  }

  /**
   * Records an HTTP 429 / rate-limit failure. Opens circuit once failureThreshold is hit,
   * or immediately re-opens if a HALF_OPEN probe fails.
   */
  public record429(
    provider: LlmProviderId,
    options?: { retryAfterMs?: number | null; error?: string; nowMs?: number },
  ): ProviderCircuitSnapshot {
    const nowMs = options?.nowMs ?? this.nowFn();
    const entry = this.getOrCreate(provider);
    this.refreshState(entry, nowMs);

    entry.lastFailureAtMs = nowMs;
    if (options?.error) {
      entry.lastError = options.error.slice(0, 240);
    }

    if (entry.state === 'OPEN') {
      // Circuit is already OPEN; do not re-escalate openCount on concurrent in-flight 429s.
      if (typeof options?.retryAfterMs === 'number' && options.retryAfterMs > 0) {
        const cappedUntil = nowMs + Math.min(this.config.maxOpenDurationMs, options.retryAfterMs);
        if (cappedUntil > entry.openedUntilMs) {
          entry.openedUntilMs = cappedUntil;
        }
      }
      return this.getSnapshot(provider, nowMs);
    }

    if (entry.state === 'HALF_OPEN') {
      entry.halfOpenInFlight = Math.max(0, entry.halfOpenInFlight - 1);
      entry.consecutiveFailures += 1;
      entry.openCount += 1;
      const escalatedMs = Math.min(
        this.config.maxOpenDurationMs,
        this.config.openDurationMs * Math.pow(2, Math.max(0, entry.openCount - 1)),
      );
      const effectiveOpenMs = Math.min(
        this.config.maxOpenDurationMs,
        Math.max(escalatedMs, options?.retryAfterMs ?? 0),
      );
      entry.state = 'OPEN';
      entry.openedUntilMs = nowMs + effectiveOpenMs;
      return this.getSnapshot(provider, nowMs);
    }

    entry.consecutiveFailures += 1;
    if (entry.consecutiveFailures >= this.config.failureThreshold) {
      entry.openCount += 1;
      const scaledMs = Math.min(
        this.config.maxOpenDurationMs,
        this.config.openDurationMs * Math.pow(2, Math.max(0, entry.openCount - 1)),
      );
      const effectiveOpenMs = Math.min(
        this.config.maxOpenDurationMs,
        Math.max(scaledMs, options?.retryAfterMs ?? 0),
      );
      entry.state = 'OPEN';
      entry.openedUntilMs = nowMs + effectiveOpenMs;
    }

    return this.getSnapshot(provider, nowMs);
  }

  public getSnapshot(provider: LlmProviderId, nowMs = this.nowFn()): ProviderCircuitSnapshot {
    const entry = this.getOrCreate(provider);
    this.refreshState(entry, nowMs);
    return {
      provider,
      state: entry.state,
      consecutiveFailures: entry.consecutiveFailures,
      openCount: entry.openCount,
      openedUntilMs: entry.state === 'OPEN' ? entry.openedUntilMs : null,
      halfOpenInFlight: entry.halfOpenInFlight,
      lastFailureAtMs: entry.lastFailureAtMs || null,
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
    };
  }

  public reset(provider?: LlmProviderId): void {
    if (provider) {
      this.entries.delete(provider);
    } else {
      this.entries.clear();
    }
  }
}

export const providerCircuitBreaker = new ProviderCircuitBreaker();
