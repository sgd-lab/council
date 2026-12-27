import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BudgetExceededError,
  checkSessionBudgetOrThrow,
  clearSessionUsageCache,
  estimateCallCostUsd,
  getSessionUsageSummary,
  loadSessionUsageLedger,
  recordSessionLlmUsage,
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from './costLedger';

function withTempLedgerRoot(fn: (root: string) => void | Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-cost-test-'));
  setCostLedgerRootDirForTests(dir);
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      setCostLedgerRootDirForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('estimateCallCostUsd computes accurate pricing for cloud models, cached tokens, :free, and $0 local models', () => {
  // Local Ollama & LM Studio are always $0
  const ollama = estimateCallCostUsd({
    provider: 'ollama',
    model: 'ollama:llama3.3:70b',
    promptTokens: 50_000,
    completionTokens: 10_000,
  });
  assert.equal(ollama.estimatedCostUsd, 0);
  assert.equal(ollama.pricingSource, 'local_free');

  const lmstudio = estimateCallCostUsd({
    provider: 'lmstudio',
    model: 'lmstudio:qwen2.5-32b',
    promptTokens: 20_000,
    completionTokens: 5_000,
  });
  assert.equal(lmstudio.estimatedCostUsd, 0);
  assert.equal(lmstudio.pricingSource, 'local_free');

  // :free tagged OpenRouter/CrowLLM model is $0
  const freeOr = estimateCallCostUsd({
    provider: 'openrouter',
    model: 'openrouter:deepseek/deepseek-r1:free',
    promptTokens: 100_000,
    completionTokens: 20_000,
  });
  assert.equal(freeOr.estimatedCostUsd, 0);
  assert.equal(freeOr.pricingSource, 'table');

  // Anthropic Claude Sonnet 4.5 ($3/1M in, $15/1M out, $0.30/1M cached)
  // 1M prompt (500k cached + 500k uncached) + 100k completion = 0.5*3 + 0.5*0.3 + 0.1*15 = 1.5 + 0.15 + 1.5 = $3.15
  const claude = estimateCallCostUsd({
    provider: 'anthropic',
    model: 'anthropic:claude-sonnet-4-5',
    promptTokens: 1_000_000,
    cachedTokens: 500_000,
    completionTokens: 100_000,
  });
  assert.equal(claude.pricingSource, 'table');
  assert.equal(claude.estimatedCostUsd, 3.15);

  // OpenAI GPT-5 ($1.25/1M in, $10/1M out)
  // 200k prompt + 50k completion = 0.2*1.25 + 0.05*10 = 0.25 + 0.50 = $0.75
  const gpt5 = estimateCallCostUsd({
    provider: 'openai',
    model: 'openai:gpt-5',
    promptTokens: 200_000,
    completionTokens: 50_000,
  });
  assert.equal(gpt5.pricingSource, 'table');
  assert.equal(gpt5.estimatedCostUsd, 0.75);

  // Unknown custom cloud model uses conservative fallback pricing
  const unknown = estimateCallCostUsd({
    provider: 'custom',
    model: 'custom:proprietary-model-x',
    promptTokens: 1_000_000,
    completionTokens: 0,
  });
  assert.equal(unknown.pricingSource, 'unknown');
  assert.equal(unknown.estimatedCostUsd, 0.5);
});

test('costLedger persists per-session usage.json, aggregates buckets, and enforces hard budget caps', async () => {
  await withTempLedgerRoot((root) => {
    const cid = 'budget-test-session';

    // Set hard cap of $0.50
    const initial = setSessionBudgetCap(cid, 0.5);
    assert.equal(initial.budgetCapUsd, 0.5);
    assert.equal(initial.budgetExceeded, false);
    checkSessionBudgetOrThrow(cid); // should not throw

    // Call 1: OpenAI gpt-4o ($2.5/1M in, $10/1M out) -> 100k in ($0.25) + 10k out ($0.10) = $0.35
    const r1 = recordSessionLlmUsage({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      agentName: 'coordinator',
      stage: 'planning',
      usage: {
        promptTokens: 100_000,
        completionTokens: 10_000,
        cachedTokens: 0,
        totalTokens: 110_000,
      },
    });
    assert.equal(r1.record.estimatedCostUsd, 0.35);
    assert.equal(r1.summary.totalCostUsd, 0.35);
    assert.equal(r1.summary.budgetExceeded, false);
    assert.equal(r1.summary.budgetUsedFraction, 0.7);
    checkSessionBudgetOrThrow(cid); // still under $0.50

    // Call 2: Local Ollama call adds tokens at $0 cost -> still under cap
    const r2 = recordSessionLlmUsage({
      councilId: cid,
      provider: 'ollama',
      model: 'ollama:qwen3:14b',
      agentName: 'scout-1',
      stage: 'researching',
      promptChars: 4000,
      completionChars: 800,
    });
    assert.equal(r2.record.estimatedTokens, true);
    assert.equal(r2.record.estimatedCostUsd, 0);
    assert.equal(r2.summary.totalCostUsd, 0.35);
    assert.equal(r2.summary.byAgent['scout-1'].costUsd, 0);
    assert.equal(r2.summary.byAgent['coordinator'].costUsd, 0.35);

    // Call 3: Anthropic Claude Sonnet 4.5 ($3/1M in, $15/1M out) -> 50k in ($0.15) + 5k out ($0.075) = $0.225 -> total $0.575 >= $0.50
    const r3 = recordSessionLlmUsage({
      councilId: cid,
      provider: 'anthropic',
      model: 'anthropic:claude-sonnet-4-5',
      agentName: 'author-1',
      stage: 'synthesizing',
      usage: {
        promptTokens: 50_000,
        completionTokens: 5_000,
        cachedTokens: 0,
        totalTokens: 55_000,
      },
      truncated: true,
    });
    assert.equal(r3.summary.totalCostUsd, 0.575);
    assert.equal(r3.summary.budgetExceeded, true);
    assert.ok(r3.summary.budgetExceededAt);
    assert.equal(r3.summary.byProvider['anthropic'].calls, 1);

    // Next check MUST throw BudgetExceededError
    assert.throws(
      () => checkSessionBudgetOrThrow(cid),
      (err: unknown) =>
        err instanceof BudgetExceededError &&
        err.budgetCapUsd === 0.5 &&
        err.totalCostUsd === 0.575,
    );

    // Verify usage.json persisted cleanly on disk and reloads after cache clear
    const usageFile = path.join(root, cid, 'usage.json');
    assert.equal(fs.existsSync(usageFile), true);
    clearSessionUsageCache(cid);
    const reloaded = loadSessionUsageLedger(cid);
    assert.equal(reloaded.records.length, 3);
    assert.equal(reloaded.budgetCapUsd, 0.5);

    const summaryAfterReload = getSessionUsageSummary(cid);
    assert.equal(summaryAfterReload.totalCostUsd, 0.575);
    assert.equal(summaryAfterReload.budgetExceeded, true);

    // Raising or clearing cap unblocks execution
    const raised = setSessionBudgetCap(cid, 2.0);
    assert.equal(raised.budgetExceeded, false);
    checkSessionBudgetOrThrow(cid);

    const cleared = setSessionBudgetCap(cid, null);
    assert.equal(cleared.budgetCapUsd, null);
    assert.equal(cleared.budgetUsedFraction, null);
    checkSessionBudgetOrThrow(cid);
  });
});

test('costLedger tracks exact cumulative USD, tokens, and BudgetExceededError hard caps across 1,500 calls past 1,000-record truncation', async () => {
  await withTempLedgerRoot(() => {
    const cid = 'high-volume-1500-calls';
    const totalCallsToRun = 1500;
    const perCallPromptTokens = 400;
    const perCallCompletionTokens = 100;
    const expectedPerCallUsd = 0.002;
    const expectedTotalUsd = totalCallsToRun * expectedPerCallUsd;
    const hardCapUsd = 2.5;

    setSessionBudgetCap(cid, hardCapUsd);

    for (let i = 0; i < totalCallsToRun; i += 1) {
      recordSessionLlmUsage({
        councilId: cid,
        provider: 'openai',
        model: 'openai:gpt-4o',
        agentName: i % 2 === 0 ? 'scout-1' : 'author-1',
        stage: 'researching',
        usage: {
          promptTokens: perCallPromptTokens,
          completionTokens: perCallCompletionTokens,
          cachedTokens: 0,
          totalTokens: perCallPromptTokens + perCallCompletionTokens,
        },
      });
    }

    const liveSummary = getSessionUsageSummary(cid);
    assert.equal(liveSummary.totalCalls, totalCallsToRun);
    assert.equal(liveSummary.promptTokens, totalCallsToRun * perCallPromptTokens);
    assert.equal(liveSummary.completionTokens, totalCallsToRun * perCallCompletionTokens);
    assert.equal(
      liveSummary.totalTokens,
      totalCallsToRun * (perCallPromptTokens + perCallCompletionTokens),
    );
    assert.ok(Math.abs(liveSummary.totalCostUsd - expectedTotalUsd) < 0.001);
    assert.equal(liveSummary.budgetExceeded, true);
    assert.equal(liveSummary.recentRecords.length, 50);

    assert.throws(
      () => checkSessionBudgetOrThrow(cid),
      (err: unknown) =>
        err instanceof BudgetExceededError &&
        err.budgetCapUsd === hardCapUsd &&
        Math.abs(err.totalCostUsd - expectedTotalUsd) < 0.001,
    );

    clearSessionUsageCache(cid);
    const reloadedLedger = loadSessionUsageLedger(cid);
    assert.equal(reloadedLedger.records.length, 1000);

    const reloadedSummary = getSessionUsageSummary(cid);
    assert.equal(reloadedSummary.totalCalls, totalCallsToRun);
    assert.equal(reloadedSummary.promptTokens, totalCallsToRun * perCallPromptTokens);
    assert.equal(reloadedSummary.completionTokens, totalCallsToRun * perCallCompletionTokens);
    assert.ok(Math.abs(reloadedSummary.totalCostUsd - expectedTotalUsd) < 0.001);
    assert.equal(reloadedSummary.budgetExceeded, true);

    assert.throws(
      () => checkSessionBudgetOrThrow(cid),
      (err: unknown) =>
        err instanceof BudgetExceededError &&
        err.budgetCapUsd === hardCapUsd &&
        Math.abs(err.totalCostUsd - expectedTotalUsd) < 0.001,
    );
  });
});

test('costLedger idempotency key invariant: retried/replayed BYOK calls never double-count USD, tokens, or bucket totals', async () => {
  const { hasRecordedIdempotencyKey } = await import('./costLedger');
  await withTempLedgerRoot(() => {
    const cid = 'idempotency-invariant-session';
    const keyA = 'storm:run-1:rook:methodologist:abc123';
    const keyB = 'storm:run-1:bishop:synthesis:def456';

    assert.equal(hasRecordedIdempotencyKey(cid, keyA), false);

    // First recording of keyA: OpenAI gpt-4o (100k in = $0.25, 10k out = $0.10 -> $0.35)
    const first = recordSessionLlmUsage({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      agentName: 'rook-methodologist',
      stage: 'storm',
      idempotencyKey: keyA,
      usage: {
        promptTokens: 100_000,
        completionTokens: 10_000,
        cachedTokens: 20_000,
        totalTokens: 110_000,
      },
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.record.idempotencyKey, keyA);
    assert.equal(first.summary.totalCalls, 1);
    assert.equal(hasRecordedIdempotencyKey(cid, keyA), true);

    // Replay same keyA 5 times (even with different simulated retry token reports)
    for (let retry = 1; retry <= 5; retry += 1) {
      const replay = recordSessionLlmUsage({
        councilId: cid,
        provider: 'openai',
        model: 'openai:gpt-4o',
        agentName: 'rook-methodologist',
        stage: 'storm',
        idempotencyKey: keyA,
        usage: {
          promptTokens: 100_000 + retry * 5_000,
          completionTokens: 10_000 + retry * 1_000,
          cachedTokens: 0,
          totalTokens: 110_000 + retry * 6_000,
        },
      });
      assert.equal(replay.deduplicated, true);
      assert.equal(replay.record.id, first.record.id);
      assert.equal(replay.summary.totalCalls, 1);
      assert.equal(replay.summary.totalCostUsd, first.summary.totalCostUsd);
      assert.equal(replay.summary.promptTokens, 100_000);
      assert.equal(replay.summary.completionTokens, 10_000);
      assert.equal(replay.summary.cachedTokens, 20_000);
    }

    // Distinct keyB MUST still be counted normally
    const second = recordSessionLlmUsage({
      councilId: cid,
      provider: 'anthropic',
      model: 'anthropic:claude-opus-4-5',
      agentName: 'bishop-synthesis',
      stage: 'storm',
      idempotencyKey: keyB,
      usage: {
        promptTokens: 50_000,
        completionTokens: 5_000,
        cachedTokens: 10_000,
        totalTokens: 55_000,
      },
    });
    assert.equal(second.deduplicated, false);
    assert.equal(second.summary.totalCalls, 2);

    // Conservation invariant: bucket sums MUST equal summary totals
    const sumCost = (buckets: Record<string, { costUsd: number }>) =>
      Object.values(buckets).reduce((acc, b) => acc + b.costUsd, 0);
    const sumCalls = (buckets: Record<string, { calls: number }>) =>
      Object.values(buckets).reduce((acc, b) => acc + b.calls, 0);

    assert.equal(sumCalls(second.summary.byProvider), second.summary.totalCalls);
    assert.equal(sumCalls(second.summary.byModel), second.summary.totalCalls);
    assert.equal(sumCalls(second.summary.byAgent), second.summary.totalCalls);
    assert.equal(sumCalls(second.summary.byStage), second.summary.totalCalls);
    assert.ok(Math.abs(sumCost(second.summary.byProvider) - second.summary.totalCostUsd) < 1e-5);
    assert.ok(Math.abs(sumCost(second.summary.byModel) - second.summary.totalCostUsd) < 1e-5);
    assert.ok(Math.abs(sumCost(second.summary.byAgent) - second.summary.totalCostUsd) < 1e-5);
    assert.ok(Math.abs(sumCost(second.summary.byStage) - second.summary.totalCostUsd) < 1e-5);

    // Reload from disk and verify idempotency key is still enforced
    clearSessionUsageCache(cid);
    assert.equal(hasRecordedIdempotencyKey(cid, keyA), true);
    const afterReloadReplay = recordSessionLlmUsage({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      agentName: 'rook-methodologist',
      stage: 'storm',
      idempotencyKey: keyA,
      usage: {
        promptTokens: 100_000,
        completionTokens: 10_000,
        cachedTokens: 0,
        totalTokens: 110_000,
      },
    });
    assert.equal(afterReloadReplay.deduplicated, true);
    assert.equal(afterReloadReplay.summary.totalCalls, 2);
    assert.equal(afterReloadReplay.summary.totalCostUsd, second.summary.totalCostUsd);

    // Push >1,050 additional unique calls to trigger 1,000-record trimming; keyA MUST still not double-count
    for (let i = 0; i < 1_050; i += 1) {
      recordSessionLlmUsage({
        councilId: cid,
        provider: 'ollama',
        model: 'ollama:qwen3:8b',
        agentName: 'knight',
        stage: 'storm',
        idempotencyKey: `storm:filler:${i}`,
        usage: {
          promptTokens: 100,
          completionTokens: 20,
          cachedTokens: 0,
          totalTokens: 120,
        },
      });
    }
    clearSessionUsageCache(cid);
    const postTrimReplay = recordSessionLlmUsage({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      agentName: 'rook-methodologist',
      stage: 'storm',
      idempotencyKey: keyA,
      usage: {
        promptTokens: 100_000,
        completionTokens: 10_000,
        cachedTokens: 0,
        totalTokens: 110_000,
      },
    });
    assert.equal(postTrimReplay.deduplicated, true);
    assert.equal(postTrimReplay.summary.totalCalls, 1_052);
    assert.equal(postTrimReplay.summary.totalCostUsd, second.summary.totalCostUsd);
  });
});

test('costLedger bounds seenIdempotencyKeys to MAX_SEEN_IDEMPOTENCY_KEYS and never pollutes it with unkeyed calls', async () => {
  const { MAX_SEEN_IDEMPOTENCY_KEYS, hasRecordedIdempotencyKey } = await import('./costLedger');
  await withTempLedgerRoot((root) => {
    const cidUnkeyed = 'unkeyed-calls-session';
    for (let i = 0; i < 10; i += 1) {
      const res = recordSessionLlmUsage({
        councilId: cidUnkeyed,
        provider: 'openai',
        model: 'openai:gpt-4o-mini',
        agentName: 'scout',
        stage: 'researching',
        usage: { promptTokens: 200, completionTokens: 50, cachedTokens: 0, totalTokens: 250 },
      });
      assert.equal(res.deduplicated, false);
    }
    clearSessionUsageCache(cidUnkeyed);
    const unkeyedLedger = loadSessionUsageLedger(cidUnkeyed);
    assert.equal(unkeyedLedger.totals.totalCalls, 10);
    assert.equal(Object.keys(unkeyedLedger.seenIdempotencyKeys).length, 0);

    // Seed a ledger on disk with MAX_SEEN_IDEMPOTENCY_KEYS + 120 keys and verify deterministic FIFO/LRU cap
    const cidBounded = 'bounded-keys-session';
    const sessionDir = path.join(root, cidBounded);
    fs.mkdirSync(sessionDir, { recursive: true });
    const oversizedKeys: Record<string, string> = {};
    const totalSeeded = MAX_SEEN_IDEMPOTENCY_KEYS + 120;
    for (let i = 0; i < totalSeeded; i += 1) {
      oversizedKeys[`storm:key:${i}`] = `use-${i}`;
    }
    fs.writeFileSync(
      path.join(sessionDir, 'usage.json'),
      JSON.stringify({
        version: 1,
        councilId: cidBounded,
        budgetCapUsd: null,
        totals: {
          totalCalls: totalSeeded,
          promptTokens: 0,
          completionTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          totalCostUsd: 0,
          byProvider: {},
          byModel: {},
          byAgent: {},
          byStage: {},
          updatedAt: new Date().toISOString(),
        },
        records: [],
        seenIdempotencyKeys: oversizedKeys,
      }),
      'utf8',
    );

    const loaded = loadSessionUsageLedger(cidBounded);
    assert.equal(Object.keys(loaded.seenIdempotencyKeys).length, MAX_SEEN_IDEMPOTENCY_KEYS);
    // Oldest keys (0..119) evicted, newest keys preserved
    assert.equal(hasRecordedIdempotencyKey(cidBounded, 'storm:key:0'), false);
    assert.equal(hasRecordedIdempotencyKey(cidBounded, 'storm:key:119'), false);
    assert.equal(hasRecordedIdempotencyKey(cidBounded, 'storm:key:120'), true);
    assert.equal(hasRecordedIdempotencyKey(cidBounded, `storm:key:${totalSeeded - 1}`), true);

    // Recording one more explicit key persists bounded cap on disk
    const added = recordSessionLlmUsage({
      councilId: cidBounded,
      provider: 'openai',
      model: 'openai:gpt-4o',
      agentName: 'bishop',
      stage: 'storm',
      idempotencyKey: 'storm:key:final-explicit',
      usage: { promptTokens: 1_000, completionTokens: 200, cachedTokens: 0, totalTokens: 1_200 },
    });
    assert.equal(added.deduplicated, false);

    clearSessionUsageCache(cidBounded);
    const reloaded = loadSessionUsageLedger(cidBounded);
    assert.equal(Object.keys(reloaded.seenIdempotencyKeys).length, MAX_SEEN_IDEMPOTENCY_KEYS);
    assert.equal(hasRecordedIdempotencyKey(cidBounded, 'storm:key:120'), false);
    assert.equal(hasRecordedIdempotencyKey(cidBounded, 'storm:key:final-explicit'), true);
  });
});

test('costLedger tracks exact-response, coalesced, and provider-prefix cacheSavings without breaking totalCostUsd conservation', async () => {
  const { recordSessionCacheSaving } = await import('./costLedger');
  await withTempLedgerRoot(() => {
    const cid = 'cache-savings-conservation-session';

    // 1. Billed Anthropic Claude Sonnet 4.5 call WITH 500k provider-cached tokens:
    //    Standard prompt: $3/1M, Cached prompt: $0.30/1M -> discount = $2.70/1M * 0.5M = $1.35 saved
    //    Billed cost: 0.5M * $3 ($1.50) + 0.5M * $0.30 ($0.15) + 0.1M * $15 ($1.50) = $3.15
    const billed = recordSessionLlmUsage({
      councilId: cid,
      provider: 'anthropic',
      model: 'anthropic:claude-sonnet-4-5',
      agentName: 'rook-1',
      stage: 'storm',
      usage: {
        promptTokens: 1_000_000,
        cachedTokens: 500_000,
        completionTokens: 100_000,
        totalTokens: 1_100_000,
      },
    });
    assert.equal(billed.summary.totalCalls, 1);
    assert.equal(billed.summary.totalCostUsd, 3.15);
    assert.equal(billed.summary.cacheSavings?.providerPrefixHits, 1);
    assert.equal(billed.summary.cacheSavings?.providerCachedTokens, 500_000);
    assert.equal(billed.summary.cacheSavings?.estimatedSavedUsd, 1.35);

    // 2. Exact response cache hit (OpenAI gpt-4o: 100k in = $0.25, 10k out = $0.10 -> $0.35 saved, $0 billed)
    const exactHit = recordSessionCacheSaving({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      kind: 'exact_response',
      savedPromptTokens: 100_000,
      savedCompletionTokens: 10_000,
    });
    assert.equal(exactHit.savedUsd, 0.35);
    assert.equal(exactHit.summary.totalCalls, 1);
    assert.equal(exactHit.summary.totalCostUsd, 3.15);
    assert.equal(exactHit.summary.cacheSavings?.exactResponseHits, 1);
    assert.equal(exactHit.summary.cacheSavings?.estimatedSavedUsd, 1.7);

    // 3. Singleflight coalesced hit (same gpt-4o call -> another $0.35 saved, $0 billed)
    const coalesced = recordSessionCacheSaving({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      kind: 'singleflight_coalesced',
      savedPromptTokens: 100_000,
      savedCompletionTokens: 10_000,
    });
    assert.equal(coalesced.savedUsd, 0.35);
    assert.equal(coalesced.summary.totalCalls, 1);
    assert.equal(coalesced.summary.totalCostUsd, 3.15);
    assert.equal(coalesced.summary.cacheSavings?.singleflightCoalesced, 1);
    assert.equal(coalesced.summary.cacheSavings?.savedPromptTokens, 200_000);
    assert.equal(coalesced.summary.cacheSavings?.savedCompletionTokens, 20_000);
    assert.equal(coalesced.summary.cacheSavings?.estimatedSavedUsd, 2.05);

    // Conservation invariant: totalCostUsd === sum(byProvider.costUsd)
    const sumProviderUsd = Object.values(coalesced.summary.byProvider).reduce(
      (sum, b) => sum + b.costUsd,
      0,
    );
    assert.ok(Math.abs(sumProviderUsd - coalesced.summary.totalCostUsd) < 1e-6);

    // Survives disk clear & reload
    clearSessionUsageCache(cid);
    const reloaded = getSessionUsageSummary(cid);
    assert.equal(reloaded.totalCalls, 1);
    assert.equal(reloaded.totalCostUsd, 3.15);
    assert.equal(reloaded.cacheSavings?.exactResponseHits, 1);
    assert.equal(reloaded.cacheSavings?.singleflightCoalesced, 1);
    assert.equal(reloaded.cacheSavings?.providerPrefixHits, 1);
    assert.equal(reloaded.cacheSavings?.providerCachedTokens, 500_000);
    assert.equal(reloaded.cacheSavings?.estimatedSavedUsd, 2.05);
  });
});

test('costLedger computes live burn-down telemetry and triggers soft warning at downgradeThresholdPct', async () => {
  await withTempLedgerRoot(() => {
    const cid = 'burndown-test-session';
    setSessionBudgetCap(cid, 1.0);

    // 70% consumed -> below default 80% threshold
    const r1 = recordSessionLlmUsage({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      usage: { promptTokens: 200_000, completionTokens: 20_000, cachedTokens: 0, totalTokens: 220_000 },
    }); // $0.50 + $0.20 = $0.70
    assert.equal(r1.summary.budgetRemainingUsd, 0.3);
    assert.equal(r1.summary.budgetUtilizationPct, 70);
    assert.equal(r1.summary.budgetWarningTriggered, false);
    assert.equal(r1.summary.suggestedDowngradePreset, null);

    // Custom 65% threshold triggers warning at 70%
    const customSummary = getSessionUsageSummary(cid, 1.0, 0.65);
    assert.equal(customSummary.budgetWarningTriggered, true);
    assert.equal(customSummary.suggestedDowngradePreset, 'fast');
    assert.equal(customSummary.downgradeThresholdPct, 0.65);

    // 85% consumed -> triggers default 80% threshold BEFORE hard cap
    const r2 = recordSessionLlmUsage({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      usage: { promptTokens: 20_000, completionTokens: 10_000, cachedTokens: 0, totalTokens: 30_000 },
    }); // +$0.05 + $0.10 = $0.85
    assert.equal(r2.summary.budgetExceeded, false);
    assert.equal(r2.summary.budgetRemainingUsd, 0.15);
    assert.equal(r2.summary.budgetUtilizationPct, 85);
    assert.equal(r2.summary.budgetWarningTriggered, true);
    assert.equal(r2.summary.suggestedDowngradePreset, 'fast');
  });
});

test('costLedger preserves O(1) LRU idempotency recency past cap and flushes evicted councils asynchronously without data loss', async () => {
  const {
    MAX_LEDGER_CACHE_ENTRIES,
    MAX_SEEN_IDEMPOTENCY_KEYS,
    flushCostLedgerAsync,
    getLedgerCacheSize,
    hasRecordedIdempotencyKey,
  } = await import('./costLedger');

  await withTempLedgerRoot(async () => {
    // 1. LRU recency refresh past MAX_SEEN_IDEMPOTENCY_KEYS
    const cid = 'lru-idempotency-recency';
    for (let i = 0; i < MAX_SEEN_IDEMPOTENCY_KEYS; i += 1) {
      recordSessionLlmUsage({
        councilId: cid,
        provider: 'ollama',
        model: 'ollama:qwen3:8b',
        idempotencyKey: `k:${i}`,
        usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0, totalTokens: 15 },
      });
    }
    // Replay oldest key k:0 to refresh its LRU recency
    const replayed = recordSessionLlmUsage({
      councilId: cid,
      provider: 'ollama',
      model: 'ollama:qwen3:8b',
      idempotencyKey: 'k:0',
      usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0, totalTokens: 15 },
    });
    assert.equal(replayed.deduplicated, true);

    // Add one new key: k:1 (now oldest) should be evicted, while refreshed k:0 MUST remain
    recordSessionLlmUsage({
      councilId: cid,
      provider: 'ollama',
      model: 'ollama:qwen3:8b',
      idempotencyKey: 'k:overflow',
      usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0, totalTokens: 15 },
    });
    assert.equal(hasRecordedIdempotencyKey(cid, 'k:0'), true);
    assert.equal(hasRecordedIdempotencyKey(cid, 'k:1'), false);
    assert.equal(hasRecordedIdempotencyKey(cid, 'k:overflow'), true);

    // 2. 40-council LRU eviction (> MAX_LEDGER_CACHE_ENTRIES = 32) flushes async without losing updates
    const totalCouncils = MAX_LEDGER_CACHE_ENTRIES + 8;
    for (let round = 0; round < 2; round += 1) {
      for (let c = 0; c < totalCouncils; c += 1) {
        recordSessionLlmUsage({
          councilId: `evict-council-${c}`,
          provider: 'openai',
          model: 'openai:gpt-4o-mini',
          idempotencyKey: `r${round}-c${c}`,
          usage: { promptTokens: 1000, completionTokens: 200, cachedTokens: 0, totalTokens: 1200 },
        });
      }
    }
    assert.ok(getLedgerCacheSize() <= MAX_LEDGER_CACHE_ENTRIES);
    await flushCostLedgerAsync();
    clearSessionUsageCache();

    // Reload every council from disk and verify both rounds persisted accurately
    for (let c = 0; c < totalCouncils; c += 1) {
      const summary = getSessionUsageSummary(`evict-council-${c}`);
      assert.equal(summary.totalCalls, 2, `council ${c} should have 2 calls persisted`);
      assert.equal(summary.totalTokens, 2400);
    }
  });
});

test('getCouncilUsageSummary serves >32 councils from lightweight summary cache without thrashing full ledgerCache', async () => {
  const {
    MAX_LEDGER_CACHE_ENTRIES,
    deleteSessionUsage,
    flushCostLedger,
    getCouncilUsageSummary,
    getLedgerCacheSize,
    getUsageSummaryCacheSize,
  } = await import('./costLedger');

  await withTempLedgerRoot(() => {
    const count = MAX_LEDGER_CACHE_ENTRIES + 28; // 60 councils > 32-slot ledgerCache
    for (let i = 0; i < count; i += 1) {
      const cid = `summary-cache-council-${i}`;
      setSessionBudgetCap(cid, i % 2 === 0 ? 1.5 : null);
      recordSessionLlmUsage({
        councilId: cid,
        provider: 'openai',
        model: 'openai:gpt-4o',
        usage: { promptTokens: 10_000, completionTokens: 1_000, cachedTokens: 0, totalTokens: 11_000 },
      });
    }
    flushCostLedger();
    clearSessionUsageCache();
    assert.equal(getLedgerCacheSize(), 0);
    assert.equal(getUsageSummaryCacheSize(), 0);

    // Cold summary read across all 60 councils MUST populate usageSummaryCache without touching ledgerCache
    for (let i = 0; i < count; i += 1) {
      const cid = `summary-cache-council-${i}`;
      const s = getCouncilUsageSummary(cid);
      assert.equal(s.totalTokens, 11_000);
      assert.equal(s.totalCostUsd, 0.035);
      assert.equal(s.budgetCapUsd, i % 2 === 0 ? 1.5 : null);
    }
    assert.equal(getLedgerCacheSize(), 0, 'getCouncilUsageSummary must not thrash 32-slot ledgerCache');
    assert.equal(getUsageSummaryCacheSize(), count);

    // Live mutations immediately update cached summaries
    recordSessionLlmUsage({
      councilId: 'summary-cache-council-0',
      provider: 'openai',
      model: 'openai:gpt-4o',
      usage: { promptTokens: 10_000, completionTokens: 1_000, cachedTokens: 0, totalTokens: 11_000 },
    });
    assert.equal(getCouncilUsageSummary('summary-cache-council-0').totalTokens, 22_000);
    assert.equal(getCouncilUsageSummary('summary-cache-council-0').totalCostUsd, 0.07);

    setSessionBudgetCap('summary-cache-council-1', 4.25);
    assert.equal(getCouncilUsageSummary('summary-cache-council-1').budgetCapUsd, 4.25);

    // deleteSessionUsage evicts summary cache entry
    deleteSessionUsage('summary-cache-council-2');
    assert.equal(getUsageSummaryCacheSize(), count - 1);

    // Missing council returns zero summary without throwing
    const missing = getCouncilUsageSummary('nonexistent-council-xyz');
    assert.equal(missing.totalCostUsd, 0);
    assert.equal(missing.totalTokens, 0);
    assert.equal(missing.budgetCapUsd, null);
  });
});




