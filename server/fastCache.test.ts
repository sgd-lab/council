import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FastCoalescingCache,
  academicSearchCache,
  clearAllFastCaches,
  metadataLookupCache,
  oaTextCache,
} from './fastCache';

describe('FastCoalescingCache', () => {
  it('coalesces 20 concurrent in-flight requests into 1 upstream fetch', async () => {
    const cache = new FastCoalescingCache<string>({ maxEntries: 32, ttlMs: 10_000 });
    let upstreamCalls = 0;

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        cache.getOrFetch('doi:10.1000/test', async () => {
          upstreamCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return 'resolved-paper-payload';
        }),
      ),
    );

    assert.equal(upstreamCalls, 1);
    assert.equal(results.length, 20);
    for (const r of results) {
      assert.equal(r, 'resolved-paper-payload');
    }

    const stats = cache.getStats();
    assert.equal(stats.misses, 1);
    assert.equal(stats.coalesced, 19);
    assert.equal(stats.hits, 0);
    assert.equal(stats.inFlight, 0);
    assert.equal(stats.size, 1);
  });

  it('expires entries after ttlMs and refetches cleanly', async () => {
    const cache = new FastCoalescingCache<number>({ maxEntries: 16, ttlMs: 35 });
    let calls = 0;

    const first = await cache.getOrFetch('k1', async () => ++calls);
    const second = await cache.getOrFetch('k1', async () => ++calls);
    assert.equal(first, 1);
    assert.equal(second, 1);

    await new Promise((r) => setTimeout(r, 50));

    const third = await cache.getOrFetch('k1', async () => ++calls);
    assert.equal(third, 2);
    assert.equal(cache.getStats().hits, 1);
    assert.equal(cache.getStats().misses, 2);
  });

  it('evicts least-recently-used entries in O(1) when exceeding maxEntries', () => {
    const cache = new FastCoalescingCache<string>({ maxEntries: 3, ttlMs: 60_000 });
    cache.set('a', '1');
    cache.set('b', '2');
    cache.set('c', '3');

    assert.equal(cache.get('a'), '1');

    cache.set('d', '4');

    assert.equal(cache.has('b'), false);
    assert.equal(cache.get('a'), '1');
    assert.equal(cache.get('c'), '3');
    assert.equal(cache.get('d'), '4');
    assert.equal(cache.getStats().evictions, 1);
    assert.equal(cache.getStats().size, 3);
  });

  it('does not cache rejected errors and allows immediate retry', async () => {
    const cache = new FastCoalescingCache<string>({ maxEntries: 16, ttlMs: 60_000 });
    let attempts = 0;

    await assert.rejects(
      () =>
        cache.getOrFetch('flaky', async () => {
          attempts += 1;
          throw new Error('upstream 503');
        }),
      /upstream 503/,
    );

    assert.equal(cache.has('flaky'), false);
    assert.equal(cache.getStats().inFlight, 0);

    const recovered = await cache.getOrFetch('flaky', async () => {
      attempts += 1;
      return 'ok';
    });
    assert.equal(recovered, 'ok');
    assert.equal(attempts, 2);
  });

  it('respects bypassCache and shouldCache options', async () => {
    const cache = new FastCoalescingCache<string[]>({ maxEntries: 16, ttlMs: 60_000 });
    let calls = 0;

    const empty = await cache.getOrFetch(
      'q-empty',
      async () => {
        calls += 1;
        return [];
      },
      { shouldCache: (arr) => arr.length > 0 },
    );
    assert.deepEqual(empty, []);
    assert.equal(cache.has('q-empty'), false);

    const populated = await cache.getOrFetch(
      'q-empty',
      async () => {
        calls += 1;
        return ['paper-1'];
      },
      { shouldCache: (arr) => arr.length > 0 },
    );
    assert.deepEqual(populated, ['paper-1']);
    assert.equal(cache.has('q-empty'), true);

    const bypassed = await cache.getOrFetch(
      'q-empty',
      async () => {
        calls += 1;
        return ['paper-2'];
      },
      { bypassCache: true },
    );
    assert.deepEqual(bypassed, ['paper-2']);
    assert.equal(calls, 3);
  });

  it('delivers >100x speedup on cached lookups vs upstream fetches', async () => {
    const cache = new FastCoalescingCache<string>({ maxEntries: 64, ttlMs: 60_000 });

    const coldStart = performance.now();
    await cache.getOrFetch('hot-query', async () => {
      await new Promise((r) => setTimeout(r, 20));
      return 'cached-search-results';
    });
    const coldMs = performance.now() - coldStart;

    const warmIterations = 200;
    const warmStart = performance.now();
    for (let i = 0; i < warmIterations; i += 1) {
      const val = await cache.getOrFetch('hot-query', async () => 'unexpected');
      assert.equal(val, 'cached-search-results');
    }
    const warmAvgMs = (performance.now() - warmStart) / warmIterations;
    const speedup = coldMs / Math.max(warmAvgMs, 0.0001);

    assert.ok(warmAvgMs < 0.1, `Expected cached lookup < 0.1ms, got ${warmAvgMs.toFixed(4)}ms`);
    assert.ok(speedup > 100, `Expected >100x speedup, got ${speedup.toFixed(1)}x`);
  });

  it('exports shared caches that clear cleanly', () => {
    academicSearchCache.set('a', [1]);
    metadataLookupCache.set('m', { title: 't' });
    oaTextCache.set('o', { text: 'x' });
    assert.equal(academicSearchCache.has('a'), true);
    assert.equal(metadataLookupCache.has('m'), true);
    assert.equal(oaTextCache.has('o'), true);

    clearAllFastCaches();
    assert.equal(academicSearchCache.has('a'), false);
    assert.equal(metadataLookupCache.has('m'), false);
    assert.equal(oaTextCache.has('o'), false);
  });
});
