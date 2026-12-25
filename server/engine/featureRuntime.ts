import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { FastCache } from '../fastCache';
import {
  clearFeatureCache,
  DEFAULT_FEATURE_CACHE_MAX_BYTES,
  deleteFeatureCacheEntry,
  getFeatureCacheEntry,
  getFeatureCacheStats,
  pruneFeatureCache,
  putFeatureCacheEntry,
  type FeatureCacheDbStats,
} from '../projectsDb';
import {
  unifiedCacheRegistry,
  type UnifiedCacheLike,
  type UnifiedCacheNamespaceStats,
} from './unifiedCache';

export const FEATURE_RUNTIME_L1_MAX_BYTES = 32 * 1024 * 1024; // 32 MB
export const FEATURE_RUNTIME_L1_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const FEATURE_RUNTIME_L1_MAX_ENTRIES = 1024;
export const FEATURE_RUNTIME_DEFAULT_TIMEOUT_MS = 30_000;

export class FeatureAbortError extends Error {
  readonly timedOut: boolean;

  constructor(message = 'Operation aborted.', timedOut = false) {
    super(message);
    this.name = 'AbortError';
    this.timedOut = timedOut;
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; code?: unknown };
  return candidate.name === 'AbortError' || candidate.code === 'ABORT_ERR';
}

export interface RunBudgetTelemetry {
  durationMs: number;
  heapUsedBeforeBytes: number;
  heapUsedAfterBytes: number;
  heapDeltaBytes: number;
  timedOut: boolean;
  aborted: boolean;
}

export interface RunBudgetResult<T> {
  value: T;
  telemetry: RunBudgetTelemetry;
}

export interface BudgetContext {
  signal: AbortSignal;
  throwIfAborted: () => void;
  elapsedMs: () => number;
  heapUsedBytes: () => number;
}

export interface FeatureCacheKeyParts {
  feature: string;
  contentHash: string;
  version?: string | number;
  modelId?: string;
  extra?: readonly unknown[];
}

export interface FeatureRuntimeOptions {
  namespace?: string;
  l1MaxBytes?: number;
  l1MaxEntries?: number;
  l1TtlMs?: number;
  l2MaxBytes?: number;
  defaultTimeoutMs?: number;
  registerGlobally?: boolean;
  nowFn?: () => number;
}

export interface FeatureComputeOptions<T> {
  feature: string;
  contentHash: string;
  version?: string | number;
  modelId?: string;
  extraKeyParts?: readonly unknown[];
  signal?: AbortSignal;
  timeoutMs?: number;
  l1TtlMs?: number;
  l2TtlMs?: number;
  bypassCache?: boolean;
  shouldCache?: (value: T) => boolean;
}

export interface FeatureComputeResult<T> {
  value: T;
  cacheKey: string;
  source: 'L1' | 'L2' | 'coalesced' | 'compute';
  telemetry: RunBudgetTelemetry;
}

export interface FeatureRuntimeStats {
  namespace: string;
  l1Hits: number;
  l2Hits: number;
  misses: number;
  coalesced: number;
  evictions: number;
  l1Entries: number;
  l1BytesUsed: number;
  l1MaxBytes: number;
  inFlight: number;
  l2: FeatureCacheDbStats;
  l2MaxBytes: number;
  lastHeapUsedBytes: number;
  peakHeapDeltaBytes: number;
}

interface InFlightWaiter<T> {
  resolve: (result: FeatureComputeResult<T>) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  isLeader: boolean;
  settled: boolean;
}

interface InFlightComputation<T> {
  upstreamController: AbortController;
  waiters: Set<InFlightWaiter<T>>;
}

function canonicalizeForHash(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'number') {
    if (Number.isNaN(value)) return 'NaN';
    if (!Number.isFinite(value)) return value === Infinity ? 'Infinity' : '-Infinity';
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'bigint') return `bigint:${String(value)}`;
  if (t === 'symbol') return `symbol:${String(value)}`;
  if (t === 'function') return `fn:${(value as { name?: string }).name || 'anonymous'}`;

  if (Buffer.isBuffer(value)) {
    return `buf:${value.toString('base64')}`;
  }
  if (value instanceof Uint8Array) {
    return `u8:${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')}`;
  }
  if (value instanceof Date) {
    return `date:${Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString()}`;
  }
  if (value instanceof RegExp) {
    return `re:${value.source}/${value.flags}`;
  }

  const obj = value as object;
  if (seen.has(obj)) {
    return '"[Circular]"';
  }
  seen.add(obj);

  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalizeForHash(item, seen)).join(',')}]`;
    }
    if (value instanceof Set) {
      const items = Array.from(value.values())
        .map((item) => canonicalizeForHash(item, seen))
        .sort();
      return `set:[${items.join(',')}]`;
    }
    if (value instanceof Map) {
      const entries = Array.from(value.entries())
        .map(([k, v]) => `${canonicalizeForHash(k, seen)}=>${canonicalizeForHash(v, seen)}`)
        .sort();
      return `map:{${entries.join(',')}}`;
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const pairs: string[] = [];
    for (const k of keys) {
      if (record[k] === undefined) continue;
      pairs.push(`${JSON.stringify(k)}:${canonicalizeForHash(record[k], seen)}`);
    }
    return `{${pairs.join(',')}}`;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Computes a deterministic SHA-256 hex digest over arbitrary structured parts
 * (key-order independent for plain objects, safe against circular references).
 */
export function computeStableHash(parts: readonly unknown[]): string {
  const hash = crypto.createHash('sha256');
  const seen = new WeakSet<object>();
  for (let i = 0; i < parts.length; i += 1) {
    hash.update(String(i));
    hash.update(':');
    hash.update(canonicalizeForHash(parts[i], seen));
    hash.update('\u001f');
  }
  return hash.digest('hex');
}

/**
 * Executes an async or sync computation under a cooperative AbortController + timeout budget
 * while recording duration and V8 heap memory telemetry.
 */
export async function runWithBudget<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  fn: (ctx: BudgetContext) => Promise<T> | T,
): Promise<RunBudgetResult<T>> {
  const heapUsedBeforeBytes = process.memoryUsage().heapUsed;
  const startMs = performance.now();

  if (signal?.aborted) {
    throw new FeatureAbortError(
      typeof signal.reason === 'string'
        ? signal.reason
        : signal.reason instanceof Error
          ? signal.reason.message
          : 'Operation aborted before start.',
      false,
    );
  }

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => {
    const reason = signal?.reason;
    const msg =
      typeof reason === 'string'
        ? reason
        : reason instanceof Error
          ? reason.message
          : 'Operation aborted by caller.';
    controller.abort(new FeatureAbortError(msg, false));
  };

  if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const effectiveTimeout = Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : 0;
  let abortRaceReject: ((err: Error) => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    abortRaceReject = reject;
  });
  // Prevent unhandled rejection if fn resolves/rejects before abort fires.
  abortPromise.catch(() => {});

  const onInternalAbort = () => {
    const reason = controller.signal.reason;
    const err =
      reason instanceof Error
        ? reason
        : new FeatureAbortError(
            timedOut ? `Operation exceeded ${effectiveTimeout}ms budget.` : 'Operation aborted.',
            timedOut,
          );
    abortRaceReject?.(err);
  };
  controller.signal.addEventListener('abort', onInternalAbort, { once: true });

  if (effectiveTimeout > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(
        new FeatureAbortError(`Operation exceeded ${effectiveTimeout}ms budget.`, true),
      );
    }, effectiveTimeout);
    timer.unref?.();
  }

  const ctx: BudgetContext = {
    signal: controller.signal,
    throwIfAborted() {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        throw reason instanceof Error
          ? reason
          : new FeatureAbortError('Operation aborted.', timedOut);
      }
    },
    elapsedMs() {
      return Math.max(0, performance.now() - startMs);
    },
    heapUsedBytes() {
      return process.memoryUsage().heapUsed;
    },
  };

  try {
    const value = await Promise.race([
      Promise.resolve().then(() => fn(ctx)),
      abortPromise,
    ]);
    const heapUsedAfterBytes = process.memoryUsage().heapUsed;
    return {
      value,
      telemetry: {
        durationMs: Math.max(0, performance.now() - startMs),
        heapUsedBeforeBytes,
        heapUsedAfterBytes,
        heapDeltaBytes: heapUsedAfterBytes - heapUsedBeforeBytes,
        timedOut: false,
        aborted: false,
      },
    };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
    controller.signal.removeEventListener('abort', onInternalAbort);
  }
}

/**
 * Executes an async mapper over `items` with a bounded concurrency pool,
 * preserving exact output ordering and supporting cooperative AbortSignal cancellation.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal | undefined,
  fn: (item: T, index: number, signal: AbortSignal) => Promise<R> | R,
): Promise<R[]> {
  if (signal?.aborted) {
    throw new FeatureAbortError('Concurrent batch aborted before start.', false);
  }
  if (items.length === 0) {
    return [];
  }

  const concurrency = Math.max(1, Math.min(items.length, Math.floor(limit) || 1));
  const results = new Array<R>(items.length);
  const internalController = new AbortController();

  let abortedErr: Error | null = null;
  let firstError: unknown = null;
  let hasError = false;
  let nextIndex = 0;

  const onExternalAbort = () => {
    abortedErr = new FeatureAbortError('Concurrent batch aborted.', false);
    if (!internalController.signal.aborted) {
      internalController.abort(abortedErr);
    }
  };

  if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const abortRacePromise = new Promise<never>((_resolve, reject) => {
    internalController.signal.addEventListener(
      'abort',
      () => {
        const reason = internalController.signal.reason;
        reject(reason instanceof Error ? reason : new FeatureAbortError('Concurrent batch aborted.'));
      },
      { once: true },
    );
  });
  abortRacePromise.catch(() => {});

  const worker = async (): Promise<void> => {
    while (true) {
      if (hasError || internalController.signal.aborted) return;
      const idx = nextIndex;
      if (idx >= items.length) return;
      nextIndex += 1;

      try {
        const res = await Promise.race([
          Promise.resolve().then(() => fn(items[idx], idx, internalController.signal)),
          abortRacePromise,
        ]);
        if (hasError || internalController.signal.aborted) return;
        results[idx] = res;
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
          if (!internalController.signal.aborted) {
            internalController.abort(err);
          }
        }
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (abortedErr) {
      throw abortedErr;
    }
    if (hasError) {
      throw firstError;
    }
    return results;
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Shared bounded-memory & two-tier cached compute runtime for Council scholarly features.
 * L1: FastCache in-memory LRU (default 32 MB, 10-min TTL)
 * L2: SQLite `scholarly_feature_cache` (default 150 MB LRU byte-pruned)
 */
export class FeatureRuntime implements UnifiedCacheLike {
  readonly namespace: string;
  private readonly l1: FastCache<unknown>;
  private readonly l1MaxBytes: number;
  private readonly l1TtlMs: number;
  private readonly l2MaxBytes: number;
  private readonly defaultTimeoutMs: number;
  private readonly nowFn: () => number;
  private readonly inFlight = new Map<string, InFlightComputation<unknown>>();

  private l1Hits = 0;
  private l2Hits = 0;
  private misses = 0;
  private coalesced = 0;
  private lastHeapUsedBytes = 0;
  private peakHeapDeltaBytes = 0;
  private generation = 0;

  constructor(options: FeatureRuntimeOptions = {}) {
    this.namespace = options.namespace?.trim() || 'scholarly-features';
    this.l1MaxBytes = Math.max(1024, Math.floor(options.l1MaxBytes ?? FEATURE_RUNTIME_L1_MAX_BYTES));
    this.l1TtlMs = Math.max(10, Math.floor(options.l1TtlMs ?? FEATURE_RUNTIME_L1_TTL_MS));
    this.l2MaxBytes = Math.max(1024, Math.floor(options.l2MaxBytes ?? DEFAULT_FEATURE_CACHE_MAX_BYTES));
    this.defaultTimeoutMs = Math.max(
      50,
      Math.floor(options.defaultTimeoutMs ?? FEATURE_RUNTIME_DEFAULT_TIMEOUT_MS),
    );
    this.nowFn = options.nowFn ?? (() => Date.now());

    this.l1 = new FastCache<unknown>({
      maxEntries: options.l1MaxEntries ?? FEATURE_RUNTIME_L1_MAX_ENTRIES,
      maxBytes: this.l1MaxBytes,
      ttlMs: this.l1TtlMs,
      nowFn: this.nowFn,
    });

    if (options.registerGlobally !== false) {
      unifiedCacheRegistry.register(this);
    }
  }

  private normalizeFeatureName(feature: string): string {
    return feature.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  }

  buildCacheKey(parts: FeatureCacheKeyParts): string {
    const featureClean = this.normalizeFeatureName(parts.feature);
    const digest = computeStableHash([
      featureClean,
      parts.contentHash,
      parts.version ?? 'v1',
      parts.modelId ?? 'deterministic',
      ...(parts.extra ?? []),
    ]);
    return `${featureClean}:${digest}`;
  }

  getCached<T>(
    cacheKey: string,
    options: { l1TtlMs?: number; l2TtlMs?: number } = {},
  ): { hit: boolean; value?: T; tier?: 'L1' | 'L2' } {
    const fromL1 = this.l1.get(cacheKey);
    if (fromL1 !== undefined) {
      this.l1Hits += 1;
      return { hit: true, value: fromL1 as T, tier: 'L1' };
    }

    const now = this.nowFn();
    const fromL2 = getFeatureCacheEntry(cacheKey, now);
    if (!fromL2) {
      return { hit: false };
    }

    if (
      options.l2TtlMs !== undefined &&
      Number.isFinite(options.l2TtlMs) &&
      now - fromL2.createdAt >= options.l2TtlMs
    ) {
      deleteFeatureCacheEntry(cacheKey);
      return { hit: false };
    }

    try {
      const parsed = JSON.parse(fromL2.payloadJson) as T;
      this.l1.set(cacheKey, parsed, options.l1TtlMs ?? this.l1TtlMs, fromL2.byteSize);
      this.l2Hits += 1;
      return { hit: true, value: parsed, tier: 'L2' };
    } catch {
      deleteFeatureCacheEntry(cacheKey);
      return { hit: false };
    }
  }

  setCached<T>(
    cacheKey: string,
    value: T,
    meta: { feature: string; contentHash: string; l1TtlMs?: number },
  ): number {
    const payloadJson = JSON.stringify(value);
    const byteSize =
      Buffer.byteLength(payloadJson, 'utf8') + Buffer.byteLength(cacheKey, 'utf8');
    this.l1.set(cacheKey, value, meta.l1TtlMs ?? this.l1TtlMs, byteSize);
    const cleanFeature = this.normalizeFeatureName(meta.feature);
    putFeatureCacheEntry({
      cacheKey,
      feature: cleanFeature,
      contentHash: meta.contentHash,
      payloadJson,
      byteSize,
      nowMs: this.nowFn(),
      maxBytes: this.l2MaxBytes,
    });
    return byteSize;
  }

  invalidate(cacheKey: string): boolean {
    this.generation += 1;
    this.inFlight.delete(cacheKey);
    const removedL1 = this.l1.delete(cacheKey);
    const removedL2 = deleteFeatureCacheEntry(cacheKey);
    return removedL1 || removedL2;
  }

  invalidateFeature(feature: string): number {
    const clean = this.normalizeFeatureName(feature);
    this.generation += 1;
    for (const key of Array.from(this.inFlight.keys())) {
      if (key.startsWith(`${clean}:`)) {
        this.inFlight.delete(key);
      }
    }
    this.l1.deleteByPrefix(`${clean}:`);
    return clearFeatureCache(clean);
  }

  clearL1(): void {
    this.l1.clear();
  }

  clear(): void {
    this.generation += 1;
    this.l1.clear();
    clearFeatureCache();

    const clearErr = new FeatureAbortError('Feature runtime cache cleared.');
    for (const slot of this.inFlight.values()) {
      slot.upstreamController.abort(clearErr);
      for (const waiter of Array.from(slot.waiters)) {
        if (waiter.settled) continue;
        waiter.settled = true;
        if (waiter.signal && waiter.onAbort) {
          waiter.signal.removeEventListener('abort', waiter.onAbort);
        }
        slot.waiters.delete(waiter);
        waiter.reject(clearErr);
      }
    }
    this.inFlight.clear();
  }

  pruneL2(maxBytes: number = this.l2MaxBytes) {
    return pruneFeatureCache(maxBytes);
  }

  private attachWaiter<T>(
    cacheKey: string,
    slot: InFlightComputation<T>,
    isLeader: boolean,
    signal?: AbortSignal,
  ): Promise<FeatureComputeResult<T>> {
    if (signal?.aborted) {
      return Promise.reject(new FeatureAbortError('Request aborted.'));
    }

    return new Promise<FeatureComputeResult<T>>((resolve, reject) => {
      const waiter: InFlightWaiter<T> = {
        resolve,
        reject,
        signal,
        isLeader,
        settled: false,
      };
      if (signal) {
        const onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          slot.waiters.delete(waiter);
          if (slot.waiters.size === 0) {
            if (this.inFlight.get(cacheKey) === (slot as InFlightComputation<unknown>)) {
              this.inFlight.delete(cacheKey);
            }
            slot.upstreamController.abort(
              new FeatureAbortError('All coalesced waiters aborted.'),
            );
          }
          reject(new FeatureAbortError('Request aborted.'));
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      slot.waiters.add(waiter);
    });
  }

  async getOrCompute<T>(
    options: FeatureComputeOptions<T>,
    computeFn: (ctx: BudgetContext) => Promise<T> | T,
  ): Promise<FeatureComputeResult<T>> {
    if (options.signal?.aborted) {
      throw new FeatureAbortError('Feature computation aborted before lookup.');
    }

    const cacheKey = this.buildCacheKey({
      feature: options.feature,
      contentHash: options.contentHash,
      version: options.version,
      modelId: options.modelId,
      extra: options.extraKeyParts,
    });

    if (!options.bypassCache) {
      const hitStart = performance.now();
      const heapNow = process.memoryUsage().heapUsed;
      const cached = this.getCached<T>(cacheKey, {
        l1TtlMs: options.l1TtlMs,
        l2TtlMs: options.l2TtlMs,
      });
      if (cached.hit && cached.tier) {
        this.lastHeapUsedBytes = heapNow;
        return {
          value: cached.value as T,
          cacheKey,
          source: cached.tier,
          telemetry: {
            durationMs: Math.max(0, performance.now() - hitStart),
            heapUsedBeforeBytes: heapNow,
            heapUsedAfterBytes: heapNow,
            heapDeltaBytes: 0,
            timedOut: false,
            aborted: false,
          },
        };
      }

      const existing = this.inFlight.get(cacheKey) as InFlightComputation<T> | undefined;
      if (existing) {
        this.coalesced += 1;
        return this.attachWaiter(cacheKey, existing, false, options.signal);
      }
    }

    this.misses += 1;
    const slotGeneration = this.generation;
    const upstreamController = new AbortController();
    const slot: InFlightComputation<T> = {
      upstreamController,
      waiters: new Set(),
    };

    const registerInFlight = !options.bypassCache;
    if (registerInFlight) {
      this.inFlight.set(cacheKey, slot as InFlightComputation<unknown>);
    }

    const waiterPromise = this.attachWaiter(cacheKey, slot, true, options.signal);
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    void runWithBudget(upstreamController.signal, timeoutMs, computeFn)
      .then(({ value, telemetry }) => {
        this.lastHeapUsedBytes = telemetry.heapUsedAfterBytes;
        if (telemetry.heapDeltaBytes > this.peakHeapDeltaBytes) {
          this.peakHeapDeltaBytes = telemetry.heapDeltaBytes;
        }

        try {
          const shouldStore =
            slotGeneration === this.generation &&
            (!registerInFlight || this.inFlight.get(cacheKey) === (slot as InFlightComputation<unknown>)) &&
            (options.shouldCache ? options.shouldCache(value) : true);
          if (shouldStore) {
            this.setCached(cacheKey, value, {
              feature: options.feature,
              contentHash: options.contentHash,
              l1TtlMs: options.l1TtlMs,
            });
          }
        } catch (cacheErr) {
          console.error('[featureRuntime] Cache write failed:', cacheErr);
        }

        if (registerInFlight && this.inFlight.get(cacheKey) === (slot as InFlightComputation<unknown>)) {
          this.inFlight.delete(cacheKey);
        }

        for (const waiter of Array.from(slot.waiters)) {
          if (waiter.settled) continue;
          waiter.settled = true;
          if (waiter.signal && waiter.onAbort) {
            waiter.signal.removeEventListener('abort', waiter.onAbort);
          }
          slot.waiters.delete(waiter);
          waiter.resolve({
            value,
            cacheKey,
            source: waiter.isLeader ? 'compute' : 'coalesced',
            telemetry,
          });
        }
      })
      .catch((err) => {
        if (registerInFlight && this.inFlight.get(cacheKey) === (slot as InFlightComputation<unknown>)) {
          this.inFlight.delete(cacheKey);
        }
        for (const waiter of Array.from(slot.waiters)) {
          if (waiter.settled) continue;
          waiter.settled = true;
          if (waiter.signal && waiter.onAbort) {
            waiter.signal.removeEventListener('abort', waiter.onAbort);
          }
          slot.waiters.delete(waiter);
          waiter.reject(err);
        }
      });

    return waiterPromise;
  }

  runWithBudget<T>(
    signal: AbortSignal | undefined,
    timeoutMs: number,
    fn: (ctx: BudgetContext) => Promise<T> | T,
  ): Promise<RunBudgetResult<T>> {
    return runWithBudget(signal, timeoutMs, fn);
  }

  mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    signal: AbortSignal | undefined,
    fn: (item: T, index: number, signal: AbortSignal) => Promise<R> | R,
  ): Promise<R[]> {
    return mapWithConcurrency(items, limit, signal, fn);
  }

  getL1Stats(): {
    namespace: string;
    l1Hits: number;
    l2Hits: number;
    misses: number;
    coalesced: number;
    evictions: number;
    l1Entries: number;
    l1BytesUsed: number;
    l1MaxBytes: number;
    l2MaxBytes: number;
    inFlight: number;
    lastHeapUsedBytes: number;
    peakHeapDeltaBytes: number;
  } {
    const l1Stats = this.l1.getStats();
    return {
      namespace: this.namespace,
      l1Hits: this.l1Hits,
      l2Hits: this.l2Hits,
      misses: this.misses,
      coalesced: this.coalesced,
      evictions: l1Stats.evictions,
      l1Entries: l1Stats.size,
      l1BytesUsed: l1Stats.bytesUsed,
      l1MaxBytes: this.l1MaxBytes,
      l2MaxBytes: this.l2MaxBytes,
      inFlight: this.inFlight.size,
      lastHeapUsedBytes: this.lastHeapUsedBytes || process.memoryUsage().heapUsed,
      peakHeapDeltaBytes: this.peakHeapDeltaBytes,
    };
  }

  getDetailedStats(): FeatureRuntimeStats {
    const l1Stats = this.l1.getStats();
    const l2Stats = getFeatureCacheStats();
    return {
      namespace: this.namespace,
      l1Hits: this.l1Hits,
      l2Hits: this.l2Hits,
      misses: this.misses,
      coalesced: this.coalesced,
      evictions: l1Stats.evictions,
      l1Entries: l1Stats.size,
      l1BytesUsed: l1Stats.bytesUsed,
      l1MaxBytes: this.l1MaxBytes,
      inFlight: this.inFlight.size,
      l2: l2Stats,
      l2MaxBytes: this.l2MaxBytes,
      lastHeapUsedBytes: this.lastHeapUsedBytes || process.memoryUsage().heapUsed,
      peakHeapDeltaBytes: this.peakHeapDeltaBytes,
    };
  }

  getStats(): UnifiedCacheNamespaceStats {
    const detailed = this.getDetailedStats();
    const hits = detailed.l1Hits + detailed.l2Hits;
    const total = hits + detailed.misses + detailed.coalesced;
    return {
      namespace: this.namespace,
      hits,
      l1Hits: detailed.l1Hits,
      l2Hits: detailed.l2Hits,
      misses: detailed.misses,
      coalesced: detailed.coalesced,
      staleServed: 0,
      evictions: detailed.evictions,
      negativeHits: 0,
      entries: detailed.l1Entries,
      diskEntries: detailed.l2.totalEntries,
      inFlight: detailed.inFlight,
      bytesUsed: detailed.l1BytesUsed,
      diskBytes: detailed.l2.totalBytes,
      hitRate: total > 0 ? (hits + detailed.coalesced) / total : 0,
    };
  }
}

export const featureRuntime = new FeatureRuntime({
  namespace: 'scholarly-features',
  l1MaxBytes: FEATURE_RUNTIME_L1_MAX_BYTES,
  l1TtlMs: FEATURE_RUNTIME_L1_TTL_MS,
  l2MaxBytes: DEFAULT_FEATURE_CACHE_MAX_BYTES,
  registerGlobally: true,
});
