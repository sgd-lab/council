import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOrchestrationSnapshot,
  buildOrchestrationTimeline,
} from './orchestrationGraph';
import type { CouncilSession } from './types';

function makeMockSession(): CouncilSession {
  const now = '2026-12-03T18:00:00.000Z';
  return {
    id: 'test-council',
    title: 'Grid & SMR Study',
    researchBrief: 'Compare 2026-2030 hyperscale AI power demand across North America and Europe.',
    status: 'active',
    orchestrationStage: 'researching',
    createdAt: now,
    updatedAt: now,
    defaultModel: 'gemini-3.1-pro',
    defaultThinkingLevel: 'HIGH',
    boardSeq: 6,
    channels: [
      { name: 'general', topic: 'Main channel', createdBy: 'coordinator', createdAt: now, archived: false },
    ],
    members: [
      {
        name: 'coordinator',
        chessPiece: 'king',
        role: 'coordinator',
        title: 'Council Chair',
        brief: 'Orchestrate scouts, authors, and auditors.',
        state: 'waiting',
        model: 'gemini-3.1-pro',
        channels: ['general'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'any',
        waitSince: 0,
        lastReadSeq: 6,
        lastPostSeq: 2,
        lastPostTime: now,
        addedBy: 'system',
        addedAt: now,
        turnCount: 2,
        conversation: [],
      },
      {
        name: 'scout-grid',
        chessPiece: 'knight',
        role: 'scout',
        title: 'Grid Queue Scout',
        brief: 'Collect PJM and ENTSO-E queue metrics.',
        state: 'waiting',
        model: 'gemini-3.1-flash-lite',
        channels: ['general'],
        ownedSections: [],
        workspace: 'branch',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 6,
        lastPostSeq: 4,
        lastPostTime: now,
        addedBy: 'coordinator',
        addedAt: now,
        turnCount: 3,
        conversation: [
          {
            id: 't1',
            timestamp: now,
            role: 'tool',
            toolName: 'research_search',
            text: 'Queried PJM interconnection timelines via TinyFish',
          },
        ],
      },
      {
        name: 'scout-smr',
        chessPiece: 'knight',
        role: 'scout',
        title: 'SMR Deployment Scout',
        brief: 'Track NRC and EU SMR milestones.',
        state: 'working',
        model: 'gemini-3.1-flash-lite',
        channels: ['general'],
        ownedSections: [],
        workspace: 'branch',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 5,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: now,
        turnCount: 1,
        conversation: [],
      },
      {
        name: 'author',
        chessPiece: 'queen',
        role: 'author',
        title: 'Manuscript Author',
        brief: 'Synthesize verified evidence into final report.',
        state: 'waiting',
        model: 'gemini-3.1-pro',
        channels: ['general'],
        ownedSections: ['sec-1'],
        workspace: 'section_lock',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 6,
        lastPostSeq: 5,
        lastPostTime: now,
        addedBy: 'coordinator',
        addedAt: now,
        turnCount: 1,
        conversation: [],
      },
      {
        name: 'auditor',
        chessPiece: 'bishop',
        role: 'auditor',
        title: 'Citation Auditor',
        brief: 'Verify claims against indexed evidence.',
        state: 'waiting',
        model: 'gemini-3.1-pro',
        channels: ['general'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 6,
        lastPostSeq: 6,
        lastPostTime: now,
        addedBy: 'coordinator',
        addedAt: now,
        turnCount: 1,
        conversation: [],
      },
      {
        name: 'monitor',
        chessPiece: 'sentinel',
        role: 'monitor',
        title: 'Stall Monitor',
        brief: 'Watch for stalled pieces.',
        state: 'waiting',
        model: 'system',
        channels: ['general'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'any',
        waitSince: 0,
        lastReadSeq: 6,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'system',
        addedAt: now,
        turnCount: 0,
        conversation: [],
      },
    ],
    board: [
      {
        seq: 1,
        channel: 'general',
        author: 'coordinator',
        text: '@scout-grid Investigate PJM, ERCOT, and European transmission queue wait times 2026-2030.',
        timestamp: now,
        mentions: ['scout-grid'],
        channelMentions: [],
        isAll: false,
        isDone: false,
        isStall: false,
        isQuota: false,
        isFeedback: false,
        isDefaultFeedback: false,
        refs: [],
      },
      {
        seq: 2,
        channel: 'general',
        author: 'coordinator',
        text: '@scout-smr Verify commercial SMR FOAK timelines in US, Canada, and EU.',
        timestamp: now,
        mentions: ['scout-smr'],
        channelMentions: [],
        isAll: false,
        isDone: false,
        isStall: false,
        isQuota: false,
        isFeedback: false,
        isDefaultFeedback: false,
        refs: [],
      },
      {
        seq: 4,
        channel: 'general',
        author: 'scout-grid',
        text: '@coordinator [done] Indexed 2 primary grid queue filings.',
        timestamp: now,
        mentions: ['coordinator'],
        channelMentions: [],
        isAll: false,
        isDone: true,
        isStall: false,
        isQuota: false,
        isFeedback: false,
        isDefaultFeedback: false,
        refs: [1],
      },
      {
        seq: 5,
        channel: 'general',
        author: 'author',
        text: '@auditor [done] Completed section draft for verification.',
        timestamp: now,
        mentions: ['auditor'],
        channelMentions: [],
        isAll: false,
        isDone: true,
        isStall: false,
        isQuota: false,
        isFeedback: false,
        isDefaultFeedback: false,
        refs: [4],
      },
      {
        seq: 6,
        channel: 'general',
        author: 'auditor',
        text: '@author Flagged 1 unsupported transmission lead-time claim.',
        timestamp: now,
        mentions: ['author'],
        channelMentions: [],
        isAll: false,
        isDone: false,
        isStall: false,
        isQuota: false,
        isFeedback: false,
        isDefaultFeedback: false,
        refs: [5],
      },
    ],
    sections: [
      {
        slug: 'sec-1',
        title: 'Grid Bottlenecks',
        owner: 'author',
        order: 1,
        status: 'in_audit',
        content: 'Draft text',
        wordCount: 1200,
        evidenceIds: ['ev-1'],
        updatedAt: now,
        revision: 1,
      },
    ],
    evidence: [
      {
        id: 'ev-1',
        provider: 'tinyfish',
        query: 'PJM interconnection queue 2026',
        url: 'https://www.pjm.com/planning',
        title: 'PJM Planning Queue 2026',
        rawSnippet: 'Median interconnection waits exceed 54 months.',
        extractedFacts: ['Median wait exceeds 54 months'],
        retrievedBy: 'scout-grid',
        retrievedAt: now,
      },
    ],
    citations: [
      {
        id: 'cit-1',
        sectionSlug: 'sec-1',
        claimText: 'Median wait exceeds 54 months',
        evidenceId: 'ev-1',
        verdict: 'verified',
        auditor: 'auditor',
        auditorNote: 'Confirmed',
        checkedAt: now,
      },
    ],
    chat: [],
    report: {
      title: 'Grid & SMR Study',
      markdown: '# Grid & SMR Study',
      updatedAt: now,
      revision: 1,
      wordCount: 1200,
    },
    view: {
      version: 1,
      as_of_seq: 6,
      updated_at: now,
      goal: { title: 'Grid & SMR Study', line: 'Compare NA and EU AI power.' },
      headline: 'Scouts researching',
      running_summary: 'Active research',
      phase: { label: 'Research', index: 2, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {
        'scout-grid': 'Waiting after #4',
        'scout-smr': 'Querying NRC & Darlington SMR licensing filings',
      },
    },
    prefs: [],
    monitor: {
      cronActive: true,
      dormant: false,
      intervalSeconds: 30,
      tickCount: 2,
      quietTicks: 0,
      lastTickAt: now,
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: {
      mode: 'auto',
      enabledProviders: ['tinyfish', 'google_search'],
      fallbackToGoogleSearch: true,
    },
  };
}

describe('orchestrationGraph', () => {
  it('separates Coordinator (Tier 0), Scouts (Tier 1), Authors/Auditor (Tier 2), and Observers', () => {
    const snap = buildOrchestrationSnapshot(makeMockSession());
    assert.equal(snap.coordinator?.id, 'coordinator');
    assert.deepEqual(
      snap.tier1Nodes.map((n) => n.id),
      ['scout-grid', 'scout-smr'],
    );
    assert.deepEqual(
      snap.tier2Nodes.map((n) => n.id),
      ['author', 'auditor'],
    );
    assert.equal(snap.observers.length, 1);
    assert.equal(snap.observers[0].id, 'monitor');
  });

  it('extracts verbatim Coordinator dispatch prompts and replaces cryptic Waiting-after-# text with human-readable activity', () => {
    const snap = buildOrchestrationSnapshot(makeMockSession());
    const scoutGrid = snap.tier1Nodes.find((n) => n.id === 'scout-grid')!;
    const scoutSmr = snap.tier1Nodes.find((n) => n.id === 'scout-smr')!;

    assert.match(scoutGrid.coordinatorPrompt, /PJM, ERCOT, and European transmission queue/);
    assert.equal(scoutGrid.dispatchSeq, 1);
    assert.equal(scoutGrid.hasReportedDone, true);
    assert.equal(scoutGrid.tone, 'done');
    assert.doesNotMatch(scoutGrid.activityLine, /^Waiting after #/i);
    assert.match(scoutGrid.activityLine, /pjm\.com/i);

    assert.match(scoutSmr.coordinatorPrompt, /commercial SMR FOAK timelines/);
    assert.equal(scoutSmr.activityLine, 'Querying NRC & Darlington SMR licensing filings');
    assert.equal(scoutSmr.tone, 'working');
    assert.equal(snap.defaultSelectedId, 'scout-smr');
  });

  it('builds structured zero-crossing bus pipes: dispatch, done return, evidence bus, and peer audit flag', () => {
    const snap = buildOrchestrationSnapshot(makeMockSession());

    const dispatchToGrid = snap.pipes.find(
      (p) => p.lane === 'tier0-to-tier1' && p.from === 'coordinator' && p.to === 'scout-grid',
    );
    const doneFromGrid = snap.pipes.find(
      (p) => p.lane === 'tier1-to-tier0' && p.from === 'scout-grid' && p.to === 'coordinator',
    );
    const evidenceBus = snap.pipes.find(
      (p) => p.lane === 'tier1-to-tier2' && p.from === 'scout-grid' && p.to === 'author',
    );
    const authorToAuditor = snap.pipes.find(
      (p) => p.lane === 'tier2-peer' && p.kind === 'done' && p.from === 'author' && p.to === 'auditor',
    );
    const auditorFlag = snap.pipes.find(
      (p) => p.lane === 'tier2-peer' && p.kind === 'flag' && p.from === 'auditor' && p.to === 'author',
    );

    assert.ok(dispatchToGrid, 'Expected Coordinator -> Scout dispatch pipe');
    assert.ok(doneFromGrid, 'Expected Scout -> Coordinator [done] return pipe');
    assert.ok(evidenceBus, 'Expected Tier 1 -> Tier 2 evidence merge bus pipe');
    assert.ok(authorToAuditor, 'Expected Author -> Auditor peer [done] pipe');
    assert.ok(auditorFlag, 'Expected Auditor -> Author peer [flag] pipe');
    assert.equal(snap.isPipelineLive, true);
  });

  it('supports chronological timeline replay snapshots at any historical board seq', () => {
    const session = makeMockSession();
    const timeline = buildOrchestrationTimeline(session);
    assert.deepEqual(
      timeline.map((t) => t.seq),
      [1, 2, 4, 5, 6],
    );

    // At seq #1: only scout-grid has been dispatched; scout-smr is still queued; no [done] returns yet
    const snapAt1 = buildOrchestrationSnapshot(session, 1);
    assert.equal(snapAt1.isReplayMode, true);
    assert.equal(snapAt1.activeEvent?.seq, 1);
    const gridAt1 = snapAt1.tier1Nodes.find((n) => n.id === 'scout-grid')!;
    const smrAt1 = snapAt1.tier1Nodes.find((n) => n.id === 'scout-smr')!;
    assert.equal(gridAt1.isDispatched, true);
    assert.equal(gridAt1.hasReportedDone, false);
    assert.equal(smrAt1.isDispatched, false);
    assert.equal(smrAt1.tone, 'queued');
    assert.equal(
      snapAt1.pipes.some((p) => p.lane === 'tier1-to-tier0'),
      false,
    );

    // At seq #6: auditor flags author
    const snapAt6 = buildOrchestrationSnapshot(session, 6);
    assert.equal(snapAt6.activeEvent?.kind, 'flag');
    const flagPipe = snapAt6.pipes.find((p) => p.kind === 'flag');
    assert.ok(flagPipe?.isActivePulse, 'Flag pipe should actively pulse at seq #6');
  });
});
