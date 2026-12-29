import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeChatsDb, setChatsDbPathForTests } from '../chatsDb';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import { resetAirGapGuardForTests } from '../airGapGuard';
import { clearModelQuarantine } from '../../src/council/modelResilience';
import {
  clearGeminiModelExhausted,
  isDailyQuotaErrorMessage,
  isGeminiModelExhausted,
  markGeminiModelExhausted,
} from '../researchMesh';
import { ProviderCircuitBreaker } from './providerCircuitBreaker';
import { ProviderReliabilityError, updateReliabilitySettings } from './providerReliability';
import {
  callGeminiWithThinkingFallback,
  supportsGeminiSamplingParams,
} from './modelGateway';
import { FAST_MODEL } from './engineUtils';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'council-gw-resilience-'));
}

describe('Daily quota detection & Gemini 4 sampling guards', () => {
  afterEach(() => {
    clearGeminiModelExhausted();
  });

  it('does not treat short RPM retry windows as 30-minute daily exhaustion', () => {
    assert.equal(
      isDailyQuotaErrorMessage(
        '429 RESOURCE_EXHAUSTED: You exceeded your current quota, please check your plan and billing details. Please retry in 20s.',
      ),
      false,
    );
    assert.equal(
      isDailyQuotaErrorMessage(
        'Quota exceeded for metric. Please retry in 45.2s.',
      ),
      false,
    );
    assert.equal(
      isDailyQuotaErrorMessage(
        'Rate limit hit, retry in 2m.',
      ),
      false,
    );
  });

  it('flags genuine PerDay, limit:0, long retry windows, and bare billing/quota errors as daily exhaustion', () => {
    assert.equal(
      isDailyQuotaErrorMessage(
        'GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded; retry in 20s.',
      ),
      true,
    );
    assert.equal(
      isDailyQuotaErrorMessage('Quota exceeded with limit: 0; retry in 10s.'),
      true,
    );
    assert.equal(
      isDailyQuotaErrorMessage('Quota exceeded. Please retry in 15m.'),
      true,
    );
    assert.equal(
      isDailyQuotaErrorMessage('Quota exceeded. Please retry in 2h.'),
      true,
    );
    assert.equal(
      isDailyQuotaErrorMessage(
        'You exceeded your current quota, please check your plan and billing details.',
      ),
      true,
    );
  });

  it('clears Gemini model exhaustion state via clearGeminiModelExhausted', () => {
    markGeminiModelExhausted('gemini-3.1-flash-lite', 60_000);
    markGeminiModelExhausted('gemini-4-hydrogen', 60_000);
    assert.equal(isGeminiModelExhausted('gemini-3.1-flash-lite'), true);
    assert.equal(isGeminiModelExhausted('gemini-4-hydrogen'), true);

    clearGeminiModelExhausted('gemini-3.1-flash-lite');
    assert.equal(isGeminiModelExhausted('gemini-3.1-flash-lite'), false);
    assert.equal(isGeminiModelExhausted('gemini-4-hydrogen'), true);

    clearGeminiModelExhausted();
    assert.equal(isGeminiModelExhausted('gemini-4-hydrogen'), false);
  });

  it('disables legacy sampling parameters on Gemini 4 and Helium models only', () => {
    assert.equal(supportsGeminiSamplingParams('gemini-4-hydrogen'), false);
    assert.equal(supportsGeminiSamplingParams('gemini-4-carbon'), false);
    assert.equal(supportsGeminiSamplingParams('gemini-4-argon'), false);
    assert.equal(supportsGeminiSamplingParams('gemini-4-neon'), false);
    assert.equal(supportsGeminiSamplingParams('gemini-helium'), false);

    assert.equal(supportsGeminiSamplingParams('gemini-3.1-flash-lite'), true);
    assert.equal(supportsGeminiSamplingParams('gemini-3-flash-preview'), true);
    assert.equal(supportsGeminiSamplingParams('gemini-2.5-flash'), true);
  });
});

describe('Model gateway circuit-breaker & cross-provider failover invariants', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
    setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
    setProviderKeyStorePathForTests(path.join(tmpDir, 'provider_keys.json'));
    clearGeminiModelExhausted();
    clearModelQuarantine();
  });

  afterEach(() => {
    closeChatsDb();
    setChatsDbPathForTests(null);
    setProviderKeyStorePathForTests(null);
    resetAirGapGuardForTests();
    clearGeminiModelExhausted();
    clearModelQuarantine();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('skips an OPEN coarena circuit once and immediately fails over to a healthy cross-provider model', async () => {
    setProviderKey('coarena', { apiKey: 'sk-test-coarena-key-123456' });
    setProviderKey('openai', { apiKey: 'sk-test-openai-key-123456' });
    updateReliabilitySettings({
      autoFallbackEnabled: true,
      providerFallbackChain: ['coarena:gpt-6-2-astra', 'coarena:gpt-6-1-terra', 'openai:gpt-4o-mini'],
    });

    const cb = new ProviderCircuitBreaker({ failureThreshold: 1, openDurationMs: 60_000 });
    cb.record429('coarena', { error: 'Coarena HTTP 429: Too Many Requests' });
    assert.equal(cb.canExecute('coarena'), false);

    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('api.openai.com')) {
        return new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ finish_reason: 'stop', message: { content: 'Recovered via OpenAI' } }],
            usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Circuit-open provider should never be called: ${url}`);
    };

    const res = await callGeminiWithThinkingFallback({
      model: 'coarena:gpt-6-1-sol',
      thinkingLevel: 'OFF',
      contents: 'Summarize grid frequency regulation.',
      systemInstruction: 'Be concise.',
      maxRetries: 0,
      retryBaseDelayMs: 5,
      fetchImpl: mockFetch,
      circuitBreaker: cb,
      bypassCache: true,
    });

    assert.equal(res.text, 'Recovered via OpenAI');
    assert.equal(res.usedModel, 'openai:gpt-4o-mini');
    assert.equal(calledUrls.length, 1);
    assert.ok(calledUrls[0].includes('api.openai.com'));

    const coarenaSkipped = (res.attempts ?? []).filter(
      (a) => a.provider === 'coarena' && a.outcome === 'skipped_circuit',
    );
    assert.equal(coarenaSkipped.length, 1, 'should record at most 1 skipped_circuit attempt for open coarena');
    assert.equal(res.attempts?.at(-1)?.outcome, 'ok');
  });

  it('keeps FAST_MODEL in Gemini safety-net cascade even when previously marked exhausted and clears exhaustion on success', async () => {
    setProviderKey('gemini', { apiKey: 'AIzaTestKeyForGatewayResilienceUnitTest001' });
    updateReliabilitySettings({
      autoFallbackEnabled: true,
      providerFallbackChain: [],
    });

    // Simulate earlier transient cooldown marking FAST_MODEL exhausted while gemini-4-argon was not
    markGeminiModelExhausted(FAST_MODEL, 30 * 60_000);
    assert.equal(isGeminiModelExhausted(FAST_MODEL), true);

    const cb = new ProviderCircuitBreaker({ failureThreshold: 5, serverErrorThreshold: 5 });
    const attemptedUrls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      attemptedUrls.push(url);
      if (url.includes(`models/${FAST_MODEL}:`)) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'Safety-net Gemini succeeded' }] },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 6, totalTokenCount: 21 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ error: { code: 503, message: 'Service temporarily unavailable', status: 'UNAVAILABLE' } }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const res = await callGeminiWithThinkingFallback({
        model: 'gemini-4-argon',
        thinkingLevel: 'AUTO',
        contents: 'Return one concise finding.',
        systemInstruction: 'Be concise.',
        maxRetries: 0,
        retryBaseDelayMs: 5,
        circuitBreaker: cb,
        bypassCache: true,
      });

      assert.equal(res.text, 'Safety-net Gemini succeeded');
      assert.equal(res.usedModel, FAST_MODEL);
      assert.ok(
        attemptedUrls.some((u) => u.includes('models/gemini-4-argon:')),
        'primary gemini-4-argon should be attempted first',
      );
      assert.ok(
        attemptedUrls.some((u) => u.includes(`models/${FAST_MODEL}:`)),
        'FAST_MODEL safety net should be attempted even after prior exhaustion',
      );
      assert.equal(
        isGeminiModelExhausted(FAST_MODEL),
        false,
        'successful FAST_MODEL call must clear stale exhaustion cooldown',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('never misattributes an OPEN coarena fallback circuit breaker to Gemini when Gemini fails with 503', async () => {
    setProviderKey('gemini', { apiKey: 'AIzaTestKeyForGatewayResilienceUnitTest002' });
    setProviderKey('coarena', { apiKey: 'sk-test-coarena-key-123456' });
    updateReliabilitySettings({
      autoFallbackEnabled: true,
      providerFallbackChain: ['coarena:gpt-6-1-sol', 'coarena:gpt-6-2-astra'],
    });

    const cb = new ProviderCircuitBreaker({ failureThreshold: 10, serverErrorThreshold: 10 });
    // Force coarena circuit OPEN while keeping Gemini CLOSED
    for (let i = 0; i < 10; i += 1) {
      cb.record429('coarena', { error: 'Coarena 429' });
    }
    assert.equal(cb.canExecute('coarena'), false);
    assert.equal(cb.canExecute('gemini'), true);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: 503, message: 'Upstream model overloaded', status: 'UNAVAILABLE' } }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          callGeminiWithThinkingFallback({
            model: 'gemini-4-argon',
            thinkingLevel: 'AUTO',
            contents: 'Test attribution.',
            systemInstruction: 'Be concise.',
            maxRetries: 0,
            retryBaseDelayMs: 5,
            circuitBreaker: cb,
            bypassCache: true,
          }),
        (err: unknown) => {
          assert.ok(err instanceof ProviderReliabilityError, 'expected ProviderReliabilityError');
          assert.notEqual(err.code, 'PROVIDER_CIRCUIT_OPEN');
          assert.doesNotMatch(err.message, /Gemini.*circuit breaker is open/i);
          const coarenaSkipped = err.attempts.filter(
            (a) => a.provider === 'coarena' && a.outcome === 'skipped_circuit',
          );
          assert.equal(coarenaSkipped.length, 1, 'open coarena fallback should only be logged once');
          return true;
        },
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
