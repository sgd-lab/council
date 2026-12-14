import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeSessionDelta } from '../../council/sseDelta';
import type { CouncilSession, CouncilSummary } from '../../council/types';
import {
  applyDeltaPacket,
  applySnapshotPacket,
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
  });

  it('builds consistent hash strings for tabs', () => {
    assert.equal(buildHashForTab(makeLibraryTab(), 'document'), '#/library');
    assert.equal(buildHashForTab(makeSettingsTab('usage'), 'document'), '#/settings/usage');
    assert.equal(buildHashForTab(makeSessionTab('abc-1', 'Test'), 'matrix'), '#/abc-1/evidence');
    assert.equal(buildHashForTab(makeSessionTab('abc-1', 'Test'), 'trace'), '#/abc-1/trace');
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
