import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearModelQuarantine,
  isModelQuarantined,
} from '../src/council/modelResilience';
import type { ModelCatalogEntry } from '../src/council/types';
import {
  createResilientCoarenaFetch,
  getActiveModelPolicy,
  runWithModelPolicy,
  setActiveModelPolicy,
} from './coarenaFetchInterceptor';
import { getGeminiClient } from './researchMesh';

const TEST_CATALOG: ModelCatalogEntry[] = [
  {
    id: 'coarena:kimi-k3.1-pro',
    label: 'Kimi K3.1 Pro',
    shortLabel: 'Kimi K3.1 Pro',
    provider: 'coarena',
    tier: 'deep',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'coarena:gpt-6-luna',
    label: 'GPT-6 Luna',
    shortLabel: 'GPT-6 Luna',
    provider: 'coarena',
    tier: 'deep',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'coarena:deepseek-v4.1-flash-1017',
    label: 'DeepSeek V4.1 Flash 1017',
    shortLabel: 'DeepSeek V4.1 Flash',
    provider: 'coarena',
    tier: 'fast',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
];

test('resilient Coarena fetch automatically recovers from HTTP 402 and switches to free-tier model', async () => {
  clearModelQuarantine();
  setActiveModelPolicy(undefined);

  const calledModels: string[] = [];
  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { model: string };
    calledModels.push(body.model);

    if (body.model === 'kimi-k3.1-pro') {
      return new Response(
        JSON.stringify({
          error: {
            message:
              'Kimi K3.1 Pro is not part of the free tier. Free accounts can use GPT-6 Luna, Gemini 3.8 Flash, DeepSeek V4.1 Flash 1017 and Ergo 1.0.',
            type: 'insufficient_quota',
            param: 'model',
          },
        }),
        { status: 402, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'Recovered cleanly with free model' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const resilientFetch = createResilientCoarenaFetch(mockFetch, () => TEST_CATALOG);
  const res = await resilientFetch('https://coarena.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
    body: JSON.stringify({ model: 'kimi-k3.1-pro', messages: [{ role: 'user', content: 'hi' }] }),
  });

  assert.equal(res.status, 200);
  const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
  assert.equal(data.choices[0].message.content, 'Recovered cleanly with free model');
  assert.deepEqual(calledModels, ['kimi-k3.1-pro', 'gpt-6-luna']);
  assert.equal(isModelQuarantined('coarena:kimi-k3.1-pro'), true);
  clearModelQuarantine();
});

test('runWithModelPolicy isolates concurrent session policies via AsyncLocalStorage', async () => {
  setActiveModelPolicy(undefined);

  const [policyA, policyB] = await Promise.all([
    runWithModelPolicy({ allowedModelIds: ['coarena:gpt-6-luna'] }, async () => {
      await new Promise((r) => setTimeout(r, 15));
      return getActiveModelPolicy()?.allowedModelIds;
    }),
    runWithModelPolicy({ allowedModelIds: ['coarena:deepseek-v4.1-flash-1017'] }, async () => {
      await new Promise((r) => setTimeout(r, 5));
      return getActiveModelPolicy()?.allowedModelIds;
    }),
  ]);

  assert.deepEqual(policyA, ['coarena:gpt-6-luna']);
  assert.deepEqual(policyB, ['coarena:deepseek-v4.1-flash-1017']);
  assert.equal(getActiveModelPolicy(), undefined);
});

test('getGeminiClient throws a clear error when GEMINI_API_KEY is unset', () => {
  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    assert.throws(() => getGeminiClient(), /GEMINI_API_KEY is not configured/i);
  } finally {
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
  }
});
