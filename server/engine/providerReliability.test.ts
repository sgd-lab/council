import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import {
  closeChatsDb,
  deleteAppSetting,
  getAppSetting,
  listAppSettings,
  setAppSetting,
  setChatsDbPathForTests,
} from '../chatsDb';
import {
  disableAirGapMode,
  enableAirGapMode,
  resetAirGapGuardForTests,
} from '../airGapGuard';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import {
  CircuitBreakerOpenError,
  classifyCircuitFailure,
  computeExponentialBackoffWithJitterMs,
  ProviderCircuitBreaker,
} from './providerCircuitBreaker';
import {
  buildProviderHealthReport,
  formatActionableProviderError,
  getReliabilitySettings,
  parseRetryAfterHeaderMs,
  probeProvidersHealth,
  ProviderHttpError,
  ProviderReliabilityError,
  ProviderTelemetryTracker,
  resolveConfiguredFallbackChain,
  updateReliabilitySettings,
} from './providerReliability';
import { nextWithIdleTimeout, PartialStreamError, StreamStallError } from './streamingHelper';
import { parseSseStreamEvents } from '../llmProviderClient';
import { callGeminiWithThinkingFallback, streamUniversalModelCompletion } from './modelGateway';
import { createProviderRouter } from '../routes/providerRoutes';
import { clearModelQuarantine } from '../../src/council/modelResilience';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'council-ws3-'));
}

describe('WS3 app_settings helpers & reliability persistence', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
    setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
    setProviderKeyStorePathForTests(path.join(tmpDir, 'provider_keys.json'));
  });

  afterEach(() => {
    closeChatsDb();
    setChatsDbPathForTests(null);
    setProviderKeyStorePathForTests(null);
    resetAirGapGuardForTests();
    clearModelQuarantine();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports set/get/list/delete app_settings and persists reliability config', () => {
    assert.equal(getAppSetting('reliability.autoFallbackEnabled'), null);
    setAppSetting('reliability.customFlag', { enabled: true });
    setAppSetting('other.key', 42);
    assert.deepEqual(getAppSetting('reliability.customFlag'), { enabled: true });
    assert.equal(listAppSettings('reliability.').length, 1);
    assert.equal(deleteAppSetting('reliability.customFlag'), true);
    assert.equal(deleteAppSetting('reliability.customFlag'), false);

    const updated = updateReliabilitySettings({
      autoFallbackEnabled: true,
      providerFallbackChain: ['openai:gpt-4o-mini', 'ollama:llama3'],
      streamStallTimeoutMs: 18_000,
      streamStallEnabled: true,
      structuredRepairMaxAttempts: 2,
    });
    assert.deepEqual(updated.providerFallbackChain, ['openai:gpt-4o-mini', 'ollama:llama3']);
    assert.deepEqual(updated.fallbackChains.default, ['openai:gpt-4o-mini', 'ollama:llama3']);
    assert.equal(updated.streamStallTimeoutMs, 18_000);
    assert.equal(updated.structuredRepairMaxAttempts, 2);

    // Reload from SQLite
    const reloaded = getReliabilitySettings();
    assert.deepEqual(reloaded.providerFallbackChain, ['openai:gpt-4o-mini', 'ollama:llama3']);
    assert.equal(reloaded.streamStallTimeoutMs, 18_000);
    assert.deepEqual(resolveConfiguredFallbackChain('anthropic:claude-sonnet-4-5', reloaded), [
      'openai:gpt-4o-mini',
      'ollama:llama3',
    ]);
  });
});

describe('WS3 generalized circuit breaker & Retry-After backoff', () => {
  it('classifies 429, 5xx, timeout, network, and stall failures while ignoring abort/overflow/auth', () => {
    assert.equal(classifyCircuitFailure(new Error('OpenAI HTTP 429: Too Many Requests')), 'rate_limit');
    assert.equal(classifyCircuitFailure(new Error('Anthropic HTTP 503: overloaded')), 'server_5xx');
    const timeoutErr = new Error('Timed out after 1000ms');
    timeoutErr.name = 'TimeoutError';
    assert.equal(classifyCircuitFailure(timeoutErr), 'timeout');
    assert.equal(classifyCircuitFailure(new Error('fetch failed: ECONNRESET')), 'network');
    assert.equal(classifyCircuitFailure(new StreamStallError({ stallTimeoutMs: 200 })), 'stall');

    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    assert.equal(classifyCircuitFailure(abortErr), null);
    assert.equal(classifyCircuitFailure(new Error('context_length_exceeded')), null);
    assert.equal(classifyCircuitFailure(new Error('HTTP 401: invalid api key')), null);
    assert.equal(classifyCircuitFailure(new CircuitBreakerOpenError('openai', 5000)), null);
  });

  it('trips on repeated 5xx, timeout, network, and stall failures with half-open recovery', () => {
    let now = 1_000;
    const cb = new ProviderCircuitBreaker(
      {
        failureThreshold: 3,
        serverErrorThreshold: 2,
        timeoutThreshold: 2,
        networkThreshold: 2,
        stallThreshold: 2,
        openDurationMs: 10_000,
        maxOpenDurationMs: 60_000,
      },
      { nowFn: () => now },
    );

    cb.recordFailure('openai', 'server_5xx', { error: 'HTTP 502 Bad Gateway' });
    assert.equal(cb.getSnapshot('openai').state, 'CLOSED');
    cb.recordFailure('openai', 'server_5xx', { error: 'HTTP 503 Unavailable' });
    const openSnap = cb.getSnapshot('openai');
    assert.equal(openSnap.state, 'OPEN');
    assert.equal(openSnap.lastFailureKind, 'server_5xx');
    assert.equal(openSnap.failuresByKind.server_5xx, 2);

    assert.throws(
      () => cb.acquire('openai'),
      (err: unknown) => err instanceof CircuitBreakerOpenError && /5xx server outages/.test(err.message),
    );

    // Advance past open duration -> HALF_OPEN probe allowed -> success closes circuit
    now += 10_500;
    const probe = cb.acquire('openai');
    assert.equal(probe.isHalfOpenProbe, true);
    cb.recordSuccess('openai');
    assert.equal(cb.getSnapshot('openai').state, 'CLOSED');
    assert.equal(cb.getSnapshot('openai').consecutiveFailures, 0);

    // Stall trips at stallThreshold=2
    cb.recordFailure('anthropic', 'stall', { error: 'no chunks' });
    cb.recordFailure('anthropic', 'stall', { error: 'no chunks' });
    assert.equal(cb.getSnapshot('anthropic').state, 'OPEN');
    assert.throws(
      () => cb.acquire('anthropic'),
      (err: unknown) => err instanceof CircuitBreakerOpenError && /stream stalls/.test(err.message),
    );
  });

  it('parses Retry-After headers and applies jittered exponential backoff floor', () => {
    assert.equal(parseRetryAfterHeaderMs({ 'Retry-After': '3' }), 3_000);
    assert.equal(parseRetryAfterHeaderMs({ 'retry-after-ms': '750' }), 750);
    const futureDate = new Date(Date.now() + 5_000).toUTCString();
    const parsedDateMs = parseRetryAfterHeaderMs({ 'Retry-After': futureDate });
    assert.ok(parsedDateMs !== null && parsedDateMs > 2_000 && parsedDateMs <= 6_000);

    const delay = computeExponentialBackoffWithJitterMs({
      attempt: 1,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      retryAfterMs: 2_000,
      random: () => 0.5,
    });
    assert.ok(delay >= 2_000 && delay <= 2_500);
  });
});

describe('WS3 stream-stall watchdog & pre-token vs post-token fallback safety', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
    setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
    setProviderKeyStorePathForTests(path.join(tmpDir, 'provider_keys.json'));
    clearModelQuarantine();
  });

  afterEach(() => {
    closeChatsDb();
    setChatsDbPathForTests(null);
    setProviderKeyStorePathForTests(null);
    resetAirGapGuardForTests();
    clearModelQuarantine();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('aborts stalled reader via nextWithIdleTimeout and parseSseStreamEvents', async () => {
    let stalledCalled = false;
    await assert.rejects(
      () =>
        nextWithIdleTimeout(new Promise(() => {}), {
          idleTimeoutMs: 40,
          provider: 'openai',
          model: 'openai:gpt-4o',
          partialText: 'partial',
          onStall: () => {
            stalledCalled = true;
          },
        }),
      (err: unknown) => err instanceof StreamStallError && err.code === 'STREAM_STALL' && err.partialText === 'partial',
    );
    assert.equal(stalledCalled, true);

    const stalledBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"chunk":1}\n\n'));
        // Never enqueue again -> should trigger stall watchdog
      },
    });
    const received: string[] = [];
    let sseStalled = false;
    await assert.rejects(
      async () => {
        for await (const ev of parseSseStreamEvents(stalledBody, undefined, {
          idleTimeoutMs: 60,
          provider: 'openai',
          model: 'openai:gpt-4o',
          onStall: () => {
            sseStalled = true;
          },
        })) {
          received.push(ev.data);
        }
      },
      (err: unknown) => err instanceof StreamStallError,
    );
    assert.deepEqual(received, ['{"chunk":1}']);
    assert.equal(sseStalled, true);
  });

  it('executes ordered fallback chain (primary -> secondary -> ollama) and fails loudly if all fail', async () => {
    setProviderKey('openai', { apiKey: 'sk-test-openai-key-123456' });
    setProviderKey('openrouter', { apiKey: 'sk-or-test-key-123456' });
    setProviderKey('ollama', { baseUrl: 'http://127.0.0.1:11434' });
    updateReliabilitySettings({
      autoFallbackEnabled: true,
      providerFallbackChain: ['openrouter:meta-llama/llama-3.1-8b', 'ollama:llama3.2'],
    });

    const calledUrls: string[] = [];
    const cb = new ProviderCircuitBreaker({ failureThreshold: 1, serverErrorThreshold: 1 });
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('api.openai.com')) {
        return new Response('Upstream outage', { status: 503 });
      }
      if (url.includes('openrouter.ai')) {
        return new Response('Rate limited', { status: 429, headers: { 'Retry-After': '1' } });
      }
      if (url.includes('127.0.0.1:11434')) {
        return new Response(
          JSON.stringify({
            model: 'llama3.2',
            choices: [{ finish_reason: 'stop', message: { content: 'Local Ollama answered!' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await callGeminiWithThinkingFallback({
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'OFF',
      contents: 'Hello',
      systemInstruction: 'Be concise.',
      maxRetries: 0,
      retryBaseDelayMs: 10,
      fetchImpl: mockFetch,
      circuitBreaker: cb,
      bypassCache: true,
    });
    assert.equal(res.text, 'Local Ollama answered!');
    assert.equal(res.usedModel, 'ollama:llama3.2');
    assert.ok(calledUrls.some((u) => u.includes('api.openai.com')));
    assert.ok(calledUrls.some((u) => u.includes('openrouter.ai')));
    assert.ok(calledUrls.some((u) => u.includes('127.0.0.1:11434')));
    assert.ok(res.attempts && res.attempts.length === 3);
    assert.equal(res.attempts[2].outcome, 'ok');

    // Now test loud failure when ALL providers fail
    const failingCb = new ProviderCircuitBreaker({ failureThreshold: 2, serverErrorThreshold: 2 });
    const allFailFetch: typeof fetch = async () => new Response('Server exploded', { status: 500 });
    await assert.rejects(
      () =>
        callGeminiWithThinkingFallback({
          model: 'openai:gpt-4o-mini',
          thinkingLevel: 'OFF',
          contents: 'Hello',
          systemInstruction: 'Be concise.',
          maxRetries: 0,
          retryBaseDelayMs: 10,
          fetchImpl: allFailFetch,
          circuitBreaker: failingCb,
          bypassCache: true,
        }),
      (err: unknown) =>
        err instanceof ProviderReliabilityError &&
        err.attempts.length >= 2 &&
        /Next step:/.test(err.message) &&
        err.fixHint.length > 5,
    );
  });

  it('fails over pre-token on stream stall but NEVER replays after emitting partial text', async () => {
    setProviderKey('openai', { apiKey: 'sk-test-openai-key-123456' });
    setProviderKey('ollama', { baseUrl: 'http://127.0.0.1:11434' });
    updateReliabilitySettings({
      autoFallbackEnabled: true,
      providerFallbackChain: ['ollama:llama3.2'],
    });

    // Case 1: stall BEFORE any text token -> falls back cleanly to Ollama
    const cb1 = new ProviderCircuitBreaker();
    const preTokenFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('api.openai.com')) {
        const body = new ReadableStream<Uint8Array>({ start() {} }); // stalls immediately
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      const sse = 'data: {"model":"llama3.2","choices":[{"delta":{"content":"Fallback streamed"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };
    const deltas1: string[] = [];
    const okRes = await streamUniversalModelCompletion({
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'OFF',
      contents: 'Hi',
      systemInstruction: 'Sys',
      streamStallTimeoutMs: 60,
      fetchImpl: preTokenFetch,
      circuitBreaker: cb1,
      onDelta: (d) => {
        if (d) deltas1.push(d);
      },
    });
    assert.equal(okRes.usedModel, 'ollama:llama3.2');
    assert.equal(deltas1.join(''), 'Fallback streamed');

    // Case 2: emits partial text THEN stalls -> MUST throw PartialStreamError & NOT call Ollama
    const cb2 = new ProviderCircuitBreaker();
    let ollamaCalled = false;
    const postTokenFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('ollama') || url.includes('127.0.0.1:11434')) {
        ollamaCalled = true;
        throw new Error('Ollama must NOT be called after tokens were already emitted!');
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hello world"}}]}\n\n'),
          );
          // stall mid-stream
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };
    const deltas2: string[] = [];
    await assert.rejects(
      () =>
        streamUniversalModelCompletion({
          model: 'openai:gpt-4o-mini',
          thinkingLevel: 'OFF',
          contents: 'Hi',
          systemInstruction: 'Sys',
          streamStallTimeoutMs: 60,
          fetchImpl: postTokenFetch,
          circuitBreaker: cb2,
          onDelta: (d) => {
            if (d) deltas2.push(d);
          },
        }),
      (err: unknown) =>
        err instanceof PartialStreamError &&
        err.partialText === 'Hello world' &&
        err.code === 'STREAM_STALL',
    );
    assert.equal(ollamaCalled, false);
    assert.equal(deltas2.join(''), 'Hello world');
  });
});

describe('WS3 telemetry, air-gap probe, and Express routes', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
    setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
    setProviderKeyStorePathForTests(path.join(tmpDir, 'provider_keys.json'));
  });

  afterEach(() => {
    disableAirGapMode();
    resetAirGapGuardForTests();
    closeChatsDb();
    setChatsDbPathForTests(null);
    setProviderKeyStorePathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('computes p50/p95 latency, success rate, and enforces air-gap on active probes', async () => {
    const tracker = new ProviderTelemetryTracker(20);
    for (const ms of [100, 120, 140, 200, 500]) {
      tracker.record('openai', { durationMs: ms, ok: true });
    }
    tracker.record('openai', { durationMs: 800, ok: false, failureKind: 'timeout', error: 'Timed out' });
    const snap = tracker.getSnapshot('openai');
    assert.equal(snap.sampleCount, 6);
    assert.equal(snap.p50LatencyMs, 140);
    assert.equal(snap.p95LatencyMs, 800);
    assert.ok(snap.successRate > 0.8 && snap.successRate < 0.85);
    assert.equal(snap.lastFailureKind, 'timeout');

    const report = buildProviderHealthReport([], {
      getSchedulerSnapshot: () => ({
        rpmLimit: 60,
        rpmUsed: 2,
        remainingRpm: 58,
        inFlight: 0,
        concurrencyLimit: 4,
        cooldownUntilMs: null,
      }),
      telemetry: tracker,
    });
    assert.ok(report.providers.length >= 10);

    // Air-gap probe skips cloud provider and allows loopback Ollama
    setProviderKey('openai', { apiKey: 'sk-test-openai-key-123456' });
    setProviderKey('ollama', { baseUrl: 'http://127.0.0.1:11434' });
    enableAirGapMode();
    const probeResults = await probeProvidersHealth({
      providerIds: ['openai', 'ollama'],
      testConnection: async (id) => ({ ok: true, latencyMs: 12, message: `${id} reachable` }),
      telemetry: tracker,
    });
    const openaiProbe = probeResults.find((r) => r.providerId === 'openai');
    const ollamaProbe = probeResults.find((r) => r.providerId === 'ollama');
    assert.equal(openaiProbe?.skippedAirGap, true);
    assert.equal(openaiProbe?.errorCode, 'AIR_GAP_BLOCKED');
    assert.equal(ollamaProbe?.ok, true);

    const formatted = formatActionableProviderError(
      new ProviderHttpError({ message: 'OpenAI HTTP 401: Unauthorized', status: 401, provider: 'openai' }),
      { provider: 'openai', model: 'openai:gpt-4o' },
    );
    assert.equal(formatted.code, 'PROVIDER_AUTH');
    assert.match(formatted.message, /API key/i);
  });

  it('serves GET /api/providers/health and GET/PUT /api/settings/reliability', async () => {
    const app = express();
    app.use(express.json());
    app.use(createProviderRouter());

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const getHealth = await fetch(`${base}/api/providers/health`);
      assert.equal(getHealth.status, 200);
      const healthBody = (await getHealth.json()) as { providers: unknown[]; airGapEnabled: boolean };
      assert.ok(Array.isArray(healthBody.providers) && healthBody.providers.length >= 10);
      assert.equal(healthBody.airGapEnabled, false);

      const putRes = await fetch(`${base}/api/settings/reliability`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autoFallbackEnabled: false,
          providerFallbackChain: ['anthropic:claude-sonnet-4-5', 'ollama:llama3'],
          streamStallTimeoutMs: 12_000,
          structuredRepairMaxAttempts: 2,
        }),
      });
      assert.equal(putRes.status, 200);
      const putBody = (await putRes.json()) as {
        settings: { autoFallbackEnabled: boolean; providerFallbackChain: string[]; streamStallTimeoutMs: number };
      };
      assert.equal(putBody.settings.autoFallbackEnabled, false);
      assert.deepEqual(putBody.settings.providerFallbackChain, ['anthropic:claude-sonnet-4-5', 'ollama:llama3']);
      assert.equal(putBody.settings.streamStallTimeoutMs, 12_000);

      const getSettings = await fetch(`${base}/api/settings/reliability`);
      assert.equal(getSettings.status, 200);
      const getBody = (await getSettings.json()) as {
        settings: { structuredRepairMaxAttempts: number };
      };
      assert.equal(getBody.settings.structuredRepairMaxAttempts, 2);

      // Invalid payload rejected loudly with 400
      const badPut = await fetch(`${base}/api/settings/reliability`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ streamStallTimeoutMs: 100 }),
      });
      assert.equal(badPut.status, 400);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});
