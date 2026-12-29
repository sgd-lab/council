import { TwoTierCache } from './engine/unifiedCache';

export interface FastCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
  ttlMs?: number;
  nowFn?: () => number;
}

export interface FastCacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  evictions: number;
  size: number;
  bytesUsed: number;
  maxBytes: number | null;
  inFlight: number;
  hitRate: number;
}

export interface FastCacheFetchOptions<T> {
  bypassCache?: boolean;
  ttlMs?: number;
  shouldCache?: (value: T) => boolean;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  bytes: number;
}

function estimateFastCacheBytes(key: string, value: unknown): number {
  const keyBytes = Buffer.byteLength(key, 'utf8');
  if (typeof value === 'string') {
    return keyBytes + Buffer.byteLength(value, 'utf8') + 64;
  }
  if (Buffer.isBuffer(value)) {
    return keyBytes + value.byteLength + 64;
  }
  if (value instanceof Uint8Array) {
    return keyBytes + value.byteLength + 64;
  }
  try {
    const serialized = JSON.stringify(value);
    return keyBytes + (serialized ? Buffer.byteLength(serialized, 'utf8') : 4) + 64;
  } catch {
    return keyBytes + 256;
  }
}

export class FastCoalescingCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly maxEntries: number;
  private readonly maxBytes: number | null;
  private readonly defaultTtlMs: number;
  private readonly nowFn: () => number;
  private bytesUsed = 0;
  private hits = 0;
  private misses = 0;
  private coalesced = 0;
  private evictions = 0;
  private generation = 0;
  private keyGenerations = new Map<string, number>();
  private activeFetchCounts = new Map<string, number>();

  constructor(options: FastCacheOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 256));
    this.maxBytes =
      options.maxBytes !== undefined && Number.isFinite(options.maxBytes)
        ? Math.max(128, Math.floor(options.maxBytes))
        : null;
    this.defaultTtlMs = Math.max(1, Math.floor(options.ttlMs ?? 300_000));
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private removeEntry(key: string): boolean {
    const existing = this.store.get(key);
    if (!existing) return false;
    this.bytesUsed = Math.max(0, this.bytesUsed - existing.bytes);
    return this.store.delete(key);
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (this.nowFn() >= entry.expiresAt) {
      this.removeEntry(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  has(key: string): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    if (this.nowFn() >= entry.expiresAt) {
      this.removeEntry(key);
      return false;
    }
    return true;
  }

  set(key: string, value: T, ttlMs?: number, explicitBytes?: number): boolean {
    if (this.activeFetchCounts.has(key)) {
      this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
    }
    return this.setInternal(key, value, ttlMs, explicitBytes);
  }

  private setInternal(key: string, value: T, ttlMs?: number, explicitBytes?: number): boolean {
    const effectiveTtl = Math.max(1, Math.floor(ttlMs ?? this.defaultTtlMs));
    const entryBytes =
      explicitBytes !== undefined && Number.isFinite(explicitBytes) && explicitBytes >= 0
        ? Math.floor(explicitBytes)
        : estimateFastCacheBytes(key, value);

    if (this.store.has(key)) {
      this.removeEntry(key);
    }

    if (this.maxBytes !== null && entryBytes > this.maxBytes) {
      // Single item exceeds entire L1 byte budget; skip caching in L1 without wiping hot entries.
      return false;
    }

    while (
      this.store.size > 0 &&
      (this.store.size >= this.maxEntries ||
        (this.maxBytes !== null && this.bytesUsed + entryBytes > this.maxBytes))
    ) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.removeEntry(oldestKey);
      this.evictions += 1;
    }

    this.store.set(key, {
      value,
      expiresAt: this.nowFn() + effectiveTtl,
      bytes: entryBytes,
    });
    this.bytesUsed += entryBytes;
    return true;
  }

  delete(key: string): boolean {
    if (this.activeFetchCounts.has(key)) {
      this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
    }
    this.inFlight.delete(key);
    return this.removeEntry(key);
  }

  deleteByPrefix(prefix: string): number {
    for (const key of Array.from(this.activeFetchCounts.keys())) {
      if (key.startsWith(prefix)) {
        this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
      }
    }
    for (const key of Array.from(this.inFlight.keys())) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key);
      }
    }
    let removed = 0;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        if (this.removeEntry(key)) removed += 1;
      }
    }
    return removed;
  }

  async getOrFetch(
    key: string,
    fetcher: () => Promise<T>,
    options: FastCacheFetchOptions<T> = {},
  ): Promise<T> {
    if (!options.bypassCache) {
      const cached = this.get(key);
      if (cached !== undefined) {
        this.hits += 1;
        return cached;
      }
      const pending = this.inFlight.get(key);
      if (pending) {
        this.coalesced += 1;
        return pending;
      }
    }

    this.misses += 1;
    const gen = this.generation;
    const keyGen = this.keyGenerations.get(key) ?? 0;
    this.activeFetchCounts.set(key, (this.activeFetchCounts.get(key) ?? 0) + 1);
    const promise = (async () => {
      const value = await fetcher();
      if (
        gen === this.generation &&
        keyGen === (this.keyGenerations.get(key) ?? 0) &&
        (options.shouldCache ? options.shouldCache(value) : true)
      ) {
        if (options.bypassCache) {
          this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
        }
        this.setInternal(key, value, options.ttlMs);
      }
      return value;
    })();

    if (!options.bypassCache) {
      this.inFlight.set(key, promise);
    }

    try {
      return await promise;
    } finally {
      if (!options.bypassCache && this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
      const nextCount = (this.activeFetchCounts.get(key) ?? 1) - 1;
      if (nextCount <= 0) {
        this.activeFetchCounts.delete(key);
        this.keyGenerations.delete(key);
      } else {
        this.activeFetchCounts.set(key, nextCount);
      }
    }
  }

  clear(): void {
    this.generation += 1;
    this.keyGenerations.clear();
    this.store.clear();
    this.bytesUsed = 0;
    this.inFlight.clear();
  }

  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
    this.coalesced = 0;
    this.evictions = 0;
  }

  getStats(): FastCacheStats {
    const total = this.hits + this.misses + this.coalesced;
    return {
      hits: this.hits,
      misses: this.misses,
      coalesced: this.coalesced,
      evictions: this.evictions,
      size: this.store.size,
      bytesUsed: this.bytesUsed,
      maxBytes: this.maxBytes,
      inFlight: this.inFlight.size,
      hitRate: total > 0 ? (this.hits + this.coalesced) / total : 0,
    };
  }
}

export type FastCache<T> = FastCoalescingCache<T>;
export const FastCache = FastCoalescingCache;

export const academicSearchCache = new FastCoalescingCache<unknown>({
  maxEntries: 400,
  maxBytes: 16 * 1024 * 1024,
  ttlMs: 5 * 60_000,
});

export const metadataLookupCache = new FastCoalescingCache<unknown>({
  maxEntries: 800,
  maxBytes: 16 * 1024 * 1024,
  ttlMs: 15 * 60_000,
});

export const oaTextCache = new FastCoalescingCache<unknown>({
  maxEntries: 300,
  maxBytes: 32 * 1024 * 1024,
  ttlMs: 10 * 60_000,
});

export const ACADEMIC_METADATA_TTL_MS = 7 * 24 * 60 * 60_000;
export const ACADEMIC_METADATA_SWR_MS = 24 * 60 * 60_000;
export const ACADEMIC_NEGATIVE_TTL_MS = 60 * 60_000;
export const ACADEMIC_SEARCH_TTL_MS = 6 * 60 * 60_000;

export const academicMetadataDiskCache = new TwoTierCache<unknown>({
  namespace: 'academic-metadata',
  maxEntries: 1000,
  maxBytes: 16 * 1024 * 1024,
  defaultTtlMs: ACADEMIC_METADATA_TTL_MS,
  defaultSwrMs: ACADEMIC_METADATA_SWR_MS,
  negativeTtlMs: ACADEMIC_NEGATIVE_TTL_MS,
  persistToDisk: true,
  flushDebounceMs: 2_500,
  registerGlobally: true,
});

export const academicSearchDiskCache = new TwoTierCache<unknown>({
  namespace: 'academic-search',
  maxEntries: 500,
  maxBytes: 16 * 1024 * 1024,
  defaultTtlMs: ACADEMIC_SEARCH_TTL_MS,
  defaultSwrMs: 60 * 60_000,
  persistToDisk: true,
  flushDebounceMs: 2_500,
  registerGlobally: true,
});

export const oaFullTextDiskCache = new TwoTierCache<unknown>({
  namespace: 'oa-text',
  maxEntries: 250,
  maxBytes: 32 * 1024 * 1024,
  defaultTtlMs: ACADEMIC_METADATA_TTL_MS,
  defaultSwrMs: ACADEMIC_METADATA_SWR_MS,
  persistToDisk: true,
  flushDebounceMs: 2_500,
  registerGlobally: true,
});

export function clearAllFastCaches(): void {
  academicSearchCache.clear();
  metadataLookupCache.clear();
  oaTextCache.clear();
  academicMetadataDiskCache.clear();
  academicSearchDiskCache.clear();
  oaFullTextDiskCache.clear();
}
