import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import {
  CyclicDagError,
  InvalidStateTransitionError,
  StormRoundtableStateMachine,
  classifyModelTier,
  executeStormDag,
  resolveStormModelCascade,
  validateAndSortDag,
  type StormDagNodeSpec,
} from './stormStateMachine';
import {
  CircuitBreakerOpenError,
  ProviderCircuitBreaker,
  computeExponentialBackoffWithJitterMs,
} from './providerCircuitBreaker';
import {
  PromptPrefixCache,
  buildSharedPdfPrefixContext,
} from './promptPrefixCache';
import { runStormPeerReviewWithLLM, type StructuredModelCallParams } from '../scholarlyPipeline';
import {
  callAnthropicCompletion,
  callOpenAiCompatCompletion,
} from '../llmProviderClient';
import { callGeminiWithThinkingFallback } from './modelGateway';
import { runWithTelemetryContext } from './engineUtils';
import {
  BudgetExceededError,
  clearSessionUsageCache,
  getSessionUsageSummary,
  hasRecordedIdempotencyKey,
  loadSessionUsageLedger,
  setCostLedgerRootDirForTests,
} from '../costLedger';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import {
  createCouncilSession,
  registerSessionAbortController,
  removeCouncilSession,
  stopChatResearch,
} from '../councilEngine';

function makeEvidence(id: string, title: string, excerpt: string): EvidenceRecord {
  return {
    id,
    title,
    url: `https://example.org/${id}`,
    provider: 'openalex',
    query: 'oncology endpoint validation',
    rawSnippet: excerpt,
    fullTextExcerpt: excerpt,
    extractedFacts: [excerpt],
    retrievedBy: 'scout-1',
    epistemicTier: 1,
    publicationYear: 2025,
    doi: `10.1000/${id}`,
    retrievedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeMinimalSession(id: string): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    topic: 'Clinical Trial Verification',
    createdAt: now,
    updatedAt: now,
    status: 'running',
    orchestrationStage: 'synthesizing',
    evidence: [],
    claims: [],
    findings: [],
    messages: [],
    activityLog: [],
    liveActivities: [],
    members: [],
    agents: [],
    thinkingLevel: 'medium',
  } as unknown as CouncilSession;
}

function withTempLedgerRoot(fn: (root: string) => void | Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storm-invariants-ledger-'));
  setCostLedgerRootDirForTests(dir);
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      setCostLedgerRootDirForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

function withTempProviderVault(fn: () => void | Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storm-invariants-keys-'));
  setProviderKeyStorePathForTests(path.join(dir, 'provider_keys.json'));
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      setProviderKeyStorePathForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

// ===========================================================================
// 1. Deterministic STORM Finite State Machine
// ===========================================================================

test('StormRoundtableStateMachine enforces deterministic transitions and rejects illegal jumps', () => {
  const fsm = new StormRoundtableStateMachine();
  assert.equal(fsm.state, 'IDLE');

  // Illegal jump IDLE -> SYNTHESIZING must throw InvalidStateTransitionError
  assert.throws(
    () => fsm.transition('SYNTHESIZING', 'skip stages'),
    (err: unknown) =>
      err instanceof InvalidStateTransitionError &&
      err.from === 'IDLE' &&
      err.to === 'SYNTHESIZING',
  );
  assert.equal(fsm.state, 'IDLE');
  assert.equal(fsm.transitions.length, 0);

  // Legal full lifecycle: IDLE -> INIT -> DECOMPOSING -> CRITIQUING -> SYNTHESIZING -> COMPLETED
  fsm.transition('INIT', 'init');
  fsm.transition('DECOMPOSING', 'knights');
  fsm.transition('CRITIQUING', 'rooks');
  fsm.transition('SYNTHESIZING', 'bishop');
  fsm.transition('COMPLETED', 'done');

  assert.equal(fsm.state, 'COMPLETED');
  assert.deepEqual(
    fsm.transitions.map((t) => `${t.from}->${t.to}`),
    [
      'IDLE->INIT',
      'INIT->DECOMPOSING',
      'DECOMPOSING->CRITIQUING',
      'CRITIQUING->SYNTHESIZING',
      'SYNTHESIZING->COMPLETED',
    ],
  );

  // Terminal state COMPLETED cannot transition anywhere
  assert.throws(
    () => fsm.transition('DECOMPOSING', 're-enter'),
    (err: unknown) =>
      err instanceof InvalidStateTransitionError &&
      err.from === 'COMPLETED' &&
      err.to === 'DECOMPOSING',
  );
});

// ===========================================================================
// 2. Knight & Rook DAG Execution, Parallelism, Cross-Rook Edges & Cycle Guard
// ===========================================================================

test('STORM DAG validator rejects cycles and executor enforces Knight -> parallel Rook -> Bishop ordering', async () => {
  // Cycle detection
  assert.throws(
    () =>
      validateAndSortDag([
        { id: 'rook:a', dependsOn: ['rook:b'] },
        { id: 'rook:b', dependsOn: ['rook:a'] },
      ]),
    (err: unknown) => err instanceof CyclicDagError && err.cycleNodeIds.length === 2,
  );

  // Execution order & true concurrency between independent Rooks
  const timeline: string[] = [];
  let activeRooks = 0;
  let maxConcurrentRooks = 0;

  const nodes: StormDagNodeSpec[] = [
    {
      id: 'knight:prefix',
      piece: 'knight',
      label: 'Knight Prefix',
      dependsOn: [],
      idempotencyKey: 'k1',
      run: async () => {
        timeline.push('start:knight:prefix');
        await new Promise((r) => setTimeout(r, 10));
        timeline.push('end:knight:prefix');
        return 'prefix-ready';
      },
    },
    {
      id: 'knight:claims',
      piece: 'knight',
      label: 'Knight Claims',
      dependsOn: ['knight:prefix'],
      idempotencyKey: 'k2',
      run: async ({ upstreamResults }) => {
        assert.equal(upstreamResults.get('knight:prefix'), 'prefix-ready');
        timeline.push('start:knight:claims');
        await new Promise((r) => setTimeout(r, 10));
        timeline.push('end:knight:claims');
        return ['C1', 'C2'];
      },
    },
    {
      id: 'rook:alpha',
      piece: 'rook',
      label: 'Rook Alpha',
      dependsOn: ['knight:claims'],
      idempotencyKey: 'r1',
      run: async () => {
        activeRooks += 1;
        maxConcurrentRooks = Math.max(maxConcurrentRooks, activeRooks);
        timeline.push('start:rook:alpha');
        await new Promise((r) => setTimeout(r, 25));
        timeline.push('end:rook:alpha');
        activeRooks -= 1;
        return 'alpha-critique';
      },
    },
    {
      id: 'rook:beta',
      piece: 'rook',
      label: 'Rook Beta',
      dependsOn: ['knight:claims'],
      idempotencyKey: 'r2',
      run: async () => {
        activeRooks += 1;
        maxConcurrentRooks = Math.max(maxConcurrentRooks, activeRooks);
        timeline.push('start:rook:beta');
        await new Promise((r) => setTimeout(r, 25));
        timeline.push('end:rook:beta');
        activeRooks -= 1;
        return 'beta-critique';
      },
    },
    {
      id: 'rook:rebuttal',
      piece: 'rook',
      label: 'Rook Rebuttal (depends on Rook Alpha)',
      dependsOn: ['knight:claims', 'rook:alpha'],
      idempotencyKey: 'r3',
      run: async ({ upstreamResults }) => {
        assert.equal(upstreamResults.get('rook:alpha'), 'alpha-critique');
        timeline.push('start:rook:rebuttal');
        await new Promise((r) => setTimeout(r, 10));
        timeline.push('end:rook:rebuttal');
        return 'rebuttal-critique';
      },
    },
    {
      id: 'bishop:synthesis',
      piece: 'bishop',
      label: 'Bishop Synthesis',
      dependsOn: ['rook:alpha', 'rook:beta', 'rook:rebuttal'],
      idempotencyKey: 'b1',
      run: async ({ upstreamResults }) => {
        timeline.push('start:bishop:synthesis');
        assert.equal(upstreamResults.get('rook:rebuttal'), 'rebuttal-critique');
        timeline.push('end:bishop:synthesis');
        return 'verdict';
      },
    },
  ];

  const exec = await executeStormDag({ nodes, concurrency: 4 });
  assert.equal(exec.aborted, false);
  assert.equal(exec.errors.size, 0);
  assert.equal(maxConcurrentRooks, 2, 'Independent Rooks must run concurrently');

  // Knights complete before any Rook starts
  assert.ok(timeline.indexOf('end:knight:claims') < timeline.indexOf('start:rook:alpha'));
  assert.ok(timeline.indexOf('end:knight:claims') < timeline.indexOf('start:rook:beta'));
  // Dependent Rook waits for upstream Rook Alpha
  assert.ok(timeline.indexOf('end:rook:alpha') < timeline.indexOf('start:rook:rebuttal'));
  // Bishop waits for all Rooks
  assert.ok(timeline.indexOf('end:rook:beta') < timeline.indexOf('start:bishop:synthesis'));
  assert.ok(timeline.indexOf('end:rook:rebuttal') < timeline.indexOf('start:bishop:synthesis'));
});

// ===========================================================================
// 3. Model Cascading + Prompt Prefix Caching End-to-End in STORM Roundtable
// ===========================================================================

test('STORM roundtable cascades small model for Knight claims, frontier model for Bishop synthesis, and shares byte-identical PDF prefix cache', async () => {
  assert.equal(classifyModelTier('openai:gpt-4o-mini'), 'small');
  assert.equal(classifyModelTier('gemini-3.1-flash-lite'), 'small');
  assert.equal(classifyModelTier('anthropic:claude-opus-4-5'), 'frontier');
  assert.equal(classifyModelTier('openai:gpt-5'), 'frontier');

  const cascade = resolveStormModelCascade({
    personaModels: ['openai:gpt-4o', 'anthropic:claude-sonnet-4-5'],
    synthesisModel: 'openai:gpt-4o',
    smallModel: 'openai:gpt-4o-mini',
    frontierModel: 'anthropic:claude-opus-4-5',
    personaIds: ['p1', 'p2'],
  });
  assert.equal(cascade.smallModel, 'openai:gpt-4o-mini');
  assert.equal(cascade.frontierModel, 'anthropic:claude-opus-4-5');
  assert.equal(cascade.rookModels.p1, 'openai:gpt-4o');
  assert.equal(cascade.rookModels.p2, 'anthropic:claude-sonnet-4-5');

  const prefixCache = new PromptPrefixCache();
  const capturedCalls: Array<{
    model: string;
    role: 'knight' | 'rook' | 'bishop';
    contents: string;
    prefixKey?: string;
    prefixContent?: string;
    idempotencyKey?: string;
  }> = [];

  const evidence = [
    makeEvidence('ev-2', 'Phase 3 Double-Blind Trial B', 'Observed HR 0.72 (95% CI 0.58-0.89), n=640 across 12 centers.'),
    makeEvidence('ev-1', 'Phase 3 Double-Blind Trial A', 'Observed HR 0.78 (95% CI 0.61-0.96), n=480 with 14% attrition.'),
  ];

  // Confirm canonical ordering produces byte-identical prefix regardless of input evidence order
  const prefixOrder1 = buildSharedPdfPrefixContext({
    topic: 'Novel Oncology Endpoint Validation',
    mainThesis: 'Treatment reduces 24-month progression risk across multicenter trials.',
    evidence: [evidence[0], evidence[1]],
  });
  const prefixOrder2 = buildSharedPdfPrefixContext({
    topic: 'Novel Oncology Endpoint Validation',
    mainThesis: 'Treatment reduces 24-month progression risk across multicenter trials.',
    evidence: [evidence[1], evidence[0]],
  });
  assert.equal(prefixOrder1.prefix.content, prefixOrder2.prefix.content);
  assert.equal(prefixOrder1.prefix.contentHash, prefixOrder2.prefix.contentHash);
  assert.equal(prefixOrder1.prefix.key, prefixOrder2.prefix.key);

  const result = await runStormPeerReviewWithLLM({
    runId: 'run-cascade-test',
    topic: 'Novel Oncology Endpoint Validation',
    mainThesis: 'Treatment reduces 24-month progression risk across multicenter trials [ev-1].',
    branches: [{ topic: 'Clinical Efficacy', subtopics: ['Hazard ratios', 'Attrition bias'] }],
    reportExcerpt:
      'Treatment reduced 24-month progression risk by 24% across multicenter cohorts [ev-1].\n\nSecondary subgroup analyses showed consistent benefit across age strata [ev-2].',
    evidence,
    personaModels: ['openai:gpt-4o'],
    synthesisModel: 'openai:gpt-4o',
    smallModel: 'openai:gpt-4o-mini',
    frontierModel: 'anthropic:claude-opus-4-5',
    prefixCache,
    customPersonas: [
      {
        id: 'rook-stats',
        personaName: 'Biostatistician',
        disciplineLens: 'Clinical Biostatistics',
        mandate: 'Audit hazard ratios, multiplicity, and attrition.',
        reportingStandard: 'CONSORT',
      },
      {
        id: 'rook-rebuttal',
        personaName: 'Regulatory Reviewer',
        disciplineLens: 'Regulatory Science',
        mandate: 'Challenge endpoint validity using prior critique.',
        reportingStandard: 'CONSORT',
      },
    ],
    rookDependencies: {
      'rook-rebuttal': ['rook-stats'],
    },
    callModel: async (call: StructuredModelCallParams) => {
      if (call.systemInstruction.includes('Knight Atomic Claim Decomposer')) {
        capturedCalls.push({
          model: call.model,
          role: 'knight',
          contents: call.contents,
          prefixKey: call.cachedPrefix?.key,
          prefixContent: call.cachedPrefix?.content,
          idempotencyKey: call.idempotencyKey,
        });
        return {
          text: JSON.stringify({
            atomicClaims: [
              {
                id: 'C1',
                text: 'Treatment reduced 24-month progression risk by 24%.',
                paragraphRef: 'P1',
                linkedEvidenceIds: ['ev-1'],
                requiresEvidence: true,
              },
              {
                id: 'C2',
                text: 'Subgroup benefit remained consistent across age strata.',
                paragraphRef: 'P2',
                linkedEvidenceIds: ['ev-2'],
                requiresEvidence: true,
              },
            ],
          }),
          usedModel: call.model,
          durationMs: 12,
        };
      }

      if (call.systemInstruction.includes('Peer-Review Panel Chair')) {
        capturedCalls.push({
          model: call.model,
          role: 'bishop',
          contents: call.contents,
          prefixKey: call.cachedPrefix?.key,
          prefixContent: call.cachedPrefix?.content,
          idempotencyKey: call.idempotencyKey,
        });
        return {
          text: JSON.stringify({
            consensusPoints: ['Attrition in [ev-1] requires ITT sensitivity analysis.'],
            unresolvedTensions: ['Subgroup multiplicity remains unadjusted across [ev-2].'],
            blindSpots: [
              {
                title: 'Missing competing-risks sensitivity table',
                severity: 'high',
                raisedBy: 'Biostatistician',
                description: 'Competing mortality risks were not modeled alongside progression.',
                recommendedFix: 'Add Fine-Gray competing risks analysis anchored to [ev-1].',
                relatedEvidenceIds: ['ev-1'],
              },
            ],
            targetedFollowUpQueries: ['Fine-Gray competing risks oncology endpoint validation'],
          }),
          usedModel: call.model,
          durationMs: 30,
        };
      }

      capturedCalls.push({
        model: call.model,
        role: 'rook',
        contents: call.contents,
        prefixKey: call.cachedPrefix?.key,
        prefixContent: call.cachedPrefix?.content,
        idempotencyKey: call.idempotencyKey,
      });
      return {
        text: JSON.stringify({
          keyCritiques: [
            {
              claim: '14% attrition in Trial A risks informative censoring.',
              severity: 'high',
              paragraphRef: 'P1',
              chunkRef: 'ev-1#c1',
              evidenceIds: ['ev-1'],
              checklistItem: 'CONSORT-16 Intention-to-treat denominator & attrition',
            },
          ],
          blindSpots: ['No tipping-point imputation reported for lost patients.'],
          counterQuestions: ['Does HR remain <1.0 under worst-case imputation?'],
          suggestedQueries: ['tipping point analysis clinical trial attrition'],
          citedEvidenceIds: ['ev-1'],
          verdict: 'revise',
        }),
        usedModel: call.model,
        durationMs: 18,
      };
    },
  });

  // State machine reached COMPLETED cleanly
  assert.equal(result.stateMachineState, 'COMPLETED');
  assert.equal(result.status, 'completed');
  assert.deepEqual(
    result.transitions?.map((t) => t.to),
    ['INIT', 'DECOMPOSING', 'CRITIQUING', 'SYNTHESIZING', 'COMPLETED'],
  );

  // Model cascade verified: Knight -> small, Rooks -> standard, Bishop -> frontier
  const knightCall = capturedCalls.find((c) => c.role === 'knight');
  const rookCalls = capturedCalls.filter((c) => c.role === 'rook');
  const bishopCall = capturedCalls.find((c) => c.role === 'bishop');

  assert.equal(knightCall?.model, 'openai:gpt-4o-mini');
  assert.equal(rookCalls.length, 2);
  assert.ok(rookCalls.every((c) => c.model === 'openai:gpt-4o'));
  assert.equal(bishopCall?.model, 'anthropic:claude-opus-4-5');

  // Shared PDF prompt prefix caching: every call got the exact same byte-identical prefix & key,
  // and Rook contents NEVER duplicates the cached prefix block.
  const allPrefixKeys = new Set(capturedCalls.map((c) => c.prefixKey));
  const allPrefixContents = new Set(capturedCalls.map((c) => c.prefixContent));
  assert.equal(allPrefixKeys.size, 1);
  assert.equal(allPrefixContents.size, 1);
  const sharedPrefixContent = knightCall?.prefixContent ?? '';
  assert.ok(sharedPrefixContent.includes('=== SHARED PDF & EVIDENCE CONTEXT (CACHED PREFIX) ==='));
  for (const rookCall of rookCalls) {
    assert.equal(rookCall.prefixContent, sharedPrefixContent);
    assert.equal(
      rookCall.contents.includes(sharedPrefixContent),
      false,
      'Rook contents must NOT duplicate accessed.prefix.content',
    );
    assert.equal(
      rookCall.contents.includes('=== SHARED PDF & EVIDENCE CONTEXT'),
      false,
      'Rook contents must NOT inline the shared PDF prefix block',
    );
  }
  assert.ok(result.prefixCache);
  assert.equal(result.prefixCache.misses, 1);
  // 1 knight claim call + 2 rook calls + 1 bishop call after knight:pdf-prefix warms cache => >= 4 hits
  assert.ok(result.prefixCache.hits >= 4, `Expected >=4 cache hits, got ${result.prefixCache.hits}`);
  assert.ok(result.prefixCache.estimatedCachedTokensSaved > 0);

  // Every LLM DAG node got a distinct deterministic idempotency key
  const keys = capturedCalls.map((c) => c.idempotencyKey).filter(Boolean);
  assert.equal(new Set(keys).size, capturedCalls.length);
  assert.equal(result.atomicClaims?.length, 2);
});

// ===========================================================================
// 4. Provider Prompt Prefix Wire Format (Anthropic & OpenAI-Compat)
// ===========================================================================

test('Provider wire payloads emit Anthropic ephemeral cache_control and OpenAI prompt_cache_key', async () => {
  await withTempProviderVault(async () => {
    setProviderKey('anthropic', { apiKey: 'sk-ant-test-key-1234567890' });
    setProviderKey('openai', { apiKey: 'sk-openai-test-key-1234567890' });

    const sharedPrefix = {
      key: 'storm-pdf:deadbeef12345678',
      content: '=== SHARED PDF CONTEXT ===\n[ev-1] Full trial PDF excerpt.',
      ttlSeconds: 300,
    };

    // Anthropic wire check
    let anthropicHeaders: Record<string, string> = {};
    let anthropicBody: Record<string, unknown> = {};
    await callAnthropicCompletion({
      model: 'anthropic:claude-opus-4-5',
      systemInstruction: 'You are Bishop synthesis chair.',
      contents: 'Synthesize critiques.',
      cachedPrefix: sharedPrefix,
      circuitBreaker: new ProviderCircuitBreaker(),
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        anthropicHeaders = (init?.headers ?? {}) as Record<string, string>;
        anthropicBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: '{"ok":true}' }],
            usage: { input_tokens: 1200, output_tokens: 100, cache_read_input_tokens: 900 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    assert.equal(anthropicHeaders['anthropic-beta'], 'prompt-caching-2024-07-31');
    assert.ok(Array.isArray(anthropicBody.system));
    const systemBlocks = anthropicBody.system as Array<Record<string, unknown>>;
    assert.equal(systemBlocks[0].text, sharedPrefix.content);
    assert.deepEqual(systemBlocks[0].cache_control, { type: 'ephemeral' });

    // OpenAI-compat wire check
    let openAiBody: Record<string, unknown> = {};
    await callOpenAiCompatCompletion({
      model: 'openai:gpt-4o-mini',
      systemInstruction: 'You are STORM Knight.',
      contents: 'Decompose claims.',
      cachedPrefix: sharedPrefix,
      circuitBreaker: new ProviderCircuitBreaker(),
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        openAiBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"claims":[]}' }, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 80,
              total_tokens: 1080,
              prompt_tokens_details: { cached_tokens: 800 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    assert.equal(openAiBody.prompt_cache_key, sharedPrefix.key);
    const openAiMsgs = openAiBody.messages as Array<{ role: string; content: string }>;
    assert.equal(openAiMsgs[0].role, 'system');
    assert.ok(openAiMsgs[0].content.startsWith(sharedPrefix.content));
  });
});

// ===========================================================================
// 5. Circuit Breaker + Exponential Backoff with Jitter for Provider 429s
// ===========================================================================

test('ProviderCircuitBreaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED/OPEN and computes jittered exponential backoff', () => {
  // Deterministic exponential backoff + equal/full jitter + Retry-After floor
  const eqMin = computeExponentialBackoffWithJitterMs({
    attempt: 2,
    baseDelayMs: 500,
    maxDelayMs: 10_000,
    jitterMode: 'equal',
    random: () => 0,
  });
  const eqMax = computeExponentialBackoffWithJitterMs({
    attempt: 2,
    baseDelayMs: 500,
    maxDelayMs: 10_000,
    jitterMode: 'equal',
    random: () => 1,
  });
  // attempt=2 -> expCap = 500 * 2^2 = 2000 -> equal jitter in [1000, 2000]
  assert.equal(eqMin, 1000);
  assert.equal(eqMax, 2000);

  const fullMid = computeExponentialBackoffWithJitterMs({
    attempt: 3,
    baseDelayMs: 500,
    maxDelayMs: 10_000,
    jitterMode: 'full',
    random: () => 0.5,
  });
  assert.equal(fullMid, 2000);

  // Retry-After floor honored with bounded positive jitter
  const withRetryAfter = computeExponentialBackoffWithJitterMs({
    attempt: 0,
    baseDelayMs: 500,
    maxDelayMs: 10_000,
    retryAfterMs: 4_000,
    random: () => 0.5,
  });
  assert.ok(withRetryAfter >= 4_000 && withRetryAfter <= 5_000);

  // Circuit breaker state machine with virtual clock
  let now = 1_000;
  const breaker = new ProviderCircuitBreaker(
    {
      failureThreshold: 2,
      openDurationMs: 5_000,
      maxOpenDurationMs: 30_000,
      halfOpenMaxProbes: 1,
    },
    { nowFn: () => now },
  );

  assert.equal(breaker.getSnapshot('openai').state, 'CLOSED');
  breaker.acquire('openai');
  breaker.record429('openai', { error: '429 rate limit' });
  assert.equal(breaker.getSnapshot('openai').state, 'CLOSED');

  breaker.acquire('openai');
  breaker.record429('openai', { error: '429 rate limit' });
  assert.equal(breaker.getSnapshot('openai').state, 'OPEN');

  // Fail-fast while OPEN
  assert.throws(
    () => breaker.acquire('openai'),
    (err: unknown) => err instanceof CircuitBreakerOpenError && err.provider === 'openai',
  );

  // Advance clock past cooldown -> HALF_OPEN allows 1 probe, blocks 2nd concurrent call
  now += 5_001;
  const probe1 = breaker.acquire('openai');
  assert.equal(probe1.isHalfOpenProbe, true);
  assert.equal(breaker.getSnapshot('openai').state, 'HALF_OPEN');
  assert.throws(() => breaker.acquire('openai'), CircuitBreakerOpenError);

  // Failed HALF_OPEN probe immediately re-opens with escalated cooldown (10s)
  breaker.record429('openai', { error: '429 still limited' });
  assert.equal(breaker.getSnapshot('openai').state, 'OPEN');
  assert.equal(breaker.getSnapshot('openai').openedUntilMs, now + 10_000);

  // Advance past escalated cooldown -> HALF_OPEN probe succeeds -> CLOSED
  now += 10_001;
  breaker.acquire('openai');
  breaker.recordSuccess('openai');
  const closed = breaker.getSnapshot('openai');
  assert.equal(closed.state, 'CLOSED');
  assert.equal(closed.consecutiveFailures, 0);
  assert.equal(closed.openCount, 0);
});

test('Circuit breaker fails fast on OPEN without hitting upstream fetch and recovers via jittered 429 retries', async () => {
  await withTempProviderVault(async () => {
    setProviderKey('openai', { apiKey: 'sk-openai-test-key-1234567890' });
    const breaker = new ProviderCircuitBreaker({
      failureThreshold: 2,
      openDurationMs: 60_000,
    });

    let fetchCalls = 0;
    // First call: 429 -> 429 -> trips circuit on 2nd failure (max429Retries: 1 => 2 total attempts)
    await assert.rejects(
      () =>
        callOpenAiCompatCompletion({
          model: 'openai:gpt-4o',
          systemInstruction: 'sys',
          contents: 'hello',
          max429Retries: 1,
          retryBaseDelayMs: 10,
          retryMaxDelayMs: 20,
          circuitBreaker: breaker,
          randomFn: () => 0.1,
          fetchImpl: (async () => {
            fetchCalls += 1;
            return new Response('rate limited', { status: 429 });
          }) as typeof fetch,
        }),
      /HTTP 429|Circuit breaker OPEN/,
    );

    assert.equal(fetchCalls, 2);
    assert.equal(breaker.getSnapshot('openai').state, 'OPEN');

    // Next call MUST fail fast with CircuitBreakerOpenError without calling fetch at all
    await assert.rejects(
      () =>
        callOpenAiCompatCompletion({
          model: 'openai:gpt-4o',
          systemInstruction: 'sys',
          contents: 'hello again',
          circuitBreaker: breaker,
          fetchImpl: (async () => {
            fetchCalls += 1;
            return new Response('should not be reached', { status: 200 });
          }) as typeof fetch,
        }),
      CircuitBreakerOpenError,
    );
    assert.equal(fetchCalls, 2, 'OPEN circuit breaker must make 0 upstream fetch calls');
  });
});

// ===========================================================================
// 6. Immediate Cancellation Propagation (Direct AbortSignal + stopChatResearch)
// ===========================================================================

test('Aborting a STORM run kills in-flight BYOK HTTP requests immediately and skips downstream DAG nodes', async () => {
  await withTempProviderVault(async () => {
    setProviderKey('openai', { apiKey: 'sk-openai-test-key-1234567890' });

    const controller = new AbortController();
    let upstreamSignalAborted = false;
    let bishopCalled = false;
    let fetchStartedResolve!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      fetchStartedResolve = resolve;
    });

    const hangingByokFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      fetchStartedResolve();
      return new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal;
        if (sig?.aborted) {
          upstreamSignalAborted = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        sig?.addEventListener(
          'abort',
          () => {
            upstreamSignalAborted = true;
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true },
        );
      });
    }) as typeof fetch;

    const breaker = new ProviderCircuitBreaker();
    const runPromise = runStormPeerReviewWithLLM({
      runId: 'run-abort-test',
      topic: 'Abort Propagation Test',
      mainThesis: 'Testing immediate cancellation.',
      branches: [{ topic: 'Methodology', subtopics: ['Controls'] }],
      evidence: [makeEvidence('ev-1', 'Study 1', 'Excerpt 1')],
      personaModels: ['openai:gpt-4o'],
      synthesisModel: 'openai:gpt-4o',
      smallModel: 'openai:gpt-4o-mini',
      signal: controller.signal,
      customPersonas: [
        {
          id: 'rook-1',
          personaName: 'Methodologist',
          disciplineLens: 'Methods',
          mandate: 'Critique methods.',
        },
      ],
      callModel: async (params) => {
        if (params.systemInstruction.includes('Knight Atomic Claim Decomposer')) {
          return {
            text: JSON.stringify({
              atomicClaims: [
                { id: 'C1', text: 'Claim 1', paragraphRef: 'P1', linkedEvidenceIds: ['ev-1'], requiresEvidence: true },
              ],
            }),
            usedModel: params.model,
            durationMs: 2,
          };
        }
        if (params.systemInstruction.includes('Peer-Review Panel Chair')) {
          bishopCalled = true;
          return { text: '{}', usedModel: params.model, durationMs: 2 };
        }
        // Rook calls real BYOK OpenAI client with hanging fetch
        const res = await callOpenAiCompatCompletion({
          model: params.model,
          systemInstruction: params.systemInstruction,
          contents: params.contents,
          signal: params.signal,
          circuitBreaker: breaker,
          fetchImpl: hangingByokFetch,
        });
        return { text: res.text, usedModel: res.usedModel, durationMs: res.durationMs };
      },
    });

    await fetchStarted;
    const t0 = Date.now();
    controller.abort();
    const outcome = await runPromise;
    const elapsedMs = Date.now() - t0;

    assert.equal(upstreamSignalAborted, true, 'In-flight BYOK fetch AbortSignal must fire immediately');
    assert.ok(elapsedMs < 500, `Expected immediate abort (<500ms), took ${elapsedMs}ms`);
    assert.equal(bishopCalled, false, 'Downstream Bishop node must never run after abort');
    assert.equal(outcome.stateMachineState, 'ABORTED');
  });
});

test('stopChatResearch propagates abort immediately to registered auxiliary STORM controllers', () => {
  const session = createCouncilSession({
    title: 'Stop Abort Propagation Test',
    researchBrief: 'Verify stopChatResearch aborts auxiliary STORM controllers.',
    autoRun: false,
    skipPresetWorkers: true,
  });
  const reg = registerSessionAbortController(session.id);
  let aborted = false;
  reg.controller.signal.addEventListener('abort', () => {
    aborted = true;
  });

  try {
    assert.equal(reg.controller.signal.aborted, false);
    stopChatResearch(session);
    assert.equal(reg.controller.signal.aborted, true);
    assert.equal(aborted, true);
  } finally {
    reg.release();
    removeCouncilSession(session.id);
  }
});

// ===========================================================================
// 7. End-to-End BYOK Cost Ledger Invariant Under 429 Retries + Idempotent Replays
// ===========================================================================

test('BYOK cost ledger invariant: 429 retries and replayed logical calls with same idempotencyKey are billed exactly once', async () => {
  await withTempProviderVault(async () => {
    setProviderKey('openai', { apiKey: 'sk-openai-test-key-1234567890' });

    await withTempLedgerRoot(async () => {
      const session = makeMinimalSession('byok-retry-idempotency-session');
      const breaker = new ProviderCircuitBreaker({
        failureThreshold: 5,
        openDurationMs: 30_000,
      });
      const logicalIdempotencyKey = 'storm:run-e2e:rook:methodologist:hash999';

      let upstreamAttempts = 0;
      const retryThenSucceedFetch = (async () => {
        upstreamAttempts += 1;
        if (upstreamAttempts <= 2) {
          return new Response('Too Many Requests', {
            status: 429,
            headers: { 'Retry-After': '0' },
          });
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: JSON.stringify({ verdict: 'revise', keyCritiques: [] }) },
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

      // Invocation 1: hits HTTP 429 twice, retries with jittered backoff, succeeds on attempt 3
      const firstResult = await runWithTelemetryContext(
        { session, agentName: 'rook-methodologist', stage: 'storm' },
        () =>
          callGeminiWithThinkingFallback({
            model: 'openai:gpt-4o',
            thinkingLevel: 'low',
            systemInstruction: 'Review manuscript.',
            contents: 'Analyze claim C1.',
            idempotencyKey: logicalIdempotencyKey,
            circuitBreaker: breaker,
            randomFn: () => 0.05,
            fetchImpl: retryThenSucceedFetch,
          }),
      );

      assert.equal(upstreamAttempts, 3, 'Should have retried twice after 429s before succeeding on attempt 3');
      assert.ok(firstResult.text.includes('revise'));
      assert.equal(hasRecordedIdempotencyKey(session.id, logicalIdempotencyKey), true);

      const summaryAfterFirst = getSessionUsageSummary(session.id);
      // OpenAI gpt-4o: 100k in ($0.25) + 10k out ($0.10) = $0.35
      assert.equal(summaryAfterFirst.totalCalls, 1, 'Failed 429 attempts must NEVER be counted in cost ledger');
      assert.equal(summaryAfterFirst.promptTokens, 100_000);
      assert.equal(summaryAfterFirst.completionTokens, 10_000);
      assert.equal(summaryAfterFirst.totalCostUsd, 0.35);

      // Invocation 2: Simulate an upstream orchestration retry replaying the exact same logical DAG node
      const secondResult = await runWithTelemetryContext(
        { session, agentName: 'rook-methodologist', stage: 'storm' },
        () =>
          callGeminiWithThinkingFallback({
            model: 'openai:gpt-4o',
            thinkingLevel: 'low',
            systemInstruction: 'Review manuscript.',
            contents: 'Analyze claim C1.',
            idempotencyKey: logicalIdempotencyKey,
            circuitBreaker: breaker,
            randomFn: () => 0.05,
            fetchImpl: retryThenSucceedFetch,
          }),
      );
      assert.ok(secondResult.text.includes('revise'));
      assert.equal(upstreamAttempts, 4);

      // Invariant check: cost ledger MUST NOT double-count the replayed call
      const summaryAfterReplay = getSessionUsageSummary(session.id);
      assert.equal(summaryAfterReplay.totalCalls, 1);
      assert.equal(summaryAfterReplay.promptTokens, 100_000);
      assert.equal(summaryAfterReplay.completionTokens, 10_000);
      assert.equal(summaryAfterReplay.totalCostUsd, 0.35);
      assert.equal(summaryAfterReplay.byProvider['openai'].calls, 1);
      assert.equal(summaryAfterReplay.byProvider['openai'].costUsd, 0.35);
      assert.equal(summaryAfterReplay.byModel['openai:gpt-4o'].calls, 1);
      assert.equal(summaryAfterReplay.byModel['openai:gpt-4o'].costUsd, 0.35);

      // Invariant survives disk cache eviction & reload
      clearSessionUsageCache(session.id);
      const reloadedSummary = getSessionUsageSummary(session.id);
      assert.equal(reloadedSummary.totalCalls, 1);
      assert.equal(reloadedSummary.totalCostUsd, 0.35);
    });
  });
});

// ===========================================================================
// 8. Regression Invariants (Commit Hardening Audit)
// ===========================================================================

test('modelGateway does not pollute seenIdempotencyKeys with random UUIDs on unkeyed calls', async () => {
  await withTempProviderVault(async () => {
    setProviderKey('openai', { apiKey: 'sk-openai-test-key-1234567890' });
    await withTempLedgerRoot(async () => {
      const session = makeMinimalSession('unkeyed-gateway-session');
      const breaker = new ProviderCircuitBreaker();
      const okFetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      await runWithTelemetryContext({ session, agentName: 'scout', stage: 'researching' }, () =>
        callGeminiWithThinkingFallback({
          model: 'openai:gpt-4o-mini',
          thinkingLevel: 'low',
          systemInstruction: 'Brief summary.',
          contents: 'Summarize.',
          circuitBreaker: breaker,
          fetchImpl: okFetch,
        }),
      );

      clearSessionUsageCache(session.id);
      const ledger = loadSessionUsageLedger(session.id);
      assert.equal(ledger.totals.totalCalls, 1);
      assert.equal(
        Object.keys(ledger.seenIdempotencyKeys).length,
        0,
        'Unkeyed calls must not write random UUID keys to seenIdempotencyKeys',
      );
    });
  });
});

test('HALF_OPEN probe acquired on 429 retry is released on HTTP 500 or abort and never deadlocks subsequent calls', async () => {
  await withTempProviderVault(async () => {
    setProviderKey('openai', { apiKey: 'sk-openai-test-key-1234567890' });

    // Scenario A: Retry attempt acquires HALF_OPEN probe and receives HTTP 500
    let nowMs = 10_000;
    const breaker500 = new ProviderCircuitBreaker(
      { failureThreshold: 2, openDurationMs: 1_000, halfOpenMaxProbes: 1 },
      { nowFn: () => nowMs },
    );
    let callIdx = 0;
    await assert.rejects(
      () =>
        callOpenAiCompatCompletion({
          model: 'openai:gpt-4o',
          systemInstruction: 'sys',
          contents: 'test-500',
          max429Retries: 1,
          retryBaseDelayMs: 10,
          retryMaxDelayMs: 20,
          circuitBreaker: breaker500,
          randomFn: () => 0.1,
          fetchImpl: (async () => {
            callIdx += 1;
            if (callIdx === 1) {
              // Simulate a concurrent request tripping the breaker & its cooldown expiring before retry attempt 1
              setTimeout(() => {
                breaker500.record429('openai', { error: 'concurrent 429', nowMs });
                nowMs += 1_500;
              }, 1);
              return new Response('rate limited', { status: 429 });
            }
            // Retry attempt 1 ran while HALF_OPEN and hits HTTP 500 (non-429 error)
            assert.equal(breaker500.getSnapshot('openai').state, 'HALF_OPEN');
            assert.equal(breaker500.getSnapshot('openai').halfOpenInFlight, 1);
            return new Response('internal server error', { status: 500 });
          }) as typeof fetch,
        }),
      /HTTP 500/,
    );

    assert.equal(
      breaker500.getSnapshot('openai').halfOpenInFlight,
      0,
      'HALF_OPEN probe slot must return to 0 after HTTP 500 on retry',
    );
    // WS3 generalized circuit breakers to trip on HTTP 5xx during HALF_OPEN; advance past cooldown to confirm recovery without deadlock.
    const snap500 = breaker500.getSnapshot('openai', nowMs);
    if (snap500.state === 'OPEN' && snap500.openedUntilMs) {
      nowMs = snap500.openedUntilMs + 1;
    }
    // Next call must NOT deadlock with CircuitBreakerOpenError
    const recovered500 = await callOpenAiCompatCompletion({
      model: 'openai:gpt-4o',
      systemInstruction: 'sys',
      contents: 'recover-500',
      circuitBreaker: breaker500,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'recovered' }, finish_reason: 'stop' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    });
    assert.equal(recovered500.text, 'recovered');
    assert.equal(breaker500.getSnapshot('openai').state, 'CLOSED');

    // Scenario B: Retry attempt acquires HALF_OPEN probe and aborts mid-flight
    let nowAbortMs = 20_000;
    const breakerAbort = new ProviderCircuitBreaker(
      { failureThreshold: 2, openDurationMs: 1_000, halfOpenMaxProbes: 1 },
      { nowFn: () => nowAbortMs },
    );
    const controller = new AbortController();
    let abortCallIdx = 0;
    await assert.rejects(
      () =>
        callOpenAiCompatCompletion({
          model: 'openai:gpt-4o',
          systemInstruction: 'sys',
          contents: 'test-abort',
          signal: controller.signal,
          max429Retries: 1,
          retryBaseDelayMs: 10,
          retryMaxDelayMs: 20,
          circuitBreaker: breakerAbort,
          randomFn: () => 0.1,
          fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
            abortCallIdx += 1;
            if (abortCallIdx === 1) {
              setTimeout(() => {
                breakerAbort.record429('openai', { error: 'concurrent 429', nowMs: nowAbortMs });
                nowAbortMs += 1_500;
              }, 1);
              return new Response('rate limited', { status: 429 });
            }
            assert.equal(breakerAbort.getSnapshot('openai').state, 'HALF_OPEN');
            assert.equal(breakerAbort.getSnapshot('openai').halfOpenInFlight, 1);
            return new Promise<Response>((_resolve, reject) => {
              const onAbort = () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              };
              init?.signal?.addEventListener('abort', onAbort, { once: true });
              setTimeout(() => controller.abort(), 5);
            });
          }) as typeof fetch,
        }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );

    assert.equal(
      breakerAbort.getSnapshot('openai').halfOpenInFlight,
      0,
      'HALF_OPEN probe slot must return to 0 after AbortError on retry',
    );
    assert.equal(breakerAbort.canExecute('openai'), true);
  });
});

test('Gemini OPEN circuit breaker throws CircuitBreakerOpenError with real remaining cooldown instead of hardcoded 15s', async () => {
  await withTempProviderVault(async () => {
    setProviderKey('gemini', { apiKey: 'AIza-test-gemini-key-1234567890' });
    const breaker = new ProviderCircuitBreaker({
      failureThreshold: 1,
      openDurationMs: 45_000,
    });
    breaker.record429('gemini', { error: '429 RESOURCE_EXHAUSTED' });
    assert.equal(breaker.getSnapshot('gemini').state, 'OPEN');

    await assert.rejects(
      () =>
        callGeminiWithThinkingFallback({
          model: 'gemini-2.5-flash',
          thinkingLevel: 'low',
          systemInstruction: 'sys',
          contents: 'hello',
          circuitBreaker: breaker,
        }),
      (err: unknown) => {
        const inner =
          err instanceof CircuitBreakerOpenError
            ? err
            : (err as { originalError?: unknown })?.originalError;
        return (
          inner instanceof CircuitBreakerOpenError &&
          inner.provider === 'gemini' &&
          inner.retryAfterMs > 30_000 &&
          inner.retryAfterMs <= 45_000
        );
      },
    );
  });
});

test('STORM Knight, Rook, and Bishop resiliently parse markdown-fenced and preamble-wrapped JSON from BYOK models', async () => {
  const result = await runStormPeerReviewWithLLM({
    runId: 'run-fenced-json-test',
    topic: 'Resilient JSON Parsing',
    mainThesis: 'Primary endpoint improves survival [ev-1].',
    branches: [{ topic: 'Survival Analysis', subtopics: ['Censoring'] }],
    reportExcerpt: 'Primary endpoint improved survival significantly [ev-1].',
    evidence: [makeEvidence('ev-1', 'RCT Survival Study', 'Median OS 18.2 vs 14.1 months, p=0.01.')],
    personaModels: ['openai:gpt-4o'],
    synthesisModel: 'anthropic:claude-opus-4-5',
    smallModel: 'openai:gpt-4o-mini',
    customPersonas: [
      {
        id: 'rook-fenced',
        personaName: 'Methodologist',
        disciplineLens: 'Trial Design',
        mandate: 'Audit censoring and blinding.',
        reportingStandard: 'CONSORT',
      },
    ],
    callModel: async (call) => {
      if (call.systemInstruction.includes('Knight Atomic Claim Decomposer')) {
        return {
          text: `Sure! Here are the atomic claims:\n\`\`\`json\n${JSON.stringify({
            atomicClaims: [
              {
                id: 'C1',
                text: 'Primary endpoint improved survival.',
                paragraphRef: 'P1',
                linkedEvidenceIds: ['ev-1'],
                requiresEvidence: true,
              },
            ],
          })}\n\`\`\``,
          usedModel: call.model,
          durationMs: 5,
        };
      }
      if (call.systemInstruction.includes('Peer-Review Panel Chair')) {
        return {
          text: `Here is the panel chair adjudication:\n${JSON.stringify({
            consensusPoints: ['Survival gain in [ev-1] is statistically significant.'],
            unresolvedTensions: [
              {
                topic: 'Censoring sensitivity',
                positionA: 'Unadjusted KM curve supports benefit',
                positionB: 'Informative censoring could attenuate HR',
                evidenceIds: ['ev-1'],
              },
            ],
            blindSpots: [
              {
                title: 'Missing censoring audit',
                description: 'Drop-out reasons are omitted.',
                raisedBy: 'Methodologist',
                severity: 'high',
                suggestedQuery: 'RCT censoring reasons survival bias',
              },
            ],
            targetedFollowUpQueries: ['RCT censoring reasons survival bias'],
          })}\nLet me know if you need more detail.`,
          usedModel: call.model,
          durationMs: 10,
        };
      }
      // Rook returns markdown-fenced JSON with preamble and trailing comma
      return {
        text: `Certainly, below is my structured CONSORT critique:\n\`\`\`json\n{
          "coreThesisChallenge": "Censoring imbalance may inflate survival estimates.",
          "keyCritiques": [
            {
              "point": "Informative censoring not quantified in [ev-1].",
              "severity": "high",
              "citedEvidenceIds": ["ev-1"],
              "manuscriptParagraphRef": "P1",
              "counterEvidenceChunkRef": "ev-1#c1",
              "checklistItem": "CONSORT-16 Intention-to-treat denominator & attrition",
            }
          ],
          "probingQuestions": ["Were drop-outs balanced between arms?"],
          "recommendedQueries": ["informative censoring RCT sensitivity analysis"]
        }\n\`\`\``,
        usedModel: call.model,
        durationMs: 8,
      };
    },
  });

  assert.equal(result.stateMachineState, 'COMPLETED');
  assert.equal(result.status, 'completed');
  assert.equal(result.atomicClaims?.length, 1);
  assert.equal(result.personas.length, 1);
  assert.equal(result.personas[0].coreThesisChallenge, 'Censoring imbalance may inflate survival estimates.');
  assert.equal(result.consensusPoints.length, 1);
  assert.equal(result.blindSpots.length, 1);
});

test('STORM state machine transitions to terminal FAILED state before re-throwing BudgetExceededError', async () => {
  const observedStates: string[] = [];
  await assert.rejects(
    () =>
      runStormPeerReviewWithLLM({
        runId: 'run-budget-terminal-test',
        topic: 'Budget Cap Test',
        mainThesis: 'Testing terminal state on budget exceeded.',
        branches: [{ topic: 'Finance', subtopics: ['Caps'] }],
        evidence: [makeEvidence('ev-1', 'Study 1', 'Excerpt 1')],
        personaModels: ['openai:gpt-4o'],
        synthesisModel: 'openai:gpt-4o',
        smallModel: 'openai:gpt-4o-mini',
        onStateTransition: (t) => {
          observedStates.push(t.to);
        },
        callModel: async () => {
          throw new BudgetExceededError('budget-cid', 1.0, 1.05);
        },
      }),
    BudgetExceededError,
  );

  assert.equal(
    observedStates[observedStates.length - 1],
    'FAILED',
    `FSM must reach terminal FAILED before re-throwing BudgetExceededError (saw: ${observedStates.join(' -> ')})`,
  );
});

