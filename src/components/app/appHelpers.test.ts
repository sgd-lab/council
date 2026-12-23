import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeSessionDelta } from '../../council/sseDelta';
import type { CouncilMember, CouncilSession, CouncilSummary } from '../../council/types';
import {
  applyDeltaPacket,
  applySnapshotPacket,
  resolveInitialActiveId,
  selectPreferredSessionId,
  shouldSubscribeToSession,
} from './useSessionSubscription';
import {
  buildHashForTab,
  formatCitedQuoteAsManuscriptAction,
  makeLibraryTab,
  makeSessionTab,
  makeSettingsTab,
  parseHashRoute,
  updateSummariesFromSession,
} from './workspaceNavigation';
import {
  MAX_VISIBLE_ROSTER_CHIPS,
  summarizeSwarmProgress,
} from '../chat/LiveCouncilActivityDrawer';
import type { LiveActivityLike } from '../chat/types';

function makeMockSession(overrides: Partial<CouncilSession> = {}): CouncilSession {
  return {
    id: 'council-test-1',
    title: 'Initial Title',
    researchBrief: 'Brief',
    status: 'running',
    orchestrationStage: 'scouting',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    boardSeq: 2,
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'AUTO',
    providerPolicy: { mode: 'auto', fallbackOrder: [], allowCrossProviderFallback: true },
    members: [],
    channels: [],
    board: [],
    chat: [],
    evidence: [],
    citationChecks: [],
    report: {
      title: 'Initial Title',
      markdown: '# Initial',
      revision: 1,
      wordCount: 120,
      updatedAt: '2026-01-01T00:00:00.000Z',
      sections: [],
    },
    view: {
      now: {},
      summary: '',
    },
    budgetCapUsd: 10,
    ...overrides,
  } as CouncilSession;
}

describe('workspaceNavigation helpers', () => {
  it('parses hash routes accurately', () => {
    assert.deepEqual(parseHashRoute('#/home'), {
      kind: 'home',
      councilId: null,
      mode: null,
      settingsSection: null,
    });
    assert.deepEqual(parseHashRoute('#/library'), {
      kind: 'library',
      councilId: null,
      mode: 'library',
      settingsSection: null,
    });
    assert.deepEqual(parseHashRoute('#/settings/providers'), {
      kind: 'settings',
      councilId: null,
      mode: null,
      settingsSection: 'providers',
    });
    assert.deepEqual(parseHashRoute('#/ai-grid-2026/evidence'), {
      kind: 'session',
      councilId: 'ai-grid-2026',
      mode: 'evidence',
      settingsSection: null,
    });
    assert.deepEqual(parseHashRoute('#/ai-grid-2026/trace'), {
      kind: 'session',
      councilId: 'ai-grid-2026',
      mode: 'subagents',
      settingsSection: null,
    });
    assert.deepEqual(parseHashRoute('#/ai-grid-2026/subagents'), {
      kind: 'session',
      councilId: 'ai-grid-2026',
      mode: 'subagents',
      settingsSection: null,
    });
  });

  it('builds consistent hash strings for tabs', () => {
    assert.equal(buildHashForTab(makeLibraryTab(), 'document'), '#/library');
    assert.equal(buildHashForTab(makeSettingsTab('usage'), 'document'), '#/settings/usage');
    assert.equal(buildHashForTab(makeSessionTab('abc-1', 'Test'), 'matrix'), '#/abc-1/evidence');
    assert.equal(buildHashForTab(makeSessionTab('abc-1', 'Test'), 'subagents'), '#/abc-1/subagents');
    assert.equal(buildHashForTab(makeSessionTab('abc-1', 'Test'), 'document'), '#/abc-1/studio');
  });

  it('formats cited PDF quotes into manuscript insertion actions', () => {
    const action = formatCitedQuoteAsManuscriptAction({
      docId: 'doc-1',
      title: 'Grid Study 2026',
      page: 14,
      quote: 'Transformer lead times doubled between 2021 and 2025.',
      note: 'Key supply bottleneck.',
    });
    assert.equal(action.mode, 'insert');
    assert.equal(action.title, 'Grid Study 2026 (p. 14)');
    assert.match(action.content, /Transformer lead times doubled/);
    assert.match(action.content, /Grid Study 2026 \(p\. 14\)/);
    assert.match(action.content, /Key supply bottleneck\./);
  });

  it('updates summary entries from a session snapshot', () => {
    const prev: CouncilSummary[] = [
      {
        id: 'council-test-1',
        title: 'Old',
        status: 'idle',
        orchestrationStage: 'scouting',
        updatedAt: '2026-01-01T00:00:00.000Z',
        memberCount: 0,
        boardSeq: 0,
        wordCount: 0,
        sectionCount: 0,
        verifiedCitations: 0,
        totalCitations: 0,
      } as unknown as CouncilSummary,
    ];
    const updated = makeMockSession({
      title: 'Updated Title',
      boardSeq: 9,
      report: {
        title: 'Updated Title',
        markdown: '# Updated',
        revision: 2,
        wordCount: 450,
        updatedAt: '2026-01-01T01:00:00.000Z',
        sections: [],
      } as CouncilSession['report'],
    });
    const next = updateSummariesFromSession(prev, updated);
    assert.equal(next[0].title, 'Updated Title');
    assert.equal(next[0].boardSeq, 9);
    assert.equal(next[0].wordCount, 450);
  });
});

describe('empty-session default state and subscription guards', () => {
  it('defaults activeId to empty string with no ai-grid-2026 fallback', () => {
    assert.equal(resolveInitialActiveId(null), '');
    assert.equal(resolveInitialActiveId(undefined), '');
    assert.equal(resolveInitialActiveId('   '), '');
    assert.equal(resolveInitialActiveId('session-99'), 'session-99');
  });

  it('selects first actual session or stays empty when workspace has 0 sessions', () => {
    assert.equal(selectPreferredSessionId([], null), '');
    assert.equal(selectPreferredSessionId([], 'ai-grid-2026'), '');
    assert.equal(
      selectPreferredSessionId([{ id: 'first-real' }, { id: 'ai-grid-2026' }], null),
      'first-real',
    );
    assert.equal(
      selectPreferredSessionId([{ id: 'first-real' }, { id: 'second-real' }], 'second-real'),
      'second-real',
    );
    assert.equal(
      selectPreferredSessionId([{ id: 'first-real' }], 'missing-route-id'),
      'first-real',
    );
  });

  it('skips fetching and SSE subscription when activeId is empty or draft', () => {
    assert.equal(shouldSubscribeToSession('', false), false);
    assert.equal(shouldSubscribeToSession('  ', false), false);
    assert.equal(shouldSubscribeToSession('council-1', true), false);
    assert.equal(shouldSubscribeToSession('council-1', false), true);
  });
});

describe('multi-part and large-swarm progress summarization', () => {
  it('summarizes Part/Wave progress and windows 100 and 1,000 sub-agent rosters cleanly', () => {
    const makeMembers = (count: number): CouncilMember[] =>
      Array.from({ length: count }, (_, idx) => ({
        name: `scout-${idx + 1}`,
        role: 'scout',
        chessPiece: 'knight',
        model: 'gemini-2.5-pro',
        state: idx < 6 ? 'working' : 'waiting',
        handoffStatus: idx >= 6 && idx < 24 ? 'submitted' : 'none',
        turnCount: idx < 24 ? 1 : 0,
        channels: ['main'],
        ownedSections: [],
      })) as unknown as CouncilMember[];

    const activities: LiveActivityLike[] = [
      {
        id: 'act-1',
        timestamp: '2026-01-01T00:00:00.000Z',
        agentName: 'coordinator',
        role: 'coordinator',
        model: 'gemini-2.5-pro',
        kind: 'delegation',
        status: 'running',
        title: 'Part 2/5 — Wave 4/17 executing scouts',
      },
    ];

    const summary100 = summarizeSwarmProgress({
      members: makeMembers(100),
      activities,
    });
    assert.equal(summary100.totalAgents, 100);
    assert.equal(summary100.activeAgents, 6);
    assert.equal(summary100.completedAgents, 18);
    assert.equal(summary100.visibleRoster.length, MAX_VISIBLE_ROSTER_CHIPS);
    assert.equal(summary100.hiddenRosterCount, 100 - MAX_VISIBLE_ROSTER_CHIPS);
    assert.equal(summary100.visibleRoster[0].state, 'working');
    assert.equal(summary100.compactLabel, 'Part 2/5 · 100 subagents · Wave 4/17');

    const summary1000 = summarizeSwarmProgress({
      members: makeMembers(1000),
      activities: [],
    });
    assert.equal(summary1000.totalAgents, 1000);
    assert.equal(summary1000.visibleRoster.length, MAX_VISIBLE_ROSTER_CHIPS);
    assert.equal(summary1000.hiddenRosterCount, 1000 - MAX_VISIBLE_ROSTER_CHIPS);
    assert.equal(summary1000.waveProgress?.total, Math.ceil(1000 / 6));
  });
});

describe('SSE snapshot and delta stream reducers', () => {
  it('applies initial session_snapshot and sequential session_delta packets', () => {
    const s1 = makeMockSession({ title: 'V1', boardSeq: 1 });
    const s2 = makeMockSession({ title: 'V2', boardSeq: 2, updatedAt: '2026-01-01T00:05:00.000Z' });

    const snap = applySnapshotPacket({
      kind: 'session_snapshot',
      councilId: s1.id,
      seq: 1,
      session: s1,
    });
    assert.equal(snap.needsResync, false);
    assert.equal(snap.nextState.lastSeq, 1);
    assert.equal(snap.nextState.session?.title, 'V1');

    const deltaPacket = computeSessionDelta(s1, s2, { seq: 2, prevSeq: 1 });
    const applied = applyDeltaPacket(snap.nextState, deltaPacket);
    assert.equal(applied.needsResync, false);
    assert.equal(applied.nextState.lastSeq, 2);
    assert.equal(applied.nextState.session?.title, 'V2');
    assert.equal(applied.nextState.session?.boardSeq, 2);
  });

  it('flags needsResync on sequence gap or missing baseline session', () => {
    const s1 = makeMockSession({ title: 'V1', boardSeq: 1 });
    const s2 = makeMockSession({ title: 'V2', boardSeq: 2 });
    const deltaWithGap = computeSessionDelta(s1, s2, { seq: 5, prevSeq: 4 });

    const missingBase = applyDeltaPacket({ session: null, lastSeq: null }, deltaWithGap);
    assert.equal(missingBase.needsResync, true);

    const seqGap = applyDeltaPacket({ session: s1, lastSeq: 1 }, deltaWithGap);
    assert.equal(seqGap.needsResync, true);
  });
});
