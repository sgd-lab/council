import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeProjectsDb,
  getFeatureCacheEntry,
  setProjectsDbPathForTests,
} from '../projectsDb';
import {
  computeStableHash,
  FeatureAbortError,
  FeatureRuntime,
  isAbortError,
  mapWithConcurrency,
  runWithBudget,
} from './featureRuntime';

async function withIsolatedDb<T>(fn: () => Promise<T>): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-feature-runtime-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  try {
    return await fn();
  } finally {
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('computeStableHash produces deterministic SHA-256 digests regardless of key ordering', () => {
  const h1 = computeStableHash(['feature-x', { b: 2, a: 1, nested: { y: true, x: [1, 2] } }]);
  const h2 = computeStableHash(['feature-x', { nested: { x: [1, 2], y: true }, a: 1, b: 2 }]);
  const h3 = computeStableHash(['feature-x', { nested: { x: [2, 1], y: true }, a: 1, b: 2 }]);

  assert.equal(h1.length, 64);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);

  // Handles circular structures gracefully without stack overflow
  const circular: Record<string, unknown> = { label: 'root' };
  circular.self = circular;
  const hCirc = computeStableHash([circular]);
  assert.equal(hCirc.length, 64);
});

test('FeatureRuntime two-tier L1/L2 cache hit, L1 rehydration from SQLite L2, and TTL expiration', async () => {
  await withIsolatedDb(async () => {
    let now = 10_000;
    const runtime = new FeatureRuntime({
      namespace: 'test-runtime-l1-l2',
      l1MaxBytes: 64 * 1024,
      l1TtlMs: 5_000,
      l2MaxBytes: 1024 * 1024,
      registerGlobally: false,
      nowFn: () => now,
    });

    let computeCount = 0;
    const contentHash = computeStableHash(['chapter-1-body']);

    // 1. Cold miss -> computes, writes L1 + L2
    const first = await runtime.getOrCompute(
      {
        feature: 'stylometry',
        contentHash,
        version: 'v1',
        modelId: 'gemini-2.5-flash',
      },
      async () => {
        computeCount += 1;
        return { readabilityGrade: 11.4, sentenceCount: 42 };
      },
    );
    assert.equal(first.source, 'compute');
    assert.equal(computeCount, 1);
    assert.deepEqual(first.value, { readabilityGrade: 11.4, sentenceCount: 42 });

    // 2. Warm L1 hit -> does not recompute
    const second = await runtime.getOrCompute(
      {
        feature: 'stylometry',
        contentHash,
        version: 'v1',
        modelId: 'gemini-2.5-flash',
      },
      async () => {
        computeCount += 1;
        return { readabilityGrade: 99, sentenceCount: 0 };
      },
    );
    assert.equal(second.source, 'L1');
    assert.equal(computeCount, 1);
    assert.deepEqual(second.value, { readabilityGrade: 11.4, sentenceCount: 42 });

    // 3. Advance clock past L1 TTL (5000ms) -> L1 expires, L2 SQLite serves hit & rehydrates L1
    now += 6_000;
    const third = await runtime.getOrCompute(
      {
        feature: 'stylometry',
        contentHash,
        version: 'v1',
        modelId: 'gemini-2.5-flash',
      },
      async () => {
        computeCount += 1;
        return { readabilityGrade: 0, sentenceCount: 0 };
      },
    );
    assert.equal(third.source, 'L2');
    assert.equal(computeCount, 1);
    assert.deepEqual(third.value, { readabilityGrade: 11.4, sentenceCount: 42 });

    // 4. Subsequent read hits rehydrated L1
    const fourth = await runtime.getOrCompute(
      {
        feature: 'stylometry',
        contentHash,
        version: 'v1',
        modelId: 'gemini-2.5-flash',
      },
      async () => {
        computeCount += 1;
        return { readabilityGrade: 0, sentenceCount: 0 };
      },
    );
    assert.equal(fourth.source, 'L1');
    assert.equal(computeCount, 1);

    const stats = runtime.getDetailedStats();
    assert.equal(stats.l1Hits, 2);
    assert.equal(stats.l2Hits, 1);
    assert.equal(stats.misses, 1);
    assert.equal(stats.l2.totalEntries, 1);
  });
});

test('FeatureRuntime enforces L1 and L2 LRU byte eviction budgets', async () => {
  await withIsolatedDb(async () => {
    let now = 1_000;
    const runtime = new FeatureRuntime({
      namespace: 'test-runtime-eviction',
      l1MaxBytes: 1_024,
      l1TtlMs: 60_000,
      l2MaxBytes: 1_200,
      registerGlobally: false,
      nowFn: () => {
        now += 100;
        return now;
      },
    });

    const keys: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await runtime.getOrCompute(
        {
          feature: 'diff_index',
          contentHash: `hash-${i}`,
        },
        async () => ({ blob: String(i).repeat(450) }),
      );
      keys.push(res.cacheKey);
    }

    const stats = runtime.getDetailedStats();
    assert.ok(stats.l1BytesUsed <= 1_024, `L1 bytes ${stats.l1BytesUsed} exceeded 1024`);
    assert.ok(stats.evictions >= 1);
    assert.ok(stats.l2.totalBytes <= 1_200, `L2 bytes ${stats.l2.totalBytes} exceeded 1200`);

    // Oldest entry must have been evicted from L2 while newest remains
    assert.equal(getFeatureCacheEntry(keys[0], now + 10), null);
    assert.ok(getFeatureCacheEntry(keys[3], now + 10));
  });
});

test('FeatureRuntime coalesces concurrent callers and supports partial and full AbortSignal cancellation', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({
      namespace: 'test-runtime-coalesce',
      registerGlobally: false,
    });
    let computeRuns = 0;
    let innerAborted = false;

    const ac1 = new AbortController();
    const ac2 = new AbortController();

    const p1 = runtime.getOrCompute(
      {
        feature: 'slow_op',
        contentHash: 'same-key',
        signal: ac1.signal,
      },
      async (ctx) => {
        computeRuns += 1;
        return new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => resolve('shared-result'), 80);
          ctx.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              innerAborted = true;
              reject(new FeatureAbortError('inner aborted'));
            },
            { once: true },
          );
        });
      },
    );

    const p2 = runtime.getOrCompute(
      {
        feature: 'slow_op',
        contentHash: 'same-key',
        signal: ac2.signal,
      },
      async () => {
        computeRuns += 1;
        return 'should-not-run';
      },
    );

    // Abort only waiter 1 -> waiter 1 rejects, waiter 2 still completes, inner compute NOT aborted
    ac1.abort();
    await assert.rejects(p1, (err: unknown) => isAbortError(err));
    const res2 = await p2;
    assert.equal(res2.value, 'shared-result');
    assert.equal(res2.source, 'coalesced');
    assert.equal(computeRuns, 1);
    assert.equal(innerAborted, false);

    // Now abort ALL waiters on a fresh key -> inner signal MUST abort
    const ac3 = new AbortController();
    const p3 = runtime.getOrCompute(
      {
        feature: 'slow_op',
        contentHash: 'abort-all-key',
        signal: ac3.signal,
      },
      async (ctx) =>
        new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => resolve('never'), 500);
          ctx.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              innerAborted = true;
              reject(new FeatureAbortError('aborted all'));
            },
            { once: true },
          );
        }),
    );

    setTimeout(() => ac3.abort(), 15);
    await assert.rejects(p3, (err: unknown) => isAbortError(err));
    assert.equal(innerAborted, true);
  });
});

test('runWithBudget returns heap telemetry and enforces timeout and external AbortSignal', async () => {
  const ok = await runWithBudget(undefined, 1_000, async (ctx) => {
    assert.equal(ctx.signal.aborted, false);
    assert.ok(ctx.heapUsedBytes() > 0);
    return 42;
  });
  assert.equal(ok.value, 42);
  assert.ok(ok.telemetry.durationMs >= 0);
  assert.ok(ok.telemetry.heapUsedBeforeBytes > 0);
  assert.ok(ok.telemetry.heapUsedAfterBytes > 0);
  assert.equal(
    ok.telemetry.heapDeltaBytes,
    ok.telemetry.heapUsedAfterBytes - ok.telemetry.heapUsedBeforeBytes,
  );

  // Timeout triggers FeatureAbortError(timedOut = true)
  await assert.rejects(
    () =>
      runWithBudget(undefined, 25, async (ctx) => {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 500);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(ctx.signal.reason);
          });
        });
      }),
    (err: unknown) => err instanceof FeatureAbortError && err.timedOut === true,
  );

  // External abort triggers FeatureAbortError(timedOut = false)
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => runWithBudget(ac.signal, 1_000, async () => 'nope'),
    (err: unknown) => err instanceof FeatureAbortError && err.timedOut === false,
  );
});

test('mapWithConcurrency preserves ordering, bounds active concurrency, and supports AbortSignal', async () => {
  const items = [1, 2, 3, 4, 5, 6, 7, 8];
  let active = 0;
  let peak = 0;

  const doubled = await mapWithConcurrency(items, 3, undefined, async (item) => {
    active += 1;
    if (active > peak) peak = active;
    await new Promise((r) => setTimeout(r, (9 - item) * 4));
    active -= 1;
    return item * 2;
  });

  assert.deepEqual(doubled, [2, 4, 6, 8, 10, 12, 14, 16]);
  assert.ok(peak <= 3, `Peak concurrency ${peak} exceeded limit 3`);
  assert.ok(peak >= 2, `Expected concurrent execution, got peak ${peak}`);

  // Cancellation stops remaining work
  const ac = new AbortController();
  let started = 0;
  await assert.rejects(
    () =>
      mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, ac.signal, async (n, _idx, sig) => {
        started += 1;
        if (n === 2) ac.abort();
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 40);
          sig.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              reject(new FeatureAbortError('cancelled'));
            },
            { once: true },
          );
        });
        return n;
      }),
    (err: unknown) => isAbortError(err),
  );
  assert.ok(started < 6, `Expected remaining items to be skipped on abort, started=${started}`);
});
