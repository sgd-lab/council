import fs from 'node:fs';
import path from 'node:path';
import {
  atomicWriteFile,
  getWorkspacesRoot,
  resolveSafeChildPath,
} from '../workspaceStore';

export interface TwoTierCacheOptions {
  namespace: string;
  maxEntries?: number;
  maxBytes?: number;
  defaultTtlMs?: number;
  defaultSwrMs?: number;
  negativeTtlMs?: number;
  persistToDisk?: boolean;
  diskDir?: string;
  maxDiskEntries?: number;
  maxDiskBytes?: number;
  flushDebounceMs?: number;
  registerGlobally?: boolean;
  nowFn?: () => number;
}

export interface CacheEntryRecord<T> {
  key: string;
  value: T;
  createdAt: number;
  expiresAt: number;
  staleUntil: number;
  isNegative: boolean;
  bytes: number;
}

export interface CacheSetOptions {
  ttlMs?: number;
  swrMs?: number;
  isNegative?: boolean;
  negativeTtlMs?: number;
}

export interface CacheLookupResult<T> {
  hit: boolean;
  value?: T;
  tier?: 'L1' | 'L2';
  stale: boolean;
  isNegative: boolean;
  entry?: CacheEntryRecord<T>;
}

export interface SingleflightOptions<T> {
  signal?: AbortSignal;
  bypassCache?: boolean;
  ttlMs?: number;
  swrMs?: number;
  negativeTtlMs?: number;
  shouldCache?: (value: T) => boolean;
  isNegativeValue?: (value: T) => boolean;
}

export interface SingleflightResult<T> {
  value: T;
  source: 'L1' | 'L2' | 'coalesced' | 'upstream' | 'stale';
  isNegative: boolean;
}

export interface UnifiedCacheNamespaceStats {
  namespace: string;
  hits: number;
  l1Hits: number;
  l2Hits: number;
  misses: number;
  coalesced: number;
  staleServed: number;
  evictions: number;
  negativeHits: number;
  entries: number;
  diskEntries: number;
  inFlight: number;
  bytesUsed: number;
  diskBytes: number;
  hitRate: number;
}

export interface UnifiedCacheLike {
  readonly namespace: string;
  getStats: () => UnifiedCacheNamespaceStats;
  clear: () => void;
}

interface SingleflightWaiter<T> {
  resolve: (res: SingleflightResult<T>) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  isLeader: boolean;
  settled: boolean;
}

interface InFlightSlot<T> {
  upstreamController: AbortController;
  waiters: Set<SingleflightWaiter<T>>;
  backgroundOnly: boolean;
}

function createCacheAbortError(message = 'Cache request aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function sanitizeCacheNamespace(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!clean) {
    throw new Error(`Invalid cache namespace: "${raw}"`);
  }
  return clean;
}

function estimateSerializedBytes(key: string, value: unknown): number {
  try {
    const serialized = JSON.stringify(value);
    return Buffer.byteLength(key, 'utf8') + (serialized ? Buffer.byteLength(serialized, 'utf8') : 4) + 64;
  } catch {
    return Buffer.byteLength(key, 'utf8') + 256;
  }
}

export class UnifiedCacheRegistry {
  private readonly caches = new Map<string, UnifiedCacheLike>();

  register(cache: UnifiedCacheLike): void {
    this.caches.set(cache.namespace, cache);
  }

  unregister(namespace: string): void {
    this.caches.delete(namespace);
  }

  has(namespace: string): boolean {
    return this.caches.has(namespace);
  }

  listNamespaces(): string[] {
    return Array.from(this.caches.keys()).sort();
  }

  getStats(namespace?: string): UnifiedCacheNamespaceStats[] {
    if (namespace) {
      const target = this.caches.get(namespace);
      return target ? [target.getStats()] : [];
    }
    return this.listNamespaces()
      .map((ns) => this.caches.get(ns)?.getStats())
      .filter((s): s is UnifiedCacheNamespaceStats => Boolean(s));
  }

  clear(namespace?: string): string[] {
    if (namespace) {
      const target = this.caches.get(namespace);
      if (!target) return [];
      target.clear();
      return [namespace];
    }
    const cleared: string[] = [];
    for (const [ns, cache] of this.caches.entries()) {
      cache.clear();
      cleared.push(ns);
    }
    return cleared;
  }
}

export const unifiedCacheRegistry = new UnifiedCacheRegistry();

/**
 * Unified Two-Tier (L1 in-memory LRU + L2 atomic NDJSON disk) cache with:
 * - Bounded entry count and byte-size budget
 * - Per-entry TTL, Stale-While-Revalidate (SWR), and negative-entry caching
 * - Abort-aware singleflight request coalescing (cancelling 1 waiter never cancels others;
 *   cancelling ALL waiters immediately aborts the shared upstream AbortController)
 */
export class TwoTierCache<T> implements UnifiedCacheLike {
  readonly namespace: string;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly defaultTtlMs: number;
  private readonly defaultSwrMs: number;
  private readonly negativeTtlMs: number;
  private readonly persistToDisk: boolean;
  private readonly explicitDiskDir: string | null;
  private readonly maxDiskEntries: number;
  private readonly maxDiskBytes: number;
  private readonly flushDebounceMs: number;
  private readonly nowFn: () => number;

  private readonly l1 = new Map<string, CacheEntryRecord<T>>();
  private readonly l2 = new Map<string, CacheEntryRecord<T>>();
  private readonly inFlight = new Map<string, InFlightSlot<T>>();

  private l1BytesUsed = 0;
  private l2DiskBytes = 0;
  private diskHydrated = false;
  private generation = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  private hits = 0;
  private l1Hits = 0;
  private l2Hits = 0;
  private misses = 0;
  private coalesced = 0;
  private staleServed = 0;
  private evictions = 0;
  private negativeHits = 0;

  constructor(options: TwoTierCacheOptions) {
    this.namespace = sanitizeCacheNamespace(options.namespace);
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 500));
    this.maxBytes = Math.max(256, Math.floor(options.maxBytes ?? 32 * 1024 * 1024));
    this.defaultTtlMs = Math.max(1, Math.floor(options.defaultTtlMs ?? 6 * 60 * 60_000));
    this.defaultSwrMs = Math.max(0, Math.floor(options.defaultSwrMs ?? 0));
    this.negativeTtlMs = Math.max(1, Math.floor(options.negativeTtlMs ?? 60 * 60_000));
    this.persistToDisk = options.persistToDisk ?? true;
    this.explicitDiskDir = options.diskDir ? path.resolve(options.diskDir) : null;
    this.maxDiskEntries = Math.max(this.maxEntries, Math.floor(options.maxDiskEntries ?? this.maxEntries * 4));
    this.maxDiskBytes = Math.max(this.maxBytes, Math.floor(options.maxDiskBytes ?? Math.max(this.maxBytes * 4, 64 * 1024 * 1024)));
    this.flushDebounceMs = Math.max(0, Math.floor(options.flushDebounceMs ?? 0));
    this.nowFn = options.nowFn ?? (() => Date.now());

    if (options.registerGlobally !== false) {
      unifiedCacheRegistry.register(this);
    }
  }

  getDiskFilePath(): string {
    const baseDir = this.explicitDiskDir ?? path.join(getWorkspacesRoot(), '.cache');
    return resolveSafeChildPath(baseDir, `${this.namespace}.ndjson`);
  }

  private ensureDiskLoaded(): void {
    if (!this.persistToDisk || this.diskHydrated) return;
    this.diskHydrated = true;
    const filePath = this.getDiskFilePath();
    if (!fs.existsSync(filePath)) {
      this.l2DiskBytes = 0;
      return;
    }

    const now = this.nowFn();
    let corruptedLines = 0;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      this.l2DiskBytes = Buffer.byteLength(raw, 'utf8');
      const lines = raw.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as Partial<CacheEntryRecord<T>>;
          if (
            !parsed ||
            typeof parsed !== 'object' ||
            typeof parsed.key !== 'string' ||
            !parsed.key ||
            typeof parsed.expiresAt !== 'number' ||
            !Number.isFinite(parsed.expiresAt) ||
            !('value' in parsed)
          ) {
            corruptedLines += 1;
            continue;
          }
          const staleUntil =
            typeof parsed.staleUntil === 'number' && Number.isFinite(parsed.staleUntil)
              ? Math.max(parsed.expiresAt, parsed.staleUntil)
              : parsed.expiresAt;
          if (now >= staleUntil) {
            continue;
          }
          const bytes =
            typeof parsed.bytes === 'number' && Number.isFinite(parsed.bytes) && parsed.bytes > 0
              ? parsed.bytes
              : estimateSerializedBytes(parsed.key, parsed.value);
          this.l2.set(parsed.key, {
            key: parsed.key,
            value: parsed.value as T,
            createdAt:
              typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt)
                ? parsed.createdAt
                : now,
            expiresAt: parsed.expiresAt,
            staleUntil,
            isNegative: Boolean(parsed.isNegative),
            bytes,
          });
        } catch {
          corruptedLines += 1;
        }
      }
      const trimmed = this.trimL2ToLimit();
      if (corruptedLines > 0 || trimmed) {
        this.flushToDiskSync();
      }
    } catch {
      this.l2.clear();
      this.l2DiskBytes = 0;
    }
  }

  private trimL2ToLimit(): boolean {
    let totalBytes = 0;
    for (const entry of this.l2.values()) {
      totalBytes += entry.bytes;
    }
    let trimmed = false;
    while (this.l2.size > this.maxDiskEntries || (totalBytes > this.maxDiskBytes && this.l2.size > 1)) {
      const oldestKey = this.l2.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.l2.get(oldestKey);
      if (oldest) totalBytes -= oldest.bytes;
      this.l2.delete(oldestKey);
      trimmed = true;
    }
    this.l2DiskBytes = Math.max(0, totalBytes);
    return trimmed;
  }

  flushToDiskSync(): void {
    if (!this.persistToDisk) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const now = this.nowFn();
    const lines: string[] = [];
    for (const [key, entry] of this.l2.entries()) {
      if (now >= entry.staleUntil) {
        this.l2.delete(key);
        continue;
      }
      try {
        lines.push(JSON.stringify(entry));
      } catch {
        this.l2.delete(key);
      }
    }
    const payload = lines.length > 0 ? `${lines.join('\n')}\n` : '';
    try {
      const filePath = this.getDiskFilePath();
      atomicWriteFile(filePath, payload);
      this.l2DiskBytes = Buffer.byteLength(payload, 'utf8');
    } catch {
      // Disk persistence is best-effort; L1 remains fully operational.
    }
  }

  private scheduleDiskFlush(): void {
    if (!this.persistToDisk) return;
    if (this.flushDebounceMs <= 0) {
      this.flushToDiskSync();
      return;
    }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushToDiskSync();
    }, this.flushDebounceMs);
    this.flushTimer.unref?.();
  }

  private insertL1(entry: CacheEntryRecord<T>): void {
    const existing = this.l1.get(entry.key);
    if (existing) {
      this.l1BytesUsed = Math.max(0, this.l1BytesUsed - existing.bytes);
      this.l1.delete(entry.key);
    }

    if (entry.bytes > this.maxBytes) {
      // Entry exceeds the entire L1 byte budget; do not evict everything for an oversized item.
      return;
    }

    while (
      this.l1.size > 0 &&
      (this.l1.size >= this.maxEntries || this.l1BytesUsed + entry.bytes > this.maxBytes)
    ) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.l1.get(oldestKey);
      this.l1.delete(oldestKey);
      if (oldest) {
        this.l1BytesUsed = Math.max(0, this.l1BytesUsed - oldest.bytes);
      }
      this.evictions += 1;
    }

    this.l1.set(entry.key, entry);
    this.l1BytesUsed += entry.bytes;
  }

  private removeL1(key: string): void {
    const existing = this.l1.get(key);
    if (!existing) return;
    this.l1BytesUsed = Math.max(0, this.l1BytesUsed - existing.bytes);
    this.l1.delete(key);
  }

  peek(key: string): CacheLookupResult<T> {
    const now = this.nowFn();
    const fromL1 = this.l1.get(key);
    if (fromL1) {
      if (now < fromL1.expiresAt) {
        this.l1.delete(key);
        this.l1.set(key, fromL1);
        return {
          hit: true,
          value: fromL1.value,
          tier: 'L1',
          stale: false,
          isNegative: fromL1.isNegative,
          entry: fromL1,
        };
      }
      if (now < fromL1.staleUntil) {
        this.l1.delete(key);
        this.l1.set(key, fromL1);
        return {
          hit: true,
          value: fromL1.value,
          tier: 'L1',
          stale: true,
          isNegative: fromL1.isNegative,
          entry: fromL1,
        };
      }
      this.removeL1(key);
    }

    if (this.persistToDisk) {
      this.ensureDiskLoaded();
      const fromL2 = this.l2.get(key);
      if (fromL2) {
        if (now < fromL2.expiresAt) {
          this.l2.delete(key);
          this.l2.set(key, fromL2);
          this.insertL1(fromL2);
          return {
            hit: true,
            value: fromL2.value,
            tier: 'L2',
            stale: false,
            isNegative: fromL2.isNegative,
            entry: fromL2,
          };
        }
        if (now < fromL2.staleUntil) {
          this.l2.delete(key);
          this.l2.set(key, fromL2);
          this.insertL1(fromL2);
          return {
            hit: true,
            value: fromL2.value,
            tier: 'L2',
            stale: true,
            isNegative: fromL2.isNegative,
            entry: fromL2,
          };
        }
        this.l2.delete(key);
        this.scheduleDiskFlush();
      }
    }

    return { hit: false, stale: false, isNegative: false };
  }

  getWithMeta(key: string): CacheLookupResult<T> {
    const res = this.peek(key);
    if (res.hit) {
      this.hits += 1;
      if (res.tier === 'L1') this.l1Hits += 1;
      else if (res.tier === 'L2') this.l2Hits += 1;
      if (res.stale) this.staleServed += 1;
      if (res.isNegative) this.negativeHits += 1;
    }
    return res;
  }

  get(key: string): T | undefined {
    const res = this.getWithMeta(key);
    return res.hit ? res.value : undefined;
  }

  has(key: string): boolean {
    return this.peek(key).hit;
  }

  set(key: string, value: T, options: CacheSetOptions = {}): CacheEntryRecord<T> {
    const now = this.nowFn();
    const isNegative = Boolean(options.isNegative);
    const ttlMs = isNegative
      ? Math.max(1, Math.floor(options.negativeTtlMs ?? options.ttlMs ?? this.negativeTtlMs))
      : Math.max(1, Math.floor(options.ttlMs ?? this.defaultTtlMs));
    const swrMs = isNegative
      ? 0
      : Math.max(0, Math.floor(options.swrMs ?? this.defaultSwrMs));

    const entry: CacheEntryRecord<T> = {
      key,
      value,
      createdAt: now,
      expiresAt: now + ttlMs,
      staleUntil: now + ttlMs + swrMs,
      isNegative,
      bytes: estimateSerializedBytes(key, value),
    };

    this.insertL1(entry);

    if (this.persistToDisk && entry.bytes <= this.maxBytes) {
      this.ensureDiskLoaded();
      if (this.l2.has(key)) this.l2.delete(key);
      this.l2.set(key, entry);
      this.trimL2ToLimit();
      this.scheduleDiskFlush();
    } else if (this.persistToDisk) {
      this.ensureDiskLoaded();
      if (this.l2.delete(key)) {
        this.scheduleDiskFlush();
      }
    }

    return entry;
  }

  delete(key: string): boolean {
    this.generation += 1;
    let removed = false;
    const slot = this.inFlight.get(key);
    if (slot) {
      this.inFlight.delete(key);
      const deleteErr = createCacheAbortError('Cache entry deleted.');
      slot.upstreamController.abort(deleteErr);
      for (const waiter of Array.from(slot.waiters)) {
        if (waiter.settled) continue;
        waiter.settled = true;
        if (waiter.signal && waiter.onAbort) {
          waiter.signal.removeEventListener('abort', waiter.onAbort);
        }
        slot.waiters.delete(waiter);
        waiter.reject(deleteErr);
      }
      removed = true;
    }
    if (this.l1.has(key)) {
      this.removeL1(key);
      removed = true;
    }
    if (this.persistToDisk) {
      this.ensureDiskLoaded();
      if (this.l2.delete(key)) {
        removed = true;
        this.scheduleDiskFlush();
      }
    }
    return removed;
  }

  /** Clears only L1 memory without touching L2 disk (useful for verifying L2 reload persistence). */
  clearMemoryOnly(): void {
    this.l1.clear();
    this.l1BytesUsed = 0;
    this.l2.clear();
    this.diskHydrated = false;
  }

  clear(): void {
    this.generation += 1;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.l1.clear();
    this.l1BytesUsed = 0;
    this.l2.clear();
    this.l2DiskBytes = 0;
    this.diskHydrated = true;

    const clearErr = createCacheAbortError('Cache cleared.');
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

    if (this.persistToDisk) {
      try {
        const filePath = this.getDiskFilePath();
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch {
        // Ignore cleanup errors on already-removed files.
      }
    }
  }

  resetStats(): void {
    this.hits = 0;
    this.l1Hits = 0;
    this.l2Hits = 0;
    this.misses = 0;
    this.coalesced = 0;
    this.staleServed = 0;
    this.evictions = 0;
    this.negativeHits = 0;
  }

  private launchUpstreamSlot(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<T>,
    options: SingleflightOptions<T>,
    registerInFlight: boolean,
    backgroundOnly: boolean,
  ): InFlightSlot<T> {
    const slotGeneration = this.generation;
    const upstreamController = new AbortController();
    const slot: InFlightSlot<T> = {
      upstreamController,
      waiters: new Set(),
      backgroundOnly,
    };

    if (registerInFlight) {
      this.inFlight.set(key, slot);
    }

    Promise.resolve()
      .then(() => {
        if (upstreamController.signal.aborted) {
          const reason = upstreamController.signal.reason;
          const msg =
            reason instanceof Error
              ? reason.message
              : typeof reason === 'string' && reason.trim()
                ? reason
                : undefined;
          throw createCacheAbortError(msg);
        }
        return fetcher(upstreamController.signal);
      })
      .then(
        (value) => {
          const isNegative = options.isNegativeValue ? options.isNegativeValue(value) : false;
          const shouldStore =
            slotGeneration === this.generation &&
            (options.shouldCache ? options.shouldCache(value) : true);
          if (shouldStore) {
            this.set(key, value, {
              ttlMs: options.ttlMs,
              swrMs: options.swrMs,
              isNegative,
              negativeTtlMs: options.negativeTtlMs,
            });
          }
          if (registerInFlight && this.inFlight.get(key) === slot) {
            this.inFlight.delete(key);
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
              source: waiter.isLeader ? 'upstream' : 'coalesced',
              isNegative,
            });
          }
        },
        (err) => {
          if (registerInFlight && this.inFlight.get(key) === slot) {
            this.inFlight.delete(key);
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
        },
      );

    return slot;
  }

  private attachWaiter(
    key: string,
    slot: InFlightSlot<T>,
    isLeader: boolean,
    signal?: AbortSignal,
  ): Promise<SingleflightResult<T>> {
    if (signal?.aborted) {
      return Promise.reject(createCacheAbortError());
    }
    return new Promise<SingleflightResult<T>>((resolve, reject) => {
      const waiter: SingleflightWaiter<T> = {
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
          // Only abort the shared upstream fetch if NO active waiters remain and it is not a background SWR refresh.
          if (slot.waiters.size === 0 && !slot.backgroundOnly) {
            if (this.inFlight.get(key) === slot) {
              this.inFlight.delete(key);
            }
            slot.upstreamController.abort(createCacheAbortError('All singleflight waiters aborted.'));
          }
          reject(createCacheAbortError());
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      slot.waiters.add(waiter);
    });
  }

  async singleflight(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<T>,
    options: SingleflightOptions<T> = {},
  ): Promise<SingleflightResult<T>> {
    if (options.signal?.aborted) {
      throw createCacheAbortError();
    }

    if (!options.bypassCache) {
      const cached = this.getWithMeta(key);
      if (cached.hit && !cached.stale) {
        return {
          value: cached.value as T,
          source: cached.tier ?? 'L1',
          isNegative: cached.isNegative,
        };
      }
      if (cached.hit && cached.stale) {
        if (!this.inFlight.has(key)) {
          this.launchUpstreamSlot(key, fetcher, options, true, true);
        }
        return {
          value: cached.value as T,
          source: 'stale',
          isNegative: cached.isNegative,
        };
      }

      const existingSlot = this.inFlight.get(key);
      if (existingSlot) {
        this.coalesced += 1;
        return this.attachWaiter(key, existingSlot, false, options.signal);
      }
    }

    this.misses += 1;
    const registerInFlight = !options.bypassCache;
    const slot = this.launchUpstreamSlot(key, fetcher, options, registerInFlight, false);
    return this.attachWaiter(key, slot, true, options.signal);
  }

  getStats(): UnifiedCacheNamespaceStats {
    this.ensureDiskLoaded();
    const totalRequests = this.hits + this.misses + this.coalesced;
    return {
      namespace: this.namespace,
      hits: this.hits,
      l1Hits: this.l1Hits,
      l2Hits: this.l2Hits,
      misses: this.misses,
      coalesced: this.coalesced,
      staleServed: this.staleServed,
      evictions: this.evictions,
      negativeHits: this.negativeHits,
      entries: this.l1.size,
      diskEntries: this.persistToDisk ? this.l2.size : 0,
      inFlight: this.inFlight.size,
      bytesUsed: this.l1BytesUsed,
      diskBytes: this.persistToDisk ? this.l2DiskBytes : 0,
      hitRate: totalRequests > 0 ? (this.hits + this.coalesced) / totalRequests : 0,
    };
  }
}
