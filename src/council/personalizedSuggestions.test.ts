import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractUserHistoryTopics,
  generatePersonalizedBriefs,
  generatePersonalizedComposerPrompts,
  isMeaningfulResearchTitle,
  normalizeTopics,
  type UserResearchPreferences,
} from './personalizedSuggestions';
import type { CouncilSummary } from './types';
import type { LibraryDocument } from './client';

function makeSummary(id: string, title: string, updatedAt: string): CouncilSummary {
  return {
    id,
    title,
    status: 'done',
    orchestrationStage: 'done',
    updatedAt,
    memberCount: 3,
    boardSeq: 4,
    sectionCount: 3,
    wordCount: 1200,
    verifiedCitations: 6,
    totalCitations: 8,
  };
}

function makeDoc(id: string, title: string): LibraryDocument {
  return {
    id,
    title,
    filename: `${title}.pdf`,
    kind: 'pdf',
    createdAt: '2026-12-20T00:00:00Z',
  } as unknown as LibraryDocument;
}

test('normalizeTopics deduplicates, trims, and filters empty values', () => {
  const result = normalizeTopics([
    '  Quantum Computing  ',
    'quantum computing',
    '',
    'a',
    '- Climate Grid',
  ]);
  assert.deepEqual(result, ['Quantum Computing', 'Climate Grid']);
});

test('isMeaningfulResearchTitle filters placeholder and test session names', () => {
  assert.equal(isMeaningfulResearchTitle('Untitled Report'), false);
  assert.equal(isMeaningfulResearchTitle('New Research'), false);
  assert.equal(isMeaningfulResearchTitle('WS4 Route Test'), false);
  assert.equal(isMeaningfulResearchTitle('WS4 Cache Test'), false);
  assert.equal(isMeaningfulResearchTitle('Transformer Architecture Scaling'), true);
});

test('generatePersonalizedBriefs prioritizes user preferences and adapts to focus style', () => {
  const prefs: UserResearchPreferences = {
    topics: ['Quantum Error Correction', 'Photonic Chips'],
    focusStyle: 'technical',
    updatedAt: 1000,
  };
  const briefs = generatePersonalizedBriefs({
    preferences: prefs,
    summaries: [],
    documents: [],
    seed: 1,
    count: 3,
  });

  assert.equal(briefs.length, 3);
  assert.equal(briefs[0].sourceKind, 'preference');
  assert.match(briefs[0].prompt, /Quantum Error Correction|Photonic Chips/);
  assert.equal(briefs[0].index, '01');
  assert.equal(briefs[2].index, '03');
});

test('generatePersonalizedBriefs rotates suggestions across refresh seeds', () => {
  const prefs: UserResearchPreferences = {
    topics: [],
    focusStyle: 'balanced',
    updatedAt: 0,
  };
  const runA = generatePersonalizedBriefs({
    preferences: prefs,
    summaries: [],
    documents: [],
    seed: 0,
    count: 3,
  });
  const runB = generatePersonalizedBriefs({
    preferences: prefs,
    summaries: [],
    documents: [],
    seed: 1,
    count: 3,
  });

  assert.notDeepEqual(
    runA.map((b) => b.label),
    runB.map((b) => b.label),
  );
});

test('generatePersonalizedBriefs mines recent sessions and library documents', () => {
  const prefs: UserResearchPreferences = {
    topics: [],
    focusStyle: 'balanced',
    updatedAt: 0,
  };
  const summaries = [
    makeSummary('s-1', 'Untitled Report', '2026-12-23T01:00:00Z'),
    makeSummary('s-2', 'Transformer Architecture Scaling', '2026-12-22T01:00:00Z'),
  ];
  const docs = [makeDoc('d-1', 'Retrieval-Augmented Generation Survey')];

  const history = extractUserHistoryTopics(summaries, docs);
  assert.equal(history.recentSessions.length, 1);
  assert.equal(history.recentSessions[0].id, 's-2');

  const briefs = generatePersonalizedBriefs({
    preferences: prefs,
    summaries,
    documents: docs,
    seed: 2,
    count: 3,
  });

  assert.ok(briefs.some((b) => b.sourceKind === 'session' && b.prompt.includes('Transformer Architecture Scaling')));
  assert.ok(briefs.some((b) => b.sourceKind === 'library' && b.prompt.includes('Retrieval-Augmented Generation Survey')));
});

test('generatePersonalizedComposerPrompts tailors placeholder and prompt chips to topics', () => {
  const prefs: UserResearchPreferences = {
    topics: ['Fusion Magnetics'],
    focusStyle: 'comparative',
    updatedAt: 2000,
  };
  const result = generatePersonalizedComposerPrompts({
    preferences: prefs,
    summaries: [],
    documents: [],
    seed: 0,
    count: 3,
  });

  assert.match(result.placeholder, /Fusion Magnetics/);
  assert.equal(result.suggestions.length, 3);
  assert.ok(result.suggestions[0].prompt.includes('Fusion Magnetics'));
});

test('generatePersonalizedComposerPrompts switches to contextual follow-ups inside active chat', () => {
  const prefs: UserResearchPreferences = {
    topics: ['Fusion Magnetics'],
    focusStyle: 'balanced',
    updatedAt: 2000,
  };
  const result = generatePersonalizedComposerPrompts({
    preferences: prefs,
    summaries: [],
    documents: [],
    sessionTitle: 'Solid-State Electrolyte Stability',
    hasMessages: true,
    seed: 1,
    count: 3,
  });

  assert.match(result.placeholder, /Solid-State Electrolyte/);
  assert.ok(result.suggestions.every((s) => s.prompt.includes('Solid-State Electrolyte Stability')));
});
