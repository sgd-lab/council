import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import {
  clearSessionUsageCache,
  getSessionUsageSummary,
  setCostLedgerRootDirForTests,
} from '../costLedger';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import { runWithTelemetryContext } from './engineUtils';
import { ProviderCircuitBreaker } from './providerCircuitBreaker';
import { TwoTierCache } from './unifiedCache';
import {
  computeLlmResponseCacheKey,
  createLlmResponseCache,
  isLlmCallCacheable,
  resolveLlmCacheTtlMs,
  LLM_CACHE_TTL_MS,
} from './llmResponseCache';
import { callGeminiWithThinkingFallback } from './modelGateway';
import { PromptPrefixCache } from './promptPrefixCache';
import { extractEvidenceMatrixWithLLM } from '../scholarlyPipeline';
import { runHybridClaimVerification } from '../verification/hybridVerifier';
import {
  computeEmbeddingCacheKey,
  embedTextsWithCache,
  type CachedEmbeddingEntry,
} from '../ragVault';
import { lookupCrossrefDoiMetadata } from '../academicSearch';

function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

async function withTempProviderAndLedger(
  fn: (dirs: { dir: string; ledgerDir: string; cacheDir: string }) => Promise<void>,
): Promise<void> {
  await withTempDir('council-ucache-', async (dir) => {
    const ledgerDir = path.join(dir, 'ledger');
    const cacheDir = path.join(dir, 'cache');
    const vaultPath = path.join(dir, 'provider-keys.json');
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    setProviderKeyStorePathForTests(vaultPath);
    setCostLedgerRootDirForTests(ledgerDir);
    try {
      await fn({ dir, ledgerDir, cacheDir });
    } finally {
      setProviderKeyStorePathForTests(null);
      setCostLedgerRootDirForTests(null);
    }
  });
}

function makeMinimalSession(id: string): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Unified Cache Test Session',
    researchBrief: 'Test unified caching invariants.',
    mode: 'chat',
    status: 'active',
    createdAt: now,
    updatedAt: now,
    modelSettings: {
      defaultModel: 'openai:gpt-4o',
      thinkingLevel: 'LOW',
      subAgentCount: 2,
    },
    members: [],
    messages: [],
    evidence: [],
    report: {
      title: 'Test',
      markdown: '',
      updatedAt: now,
    },
    activity: [],
  } as unknown as CouncilSession;
}

function makeEvidence(id: string, title: string, excerpt: string): EvidenceRecord {
  return {
    id,
    title,
    url: `https://example.org/${id}`,
    provider: 'openalex',
    query: 'cardiovascular outcomes',
    rawSnippet: excerpt,
    fullTextExcerpt: excerpt,
    extractedFacts: [excerpt],
    retrievedBy: 'scout-1',
    retrievedAt: new Date().toISOString(),
    publicationYear: 2025,
    venue: 'Nature',
    citationCount: 42,
  };
}

// ===========================================================================
// 1. Singleflight Coalescing & Partial / Total Abort Safety
// ===========================================================================

test('TwoTierCache singleflight coalesces 5 parallel identical calls into 1 upstream fetch', async () => {
  await withTempDir('council-sf-', async (dir) => {
    const cache = new TwoTierCache<{ answer: string }>({
      namespace: 'sf-basic',
      diskDir: dir,
      registerGlobally: false,
    });

    let upstreamCalls = 0;
    const fetcher = async () => {
      upstreamCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { answer: 'coalesced-value' };
    };

    const results = await Promise.all(
      Array.from({ length: 5 }, () => cache.singleflight('same-key', fetcher)),
    );

    assert.equal(upstreamCalls, 1, '5 concurrent identical calls must share exactly 1 upstream fetch');
    assert.equal(results.filter((r) => r.source === 'upstream').length, 1);
    assert.equal(results.filter((r) => r.source === 'coalesced').length, 4);
    for (const r of results) {
      assert.deepEqual(r.value, { answer: 'coalesced-value' });
    }
    const stats = cache.getStats();
    assert.equal(stats.misses, 1);
    assert.equal(stats.coalesced, 4);
  });
});

test('TwoTierCache singleflight: aborting 1 of 5 waiters rejects only that waiter; aborting all 5 aborts upstream immediately', async () => {
  await withTempDir('council-sf-abort-', async (dir) => {
    const cache = new TwoTierCache<{ ok: boolean }>({
      namespace: 'sf-abort',
      diskDir: dir,
      registerGlobally: false,
    });

    // Scenario A: 1 of 5 waiters aborts -> other 4 still resolve, upstream signal stays active
    let upstreamAbortedA = false;
    let upstreamCallsA = 0;
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });

    const abortFirst = new AbortController();
    const waitersA = Array.from({ length: 5 }, (_, idx) =>
      cache.singleflight(
        'partial-abort-key',
        async (upstreamSignal) => {
          upstreamCallsA += 1;
          upstreamSignal.addEventListener('abort', () => {
            upstreamAbortedA = true;
          });
          await gateA;
          return { ok: true };
        },
        { signal: idx === 0 ? abortFirst.signal : undefined },
      ),
    );

    abortFirst.abort();
    await assert.rejects(
      () => waitersA[0],
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
    assert.equal(upstreamAbortedA, false, 'Upstream must NOT abort while 4 active waiters remain');

    releaseA();
    const remainingResults = await Promise.all(waitersA.slice(1));
    assert.equal(upstreamCallsA, 1);
    assert.equal(remainingResults.length, 4);
    for (const res of remainingResults) {
      assert.deepEqual(res.value, { ok: true });
    }

    // Scenario B: ALL 5 waiters abort -> upstream AbortController aborts immediately
    let upstreamAbortedB = false;
    let upstreamStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      upstreamStarted = resolve;
    });

    const controllers = Array.from({ length: 5 }, () => new AbortController());
    const waitersB = controllers.map((ctrl) =>
      cache.singleflight(
        'all-abort-key',
        (upstreamSignal) =>
          new Promise<{ ok: boolean }>((_resolve, reject) => {
            upstreamStarted();
            upstreamSignal.addEventListener(
              'abort',
              () => {
                upstreamAbortedB = true;
                const err = new Error('upstream aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true },
            );
          }),
        { signal: ctrl.signal },
      ),
    );

    await startedPromise;
    // Abort first 4 -> upstream still alive
    for (let i = 0; i < 4; i += 1) {
      controllers[i].abort();
    }
    assert.equal(upstreamAbortedB, false, 'Upstream must stay alive while 5th waiter is still active');

    // Abort 5th -> upstream aborts immediately
    controllers[4].abort();
    assert.equal(upstreamAbortedB, true, 'Upstream AbortSignal must fire immediately when ALL waiters abort');

    const settled = await Promise.allSettled(waitersB);
    for (const s of settled) {
      assert.equal(s.status, 'rejected');
    }
    assert.equal(cache.getStats().inFlight, 0, 'In-flight map must be clean after total abort');
  });
});

// ===========================================================================
// 2. L1 + L2 Persistence, LRU/Byte-Budget Eviction, Corruption Recovery & SWR
// ===========================================================================

test('TwoTierCache persists L2 NDJSON across memory clears, enforces maxEntries & maxBytes LRU, and recovers corrupted disk files', async () => {
  await withTempDir('council-l2-', async (dir) => {
    // Part A: L1 -> L2 disk persistence and reload
    const cache1 = new TwoTierCache<{ payload: string }>({
      namespace: 'persist-test',
      diskDir: dir,
      maxEntries: 10,
      registerGlobally: false,
    });
    cache1.set('k1', { payload: 'alpha' });
    cache1.set('k2', { payload: 'beta' });
    cache1.flushToDiskSync();

    // Clear L1 memory only and verify L2 hit promotes back to L1
    cache1.clearMemoryOnly();
    const l2Lookup = cache1.getWithMeta('k1');
    assert.equal(l2Lookup.hit, true);
    assert.equal(l2Lookup.tier, 'L2');
    assert.deepEqual(l2Lookup.value, { payload: 'alpha' });

    // Reload from brand-new instance reading same disk directory
    const cache2 = new TwoTierCache<{ payload: string }>({
      namespace: 'persist-test',
      diskDir: dir,
      maxEntries: 10,
      registerGlobally: false,
    });
    const reloaded = cache2.getWithMeta('k2');
    assert.equal(reloaded.hit, true);
    assert.equal(reloaded.tier, 'L2');
    assert.deepEqual(reloaded.value, { payload: 'beta' });

    // Part B: maxEntries LRU eviction (touching oldest keeps it alive)
    const entryBounded = new TwoTierCache<string>({
      namespace: 'lru-entries',
      diskDir: dir,
      maxEntries: 3,
      persistToDisk: false,
      registerGlobally: false,
    });
    entryBounded.set('a', '1');
    entryBounded.set('b', '2');
    entryBounded.set('c', '3');
    assert.equal(entryBounded.get('a'), '1'); // touch 'a' so 'b' is LRU
    entryBounded.set('d', '4');
    assert.equal(entryBounded.get('b'), undefined, 'Least-recently-used key must be evicted');
    assert.equal(entryBounded.get('a'), '1');
    assert.equal(entryBounded.get('c'), '3');
    assert.equal(entryBounded.get('d'), '4');
    assert.equal(entryBounded.getStats().evictions, 1);

    // Part C: maxBytes budget eviction
    const byteBounded = new TwoTierCache<string>({
      namespace: 'lru-bytes',
      diskDir: dir,
      maxEntries: 50,
      maxBytes: 600,
      persistToDisk: false,
      registerGlobally: false,
    });
    byteBounded.set('big1', 'x'.repeat(220));
    byteBounded.set('big2', 'y'.repeat(220));
    byteBounded.set('big3', 'z'.repeat(220));
    assert.ok(
      byteBounded.getStats().bytesUsed <= 600,
      `bytesUsed (${byteBounded.getStats().bytesUsed}) must stay within maxBytes budget (600)`,
    );
    assert.ok(byteBounded.getStats().evictions >= 1);
    assert.equal(byteBounded.get('big1'), undefined);
    assert.equal(byteBounded.get('big3'), 'z'.repeat(220));

    // Part D: Corrupted / truncated NDJSON disk recovery
    const corruptPath = path.join(dir, 'corrupt-recovery.ndjson');
    const now = Date.now();
    const validLine = JSON.stringify({
      key: 'good-key',
      value: { ok: 42 },
      createdAt: now,
      expiresAt: now + 60_000,
      staleUntil: now + 60_000,
      isNegative: false,
      bytes: 96,
    });
    fs.writeFileSync(
      corruptPath,
      `${validLine}\n{corrupted_json_truncated...\n{"key":123}\n`,
      'utf8',
    );
    const recovered = new TwoTierCache<{ ok: number }>({
      namespace: 'corrupt-recovery',
      diskDir: dir,
      registerGlobally: false,
    });
    assert.deepEqual(recovered.get('good-key'), { ok: 42 });
  });
});

test('TwoTierCache Stale-While-Revalidate serves stale immediately and refreshes in background', async () => {
  await withTempDir('council-swr-', async (dir) => {
    let nowMs = 1_000_000;
    const cache = new TwoTierCache<{ version: number }>({
      namespace: 'swr-test',
      diskDir: dir,
      defaultTtlMs: 1_000,
      defaultSwrMs: 5_000,
      persistToDisk: false,
      registerGlobally: false,
      nowFn: () => nowMs,
    });

    cache.set('doc', { version: 1 });
    // Advance past fresh TTL (1s) but inside SWR window (+5s)
    nowMs += 2_000;

    let bgCalls = 0;
    let finishBg!: () => void;
    const bgDone = new Promise<void>((resolve) => {
      finishBg = resolve;
    });

    const staleRes = await cache.singleflight('doc', async () => {
      bgCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      finishBg();
      return { version: 2 };
    });

    assert.equal(staleRes.source, 'stale');
    assert.deepEqual(staleRes.value, { version: 1 });
    assert.equal(cache.getStats().staleServed, 1);

    await bgDone;
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(bgCalls, 1);

    const freshRes = await cache.singleflight('doc', async () => ({ version: 99 }));
    assert.equal(freshRes.source, 'L1');
    assert.deepEqual(freshRes.value, { version: 2 });
  });
});

// ===========================================================================
// 3. Deterministic LLM Response Cache Safety & Cost Ledger Savings Invariant
// ===========================================================================

test('LLM response cache eligibility, canonical key determinism, truncation safety, bypassCache, and $0-billed savings invariant', async () => {
  // Pure key & policy checks
  const k1 = computeLlmResponseCacheKey({
    provider: 'openai',
    model: 'openai:gpt-4o',
    thinkingLevel: 'low',
    jsonMode: true,
    responseSchema: { b: 2, a: 1 },
    cachedPrefixContent: 'SHARED PDF CONTEXT',
    systemInstruction: 'Extract JSON.',
    contents: 'Paper 1',
    maxOutputTokens: 1000,
  });
  const k2 = computeLlmResponseCacheKey({
    provider: 'OPENAI',
    model: 'openai:gpt-4o',
    thinkingLevel: 'LOW',
    jsonMode: true,
    responseSchema: { a: 1, b: 2 },
    cachedPrefixContent: 'SHARED PDF CONTEXT',
    systemInstruction: 'Extract JSON.',
    contents: 'Paper 1',
    maxOutputTokens: 1000,
  });
  assert.equal(k1, k2, 'Canonical key must be deterministic regardless of schema property order');

  assert.equal(isLlmCallCacheable({ jsonMode: false }), false);
  assert.equal(isLlmCallCacheable({ jsonMode: true }), true);
  assert.equal(isLlmCallCacheable({ jsonMode: false, stage: 'nli_verification' }), true);
  assert.equal(isLlmCallCacheable({ jsonMode: true, bypassCache: true }), false);
  assert.equal(resolveLlmCacheTtlMs('nli_verification'), LLM_CACHE_TTL_MS.nli_verification);
  assert.equal(resolveLlmCacheTtlMs('matrix_extraction'), LLM_CACHE_TTL_MS.matrix_extraction);
  assert.equal(resolveLlmCacheTtlMs('storm'), LLM_CACHE_TTL_MS.storm);

  await withTempProviderAndLedger(async ({ cacheDir }) => {
    setProviderKey('openai', { apiKey: 'sk-openai-cache-test-1234567890' });
    const session = makeMinimalSession('llm-cache-savings-session');
    const breaker = new ProviderCircuitBreaker();
    const isolatedCache = createLlmResponseCache({
      namespace: 'llm-test-isolated',
      diskDir: cacheDir,
      registerGlobally: false,
    });

    // A) Truncated response (finish_reason: 'length') MUST NEVER be cached
    let truncCalls = 0;
    const truncFetch = (async () => {
      truncCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: '{"partial":true' },
              finish_reason: truncCalls === 1 ? 'length' : 'stop',
            },
          ],
          usage: { prompt_tokens: 10_000, completion_tokens: 2_000, total_tokens: 12_000 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const firstTrunc = await callGeminiWithThinkingFallback({
      model: 'openai:gpt-4o',
      thinkingLevel: 'LOW',
      systemInstruction: 'Return JSON.',
      contents: 'Truncate test input',
      responseMimeType: 'application/json',
      stage: 'matrix_extraction',
      circuitBreaker: breaker,
      fetchImpl: truncFetch,
      responseCache: isolatedCache,
    });
    assert.equal(firstTrunc.truncated, true);
    assert.equal(truncCalls, 1);

    const secondAfterTrunc = await callGeminiWithThinkingFallback({
      model: 'openai:gpt-4o',
      thinkingLevel: 'LOW',
      systemInstruction: 'Return JSON.',
      contents: 'Truncate test input',
      responseMimeType: 'application/json',
      stage: 'matrix_extraction',
      circuitBreaker: breaker,
      fetchImpl: truncFetch,
      responseCache: isolatedCache,
    });
    assert.equal(truncCalls, 2, 'Truncated response must NOT have been cached');
    assert.equal(secondAfterTrunc.truncated, false);
    assert.equal(secondAfterTrunc.cacheHit, false);

    // B) Error response (HTTP 500) MUST NEVER be cached
    const errBreaker = new ProviderCircuitBreaker({ failureThreshold: 1, openDurationMs: 60_000 });
    errBreaker.record429('gemini', { error: 'block live cross-provider fallback in unit test' });
    let errCalls = 0;
    let failMode = true;
    const errThenOkFetch = (async () => {
      errCalls += 1;
      if (failMode) {
        return new Response('server error', { status: 500 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 4_000, completion_tokens: 500, total_tokens: 4_500 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    await assert.rejects(
      () =>
        callGeminiWithThinkingFallback({
          model: 'openai:gpt-4o',
          thinkingLevel: 'LOW',
          systemInstruction: 'Return JSON.',
          contents: 'Error test input',
          responseMimeType: 'application/json',
          maxRetries: 0,
          circuitBreaker: errBreaker,
          fetchImpl: errThenOkFetch,
          responseCache: isolatedCache,
        }),
      /HTTP 500|CircuitBreakerOpenError|failed/i,
    );
    const callsDuringError = errCalls;
    assert.ok(callsDuringError >= 1);
    failMode = false;

    const recoveredFromErr = await callGeminiWithThinkingFallback({
      model: 'openai:gpt-4o',
      thinkingLevel: 'LOW',
      systemInstruction: 'Return JSON.',
      contents: 'Error test input',
      responseMimeType: 'application/json',
      maxRetries: 0,
      circuitBreaker: errBreaker,
      fetchImpl: errThenOkFetch,
      responseCache: isolatedCache,
    });
    assert.equal(errCalls, callsDuringError + 1, 'Error response must NEVER be cached');
    assert.equal(recoveredFromErr.text, '{"ok":true}');

    // C) Valid deterministic call -> cached hit makes 0 upstream calls, records estimatedSavedUsd > 0,
    //    keeps totalCostUsd strictly unchanged, and bypassCache: true forces fresh upstream call.
    let upstreamCount = 0;
    const okFetch = (async () => {
      upstreamCount += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: JSON.stringify({ verdict: 'supported', run: upstreamCount }) },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 100_000,
            completion_tokens: 10_000,
            total_tokens: 110_000,
            prompt_tokens_details: { cached_tokens: 0 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    // Miss #1 (billed $0.35 on openai:gpt-4o)
    const missRes = await runWithTelemetryContext(
      { session, agentName: 'nli-auditor', stage: 'nli_verification' },
      () =>
        callGeminiWithThinkingFallback({
          model: 'openai:gpt-4o',
          thinkingLevel: 'LOW',
          systemInstruction: 'Audit claim.',
          contents: 'Claim C1 vs Evidence E1',
          responseMimeType: 'application/json',
          stage: 'nli_verification',
          circuitBreaker: breaker,
          fetchImpl: okFetch,
          responseCache: isolatedCache,
        }),
    );
    assert.equal(upstreamCount, 1);
    assert.equal(missRes.cacheHit, false);

    const afterMiss = getSessionUsageSummary(session.id);
    assert.equal(afterMiss.totalCalls, 1);
    assert.equal(afterMiss.totalCostUsd, 0.35);

    // Hit #1 (0 upstream calls, $0.35 saved, totalCostUsd stays $0.35!)
    const hitRes = await runWithTelemetryContext(
      { session, agentName: 'nli-auditor', stage: 'nli_verification' },
      () =>
        callGeminiWithThinkingFallback({
          model: 'openai:gpt-4o',
          thinkingLevel: 'LOW',
          systemInstruction: 'Audit claim.',
          contents: 'Claim C1 vs Evidence E1',
          responseMimeType: 'application/json',
          stage: 'nli_verification',
          circuitBreaker: breaker,
          fetchImpl: okFetch,
          responseCache: isolatedCache,
        }),
    );
    assert.equal(upstreamCount, 1, 'Cache hit must make 0 upstream network calls');
    assert.equal(hitRes.cacheHit, true);
    assert.equal(hitRes.cacheSource, 'L1');
    assert.equal(hitRes.text, missRes.text);

    const afterHit = getSessionUsageSummary(session.id);
    assert.equal(afterHit.totalCalls, 1, 'Cache hit must NEVER increment totalCalls');
    assert.equal(afterHit.totalCostUsd, 0.35, 'Cache hit must NEVER increment totalCostUsd');
    assert.equal(afterHit.cacheSavings?.exactResponseHits, 1);
    assert.equal(afterHit.cacheSavings?.savedPromptTokens, 100_000);
    assert.equal(afterHit.cacheSavings?.savedCompletionTokens, 10_000);
    assert.equal(afterHit.cacheSavings?.estimatedSavedUsd, 0.35);

    const providerSum = Object.values(afterHit.byProvider).reduce((s, b) => s + b.costUsd, 0);
    assert.ok(
      Math.abs(providerSum - afterHit.totalCostUsd) < 1e-6,
      'Conservation invariant: totalCostUsd must equal sum(byProvider.costUsd)',
    );

    // bypassCache: true MUST force a fresh upstream call
    const bypassRes = await runWithTelemetryContext(
      { session, agentName: 'nli-auditor', stage: 'nli_verification' },
      () =>
        callGeminiWithThinkingFallback({
          model: 'openai:gpt-4o',
          thinkingLevel: 'LOW',
          systemInstruction: 'Audit claim.',
          contents: 'Claim C1 vs Evidence E1',
          responseMimeType: 'application/json',
          stage: 'nli_verification',
          bypassCache: true,
          circuitBreaker: breaker,
          fetchImpl: okFetch,
          responseCache: isolatedCache,
        }),
    );
    assert.equal(upstreamCount, 2, 'bypassCache: true must force a fresh upstream fetch');
    assert.ok(bypassRes.text.includes('"run":2'));

    // Reload ledger from disk and verify cacheSavings persisted
    clearSessionUsageCache(session.id);
    const reloaded = getSessionUsageSummary(session.id);
    assert.equal(reloaded.cacheSavings?.exactResponseHits, 1);
    assert.equal(reloaded.cacheSavings?.estimatedSavedUsd, 0.35);
  });
});

// ===========================================================================
// 4. Shared Prompt Prefix Cache Reuse Across Matrix Extraction & Hybrid NLI
// ===========================================================================

test('extractEvidenceMatrixWithLLM and runHybridClaimVerification reuse canonical cachedPrefix across batch calls', async () => {
  const prefixCache = new PromptPrefixCache();
  const ev1 = makeEvidence('ev-1', 'RCT Trial Alpha', 'Sample size N=400 patients; hazard ratio 0.72 (p=0.004).');
  const ev2 = makeEvidence('ev-2', 'RCT Trial Beta', 'Sample size N=620 patients; hazard ratio 0.81 (p=0.012).');

  // Matrix extraction calls (2 papers -> 1 warm miss + 1 prefix hit with byte-identical cachedPrefix)
  const matrixPrefixes: string[] = [];
  const matrixStages: Array<string | undefined> = [];
  await extractEvidenceMatrixWithLLM({
    topic: 'Cardiovascular outcomes',
    mainThesis: 'Intervention lowers hazard ratio.',
    evidence: [ev1, ev2],
    model: 'openai:gpt-4o-mini',
    concurrency: 1,
    prefixCache,
    callModel: async (p) => {
      matrixPrefixes.push(p.cachedPrefix?.content ?? '');
      matrixStages.push(p.stage);
      return {
        text: JSON.stringify({
          cells: [{ columnId: 'sample_size', value: 'N=400', confidence: 'high' }],
        }),
        usedModel: p.model,
        durationMs: 1,
      };
    },
  });
  assert.equal(matrixPrefixes.length, 2);
  assert.ok(matrixPrefixes[0].length > 0);
  assert.equal(matrixPrefixes[0], matrixPrefixes[1], 'Matrix calls must share byte-identical cachedPrefix');
  assert.ok(
    matrixPrefixes[0].includes('SHARED MATRIX EXTRACTION RUBRIC'),
    'Matrix prefix must cache the shared extraction rubric + column schema',
  );
  assert.equal(
    matrixPrefixes[0].includes('RCT Trial Beta'),
    false,
    'Single-paper matrix prefix must NOT inject other unrelated papers text',
  );
  assert.deepEqual(matrixStages, ['matrix_extraction', 'matrix_extraction']);

  // Hybrid NLI verification across 2 batches (maxClaimsPerBatch = 4, 5 escalated claims -> 2 calls)
  const nliPrefixes: string[] = [];
  const nliStages: Array<string | undefined> = [];
  const evidenceById = new Map<string, EvidenceRecord>([
    ['ev-1', ev1],
    ['ev-2', ev2],
  ]);
  await runHybridClaimVerification({
    topic: 'Cardiovascular outcomes',
    mainThesis: 'Intervention lowers hazard ratio.',
    claims: Array.from({ length: 5 }, (_, i) => ({
      claimId: `claim-${i + 1}`,
      sectionSlug: 'results',
      sectionTitle: 'Results',
      claimText: `Paraphrased complex clinical outcome statement #${i + 1} showing benefit [ev-1].`,
      cited: true,
      evidenceId: 'ev-1',
      isFactualAssertion: true,
      factualSignals: ['clinical_outcome'],
      charOffset: i * 100,
    })),
    evidenceById,
    model: 'openai:gpt-4o-mini',
    auditorName: 'nli-test',
    checkedAt: new Date().toISOString(),
    maxClaimsPerBatch: 4,
    enableLocalFastPath: false,
    classifyTier: () => 1,
    prefixCache,
    callModel: async (p) => {
      nliPrefixes.push(p.cachedPrefix?.content ?? '');
      nliStages.push(p.stage);
      return {
        text: JSON.stringify({
          results: Array.from({ length: 4 }, (_, idx) => ({
            claimIndex: idx,
            verdict: 'supported',
            auditorNote: 'Entailed by passage.',
          })),
        }),
        usedModel: p.model,
        durationMs: 1,
      };
    },
  });
  assert.equal(nliPrefixes.length, 2);
  assert.ok(nliPrefixes[0].length > 0);
  assert.equal(nliPrefixes[0], nliPrefixes[1], 'NLI batches must share byte-identical cachedPrefix');
  assert.deepEqual(nliStages, ['nli_verification', 'nli_verification']);

  const summary = prefixCache.getSummaryStats();
  assert.equal(summary.entries, 2);
  assert.equal(summary.hits, 2);
  assert.ok(summary.estimatedCachedTokensSaved > 0);
});

// ===========================================================================
// 5. Content-Addressed Embedding Cache & Academic Metadata Negative Caching
// ===========================================================================

test('embedTextsWithCache hits content-addressed cache across sessions with 0 recomputation and survives L1 clear via L2 reload', async () => {
  await withTempDir('council-embed-cache-', async (dir) => {
    const cache = new TwoTierCache<CachedEmbeddingEntry>({
      namespace: 'embeddings-test',
      diskDir: dir,
      registerGlobally: false,
    });

    // Normalized text produces identical keys regardless of extra whitespace
    assert.equal(
      computeEmbeddingCacheKey('openai:text-embedding-3-small', 'Hello   world\n\t test'),
      computeEmbeddingCacheKey('openai:text-embedding-3-small', 'Hello world test'),
    );

    let embedApiCalls = 0;
    let totalTextsEmbedded = 0;
    const mockEmbed = async (missing: string[]) => {
      embedApiCalls += 1;
      totalTextsEmbedded += missing.length;
      return {
        vectors: missing.map((t, i) => [t.length / 100, i + 0.5, 0.25]),
        model: 'openai:text-embedding-3-small',
      };
    };

    // Session 1: 3 inputs where 2 normalize to the exact same text -> only 2 unique texts embedded
    const run1 = await embedTextsWithCache(
      ['Quantum error correction threshold is 1%.', 'Quantum   error  correction\nthreshold is 1%.', 'Surface codes scale polynomially.'],
      { model: 'openai:text-embedding-3-small', cache, embedFn: mockEmbed },
    );
    assert.equal(embedApiCalls, 1);
    assert.equal(totalTextsEmbedded, 2, 'Duplicate normalized texts in same batch must be deduplicated');
    assert.equal(run1.cacheHits, 0);
    assert.equal(run1.cacheMisses, 2);
    assert.deepEqual(run1.vectors[0], run1.vectors[1]);

    // Session 2 (same process L1 hit): 0 API calls
    const run2 = await embedTextsWithCache(
      ['Quantum error correction threshold is 1%.', 'Surface codes scale polynomially.'],
      { model: 'openai:text-embedding-3-small', cache, embedFn: mockEmbed },
    );
    assert.equal(embedApiCalls, 1, 'Identical text across sessions must hit cache with 0 API calls');
    assert.equal(run2.cacheHits, 2);
    assert.equal(run2.cacheMisses, 0);
    assert.deepEqual(run2.vectors[0], run1.vectors[0]);

    // Session 3 (L1 cleared -> L2 disk hit): still 0 API calls
    cache.flushToDiskSync();
    cache.clearMemoryOnly();
    const run3 = await embedTextsWithCache(
      ['Quantum error correction threshold is 1%.'],
      { model: 'openai:text-embedding-3-small', cache, embedFn: mockEmbed },
    );
    assert.equal(embedApiCalls, 1, 'Embedding cache must survive L1 eviction via L2 disk persistence');
    assert.equal(run3.cacheHits, 1);
    assert.deepEqual(run3.vectors[0], run1.vectors[0]);
  });
});

test('lookupCrossrefDoiMetadata negatively caches HTTP 404 DOIs for 1h while NEVER negatively caching transient HTTP 503 errors', async () => {
  await withTempDir('council-doi-cache-', async (dir) => {
    let nowMs = 5_000_000;
    const cache = new TwoTierCache<unknown>({
      namespace: 'academic-meta-test',
      diskDir: dir,
      defaultTtlMs: 7 * 24 * 60 * 60_000,
      defaultSwrMs: 24 * 60 * 60_000,
      negativeTtlMs: 60 * 60_000,
      registerGlobally: false,
      nowFn: () => nowMs,
    });

    // A) HTTP 404 DOI -> negatively cached within 1h TTL (0 repeat fetches)
    let fetch404Count = 0;
    const fetch404 = (async () => {
      fetch404Count += 1;
      return new Response('Resource not found.', { status: 404 });
    }) as typeof fetch;

    const miss1 = await lookupCrossrefDoiMetadata('10.9999/nonexistent-doi', {
      fetchImpl: fetch404,
      cache,
    });
    assert.equal(miss1?.found, false);
    assert.equal(fetch404Count, 1);

    // 30 minutes later: still within 1h negative TTL -> 0 network calls
    nowMs += 30 * 60_000;
    const miss2 = await lookupCrossrefDoiMetadata('10.9999/nonexistent-doi', {
      fetchImpl: fetch404,
      cache,
    });
    assert.equal(miss2?.found, false);
    assert.equal(fetch404Count, 1, '404 DOI must be served from negative cache within 1h TTL');
    assert.equal(cache.getStats().negativeHits, 1);

    // 31 minutes later (total 61m > 1h): negative entry expired -> re-fetches
    nowMs += 31 * 60_000;
    await lookupCrossrefDoiMetadata('10.9999/nonexistent-doi', {
      fetchImpl: fetch404,
      cache,
    });
    assert.equal(fetch404Count, 2, 'Expired negative cache entry must re-fetch after 1h TTL');

    // B) Transient HTTP 503 -> MUST NOT be negatively cached; next call retries and succeeds
    let fetch503Count = 0;
    const fetch503ThenOk = (async () => {
      fetch503Count += 1;
      if (fetch503Count === 1) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          message: {
            'is-referenced-by-count': 128,
            'container-title': ['Science'],
            published: { 'date-parts': [[2024]] },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const transient = await lookupCrossrefDoiMetadata('10.1126/science.abc1234', {
      fetchImpl: fetch503ThenOk,
      cache,
    });
    assert.equal(transient, null);
    assert.equal(fetch503Count, 1);

    const recovered = await lookupCrossrefDoiMetadata('10.1126/science.abc1234', {
      fetchImpl: fetch503ThenOk,
      cache,
    });
    assert.equal(fetch503Count, 2, 'Transient HTTP 503 must NEVER be negatively cached');
    assert.equal(recovered?.found, true);
    assert.equal(recovered?.venue, 'Science');
    assert.equal(recovered?.citationCount, 128);

    // Subsequent call for the now-resolved DOI hits positive cache (0 fetches)
    const cachedHit = await lookupCrossrefDoiMetadata('10.1126/science.abc1234', {
      fetchImpl: fetch503ThenOk,
      cache,
    });
    assert.equal(fetch503Count, 2);
    assert.equal(cachedHit?.venue, 'Science');
  });
});


// ===========================================================================
// 6. Hardening Regressions (clear() Generation Guard, Stale Stats, NLI Scoping)
// ===========================================================================

test('TwoTierCache.clear() prevents in-flight pre-clear fetches from re-populating the cleared cache and settles waiters', async () => {
  await withTempDir('council-clear-gen-', async (dir) => {
    const cache = new TwoTierCache<{ v: number }>({
      namespace: 'clear-gen-test',
      diskDir: dir,
      persistToDisk: false,
      registerGlobally: false,
    });

    let finishFetch!: (val: { v: number }) => void;
    const fetchPromise = new Promise<{ v: number }>((resolve) => {
      finishFetch = resolve;
    });

    // Fetcher intentionally ignores AbortSignal to simulate a non-cancellable upstream
    const waiter = cache.singleflight('stale-write-key', async () => fetchPromise);

    // Clear while in-flight
    cache.clear();

    // Waiter must settle immediately with AbortError (never hang)
    await assert.rejects(
      () => waiter,
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );

    // Upstream resolves AFTER clear() -> MUST NOT re-populate the cleared cache
    finishFetch({ v: 999 });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(cache.get('stale-write-key'), undefined, 'Pre-clear in-flight fetch must not re-populate cleared cache');
    assert.equal(cache.getStats().entries, 0);
  });
});

test('modelGateway counts stale-while-revalidate hits exactly once (no double-counted getWithMeta)', async () => {
  await withTempProviderAndLedger(async ({ cacheDir }) => {
    setProviderKey('openai', { apiKey: 'sk-openai-swr-test-1234567890' });
    let nowMs = 2_000_000;
    const swrCache = createLlmResponseCache({
      namespace: 'llm-swr-single-count',
      diskDir: cacheDir,
      defaultTtlMs: 1_000,
      defaultSwrMs: 10_000,
      persistToDisk: false,
      registerGlobally: false,
      nowFn: () => nowMs,
    });
    const breaker = new ProviderCircuitBreaker();

    let upstreamCalls = 0;
    const okFetch = (async () => {
      upstreamCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ ok: upstreamCalls }) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1_000, completion_tokens: 100, total_tokens: 1_100 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    // Warm cache with 1s fresh TTL + 10s SWR window
    await callGeminiWithThinkingFallback({
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      systemInstruction: 'Return JSON.',
      contents: 'SWR single-count test',
      responseMimeType: 'application/json',
      stage: 'rerank',
      circuitBreaker: breaker,
      fetchImpl: okFetch,
      responseCache: swrCache,
    });

    // Advance past rerank TTL (6h) into the 10s SWR window
    nowMs += LLM_CACHE_TTL_MS.rerank + 1_000;
    const staleRes = await callGeminiWithThinkingFallback({
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      systemInstruction: 'Return JSON.',
      contents: 'SWR single-count test',
      responseMimeType: 'application/json',
      stage: 'rerank',
      circuitBreaker: breaker,
      fetchImpl: okFetch,
      responseCache: swrCache,
    });
    assert.equal(staleRes.cacheHit, true);
    assert.equal(staleRes.cacheSource, 'stale');
    const stats = swrCache.getStats();
    assert.equal(stats.hits, 1, 'Stale hit must be counted exactly once, not twice');
    assert.equal(stats.staleServed, 1, 'staleServed must be counted exactly once, not twice');
  });
});

test('runHybridClaimVerification skips redundant cachedPrefix on single-batch runs and excludes uncited evidence on multi-batch runs', async () => {
  const prefixCache = new PromptPrefixCache();
  const evCited = makeEvidence('ev-1', 'Cited Oncology Trial', 'HR 0.72 (p=0.004).');
  const evUncited = makeEvidence('ev-99', 'Unrelated Botany Paper', 'Chlorophyll absorption spectrum.');
  const evidenceById = new Map<string, EvidenceRecord>([
    ['ev-1', evCited],
    ['ev-99', evUncited],
  ]);

  // Single-batch run (2 claims, maxClaimsPerBatch=4 -> 1 batch): should NOT attach redundant cachedPrefix
  const singleBatchPrefixes: Array<string | undefined> = [];
  await runHybridClaimVerification({
    topic: 'Oncology',
    claims: Array.from({ length: 2 }, (_, i) => ({
      claimId: `single-${i + 1}`,
      sectionSlug: 'results',
      sectionTitle: 'Results',
      claimText: `Oncology benefit statement #${i + 1} [ev-1].`,
      cited: true,
      evidenceId: 'ev-1',
      isFactualAssertion: true,
      factualSignals: ['clinical_outcome'],
      charOffset: i * 50,
    })),
    evidenceById,
    model: 'openai:gpt-4o-mini',
    auditorName: 'nli-test',
    checkedAt: new Date().toISOString(),
    maxClaimsPerBatch: 4,
    enableLocalFastPath: false,
    classifyTier: () => 1,
    prefixCache,
    callModel: async (p) => {
      singleBatchPrefixes.push(p.cachedPrefix?.content);
      return {
        text: JSON.stringify({
          results: [
            { claimIndex: 0, verdict: 'supported', auditorNote: 'OK' },
            { claimIndex: 1, verdict: 'supported', auditorNote: 'OK' },
          ],
        }),
        usedModel: p.model,
        durationMs: 1,
      };
    },
  });
  assert.deepEqual(singleBatchPrefixes, [undefined], 'Single-batch NLI must skip redundant cachedPrefix');

  // Multi-batch run (5 claims, maxClaimsPerBatch=4 -> 2 batches): cachedPrefix must include ev-1 and exclude uncited ev-99
  const multiBatchPrefixes: string[] = [];
  await runHybridClaimVerification({
    topic: 'Oncology',
    claims: Array.from({ length: 5 }, (_, i) => ({
      claimId: `multi-${i + 1}`,
      sectionSlug: 'results',
      sectionTitle: 'Results',
      claimText: `Oncology benefit statement #${i + 1} [ev-1].`,
      cited: true,
      evidenceId: 'ev-1',
      isFactualAssertion: true,
      factualSignals: ['clinical_outcome'],
      charOffset: i * 50,
    })),
    evidenceById,
    model: 'openai:gpt-4o-mini',
    auditorName: 'nli-test',
    checkedAt: new Date().toISOString(),
    maxClaimsPerBatch: 4,
    enableLocalFastPath: false,
    classifyTier: () => 1,
    prefixCache,
    callModel: async (p) => {
      multiBatchPrefixes.push(p.cachedPrefix?.content ?? '');
      return {
        text: JSON.stringify({
          results: Array.from({ length: 4 }, (_, idx) => ({
            claimIndex: idx,
            verdict: 'supported',
            auditorNote: 'OK',
          })),
        }),
        usedModel: p.model,
        durationMs: 1,
      };
    },
  });
  assert.equal(multiBatchPrefixes.length, 2);
  assert.equal(multiBatchPrefixes[0], multiBatchPrefixes[1]);
  assert.ok(multiBatchPrefixes[0].includes('Cited Oncology Trial'));
  assert.equal(
    multiBatchPrefixes[0].includes('Unrelated Botany Paper'),
    false,
    'Multi-batch NLI cachedPrefix must exclude uncited evidence records',
  );
});

// ===========================================================================
// 7. Disk-Indexed L2, Append-Only Log, Compaction & Corrupted Tail Regressions
// ===========================================================================

test('TwoTierCache L2 disk index does not pin evicted L1 value references in RAM and serves evicted keys via targeted disk reads', async () => {
  await withTempDir('council-l2-evict-ram-', async (dir) => {
    const cache = new TwoTierCache<{ id: number; tag: string; blob: string }>({
      namespace: 'l2-index-evict',
      diskDir: dir,
      maxEntries: 500,
      maxBytes: 120_000, // ~120 KB L1 budget
      maxDiskEntries: 500,
      maxDiskBytes: 16 * 1024 * 1024,
      flushDebounceMs: 2_000,
      persistToDisk: true,
      registerGlobally: false,
    });

    const firstObj = { id: 0, tag: 'original-disk-value', blob: 'A'.repeat(16_000) };
    cache.set('k-0', firstObj);
    for (let i = 1; i < 60; i += 1) {
      cache.set(`k-${i}`, { id: i, tag: `row-${i}`, blob: 'B'.repeat(16_000) });
    }
    cache.flushToDiskSync();

    const stats = cache.getStats();
    assert.ok(stats.bytesUsed <= 120_000, `L1 bytesUsed (${stats.bytesUsed}) must stay within 120 KB budget`);
    assert.ok(stats.evictions >= 50, `Expected >=50 L1 evictions, got ${stats.evictions}`);
    assert.equal(stats.diskEntries, 60, 'All 60 entries must remain indexed on L2 disk');

    // Mutate the original JS object in memory. If L2 still pinned the object reference in RAM,
    // reading k-0 back would return 'mutated-in-ram' instead of reading from disk.
    firstObj.tag = 'mutated-in-ram';

    const hit = cache.getWithMeta('k-0');
    assert.equal(hit.hit, true);
    assert.equal(hit.tier, 'L2');
    assert.equal(hit.value?.id, 0);
    assert.equal(
      hit.value?.tag,
      'original-disk-value',
      'Evicted L1 value must be read fresh from L2 disk rather than pinned by JS reference in RAM',
    );
  });
});

test('TwoTierCache append-only log, tombstone deletion, UTF-8 byte offsets, and compaction preserve durability across reloads', async () => {
  await withTempDir('council-l2-append-compact-', async (dir) => {
    const cache1 = new TwoTierCache<{ v: number; label: string; pad: string }>({
      namespace: 'append-compact',
      diskDir: dir,
      maxEntries: 200,
      maxBytes: 10 * 1024 * 1024,
      maxDiskEntries: 200,
      maxDiskBytes: 32 * 1024 * 1024,
      flushDebounceMs: 0, // immediate append-only mode
      persistToDisk: true,
      registerGlobally: false,
    });

    const unicodeKey = 'ключ-αβγ-émoji-🚀';
    cache1.set(unicodeKey, { v: 1, label: 'initial-日本語-🧪', pad: 'p'.repeat(4000) });
    cache1.set('delete-me', { v: 10, label: 'to-be-deleted', pad: 'd'.repeat(4000) });
    cache1.set('overwrite-me', { v: 1, label: 'v1', pad: 'o'.repeat(4000) });

    // Overwrite and delete to accumulate dead bytes + tombstones in append-only log
    for (let i = 2; i <= 40; i += 1) {
      cache1.set('overwrite-me', { v: i, label: `v${i}-é`, pad: 'o'.repeat(4000) });
    }
    assert.equal(cache1.delete('delete-me'), true);

    // Reload BEFORE compaction: tombstones & latest overwrites must replay accurately
    const preCompactReload = new TwoTierCache<{ v: number; label: string; pad: string }>({
      namespace: 'append-compact',
      diskDir: dir,
      flushDebounceMs: 2_000,
      persistToDisk: true,
      registerGlobally: false,
    });
    assert.equal(preCompactReload.get('delete-me'), undefined, 'Tombstoned key must not resurrect on reload');
    assert.equal(preCompactReload.get('overwrite-me')?.v, 40, 'Latest appended overwrite must win on reload');
    assert.equal(
      preCompactReload.get(unicodeKey)?.label,
      'initial-日本語-🧪',
      'Multi-byte UTF-8 keys & payloads must resolve exact byte offsets from disk',
    );

    const filePath = cache1.getDiskFilePath();
    const sizeBeforeCompact = fs.statSync(filePath).size;
    assert.equal(cache1.compactDiskSync(), true);
    const sizeAfterCompact = fs.statSync(filePath).size;
    assert.ok(
      sizeAfterCompact < sizeBeforeCompact * 0.25,
      `Compaction must reclaim dead append bytes (before=${sizeBeforeCompact}, after=${sizeAfterCompact})`,
    );

    // Reload AFTER compaction: all live keys intact, deleted key absent
    const postCompactReload = new TwoTierCache<{ v: number; label: string; pad: string }>({
      namespace: 'append-compact',
      diskDir: dir,
      flushDebounceMs: 2_000,
      persistToDisk: true,
      registerGlobally: false,
    });
    assert.equal(postCompactReload.get('delete-me'), undefined);
    assert.equal(postCompactReload.get('overwrite-me')?.v, 40);
    assert.equal(postCompactReload.get(unicodeKey)?.label, 'initial-日本語-🧪');
    assert.equal(postCompactReload.getStats().diskEntries, 2);
  });
});

test('TwoTierCache concurrent delete() and clear() generation fencing prevents stale L2 disk writes', async () => {
  await withTempDir('council-l2-gen-fence-', async (dir) => {
    const cache = new TwoTierCache<{ v: number }>({
      namespace: 'l2-gen-fence',
      diskDir: dir,
      flushDebounceMs: 0,
      persistToDisk: true,
      registerGlobally: false,
    });

    // Seed disk with initial value, then trigger singleflight on a different key while deleting
    cache.set('k-del', { v: 1 });
    let finishFetch!: (val: { v: number }) => void;
    const fetchPromise = new Promise<{ v: number }>((resolve) => {
      finishFetch = resolve;
    });

    const waiter = cache.singleflight('k-race', async () => fetchPromise);
    cache.delete('k-race');
    cache.delete('k-del');

    await assert.rejects(
      () => waiter,
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );

    finishFetch({ v: 777 });
    await new Promise((r) => setTimeout(r, 15));
    cache.flushToDiskSync();

    const reloaded = new TwoTierCache<{ v: number }>({
      namespace: 'l2-gen-fence',
      diskDir: dir,
      persistToDisk: true,
      registerGlobally: false,
    });
    assert.equal(reloaded.get('k-race'), undefined, 'Fenced in-flight fetch must never persist to L2 disk');
    assert.equal(reloaded.get('k-del'), undefined, 'Deleted key must remain absent on L2 disk reload');
  });
});

test('TwoTierCache tolerates a corrupted partial tail line without trailing newline and heals cleanly on subsequent appends', async () => {
  await withTempDir('council-l2-corrupt-tail-', async (dir) => {
    const cache1 = new TwoTierCache<{ seq: number; text: string }>({
      namespace: 'corrupt-tail',
      diskDir: dir,
      flushDebounceMs: 0,
      persistToDisk: true,
      registerGlobally: false,
    });

    cache1.set('k1', { seq: 1, text: 'first-valid' });
    cache1.set('k2', { seq: 2, text: 'second-valid' });
    cache1.flushToDiskSync();

    // Simulate crash mid-write: append truncated JSON WITHOUT a trailing newline
    const filePath = cache1.getDiskFilePath();
    fs.appendFileSync(filePath, '{"key":"k3","value":{"seq":3,"text":"trunca', 'utf8');

    const cache2 = new TwoTierCache<{ seq: number; text: string }>({
      namespace: 'corrupt-tail',
      diskDir: dir,
      flushDebounceMs: 2_000,
      persistToDisk: true,
      registerGlobally: false,
    });
    assert.deepEqual(cache2.get('k1'), { seq: 1, text: 'first-valid' });
    assert.deepEqual(cache2.get('k2'), { seq: 2, text: 'second-valid' });
    assert.equal(cache2.get('k3'), undefined, 'Truncated tail record must be safely ignored');

    // Subsequent writes after recovery must persist cleanly without concatenating onto broken tail
    cache2.set('k4', { seq: 4, text: 'after-recovery' });
    cache2.flushToDiskSync();

    const cache3 = new TwoTierCache<{ seq: number; text: string }>({
      namespace: 'corrupt-tail',
      diskDir: dir,
      persistToDisk: true,
      registerGlobally: false,
    });
    assert.deepEqual(cache3.get('k1'), { seq: 1, text: 'first-valid' });
    assert.deepEqual(cache3.get('k2'), { seq: 2, text: 'second-valid' });
    assert.deepEqual(cache3.get('k4'), { seq: 4, text: 'after-recovery' });
    assert.equal(cache3.getStats().diskEntries, 3);
  });
});

test('TwoTierCache debounced delete -> set -> delete and delete -> set -> LRU evict never resurrect stale on-disk values', async () => {
  await withTempDir('council-l2-no-resurrect-', async (dir) => {
    // Scenario A: delete -> set -> delete before flush (with another live key present)
    const cacheA = new TwoTierCache<string>({
      namespace: 'no-resurrect-delete',
      diskDir: dir,
      maxEntries: 10,
      maxDiskEntries: 10,
      flushDebounceMs: 60_000,
      persistToDisk: true,
      registerGlobally: false,
    });
    cacheA.set('anchor', 'keep-alive');
    cacheA.set('target', 'v1-on-disk');
    cacheA.flushToDiskSync();

    // Debounced sequence without intermediate flush:
    assert.equal(cacheA.delete('target'), true);
    cacheA.set('target', 'v2-buffered');
    assert.equal(cacheA.delete('target'), true);
    cacheA.flushToDiskSync();

    const reloadA = new TwoTierCache<string>({
      namespace: 'no-resurrect-delete',
      diskDir: dir,
      maxEntries: 10,
      maxDiskEntries: 10,
      persistToDisk: true,
      registerGlobally: false,
    });
    assert.equal(reloadA.get('anchor'), 'keep-alive');
    assert.equal(
      reloadA.get('target'),
      undefined,
      'v1-on-disk must NOT resurrect after debounced delete -> set -> delete',
    );

    // Scenario B: delete -> set -> LRU eviction before flush
    const cacheB = new TwoTierCache<string>({
      namespace: 'no-resurrect-evict',
      diskDir: dir,
      maxEntries: 2,
      maxDiskEntries: 2,
      flushDebounceMs: 60_000,
      persistToDisk: true,
      registerGlobally: false,
    });
    cacheB.set('k-target', 'v1-on-disk');
    cacheB.set('k-other', 'other-v1');
    cacheB.flushToDiskSync();

    // Delete k-target (queues tombstone), re-insert it, then push 2 newer keys to evict k-target from L2
    assert.equal(cacheB.delete('k-target'), true);
    cacheB.set('k-target', 'v2-buffered');
    cacheB.set('k-new-1', 'new-1');
    cacheB.set('k-new-2', 'new-2');
    cacheB.flushToDiskSync();

    const reloadB = new TwoTierCache<string>({
      namespace: 'no-resurrect-evict',
      diskDir: dir,
      maxEntries: 2,
      maxDiskEntries: 2,
      persistToDisk: true,
      registerGlobally: false,
    });
    assert.equal(
      reloadB.get('k-target'),
      undefined,
      'v1-on-disk must NOT resurrect after debounced delete -> set -> LRU eviction',
    );
    assert.equal(reloadB.get('k-new-1'), 'new-1');
    assert.equal(reloadB.get('k-new-2'), 'new-2');
  });
});

test('TwoTierCache.compactDiskSync drops dangling l2Index entries if source file was externally removed and exit flush skips deleted temp dirs', async () => {
  await withTempDir('council-l2-missing-src-', async (dir) => {
    const cache = new TwoTierCache<string>({
      namespace: 'missing-source',
      diskDir: dir,
      flushDebounceMs: 60_000,
      persistToDisk: true,
      registerGlobally: false,
    });
    cache.set('k1', 'v1');
    cache.set('k2', 'v2');
    cache.flushToDiskSync();
    assert.equal(cache.getStats().diskEntries, 2);

    // Simulate external deletion of the backing NDJSON file
    fs.unlinkSync(cache.getDiskFilePath());
    assert.equal(cache.compactDiskSync(), true);
    assert.equal(cache.getStats().diskEntries, 0, 'Dangling l2Index entries must be pruned when source file is missing');
    assert.equal(cache.getStats().diskBytes, 0);
  });

  // Verify flushForProcessExitSync does not recreate a removed temp dir directly under os.tmpdir()
  const ephemeralDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-exit-skip-'));
  const cache = new TwoTierCache<string>({
    namespace: 'exit-skip',
    diskDir: ephemeralDir,
    flushDebounceMs: 60_000,
    persistToDisk: true,
    registerGlobally: false,
  });
  cache.set('k1', 'pending-value');
  fs.rmSync(ephemeralDir, { recursive: true, force: true });
  cache.flushForProcessExitSync();
  assert.equal(
    fs.existsSync(ephemeralDir),
    false,
    'Exit flush must not recreate an explicitly removed temporary directory',
  );
});
