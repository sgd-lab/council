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
  extractOpenAiThoughtAndText,
  testApiKeyConnection,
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
