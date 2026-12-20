import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import type { CouncilSession } from '../../src/council/types';
import {
  buildFallbackModelCandidates,
  classifyModelError,
  clearModelQuarantine,
  isContextOverflowError,
  isModelQuarantined,
} from '../../src/council/modelResilience';
import {
  closeChatsDb,
  saveCouncilSessionToDb,
  setChatsDbPathForTests,
  setCouncilBudgetCapInDb,
  storeArtifact,
  upsertChatEmbedding,
  upsertChatMessage,
} from '../chatsDb';
import {
  BudgetExceededError,
  clearSessionUsageCache,
  estimateCallCostUsd,
  flushCostLedger,
  loadSessionUsageLedger,
  recordSessionLlmUsage,
  reserveSessionBudget,
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
  settleSessionBudgetReservation,
} from '../costLedger';
import {
  configureReasoningRegistryPathsForTests,
} from '../reasoningRegistry';
import { compactModelsDevPayload } from '../../scripts/update_models_dev_snapshot';
import { createLongChatRouter } from '../routes/longChatRoutes';
import {
  executeReadArtifactTool,
  executeRecallTool,
  hybridRecallChatContext,
  shouldAutoRecall,
} from './chatRecall';
import { callGeminiWithThinkingFallback, callWithBoundedContinuation } from './modelGateway';

function setupTempDbAndLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-p2-recall-'));
  setChatsDbPathForTests(path.join(dir, 'chats.db'));
  setCostLedgerRootDirForTests(dir);
  return {
    dir,
    cleanup() {
      closeChatsDb();
      setChatsDbPathForTests(null);
      setCostLedgerRootDirForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeSession(id: string): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Hybrid Recall Session',
    researchBrief: 'Recall and overflow testing.',
    status: 'active',
    orchestrationStage: 'idle',
    createdAt: now,
    updatedAt: now,
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'LOW',
    researchMode: 'deep',
    boardSeq: 0,
    channels: [{ name: 'main', topic: 'Main', createdBy: 'system', createdAt: now, archived: false }],
    members: [],
    board: [],
    sections: [],
    evidence: [],
    citations: [],
    chat: [],
    liveActivities: [],
    report: { title: 'Recall Test', markdown: '', updatedAt: now, revision: 0, wordCount: 0, editedByUser: false },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: now,
      goal: { title: 'Recall', line: '' },
      headline: '',
      running_summary: '',
      phase: { label: 'Source Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: [],
    monitor: {
      cronActive: false,
      dormant: true,
      intervalSeconds: 180,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: null,
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: { mode: 'auto', enabledProviders: [], fallbackToGoogleSearch: true },
    activeBranchId: 'main',
  };
}

test('hybridRecallChatContext supports FTS5 BM25 fallback, Float32 vector hybrid search, filters, and artifact slicing', async () => {
  const env = setupTempDbAndLedger();
  try {
    const cid = 'recall-hybrid';
    saveCouncilSessionToDb(makeSession(cid));

    upsertChatMessage(cid, {
      id: 'm1',
      role: 'user',
      text: 'Earlier we benchmarked perovskite tandem solar efficiency at 33.9% in the lab.',
      timestamp: '2026-12-20T08:00:00Z',
      seq: 1,
      status: 'complete',
    });
    upsertChatMessage(cid, {
      id: 'm2',
      role: 'assistant',
      text: 'Confirmed that cryostat calibration removed thermal drift.',
      timestamp: '2026-12-20T08:05:00Z',
      seq: 2,
      status: 'complete',
    });
    const art = storeArtifact({
      councilId: cid,
      kind: 'tool_result',
      title: 'Raw Telemetry Table',
      content: 'SECTION_A\n' + '0123456789'.repeat(200) + '\nNEEDLE_TOKEN_987',
    });

    // Attach dense vector to m2 only; query uses orthogonal lexical word so only vector search finds m2
    upsertChatEmbedding({
      itemId: 'm2',
      councilId: cid,
      branchId: 'main',
      itemType: 'message',
      seq: 2,
      vector: Float32Array.from([1, 0, 0, 0]),
      embeddingModel: 'test:embed',
    });

    // 1. Pure FTS5 BM25 fallback (embedding fails gracefully)
    const bm25Only = await hybridRecallChatContext({
      councilId: cid,
      query: 'perovskite tandem 33.9',
      embedFn: async () => {
        throw new Error('no embedding API key');
      },
    });
    assert.equal(bm25Only.degradedToLexical, true);
    assert.ok(bm25Only.snippets.some((s) => s.itemId === 'm1'));
    assert.ok(bm25Only.formattedContext.includes('[msg #1'));

    // 2. Hybrid vector + FTS5 finds m2 via dense similarity even without shared lexical token
    const hybrid = await hybridRecallChatContext({
      councilId: cid,
      query: 'unrelated query words',
      queryEmbedding: [0.99, 0.01, 0, 0],
    });
    assert.equal(hybrid.usedDenseVectors, true);
    assert.ok(hybrid.snippets.some((s) => s.itemId === 'm2'));

    // 3. seqRange filter excludes m1 when restricted to [2, 5]
    const ranged = await hybridRecallChatContext({
      councilId: cid,
      query: 'perovskite cryostat',
      seqRange: [2, 5],
      embedFn: async () => {
        throw new Error('offline');
      },
    });
    assert.equal(ranged.snippets.some((s) => s.itemId === 'm1'), false);
    assert.ok(ranged.snippets.some((s) => s.itemId === 'm2'));

    // 4. Direct artifact slice & recall tool
    const slice = executeReadArtifactTool(cid, {
      artifactId: art.id,
      offset: 2000,
      length: 100,
    });
    assert.match(String(slice.content ?? ''), /NEEDLE_TOKEN_987/);

    const toolRes = await executeRecallTool(cid, { query: 'perovskite', limit: 3 });
    assert.ok(Number(toolRes.count) >= 1);

    // 5. shouldAutoRecall triggers on back-reference cues & low tail overlap
    assert.equal(
      shouldAutoRecall({
        query: 'What did you say earlier about solar cells?',
        hasCompactions: true,
        totalRawTurns: 20,
        recentTailText: 'weather discussion',
      }),
      true,
    );
    assert.equal(
      shouldAutoRecall({
        query: 'hello',
        hasCompactions: false,
        totalRawTurns: 3,
        recentTailText: 'hi there',
      }),
      false,
    );
  } finally {
    env.cleanup();
  }
});

test('classifyModelError detects context_overflow without quarantining and modelGateway invokes onContextOverflow once (B-02)', async () => {
  clearModelQuarantine();
  const samples = [
    'OpenAI HTTP 400: context_length_exceeded',
    'Anthropic HTTP 400: prompt is too long: 210000 tokens > 200000 maximum',
    'HTTP 413 Request too large for model',
    'Gemini INVALID_ARGUMENT: input token count exceeds the maximum number of tokens',
  ];
  for (const msg of samples) {
    const cls = classifyModelError(new Error(msg));
    assert.equal(cls.kind, 'context_overflow', msg);
    assert.equal(cls.retryable, false, msg);
    assert.equal(cls.quarantineMs, 0, msg);
    assert.equal(isContextOverflowError(new Error(msg)), true);
  }

  const prevOpenAi = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-test-overflow';
  try {
    let calls = 0;
    let recoveredCalled = 0;
    const res = await callGeminiWithThinkingFallback({
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      systemInstruction: 'sys',
      contents: 'X'.repeat(500),
      bypassCache: true,
      maxRetries: 1,
      retryBaseDelayMs: 10,
      onContextOverflow: async () => {
        recoveredCalled += 1;
        return { contents: 'compact prompt' };
      },
      fetchImpl: async (_url, init) => {
        calls += 1;
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
        if (calls === 1) {
          return new Response(JSON.stringify({ error: { message: 'maximum context length exceeded' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        assert.ok(body.messages.some((m) => m.content === 'compact prompt'));
        return new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: 'Recovered ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 40, completion_tokens: 5, total_tokens: 45 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    assert.equal(recoveredCalled, 1);
    assert.equal(calls, 2);
    assert.equal(res.overflowRecovered, true);
    assert.equal(isModelQuarantined('openai:gpt-4o-mini'), false, 'must never quarantine on context_overflow');
  } finally {
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAi;
    clearModelQuarantine();
  }
});

test('callWithBoundedContinuation honors maxContinuations=5 with compact window (B-06) and buildFallbackModelCandidates checks all 10 provider flags (B-14)', async () => {
  const bigPrompt = `BRIEF_START ${'A'.repeat(10_000)} BRIEF_END`;
  const seenLengths: number[] = [];
  let turn = 0;
  const res = await callWithBoundedContinuation(
    {
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'LOW',
      systemInstruction: 'Write.',
      contents: bigPrompt,
    },
    {
      maxContinuations: 5,
      callModel: async (p) => {
        turn += 1;
        seenLengths.push(p.contents.length);
        return {
          text: ` segment-${turn}`,
          usedModel: 'gemini-4-hydrogen',
          durationMs: 5,
          finishReason: 'MAX_TOKENS',
          truncated: true,
        };
      },
    },
  );
  assert.equal(turn, 6, '1 initial + 5 continuations');
  assert.equal(res.continuationsUsed, 5);
  assert.ok(seenLengths[1] < bigPrompt.length, 'continuation must NOT resend full 10k original prompt');

  const candidates = buildFallbackModelCandidates({
    primaryModel: 'openai:gpt-4o',
    catalog: [
      {
        id: 'openai:gpt-4o',
        provider: 'openai',
        label: 'GPT-4o',
        shortLabel: 'GPT-4o',
        tier: 'default',
        available: true,
        quotaRemaining: 100,
        quotaResets: 'ok',
        supportedThinkingLevels: ['LOW'],
        defaultThinkingLevel: 'LOW',
      },
      {
        id: 'anthropic:claude-sonnet-4-5',
        provider: 'anthropic',
        label: 'Claude',
        shortLabel: 'Claude',
        tier: 'default',
        available: true,
        quotaRemaining: 100,
        quotaResets: 'ok',
        supportedThinkingLevels: ['LOW'],
        defaultThinkingLevel: 'LOW',
      },
    ],
    geminiConfigured: false,
    coarenaConfigured: false,
    openaiConfigured: false,
    anthropicConfigured: true,
  });
  assert.deepEqual(candidates, ['anthropic:claude-sonnet-4-5']);
});

test('costLedger handles corrupt usage.json fail-safe (B-11), pre-flight reservation overshoot guard (B-16), and models.dev pricing (B-16)', () => {
  const env = setupTempDbAndLedger();
  const snapPath = path.join(env.dir, 'md-snap.json');
  fs.writeFileSync(
    snapPath,
    JSON.stringify(
      compactModelsDevPayload({
        custom: {
          id: 'custom',
          models: {
            'priced-via-md': {
              id: 'priced-via-md',
              cost: { input: 4.0, output: 12.0, cache_read: 1.0 },
            },
          },
        },
      }),
    ),
    'utf8',
  );
  configureReasoningRegistryPathsForTests({
    cachePath: path.join(env.dir, 'no-live.json'),
    snapshotPath: snapPath,
  });

  const origErr = console.error;
  const loggedErrors: string[] = [];
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args.map(String).join(' '));
  };

  try {
    // 1. models.dev pricing consulted when absent from MODEL_PRICING_TABLE
    const mdPrice = estimateCallCostUsd({
      provider: 'custom',
      model: 'custom:priced-via-md',
      promptTokens: 1_000_000,
      completionTokens: 500_000,
    });
    assert.equal(mdPrice.pricingSource, 'models_dev');
    assert.equal(mdPrice.estimatedCostUsd, 10.0);

    // 2. Corrupt usage.json backs up file, logs loudly, and preserves budgetCapUsd from chats.db
    const cid = 'corrupt-ledger-cid';
    saveCouncilSessionToDb(makeSession(cid));
    setCouncilBudgetCapInDb(cid, 3.25);
    const usageDir = path.join(env.dir, cid);
    fs.mkdirSync(usageDir, { recursive: true });
    fs.writeFileSync(path.join(usageDir, 'usage.json'), '{CORRUPT_JSON', 'utf8');

    const recovered = loadSessionUsageLedger(cid);
    assert.equal(recovered.corrupted, true);
    assert.equal(recovered.budgetCapUsd, 3.25, 'must preserve budgetCapUsd from chats.db');
    assert.ok(recovered.corruptBackupPath && fs.existsSync(recovered.corruptBackupPath));
    assert.ok(loggedErrors.some((l) => /corrupt usage\.json/i.test(l)));

    // 3. Pre-flight reservation blocks concurrent overshoot
    const capCid = 'reserve-cap-cid';
    setSessionBudgetCap(capCid, 1.0);
    const r1 = reserveSessionBudget({ councilId: capCid, estimatedMaxCostUsd: 0.6 });
    assert.throws(
      () => reserveSessionBudget({ councilId: capCid, estimatedMaxCostUsd: 0.5 }),
      BudgetExceededError,
    );
    settleSessionBudgetReservation(capCid, r1.reservationId);
    const r2 = reserveSessionBudget({ councilId: capCid, estimatedMaxCostUsd: 0.5 });
    settleSessionBudgetReservation(capCid, r2.reservationId);

    // Async debounced write flushes cleanly on flushCostLedger
    recordSessionLlmUsage({
      councilId: capCid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      usage: { promptTokens: 1_000, completionTokens: 200, cachedTokens: 0, totalTokens: 1_200 },
    });
    flushCostLedger(capCid);
    clearSessionUsageCache(capCid);
    assert.equal(loadSessionUsageLedger(capCid).totals.totalCalls, 1);
  } finally {
    console.error = origErr;
    configureReasoningRegistryPathsForTests({ cachePath: null, snapshotPath: null });
    env.cleanup();
  }
});

test('longChatRoutes exposes GET /context-budget, GET /recall, and POST /compact', async () => {
  const env = setupTempDbAndLedger();
  const app = express();
  app.use(express.json());
  app.use(createLongChatRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const cid = 'route-test-cid';
    saveCouncilSessionToDb(makeSession(cid));
    upsertChatMessage(cid, {
      id: 'rm1',
      role: 'user',
      text: 'Discussing quantum error correction surface codes.',
      timestamp: new Date().toISOString(),
      seq: 1,
      status: 'complete',
    });

    const budgetRes = await fetch(`${baseUrl}/api/councils/${cid}/context-budget?model=openai:gpt-4o`);
    assert.equal(budgetRes.status, 200);
    const budgetJson = (await budgetRes.json()) as { budget: { inputTokenLimit: number; usedInputTokens: number } };
    assert.ok(budgetJson.budget.inputTokenLimit > 0);
    assert.ok(budgetJson.budget.usedInputTokens > 0);

    const recallRes = await fetch(`${baseUrl}/api/councils/${cid}/recall?q=surface%20codes&limit=4`);
    assert.equal(recallRes.status, 200);
    const recallJson = (await recallRes.json()) as { snippets: Array<{ itemId: string }> };
    assert.ok(recallJson.snippets.some((s) => s.itemId === 'rm1'));

    // With only 1 message, POST /compact cleanly skips without mutating history
    const compactRes = await fetch(`${baseUrl}/api/councils/${cid}/compact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'openai:gpt-4o', force: true }),
    });
    assert.equal(compactRes.status, 200);
    const compactJson = (await compactRes.json()) as { ok: boolean; status: string; rawHistoryPreserved: boolean };
    assert.equal(compactJson.ok, true);
    assert.equal(compactJson.status, 'skipped');
    assert.equal(compactJson.rawHistoryPreserved, true);
  } finally {
    server.close();
    env.cleanup();
  }
});
