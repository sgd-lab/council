import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSubagentsVirtualRows,
  buildUnifiedSubagentEntries,
  cleanSubagentActionPreview,
  filterSubagentEntries,
  formatCompactCost,
  formatCompactTokens,
  formatDisplayModelName,
  formatSubagentElapsed,
  formatSubagentFooterSummary,
  getProviderBrandMeta,
  inferSubagentActivityKind,
  MAX_SUBAGENT_TREE_DEPTH,
} from './SubagentsPanel.logic';
import { parseUnifiedDiffLines } from './WorkDiffModal';
import type { RuntimeRequest, SubagentThreadSummary } from '../../stores/orchestrationTypes';

function makeSummary(
  id: string,
  overrides: Partial<SubagentThreadSummary> = {},
): SubagentThreadSummary {
  const start = '2026-12-22T10:00:00.000Z';
  return {
    id,
    threadId: id,
    title: `Task ${id}`,
    role: 'scout',
    model: 'gemini-4-hydrogen',
    modelLabel: 'Gemini 4 Hydrogen',
    provider: 'gemini',
    wavePhase: 'Scout',
    lineage: {
      parentThreadId: 'root:c1',
      rootThreadId: 'root:c1',
      depth: 1,
      source: 'deep_research',
    },
    status: 'completed',
    startedAt: start,
    completedAt: '2026-12-22T10:00:14.000Z',
    currentActionPreview: 'Finished reading source',
    interactive: true,
    childCount: 0,
    updatedAt: start,
    ...overrides,
  };
}

test('buildUnifiedSubagentEntries enforces depth <= 3, computes forkCount, and maps waiting requests', () => {
  const summaries: SubagentThreadSummary[] = [
    makeSummary('t1', { status: 'running', completedAt: null }),
    makeSummary('t2', {
      lineage: { parentThreadId: 't1', rootThreadId: 'root:c1', depth: 2, source: 'delegate_task' },
      status: 'running',
      completedAt: null,
    }),
    makeSummary('t3', {
      lineage: { parentThreadId: 't2', rootThreadId: 'root:c1', depth: 3, source: 'delegate_task' },
      status: 'completed',
    }),
    makeSummary('t4', {
      lineage: { parentThreadId: 't3', rootThreadId: 'root:c1', depth: 4, source: 'delegate_task' },
      status: 'completed',
    }),
    makeSummary('t5', {
      lineage: { parentThreadId: 't4', rootThreadId: 'root:c1', depth: 5, source: 'delegate_task' },
      status: 'completed',
    }),
  ];

  const req: RuntimeRequest = {
    id: 'req-1',
    threadId: 'root:c1',
    sourceThreadId: 't2',
    sourceThreadTitle: 'Task t2',
    bubbledFromChild: true,
    kind: 'clarification',
    status: 'pending',
    prompt: 'Include non-English trials?',
    createdAt: '2026-12-22T10:00:05.000Z',
    updatedAt: '2026-12-22T10:00:05.000Z',
  };

  const entries = buildUnifiedSubagentEntries({
    subagentSummaries: summaries,
    pendingRequests: [req],
    rootThreadId: 'root:c1',
  });

  const byId = new Map(entries.map((e) => [e.id, e]));
  assert.equal(byId.get('t1')?.forkCount, 1);
  assert.equal(byId.get('t1')?.depth, 0);
  assert.equal(byId.get('t2')?.depth, 1);
  assert.equal(byId.get('t2')?.status, 'waiting');
  assert.equal(byId.get('t2')?.pendingQuestion, 'Include non-English trials?');
  assert.equal(byId.get('t3')?.depth, 2);
  assert.equal(byId.get('t4')?.depth, MAX_SUBAGENT_TREE_DEPTH);
  assert.equal(byId.get('t5')?.depth, MAX_SUBAGENT_TREE_DEPTH);
});

test('buildSubagentsVirtualRows auto-expands only active phases and respects manual toggle', () => {
  const summaries: SubagentThreadSummary[] = [
    ...Array.from({ length: 3 }, (_, i) =>
      makeSummary(`scout-live-${i}`, { wavePhase: 'Scout', status: 'running', completedAt: null }),
    ),
    ...Array.from({ length: 12 }, (_, i) =>
      makeSummary(`crit-done-${i}`, { wavePhase: 'Critique', role: 'auditor', status: 'completed' }),
    ),
  ];

  const entries = buildUnifiedSubagentEntries({
    subagentSummaries: summaries,
    rootThreadId: 'root:c1',
  });

  assert.equal(formatSubagentFooterSummary(entries), '3 running · 12 done · 15 subagents');

  const autoRows = buildSubagentsVirtualRows({
    entries,
    phaseManualExpanded: {},
    collapsedAgentIds: new Set(),
  });

  // Scout (active) auto-expanded -> 1 header + 3 agents. Critique (done) collapsed -> 1 header only.
  assert.equal(autoRows.length, 5);
  assert.deepEqual(autoRows[0], {
    kind: 'phase',
    key: 'phase:Scout',
    phase: 'Scout',
    totalCount: 3,
    activeCount: 3,
    failedCount: 0,
    waitingCount: 0,
    expanded: true,
  });
  assert.deepEqual(autoRows[4], {
    kind: 'phase',
    key: 'phase:Critique',
    phase: 'Critique',
    totalCount: 12,
    activeCount: 0,
    failedCount: 0,
    waitingCount: 0,
    expanded: false,
  });

  // Manually expanding Critique shows its 12 rows.
  const expandedCritique = buildSubagentsVirtualRows({
    entries,
    phaseManualExpanded: { Critique: true, Scout: false },
    collapsedAgentIds: new Set(),
  });
  assert.equal(expandedCritique.length, 14);
});

test('formatSubagentElapsed formats live, waiting, failed, and done durations concisely', () => {
  const start = '2026-12-22T10:00:00.000Z';
  assert.equal(
    formatSubagentElapsed(
      { status: 'running', startedAt: start, completedAt: null },
      Date.parse('2026-12-22T10:00:14.000Z'),
    ),
    'Working · 14s',
  );
  assert.equal(
    formatSubagentElapsed({ status: 'waiting', startedAt: null, completedAt: null }),
    'Waiting',
  );
  assert.equal(
    formatSubagentElapsed({ status: 'failed', startedAt: start, completedAt: null }),
    'Failed',
  );
  assert.equal(
    formatSubagentElapsed({
      status: 'completed',
      startedAt: start,
      completedAt: '2026-12-22T10:01:05.000Z',
    }),
    '1m 5s',
  );
});

test('filterSubagentEntries preserves parent ancestors for tree rails and filters by tab/query', () => {
  const entries = buildUnifiedSubagentEntries({
    rootThreadId: 'root:f',
    subagentSummaries: [
      makeSummary('p1', {
        title: 'Parent Scout',
        lineage: { parentThreadId: 'root:f', rootThreadId: 'root:f', depth: 1, source: 'deep_research' },
        status: 'completed',
        childCount: 1,
      }),
      makeSummary('c1', {
        title: 'Child Critic',
        role: 'auditor',
        provider: 'anthropic',
        model: 'anthropic:claude-sonnet-4-5',
        modelLabel: 'claude-sonnet-4-5',
        lineage: { parentThreadId: 'p1', rootThreadId: 'root:f', depth: 2, source: 'deep_research' },
        status: 'failed',
        currentActionPreview: 'Rate limit exceeded',
      }),
    ],
  });

  const failedOnly = filterSubagentEntries(entries, 'failed', '');
  assert.deepEqual(failedOnly.map((e) => e.id), ['p1', 'c1']);

  const byQuery = filterSubagentEntries(entries, 'all', 'rate limit');
  assert.deepEqual(byQuery.map((e) => e.id), ['p1', 'c1']);

  assert.equal(getProviderBrandMeta('anthropic').code, 'A');
  assert.equal(getProviderBrandMeta('gemini').code, 'G');
  assert.equal(formatCompactTokens(2450), '2.5k');
  assert.equal(formatCompactCost(0.042), '$0.042');
});

test('parseUnifiedDiffLines parses hunks, additions, deletions, and line numbers', () => {
  const diff = [
    '--- a/report.md',
    '+++ b/report.md',
    '@@ -10,2 +10,3 @@',
    ' unchanged line',
    '-old claim',
    '+verified claim',
    '+added citation',
  ].join('\n');
  const rows = parseUnifiedDiffLines(diff);
  assert.equal(rows.filter((r) => r.kind === 'add').length, 2);
  assert.equal(rows.filter((r) => r.kind === 'del').length, 1);
  const firstAdd = rows.find((r) => r.kind === 'add');
  assert.equal(firstAdd?.rightNo, 11);
  assert.equal(firstAdd?.text, 'verified claim');
});

test('formatDisplayModelName normalizes inconsistent model slugs and labels consistently', () => {
  assert.equal(formatDisplayModelName('coarena:gpt-6-1-sol', 'Gpt 6 1 Sol'), 'GPT-6.1 Sol');
  assert.equal(formatDisplayModelName('coarena:gpt-6-2-astra', null), 'GPT-6.2 Astra');
  assert.equal(formatDisplayModelName('gemini-4-hydrogen', 'gemini-4-hydrogen'), 'Gemini 4 Hydrogen');
  assert.equal(formatDisplayModelName('gemini-3.1-flash-lite', null), 'Gemini 3.1 Flash Lite');
  assert.equal(formatDisplayModelName('anthropic:claude-sonnet-4-5', null), 'Claude Sonnet 4.5');
  assert.equal(getProviderBrandMeta('coarena', 'coarena:gpt-6-1-sol').code, 'O');
});

test('cleanSubagentActionPreview strips redundant completed prefixes and inferSubagentActivityKind classifies live verbs', () => {
  assert.equal(cleanSubagentActionPreview('Completed · 38 sources', 'completed'), '38 sources');
  assert.equal(cleanSubagentActionPreview('Completed', 'completed'), '');
  assert.equal(cleanSubagentActionPreview('Reading arxiv.org/abs/2502.11402', 'running'), 'Reading arxiv.org/abs/2502.11402');

  assert.equal(inferSubagentActivityKind('Thinking through scaling laws', 'running'), 'thinking');
  assert.equal(inferSubagentActivityKind('Reading IEA Report p. 12', 'running'), 'reading');
  assert.equal(inferSubagentActivityKind('Searching OpenAlex for verifier benchmarks', 'running'), 'searching');
  assert.equal(inferSubagentActivityKind('Drafting synthesis section', 'running'), 'writing');
  assert.equal(inferSubagentActivityKind('Completed · 50 sources', 'completed'), 'done');
});
