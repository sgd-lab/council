import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeWorkGroupLiveStatus,
  filterWorkEntries,
  formatWorkingTimerNow,
  isWorkEntryPendingQuestion,
  partitionWorkEntries,
  shouldRenderWorkGroupRow,
  summarizeWorkGroup,
  WORK_GROUP_FILTER_MODES,
  type TimelineWorkEntry,
} from './TimelineWorkGroupRows.logic';

const SAMPLE_ENTRIES: TimelineWorkEntry[] = [
  { id: 'w1', itemType: 'search', title: 'Search PubMed', query: 'mRNA LNP', status: 'completed', durationMs: 1200 },
  { id: 'w2', itemType: 'reasoning', title: 'Synthesize hypotheses', status: 'completed', durationMs: 800 },
  { id: 'w3', itemType: 'tool_call', title: 'Verify DOI', status: 'failed', durationMs: 400 },
  { id: 'w4', itemType: 'delegation', title: 'Run scout', status: 'running', durationMs: 3000 },
  {
    id: 'w5',
    itemType: 'question_answer',
    title: 'Scope clarification',
    status: 'waiting',
    questionAnswer: { question: 'Include preprints?', status: 'pending' },
  },
];

test('TimelineWorkGroupRows supports all 4 filter modes and always keeps errors & pending questions', () => {
  assert.deepEqual(
    WORK_GROUP_FILTER_MODES.map((m) => m.id),
    ['show-all', 'hide-successful', 'hide-all', 'zen'],
  );

  // Show all
  assert.equal(shouldRenderWorkGroupRow(SAMPLE_ENTRIES, 'show-all'), true);
  assert.equal(filterWorkEntries(SAMPLE_ENTRIES, 'show-all').length, 5);

  // Hide successful keeps running, failed, and pending questions
  assert.equal(shouldRenderWorkGroupRow(SAMPLE_ENTRIES, 'hide-successful'), true);
  assert.deepEqual(
    filterWorkEntries(SAMPLE_ENTRIES, 'hide-successful').map((e) => e.id),
    ['w3', 'w4', 'w5'],
  );

  // Hide all keeps failed and pending questions visible even when routine steps are collapsed
  assert.equal(shouldRenderWorkGroupRow(SAMPLE_ENTRIES, 'hide-all'), true);
  assert.deepEqual(
    filterWorkEntries(SAMPLE_ENTRIES, 'hide-all').map((e) => e.id),
    ['w3', 'w5'],
  );

  // Zen keeps failed and pending questions visible, hides everything else
  assert.equal(shouldRenderWorkGroupRow(SAMPLE_ENTRIES, 'zen'), true);
  assert.deepEqual(
    filterWorkEntries(SAMPLE_ENTRIES, 'zen').map((e) => e.id),
    ['w3', 'w5'],
  );

  // Zen hides a purely successful/routine group completely
  const routineOnly = SAMPLE_ENTRIES.slice(0, 2);
  assert.equal(shouldRenderWorkGroupRow(routineOnly, 'zen'), false);
  assert.equal(filterWorkEntries(routineOnly, 'zen').length, 0);

  const summary = summarizeWorkGroup(SAMPLE_ENTRIES, 'hide-successful');
  assert.equal(summary.total, 5);
  assert.equal(summary.completed, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.running, 2);
  assert.equal(summary.pendingQuestions, 1);
  assert.equal(summary.urgentCount, 2);
  assert.equal(summary.visibleCount, 3);
  assert.equal(summary.hiddenCount, 2);
});

test('answered question_answer entries are treated as non-urgent and hidden in Zen', () => {
  const answered: TimelineWorkEntry = {
    id: 'qa-done',
    itemType: 'question_answer',
    title: 'Answered clarification',
    status: 'completed',
    questionAnswer: { question: 'Include preprints?', answer: 'Yes, tier 2 only.', status: 'answered' },
  };
  assert.equal(isWorkEntryPendingQuestion(answered), false);
  assert.equal(shouldRenderWorkGroupRow([answered], 'zen'), false);
  assert.equal(filterWorkEntries([answered], 'hide-successful').length, 0);
});

test('describeWorkGroupLiveStatus and formatWorkingTimerNow produce calm status lines', () => {
  assert.equal(
    describeWorkGroupLiveStatus([
      { id: 's1', itemType: 'search', title: 'Search', query: 'transformer lead times', status: 'running' },
    ]),
    'Searching “transformer lead times”',
  );
  assert.equal(
    describeWorkGroupLiveStatus([
      { id: 'r1', itemType: 'resource_read', title: 'Read', resourcePath: 'smith2025.pdf', status: 'running' },
    ]),
    'Reading smith2025.pdf',
  );

  const start = '2026-12-22T10:00:00.000Z';
  assert.equal(formatWorkingTimerNow(start, Date.parse('2026-12-22T10:00:15.000Z')), '15s');
  assert.equal(formatWorkingTimerNow(start, Date.parse('2026-12-22T10:02:05.000Z')), '2m 5s');
  assert.equal(formatWorkingTimerNow('not-a-date', 1000), '0s');
});

test('partitionWorkEntries separates reasoning traces from actions and summarizes completed research steps clearly', () => {
  const entries: TimelineWorkEntry[] = [
    { id: 'r1', itemType: 'reasoning', title: 'Thought', reasoningText: 'Planning queries', status: 'completed' },
    { id: 's1', itemType: 'search', title: 'Search 1', query: 'scaling', status: 'completed' },
    { id: 's2', itemType: 'search', title: 'Search 2', query: 'verifier', status: 'completed' },
    { id: 'rd1', itemType: 'resource_read', title: 'Read paper', resourcePath: 'arxiv.org', status: 'completed' },
  ];

  const { reasoning, actions } = partitionWorkEntries(entries);
  assert.equal(reasoning.length, 1);
  assert.equal(actions.length, 3);
  assert.equal(describeWorkGroupLiveStatus(actions), '2 searches · 1 read');
});
