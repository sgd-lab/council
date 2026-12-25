import test from 'node:test';
import assert from 'node:assert/strict';
import type { CouncilSession, EvidenceRecord } from './types';
import {
  applyChatTokenDelta,
  applyChatTokenDeltaBatch,
  applyDeltaOp,
  applySessionDelta,
  computeSessionDelta,
  DeltaApplyError,
} from './sseDelta';
import {
  applyTokenDeltaBatch,
  buildStreamUrl,
  shouldResyncOnSseOpen,
} from '../components/app/useSessionSubscription';

function makeLargeSession(evidenceCount = 120, manuscriptChars = 60_000): CouncilSession {
  const evidence: EvidenceRecord[] = [];
  for (let i = 1; i <= evidenceCount; i++) {
    evidence.push({
      id: `ev-${i}`,
      provider: i % 2 === 0 ? 'openalex' : 'brave',
      query: `query topic ${i}`,
      url: `https://example.org/papers/paper-${i}`,
      title: `Empirical Study #${i} on Multi-Agent Research Synthesis and Citation Grounding`,
      rawSnippet: `Detailed abstract and empirical findings for study ${i}. `.repeat(12),
      extractedFacts: [
        `Finding A from study ${i}: accuracy improved by ${(i % 30) + 10}%`,
        `Finding B from study ${i}: latency reduced to ${100 + i}ms`,
      ],
      retrievedBy: `scout-${(i % 6) + 1}`,
      retrievedAt: '2026-12-13T10:00:00.000Z',
    });
  }

  const members: CouncilSession['members'] = Array.from({ length: 12 }, (_, idx) => ({
    name: idx === 0 ? 'coordinator' : `scout-${idx}`,
    role: idx === 0 ? 'coordinator' : 'scout',
    chessPiece: idx === 0 ? 'king' : 'knight',
    title: idx === 0 ? 'Council Chair' : `Scout ${idx}`,
    model: 'gemini-4-hydrogen',
    state: 'working',
    channels: ['main', 'sources'],
    ownedSections: [],
    wakeMode: 'mentions',
    workspace: 'inherit',
    waitSince: 10,
    lastReadSeq: 10,
    lastPostSeq: null,
    lastPostTime: null,
    addedBy: 'coordinator',
    addedAt: '2026-12-13T10:00:00.000Z',
    turnCount: 1,
    currentAction: `Investigating track ${idx}`,
    brief: `Research brief for member ${idx}`,
    conversation: [],
  }));

  const board: CouncilSession['board'] = Array.from({ length: 40 }, (_, idx) => ({
    seq: idx + 1,
    channel: 'main',
    author: `scout-${(idx % 6) + 1}`,
    text: `Board update #${idx + 1} summarizing retrieved evidence [ev-${(idx % evidenceCount) + 1}].`,
    mentions: ['coordinator'],
    channelMentions: [],
    isAll: false,
    isDone: false,
    isFeedback: false,
    isDefaultFeedback: false,
    isStall: false,
    isQuota: false,
    refs: [],
    timestamp: '2026-12-13T10:00:00.000Z',
  }));

  const paragraph =
    'This section synthesizes peer-reviewed empirical evidence across multi-agent research architectures, retrieval precision, and automated citation verification [ev-1, ev-2]. ';
  const manuscript = `# Comprehensive Research Report\n\n${paragraph.repeat(Math.ceil(manuscriptChars / paragraph.length)).slice(0, manuscriptChars)}`;

  return {
    id: 'council-bench-1',
    title: 'Large Multi-Agent Research Session',
    researchBrief: 'Analyze large-scale multi-agent research architectures.',
    status: 'active',
    orchestrationStage: 'researching',
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'MEDIUM',
    boardSeq: 40,
    channels: [
      { name: 'main', topic: 'Main coordination', createdBy: 'coordinator', createdAt: '2026-12-13T10:00:00.000Z', archived: false },
    ],
    members,
    board,
    sections: [
      {
        slug: 'exec-summary',
        title: 'Executive Summary',
        owner: 'coordinator',
        order: 1,
        status: 'drafting',
        content: 'Initial summary draft.',
        wordCount: 3,
        evidenceIds: ['ev-1'],
        revision: 1,
        updatedAt: '2026-12-13T10:00:00.000Z',
      },
    ],
    evidence,
    citations: [],
    chat: [
      {
        id: 'chat-1',
        role: 'user',
        text: 'Analyze multi-agent research systems.',
        timestamp: '2026-12-13T10:00:00.000Z',
      },
    ],
    liveActivities: [],
    report: {
      title: 'Comprehensive Research Report',
      markdown: manuscript,
      wordCount: manuscript.split(/\s+/).length,
      revision: 1,
      updatedAt: '2026-12-13T10:00:00.000Z',
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 40,
      updated_at: '2026-12-13T10:00:00.000Z',
      goal: { title: 'Large Multi-Agent Research Session', line: 'Scouting in progress' },
      headline: 'Scouting in progress',
      running_summary: '12 agents active',
      phase: { label: 'Source Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: ['concise', 'peer-reviewed'],
    monitor: {
      cronActive: false,
      dormant: true,
      intervalSeconds: 180,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: '2026-12-13T10:00:00.000Z',
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: {
      mode: 'auto',
      enabledProviders: ['openalex', 'brave'],
      fallbackToGoogleSearch: true,
    },
    usageSummary: {
      totalCalls: 14,
      promptTokens: 50000,
      completionTokens: 12000,
      cachedTokens: 0,
      totalTokens: 62000,
      totalCostUsd: 0.42,
      byProvider: {
        gemini: { calls: 14, promptTokens: 50000, completionTokens: 12000, cachedTokens: 0, totalTokens: 62000, costUsd: 0.42 },
      },
      byModel: {},
      byAgent: {},
      byStage: {},
      budgetCapUsd: 10,
      budgetExceeded: false,
      budgetUsedFraction: 0.042,
      updatedAt: '2026-12-13T10:00:00.000Z',
      recentRecords: [],
    },
  };
}

test('computeSessionDelta and applySessionDelta preserve lossless round-trip across nested updates, appends, and deletes', () => {
  const prev = makeLargeSession(10, 2000);
  const next: CouncilSession = JSON.parse(JSON.stringify(prev));

  next.title = 'Updated Session Title';
  next.orchestrationStage = 'synthesizing';
  next.updatedAt = '2026-12-13T10:01:00.000Z';
  next.lastFailedPrompt = 'transient error';
  delete next.blockTier4Sources;

  next.members[2].state = 'waiting';
  next.members[2].currentAction = 'Finished evidence extraction';
  next.members.splice(4, 1);
  next.members.push({
    ...prev.members[1],
    name: 'auditor-1',
    role: 'auditor',
    currentAction: 'Auditing claims',
  });

  next.evidence.push({
    id: 'ev-11',
    provider: 'arxiv',
    query: 'new query',
    url: 'https://arxiv.org/abs/2601.00001',
    title: 'New Paper',
    rawSnippet: 'New snippet text.',
    extractedFacts: ['Fact 1'],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-13T10:01:00.000Z',
  });

  next.prefs = ['concise', 'peer-reviewed', 'ieee-style'];
  next.report.markdown = `${next.report.markdown}\n\n## Conclusion\nAll claims verified [ev-11].`;
  next.usageSummary!.byProvider.openai = {
    calls: 1,
    promptTokens: 1000,
    completionTokens: 400,
    cachedTokens: 0,
    totalTokens: 1400,
    costUsd: 0.01,
  };

  const prevBefore = JSON.stringify(prev);
  const delta = computeSessionDelta(prev, next, { seq: 2, prevSeq: 1 });
  assert.equal(delta.hasChanges, true);
  assert.equal(delta.seq, 2);
  assert.equal(delta.prevSeq, 1);

  const reconstructed = applySessionDelta(prev, delta);
  assert.deepEqual(reconstructed, next);
  assert.equal(JSON.stringify(prev), prevBefore);

  const next2: CouncilSession = JSON.parse(JSON.stringify(next));
  delete next2.lastFailedPrompt;
  next2.members.reverse();
  const delta2 = computeSessionDelta(next, next2, { seq: 3, prevSeq: 2 });
  assert.deepEqual(applySessionDelta(next, delta2), next2);
});

test('computeSessionDelta handles no-op updates without allocations', () => {
  const session = makeLargeSession(5, 1000);
  const clone: CouncilSession = JSON.parse(JSON.stringify(session));
  const delta = computeSessionDelta(session, clone, { seq: 5, prevSeq: 4 });
  assert.equal(delta.hasChanges, false);
  assert.equal(delta.op, null);
  assert.equal(applySessionDelta(session, delta), session);
});

test('incremental SSE delta bandwidth stays well under 10 KB/s on large 120-evidence + 60KB-manuscript session', () => {
  let current = makeLargeSession(120, 60_000);
  const fullSnapshotBytes = Buffer.byteLength(JSON.stringify(current), 'utf8');
  assert.ok(fullSnapshotBytes > 120_000, `Expected large snapshot > 120KB, got ${fullSnapshotBytes}`);

  let totalDeltaBytesOverOneSecond = 0;
  let totalFullBytesOverOneSecond = 0;

  for (let tick = 1; tick <= 8; tick++) {
    const next: CouncilSession = JSON.parse(JSON.stringify(current));
    next.updatedAt = `2026-12-13T10:00:0${tick}.000Z`;
    next.members[tick % next.members.length].currentAction = `Step ${tick}: analyzing citations`;
    if (tick % 2 === 0) {
      next.boardSeq += 1;
      next.board.push({
        seq: next.boardSeq,
        channel: 'main',
        author: 'scout-1',
        text: `Tick ${tick} incremental progress update.`,
        mentions: ['coordinator'],
        channelMentions: [],
        isAll: false,
        isDone: false,
        isFeedback: false,
        isDefaultFeedback: false,
        isStall: false,
        isQuota: false,
        refs: [],
        timestamp: next.updatedAt,
      });
    }
    if (tick === 4) {
      next.report.markdown += '\n\nAdditional synthesized finding with verified citation [ev-12].';
      next.report.revision += 1;
    }
    if (tick === 6) {
      next.evidence.push({
        id: 'ev-121',
        provider: 'openalex',
        query: 'incremental delta test',
        url: 'https://example.org/ev-121',
        title: 'Incremental Evidence Study',
        rawSnippet: 'Concise finding snippet for tick 6.',
        extractedFacts: ['Delta reduces bandwidth by >95%'],
        retrievedBy: 'scout-2',
        retrievedAt: next.updatedAt,
      });
    }
    next.usageSummary!.totalCalls += 1;
    next.usageSummary!.totalTokens += 850;
    next.usageSummary!.totalCostUsd = Number((next.usageSummary!.totalCostUsd + 0.002).toFixed(4));

    const delta = computeSessionDelta(current, next, { seq: tick + 1, prevSeq: tick });
    const reconstructed = applySessionDelta(current, delta);
    assert.deepEqual(reconstructed, next);

    totalDeltaBytesOverOneSecond += Buffer.byteLength(JSON.stringify(delta), 'utf8');
    totalFullBytesOverOneSecond += Buffer.byteLength(JSON.stringify(next), 'utf8');
    current = next;
  }

  assert.ok(
    totalDeltaBytesOverOneSecond < 10_240,
    `Expected < 10 KB/s active SSE bandwidth, got ${(totalDeltaBytesOverOneSecond / 1024).toFixed(2)} KB/s`,
  );
  assert.ok(
    totalDeltaBytesOverOneSecond * 20 < totalFullBytesOverOneSecond,
    `Expected >95% bandwidth reduction: delta=${totalDeltaBytesOverOneSecond}B vs full=${totalFullBytesOverOneSecond}B`,
  );
});

test('applyDeltaOp throws DeltaApplyError on invalid sd offsets, ai indices, and ak keys (C-24)', () => {
  assert.throws(
    () => applyDeltaOp('hello', { k: 'sd', p: 4, s: 4, m: 'X' }),
    DeltaApplyError,
  );
  assert.throws(
    () => applyDeltaOp('hello', { k: 'sd', p: -1, s: 0, m: 'X' }),
    DeltaApplyError,
  );
  assert.throws(
    () => applyDeltaOp(42, { k: 'sd', p: 0, s: 0, m: 'X' }),
    DeltaApplyError,
  );
  assert.throws(
    () => applyDeltaOp(['a', 'b'], { k: 'ai', p: [[2, { k: 'r', v: 'c' }]] }),
    DeltaApplyError,
  );
  assert.throws(
    () => applyDeltaOp('not-array', { k: 'ai', p: [[0, { k: 'r', v: 'c' }]] }),
    DeltaApplyError,
  );
  assert.throws(
    () =>
      applyDeltaOp([{ id: '1', v: 1 }], {
        k: 'ak',
        f: 'id',
        u: [['missing', { k: 'o', s: { v: { k: 'r', v: 2 } } }]],
      }),
    DeltaApplyError,
  );
  assert.throws(
    () =>
      applyDeltaOp([{ id: '1', v: 1 }], {
        k: 'ak',
        f: 'id',
        ord: ['nonexistent'],
      }),
    DeltaApplyError,
  );
});

test('applyChatTokenDelta patches partialText shallowly without cloning session and detects gaps', () => {
  const base = makeLargeSession(4, 500);
  base.chat.push({
    id: 'msg-stream-1',
    role: 'assistant',
    text: '',
    partialText: '',
    status: 'streaming',
    timestamp: '2026-12-20T10:00:00.000Z',
  });

  const r1 = applyChatTokenDelta(base, {
    kind: 'chat_token_delta',
    councilId: base.id,
    messageId: 'msg-stream-1',
    runId: 'run-1',
    offset: 0,
    delta: 'Hello ',
    seq: 10,
  });
  assert.equal(r1.applied, true);
  assert.equal(r1.needsResync, false);
  // Shallow structural sharing: unrelated arrays remain identical references
  assert.equal(r1.session.evidence, base.evidence);
  assert.equal(r1.session.report, base.report);
  assert.equal(r1.session.chat[1].partialText, 'Hello ');

  const r2 = applyChatTokenDelta(r1.session, {
    kind: 'chat_token_delta',
    councilId: base.id,
    messageId: 'msg-stream-1',
    runId: 'run-1',
    offset: 6,
    delta: 'world!',
    seq: 11,
  });
  assert.equal(r2.applied, true);
  assert.equal(r2.session.chat[1].partialText, 'Hello world!');

  // Duplicate replay is a no-op
  const dup = applyChatTokenDelta(r2.session, {
    kind: 'chat_token_delta',
    councilId: base.id,
    messageId: 'msg-stream-1',
    runId: 'run-1',
    offset: 6,
    delta: 'world!',
    seq: 11,
  });
  assert.equal(dup.applied, false);
  assert.equal(dup.needsResync, false);
  assert.equal(dup.session, r2.session);

  // Offset gap requests resync
  const gap = applyChatTokenDelta(r2.session, {
    kind: 'chat_token_delta',
    councilId: base.id,
    messageId: 'msg-stream-1',
    runId: 'run-1',
    offset: 50,
    delta: 'future',
    seq: 12,
  });
  assert.equal(gap.applied, false);
  assert.equal(gap.needsResync, true);

  // Missing message requests resync
  const missing = applyChatTokenDelta(r2.session, {
    kind: 'chat_token_delta',
    councilId: base.id,
    messageId: 'unknown-msg',
    runId: 'run-1',
    offset: 0,
    delta: 'x',
    seq: 13,
  });
  assert.equal(missing.needsResync, true);
});

test('applyChatTokenDeltaBatch coalesces multiple token frames in one shallow clone and preserves gap detection', () => {
  const base = makeLargeSession(4, 500);
  base.chat.push({
    id: 'msg-batch-1',
    role: 'assistant',
    text: '',
    partialText: '',
    status: 'streaming',
    timestamp: '2026-12-25T00:00:00.000Z',
  });

  const batchRes = applyChatTokenDeltaBatch(base, [
    { kind: 'chat_token_delta', councilId: base.id, messageId: 'msg-batch-1', runId: 'run-b', offset: 0, delta: 'Alpha ', seq: 20 },
    { kind: 'chat_token_delta', councilId: base.id, messageId: 'msg-batch-1', runId: 'run-b', offset: 6, delta: 'Beta ', seq: 21 },
    { kind: 'chat_token_delta', councilId: base.id, messageId: 'msg-batch-1', runId: 'run-b', offset: 6, delta: 'Beta ', seq: 21 }, // duplicate ignored
    { kind: 'chat_token_delta', councilId: base.id, messageId: 'msg-batch-1', runId: 'run-b', offset: 11, delta: 'Gamma', seq: 22 },
  ]);
  assert.equal(batchRes.applied, true);
  assert.equal(batchRes.needsResync, false);
  assert.equal(batchRes.session.evidence, base.evidence);
  assert.equal(batchRes.session.report, base.report);
  assert.equal(batchRes.session.chat[1].partialText, 'Alpha Beta Gamma');

  // State-level batch reducer advances lastSeq monotonically
  const reduced = applyTokenDeltaBatch({ session: base, lastSeq: 19 }, [
    { kind: 'chat_token_delta', councilId: base.id, messageId: 'msg-batch-1', runId: 'run-b', offset: 0, delta: 'One ', seq: 20 },
    { kind: 'chat_token_delta', councilId: base.id, messageId: 'msg-batch-1', runId: 'run-b', offset: 4, delta: 'Two', seq: 21 },
  ]);
  assert.equal(reduced.needsResync, false);
  assert.equal(reduced.nextState.lastSeq, 21);
  assert.equal(reduced.nextState.session?.chat[1].partialText, 'One Two');

  // Gap inside batch flags needsResync
  const gapped = applyChatTokenDeltaBatch(batchRes.session, [
    { kind: 'chat_token_delta', councilId: base.id, messageId: 'msg-batch-1', runId: 'run-b', offset: 99, delta: 'jump', seq: 25 },
  ]);
  assert.equal(gapped.needsResync, true);
});

test('reconnect helpers skip redundant REST resync when cursor exists and pass lastEventId in stream URL', () => {
  const sess = makeLargeSession(2, 200);
  // Clean reconnect with existing session & cursor -> rely on Last-Event-ID replay, do NOT trigger REST resync storm
  assert.equal(shouldResyncOnSseOpen({ session: sess, lastSeq: 42 }, true), false);
  // Initial open (not reconnecting) -> do NOT trigger REST resync
  assert.equal(shouldResyncOnSseOpen({ session: null, lastSeq: null }, false), false);
  // Reconnect with missing session or missing cursor -> MUST fall back to REST resync
  assert.equal(shouldResyncOnSseOpen({ session: null, lastSeq: null }, true), true);
  assert.equal(shouldResyncOnSseOpen({ session: sess, lastSeq: null }, true), true);

  assert.equal(buildStreamUrl('c-1', null), '/api/councils/c-1/stream');
  assert.equal(buildStreamUrl('c-1', undefined), '/api/councils/c-1/stream');
  assert.equal(buildStreamUrl('c-1', 0), '/api/councils/c-1/stream?lastEventId=0');
  assert.equal(buildStreamUrl('c-1', 128), '/api/councils/c-1/stream?lastEventId=128');
});
