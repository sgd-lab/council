import { TwoTierCache } from './engine/unifiedCache';

export interface FastCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
}

export interface FastCacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  evictions: number;
  size: number;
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
}

export class FastCoalescingCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private hits = 0;
  private misses = 0;
  private coalesced = 0;
  private evictions = 0;
  private generation = 0;

  constructor(options: FastCacheOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 256));
    this.defaultTtlMs = Math.max(1, Math.floor(options.ttlMs ?? 300_000));
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  has(key: string): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return false;
    }
    return true;
  }

  set(key: string, value: T, ttlMs?: number): void {
    const effectiveTtl = Math.max(1, Math.floor(ttlMs ?? this.defaultTtlMs));
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + effectiveTtl,
    });
  }

  delete(key: string): boolean {
    return this.store.delete(key);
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
    const promise = (async () => {
      const value = await fetcher();
      if (gen === this.generation && (options.shouldCache ? options.shouldCache(value) : true)) {
        this.set(key, value, options.ttlMs);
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
    }
  }

  clear(): void {
    this.generation += 1;
    this.store.clear();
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
      inFlight: this.inFlight.size,
      hitRate: total > 0 ? (this.hits + this.coalesced) / total : 0,
    };
  }
}

export const academicSearchCache = new FastCoalescingCache<unknown>({
  maxEntries: 400,
  ttlMs: 5 * 60_000,
});

export const metadataLookupCache = new FastCoalescingCache<unknown>({
  maxEntries: 800,
  ttlMs: 15 * 60_000,
});

export const oaTextCache = new FastCoalescingCache<unknown>({
  maxEntries: 300,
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
  registerGlobally: true,
});

export const academicSearchDiskCache = new TwoTierCache<unknown>({
  namespace: 'academic-search',
  maxEntries: 500,
  maxBytes: 16 * 1024 * 1024,
  defaultTtlMs: ACADEMIC_SEARCH_TTL_MS,
  defaultSwrMs: 60 * 60_000,
  persistToDisk: true,
  registerGlobally: true,
});

export const oaFullTextDiskCache = new TwoTierCache<unknown>({
  namespace: 'oa-text',
  maxEntries: 250,
  maxBytes: 32 * 1024 * 1024,
  defaultTtlMs: ACADEMIC_METADATA_TTL_MS,
  defaultSwrMs: ACADEMIC_METADATA_SWR_MS,
  persistToDisk: true,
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
