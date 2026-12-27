import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LlmRateScheduler, parseDurationOrResetMs } from '../src/council/rateLimiter';
import {
  setProviderBaseUrl,
  setProviderKey,
  setProviderKeyStorePathForTests,
} from './providerKeyStore';
import {
  ANTHROPIC_API_VERSION,
  callAnthropicCompletion,
  callOpenAiCompatCompletion,
  callUniversalNonGeminiCompletion,
  discoverOllamaModels,
  embedTexts,
  extractOpenAiThoughtAndText,
  parseSseStreamEvents,
  testApiKeyConnection,
  testCustomOpenAiEndpoint,
} from './llmProviderClient';
import {
  createCouncilSession,
  polishAndVerifyReportMarkdown,
  recordLiveActivity,
  removeCouncilSession,
  updateLiveActivity,
} from './councilEngine';
import { clearSearchQueryCache, executeResearchSearch } from './researchMesh';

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

    const subqSupport = {
      supported: true,
      mode: 'effort' as const,
      levels: ['low', 'high', 'max'],
      default: 'high',
      source: 'snapshot' as const,
    };

    const r1 = await callOpenAiCompatCompletion({
      model: 'subq:subq-savant-1.4',
      systemInstruction: 'Be concise.',
      contents: 'Explain quantum error correction.',
      thinkingLevel: 'MAX',
      reasoningSupport: subqSupport,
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
      reasoningSupport: subqSupport,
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

test('extractOpenAiThoughtAndText parses reasoning_content and strips <think> blocks cleanly', () => {
  const fromReasoningContent = extractOpenAiThoughtAndText({
    reasoning_content: 'First compare lithium sulfide hydrolysis kinetics.',
    content: 'Final balanced equation: $$\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}$$',
  });
  assert.equal(fromReasoningContent.thoughtText, 'First compare lithium sulfide hydrolysis kinetics.');
  assert.ok(fromReasoningContent.text.startsWith('Final balanced equation:'));

  const fromThinkTags = extractOpenAiThoughtAndText({
    content: '<think>\nStep 1: verify FERC queue median.\nStep 2: compare ERCOT.\n</think>\n\nPJM median wait is 4.8 years.',
  });
  assert.equal(fromThinkTags.thoughtText, 'Step 1: verify FERC queue median.\nStep 2: compare ERCOT.');
  assert.equal(fromThinkTags.text, 'PJM median wait is 4.8 years.');

  const opaqueSubqToken = extractOpenAiThoughtAndText({
    reasoning:
      'rt1.0.d8wG9pL2qX5mV7kN1rT4zB6yC8hJ0fW3sA9eU2iO5pM8nQ1vX4cZ7bN0kL3jH6gF9dS2aP5oI8uY1tR4eW7qA0mN3bV6cX9zL2kJ5hG8fD1sA4pO7iU0yT3rE6wQ9',
    content: 'Autonomous trucking regulatory summary.',
  });
  assert.equal(opaqueSubqToken.thoughtText, undefined);
  assert.equal(opaqueSubqToken.text, 'Autonomous trucking regulatory summary.');
});

test('recordLiveActivity & updateLiveActivity track member handoff states and cap history at 80', () => {
  const session = createCouncilSession({
    title: 'Live Activity Telemetry Test',
    researchBrief: 'Verify live activity telemetry and handoff state transitions.',
    autoRun: false,
  });

  try {
    recordLiveActivity(session, {
      agentName: 'coordinator',
      role: 'coordinator',
      model: 'gemini-4-hydrogen',
      kind: 'delegation',
      status: 'done',
      title: 'Delegated track to scout-primary',
      targetAgent: 'scout-primary',
    });
    const scout = session.members.find((m) => m.name === 'scout-primary')!;
    assert.equal(scout.handoffStatus, 'assigned');

    const searchAct = recordLiveActivity(session, {
      agentName: 'scout-primary',
      role: 'scout',
      model: 'subq:subq-savant-1.4',
      kind: 'search',
      status: 'running',
      title: 'Searching FERC 2026 queue report',
      searchQuery: 'FERC 2026 queue median',
      provider: 'tavily',
    });
    assert.equal(scout.handoffStatus, 'working');
    assert.equal(scout.lastSearchQuery, 'FERC 2026 queue median');
    assert.equal(scout.currentAction, 'Searching FERC 2026 queue report');

    updateLiveActivity(session, searchAct.id, {
      status: 'done',
      thoughtText: 'Confirmed 4.8 year median in PJM.',
      durationMs: 920,
    });
    assert.equal(scout.currentAction, undefined);
    assert.equal(scout.lastThought, 'Confirmed 4.8 year median in PJM.');

    recordLiveActivity(session, {
      agentName: 'scout-primary',
      role: 'scout',
      model: 'subq:subq-savant-1.4',
      kind: 'handoff_report',
      status: 'done',
      title: 'Submitted dossier to coordinator',
      targetAgent: 'coordinator',
    });
    assert.equal(scout.handoffStatus, 'submitted');

    recordLiveActivity(session, {
      agentName: 'coordinator',
      role: 'coordinator',
      model: 'gemini-4-hydrogen',
      kind: 'synthesis',
      status: 'done',
      title: 'Integrated all reports into final manuscript',
    });
    assert.equal(scout.handoffStatus, 'integrated');

    for (let i = 0; i < 95; i += 1) {
      recordLiveActivity(session, {
        agentName: 'coordinator',
        role: 'coordinator',
        model: 'gemini-4-hydrogen',
        kind: 'thinking',
        status: 'done',
        title: `Step ${i}`,
      });
    }
    assert.equal(session.liveActivities?.length, 80);
    assert.equal(session.liveActivities?.[79].title, 'Step 94');
  } finally {
    removeCouncilSession(session.id);
  }
});

test('polishAndVerifyReportMarkdown strips <think>, normalizes math, dedupes headings, and prunes hallucinated citations', () => {
  const raw = [
    '<think>Internal chain of thought that must never appear.</think>',
    'Sure, here is the final report:',
    '',
    '# Solid-State Battery Electrolytes',
    '## 01. Hydrolysis Kinetics',
    '## 01. Hydrolysis Kinetics',
    'The reaction proceeds via \\[\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}\\] with verified rate [ev-1] and hallucinated [ev-99] or [42].',
    'See [valid link](https://example.com) and valid ref [ev-3].',
  ].join('\n');

  const polished = polishAndVerifyReportMarkdown(raw, 5);
  assert.equal(polished.includes('<think>'), false);
  assert.equal(polished.includes('Sure, here is'), false);
  assert.equal(polished.match(/## 01\. Hydrolysis Kinetics/g)?.length, 1);
  assert.equal(polished.includes('$$'), true);
  assert.equal(polished.includes('\\['), false);
  assert.equal(polished.includes('[ev-1]'), true);
  assert.equal(polished.includes('[ev-3]'), true);
  assert.equal(polished.includes('[ev-99]'), false);
  assert.equal(polished.includes('[42]'), false);
  assert.equal(polished.includes('[valid link](https://example.com)'), true);
});

test('executeResearchSearch deduplicates identical in-flight and 60s cached queries', async () => {
  clearSearchQueryCache();
  let fetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    await new Promise((r) => setTimeout(r, 25));
    return new Response(
      JSON.stringify({
        results: [
          {
            title: 'IEA Grid Outlook 2026',
            url: 'https://www.iea.org/reports/grid-2026',
            snippet: 'Global electricity demand accelerated in 2026.',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const [a, b] = await Promise.all([
      executeResearchSearch({ query: '  IEA Grid  2026 ', provider: 'context_dev', maxResults: 3 }),
      executeResearchSearch({ query: 'iea grid 2026', provider: 'context_dev', maxResults: 3 }),
    ]);
    const c = await executeResearchSearch({
      query: 'IEA grid 2026',
      provider: 'context_dev',
      maxResults: 3,
    });
    assert.equal(fetchCalls, 1);
    assert.equal(a.results[0].title, 'IEA Grid Outlook 2026');
    assert.equal(b.results[0].title, 'IEA Grid Outlook 2026');
    assert.equal(c.results[0].title, 'IEA Grid Outlook 2026');
  } finally {
    globalThis.fetch = origFetch;
    clearSearchQueryCache();
  }
});

test('callOpenAiCompatCompletion reports finishReason and truncated=true on finish_reason=length', async () => {
  await withTempVault(async () => {
    setProviderKey('subq', { apiKey: 'subq-trunc-test-key' });

    const truncFetch = (async () =>
      new Response(
        JSON.stringify({
          model: 'subq-snap-1',
          choices: [
            {
              finish_reason: 'length',
              message: { content: 'Partial output cut off mid-word for Quantum' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const rTrunc = await callOpenAiCompatCompletion({
      model: 'subq:subq-snap-1',
      systemInstruction: 'Write report.',
      contents: 'Explain batteries.',
      fetchImpl: truncFetch,
    });
    assert.equal(rTrunc.finishReason, 'length');
    assert.equal(rTrunc.truncated, true);

    const stopFetch = (async () =>
      new Response(
        JSON.stringify({
          model: 'subq-snap-1',
          choices: [
            {
              finish_reason: 'stop',
              message: { content: 'Complete finished output.' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const rStop = await callOpenAiCompatCompletion({
      model: 'subq:subq-snap-1',
      systemInstruction: 'Write report.',
      contents: 'Explain batteries.',
      fetchImpl: stopFetch,
    });
    assert.equal(rStop.finishReason, 'stop');
    assert.equal(rStop.truncated, false);
  });
});

test('Anthropic Messages API adapter sends x-api-key + anthropic-version, supports extended thinking, extracts usage, and detects max_tokens truncation', async () => {
  await withTempVault(async () => {
    setProviderKey('anthropic', { apiKey: 'sk-ant-test-key-98765' });

    const seenRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenRequests.push({ url: String(input), headers, body });

      if (seenRequests.length === 1) {
        return new Response(
          JSON.stringify({
            model: 'claude-sonnet-4-5-20250929',
            stop_reason: 'max_tokens',
            content: [
              { type: 'thinking', thinking: 'Checking thermodynamic bounds before answering.' },
              { type: 'text', text: 'Partial synthesis cut off at token limit' },
            ],
            usage: {
              input_tokens: 1200,
              cache_read_input_tokens: 400,
              output_tokens: 512,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Second call: test 400 fallback stripping thinking
      if (seenRequests.length === 2) {
        return new Response(
          JSON.stringify({ error: { message: 'thinking not supported on this model' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'claude-haiku-4-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Recovered without thinking.' }],
          usage: { input_tokens: 100, output_tokens: 20 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const r1 = await callUniversalNonGeminiCompletion({
      model: 'anthropic:claude-sonnet-4-5',
      systemInstruction: 'Be rigorous.',
      contents: 'Summarize solid-state electrolyte trade-offs.',
      thinkingLevel: 'HIGH',
      maxOutputTokens: 4096,
      fetchImpl: mockFetch,
    });

    assert.equal(seenRequests[0].url, 'https://api.anthropic.com/v1/messages');
    assert.equal(seenRequests[0].headers['x-api-key'], 'sk-ant-test-key-98765');
    assert.equal(seenRequests[0].headers['anthropic-version'], ANTHROPIC_API_VERSION);
    assert.deepEqual(seenRequests[0].body.thinking, { type: 'enabled', budget_tokens: 12000 });
    assert.equal('temperature' in seenRequests[0].body, false);
    assert.ok(Number(seenRequests[0].body.max_tokens) > 12000);

    assert.equal(r1.provider, 'anthropic');
    assert.equal(r1.usedModel, 'anthropic:claude-sonnet-4-5-20250929');
    assert.equal(r1.thoughtText, 'Checking thermodynamic bounds before answering.');
    assert.equal(r1.text, 'Partial synthesis cut off at token limit');
    assert.equal(r1.finishReason, 'max_tokens');
    assert.equal(r1.truncated, true);
    assert.deepEqual(r1.usage, {
      promptTokens: 1600,
      completionTokens: 512,
      cachedTokens: 400,
      totalTokens: 2112,
    });

    // Test 400 retry without thinking
    const r2 = await callAnthropicCompletion({
      model: 'anthropic:claude-haiku-4-5',
      systemInstruction: 'Brief.',
      contents: 'Hi',
      thinkingLevel: 'LOW',
      fetchImpl: mockFetch,
    });
    assert.equal(r2.text, 'Recovered without thinking.');
    assert.equal(r2.truncated, false);
    assert.equal('thinking' in seenRequests[1].body, true);
    assert.equal('thinking' in seenRequests[2].body, false);
  });
});

test('Ollama works with NO API key, discovers models via /api/tags, and OpenRouter sends attribution headers + captures usage', async () => {
  await withTempVault(async () => {
    // 1. Ollama /api/tags live discovery
    const tagsFetch = (async (input: RequestInfo | URL) => {
      assert.equal(String(input), 'http://127.0.0.1:11434/api/tags');
      return new Response(
        JSON.stringify({
          models: [
            {
              name: 'llama3.3:70b',
              size: 42_000_000_000,
              details: { family: 'llama', parameter_size: '70B' },
            },
            {
              name: 'nomic-embed-text:latest',
              size: 274_000_000,
              details: { family: 'nomic-bert', parameter_size: '137M' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const disc = await discoverOllamaModels(undefined, tagsFetch);
    assert.equal(disc.reachable, true);
    assert.equal(disc.models.length, 2);
    assert.equal(disc.models[0].id, 'ollama:llama3.3:70b');
    assert.equal(disc.models[0].parameterSize, '70B');

    // 2. Ollama chat completion with ZERO API key configured
    let ollamaHeaders: Record<string, string> = {};
    let ollamaUrl = '';
    const ollamaChatFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      ollamaUrl = String(input);
      ollamaHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          model: 'llama3.3:70b',
          choices: [{ finish_reason: 'stop', message: { content: 'Local private reply.' } }],
          usage: { prompt_tokens: 45, completion_tokens: 12, total_tokens: 57 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const ollamaRes = await callUniversalNonGeminiCompletion({
      model: 'ollama:llama3.3:70b',
      systemInstruction: 'Private research.',
      contents: 'Hello local LLM.',
      fetchImpl: ollamaChatFetch,
    });
    assert.equal(ollamaUrl, 'http://127.0.0.1:11434/v1/chat/completions');
    assert.equal('Authorization' in ollamaHeaders, false);
    assert.equal(ollamaRes.text, 'Local private reply.');
    assert.equal(ollamaRes.usage?.totalTokens, 57);

    // 3. OpenRouter headers + usage capture
    setProviderKey('openrouter', { apiKey: 'sk-or-test-123456' });
    let orHeaders: Record<string, string> = {};
    const orFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      orHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          model: 'anthropic/claude-sonnet-4.5',
          choices: [{ finish_reason: 'stop', message: { content: 'Routed via OpenRouter.' } }],
          usage: {
            prompt_tokens: 500,
            completion_tokens: 120,
            prompt_tokens_details: { cached_tokens: 100 },
            total_tokens: 620,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const orRes = await callOpenAiCompatCompletion({
      model: 'openrouter:anthropic/claude-sonnet-4.5',
      systemInstruction: 'Analyze.',
      contents: 'Test OpenRouter.',
      fetchImpl: orFetch,
    });
    assert.ok(orHeaders['HTTP-Referer']);
    assert.ok(orHeaders['X-Title']);
    assert.equal(orRes.usage?.cachedTokens, 100);
    assert.equal(orRes.usage?.totalTokens, 620);
  });
});

test('Custom OpenAI-compatible endpoint test and provider-agnostic embedTexts (OpenAI & Ollama)', async () => {
  await withTempVault(async () => {
    setProviderBaseUrl('custom', 'http://10.0.0.5:8000/v1');

    const customTestFetch = (async (input: RequestInfo | URL) => {
      assert.equal(String(input), 'http://10.0.0.5:8000/v1/models');
      return new Response(
        JSON.stringify({ data: [{ id: 'vllm-qwen-72b' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const customRes = await testCustomOpenAiEndpoint({
      baseUrl: 'http://10.0.0.5:8000/v1',
      fetchImpl: customTestFetch,
    });
    assert.equal(customRes.ok, true);
    assert.deepEqual(customRes.models, ['vllm-qwen-72b']);

    // embedTexts with OpenAI
    setProviderKey('openai', { apiKey: 'sk-openai-embed-test' });
    const openaiEmbedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(String(input), 'https://api.openai.com/v1/embeddings');
      const body = JSON.parse(String(init?.body ?? '{}')) as { model: string; input: string[] };
      assert.equal(body.model, 'text-embedding-3-small');
      assert.equal(body.input.length, 2);
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0.3, 0.4] },
            { index: 0, embedding: [0.1, 0.2] },
          ],
          usage: { prompt_tokens: 14, total_tokens: 14 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const embOpenAi = await embedTexts(['hello', 'world'], {
      provider: 'openai',
      fetchImpl: openaiEmbedFetch,
    });
    assert.equal(embOpenAi.provider, 'openai');
    assert.equal(embOpenAi.dimensions, 2);
    assert.deepEqual(embOpenAi.vectors, [
      [0.1, 0.2],
      [0.3, 0.4],
    ]);

    // embedTexts with local Ollama (/api/embed)
    const ollamaEmbedFetch = (async (input: RequestInfo | URL) => {
      assert.equal(String(input), 'http://127.0.0.1:11434/api/embed');
      return new Response(
        JSON.stringify({ embeddings: [[0.9, 0.1, 0.0]] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const embOllama = await embedTexts(['local pdf chunk'], {
      provider: 'ollama',
      fetchImpl: ollamaEmbedFetch,
    });
    assert.equal(embOllama.provider, 'ollama');
    assert.equal(embOllama.dimensions, 3);
    assert.deepEqual(embOllama.vectors, [[0.9, 0.1, 0.0]]);
  });
});

test('SubQ HTTP 400 unsupported completions model auto-falls back cleanly to subq:subq-savant-latest and succeeds', async () => {
  await withTempVault(async () => {
    setProviderKey('subq', { apiKey: 'subq-test-key-400-fallback' });

    const seenModels: string[] = [];
    const seenBodies: Array<Record<string, unknown>> = [];
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenBodies.push(parsed);
      const requestedModel = String(parsed.model ?? '');
      seenModels.push(requestedModel);

      if (requestedModel === 'subq-snap-1.3') {
        return new Response(
          JSON.stringify({
            error: {
              message: "Model 'subq-snap-1.3' does not support completions requests.",
              type: 'invalid_request_error',
              code: 'validation_error',
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({
          model: requestedModel,
          choices: [{ message: { content: 'Recovered with SubQ Savant Latest' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const result = await callOpenAiCompatCompletion({
      model: 'subq:subq-snap-1.3',
      systemInstruction: 'Edit the report cleanly.',
      contents: 'Fix the chart.',
      thinkingLevel: 'HIGH',
      fetchImpl: mockFetch,
    });

    assert.equal(result.text, 'Recovered with SubQ Savant Latest');
    assert.equal(result.usedModel, 'subq:subq-savant-latest');
    assert.deepEqual(seenModels, ['subq-snap-1.3', 'subq-savant-latest']);
    assert.equal('temperature' in seenBodies[1], false);
  });
});

test('embedTexts batches Gemini inputs in chunks of 100, falls back cleanly on batch failure, and parallelizes Ollama 404 fallback', async () => {
  await withTempVault(async () => {
    setProviderKey('gemini', { apiKey: 'AIza-batch-embed-test-key' });
    const origFetch = globalThis.fetch;

    try {
      // 1. 150 inputs -> exactly 2 batchEmbedContents calls (100 + 50), exact order preserved
      const batchSizes: number[] = [];
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          requests?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const reqs = Array.isArray(body.requests) ? body.requests : [];
        batchSizes.push(reqs.length);
        return new Response(
          JSON.stringify({
            embeddings: reqs.map((r) => {
              const txt = r.content?.parts?.[0]?.text ?? '';
              const num = Number(txt.replace(/[^0-9]/g, '')) || 0;
              return { values: [num, num * 2] };
            }),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const inputs150 = Array.from({ length: 150 }, (_, i) => `chunk-${i}`);
      const batched = await embedTexts(inputs150, { provider: 'gemini' });
      assert.equal(batched.provider, 'gemini');
      assert.equal(batched.vectors.length, 150);
      assert.equal(batchSizes.length, 2, `Expected 2 batched HTTP calls, got ${batchSizes.length}`);
      assert.deepEqual([...batchSizes].sort((a, b) => b - a), [100, 50]);
      assert.deepEqual(batched.vectors[0], [0, 0]);
      assert.deepEqual(batched.vectors[99], [99, 198]);
      assert.deepEqual(batched.vectors[149], [149, 298]);

      // 2. Batch endpoint rejection (HTTP 400 on multi-request batch) falls back cleanly to per-item calls
      let batchRejectCalls = 0;
      let singleCalls = 0;
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          requests?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const reqs = Array.isArray(body.requests) ? body.requests : [];
        if (reqs.length > 1) {
          batchRejectCalls += 1;
          return new Response(JSON.stringify({ error: { message: 'Batch unsupported by proxy' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        singleCalls += 1;
        const txt = reqs[0]?.content?.parts?.[0]?.text ?? '';
        const num = Number(txt.replace(/[^0-9]/g, '')) || 0;
        return new Response(JSON.stringify({ embeddings: [{ values: [num, 1] }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const fallbackRes = await embedTexts(['item-1', 'item-2', 'item-3', 'item-4'], { provider: 'gemini' });
      assert.equal(batchRejectCalls, 1);
      assert.equal(singleCalls, 4);
      assert.deepEqual(fallbackRes.vectors, [
        [1, 1],
        [2, 1],
        [3, 1],
        [4, 1],
      ]);

      // 3. HTTP 429 quota error must NOT trigger per-item fallback storm
      let rateLimitCalls = 0;
      globalThis.fetch = (async () => {
        rateLimitCalls += 1;
        return new Response(JSON.stringify({ error: { message: '429 RESOURCE_EXHAUSTED' } }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      await assert.rejects(
        () => embedTexts(['a', 'b', 'c', 'd'], { provider: 'gemini' }),
        /429|RESOURCE_EXHAUSTED/i,
      );
      assert.equal(rateLimitCalls, 1, 'must not spam per-item fallback on HTTP 429');
    } finally {
      globalThis.fetch = origFetch;
    }

    // 4. Ollama legacy 404 fallback (/api/embeddings) preserves exact order under concurrency
    let maxInFlight = 0;
    let inFlight = 0;
    const ollama404Fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/embed')) {
        return new Response('not found', { status: 404 });
      }
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 10));
      inFlight -= 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { prompt?: string };
      const idx = Number(String(body.prompt ?? '').replace(/[^0-9]/g, '')) || 0;
      return new Response(JSON.stringify({ embedding: [idx, idx + 0.5] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const ollamaInputs = Array.from({ length: 16 }, (_, i) => `doc-${i}`);
    const ollamaRes = await embedTexts(ollamaInputs, { provider: 'ollama', fetchImpl: ollama404Fetch });
    assert.equal(ollamaRes.vectors.length, 16);
    assert.ok(maxInFlight > 1, `Expected concurrent Ollama fallback requests, got maxInFlight=${maxInFlight}`);
    assert.deepEqual(ollamaRes.vectors[0], [0, 0.5]);
    assert.deepEqual(ollamaRes.vectors[15], [15, 15.5]);
  });
});

test('parseSseStreamEvents produces identical events across single-burst and tiny fragmented chunks with CRLF, comments, multi-line data, and trailing event', async () => {
  const payload = [
    ': heartbeat comment',
    'event: content_block_delta',
    'data: {"delta":"hello"}',
    '',
    'data: line-one',
    'data:line-two-no-space',
    '',
    'event:   custom_evt  ',
    'data: ',
    '',
    'data: trailing-without-newline',
  ].join('\r\n');

  const bytes = new TextEncoder().encode(payload);

  const runChunked = async (chunkSize: number) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += chunkSize) {
          controller.enqueue(bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
        }
        controller.close();
      },
    });
    const out: Array<{ event?: string; data: string }> = [];
    for await (const ev of parseSseStreamEvents(stream)) {
      out.push(ev);
    }
    return out;
  };

  const singleBurst = await runChunked(bytes.length);
  const tinyChunks = await runChunked(7);
  const oneByteChunks = await runChunked(1);

  assert.deepEqual(singleBurst, [
    { event: 'content_block_delta', data: '{"delta":"hello"}' },
    { data: 'line-one\nline-two-no-space' },
    { event: 'custom_evt', data: '' },
    { data: 'trailing-without-newline' },
  ]);
  assert.deepEqual(tinyChunks, singleBurst);
  assert.deepEqual(oneByteChunks, singleBurst);
});

