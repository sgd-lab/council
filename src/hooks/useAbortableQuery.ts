import { useCallback, useEffect, useRef, useState } from 'react';
import { buildAuthHeaders } from '../council/apiAuth';

export const DEFAULT_QUERY_CACHE_MAX_ENTRIES = 50;
export const DEFAULT_QUERY_STALE_TIME_MS = 30_000;

export interface QueryCacheEntry<T = unknown> {
  data: T;
  fetchedAt: number;
}

/**
 * Bounded LRU in-memory cache for stale-while-revalidate client queries.
 * Strictly capped at `maxEntries` (default 50) to guarantee bounded client heap.
 */
export class BoundedQueryCache {
  private readonly store = new Map<string, QueryCacheEntry<unknown>>();
  private readonly maxEntries: number;
  private readonly nowFn: () => number;
  private evictions = 0;

  constructor(
    maxEntries: number = DEFAULT_QUERY_CACHE_MAX_ENTRIES,
    nowFn: () => number = () => Date.now(),
  ) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.nowFn = nowFn;
  }

  get<T>(key: string): QueryCacheEntry<T> | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    // Promote to most-recently-used
    this.store.delete(key);
    this.store.set(key, entry);
    return entry as QueryCacheEntry<T>;
  }

  set<T>(key: string, data: T): QueryCacheEntry<T> {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
        this.evictions += 1;
      }
    }
    const entry: QueryCacheEntry<T> = {
      data,
      fetchedAt: this.nowFn(),
    };
    this.store.set(key, entry);
    return entry;
  }

  isStale(key: string, staleTimeMs: number): boolean {
    const entry = this.store.get(key);
    if (!entry) return true;
    return this.nowFn() - entry.fetchedAt >= Math.max(0, staleTimeMs);
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }

  get capacity(): number {
    return this.maxEntries;
  }

  get evictionCount(): number {
    return this.evictions;
  }
}

export const defaultAbortableQueryCache = new BoundedQueryCache(DEFAULT_QUERY_CACHE_MAX_ENTRIES);

export function invalidateAbortableQueryCache(prefix?: string): number {
  if (!prefix) {
    const count = defaultAbortableQueryCache.size;
    defaultAbortableQueryCache.clear();
    return count;
  }
  return defaultAbortableQueryCache.invalidatePrefix(prefix);
}

export type AbortableQueryStatus = 'idle' | 'loading' | 'success' | 'error';

export interface UseAbortableQueryOptions<T> {
  /** Cache key. When `null` or `enabled === false`, the query stays idle. */
  key: string | null;
  /** Async fetcher receiving an `AbortSignal` that cancels on unmount/dependency change. */
  fetcher: (signal: AbortSignal) => Promise<T>;
  enabled?: boolean;
  /** Duration in ms before a cached entry triggers background SWR revalidation (default 30s). */
  staleTimeMs?: number;
  /** If true, always revalidate in background when cached data is stale (default true). */
  revalidateIfStale?: boolean;
  /** Optional custom bounded cache instance (defaults to shared 50-entry LRU cache). */
  cache?: BoundedQueryCache;
  /** Extra dependencies that trigger an abort + fresh fetch when changed. */
  deps?: readonly unknown[];
}

export interface UseAbortableQueryResult<T> {
  data: T | undefined;
  error: Error | null;
  status: AbortableQueryStatus;
  isLoading: boolean;
  isValidating: boolean;
  isStale: boolean;
  refetch: () => Promise<T | undefined>;
  abort: () => void;
  mutate: (updater: T | ((prev: T | undefined) => T)) => void;
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; code?: unknown };
  return candidate.name === 'AbortError' || candidate.code === 'ABORT_ERR';
}

function isSameOriginRequestUrl(url: string): boolean {
  if (typeof window === 'undefined') return url.startsWith('/');
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function createAbortableJsonFetcher<T>(
  url: string,
  init?: Omit<RequestInit, 'signal'>,
): (signal: AbortSignal) => Promise<T> {
  return async (signal: AbortSignal): Promise<T> => {
    const baseHeaders = {
      Accept: 'application/json',
      ...(init?.headers ?? {}),
    };
    const res = await fetch(url, {
      ...init,
      signal,
      headers: isSameOriginRequestUrl(url) ? buildAuthHeaders(baseHeaders) : baseHeaders,
    });
    if (!res.ok) {
      let msg = `Request failed with status ${res.status}`;
      try {
        const body = (await res.json()) as { error?: unknown };
        if (typeof body?.error === 'string' && body.error.trim()) {
          msg = body.error.trim();
        }
      } catch {
        // ignore JSON parse failure on error body
      }
      throw new Error(msg);
    }
    return (await res.json()) as T;
  };
}

/**
 * React hook for abort-safe, stale-while-revalidate client data fetching backed
 * by a bounded 50-entry LRU memory cache. Automatically aborts in-flight requests
 * on unmount, key change, or dependency changes.
 */
export function useAbortableQuery<T>(
  options: UseAbortableQueryOptions<T>,
): UseAbortableQueryResult<T> {
  const {
    key,
    fetcher,
    enabled = true,
    staleTimeMs = DEFAULT_QUERY_STALE_TIME_MS,
    revalidateIfStale = true,
    cache = defaultAbortableQueryCache,
    deps = [],
  } = options;

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const mountedRef = useRef(true);
  const controllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const initialEntry = key && enabled ? cache.get<T>(key) : undefined;
  const [data, setData] = useState<T | undefined>(() => initialEntry?.data);
  const [error, setError] = useState<Error | null>(null);
  const [status, setStatus] = useState<AbortableQueryStatus>(() =>
    initialEntry ? 'success' : key && enabled ? 'loading' : 'idle',
  );
  const [isValidating, setIsValidating] = useState(false);
  const [isStale, setIsStale] = useState<boolean>(() =>
    key && initialEntry ? cache.isStale(key, staleTimeMs) : false,
  );

  const abort = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
    if (mountedRef.current) {
      setIsValidating(false);
    }
  }, []);

  const executeFetch = useCallback(
    async (targetKey: string, hasCachedData: boolean): Promise<T | undefined> => {
      abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const seq = ++requestSeqRef.current;

      setIsValidating(true);
      if (!hasCachedData) {
        setStatus('loading');
      }
      setError(null);

      try {
        const fresh = await fetcherRef.current(controller.signal);
        if (!mountedRef.current || requestSeqRef.current !== seq || controller.signal.aborted) {
          return undefined;
        }
        cache.set(targetKey, fresh);
        setData(fresh);
        setError(null);
        setStatus('success');
        setIsStale(false);
        setIsValidating(false);
        return fresh;
      } catch (err) {
        if (
          !mountedRef.current ||
          requestSeqRef.current !== seq ||
          controller.signal.aborted ||
          isAbortLikeError(err)
        ) {
          return undefined;
        }
        const normalized = err instanceof Error ? err : new Error(String(err));
        setError(normalized);
        if (!hasCachedData) {
          setStatus('error');
        }
        setIsValidating(false);
        return undefined;
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
        }
        if (mountedRef.current && requestSeqRef.current === seq) {
          setIsValidating(false);
        }
      }
    },
    [abort, cache],
  );

  const depsSignature = deps.map((d) => {
    if (d === null || d === undefined) return String(d);
    if (typeof d === 'string' || typeof d === 'number' || typeof d === 'boolean') return String(d);
    try {
      return JSON.stringify(d);
    } catch {
      return String(d);
    }
  }).join('\u001f');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abort();
    };
  }, [abort]);

  useEffect(() => {
    if (!key || !enabled) {
      abort();
      setIsValidating(false);
      if (!key) {
        setData(undefined);
        setError(null);
        setStatus('idle');
        setIsStale(false);
      }
      return;
    }

    const cached = cache.get<T>(key);
    if (cached) {
      const stale = cache.isStale(key, staleTimeMs);
      setData(cached.data);
      setError(null);
      setStatus('success');
      setIsStale(stale);
      if (stale && revalidateIfStale) {
        void executeFetch(key, true);
      } else {
        setIsValidating(false);
      }
      return () => {
        abort();
      };
    }

    setData(undefined);
    setIsStale(false);
    void executeFetch(key, false);

    return () => {
      abort();
    };
  }, [key, enabled, staleTimeMs, revalidateIfStale, cache, depsSignature, executeFetch, abort]);

  const refetch = useCallback(async (): Promise<T | undefined> => {
    if (!key || !enabled) return undefined;
    const hasCached = cache.get<T>(key) !== undefined;
    return executeFetch(key, hasCached);
  }, [key, enabled, cache, executeFetch]);

  const mutate = useCallback(
    (updater: T | ((prev: T | undefined) => T)) => {
      let nextValue: T | undefined;
      let hasNext = false;
      setData((prev) => {
        const next =
          typeof updater === 'function'
            ? (updater as (p: T | undefined) => T)(prev)
            : updater;
        nextValue = next;
        hasNext = true;
        return next;
      });
      if (key && hasNext) {
        cache.set(key, nextValue as T);
      }
      setStatus('success');
      setError(null);
      setIsStale(false);
    },
    [key, cache],
  );

  return {
    data,
    error,
    status,
    isLoading: status === 'loading' && data === undefined,
    isValidating,
    isStale,
    refetch,
    abort,
    mutate,
  };
}
