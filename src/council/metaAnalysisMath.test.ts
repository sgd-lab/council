import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  chiSquareUpperTailPValue,
  computeEggerTest,
  computeLeaveOneOut,
  computeStudyEffectSize,
  runMetaAnalysis,
} from './metaAnalysisMath';
import type { MetaAnalysisComputation, MetaStudyRecord } from './metaAnalysisTypes';
import {
  closeProjectsDb,
  getProjectsDb,
  setProjectsDbPathForTests,
} from '../../server/projectsDb';
import { createMetaAnalysisRouter } from '../../server/routes/metaAnalysisRoutes';
import type { CouncilSession } from './types';

function approx(actual: number, expected: number, tol = 1e-4, label = ''): void {
  assert.ok(
    Number.isFinite(actual),
    `${label ? `${label}: ` : ''}expected finite number, got ${actual}`,
  );
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${actual} to be within ${tol} of ${expected} (diff=${Math.abs(actual - expected)})`,
  );
}

function makeStudy(
  overrides: Partial<MetaStudyRecord> & Pick<MetaStudyRecord, 'id' | 'studyLabel' | 'effectMetric' | 'rawInputs'>,
): MetaStudyRecord {
  const now = 1_750_000_000_000;
  return {
    id: overrides.id,
    sessionId: overrides.sessionId ?? 'sess-meta-test',
    analysisName: overrides.analysisName ?? 'Primary Outcome',
    studyLabel: overrides.studyLabel,
    year: overrides.year ?? 2024,
    docId: overrides.docId ?? null,
    effectMetric: overrides.effectMetric,
    rawInputs: overrides.rawInputs,
    pdfPage: overrides.pdfPage ?? 1,
    pdfBbox: overrides.pdfBbox ?? null,
    sourceTableCellText: overrides.sourceTableCellText ?? '',
    confirmed: overrides.confirmed ?? true,
    confirmedAt: overrides.confirmedAt ?? (overrides.confirmed === false ? null : now),
    excludedReason: overrides.excludedReason ?? null,
  };
}

// ============================================================================
// 1. Effect size benchmarks (Borenstein et al. 2009 & Cochrane Handbook)
// ============================================================================

test('Continuous Mean Difference (MD) matches textbook worked example within 1e-4', () => {
  const res = computeStudyEffectSize('MD', {
    n1: 50,
    mean1: 103,
    sd1: 5.5,
    n2: 50,
    mean2: 100,
    sd2: 4.5,
  });

  // MD = 103 - 100 = 3.0; Var = 5.5^2/50 + 4.5^2/50 = 0.605 + 0.405 = 1.01
  assert.equal(res.error, null);
  approx(res.effect, 3.0, 1e-4, 'MD effect');
  approx(res.variance, 1.01, 1e-4, 'MD variance');
  approx(res.se, Math.sqrt(1.01), 1e-4, 'MD SE');
  approx(res.ciLow, 3.0 - 1.959964 * Math.sqrt(1.01), 1e-4, 'MD ciLow');
  approx(res.ciHigh, 3.0 + 1.959964 * Math.sqrt(1.01), 1e-4, 'MD ciHigh');
  assert.equal(res.isRatioScale, false);
  assert.equal(res.continuityCorrected, false);
});

test("Hedges' g (SMD) applies exact small-sample bias correction J = 1 - 3/(4*df - 1)", () => {
  // Borenstein et al. (2009) Ch. 4: n1=50, m1=103, sd1=5.5, n2=50, m2=100, sd2=4.5
  const large = computeStudyEffectSize('SMD', {
    n1: 50,
    mean1: 103,
    sd1: 5.5,
    n2: 50,
    mean2: 100,
    sd2: 4.5,
  });
  // S_within = sqrt(25.25) = 5.02493781, d = 0.59702231, J = 1 - 3/391 = 0.99232737
  // g = 0.59244158, V_d = 0.04 + d^2/200 = 0.04178218, V_g = J^2 * V_d = 0.04114348
  assert.equal(large.error, null);
  approx(large.effect, 0.59244158, 1e-4, "Hedges' g (n=100)");
  approx(large.variance, 0.04114348, 1e-4, "Hedges' g variance (n=100)");
  approx(large.se, Math.sqrt(0.04114348), 1e-4, "Hedges' g SE (n=100)");

  // Small sample test where J differs significantly from 1 (n1=8, n2=8, df=14, J=1 - 3/55 = 0.9454545)
  const small = computeStudyEffectSize('SMD', {
    n1: 8,
    mean1: 12,
    sd1: 2,
    n2: 8,
    mean2: 10,
    sd2: 2,
  });
  // S_within = 2, d = 1.0, J = 52/55 = 0.94545455, g = 0.94545455
  // V_d = 16/64 + 1/32 = 0.28125, V_g = J^2 * 0.28125 = 0.25140496
  assert.equal(small.error, null);
  approx(small.effect, 52 / 55, 1e-4, "Hedges' g small-sample J");
  approx(small.variance, (52 / 55) ** 2 * 0.28125, 1e-4, "Hedges' g small-sample var");
});

test('Binary Log Odds Ratio (logOR) matches exact closed-form & Haldane-Anscombe 0.5 zero-cell correction', () => {
  const std = computeStudyEffectSize('logOR', {
    events1: 15,
    total1: 100,
    events2: 30,
    total2: 100,
  });
  // OR = (15 * 70) / (85 * 30) = 0.41176471
  // logOR = -0.88730320, var = 1/15 + 1/85 + 1/30 + 1/70 = 0.12605042
  assert.equal(std.error, null);
  approx(std.effect, Math.log((15 * 70) / (85 * 30)), 1e-4, 'logOR');
  approx(std.variance, 1 / 15 + 1 / 85 + 1 / 30 + 1 / 70, 1e-4, 'logOR var');
  approx(std.displayEffect, (15 * 70) / (85 * 30), 1e-4, 'OR exponentiated');
  assert.equal(std.isRatioScale, true);
  assert.equal(std.continuityCorrected, false);

  // Zero-cell case: events1 = 0 triggers +0.5 Haldane-Anscombe correction across all 4 cells
  const zeroCell = computeStudyEffectSize('logOR', {
    events1: 0,
    total1: 40,
    events2: 6,
    total2: 40,
  });
  // a=0.5, b=40.5, c=6.5, d=34.5
  const expectedOr = (0.5 * 34.5) / (40.5 * 6.5);
  const expectedVar = 1 / 0.5 + 1 / 40.5 + 1 / 6.5 + 1 / 34.5;
  assert.equal(zeroCell.error, null);
  approx(zeroCell.effect, Math.log(expectedOr), 1e-4, 'zero-cell logOR');
  approx(zeroCell.variance, expectedVar, 1e-4, 'zero-cell logOR var');
  approx(zeroCell.displayEffect, expectedOr, 1e-4, 'zero-cell OR');
  assert.equal(zeroCell.continuityCorrected, true);
});

test('Binary Log Risk Ratio (logRR) matches exact closed-form & Haldane-Anscombe 0.5 zero-cell correction', () => {
  const std = computeStudyEffectSize('logRR', {
    events1: 20,
    total1: 100,
    events2: 40,
    total2: 100,
  });
  // RR = 0.5, logRR = -0.69314718, var = 1/20 - 1/100 + 1/40 - 1/100 = 0.055
  assert.equal(std.error, null);
  approx(std.effect, Math.log(0.5), 1e-4, 'logRR');
  approx(std.variance, 0.055, 1e-4, 'logRR var');
  approx(std.displayEffect, 0.5, 1e-4, 'RR exponentiated');
  assert.equal(std.continuityCorrected, false);

  // Zero-cell case: events1 = 0 -> a=0.5, n1=51, c=5.5, n2=51
  const zeroCell = computeStudyEffectSize('logRR', {
    events1: 0,
    total1: 50,
    events2: 5,
    total2: 50,
  });
  const expectedRr = (0.5 / 51) / (5.5 / 51);
  const expectedVar = 1 / 0.5 - 1 / 51 + 1 / 5.5 - 1 / 51;
  assert.equal(zeroCell.error, null);
  approx(zeroCell.effect, Math.log(expectedRr), 1e-4, 'zero-cell logRR');
  approx(zeroCell.variance, expectedVar, 1e-4, 'zero-cell logRR var');
  approx(zeroCell.displayEffect, expectedRr, 1e-4, 'zero-cell RR');
  assert.equal(zeroCell.continuityCorrected, true);
});

test('Pre-computed effect sizes support direct (effect, se) and (effect, ciLow, ciHigh) on linear and log scales', () => {
  const direct = computeStudyEffectSize('precomputed', {
    effect: -0.42,
    se: 0.12,
    scale: 'linear',
  });
  assert.equal(direct.error, null);
  approx(direct.effect, -0.42, 1e-4);
  approx(direct.se, 0.12, 1e-4);
  assert.equal(direct.isRatioScale, false);

  const fromCi = computeStudyEffectSize('precomputed', {
    effect: -0.35,
    ciLow: -0.742,
    ciHigh: 0.042,
    scale: 'log',
  });
  assert.equal(fromCi.error, null);
  approx(fromCi.effect, -0.35, 1e-4);
  approx(fromCi.se, (0.042 - -0.742) / (2 * 1.95996398454), 1e-4);
  approx(fromCi.displayEffect, Math.exp(-0.35), 1e-4);
  assert.equal(fromCi.isRatioScale, true);
});

// ============================================================================
// 2. Fixed-Effect (IV) & DerSimonian-Laird Random-Effects Pooling Benchmarks
// ============================================================================

test('Fixed-Effect (IV) and DerSimonian-Laird Random-Effects match textbook benchmark within 1e-4', () => {
  const benchmark = [
    { id: 's1', label: 'Alder 2019', y: 0.10, v: 0.025 },
    { id: 's2', label: 'Brenner 2020', y: 0.30, v: 0.015 },
    { id: 's3', label: 'Chen 2021', y: 0.35, v: 0.030 },
    { id: 's4', label: 'Diaz 2022', y: 0.65, v: 0.020 },
    { id: 's5', label: 'Evans 2023', y: 0.45, v: 0.040 },
    { id: 's6', label: 'Farah 2024', y: 0.70, v: 0.018 },
  ];

  // Independent closed-form analytical reference calculation
  const wFE = benchmark.map((s) => 1 / s.v);
  const sumW = wFE.reduce((a, b) => a + b, 0);
  const sumW2 = wFE.reduce((a, b) => a + b * b, 0);
  const thetaFE = benchmark.reduce((a, s, i) => a + wFE[i] * s.y, 0) / sumW;
  const seFE = Math.sqrt(1 / sumW);
  const zFE = thetaFE / seFE;
  const Q = benchmark.reduce((a, s, i) => a + wFE[i] * (s.y - thetaFE) ** 2, 0);
  const df = benchmark.length - 1;
  const C = sumW - sumW2 / sumW;
  const tau2 = Math.max(0, (Q - df) / C);
  const i2 = Math.max(0, Math.min(100, ((Q - df) / Q) * 100));

  const wRE = benchmark.map((s) => 1 / (s.v + tau2));
  const sumWRE = wRE.reduce((a, b) => a + b, 0);
  const thetaRE = benchmark.reduce((a, s, i) => a + wRE[i] * s.y, 0) / sumWRE;
  const seRE = Math.sqrt(1 / sumWRE);

  const studies = benchmark.map((b) =>
    makeStudy({
      id: b.id,
      studyLabel: b.label,
      effectMetric: 'precomputed',
      rawInputs: { effect: b.y, se: Math.sqrt(b.v), scale: 'linear' },
    }),
  );

  const result = runMetaAnalysis(studies);
  assert.equal(result.includedStudiesCount, 6);
  assert.equal(result.pendingCount, 0);
  assert.ok(result.fixed);
  assert.ok(result.random);
  assert.ok(result.heterogeneity);

  // Fixed effect assertions
  approx(result.fixed.effect, thetaFE, 1e-4, 'FE pooled effect');
  approx(result.fixed.se, seFE, 1e-4, 'FE SE');
  approx(result.fixed.zScore, zFE, 1e-4, 'FE Z');
  assert.ok(result.fixed.pValue < 1e-6, 'FE p-value highly significant');

  // Heterogeneity assertions (Q ≈ 12.1604, df = 5, p_Q ≈ 0.03266, I^2 ≈ 58.88%, tau^2 ≈ 0.03229)
  approx(result.heterogeneity.q, Q, 1e-4, "Cochran's Q");
  assert.equal(result.heterogeneity.df, 5);
  approx(result.heterogeneity.iSquared, i2, 1e-4, 'I^2');
  approx(result.heterogeneity.tauSquared, tau2, 1e-4, 'DL tau^2');
  approx(result.heterogeneity.tau, Math.sqrt(tau2), 1e-4, 'tau');
  approx(chiSquareUpperTailPValue(11.070498, 5), 0.05, 1e-4, 'chi^2(df=5) 0.05 critical value');
  approx(result.heterogeneity.pQ, 0.03266, 1e-3, 'p_Q for Q=12.1604, df=5');

  // Random effects + 95% Prediction Interval assertions
  approx(result.random.effect, thetaRE, 1e-4, 'RE pooled effect');
  approx(result.random.se, seRE, 1e-4, 'RE SE');
  assert.ok(result.heterogeneity.predictionInterval, 'k=6 >= 3 produces 95% PI');
  const piHalfWidth = 2.7764451 * Math.sqrt(seRE * seRE + tau2); // t_{0.975, df=4} = 2.7764451
  approx(result.heterogeneity.predictionInterval.low, thetaRE - piHalfWidth, 1e-3, 'PI low');
  approx(result.heterogeneity.predictionInterval.high, thetaRE + piHalfWidth, 1e-3, 'PI high');

  // Weights sum to 100%
  const sumFePct = result.studies.reduce((s, x) => s + x.fixedWeightPct, 0);
  const sumRePct = result.studies.reduce((s, x) => s + x.randomWeightPct, 0);
  approx(sumFePct, 100, 1e-4, 'FE weights sum to 100%');
  approx(sumRePct, 100, 1e-4, 'RE weights sum to 100%');
});

test('Homogeneous studies (Q < df) clamp I^2 = 0 and tau^2 = 0 so Fixed-Effect equals Random-Effects', () => {
  const studies = [
    makeStudy({ id: 'h1', studyLabel: 'S1', effectMetric: 'precomputed', rawInputs: { effect: 0.50, se: 0.20, scale: 'linear' } }),
    makeStudy({ id: 'h2', studyLabel: 'S2', effectMetric: 'precomputed', rawInputs: { effect: 0.52, se: 0.22, scale: 'linear' } }),
    makeStudy({ id: 'h3', studyLabel: 'S3', effectMetric: 'precomputed', rawInputs: { effect: 0.48, se: 0.19, scale: 'linear' } }),
  ];

  const result = runMetaAnalysis(studies);
  assert.ok(result.heterogeneity);
  assert.equal(result.heterogeneity.iSquared, 0);
  assert.equal(result.heterogeneity.tauSquared, 0);
  assert.ok(result.fixed && result.random);
  approx(result.fixed.effect, result.random.effect, 1e-6, 'FE === RE when tau^2=0');
  approx(result.fixed.se, result.random.se, 1e-6, 'FE SE === RE SE when tau^2=0');
});

// ============================================================================
// 3. Leave-One-Out Sensitivity & Egger's Regression Test
// ============================================================================

test('Leave-One-Out sensitivity recalculates pooled estimates excluding each study in turn', () => {
  const studies = [
    makeStudy({ id: 'a', studyLabel: 'Alpha 2020', effectMetric: 'precomputed', rawInputs: { effect: 0.20, se: 0.10, scale: 'linear' } }),
    makeStudy({ id: 'b', studyLabel: 'Beta 2021', effectMetric: 'precomputed', rawInputs: { effect: 0.25, se: 0.10, scale: 'linear' } }),
    makeStudy({ id: 'c', studyLabel: 'Outlier 2022', effectMetric: 'precomputed', rawInputs: { effect: 1.40, se: 0.15, scale: 'linear' } }),
    makeStudy({ id: 'd', studyLabel: 'Delta 2023', effectMetric: 'precomputed', rawInputs: { effect: 0.22, se: 0.10, scale: 'linear' } }),
  ];

  const comp = runMetaAnalysis(studies);
  const loo = computeLeaveOneOut(comp.studies, 'random', false);
  assert.equal(loo.length, 4);
  assert.equal(comp.leaveOneOut.random.length, 4);

  const withoutOutlier = loo.find((row) => row.omittedStudyId === 'c');
  assert.ok(withoutOutlier);
  // Removing the huge outlier drops I^2 to 0 and pulls pooled effect down near ~0.2233
  assert.equal(withoutOutlier.iSquared, 0);
  approx(withoutOutlier.pooledEffect, (0.20 + 0.25 + 0.22) / 3, 1e-4, 'LOO without outlier');

  // Verify algebraic fixed & lean-scalar random LOO match direct independent per-subset pooling to 1e-10
  for (const ratioScale of [false, true]) {
    const fixedLoo = computeLeaveOneOut(comp.studies, 'fixed', ratioScale);
    const randLoo = computeLeaveOneOut(comp.studies, 'random', ratioScale);
    assert.equal(fixedLoo.length, comp.studies.length);
    assert.equal(randLoo.length, comp.studies.length);

    for (let i = 0; i < comp.studies.length; i += 1) {
      const sub = comp.studies.filter((_, idx) => idx !== i);
      const sumW = sub.reduce((a, s) => a + 1 / s.variance, 0);
      const sumWY = sub.reduce((a, s) => a + s.effect / s.variance, 0);
      const sumW2 = sub.reduce((a, s) => a + (1 / s.variance) ** 2, 0);
      const fe = sumWY / sumW;
      const feSe = Math.sqrt(1 / sumW);
      const q = sub.reduce((a, s) => a + (1 / s.variance) * (s.effect - fe) ** 2, 0);
      const df = sub.length - 1;
      const i2 = Math.max(0, Math.min(100, q > 0 ? ((q - df) / q) * 100 : 0));
      const cConst = sumW - sumW2 / sumW;
      const tau2 = cConst > 0 ? Math.max(0, (q - df) / cConst) : 0;
      const sumRW = sub.reduce((a, s) => a + 1 / (s.variance + tau2), 0);
      const re = sub.reduce((a, s) => a + s.effect / (s.variance + tau2), 0) / sumRW;
      const reSe = Math.sqrt(1 / sumRW);

      approx(fixedLoo[i].pooledEffect, fe, 1e-10, `FE LOO[${i}] effect`);
      approx(fixedLoo[i].se, feSe, 1e-10, `FE LOO[${i}] se`);
      approx(fixedLoo[i].iSquared, i2, 1e-9, `FE LOO[${i}] I^2`);
      approx(fixedLoo[i].tauSquared, tau2, 1e-10, `FE LOO[${i}] tau^2`);
      approx(randLoo[i].pooledEffect, re, 1e-10, `RE LOO[${i}] effect`);
      approx(randLoo[i].se, reSe, 1e-10, `RE LOO[${i}] se`);
      approx(
        randLoo[i].displayEffect,
        ratioScale ? Math.exp(re) : re,
        1e-10,
        `RE LOO[${i}] displayEffect`,
      );
    }
  }
});

test("Egger's regression detects strong small-study asymmetry and stays null on symmetric studies", () => {
  const symmetric = [
    { id: '1', studyLabel: 'S1', effect: 0.40, se: 0.05 },
    { id: '2', studyLabel: 'S2', effect: 0.41, se: 0.10 },
    { id: '3', studyLabel: 'S3', effect: 0.39, se: 0.15 },
    { id: '4', studyLabel: 'S4', effect: 0.40, se: 0.25 },
    { id: '5', studyLabel: 'S5', effect: 0.40, se: 0.40 },
  ].map((s) =>
    makeStudy({
      id: s.id,
      studyLabel: s.studyLabel,
      effectMetric: 'precomputed',
      rawInputs: { effect: s.effect, se: s.se, scale: 'linear' },
    }),
  );
  const symRes = runMetaAnalysis(symmetric);
  const symEgger = computeEggerTest(symRes.studies);
  assert.ok(symEgger);
  approx(symEgger.intercept, 0, 0.15, 'symmetric Egger intercept near 0');
  assert.ok(symEgger.pValue > 0.5, 'symmetric Egger p > 0.5');

  const asymmetric = [
    { id: '1', studyLabel: 'Large 1', effect: 0.10, se: 0.05 },
    { id: '2', studyLabel: 'Large 2', effect: 0.12, se: 0.06 },
    { id: '3', studyLabel: 'Med 1', effect: 0.35, se: 0.15 },
    { id: '4', studyLabel: 'Small 1', effect: 0.90, se: 0.30 },
    { id: '5', studyLabel: 'Small 2', effect: 1.25, se: 0.40 },
  ].map((s) =>
    makeStudy({
      id: s.id,
      studyLabel: s.studyLabel,
      effectMetric: 'precomputed',
      rawInputs: { effect: s.effect, se: s.se, scale: 'linear' },
    }),
  );
  const asymRes = runMetaAnalysis(asymmetric);
  const asymEgger = computeEggerTest(asymRes.studies);
  assert.ok(asymEgger);
  assert.ok(asymEgger.intercept > 2.0, `expected strong positive Egger intercept, got ${asymEgger.intercept}`);
  assert.ok(asymEgger.pValue < 0.05, `expected significant Egger p < 0.05, got ${asymEgger.pValue}`);
});

// ============================================================================
// 4. Human-in-the-Loop Confirmation Gate Invariants
// ============================================================================

test('Human-in-the-loop gate strictly excludes unconfirmed and manually excluded studies from pooled estimates', () => {
  const s1 = makeStudy({
    id: 'c1',
    studyLabel: 'Confirmed A',
    effectMetric: 'precomputed',
    rawInputs: { effect: 0.20, se: 0.10, scale: 'linear' },
    confirmed: true,
  });
  const s2 = makeStudy({
    id: 'c2',
    studyLabel: 'Confirmed B',
    effectMetric: 'precomputed',
    rawInputs: { effect: 0.40, se: 0.10, scale: 'linear' },
    confirmed: true,
  });
  const pendingOutlier = makeStudy({
    id: 'u1',
    studyLabel: 'Unconfirmed Massive Outlier',
    effectMetric: 'precomputed',
    rawInputs: { effect: 50.0, se: 0.01, scale: 'linear' },
    confirmed: false,
    confirmedAt: null,
  });
  const excludedStudy = makeStudy({
    id: 'x1',
    studyLabel: 'Excluded Retracted Study',
    effectMetric: 'precomputed',
    rawInputs: { effect: -50.0, se: 0.01, scale: 'linear' },
    confirmed: true,
    excludedReason: 'Retracted paper',
  });

  const gated = runMetaAnalysis([s1, s2, pendingOutlier, excludedStudy]);
  assert.equal(gated.totalStudies, 4);
  assert.equal(gated.confirmedCount, 2);
  assert.equal(gated.pendingCount, 1);
  assert.equal(gated.excludedCount, 1);
  assert.equal(gated.includedStudiesCount, 2);

  // Pooled estimate MUST equal average of c1 (0.20) & c2 (0.40) = 0.30 — completely unaffected by u1 or x1
  assert.ok(gated.fixed);
  approx(gated.fixed.effect, 0.30, 1e-6, 'Unconfirmed & excluded rows excluded from pool');

  const pendingRow = gated.studies.find((row) => row.studyId === 'u1');
  assert.ok(pendingRow);
  assert.equal(pendingRow.includedInPool, false);
  assert.equal(pendingRow.fixedWeightPct, 0);
  assert.equal(pendingRow.randomWeightPct, 0);

  // Once the human confirms u1, it immediately enters the pooled calculation
  const confirmedNow = runMetaAnalysis([
    s1,
    s2,
    { ...pendingOutlier, confirmed: true, confirmedAt: Date.now() },
  ]);
  assert.equal(confirmedNow.includedStudiesCount, 3);
  assert.equal(confirmedNow.pendingCount, 0);
  assert.ok(confirmedNow.fixed && confirmedNow.fixed.effect > 40);
});

// ============================================================================
// 5. SQLite + Express API End-to-End Tests (Seeding, Confirmation Gate, CSV/SVG Security)
// ============================================================================

test('Express /api/meta-analysis routes enforce confirmation gate, seed from matrix, and neutralize CSV/SVG exports', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-meta-test-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  getProjectsDb();

  const sessionId = `meta-route-test-${Date.now()}`;
  const nowIso = new Date().toISOString();
  const mockSession: Pick<CouncilSession, 'id' | 'evidence' | 'extractionMatrix'> = {
    id: sessionId,
    evidence: [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'intervention X',
        title: 'Keller et al. (2023) Randomized Trial',
        url: 'https://example.org/keller-2023',
        rawSnippet: 'Effect = 0.45, SE = 0.12, page 4 Table 2',
        extractedFacts: ['SMD = 0.45 (95% CI 0.21 to 0.69)'],
        retrievedBy: 'scout',
        retrievedAt: nowIso,
        vaultDocId: 'lib-doc-keller',
        vaultPageNumber: 4,
        authors: ['Keller M'],
        publicationYear: 2023,
      },
    ],
    extractionMatrix: {
      columns: [
        { id: 'col-effect', label: 'Effect Size', description: 'Primary effect estimate' },
      ],
      rows: [
        {
          evidenceId: 'ev-1',
          cells: {
            'col-effect': {
              value: 'd = 0.45 (95% CI: 0.21 to 0.69)',
              confidence: 'high',
              quote: 'Table 2: SMD = 0.45 (95% CI 0.21 to 0.69)',
              sourcePage: 4,
              sourceBbox: { x: 0.12, y: 0.34, w: 0.25, h: 0.04, page: 4 },
            },
          },
        },
      ],
      generatedAt: nowIso,
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/meta-analysis',
    createMetaAnalysisRouter({
      getSession: (sid) => (sid === sessionId ? mockSession : undefined),
    }),
  );

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}/api/meta-analysis`;

    // 1. Seed from Evidence Matrix -> MUST start with confirmed = false
    const seedRes = await fetch(`${base}/${sessionId}/seed-from-matrix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ analysisName: 'Primary Outcome', effectMetric: 'SMD' }),
    });
    assert.equal(seedRes.status, 200);
    const seeded = (await seedRes.json()) as {
      seededCount: number;
      studies: MetaStudyRecord[];
      computation: MetaAnalysisComputation;
    };
    assert.equal(seeded.seededCount, 1);
    assert.equal(seeded.computation.confirmedCount, 0);
    assert.equal(seeded.computation.pendingCount, 1);
    assert.equal(seeded.computation.includedStudiesCount, 0);
    assert.equal(seeded.studies[0].confirmed, false);
    assert.equal(seeded.studies[0].pdfPage, 4);
    assert.ok(seeded.studies[0].pdfBbox);

    // 2. Add a study with a malicious CSV formula + XML/XSS label -> MUST start unconfirmed
    const addRes = await fetch(`${base}/${sessionId}/study`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        analysisName: 'Primary Outcome',
        studyLabel: '=CMD("calc") <script>alert(1)</script>',
        effectMetric: 'precomputed',
        rawInputs: { effect: 0.60, se: 0.14, scale: 'linear' },
      }),
    });
    assert.equal(addRes.status, 201);
    const added = (await addRes.json()) as { study: MetaStudyRecord };
    assert.equal(added.study.confirmed, false);
    assert.equal(added.study.confirmedAt, null);

    // 3. Human explicitly confirms both studies via PATCH
    for (const id of [seeded.studies[0].id, added.study.id]) {
      const patchRes = await fetch(`${base}/study/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as { study: MetaStudyRecord };
      assert.equal(patched.study.confirmed, true);
      assert.ok(typeof patched.study.confirmedAt === 'number' && patched.study.confirmedAt > 0);
    }

    // 4. GET analysis confirms pooled estimate now includes both studies
    const getRes = await fetch(`${base}/${sessionId}?analysisName=Primary%20Outcome`);
    assert.equal(getRes.status, 200);
    const loaded = (await getRes.json()) as {
      computation: MetaAnalysisComputation;
    };
    assert.equal(loaded.computation.includedStudiesCount, 2);
    assert.ok(loaded.computation.fixed);
    assert.ok(loaded.computation.fixed.effect > 0.44 && loaded.computation.fixed.effect < 0.61);

    // 5. CSV Export neutralizes formula injection
    const csvRes = await fetch(`${base}/${sessionId}/export?format=csv&analysisName=Primary%20Outcome`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("'=CMD("), 'CSV formula must be neutralized with leading apostrophe');
    assert.ok(!csvText.includes('\n=CMD('), 'Raw unescaped formula must never appear at cell start');

    // 6. SVG Export escapes XML/XSS payload cleanly
    const svgRes = await fetch(`${base}/${sessionId}/export?format=svg&model=random&analysisName=Primary%20Outcome`);
    assert.equal(svgRes.status, 200);
    const svgText = await svgRes.text();
    assert.ok(svgText.startsWith('<?xml'), 'SVG starts with XML declaration');
    assert.ok(!svgText.includes('<script>'), 'Raw <script> tag must be XML-escaped in SVG');
    assert.ok(svgText.includes('&lt;script&gt;'), 'Escaped script tag present as safe text');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setProjectsDbPathForTests(null);
    closeProjectsDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
