import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compactModelsDevPayload } from '../../scripts/update_models_dev_snapshot';
import {
  configureReasoningRegistryPathsForTests,
  getModelsDevLimits,
  getModelsDevPricing,
} from '../reasoningRegistry';
import {
  PROVIDER_DEFAULT_CONTEXT_WINDOWS,
  resolveModelWindowAndPricing,
} from '../modelCatalog';
import {
  callAnthropicCompletion,
  normalizeProviderMessages,
} from '../llmProviderClient';
import {
  calibrateTokenEstimator,
  computeContextBudget,
  estimateMessagesTokens,
  estimateTextTokens,
  getProviderCalibrationFactor,
  isCodeOrJsonDense,
  resetTokenCalibration,
} from './tokenCounter';
import type { LlmProviderId, ModelCatalogEntry } from '../../src/council/types';

test('compactModelsDevPayload retains limit.context, limit.output, and cost fields (B-08, B-16)', () => {
  const raw = {
    anthropic: {
      id: 'anthropic',
      name: 'Anthropic',
      models: {
        'claude-custom-x': {
          id: 'claude-custom-x',
          reasoning: true,
          reasoning_options: ['low', 'high'],
          limit: { context: 250_000, output: 16_384 },
          cost: { input: 2.5, output: 12.5, cache_read: 0.25 },
        },
      },
    },
  };
  const compact = compactModelsDevPayload(raw);
  const entry = compact.providers.anthropic.models['claude-custom-x'];
  assert.deepEqual(entry.limit, { context: 250_000, output: 16_384 });
  assert.deepEqual(entry.cost, { input: 2.5, output: 12.5, cache_read: 0.25 });
});

test('resolveModelWindowAndPricing honors live_api -> models_dev -> fallback across all 10 providers (B-12)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-p2-registry-'));
  const snapPath = path.join(tmpDir, 'snapshot.json');
  const compact = compactModelsDevPayload({
    openai: {
      id: 'openai',
      models: {
        'gpt-custom-md': {
          id: 'gpt-custom-md',
          limit: { context: 196_000, output: 12_000 },
          cost: { input: 1.8, output: 7.2, cache_read: 0.45 },
        },
      },
    },
  });
  fs.writeFileSync(snapPath, JSON.stringify(compact), 'utf8');
  configureReasoningRegistryPathsForTests({
    cachePath: path.join(tmpDir, 'missing-live.json'),
    snapshotPath: snapPath,
  });

  try {
    assert.deepEqual(getModelsDevLimits('openai', 'gpt-custom-md'), {
      inputTokenLimit: 196_000,
      outputTokenLimit: 12_000,
      source: 'models_dev',
    });
    assert.deepEqual(getModelsDevPricing('openai', 'gpt-custom-md'), {
      inputPer1M: 1.8,
      outputPer1M: 7.2,
      cachedInputPer1M: 0.45,
      source: 'models_dev',
    });

    const liveCatalog: ModelCatalogEntry[] = [
      {
        id: 'openai:gpt-live-api',
        provider: 'openai',
        label: 'GPT Live',
        shortLabel: 'GPT Live',
        tier: 'default',
        available: true,
        discoveredLive: true,
        inputTokenLimit: 400_000,
        outputTokenLimit: 32_768,
        supportedThinkingLevels: ['LOW'],
        defaultThinkingLevel: 'LOW',
        quotaRemaining: 100,
        quotaResets: 'live',
      },
    ];

    const fromLive = resolveModelWindowAndPricing('openai:gpt-live-api', liveCatalog);
    assert.equal(fromLive.source, 'live_api');
    assert.equal(fromLive.inputTokenLimit, 400_000);
    assert.equal(fromLive.outputTokenLimit, 32_768);

    const fromModelsDev = resolveModelWindowAndPricing('openai:gpt-custom-md', []);
    assert.equal(fromModelsDev.source, 'models_dev');
    assert.equal(fromModelsDev.inputTokenLimit, 196_000);
    assert.equal(fromModelsDev.outputTokenLimit, 12_000);
    assert.equal(fromModelsDev.inputCostPer1M, 1.8);
    assert.equal(fromModelsDev.outputCostPer1M, 7.2);

    const allProviders: LlmProviderId[] = [
      'gemini', 'anthropic', 'openai', 'openrouter', 'ollama',
      'lmstudio', 'custom', 'subq', 'coarena', 'crowllm',
    ];
    for (const p of allProviders) {
      const resolved = resolveModelWindowAndPricing(`${p}:unknown-fallback-model-zzz`, []);
      assert.equal(resolved.source, 'fallback', `${p} should fall back`);
      assert.equal(resolved.inputTokenLimit, PROVIDER_DEFAULT_CONTEXT_WINDOWS[p].inputTokenLimit);
      assert.equal(resolved.outputTokenLimit, PROVIDER_DEFAULT_CONTEXT_WINDOWS[p].outputTokenLimit);
    }
  } finally {
    configureReasoningRegistryPathsForTests({ cachePath: null, snapshotPath: null });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tokenCounter applies per-provider ratios, code/JSON density multiplier, calibration clamping, and budget math (B-07)', () => {
  resetTokenCalibration();
  const prose = 'The quick brown fox jumps over the lazy dog in a serene meadow '.repeat(10);
  const denseJson = JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ id: i, vals: [1, 2, 3], ok: true })) });

  assert.equal(isCodeOrJsonDense(prose), false);
  assert.equal(isCodeOrJsonDense(denseJson), true);

  const geminiTok = estimateTextTokens(prose, 'gemini', { applyCalibration: false });
  const ollamaTok = estimateTextTokens(prose, 'ollama', { applyCalibration: false });
  assert.ok(ollamaTok > geminiTok, 'local conservative ratio should estimate more tokens than Gemini');

  const jsonNoMult = Math.ceil((denseJson.length / 3.7) * 1.08);
  const jsonEst = estimateTextTokens(denseJson, 'openai', { applyCalibration: false });
  assert.ok(jsonEst > jsonNoMult, 'code/JSON density should add 1.15x multiplier');

  const msgsTok = estimateMessagesTokens(
    [
      { role: 'user', content: prose },
      { role: 'assistant', content: prose },
    ],
    'anthropic',
    { applyCalibration: false },
  );
  assert.ok(msgsTok >= estimateTextTokens(prose, 'anthropic', { applyCalibration: false }) * 2 + 8);

  // Runtime calibration clamps to [0.75, 1.4]
  assert.equal(calibrateTokenEstimator('openai', 100, 300), 1.4);
  assert.equal(getProviderCalibrationFactor('openai'), 1.4);
  resetTokenCalibration('openai');
  assert.equal(calibrateTokenEstimator('openai', 100, 20), 0.75);
  resetTokenCalibration();

  // Budget math & trigger threshold
  const budget = computeContextBudget({
    model: 'anthropic:claude-sonnet-4-5',
    inputTokenLimit: 100_000,
    outputTokenLimit: 16_000,
    contextWindowSource: 'live_api',
    requestedMaxOutputTokens: 8_000,
    tokenBudgetRatio: 0.7,
    systemTokens: 2_000,
    pinnedTokens: 3_000,
    summaryTokens: 4_000,
    recentTokens: 55_000,
  });
  // outputReserve=8000, safetyReserve=5000, usable=87000, trigger=60900, used=64000
  assert.equal(budget.outputReserve, 8_000);
  assert.equal(budget.safetyReserve, 5_000);
  assert.equal(budget.usableInputBudget, 87_000);
  assert.equal(budget.triggerThreshold, 60_900);
  assert.equal(budget.usedInputTokens, 64_000);
  assert.equal(budget.shouldCompact, true);
  assert.equal(budget.overBudget, false);
});

test('normalizeProviderMessages preserves multi-turn history and coalesces adjacent roles for Anthropic (B-03)', () => {
  const raw = {
    contents: 'fallback',
    messages: [
      { role: 'assistant' as const, content: 'Earlier assistant note' },
      { role: 'user' as const, content: 'Q1' },
      { role: 'user' as const, content: 'Q1 follow-up' },
      { role: 'assistant' as const, content: 'A1' },
      { role: 'user' as const, content: 'Q2' },
    ],
  };

  const openaiMsgs = normalizeProviderMessages(raw, { coalesceAdjacent: false });
  assert.equal(openaiMsgs.length, 5);
  assert.equal(openaiMsgs[0].role, 'assistant');

  const anthropicMsgs = normalizeProviderMessages(raw, { coalesceAdjacent: true });
  assert.equal(anthropicMsgs[0].role, 'user', 'Anthropic must start with user role');
  assert.equal(anthropicMsgs.length, 5);
  assert.match(anthropicMsgs[2].content, /Q1\n\nQ1 follow-up/);
  assert.equal(anthropicMsgs[3].role, 'assistant');
  assert.equal(anthropicMsgs[4].role, 'user');
});

test('callAnthropicCompletion clamps effectiveMaxTokens to modelOutputLimit and forwards multi-turn messages (B-03, B-13)', async () => {
  const prevKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key';
  try {
    let capturedBody: Record<string, unknown> | null = null;
    await callAnthropicCompletion({
      model: 'anthropic:claude-haiku-4-5',
      systemInstruction: 'Be concise.',
      contents: 'ignored when messages set',
      messages: [
        { role: 'user', content: 'Turn 1' },
        { role: 'assistant', content: 'Reply 1' },
        { role: 'user', content: 'Turn 2' },
      ],
      thinkingLevel: 'MAX',
      maxOutputTokens: 20_000,
      modelOutputLimit: 8_192,
      fetchImpl: async (_input, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            model: 'claude-haiku-4-5',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'OK' }],
            usage: { input_tokens: 100, output_tokens: 10 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    assert.ok(capturedBody);
    const body = capturedBody as Record<string, unknown>;
    assert.equal(body.max_tokens, 8_192, 'must clamp max_tokens to modelOutputLimit ceiling');
    const thinking = body.thinking as { budget_tokens?: number } | undefined;
    assert.ok(thinking && typeof thinking.budget_tokens === 'number' && thinking.budget_tokens < 8_192);
    const sentMessages = body.messages as Array<{ role: string; content: string }>;
    assert.equal(sentMessages.length, 3);
    assert.equal(sentMessages[1].role, 'assistant');
    assert.equal(sentMessages[2].content, 'Turn 2');
  } finally {
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
  }
});
