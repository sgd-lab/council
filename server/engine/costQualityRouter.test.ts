import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { LlmProviderId, ModelCatalogEntry } from '../../src/council/types';
import {
  allocateSubAgentModels,
  filterConfiguredCallableModels,
} from '../../src/council/subAgentAllocator';
import { closeChatsDb, setChatsDbPathForTests } from '../chatsDb';
import {
  getSessionUsageSummary,
  recordSessionLlmUsage,
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from '../costLedger';
import {
  setProviderKey,
  setProviderKeyStorePathForTests,
} from '../providerKeyStore';
import {
  getRoutingSettings,
  resolveTaskModel,
  updateRoutingSettings,
} from './costQualityRouter';
import { estimateResearchRunCost } from './costEstimator';
import {
  computeLlmResponseCacheKey,
  createLlmResponseCache,
  isLlmCallCacheable,
} from './llmResponseCache';
import { callGeminiWithThinkingFallback } from './modelGateway';
import { runWithTelemetryContext } from './engineUtils';
import { ProviderCircuitBreaker } from './providerCircuitBreaker';
import { createCouncilSession, getCouncilSession } from '../councilEngine';
import { createProviderRouter } from '../routes/providerRoutes';

function makeModel(
  id: string,
  provider: LlmProviderId,
  tier: 'fast' | 'default' | 'deep',
  overrides?: Partial<ModelCatalogEntry>,
): ModelCatalogEntry {
  return {
    id,
    provider,
    label: id,
    shortLabel: id,
    tier,
    requiresPaidKey: provider !== 'ollama' && provider !== 'lmstudio',
    supportedThinkingLevels: ['LOW', 'MEDIUM', 'HIGH'],
    defaultThinkingLevel: 'MEDIUM',
    quotaRemaining: 100,
    quotaResets: 'Live API',
    available: true,
    discoveredLive: true,
    ...overrides,
  };
}

const TEN_PROVIDER_CATALOG: ModelCatalogEntry[] = [
  makeModel('gemini-3.1-flash-lite', 'gemini', 'fast'),
  makeModel('gemini-4-hydrogen', 'gemini', 'default'),
  makeModel('gemini-4-carbon', 'gemini', 'deep'),
  makeModel('openai:gpt-4o-mini', 'openai', 'fast'),
  makeModel('openai:gpt-5', 'openai', 'deep'),
  makeModel('anthropic:claude-haiku-4-5', 'anthropic', 'fast'),
  makeModel('anthropic:claude-opus-4-5', 'anthropic', 'deep'),
  makeModel('openrouter:deepseek/deepseek-r1:free', 'openrouter', 'deep', { isFree: true, requiresPaidKey: false }),
  makeModel('ollama:llama3.2:3b', 'ollama', 'fast', { isFree: true, requiresPaidKey: false }),
  makeModel('lmstudio:qwen2.5-7b', 'lmstudio', 'default', { isFree: true, requiresPaidKey: false }),
  makeModel('custom:vllm-mixtral', 'custom', 'default'),
  makeModel('subq:subq-snap', 'subq', 'fast'),
  makeModel('coarena:gpt-5-mini', 'coarena', 'fast'),
  makeModel('crowllm:llama-3', 'crowllm', 'default'),
];

async function withIsolatedWs4Env(
  fn: (dirs: { root: string; chatsDbPath: string; keyStorePath: string }) => Promise<void> | void,
): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'council-ws4-test-'));
  const chatsDbPath = path.join(root, 'chats.db');
  const keyStorePath = path.join(root, 'provider_keys.json');
  setChatsDbPathForTests(chatsDbPath);
  setCostLedgerRootDirForTests(root);
  setProviderKeyStorePathForTests(keyStorePath);
  try {
    await fn({ root, chatsDbPath, keyStorePath });
  } finally {
    closeChatsDb();
    setChatsDbPathForTests(null);
    setCostLedgerRootDirForTests(null);
    setProviderKeyStorePathForTests(null);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('filterConfiguredCallableModels enforces configured flags across all 10 providers (bug fix)', () => {
  const onlyOpenAi = filterConfiguredCallableModels({
    catalog: TEN_PROVIDER_CATALOG,
    geminiConfigured: true,
    coarenaConfigured: false,
    openaiConfigured: false,
    anthropicConfigured: false,
    openrouterConfigured: false,
    ollamaConfigured: false,
    lmstudioConfigured: false,
    customConfigured: false,
  });
  assert.deepEqual(
    onlyOpenAi.map((m) => m.id),
    ['gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-carbon'],
    'Unconfigured non-Gemini providers must NOT fall through to geminiConfigured',
  );

  const selected = filterConfiguredCallableModels({
    catalog: TEN_PROVIDER_CATALOG,
    geminiConfigured: false,
    coarenaConfigured: false,
    openaiConfigured: true,
    anthropicConfigured: true,
    ollamaConfigured: true,
    lmstudioConfigured: true,
    customConfigured: true,
    openrouterConfigured: true,
    subqConfigured: true,
    crowllmConfigured: true,
  });
  assert.ok(selected.some((m) => m.provider === 'openai'));
  assert.ok(selected.some((m) => m.provider === 'anthropic'));
  assert.ok(selected.some((m) => m.provider === 'openrouter'));
  assert.ok(selected.some((m) => m.provider === 'ollama'));
  assert.ok(selected.some((m) => m.provider === 'lmstudio'));
  assert.ok(selected.some((m) => m.provider === 'custom'));
  assert.ok(selected.some((m) => m.provider === 'subq'));
  assert.ok(selected.some((m) => m.provider === 'crowllm'));
  assert.ok(!selected.some((m) => m.provider === 'gemini'));
  assert.ok(!selected.some((m) => m.provider === 'coarena'));

  // Air-gap filter keeps only local providers
  const airGapped = filterConfiguredCallableModels({
    catalog: TEN_PROVIDER_CATALOG,
    geminiConfigured: true,
    coarenaConfigured: true,
    openaiConfigured: true,
    ollamaConfigured: true,
    lmstudioConfigured: true,
    airGapEnabled: true,
  });
  assert.deepEqual(
    airGapped.map((m) => m.id).sort(),
    ['lmstudio:qwen2.5-7b', 'ollama:llama3.2:3b'],
  );

  // Unhealthy provider filtering skips OPEN circuit providers when healthy alternatives exist
  const healthyOnly = filterConfiguredCallableModels({
    catalog: TEN_PROVIDER_CATALOG,
    geminiConfigured: false,
    coarenaConfigured: false,
    openaiConfigured: true,
    anthropicConfigured: true,
    unhealthyProviders: ['openai'],
  });
  assert.ok(healthyOnly.every((m) => m.provider === 'anthropic'));
});

test('resolveTaskModel honors Fast, Balanced, Max rigor presets, per-task overrides, and disabled flag', async () => {
  await withIsolatedWs4Env(async () => {
    const providerConfigured: Partial<Record<LlmProviderId, boolean>> = {
      gemini: true,
      openai: true,
      anthropic: true,
    };
    const subCatalog = TEN_PROVIDER_CATALOG.filter((m) =>
      Boolean(m.provider && ['gemini', 'openai', 'anthropic'].includes(m.provider)),
    );

    const enabledSettings = {
      enabled: true,
      preset: 'balanced' as const,
      taskOverrides: {},
      downgradeThresholdPct: 0.8,
      cacheLlmEnabled: true,
      cachePolicy: 'deterministic' as const,
    };

    // Fast preset routes authoring & scouting to fast/cheap models
    const fastSynth = resolveTaskModel({
      task: 'synthesis',
      requestedModel: 'anthropic:claude-opus-4-5',
      preset: 'fast',
      settings: enabledSettings,
      catalog: subCatalog,
      providerConfigured,
      airGapEnabled: false,
      unhealthyProviders: [],
    });
    assert.equal(fastSynth.source, 'preset');
    assert.ok(
      ['gemini-3.1-flash-lite', 'openai:gpt-4o-mini', 'anthropic:claude-haiku-4-5'].includes(fastSynth.model),
      `Expected fast tier model, got ${fastSynth.model}`,
    );

    // Balanced: scouting -> cheap, synthesis -> strong, chat -> requested
    const balScout = resolveTaskModel({
      task: 'scouting',
      requestedModel: 'openai:gpt-5',
      preset: 'balanced',
      settings: enabledSettings,
      catalog: subCatalog,
      providerConfigured,
      airGapEnabled: false,
      unhealthyProviders: [],
    });
    const balSynth = resolveTaskModel({
      task: 'synthesis',
      requestedModel: 'gemini-3.1-flash-lite',
      preset: 'balanced',
      settings: enabledSettings,
      catalog: subCatalog,
      providerConfigured,
      airGapEnabled: false,
      unhealthyProviders: [],
    });
    const balChat = resolveTaskModel({
      task: 'chat',
      requestedModel: 'gemini-4-hydrogen',
      preset: 'balanced',
      settings: enabledSettings,
      catalog: subCatalog,
      providerConfigured,
      airGapEnabled: false,
      unhealthyProviders: [],
    });
    assert.ok(
      ['gemini-3.1-flash-lite', 'openai:gpt-4o-mini', 'anthropic:claude-haiku-4-5'].includes(balScout.model),
      `Expected cheap scout model, got ${balScout.model}`,
    );
    assert.ok(
      ['gemini-4-carbon', 'openai:gpt-5', 'anthropic:claude-opus-4-5'].includes(balSynth.model),
      `Expected strong synthesis model, got ${balSynth.model}`,
    );
    assert.equal(balChat.model, 'gemini-4-hydrogen');
    assert.equal(balChat.source, 'requested');

    // Max rigor: authoring, audit, synthesis pick deep flagship models
    const rigorAudit = resolveTaskModel({
      task: 'audit',
      requestedModel: 'gemini-3.1-flash-lite',
      preset: 'max_rigor',
      settings: enabledSettings,
      catalog: subCatalog,
      providerConfigured,
      airGapEnabled: false,
      unhealthyProviders: [],
      preferDistinctFromModel: balSynth.model,
    });
    assert.ok(
      ['gemini-4-carbon', 'openai:gpt-5', 'anthropic:claude-opus-4-5'].includes(rigorAudit.model),
      `Expected deep audit model, got ${rigorAudit.model}`,
    );

    // Per-task override takes priority over preset
    const overridden = resolveTaskModel({
      task: 'extraction',
      requestedModel: 'openai:gpt-5',
      preset: 'fast',
      settings: {
        ...enabledSettings,
        taskOverrides: { extraction: 'anthropic:claude-opus-4-5' },
      },
      catalog: subCatalog,
      providerConfigured,
      airGapEnabled: false,
      unhealthyProviders: [],
    });
    assert.equal(overridden.model, 'anthropic:claude-opus-4-5');
    assert.equal(overridden.source, 'task_override');

    // Disabled routing preserves caller's requested model untouched
    const disabled = resolveTaskModel({
      task: 'scouting',
      requestedModel: 'anthropic:claude-opus-4-5',
      preset: 'fast',
      settings: { ...enabledSettings, enabled: false },
      catalog: subCatalog,
      providerConfigured,
      airGapEnabled: false,
      unhealthyProviders: [],
    });
    assert.equal(disabled.model, 'anthropic:claude-opus-4-5');
    assert.equal(disabled.source, 'requested');

    // allocateSubAgentModels honors taskOverrides & routingPreset
    const plan = allocateSubAgentModels({
      catalog: subCatalog,
      geminiConfigured: true,
      coarenaConfigured: false,
      openaiConfigured: true,
      anthropicConfigured: true,
      routingPreset: 'fast',
      taskOverrides: { audit: 'anthropic:claude-opus-4-5' },
      subAgents: [
        { name: 'coordinator', role: 'coordinator' },
        { name: 'scout-1', role: 'scout' },
        { name: 'auditor-1', role: 'auditor' },
      ],
    });
    assert.equal(plan.assignments['auditor-1'].model, 'anthropic:claude-opus-4-5');
    assert.ok(
      ['gemini-3.1-flash-lite', 'openai:gpt-4o-mini', 'anthropic:claude-haiku-4-5'].includes(
        plan.assignments['scout-1'].model,
      ),
    );
  });
});

test('estimateResearchRunCost is deterministic, orders fast <= balanced <= max_rigor, and flags cap overrun', async () => {
  await withIsolatedWs4Env(async () => {
    const providerConfigured: Partial<Record<LlmProviderId, boolean>> = {
      gemini: true,
      openai: true,
      anthropic: true,
    };
    const subCatalog = TEN_PROVIDER_CATALOG.filter((m) =>
      Boolean(m.provider && ['gemini', 'openai', 'anthropic'].includes(m.provider)),
    );
    const baseSettings = {
      enabled: true,
      preset: 'balanced' as const,
      taskOverrides: {},
      downgradeThresholdPct: 0.8,
      cacheLlmEnabled: true,
      cachePolicy: 'deterministic' as const,
    };

    const fastEst = estimateResearchRunCost({
      prompt: 'Compare solid-state battery electrolytes for EVs.',
      preset: 'fast',
      researchMode: 'fast',
      requestedModel: 'openai:gpt-5',
      corpusDocCount: 2,
      budgetCapUsd: 1.0,
      currentSpendUsd: 0.2,
      catalog: subCatalog,
      providerConfigured,
      unhealthyProviders: [],
      airGapEnabled: false,
      settings: baseSettings,
    });
    const balEst = estimateResearchRunCost({
      prompt: 'Compare solid-state battery electrolytes for EVs.',
      preset: 'balanced',
      researchMode: 'deep',
      requestedModel: 'openai:gpt-5',
      corpusDocCount: 4,
      budgetCapUsd: 1.0,
      currentSpendUsd: 0.2,
      catalog: subCatalog,
      providerConfigured,
      unhealthyProviders: [],
      airGapEnabled: false,
      settings: baseSettings,
    });
    const rigorEst = estimateResearchRunCost({
      prompt: 'Compare solid-state battery electrolytes for EVs.',
      preset: 'max_rigor',
      researchMode: 'deep',
      requestedModel: 'openai:gpt-5',
      corpusDocCount: 4,
      budgetCapUsd: 0.05,
      currentSpendUsd: 0.01,
      catalog: subCatalog,
      providerConfigured,
      unhealthyProviders: [],
      airGapEnabled: false,
      settings: baseSettings,
    });

    assert.equal(fastEst.preset, 'fast');
    assert.ok(fastEst.lowUsd <= fastEst.expectedUsd && fastEst.expectedUsd <= fastEst.highUsd);
    assert.equal(fastEst.stageBreakdown.length, 5);
    assert.equal(fastEst.remainingCapUsd, 0.8);
    assert.ok(
      fastEst.expectedUsd < balEst.expectedUsd,
      `Expected fast ($${fastEst.expectedUsd}) < balanced ($${balEst.expectedUsd})`,
    );
    assert.ok(
      balEst.expectedUsd < rigorEst.expectedUsd,
      `Expected balanced ($${balEst.expectedUsd}) < max_rigor ($${rigorEst.expectedUsd})`,
    );
    assert.equal(rigorEst.exceedsCap, true);
    assert.equal(rigorEst.remainingCapUsd, 0.04);
  });
});

test('multi-turn messages[] with temperature <= 0.2 hit content-hashed llmResponseCache and record USD savings', async () => {
  await withIsolatedWs4Env(async ({ root }) => {
    setProviderKey('openai', { apiKey: 'sk-ws4-test-key' });
    updateRoutingSettings({ cacheLlmEnabled: true, cachePolicy: 'deterministic' });

    // Key canonicalization checks for messages, tools, temperature
    const kBase = computeLlmResponseCacheKey({
      provider: 'openai',
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      jsonMode: false,
      systemInstruction: 'Be concise.',
      contents: '',
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
        { role: 'user', content: 'Summarize X' },
      ],
      tools: [{ name: 'search', schema: { b: 2, a: 1 } }],
      temperature: 0.1,
    });
    const kSameToolOrder = computeLlmResponseCacheKey({
      provider: 'openai',
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      jsonMode: false,
      systemInstruction: 'Be concise.',
      contents: '',
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
        { role: 'user', content: 'Summarize X' },
      ],
      tools: [{ schema: { a: 1, b: 2 }, name: 'search' }],
      temperature: 0.1,
    });
    const kDiffMsg = computeLlmResponseCacheKey({
      provider: 'openai',
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      jsonMode: false,
      systemInstruction: 'Be concise.',
      contents: '',
      messages: [{ role: 'user', content: 'Different prompt' }],
      temperature: 0.1,
    });
    assert.equal(kBase, kSameToolOrder);
    assert.notEqual(kBase, kDiffMsg);
    assert.equal(isLlmCallCacheable({ jsonMode: false, temperature: 0.2 }), true);
    assert.equal(isLlmCallCacheable({ jsonMode: true, temperature: 0.7 }), false);
    assert.equal(isLlmCallCacheable({ jsonMode: false, temperature: 0, bypassCache: true }), false);

    const cache = createLlmResponseCache({
      namespace: 'ws4-msg-cache-test',
      diskDir: path.join(root, 'cache'),
      registerGlobally: false,
    });
    const breaker = new ProviderCircuitBreaker();
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Deterministic summary.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100_000, completion_tokens: 10_000, total_tokens: 110_000 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const session = createCouncilSession({
      title: 'WS4 Cache Test',
      researchBrief: 'Verify cache savings telemetry.',
      autoRun: false,
    });
    const messages = [
      { role: 'user' as const, content: 'Draft findings.' },
      { role: 'assistant' as const, content: 'Initial notes.' },
      { role: 'user' as const, content: 'Finalize.' },
    ];

    const first = await runWithTelemetryContext({ session, agentName: 'coordinator', stage: 'chat' }, () =>
      callGeminiWithThinkingFallback({
        model: 'openai:gpt-4o-mini',
        thinkingLevel: 'LOW',
        systemInstruction: 'Return concise output.',
        contents: '',
        messages,
        temperature: 0.1,
        circuitBreaker: breaker,
        fetchImpl: mockFetch,
        responseCache: cache,
      }),
    );
    assert.equal(first.cacheHit, false);
    assert.equal(fetchCalls, 1);

    const second = await runWithTelemetryContext({ session, agentName: 'coordinator', stage: 'chat' }, () =>
      callGeminiWithThinkingFallback({
        model: 'openai:gpt-4o-mini',
        thinkingLevel: 'LOW',
        systemInstruction: 'Return concise output.',
        contents: '',
        messages,
        temperature: 0.1,
        circuitBreaker: breaker,
        fetchImpl: mockFetch,
        responseCache: cache,
      }),
    );
    assert.equal(second.cacheHit, true);
    assert.equal(fetchCalls, 1, 'Second deterministic multi-turn call must hit cache');

    const usageAfter = getSessionUsageSummary(session.id);
    assert.ok(usageAfter.cacheSavings);
    assert.equal(usageAfter.cacheSavings.exactResponseHits, 1);
    assert.ok(usageAfter.cacheSavings.estimatedSavedUsd > 0);

    // Explicit bypass skips cache
    const bypassed = await runWithTelemetryContext({ session, agentName: 'coordinator', stage: 'chat' }, () =>
      callGeminiWithThinkingFallback({
        model: 'openai:gpt-4o-mini',
        thinkingLevel: 'LOW',
        systemInstruction: 'Return concise output.',
        contents: '',
        messages,
        temperature: 0.1,
        bypassCache: true,
        circuitBreaker: breaker,
        fetchImpl: mockFetch,
        responseCache: cache,
      }),
    );
    assert.equal(bypassed.cacheHit, undefined);
    assert.equal(fetchCalls, 2);

    // High temperature skips cache
    await runWithTelemetryContext({ session, agentName: 'coordinator', stage: 'chat' }, () =>
      callGeminiWithThinkingFallback({
        model: 'openai:gpt-4o-mini',
        thinkingLevel: 'LOW',
        systemInstruction: 'Return concise output.',
        contents: '',
        messages,
        temperature: 0.8,
        circuitBreaker: breaker,
        fetchImpl: mockFetch,
        responseCache: cache,
      }),
    );
    assert.equal(fetchCalls, 3);
  });
});

test('WS4 HTTP API routes round-trip routing settings, estimate-cost, routing-preset, and budget-action', async () => {
  await withIsolatedWs4Env(async () => {
    const app = express();
    app.use(express.json());
    app.use(createProviderRouter());

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. GET/PUT /api/settings/routing
      const getRes = await fetch(`${base}/api/settings/routing`);
      assert.equal(getRes.status, 200);
      const getData = (await getRes.json()) as { settings: ReturnType<typeof getRoutingSettings> };
      assert.equal(getData.settings.enabled, true);
      assert.equal(getData.settings.preset, 'balanced');
      assert.equal(getData.settings.downgradeThresholdPct, 0.8);

      const putRes = await fetch(`${base}/api/settings/routing`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset: 'max_rigor',
          downgradeThresholdPct: 0.75,
          taskOverrides: { scouting: 'gemini-3.1-flash-lite' },
          cachePolicy: 'auto',
        }),
      });
      assert.equal(putRes.status, 200);
      const putData = (await putRes.json()) as { settings: ReturnType<typeof getRoutingSettings> };
      assert.equal(putData.settings.preset, 'max_rigor');
      assert.equal(putData.settings.downgradeThresholdPct, 0.75);
      assert.equal(putData.settings.taskOverrides.scouting, 'gemini-3.1-flash-lite');
      assert.equal(putData.settings.cachePolicy, 'auto');

      // 2. Create session and spend >= 75% of cap to trigger soft warning
      const session = createCouncilSession({
        title: 'WS4 Route Test',
        researchBrief: 'Test budget action endpoints.',
        preset: 'max_rigor',
        autoRun: false,
      });
      setSessionBudgetCap(session.id, 1.0);
      recordSessionLlmUsage({
        councilId: session.id,
        provider: 'openai',
        model: 'openai:gpt-4o',
        usage: { promptTokens: 200_000, completionTokens: 30_000, cachedTokens: 0, totalTokens: 230_000 },
      }); // $0.50 + $0.30 = $0.80 (80% >= 75% threshold)

      // 3. POST /api/councils/estimate-cost
      const estRes = await fetch(`${base}/api/councils/estimate-cost`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          councilId: session.id,
          prompt: 'Analyze renewable grid storage economics',
          preset: 'balanced',
          researchMode: 'deep',
        }),
      });
      assert.equal(estRes.status, 200);
      const estData = (await estRes.json()) as {
        lowUsd: number;
        expectedUsd: number;
        highUsd: number;
        remainingCapUsd: number | null;
        stageBreakdown: unknown[];
      };
      assert.ok(estData.expectedUsd >= 0);
      assert.ok(estData.lowUsd <= estData.expectedUsd && estData.expectedUsd <= estData.highUsd);
      assert.equal(estData.remainingCapUsd, 0.2);
      assert.equal(estData.stageBreakdown.length, 5);

      // 4. POST /api/councils/:id/routing-preset
      const presetRes = await fetch(`${base}/api/councils/${session.id}/routing-preset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: 'balanced' }),
      });
      assert.equal(presetRes.status, 200);
      assert.equal(getCouncilSession(session.id)?.routingPreset, 'balanced');

      // 5. GET /api/councils/:id/usage shows burn-down warning
      const usageRes = await fetch(`${base}/api/councils/${session.id}/usage`);
      assert.equal(usageRes.status, 200);
      const usageData = (await usageRes.json()) as {
        budgetWarningTriggered: boolean;
        suggestedDowngradePreset: string | null;
        budgetRemainingUsd: number;
        budgetUtilizationPct: number;
      };
      assert.equal(usageData.budgetWarningTriggered, true);
      assert.equal(usageData.suggestedDowngradePreset, 'fast');
      assert.equal(usageData.budgetRemainingUsd, 0.2);
      assert.equal(usageData.budgetUtilizationPct, 80);

      // 6. POST /api/councils/:id/budget-action -> downgrade_fast
      const downRes = await fetch(`${base}/api/councils/${session.id}/budget-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'downgrade_fast' }),
      });
      assert.equal(downRes.status, 200);
      assert.equal(getCouncilSession(session.id)?.routingPreset, 'fast');

      // 7. POST /api/councils/:id/budget-action -> raise_cap
      const raiseRes = await fetch(`${base}/api/councils/${session.id}/budget-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'raise_cap', newCapUsd: 2.0 }),
      });
      assert.equal(raiseRes.status, 200);
      const raiseData = (await raiseRes.json()) as {
        usage: {
          budgetCapUsd: number;
          budgetWarningTriggered: boolean;
          budgetRemainingUsd: number;
        };
      };
      assert.equal(raiseData.usage.budgetCapUsd, 2.0);
      assert.equal(raiseData.usage.budgetWarningTriggered, false);
      assert.equal(raiseData.usage.budgetRemainingUsd, 1.2);
    } finally {
      server.close();
    }
  });
});
