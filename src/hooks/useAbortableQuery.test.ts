import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BoundedQueryCache,
  DEFAULT_QUERY_CACHE_MAX_ENTRIES,
} from './useAbortableQuery';

test('BoundedQueryCache enforces 50-entry default LRU cap and promotes accessed entries', () => {
  assert.equal(DEFAULT_QUERY_CACHE_MAX_ENTRIES, 50);

  let now = 1_000;
  const cache = new BoundedQueryCache(3, () => now);

  cache.set('k1', 'v1');
  now += 10;
  cache.set('k2', 'v2');
  now += 10;
  cache.set('k3', 'v3');
  assert.equal(cache.size, 3);

  // Access k1 so k2 becomes least-recently used
  assert.equal(cache.get<string>('k1')?.data, 'v1');

  now += 10;
  cache.set('k4', 'v4');
  assert.equal(cache.size, 3);
  assert.equal(cache.evictionCount, 1);
  assert.equal(cache.get<string>('k2'), undefined);
  assert.equal(cache.get<string>('k1')?.data, 'v1');
  assert.equal(cache.get<string>('k3')?.data, 'v3');
  assert.equal(cache.get<string>('k4')?.data, 'v4');
});

test('BoundedQueryCache supports prefix invalidation and SWR staleness tracking', () => {
  let now = 5_000;
  const cache = new BoundedQueryCache(50, () => now);

  cache.set('projects:list', [{ id: 'p1' }]);
  cache.set('projects:p1', { id: 'p1', chapters: [] });
  cache.set('other:item', { ok: true });

  const entry = cache.get<{ ok: boolean }>('other:item');
  assert.ok(entry);
  assert.equal(entry.fetchedAt, 5_000);
  assert.equal(cache.isStale('other:item', 10_000), false);

  now += 12_000;
  assert.equal(cache.isStale('other:item', 10_000), true);

  const removed = cache.invalidatePrefix('projects:');
  assert.equal(removed, 2);
  assert.equal(cache.size, 1);
  assert.equal(cache.get('projects:list'), undefined);
  assert.ok(cache.get('other:item'));

  cache.clear();
  assert.equal(cache.size, 0);
});
