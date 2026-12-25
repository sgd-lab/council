import type { LlmProviderId } from '../../src/council/types';

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export type CircuitFailureKind = 'rate_limit' | 'server_5xx' | 'timeout' | 'network' | 'stall';

export interface ProviderCircuitBreakerConfig {
  /** Number of consecutive 429 / rate-limit failures before opening the circuit. */
  failureThreshold: number;
  /** Number of consecutive HTTP 5xx / overload failures before opening the circuit. */
  serverErrorThreshold: number;
  /** Number of consecutive request timeouts before opening the circuit. */
  timeoutThreshold: number;
  /** Number of consecutive network / DNS / connection reset failures before opening the circuit. */
  networkThreshold: number;
  /** Number of consecutive mid-stream stalls before opening the circuit. */
  stallThreshold: number;
  /** Base cooldown duration when circuit opens (ms). */
  openDurationMs: number;
  /** Maximum open duration after repeated half-open probe failures (ms). */
  maxOpenDurationMs: number;
  /** Maximum concurrent probes allowed while HALF_OPEN. */
  halfOpenMaxProbes: number;
  /** Sliding window after which stale failures decay if no new failure occurs (ms). */
  failureResetWindowMs: number;
}

export const DEFAULT_CIRCUIT_BREAKER_CONFIG: ProviderCircuitBreakerConfig = {
  failureThreshold: 3,
  serverErrorThreshold: 3,
  timeoutThreshold: 3,
  networkThreshold: 3,
  stallThreshold: 2,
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
  lastFailureKind?: CircuitFailureKind;
  failuresByKind: Record<CircuitFailureKind, number>;
  lastError?: string;
}

const FAILURE_REASON_LABEL: Record<CircuitFailureKind, string> = {
  rate_limit: 'repeated HTTP 429 rate limits',
  server_5xx: 'repeated HTTP 5xx server outages',
  timeout: 'repeated request timeouts',
  network: 'repeated network/DNS connection errors',
  stall: 'repeated stream stalls',
};

function createEmptyFailureCounts(): Record<CircuitFailureKind, number> {
  return {
    rate_limit: 0,
    server_5xx: 0,
    timeout: 0,
    network: 0,
    stall: 0,
  };
}

export class CircuitBreakerOpenError extends Error {
  readonly code = 'CIRCUIT_OPEN';
  readonly provider: LlmProviderId;
  readonly retryAfterMs: number;
  readonly state: CircuitBreakerState;
  readonly lastFailureKind?: CircuitFailureKind;

  constructor(
    provider: LlmProviderId,
    retryAfterMs: number,
    state: CircuitBreakerState = 'OPEN',
    lastFailureKind?: CircuitFailureKind,
  ) {
    const reasonLabel = lastFailureKind ? FAILURE_REASON_LABEL[lastFailureKind] : FAILURE_REASON_LABEL.rate_limit;
    super(
      `Circuit breaker ${state} for provider "${provider}" after ${reasonLabel}; retry after ${Math.ceil(Math.max(0, retryAfterMs) / 1000)}s.`,
    );
    this.name = 'CircuitBreakerOpenError';
    this.provider = provider;
    this.retryAfterMs = Math.max(0, Math.round(retryAfterMs));
    this.state = state;
    this.lastFailureKind = lastFailureKind;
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
 * Computes exponential backoff with jitter for transient retries.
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

/**
 * Classifies an error into a circuit-breaker failure class, or returns `null`
 * for non-outage errors (user abort, context overflow, auth/400/404, budget cap).
 */
export function classifyCircuitFailure(err: unknown): CircuitFailureKind | null {
  if (!err) return null;
  if (err instanceof CircuitBreakerOpenError) return null;
  if (typeof err === 'object' && err !== null) {
    const errRec = err as { name?: string; code?: string; status?: number; statusCode?: number; originalError?: unknown };
    if (errRec.name === 'BudgetExceededError' || errRec.name === 'AbortError') return null;
    if (errRec.name === 'StreamStallError' || errRec.code === 'STREAM_STALL') return 'stall';
    if (errRec.name === 'TimeoutError' || errRec.code === 'ETIMEDOUT' || errRec.code === 'UND_ERR_HEADERS_TIMEOUT') {
      return 'timeout';
    }
    if (errRec.code === 'ECONNRESET' || errRec.code === 'ECONNREFUSED' || errRec.code === 'ENOTFOUND' || errRec.code === 'EAI_AGAIN' || errRec.code === 'UND_ERR_SOCKET') {
      return 'network';
    }
    const status = typeof errRec.status === 'number' ? errRec.status : typeof errRec.statusCode === 'number' ? errRec.statusCode : undefined;
    if (status === 429) return 'rate_limit';
    if (typeof status === 'number' && status >= 500 && status <= 599) return 'server_5xx';
    if (errRec.originalError && errRec.originalError !== err) {
      const nested = classifyCircuitFailure(errRec.originalError);
      if (nested) return nested;
    }
  }

  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (!msg) return null;
  if (/context_length_exceeded|maximum context length|prompt is too long|budget exceeded|aborted|cancelled|err_air_gap_violation/i.test(msg)) {
    return null;
  }
  if (/stream stall|no chunks received|idle chunk timeout/i.test(msg)) {
    return 'stall';
  }
  if (/\b429\b|too many requests|resource_exhausted|rate[ _-]?limit/i.test(msg)) {
    return 'rate_limit';
  }
  if (/\b(500|502|503|504|520|521|522|524|529)\b|overloaded|internal server error|bad gateway|service unavailable|gateway timeout|deadline_exceeded/i.test(msg)) {
    return 'server_5xx';
  }
  if (/timed? ?out|timeout|etimedout|headers_timeout/i.test(msg)) {
    return 'timeout';
  }
  if (/econnreset|econnrefused|enotfound|eai_again|socket hang up|fetch failed|network error|ehostunreach|enetunreach|err_tls|connection reset/i.test(msg)) {
    return 'network';
  }
  return null;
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
  failuresByKind: Record<CircuitFailureKind, number>;
  lastFailureKind?: CircuitFailureKind;
  openCount: number;
  openedUntilMs: number;
  halfOpenInFlight: number;
  halfOpenProbeStartedAtMs: number[];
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

  private thresholdForKind(kind: CircuitFailureKind): number {
    switch (kind) {
      case 'server_5xx':
        return Math.max(1, this.config.serverErrorThreshold);
      case 'timeout':
        return Math.max(1, this.config.timeoutThreshold);
      case 'network':
        return Math.max(1, this.config.networkThreshold);
      case 'stall':
        return Math.max(1, this.config.stallThreshold);
      case 'rate_limit':
      default:
        return Math.max(1, this.config.failureThreshold);
    }
  }

  private getOrCreate(provider: LlmProviderId): ProviderCircuitEntry {
    let entry = this.entries.get(provider);
    if (!entry) {
      entry = {
        state: 'CLOSED',
        consecutiveFailures: 0,
        failuresByKind: createEmptyFailureCounts(),
        openCount: 0,
        openedUntilMs: 0,
        halfOpenInFlight: 0,
        halfOpenProbeStartedAtMs: [],
        lastFailureAtMs: 0,
      };
      this.entries.set(provider, entry);
    }
    return entry;
  }

  private refreshState(entry: ProviderCircuitEntry, nowMs: number): void {
    if (entry.state === 'OPEN' && nowMs >= entry.openedUntilMs) {
      entry.state = 'HALF_OPEN';
      entry.halfOpenProbeStartedAtMs = [];
      entry.halfOpenInFlight = 0;
    } else if (entry.state === 'HALF_OPEN' && entry.halfOpenProbeStartedAtMs.length > 0) {
      const leaseMs = Math.max(30_000, this.config.maxOpenDurationMs);
      entry.halfOpenProbeStartedAtMs = entry.halfOpenProbeStartedAtMs.filter(
        (startedAt) => nowMs - startedAt < leaseMs,
      );
      entry.halfOpenInFlight = entry.halfOpenProbeStartedAtMs.length;
    } else if (
      entry.state === 'CLOSED' &&
      entry.consecutiveFailures > 0 &&
      entry.lastFailureAtMs > 0 &&
      nowMs - entry.lastFailureAtMs > this.config.failureResetWindowMs
    ) {
      entry.consecutiveFailures = 0;
      entry.failuresByKind = createEmptyFailureCounts();
      entry.lastFailureKind = undefined;
    }
  }

  /**
   * Acquires permission to execute an upstream provider call.
   * Throws `CircuitBreakerOpenError` immediately when the circuit is OPEN or HALF_OPEN probe capacity is saturated.
   */
  public acquire(provider: LlmProviderId, nowMs = this.nowFn()): { isHalfOpenProbe: boolean; probeStartedAtMs?: number } {
    const entry = this.getOrCreate(provider);
    this.refreshState(entry, nowMs);

    if (entry.state === 'OPEN') {
      throw new CircuitBreakerOpenError(
        provider,
        Math.max(0, entry.openedUntilMs - nowMs),
        'OPEN',
        entry.lastFailureKind,
      );
    }

    if (entry.state === 'HALF_OPEN') {
      if (entry.halfOpenInFlight >= this.config.halfOpenMaxProbes) {
        throw new CircuitBreakerOpenError(provider, 1_000, 'HALF_OPEN', entry.lastFailureKind);
      }
      entry.halfOpenProbeStartedAtMs.push(nowMs);
      entry.halfOpenInFlight = entry.halfOpenProbeStartedAtMs.length;
      return { isHalfOpenProbe: true, probeStartedAtMs: nowMs };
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
  public releaseAbortedProbe(
    provider: LlmProviderId,
    isHalfOpenProbe: boolean,
    probeStartedAtMs?: number,
  ): void {
    if (!isHalfOpenProbe) return;
    const entry = this.entries.get(provider);
    if (!entry) return;
    if (typeof probeStartedAtMs === 'number') {
      const idx = entry.halfOpenProbeStartedAtMs.indexOf(probeStartedAtMs);
      if (idx >= 0) {
        entry.halfOpenProbeStartedAtMs.splice(idx, 1);
      } else {
        entry.halfOpenProbeStartedAtMs.shift();
      }
    } else {
      entry.halfOpenProbeStartedAtMs.shift();
    }
    entry.halfOpenInFlight = entry.halfOpenProbeStartedAtMs.length;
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
    entry.failuresByKind = createEmptyFailureCounts();
    entry.lastFailureKind = undefined;
    entry.openCount = 0;
    entry.openedUntilMs = 0;
    entry.halfOpenProbeStartedAtMs = [];
    entry.halfOpenInFlight = 0;
    entry.lastError = undefined;
  }

  /**
   * Records a classified failure (429, 5xx, timeout, network, or stream stall).
   * Opens circuit when either the class-specific threshold or total consecutive threshold is hit,
   * or immediately re-opens if a HALF_OPEN probe fails.
   */
  public recordFailure(
    provider: LlmProviderId,
    kind: CircuitFailureKind,
    options?: { retryAfterMs?: number | null; error?: string; nowMs?: number },
  ): ProviderCircuitSnapshot {
    const nowMs = options?.nowMs ?? this.nowFn();
    const entry = this.getOrCreate(provider);
    this.refreshState(entry, nowMs);

    entry.lastFailureAtMs = nowMs;
    entry.lastFailureKind = kind;
    entry.failuresByKind[kind] = (entry.failuresByKind[kind] ?? 0) + 1;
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
      entry.halfOpenProbeStartedAtMs = [];
      entry.halfOpenInFlight = 0;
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
    const classThreshold = this.thresholdForKind(kind);
    const shouldOpen =
      entry.failuresByKind[kind] >= classThreshold ||
      entry.consecutiveFailures >= Math.max(this.config.failureThreshold, classThreshold);

    if (shouldOpen) {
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

  /**
   * Convenience wrapper for HTTP 429 / rate-limit failures.
   */
  public record429(
    provider: LlmProviderId,
    options?: { retryAfterMs?: number | null; error?: string; nowMs?: number },
  ): ProviderCircuitSnapshot {
    return this.recordFailure(provider, 'rate_limit', options);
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
      ...(entry.lastFailureKind ? { lastFailureKind: entry.lastFailureKind } : {}),
      failuresByKind: { ...entry.failuresByKind },
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
    };
  }

  public getAllSnapshots(nowMs = this.nowFn()): ProviderCircuitSnapshot[] {
    return Array.from(this.entries.keys()).map((provider) => this.getSnapshot(provider, nowMs));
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
