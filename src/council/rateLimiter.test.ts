import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderRateScheduler, parseRetryAfterMs } from './rateLimiter';

describe('ProviderRateScheduler', () => {
  it('enforces TinyFish 30 req/min rolling cap and spills over to parallel configured providers', () => {
    const scheduler = new ProviderRateScheduler({
      tinyfish: { rpm: 3, maxConcurrent: 4, windowMs: 60_000 },
      tavily: { rpm: 10, maxConcurrent: 4, windowMs: 60_000 },
    });

    const t0 = 1_700_000_000_000;
    // Exhaust TinyFish's 3-req window
    for (let i = 0; i < 3; i += 1) {
      assert.equal(scheduler.canDispatch('tinyfish', t0 + i * 100), true);
      scheduler.acquire('tinyfish', t0 + i * 100);
      scheduler.release('tinyfish');
    }

    // TinyFish is now capped in its 60s window
    assert.equal(scheduler.canDispatch('tinyfish', t0 + 1_000), false);
    assert.ok(scheduler.getWaitMs('tinyfish', t0 + 1_000) >= 58_000);

    // Parallel spillover immediately picks Tavily with 0 wait
    const next = scheduler.pickAvailableProvider(['tinyfish', 'tavily'], {
      preferred: 'tinyfish',
      nowMs: t0 + 1_000,
    });
    assert.equal(next, 'tavily');

    // After 60 seconds, TinyFish window resets and is reusable again
    assert.equal(scheduler.canDispatch('tinyfish', t0 + 60_001), true);
    assert.equal(scheduler.getWaitMs('tinyfish', t0 + 60_001), 0);
  });

  it('distributes parallel queries fairly across multiple configured providers', () => {
    const scheduler = new ProviderRateScheduler();
    const t0 = 1_700_000_000_000;
    const picked: string[] = [];

    for (let i = 0; i < 6; i += 1) {
      const p = scheduler.pickAvailableProvider(['tinyfish', 'tavily', 'perplexity'], {
        nowMs: t0,
      });
      assert.ok(p);
      scheduler.acquire(p, t0);
      picked.push(p);
    }

    // Every provider should receive 2 in-flight slots instead of piling onto one key
    assert.equal(picked.filter((p) => p === 'tinyfish').length, 2);
    assert.equal(picked.filter((p) => p === 'tavily').length, 2);
    assert.equal(picked.filter((p) => p === 'perplexity').length, 2);
  });

  it('computes single-provider 60s rolling-window reuse wait and handles 429 cooldowns', () => {
    const scheduler = new ProviderRateScheduler({
      tinyfish: { rpm: 30, maxConcurrent: 4, windowMs: 60_000 },
    });
    const t0 = 1_700_000_000_000;

    scheduler.markRateLimited('tinyfish', 45_000, t0);
    assert.equal(scheduler.canDispatch('tinyfish', t0 + 5_000), false);

    const waitInfo = scheduler.getEarliestWaitMs(['tinyfish'], t0 + 5_000);
    assert.equal(waitInfo.provider, 'tinyfish');
    assert.equal(waitInfo.waitMs, 40_000);

    // Once cooldown passes, TinyFish is immediately dispatchable again
    assert.equal(scheduler.canDispatch('tinyfish', t0 + 45_001), true);
  });

  it('parses Retry-After header seconds and dates safely', () => {
    assert.equal(parseRetryAfterMs('30'), 30_000);
    assert.equal(parseRetryAfterMs(null), 60_000);
    const future = new Date(1_700_000_020_000).toUTCString();
    assert.equal(parseRetryAfterMs(future, 1_700_000_000_000), 20_000);
  });
});
