import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateRiskOfBias,
  listRiskOfBiasTemplates,
  summarizeRiskOfBias,
} from './riskOfBias';

describe('riskOfBias — Cochrane RoB 2, ROBINS-I & Newcastle-Ottawa Scale', () => {
  it('exposes structured templates for RoB 2 (5 domains), ROBINS-I (7 domains), and NOS cohort/case-control', () => {
    const templates = listRiskOfBiasTemplates();
    assert.equal(templates.length, 4);
    assert.equal(templates.find((t) => t.tool === 'rob2')?.domains.length, 5);
    assert.equal(templates.find((t) => t.tool === 'robins_i')?.domains.length, 7);
    assert.equal(templates.find((t) => t.tool === 'nos_cohort')?.maxTotalStars, 9);
    assert.equal(templates.find((t) => t.tool === 'nos_case_control')?.maxTotalStars, 9);
  });

  it('applies exact Cochrane RoB 2 overall judgment rules including multi-domain elevation', () => {
    const low = evaluateRiskOfBias({
      evidenceId: 'ev-1',
      tool: 'rob2',
      domains: {
        D1: { judgment: 'low' },
        D2: { judgment: 'low' },
        D3: { judgment: 'low' },
        D4: { judgment: 'low' },
        D5: { judgment: 'low' },
      },
    });
    assert.equal(low.overallJudgment, 'low');

    const someConcerns = evaluateRiskOfBias({
      evidenceId: 'ev-2',
      tool: 'rob2',
      domains: {
        D1: { judgment: 'low' },
        D2: { judgment: 'some_concerns' },
        D3: { judgment: 'low' },
        D4: { judgment: 'some_concerns' },
        D5: { judgment: 'low' },
      },
    });
    assert.equal(someConcerns.overallJudgment, 'some_concerns');

    const elevatedHigh = evaluateRiskOfBias({
      evidenceId: 'ev-3',
      tool: 'rob2',
      domains: {
        D1: { judgment: 'some_concerns' },
        D2: { judgment: 'some_concerns' },
        D3: { judgment: 'some_concerns' },
        D4: { judgment: 'low' },
        D5: { judgment: 'low' },
      },
    });
    assert.equal(elevatedHigh.overallJudgment, 'high');

    const directHigh = evaluateRiskOfBias({
      evidenceId: 'ev-4',
      tool: 'rob2',
      domains: {
        D1: { judgment: 'low' },
        D2: { judgment: 'low' },
        D3: { judgment: 'high' },
        D4: { judgment: 'low' },
        D5: { judgment: 'low' },
      },
    });
    assert.equal(directHigh.overallJudgment, 'high');

    const summary = summarizeRiskOfBias([low, someConcerns, elevatedHigh, directHigh], 'rob2');
    assert.equal(summary.totalStudies, 4);
    assert.equal(summary.overallCounts.low, 1);
    assert.equal(summary.overallCounts.some_concerns, 1);
    assert.equal(summary.overallCounts.high, 2);
    assert.equal(summary.domainCounts.D3.high, 1);
  });

  it('applies ROBINS-I 7-domain hierarchy and Newcastle-Ottawa star thresholds', () => {
    const robinsSerious = evaluateRiskOfBias({
      evidenceId: 'ev-10',
      tool: 'robins_i',
      domains: {
        D1: { judgment: 'serious' },
        D2: { judgment: 'moderate' },
        D3: { judgment: 'low' },
        D4: { judgment: 'low' },
        D5: { judgment: 'low' },
        D6: { judgment: 'low' },
        D7: { judgment: 'low' },
      },
    });
    assert.equal(robinsSerious.overallJudgment, 'serious');

    const nosGood = evaluateRiskOfBias({
      evidenceId: 'ev-20',
      tool: 'nos_cohort',
      domains: {
        selection: { stars: 4 },
        comparability: { stars: 2 },
        outcome: { stars: 2 },
      },
    });
    assert.equal(nosGood.totalStars, 8);
    assert.equal(nosGood.qualityTier, 'good');
    assert.equal(nosGood.overallJudgment, 'low');

    const nosPoor = evaluateRiskOfBias({
      evidenceId: 'ev-21',
      tool: 'nos_case_control',
      domains: {
        selection: { stars: 1 },
        comparability: { stars: 0 },
        exposure: { stars: 1 },
      },
    });
    assert.equal(nosPoor.totalStars, 2);
    assert.equal(nosPoor.qualityTier, 'poor');
    assert.equal(nosPoor.overallJudgment, 'high');
  });
});
