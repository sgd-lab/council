import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countMarkdownWords } from '../../src/council/protocol';
import { getResearchModeProfile } from '../../src/council/researchMode';
import {
  buildMultiPartResearchPlan,
  compactRollingContext,
  executeMultiPartResearch,
  type CompletedPartCheckpoint,
} from './multiPartPlanner';
import {
  callWithTransientRetry,
  parseJsonObjectSafely,
  runWithTimeoutGuard,
} from './modelGateway';
import { parseAndEnsureResearchPlan } from './researchPlan';
import type { AllocatableModel } from './swarmAllocation';
import { resolveEffectiveSynthesisDepth } from './pipeline/synthesisStage';

const SAMPLE_MODELS: AllocatableModel[] = [
  { id: 'gemini-2.5-pro', provider: 'gemini', tier: 'deep', available: true },
  { id: 'gpt-4o', provider: 'openai', tier: 'default', available: true },
  { id: 'claude-3-7-sonnet', provider: 'anthropic', tier: 'deep', available: true },
  { id: 'gemini-2.5-flash', provider: 'gemini', tier: 'fast', available: true },
];

describe('multiPartPlanner & resilience primitives', () => {
  it('plans a single short topic as 1 part with default 7-agent roster', () => {
    const plan = buildMultiPartResearchPlan({
      prompt: 'Solid-state lithium battery cathode degradation',
      availableModels: SAMPLE_MODELS,
      researchMode: 'fast',
    });
    assert.equal(plan.parts.length, 1);
    assert.equal(plan.isMultiPart, false);
    assert.equal(plan.totalSubAgents, 7);
    assert.equal(plan.parts[0].partNumber, 1);
    assert.equal(plan.parts[0].subAgents.length, 7);
    assert.ok(plan.parts[0].targetSectionOutline.length >= 3);
  });

  it('decomposes multi-topic numbered prompts into ordered Part 1..N plans without artificial cap', () => {
    const prompt = [
      'Comprehensive multi-part study:',
      '1. Grid-scale solid-state battery economics',
      '2. Small modular nuclear reactor licensing bottlenecks',
      '3. High-voltage DC transmission interconnect queues',
      '4. Green hydrogen electrolyzer capex curves',
      '5. Geothermal enhanced drilling thermodynamics',
      '6. Industrial heat pump decarbonization pathways',
    ].join('\n');

    const plan = buildMultiPartResearchPlan({
      prompt,
      availableModels: SAMPLE_MODELS,
      researchMode: 'deep',
    });
    assert.equal(plan.isMultiPart, true);
    assert.equal(plan.parts.length, 6);
    assert.equal(plan.scopeTier, 'mega');
    plan.parts.forEach((part, idx) => {
      assert.equal(part.partNumber, idx + 1);
      assert.equal(part.id, `part-${idx + 1}`);
      assert.ok(part.subAgents.length >= 1);
      assert.ok(part.targetSectionOutline[0].includes(`Part ${idx + 1}`));
    });
  });

  it('compacts rolling context strictly within maxChars even across 10 parts', () => {
    const entries = Array.from({ length: 10 }, (_, idx) => ({
      partNumber: idx + 1,
      title: `Mega Part ${idx + 1} Analysis`,
      summary: 'A'.repeat(1200),
      citationIds: [`ev-${idx * 3 + 1}`, `ev-${idx * 3 + 2}`, `ev-${idx * 3 + 3}`],
    }));
    const compacted = compactRollingContext(entries, 2400);
    assert.ok(compacted.length <= 2400);
    assert.ok(compacted.includes('Part 1'));
    assert.ok(compacted.includes('Part 10'));
  });

  it('supports lossless checkpoint resume skipping of already completed parts', async () => {
    const plan = buildMultiPartResearchPlan({
      prompt: 'Analyze: (1) Fusion plasma confinement; (2) Superconducting magnet supply chains; (3) Tritium breeding blankets',
      availableModels: SAMPLE_MODELS,
      researchMode: 'deep',
    });
    assert.equal(plan.parts.length, 3);

    const priorCheckpoint: CompletedPartCheckpoint = {
      partNumber: 1,
      partId: 'part-1',
      title: plan.parts[0].title,
      topicScope: plan.parts[0].topicScope,
      status: 'completed',
      completedAt: new Date().toISOString(),
      subAgentsTotal: plan.parts[0].subAgents.length,
      subAgentsCompleted: plan.parts[0].subAgents.length,
      subAgentsFailed: 0,
      wavesExecuted: 1,
      maxObservedConcurrency: 2,
      evidenceIds: ['ev-1'],
      evidenceSnapshot: [
        {
          id: 'ev-1',
          provider: 'google_search',
          query: 'fusion plasma confinement',
          url: 'https://example.org/fusion-1',
          title: 'Tokamak Q-Factor Progress 2026',
          rawSnippet: 'Sustained H-mode confinement reached 180 seconds.',
          extractedFacts: ['180 seconds H-mode'],
          retrievedBy: 'researcher-1',
          retrievedAt: new Date().toISOString(),
        },
      ],
      draftedMarkdown: '## Part 1: Fusion plasma confinement\n\nSustained confinement reached 180 seconds [ev-1].',
      compactedSummary: 'Sustained confinement reached 180 seconds [ev-1].',
      durationMs: 120,
    };

    const executedPartIds = new Set<string>();
    const result = await executeMultiPartResearch({
      plan,
      completedPartIds: new Set(['part-1']),
      previousCheckpoints: new Map([['part-1', priorCheckpoint]]),
      executeSubAgent: async ({ part, agent, model }) => {
        executedPartIds.add(part.id);
        return {
          agentId: agent.id,
          agentName: agent.name,
          role: agent.role,
          modelUsed: model,
          topic: part.title,
          findings: [`Verified benchmark for ${part.title} by ${agent.name} [local-1].`],
          evidence: [
            {
              localId: 'local-1',
              title: `${part.title} Empirical Study (${agent.id})`,
              url: `https://example.org/${part.id}/${agent.id}`,
              snippet: `Empirical evidence snippet for ${part.title}.`,
            },
          ],
        };
      },
    });

    assert.equal(executedPartIds.has('part-1'), false);
    assert.equal(executedPartIds.has('part-2'), true);
    assert.equal(executedPartIds.has('part-3'), true);
    assert.equal(result.completedParts.length, 3);
    assert.ok(result.manuscript.includes('Sustained confinement reached 180 seconds [ev-1]'));
    assert.ok(result.manuscript.includes('Part 2:'));
    assert.ok(result.manuscript.includes('Part 3:'));
  });

  it('recovers fenced, think-tagged, and trailing-comma JSON safely without throwing', () => {
    const messy = `<think>reasoning about json</think>\nHere is the result:\n\`\`\`json\n{"needsGapFill": true, "gapSummary": "Missing 2026 benchmarks", "verificationQueries": ["q1", "q2",],}\n\`\`\``;
    const parsed = parseJsonObjectSafely<{ needsGapFill: boolean; verificationQueries: string[] }>(messy);
    assert.ok(parsed);
    assert.equal(parsed.needsGapFill, true);
    assert.deepEqual(parsed.verificationQueries, ['q1', 'q2']);
    assert.equal(parseJsonObjectSafely('totally invalid not json'), null);
  });

  it('retries transient 429/500/timeout errors and enforces per-call timeout guards', async () => {
    let attempts = 0;
    const value = await callWithTransientRetry(
      async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('HTTP 429 RESOURCE_EXHAUSTED');
        if (attempts === 2) throw new Error('HTTP 503 UNAVAILABLE');
        return 'recovered-ok';
      },
      { maxRetries: 3, baseDelayMs: 15, maxDelayMs: 40, timeoutMs: 1000 },
    );
    assert.equal(value, 'recovered-ok');
    assert.equal(attempts, 3);

    await assert.rejects(
      () =>
        runWithTimeoutGuard(
          () => new Promise<string>(() => {}),
          { timeoutMs: 60, label: 'HangingProvider' },
        ),
      (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
    );
  });

  it('scales parseAndEnsureResearchPlan beyond 4 tracks for multi-topic prompts', () => {
    const prompt =
      'Analyze: Topic Alpha; Topic Beta; Topic Gamma; Topic Delta; Topic Epsilon; Topic Zeta';
    const plan = parseAndEnsureResearchPlan('invalid non-json', prompt, 6, 2);
    assert.equal(plan.branches.length, 6);
  });

  it('plans Deep Mode with 6-10 chapters and 1200-2000+ word targets and preserves full chapter prose during stitching', async () => {
    const deepProfile = getResearchModeProfile('deep');
    const plan = buildMultiPartResearchPlan({
      prompt: 'Solid-state lithium-metal EV battery manufacturing readiness and pack economics',
      availableModels: SAMPLE_MODELS,
      researchMode: 'deep',
    });

    assert.equal(plan.isMultiPart, true);
    assert.ok(plan.parts.length >= 6 && plan.parts.length <= 10);
    for (const part of plan.parts) {
      assert.ok(part.targetWordsMin >= 1200);
      assert.ok(part.targetWordsMax >= 2000);
    }

    const depth = resolveEffectiveSynthesisDepth('deep', deepProfile, plan.parts.length);
    assert.ok(depth.chapterTargetWordsMin >= 1200);
    assert.ok(depth.chapterTargetWordsMax >= 2000);
    assert.ok(depth.targetWordsMin >= 8000);
    assert.ok(depth.targetWordsMax >= 15000);
    assert.ok(depth.synthesisMaxOutputTokens >= 12288);
    assert.ok(depth.maxContinuations >= 5);

    const chapterBodies = new Map<number, string>();
    const result = await executeMultiPartResearch({
      plan,
      concurrency: 6,
      executeSubAgent: async ({ part, agent, model }) => ({
        agentId: agent.id,
        agentName: agent.name,
        role: agent.role,
        modelUsed: model,
        topic: part.title,
        findings: [`Finding for part ${part.partNumber} [local-1].`],
        evidence: [
          {
            localId: 'local-1',
            title: `Cited Primary Study Part ${part.partNumber} (${agent.id})`,
            url: `https://deep.example.org/p${part.partNumber}/${agent.id}/cited`,
            snippet: 'Primary quantitative benchmark data.',
          },
          {
            localId: 'local-2',
            title: `Uncited Background Crawl Part ${part.partNumber} (${agent.id})`,
            url: `https://deep.example.org/p${part.partNumber}/${agent.id}/uncited`,
            snippet: 'Uncited background search snippet.',
          },
        ],
      }),
      synthesizePart: async ({ part, partEvidence }) => {
        const citedId = partEvidence[0]?.id ?? 'ev-1';
        const marker = `UNIQUE_CHAPTER_${part.partNumber}_SENTINEL`;
        const body = [
          `## Part ${part.partNumber}: ${part.title}`,
          '',
          `${marker} ` +
            Array.from(
              { length: 40 },
              (_, idx) =>
                `Detailed analytical paragraph ${idx + 1} evaluating cell electrochemistry, cathode areal loading, stack pressure trade-offs, and manufacturing yield dynamics across pilot gigafactory lines [${citedId}].`,
            ).join(' '),
        ].join('\n');
        chapterBodies.set(part.partNumber, marker);
        return body;
      },
      synthesizeExecutive: async ({ plan: p, completedParts }) => ({
        executiveMarkdown: [
          '<tool_call>{"name":"draft_exec","arguments":{}}</tool_call>',
          `# ${p.title}`,
          '',
          '## 01. Executive Summary',
          '',
          `Executive synthesis integrating all ${completedParts.length} specialist chapters [ev-1].`,
          '',
          'council-visual {"kind":"echarts","title":"Throughput Index","chartType":"bar","categories":["Ch1","Ch2"],"series":[{"name":"Index","data":[88,94]}],"citations":["ev-1"]}',
        ].join('\n'),
        closingMarkdown: [
          '## Counter-Evidence & Risks',
          '',
          'Methodological trade-offs remain bounded by sulfide moisture sensitivity [ev-1].',
        ].join('\n'),
      }),
    });

    for (const [partNum, marker] of chapterBodies.entries()) {
      assert.ok(
        result.manuscript.includes(marker),
        `Expected Part ${partNum} full chapter prose to be preserved verbatim`,
      );
    }

    assert.ok(countMarkdownWords(result.manuscript) > 4000);
    assert.ok(!result.manuscript.includes('<tool_call>'));
    assert.ok(!result.manuscript.includes('\ncouncil-visual {'));
    assert.ok(result.manuscript.includes('```council-visual\n'));
    assert.ok(result.manuscript.includes('## References'));

    const refSection = result.manuscript.slice(result.manuscript.indexOf('## References'));
    const refLines = refSection.split('\n').filter((l) => l.startsWith('- [ev-'));
    assert.ok(result.evidence.length > refLines.length);
    assert.ok(!refSection.includes('/uncited'));
  });
});
