import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeResearchMode,
  getResearchModeProfile,
  calibrateThinkingForMode,
} from './researchMode';

test('researchMode pure budgets & Option B calibration', async (t) => {
  await t.test('normalizes aliases and defaults to deep', () => {
    assert.equal(normalizeResearchMode('fast'), 'fast');
    assert.equal(normalizeResearchMode('QUICK'), 'fast');
    assert.equal(normalizeResearchMode('deep'), 'deep');
    assert.equal(normalizeResearchMode('exhaustive'), 'deep');
    assert.equal(normalizeResearchMode(undefined), 'deep');
    assert.equal(normalizeResearchMode('unknown'), 'deep');
  });

  await t.test('gives Fast (~30-60s) 2-round scouts and Deep (~4-5m) 3-round scouts + citation graph + chapter authors', () => {
    const fast = getResearchModeProfile('fast');
    const deep = getResearchModeProfile('deep');

    assert.equal(fast.estimatedTurnaround, '~30–60s');
    assert.equal(deep.estimatedTurnaround, '~4–5m');

    assert.equal(fast.scoutRounds, 2);
    assert.equal(deep.scoutRounds, 3);
    assert.ok(fast.maxTracks < deep.maxTracks);
    assert.ok(fast.questionsPerTrack < deep.questionsPerTrack);
    assert.ok(fast.deepReadMaxPages < deep.deepReadMaxPages);
    assert.ok(fast.targetWordsMax < deep.targetWordsMin);

    assert.equal(fast.runScoutSynthesis, true);
    assert.equal(fast.runCitationGraphExpansion, false);
    assert.equal(fast.useParallelChapterAuthors, false);

    assert.equal(deep.runScoutSynthesis, true);
    assert.equal(deep.runCitationGraphExpansion, true);
    assert.equal(deep.useParallelChapterAuthors, true);
    assert.equal(deep.runGapFillPass, true);
    assert.equal(deep.runAdversarialRemediation, true);
  });

  await t.test('calibrates thinking levels across all 6 stages including chapter authoring', () => {
    assert.equal(calibrateThinkingForMode('fast', 'XHIGH', 'plan'), 'LOW');
    assert.equal(calibrateThinkingForMode('fast', 'XHIGH', 'synthesize'), 'MEDIUM');
    assert.equal(calibrateThinkingForMode('deep', 'XHIGH', 'chapter'), 'HIGH');
    assert.equal(calibrateThinkingForMode('deep', 'XHIGH', 'synthesize'), 'XHIGH');
    assert.equal(calibrateThinkingForMode('deep', 'LOW', 'chapter'), 'LOW');
    assert.equal(calibrateThinkingForMode('deep', 'AUTO', 'scout'), 'AUTO');
    assert.equal(calibrateThinkingForMode('fast', 'AUTO', 'plan'), 'AUTO');
    assert.equal(calibrateThinkingForMode('deep', 'AUTO', 'synthesize'), 'AUTO');
  });
});
