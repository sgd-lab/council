import type { LlmProviderId, ResearchProviderId } from './types';

export interface ProviderRatePolicy {
  rpm: number;
  maxConcurrent: number;
  windowMs: number;
}

export const DEFAULT_PROVIDER_RATE_POLICIES: Record<ResearchProviderId, ProviderRatePolicy> = {
  context_dev: { rpm: 30, maxConcurrent: 4, windowMs: 60_000 },
  tinyfish: { rpm: 30, maxConcurrent: 4, windowMs: 60_000 },
  brave: { rpm: 50, maxConcurrent: 4, windowMs: 60_000 },
  tavily: { rpm: 60, maxConcurrent: 6, windowMs: 60_000 },
  perplexity: { rpm: 40, maxConcurrent: 4, windowMs: 60_000 },
  xai: { rpm: 40, maxConcurrent: 4, windowMs: 60_000 },
  exa: { rpm: 50, maxConcurrent: 5, windowMs: 60_000 },
  firecrawl: { rpm: 30, maxConcurrent: 4, windowMs: 60_000 },
  google_search: { rpm: 60, maxConcurrent: 8, windowMs: 60_000 },
  openalex: { rpm: 60, maxConcurrent: 4, windowMs: 60_000 },
  arxiv: { rpm: 20, maxConcurrent: 2, windowMs: 60_000 },
  pubmed: { rpm: 18, maxConcurrent: 2, windowMs: 60_000 },
  crossref: { rpm: 50, maxConcurrent: 3, windowMs: 60_000 },
};

export interface ProviderUsageSnapshot {
  provider: ResearchProviderId;
  rpmLimit: number;
  rpmUsed: number;
  inFlight: number;
  concurrencyLimit: number;
  cooldownUntilMs: number | null;
  remainingRpm: number;
}

interface ProviderBucket {
  timestamps: number[];
  inFlight: number;
  cooldownUntilMs: number;
}

/**
 * Rolling-window multi-provider rate-limit and parallel dispatch scheduler.
 *
 * Behavior:
 * - Tracks per-provider sliding 60-second request windows and in-flight concurrency.
 * - Round-robins across ALL configured parallel providers so multi-key setups execute at full speed.
 * - Spills over immediately to any alternate available provider when one hits its RPM cap or HTTP 429.
 * - When all configured providers (e.g. a single TinyFish free-tier key at 30 req/min) are temporarily
 *   saturated, computes the exact wait time until the oldest 60-second slot expires so the key can be
 *   cleanly reused after the window resets without failing the investigation.
 */
export class ProviderRateScheduler {
  private readonly policies: Record<ResearchProviderId, ProviderRatePolicy>;
  private readonly buckets = new Map<ResearchProviderId, ProviderBucket>();
  private rrCursor = 0;

  constructor(
    overrides?: Partial<Record<ResearchProviderId, Partial<ProviderRatePolicy>>>,
  ) {
    this.policies = { ...DEFAULT_PROVIDER_RATE_POLICIES };
    if (overrides) {
      for (const [key, partial] of Object.entries(overrides)) {
        const id = key as ResearchProviderId;
        if (this.policies[id] && partial) {
          this.policies[id] = { ...this.policies[id], ...partial };
        }
      }
    }
  }

  private getBucket(provider: ResearchProviderId): ProviderBucket {
    let bucket = this.buckets.get(provider);
    if (!bucket) {
      bucket = { timestamps: [], inFlight: 0, cooldownUntilMs: 0 };
      this.buckets.set(provider, bucket);
    }
    return bucket;
  }

  private prune(provider: ResearchProviderId, nowMs: number): ProviderBucket {
    const bucket = this.getBucket(provider);
    const windowMs = this.policies[provider].windowMs;
    const cutoff = nowMs - windowMs;
    if (bucket.timestamps.length > 0 && bucket.timestamps[0] <= cutoff) {
      bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    }
    if (bucket.cooldownUntilMs > 0 && bucket.cooldownUntilMs <= nowMs) {
      bucket.cooldownUntilMs = 0;
    }
    return bucket;
  }

  public getPolicy(provider: ResearchProviderId): ProviderRatePolicy {
    return this.policies[provider];
  }

  public getSnapshot(provider: ResearchProviderId, nowMs = Date.now()): ProviderUsageSnapshot {
    const policy = this.policies[provider];
    const bucket = this.prune(provider, nowMs);
    const rpmUsed = bucket.timestamps.length;
    return {
      provider,
      rpmLimit: policy.rpm,
      rpmUsed,
      inFlight: bucket.inFlight,
      concurrencyLimit: policy.maxConcurrent,
      cooldownUntilMs: bucket.cooldownUntilMs > nowMs ? bucket.cooldownUntilMs : null,
      remainingRpm: Math.max(0, policy.rpm - rpmUsed),
    };
  }

  public canDispatch(provider: ResearchProviderId, nowMs = Date.now()): boolean {
    const policy = this.policies[provider];
    const bucket = this.prune(provider, nowMs);
    if (bucket.cooldownUntilMs > nowMs) return false;
    if (bucket.inFlight >= policy.maxConcurrent) return false;
    if (bucket.timestamps.length >= policy.rpm) return false;
    return true;
  }

  /**
   * Returns how many ms until this provider has both RPM headroom and is out of cooldown.
   * Returns 0 if immediately dispatchable. Returns Infinity only if concurrency is full without RPM cap
   * (callers waiting on concurrency should wake on release).
   */
  public getWaitMs(provider: ResearchProviderId, nowMs = Date.now()): number {
    const policy = this.policies[provider];
    const bucket = this.prune(provider, nowMs);

    let waitMs = 0;
    if (bucket.cooldownUntilMs > nowMs) {
      waitMs = Math.max(waitMs, bucket.cooldownUntilMs - nowMs);
    }
    if (bucket.timestamps.length >= policy.rpm) {
      const oldest = bucket.timestamps[0];
      const resetWait = Math.max(50, oldest + policy.windowMs - nowMs);
      waitMs = Math.max(waitMs, resetWait);
    }
    if (waitMs === 0 && bucket.inFlight >= policy.maxConcurrent) {
      // Concurrency saturated — short poll/yield wait until an active request completes
      return 120;
    }
    return waitMs;
  }

  /**
   * Selects the best immediately dispatchable provider from `candidates`.
   * If `preferred` is specified and ready, prefers it when `preferExact` is true;
   * otherwise balances across all ready candidates using remaining capacity + round-robin
   * so multi-provider setups execute queries in true parallel without starving any key.
   */
  public pickAvailableProvider(
    candidates: ResearchProviderId[],
    options?: {
      preferred?: ResearchProviderId;
      preferExact?: boolean;
      nowMs?: number;
    },
  ): ResearchProviderId | null {
    const nowMs = options?.nowMs ?? Date.now();
    const unique = Array.from(new Set(candidates));
    if (unique.length === 0) return null;

    if (options?.preferred && options?.preferExact && unique.includes(options.preferred)) {
      if (this.canDispatch(options.preferred, nowMs)) {
        return options.preferred;
      }
    }

    const ready = unique.filter((id) => this.canDispatch(id, nowMs));
    if (ready.length === 0) return null;

    // If preferred is ready and has least or tied in-flight load, pick it
    if (options?.preferred && ready.includes(options.preferred)) {
      const prefSnap = this.getSnapshot(options.preferred, nowMs);
      const minInFlight = Math.min(...ready.map((id) => this.getSnapshot(id, nowMs).inFlight));
      if (prefSnap.inFlight <= minInFlight && prefSnap.remainingRpm > 0) {
        return options.preferred;
      }
    }

    // Rotate starting offset for fair parallel spread across all configured keys
    const rotated = ready.map((_, i) => ready[(this.rrCursor + i) % ready.length]);
    rotated.sort((a, b) => {
      const sa = this.getSnapshot(a, nowMs);
      const sb = this.getSnapshot(b, nowMs);
      // Prefer lower in-flight load first, then higher remaining RPM ratio
      if (sa.inFlight !== sb.inFlight) return sa.inFlight - sb.inFlight;
      const ratioA = sa.remainingRpm / sa.rpmLimit;
      const ratioB = sb.remainingRpm / sb.rpmLimit;
      return ratioB - ratioA;
    });

    this.rrCursor = (this.rrCursor + 1) % Math.max(1, unique.length);
    return rotated[0] ?? null;
  }

  /**
   * Computes the earliest ms wait until ANY provider in `candidates` opens up.
   */
  public getEarliestWaitMs(
    candidates: ResearchProviderId[],
    nowMs = Date.now(),
  ): { provider: ResearchProviderId | null; waitMs: number } {
    const unique = Array.from(new Set(candidates));
    if (unique.length === 0) return { provider: null, waitMs: 0 };

    let bestProvider: ResearchProviderId | null = null;
    let bestWait = Number.POSITIVE_INFINITY;

    for (const id of unique) {
      const wait = this.getWaitMs(id, nowMs);
      if (wait < bestWait) {
        bestWait = wait;
        bestProvider = id;
      }
    }

    return {
      provider: bestProvider,
      waitMs: Number.isFinite(bestWait) ? bestWait : 0,
    };
  }

  /**
   * Acquires a slot (increments inFlight + records timestamp). Call `release(provider)` in finally.
   */
  public acquire(provider: ResearchProviderId, nowMs = Date.now()): void {
    const bucket = this.prune(provider, nowMs);
    bucket.timestamps.push(nowMs);
    bucket.inFlight += 1;
  }

  public release(provider: ResearchProviderId): void {
    const bucket = this.getBucket(provider);
    bucket.inFlight = Math.max(0, bucket.inFlight - 1);
  }

  /**
   * Marks a provider as rate-limited (e.g. HTTP 429) for `retryAfterMs` (default 60s rolling window).
   */
  public markRateLimited(
    provider: ResearchProviderId,
    retryAfterMs = 60_000,
    nowMs = Date.now(),
  ): number {
    const bucket = this.prune(provider, nowMs);
    const boundedWait = Math.min(120_000, Math.max(1_000, retryAfterMs));
    bucket.cooldownUntilMs = Math.max(bucket.cooldownUntilMs, nowMs + boundedWait);
    return bucket.cooldownUntilMs;
  }

  /**
   * Abort-aware async acquisition: immediately acquires any free provider from `candidates`,
   * or cleanly waits until a rolling window resets (reusing the user's single provider key after 1 min
   * if no parallel alternate provider is available).
   */
  public async acquireWithWait(
    candidates: ResearchProviderId[],
    options?: {
      preferred?: ResearchProviderId;
      preferExact?: boolean;
      signal?: AbortSignal;
      maxWaitMs?: number;
      onWait?: (info: { provider: ResearchProviderId; waitMs: number; reason: string }) => void;
    },
  ): Promise<ResearchProviderId> {
    const maxWaitMs = options?.maxWaitMs ?? 68_000;
    const deadline = Date.now() + maxWaitMs;
    let notifiedWait = false;

    while (true) {
      if (options?.signal?.aborted) {
        throw new Error('Research cancelled by user.');
      }

      const nowMs = Date.now();
      const picked = this.pickAvailableProvider(candidates, {
        preferred: options?.preferred,
        preferExact: options?.preferExact,
        nowMs,
      });
      if (picked) {
        this.acquire(picked, nowMs);
        return picked;
      }

      const earliest = this.getEarliestWaitMs(candidates, nowMs);
      if (!earliest.provider) {
        throw new Error('No enabled research providers available.');
      }

      const remainingBudget = deadline - nowMs;
      if (remainingBudget <= 0) {
        throw new Error(
          `Provider rate-limit wait exceeded (${Math.round(maxWaitMs / 1000)}s) for ${earliest.provider}.`,
        );
      }

      const sleepMs = Math.min(earliest.waitMs, remainingBudget, 1_500);
      if (!notifiedWait && earliest.waitMs >= 1_000 && options?.onWait) {
        notifiedWait = true;
        const snap = this.getSnapshot(earliest.provider, nowMs);
        const reason = snap.cooldownUntilMs
          ? `${earliest.provider} hit 429 cooldown — waiting ${Math.ceil(earliest.waitMs / 1000)}s to reuse key`
          : `${earliest.provider} reached ${snap.rpmLimit} req/min — waiting ${Math.ceil(earliest.waitMs / 1000)}s for rolling window reset`;
        options.onWait({
          provider: earliest.provider,
          waitMs: earliest.waitMs,
          reason,
        });
      }

      await abortableSleep(sleepMs, options?.signal);
    }
  }
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Parses an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
 */
export function parseRetryAfterMs(headerValue: string | null | undefined, nowMs = Date.now()): number {
  if (!headerValue) return 60_000;
  const trimmed = headerValue.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds > 0) {
    return Math.min(120_000, Math.max(1_000, Math.round(asSeconds * 1000)));
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate) && asDate > nowMs) {
    return Math.min(120_000, Math.max(1_000, asDate - nowMs));
  }
  return 60_000;
}

/**
 * Resolves rate-limit cooldown duration from either `Retry-After` or `X-RateLimit-Reset`
 * (supports Unix epoch seconds, relative seconds, or HTTP-date strings).
 */
export function parseRateLimitResetMs(
  retryAfterHeader: string | null | undefined,
  rateLimitResetHeader: string | null | undefined,
  nowMs = Date.now(),
): number {
  if (retryAfterHeader && retryAfterHeader.trim()) {
    return parseRetryAfterMs(retryAfterHeader, nowMs);
  }
  if (rateLimitResetHeader && rateLimitResetHeader.trim()) {
    const trimmed = rateLimitResetHeader.trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      // Distinguish Unix epoch seconds (> 1e9) vs relative delta seconds
      const deltaMs = numeric > 1_000_000_000 ? Math.round(numeric * 1000 - nowMs) : Math.round(numeric * 1000);
      if (deltaMs > 0) {
        return Math.min(120_000, Math.max(1_000, deltaMs));
      }
      return 1_000;
    }
    const asDate = Date.parse(trimmed);
    if (Number.isFinite(asDate) && asDate > nowMs) {
      return Math.min(120_000, Math.max(1_000, asDate - nowMs));
    }
  }
  return 60_000;
}

/**
 * Parses Go/OpenAI-style duration strings (e.g. "12s", "500ms", "1m30s", "2.5s") or epoch seconds into ms.
 */
export function parseDurationOrResetMs(
  raw: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const durationParts = trimmed.match(/^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/i);
  if (durationParts && (durationParts[1] || durationParts[2] || durationParts[3] || durationParts[4])) {
    const h = Number(durationParts[1] ?? 0);
    const m = Number(durationParts[2] ?? 0);
    const s = Number(durationParts[3] ?? 0);
    const ms = Number(durationParts[4] ?? 0);
    const total = Math.round(h * 3_600_000 + m * 60_000 + s * 1_000 + ms);
    if (total > 0) return Math.min(120_000, Math.max(500, total));
  }

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    const deltaMs = numeric > 1_000_000_000 ? Math.round(numeric * 1000 - nowMs) : Math.round(numeric * 1000);
    if (deltaMs > 0) return Math.min(120_000, Math.max(500, deltaMs));
  }
  return null;
}

export const DEFAULT_LLM_RATE_POLICIES: Record<LlmProviderId, ProviderRatePolicy> = {
  gemini: { rpm: 15, maxConcurrent: 4, windowMs: 60_000 },
  subq: { rpm: 30, maxConcurrent: 4, windowMs: 60_000 },
  coarena: { rpm: 20, maxConcurrent: 3, windowMs: 60_000 },
  crowllm: { rpm: 20, maxConcurrent: 3, windowMs: 60_000 },
};

export interface LlmProviderUsageSnapshot {
  provider: LlmProviderId;
  rpmLimit: number;
  rpmUsed: number;
  remainingRpm: number;
  inFlight: number;
  concurrencyLimit: number;
  cooldownUntilMs: number | null;
  limitSource: 'headers' | 'custom' | 'default';
  lastLatencyMs?: number;
  lastError?: string;
}

interface LlmBucket {
  timestamps: number[];
  inFlight: number;
  cooldownUntilMs: number;
  limitSource: 'headers' | 'custom' | 'default';
  headerRpmLimit?: number;
  lastLatencyMs?: number;
  lastError?: string;
}

/**
 * Rolling-window rate-limit, concurrency, and header-telemetry scheduler for LLM providers
 * (`gemini`, `subq`, `coarena`, `crowllm`).
 */
export class LlmRateScheduler {
  private readonly policies: Record<LlmProviderId, ProviderRatePolicy>;
  private readonly buckets = new Map<LlmProviderId, LlmBucket>();

  constructor(overrides?: Partial<Record<LlmProviderId, Partial<ProviderRatePolicy>>>) {
    this.policies = {
      gemini: { ...DEFAULT_LLM_RATE_POLICIES.gemini },
      subq: { ...DEFAULT_LLM_RATE_POLICIES.subq },
      coarena: { ...DEFAULT_LLM_RATE_POLICIES.coarena },
      crowllm: { ...DEFAULT_LLM_RATE_POLICIES.crowllm },
    };
    if (overrides) {
      for (const [key, partial] of Object.entries(overrides)) {
        const id = key as LlmProviderId;
        if (this.policies[id] && partial) {
          this.policies[id] = { ...this.policies[id], ...partial };
        }
      }
    }
  }

  private getBucket(provider: LlmProviderId): LlmBucket {
    let bucket = this.buckets.get(provider);
    if (!bucket) {
      bucket = {
        timestamps: [],
        inFlight: 0,
        cooldownUntilMs: 0,
        limitSource: 'default',
      };
      this.buckets.set(provider, bucket);
    }
    return bucket;
  }

  private prune(provider: LlmProviderId, nowMs: number): LlmBucket {
    const bucket = this.getBucket(provider);
    const windowMs = this.policies[provider].windowMs;
    const cutoff = nowMs - windowMs;
    if (bucket.timestamps.length > 0 && bucket.timestamps[0] <= cutoff) {
      bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    }
    if (bucket.cooldownUntilMs > 0 && bucket.cooldownUntilMs <= nowMs) {
      bucket.cooldownUntilMs = 0;
    }
    return bucket;
  }

  public setPolicy(
    provider: LlmProviderId,
    update: { rpm?: number; maxConcurrent?: number },
    source: 'custom' | 'default' = 'custom',
  ): void {
    const cur = this.policies[provider];
    const nextRpm =
      typeof update.rpm === 'number' && Number.isFinite(update.rpm) && update.rpm >= 1
        ? Math.min(1000, Math.floor(update.rpm))
        : cur.rpm;
    const nextConc =
      typeof update.maxConcurrent === 'number' && Number.isFinite(update.maxConcurrent) && update.maxConcurrent >= 1
        ? Math.min(32, Math.floor(update.maxConcurrent))
        : cur.maxConcurrent;
    this.policies[provider] = { ...cur, rpm: nextRpm, maxConcurrent: nextConc };
    const bucket = this.getBucket(provider);
    bucket.limitSource = source;
  }

  public getEffectiveRpmLimit(provider: LlmProviderId): number {
    const bucket = this.getBucket(provider);
    if (bucket.limitSource === 'custom') return this.policies[provider].rpm;
    if (bucket.headerRpmLimit && bucket.headerRpmLimit > 0) return bucket.headerRpmLimit;
    return this.policies[provider].rpm;
  }

  public recordHeaders(
    provider: LlmProviderId,
    headers: Headers | Record<string, string | null | undefined>,
    nowMs = Date.now(),
  ): { detectedRpmLimit?: number; detectedRemainingRpm?: number } {
    const get = (name: string): string | null => {
      if (typeof (headers as Headers).get === 'function') {
        return (headers as Headers).get(name);
      }
      const rec = headers as Record<string, string | null | undefined>;
      const found = Object.entries(rec).find(([k]) => k.toLowerCase() === name.toLowerCase());
      return found?.[1] ?? null;
    };

    const bucket = this.prune(provider, nowMs);
    const limitRaw = get('x-ratelimit-limit-requests') ?? get('x-ratelimit-limit');
    const remRaw = get('x-ratelimit-remaining-requests') ?? get('x-ratelimit-remaining');
    const resetRaw = get('x-ratelimit-reset-requests') ?? get('x-ratelimit-reset');
    const retryAfter = get('retry-after');

    let detectedRpmLimit: number | undefined;
    let detectedRemainingRpm: number | undefined;

    if (limitRaw !== null) {
      const parsedLimit = Number(limitRaw.trim());
      if (Number.isFinite(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 10_000) {
        detectedRpmLimit = Math.floor(parsedLimit);
        bucket.headerRpmLimit = detectedRpmLimit;
        if (bucket.limitSource !== 'custom') {
          bucket.limitSource = 'headers';
        }
      }
    }

    if (remRaw !== null) {
      const parsedRem = Number(remRaw.trim());
      if (Number.isFinite(parsedRem) && parsedRem >= 0) {
        detectedRemainingRpm = Math.floor(parsedRem);
        if (detectedRemainingRpm === 0) {
          const waitMs =
            parseDurationOrResetMs(retryAfter, nowMs) ??
            parseDurationOrResetMs(resetRaw, nowMs) ??
            15_000;
          bucket.cooldownUntilMs = Math.max(bucket.cooldownUntilMs, nowMs + waitMs);
        }
      }
    }

    return { detectedRpmLimit, detectedRemainingRpm };
  }

  public recordOutcome(provider: LlmProviderId, latencyMs: number, error?: string): void {
    const bucket = this.getBucket(provider);
    bucket.lastLatencyMs = latencyMs;
    bucket.lastError = error;
  }

  public getSnapshot(provider: LlmProviderId, nowMs = Date.now()): LlmProviderUsageSnapshot {
    const bucket = this.prune(provider, nowMs);
    const rpmLimit = this.getEffectiveRpmLimit(provider);
    const rpmUsed = bucket.timestamps.length;
    return {
      provider,
      rpmLimit,
      rpmUsed,
      remainingRpm: Math.max(0, rpmLimit - rpmUsed),
      inFlight: bucket.inFlight,
      concurrencyLimit: this.policies[provider].maxConcurrent,
      cooldownUntilMs: bucket.cooldownUntilMs > nowMs ? bucket.cooldownUntilMs : null,
      limitSource: bucket.limitSource,
      lastLatencyMs: bucket.lastLatencyMs,
      lastError: bucket.lastError,
    };
  }

  public canDispatch(provider: LlmProviderId, nowMs = Date.now()): boolean {
    const bucket = this.prune(provider, nowMs);
    const rpmLimit = this.getEffectiveRpmLimit(provider);
    if (bucket.cooldownUntilMs > nowMs) return false;
    if (bucket.inFlight >= this.policies[provider].maxConcurrent) return false;
    if (bucket.timestamps.length >= rpmLimit) return false;
    return true;
  }

  public getWaitMs(provider: LlmProviderId, nowMs = Date.now()): number {
    const bucket = this.prune(provider, nowMs);
    const rpmLimit = this.getEffectiveRpmLimit(provider);
    let waitMs = 0;
    if (bucket.cooldownUntilMs > nowMs) {
      waitMs = Math.max(waitMs, bucket.cooldownUntilMs - nowMs);
    }
    if (bucket.timestamps.length >= rpmLimit && bucket.timestamps.length > 0) {
      const oldest = bucket.timestamps[0];
      waitMs = Math.max(waitMs, Math.max(50, oldest + this.policies[provider].windowMs - nowMs));
    }
    if (waitMs === 0 && bucket.inFlight >= this.policies[provider].maxConcurrent) {
      return 120;
    }
    return waitMs;
  }

  public acquire(provider: LlmProviderId, nowMs = Date.now()): void {
    const bucket = this.prune(provider, nowMs);
    bucket.timestamps.push(nowMs);
    bucket.inFlight += 1;
  }

  public release(provider: LlmProviderId): void {
    const bucket = this.getBucket(provider);
    bucket.inFlight = Math.max(0, bucket.inFlight - 1);
  }

  public markRateLimited(provider: LlmProviderId, retryAfterMs = 30_000, nowMs = Date.now()): number {
    const bucket = this.prune(provider, nowMs);
    const boundedWait = Math.min(120_000, Math.max(1_000, retryAfterMs));
    bucket.cooldownUntilMs = Math.max(bucket.cooldownUntilMs, nowMs + boundedWait);
    return bucket.cooldownUntilMs;
  }

  public async acquireSlot(
    provider: LlmProviderId,
    options?: { signal?: AbortSignal; maxWaitMs?: number },
  ): Promise<void> {
    const maxWaitMs = options?.maxWaitMs ?? 45_000;
    const deadline = Date.now() + maxWaitMs;
    while (true) {
      if (options?.signal?.aborted) {
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const nowMs = Date.now();
      if (this.canDispatch(provider, nowMs)) {
        this.acquire(provider, nowMs);
        return;
      }
      const waitMs = this.getWaitMs(provider, nowMs);
      const remaining = deadline - nowMs;
      if (remaining <= 0) {
        throw new Error(`LLM provider ${provider} rate-limit wait exceeded (${Math.round(maxWaitMs / 1000)}s).`);
      }
      await abortableSleep(Math.min(waitMs, remaining, 1_500), options?.signal);
    }
  }
}
