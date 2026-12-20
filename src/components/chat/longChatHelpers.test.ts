import test from 'node:test';
import assert from 'node:assert/strict';
import type { CompactionSummaryItem } from '../../council/longChatTypes';
import type { ChatMessage, CouncilSession } from '../../council/types';
import {
  applyDeltaPacket,
  applyTokenDeltaPacket,
  mergePrependedBoard,
  mergePrependedMessages,
  reconcileServerSession,
} from '../app/useSessionSubscription';
import {
  buildChatStreamItems,
  dedupeAndSortSubAgentTimeline,
  evaluateModelSwitchWarning,
  formatTokenCount,
  getContextMeterTone,
  MAX_RAW_PROMPT_BYTES,
  validatePromptSize,
  validateUploadBatch,
} from './longChatHelpers';

function mockSession(overrides: Partial<CouncilSession> = {}): CouncilSession {
  return {
    id: 'council-lc-1',
    title: 'Long Chat Test',
    researchBrief: 'Brief',
    status: 'active',
    orchestrationStage: 'idle',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    boardSeq: 0,
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'AUTO',
    providerPolicy: { mode: 'auto', enabledProviders: [], fallbackToGoogleSearch: true },
    channels: [],
    members: [],
    board: [],
    sections: [],
    evidence: [],
    citations: [],
    chat: [],
    report: {
      title: 'T',
      markdown: '',
      wordCount: 0,
      revision: 1,
      updatedAt: '2026-12-20T00:00:00.000Z',
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: '2026-12-20T00:00:00.000Z',
      goal: { title: '', line: '' },
      headline: '',
      running_summary: '',
      phase: { label: '', index: 0, total: 1 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: [],
    monitor: {
      cronActive: false,
      dormant: true,
      intervalSeconds: 180,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: '2026-12-20T00:00:00.000Z',
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    ...overrides,
  };
}

test('reconcileServerSession enforces single-writer seq ordering and preserves lastSeq (C-23, C-25)', () => {
  const s10 = mockSession({ title: 'Seq 10', streamSeq: 10 });
  const init = reconcileServerSession({ session: null, lastSeq: null }, s10, 10);
  assert.equal(init.nextState.lastSeq, 10);

  // Stale REST update with seq 8 is ignored
  const stale = mockSession({ title: 'Stale Seq 8', streamSeq: 8 });
  const ignored = reconcileServerSession(init.nextState, stale, 8);
  assert.equal(ignored.ignoredStale, true);
  assert.equal(ignored.nextState.session?.title, 'Seq 10');
  assert.equal(ignored.nextState.lastSeq, 10);

  // Missing seq preserves existing lastSeq rather than nulling it
  const noSeq = mockSession({ title: 'Fresh No Seq' });
  const preserved = reconcileServerSession(init.nextState, noSeq, null);
  assert.equal(preserved.nextState.lastSeq, 10);
  assert.equal(preserved.nextState.session?.streamSeq, 10);

  // Newer seq advances lastSeq cleanly
  const s12 = mockSession({ title: 'Seq 12', streamSeq: 12 });
  const advanced = reconcileServerSession(preserved.nextState, s12, 12);
  assert.equal(advanced.nextState.lastSeq, 12);
  assert.equal(advanced.nextState.session?.title, 'Seq 12');
});

test('reconcileServerSession preserves older prepended chat messages and board posts', () => {
  const msg1: ChatMessage = { id: 'm1', seq: 1, role: 'user', text: 'old', timestamp: '2026-12-20T00:00:01Z' };
  const msg5: ChatMessage = { id: 'm5', seq: 5, role: 'assistant', text: 'new', timestamp: '2026-12-20T00:00:05Z' };
  const current = mockSession({
    chat: [msg1, msg5],
    board: [
      { seq: 1, channel: 'main', author: 'a', text: 'old', mentions: [], channelMentions: [], isAll: false, isDone: false, isFeedback: false, isDefaultFeedback: false, isStall: false, isQuota: false, refs: [], timestamp: '2026-12-20T00:00:01Z' },
      { seq: 5, channel: 'main', author: 'a', text: 'new', mentions: [], channelMentions: [], isAll: false, isDone: false, isFeedback: false, isDefaultFeedback: false, isStall: false, isQuota: false, refs: [], timestamp: '2026-12-20T00:00:05Z' },
    ],
    streamSeq: 5,
  });
  const windowedFresh = mockSession({
    chat: [msg5],
    board: [current.board[1]],
    streamSeq: 6,
  });
  const merged = reconcileServerSession({ session: current, lastSeq: 5 }, windowedFresh, 6);
  assert.deepEqual(merged.nextState.session?.chat.map((m) => m.seq), [1, 5]);
  assert.deepEqual(merged.nextState.session?.board.map((b) => b.seq), [1, 5]);
});

test('applyDeltaPacket and applyTokenDeltaPacket return needsResync + error on corrupt ops (C-24)', () => {
  const s = mockSession({
    streamSeq: 1,
    chat: [{ id: 'm1', role: 'assistant', text: '', partialText: '', status: 'streaming', timestamp: '2026-12-20T00:00:00Z' }],
  });
  const badDelta = applyDeltaPacket(
    { session: s, lastSeq: 1 },
    {
      kind: 'session_delta',
      councilId: s.id,
      seq: 2,
      prevSeq: 1,
      changedAt: '2026-12-20T00:00:01Z',
      hasChanges: true,
      op: { k: 'o', s: { title: { k: 'sd', p: 99, s: 10, m: 'bad' } } },
    },
  );
  assert.equal(badDelta.needsResync, true);
  assert.ok(badDelta.error?.includes('out of bounds'));

  const tok = applyTokenDeltaPacket(
    { session: s, lastSeq: 1 },
    {
      kind: 'chat_token_delta',
      councilId: s.id,
      messageId: 'm1',
      runId: 'r1',
      offset: 0,
      delta: 'Streaming…',
      seq: 2,
    },
  );
  assert.equal(tok.needsResync, false);
  assert.equal(tok.nextState.session?.chat[0].partialText, 'Streaming…');
});

test('mergePrependedMessages and mergePrependedBoard deduplicate and sort ascending', () => {
  const mergedMsgs = mergePrependedMessages(
    [{ id: 'm2', seq: 2, role: 'assistant', text: 'new', timestamp: '2026-12-20T00:02Z' }],
    [
      { id: 'm1', seq: 1, role: 'user', text: 'old', timestamp: '2026-12-20T00:01Z' },
      { id: 'm2', seq: 2, role: 'assistant', text: 'dup', timestamp: '2026-12-20T00:02Z' },
    ],
  );
  assert.deepEqual(mergedMsgs.map((m) => [m.id, m.text]), [['m1', 'old'], ['m2', 'new']]);

  const b1 = { seq: 1, channel: 'main', author: 'a', text: '1', mentions: [], channelMentions: [], isAll: false, isDone: false, isFeedback: false, isDefaultFeedback: false, isStall: false, isQuota: false, refs: [], timestamp: '2026-12-20T00:01Z' };
  const b2 = { ...b1, seq: 2, text: '2' };
  assert.deepEqual(mergePrependedBoard([b2], [b1, b2]).map((b) => b.seq), [1, 2]);
});

test('validatePromptSize enforces 128 KB UTF-8 hard cap and validateUploadBatch enforces 5 files / 25 MB (C-33)', () => {
  assert.equal(validatePromptSize('hello world').ok, true);
  const tooBig = 'x'.repeat(MAX_RAW_PROMPT_BYTES + 1);
  assert.equal(validatePromptSize(tooBig).ok, false);

  const sixFiles = Array.from({ length: 6 }, (_, i) => ({
    name: `doc-${i}.pdf`,
    type: 'application/pdf',
    size: 1024,
  }));
  const batchRes = validateUploadBatch(sixFiles);
  assert.equal(batchRes.validFiles.length, 5);
  assert.equal(batchRes.errors.length, 1);

  const oversized = validateUploadBatch([
    { name: 'huge.pdf', type: 'application/pdf', size: 26 * 1024 * 1024 },
  ]);
  assert.equal(oversized.validFiles.length, 0);
  assert.match(oversized.errors[0], /25 MB/);
});

test('Context meter tone, token formatting, and model-switch warning thresholds', () => {
  assert.equal(formatTokenCount(42_800), '42.8k');
  assert.equal(formatTokenCount(1_250_000), '1.3M');
  assert.equal(getContextMeterTone(0.5), 'normal');
  assert.equal(getContextMeterTone(0.7), 'warn');
  assert.equal(getContextMeterTone(0.92), 'error');

  const warnSmall = evaluateModelSwitchWarning(25_000, { id: 'small-32k', inputTokenLimit: 32_000 });
  assert.equal(warnSmall.warn, true);
  assert.equal(warnSmall.overHardLimit, false);

  const warnOver = evaluateModelSwitchWarning(40_000, { id: 'small-32k', inputTokenLimit: 32_000 });
  assert.equal(warnOver.overHardLimit, true);

  const okBig = evaluateModelSwitchWarning(40_000, { id: 'big-1m', inputTokenLimit: 1_000_000 });
  assert.equal(okBig.warn, false);
});

test('buildChatStreamItems interleaves non-superseded chat compaction markers before next seq', () => {
  const msgs: ChatMessage[] = [
    { id: 'm1', seq: 1, role: 'user', text: 'a', timestamp: '2026-12-20T00:01Z' },
    { id: 'm2', seq: 2, role: 'assistant', text: 'b', timestamp: '2026-12-20T00:02Z' },
    { id: 'm3', seq: 3, role: 'user', text: 'c', timestamp: '2026-12-20T00:03Z' },
  ];
  const compactions: CompactionSummaryItem[] = [
    {
      id: 'sum-1',
      councilId: 'c1',
      branchId: 'main',
      scope: 'chat',
      level: 0,
      startSeq: 1,
      endSeq: 2,
      parentSummaryId: null,
      childSummaryIds: [],
      structured: { goal: 'Goal' },
      renderedMarkdown: 'Summary',
      tokenEstimate: 200,
      rawTokensReplaced: 2000,
      summarizerModel: 'fast',
      verificationStatus: 'verified',
      verification: {},
      superseded: false,
      costUsd: 0,
      promptTokens: 0,
      completionTokens: 0,
      createdAt: '2026-12-20T00:02:30Z',
    },
    {
      id: 'sum-superseded',
      councilId: 'c1',
      branchId: 'main',
      scope: 'chat',
      level: 0,
      startSeq: 1,
      endSeq: 1,
      parentSummaryId: 'sum-1',
      childSummaryIds: [],
      structured: {},
      renderedMarkdown: 'Old',
      tokenEstimate: 100,
      rawTokensReplaced: 500,
      summarizerModel: 'fast',
      verificationStatus: 'verified',
      verification: {},
      superseded: true,
      costUsd: 0,
      promptTokens: 0,
      completionTokens: 0,
      createdAt: '2026-12-20T00:01:30Z',
    },
  ];
  const items = buildChatStreamItems(msgs, compactions);
  assert.deepEqual(items.map((i) => i.id), ['msg:m1', 'msg:m2', 'compact:sum-1', 'msg:m3']);
});

test('dedupeAndSortSubAgentTimeline deduplicates strictly by (source,id) and sorts numerically across timezones (C-36)', () => {
  const result = dedupeAndSortSubAgentTimeline([
    { source: 'turn' as const, id: '1', timestamp: '2026-12-20T12:00:00+02:00' }, // 10:00Z
    { source: 'activity' as const, id: '1', timestamp: '2026-12-20T09:30:00Z' }, // 09:30Z (different source!)
    { source: 'turn' as const, id: '1', timestamp: '2026-12-20T12:00:00+02:00' }, // duplicate
    { source: 'board' as const, id: 'b-2', timestamp: '2026-12-20T10:00:00Z', seq: 2 },
    { source: 'board' as const, id: 'b-1', timestamp: '2026-12-20T10:00:00Z', seq: 1 },
  ]);
  assert.deepEqual(
    result.map((r) => `${r.source}:${r.id}`),
    ['activity:1', 'board:b-1', 'board:b-2', 'turn:1'],
  );
});
