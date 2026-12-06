import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LlmRateScheduler, parseDurationOrResetMs } from '../src/council/rateLimiter';
import {
  setProviderKey,
  setProviderKeyStorePathForTests,
} from './providerKeyStore';
import {
  callOpenAiCompatCompletion,
  testApiKeyConnection,
} from './llmProviderClient';

function withTempVault(fn: () => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-llm-test-'));
  const vaultPath = path.join(dir, 'provider_keys.json');
  setProviderKeyStorePathForTests(vaultPath);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      setProviderKeyStorePathForTests(null);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    });
}

test('SubQ Savant omits temperature, sends reasoning_effort when selected, and omits it on AUTO', async () => {
  await withTempVault(async () => {
    setProviderKey('subq', { apiKey: 'subq-test-key-123456' });

    const seenBodies: Array<Record<string, unknown>> = [];
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          model: 'subq-savant-1.4',
          choices: [{ message: { content: 'SubQ Savant reply' } }],
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'x-ratelimit-limit-requests': '45',
            'x-ratelimit-remaining-requests': '44',
          },
        },
      );
    }) as typeof fetch;

    const r1 = await callOpenAiCompatCompletion({
      model: 'subq:subq-savant-1.4',
      systemInstruction: 'Be concise.',
      contents: 'Explain quantum error correction.',
      thinkingLevel: 'MAX',
      fetchImpl: mockFetch,
    });
    assert.equal(r1.text, 'SubQ Savant reply');
    assert.equal(r1.usedModel, 'subq:subq-savant-1.4');
    assert.equal(seenBodies[0].reasoning_effort, 'max');
    assert.equal('temperature' in seenBodies[0], false);

    await callOpenAiCompatCompletion({
      model: 'subq:subq-savant-1.4',
      systemInstruction: 'Be concise.',
      contents: 'Hello',
      thinkingLevel: 'AUTO',
      fetchImpl: mockFetch,
    });
    assert.equal('reasoning_effort' in seenBodies[1], false);
    assert.equal('temperature' in seenBodies[1], false);
  });
});

test('OpenAI-compatible client strips unsupported reasoning params and retries once on HTTP 400/422', async () => {
  await withTempVault(async () => {
    setProviderKey('crowllm', { apiKey: 'crow-test-key-abcdef' });

    const payloads: Array<Record<string, unknown>> = [];
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      payloads.push(parsed);
      if (payloads.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Unsupported parameter: reasoning_effort' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'deepseek/deepseek-chat:free',
          choices: [{ message: { content: 'Recovered after strip-and-retry' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await callOpenAiCompatCompletion({
      model: 'crowllm:deepseek/deepseek-chat:free',
      systemInstruction: 'Answer.',
      contents: 'Hi',
      thinkingLevel: 'HIGH',
      reasoningSupport: {
        supported: true,
        mode: 'effort',
        levels: ['low', 'medium', 'high'],
        default: 'medium',
        source: 'provider_api',
      },
      fetchImpl: mockFetch,
    });

    assert.equal(res.text, 'Recovered after strip-and-retry');
    assert.equal(payloads.length, 2);
    assert.equal(payloads[0].reasoning_effort, 'high');
    assert.equal('reasoning_effort' in payloads[1], false);
    assert.equal('temperature' in payloads[1], false);
  });
});

test('LlmRateScheduler ingests x-ratelimit headers, parses durations, and enforces custom caps', () => {
  const scheduler = new LlmRateScheduler();
  const now = 1_750_000_000_000;

  assert.equal(parseDurationOrResetMs('12s', now), 12_000);
  assert.equal(parseDurationOrResetMs('1m30s', now), 90_000);
  assert.equal(parseDurationOrResetMs('500ms', now), 500);

  const info = scheduler.recordHeaders(
    'subq',
    {
      'x-ratelimit-limit-requests': '60',
      'x-ratelimit-remaining-requests': '59',
    },
    now,
  );
  assert.equal(info.detectedRpmLimit, 60);
  assert.equal(info.detectedRemainingRpm, 59);
  assert.equal(scheduler.getSnapshot('subq', now).rpmLimit, 60);
  assert.equal(scheduler.getSnapshot('subq', now).limitSource, 'headers');

  // Remaining 0 triggers cooldown based on reset header
  scheduler.recordHeaders(
    'subq',
    {
      'x-ratelimit-limit-requests': '60',
      'x-ratelimit-remaining-requests': '0',
      'x-ratelimit-reset-requests': '10s',
    },
    now,
  );
  assert.equal(scheduler.canDispatch('subq', now), false);
  assert.equal(scheduler.getWaitMs('subq', now), 10_000);

  // User custom limit takes precedence over header limit
  scheduler.setPolicy('subq', { rpm: 12, maxConcurrent: 2 }, 'custom');
  const customSnap = scheduler.getSnapshot('subq', now + 15_000);
  assert.equal(customSnap.rpmLimit, 12);
  assert.equal(customSnap.concurrencyLimit, 2);
  assert.equal(customSnap.limitSource, 'custom');
});

test('testApiKeyConnection discovers models and captures x-ratelimit telemetry for CrowLLM', async () => {
  await withTempVault(async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      assert.equal(String(input), 'https://crowllm.com/v1/models');
      return new Response(
        JSON.stringify({
          data: [
            { id: 'deepseek/deepseek-r1:free' },
            { id: 'openai/gpt-5-mini' },
          ],
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'x-ratelimit-limit-requests': '25',
            'x-ratelimit-remaining-requests': '24',
          },
        },
      );
    }) as typeof fetch;

    const result = await testApiKeyConnection('crowllm', 'crow-live-key-9999', mockFetch);
    assert.equal(result.ok, true);
    assert.equal(result.discoveredModels, 2);
    assert.deepEqual(result.sampleModels, ['deepseek/deepseek-r1:free', 'openai/gpt-5-mini']);
    assert.equal(result.detectedRpmLimit, 25);
    assert.equal(result.detectedRemainingRpm, 24);
  });
});
