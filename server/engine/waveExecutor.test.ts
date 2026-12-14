import test from 'node:test';
import assert from 'node:assert/strict';
import { executeBoundedWaves, type WaveCheckpoint } from './waveExecutor';

interface MockAgentItem {
  id: string;
  model: string;
  fallbackModels: string[];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('executeBoundedWaves enforces strict concurrency bound across many waves', async () => {
  const items: MockAgentItem[] = Array.from({ length: 30 }, (_, i) => ({
    id: `agent-${i + 1}`,
    model: 'gemini-4-hydrogen',
    fallbackModels: ['gemini-4-neon'],
  }));

  let active = 0;
  let peak = 0;
  const checkpoints: WaveCheckpoint<string>[] = [];

  const summary = await executeBoundedWaves({
    items,
    concurrency: 5,
    getItemId: (item) => item.id,
    getInitialModel: (item) => item.model,
    getFallbackModels: (item) => item.fallbackModels,
    execute: async (ctx) => {
      active += 1;
      if (active > peak) peak = active;
      await delay(5);
      active -= 1;
      return `ok:${ctx.id}:${ctx.model}`;
    },
    onWaveComplete: (cp) => {
      checkpoints.push(cp);
    },
  });

  assert.equal(summary.totalItems, 30);
  assert.equal(summary.completed.length, 30);
  assert.equal(summary.failed.length, 0);
  assert.equal(summary.aborted.length, 0);
  assert.equal(summary.totalWaves, 6);
  assert.ok(peak <= 5);
  assert.ok(summary.maxObservedConcurrency <= 5);
  assert.equal(checkpoints.length, 6);
  assert.equal(checkpoints[checkpoints.length - 1].completedCount, 30);
});

test('executeBoundedWaves recovers from 429/500 errors using retries, adaptive slowdown, and model fallback', async () => {
  const items: MockAgentItem[] = Array.from({ length: 12 }, (_, i) => ({
    id: `agent-${i + 1}`,
    model: 'primary-model',
    fallbackModels: ['fallback-a', 'fallback-b'],
  }));

  const fallbackEvents: Array<{ id: string; failedModel: string; nextModel: string; isRateLimit: boolean }> = [];
  const effectiveConcurrencies: number[] = [];

  const summary = await executeBoundedWaves({
    items,
    concurrency: 6,
    minConcurrency: 2,
    maxRetries: 2,
    baseBackoffMs: 2,
    maxBackoffMs: 10,
    jitterRatio: 0,
    getItemId: (item) => item.id,
    getInitialModel: (item) => item.model,
    getFallbackModels: (item) => item.fallbackModels,
    onRetryWithFallback: (info) => {
      fallbackEvents.push({
        id: info.id,
        failedModel: info.failedModel,
        nextModel: info.nextModel,
        isRateLimit: info.isRateLimit,
      });
    },
    onWaveComplete: (cp) => {
      effectiveConcurrencies.push(cp.effectiveConcurrency);
    },
    execute: async (ctx) => {
      if (ctx.index % 3 === 0 && ctx.attempt === 1) {
        const err = Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429 });
        throw err;
      }
      if (ctx.index % 3 === 1 && ctx.attempt <= 2) {
        const err = Object.assign(new Error('HTTP 503 Service Unavailable'), { status: 503 });
        throw err;
      }
      return `${ctx.id}@${ctx.model}`;
    },
  });

  assert.equal(summary.completed.length, 12);
  assert.equal(summary.failed.length, 0);
  assert.ok(summary.rateLimitHits >= 4);
  assert.ok(effectiveConcurrencies.some((c) => c < 6));

  const rateLimitedOutcome = summary.outcomes[0];
  assert.equal(rateLimitedOutcome.status, 'completed');
  assert.equal(rateLimitedOutcome.attempts, 2);
  assert.equal(rateLimitedOutcome.modelUsed, 'fallback-a');

  const serverErrOutcome = summary.outcomes[1];
  assert.equal(serverErrOutcome.status, 'completed');
  assert.equal(serverErrOutcome.attempts, 3);
  assert.equal(serverErrOutcome.modelUsed, 'fallback-b');

  assert.ok(fallbackEvents.some((e) => e.isRateLimit && e.nextModel === 'fallback-a'));
  assert.ok(fallbackEvents.some((e) => !e.isRateLimit && e.nextModel === 'fallback-b'));
});

test('executeBoundedWaves isolates timeouts and fatal task failures without crashing siblings', async () => {
  const items: MockAgentItem[] = [
    { id: 'fast-1', model: 'm1', fallbackModels: [] },
    { id: 'hang-2', model: 'm1', fallbackModels: [] },
    { id: 'fatal-3', model: 'm1', fallbackModels: [] },
    { id: 'fast-4', model: 'm1', fallbackModels: [] },
  ];

  const summary = await executeBoundedWaves({
    items,
    concurrency: 4,
    timeoutMs: 30,
    maxRetries: 1,
    baseBackoffMs: 1,
    jitterRatio: 0,
    getItemId: (item) => item.id,
    getInitialModel: (item) => item.model,
    getFallbackModels: (item) => item.fallbackModels,
    execute: async (ctx) => {
      if (ctx.id === 'hang-2') {
        await delay(200);
        return 'never';
      }
      if (ctx.id === 'fatal-3') {
        throw new Error('Invalid prompt schema (400)');
      }
      await delay(5);
      return `done:${ctx.id}`;
    },
  });

  assert.equal(summary.completed.length, 2);
  assert.equal(summary.failed.length, 2);
  assert.equal(summary.outcomes[0].status, 'completed');
  assert.equal(summary.outcomes[0].value, 'done:fast-1');
  assert.equal(summary.outcomes[1].status, 'failed');
  assert.match(summary.outcomes[1].error ?? '', /timed out/i);
  assert.equal(summary.outcomes[1].attempts, 2);
  assert.equal(summary.outcomes[2].status, 'failed');
  assert.equal(summary.outcomes[2].attempts, 1);
  assert.equal(summary.outcomes[3].status, 'completed');
  assert.equal(summary.outcomes[3].value, 'done:fast-4');
});

test('executeBoundedWaves supports lossless checkpoint resume skipping via completedIds and AbortSignal', async () => {
  const items: MockAgentItem[] = Array.from({ length: 10 }, (_, i) => ({
    id: `task-${i + 1}`,
    model: 'gemini-4-hydrogen',
    fallbackModels: [],
  }));

  const controller = new AbortController();
  const completedIds = new Set<string>();
  const previousResults = new Map<string, string>();
  const executedFirstRun: string[] = [];

  const firstRun = await executeBoundedWaves({
    items,
    concurrency: 3,
    signal: controller.signal,
    getItemId: (item) => item.id,
    getInitialModel: (item) => item.model,
    execute: async (ctx) => {
      executedFirstRun.push(ctx.id);
      await delay(3);
      return `result-${ctx.id}`;
    },
    onWaveComplete: (cp) => {
      for (const outcome of cp.waveOutcomes) {
        if (outcome.status === 'completed' && outcome.value !== undefined) {
          completedIds.add(outcome.id);
          previousResults.set(outcome.id, outcome.value);
        }
      }
      if (cp.waveIndex === 1) {
        controller.abort();
      }
    },
  });

  assert.equal(firstRun.abortedEarly, true);
  assert.equal(firstRun.completed.length, 6);
  assert.equal(firstRun.aborted.length, 4);
  assert.equal(executedFirstRun.length, 6);

  const executedSecondRun: string[] = [];
  const secondRun = await executeBoundedWaves({
    items,
    concurrency: 3,
    completedIds,
    previousResults,
    getItemId: (item) => item.id,
    getInitialModel: (item) => item.model,
    execute: async (ctx) => {
      executedSecondRun.push(ctx.id);
      return `result-${ctx.id}`;
    },
  });

  assert.equal(secondRun.abortedEarly, false);
  assert.equal(secondRun.skipped.length, 6);
  assert.equal(secondRun.completed.length, 4);
  assert.equal(executedSecondRun.length, 4);
  assert.deepEqual(executedSecondRun, ['task-7', 'task-8', 'task-9', 'task-10']);
  assert.equal(secondRun.outcomes[0].status, 'skipped');
  assert.equal(secondRun.outcomes[0].value, 'result-task-1');
  assert.equal(secondRun.outcomes[9].status, 'completed');
  assert.equal(secondRun.outcomes[9].value, 'result-task-10');
});
