import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkGrim,
  computeChiSquarePValue,
  computeCorrelationPValue,
  computeFTestPValue,
  computeTTestPValue,
  computeZTestPValue,
  runStatisticalForensics,
} from './statisticalForensics';
import type { EvidenceExtractionMatrix } from '../src/council/types';

test('numerical p-value functions match reference statistical tables within 1e-4', () => {
  assert.ok(Math.abs(computeTTestPValue(2.22813885, 10) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeTTestPValue(2.84534, 20) - 0.01) < 1e-5);
  assert.ok(Math.abs(computeTTestPValue(2.04227, 30) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeTTestPValue(12.7062047, 1) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeTTestPValue(-1.98397, 100) - 0.05) < 1e-5);

  assert.ok(Math.abs(computeFTestPValue(4.35124, 1, 20) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeFTestPValue(3.31583, 2, 30) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeFTestPValue(4.31257, 3, 40) - 0.01) < 1e-5);

  assert.ok(Math.abs(computeChiSquarePValue(3.8414588, 1) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeChiSquarePValue(5.9914645, 2) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeChiSquarePValue(11.0704977, 5) - 0.05) < 1e-5);
  assert.ok(Math.abs(computeChiSquarePValue(23.2092512, 10) - 0.01) < 1e-5);

  assert.ok(Math.abs(computeCorrelationPValue(0.42271, 20) - 0.05) < 1e-4);
  assert.ok(Math.abs(computeCorrelationPValue(0.27324, 50) - 0.05) < 1e-4);

  assert.ok(Math.abs(computeZTestPValue(1.95996398) - 0.05) < 1e-6);
  assert.ok(Math.abs(computeZTestPValue(2.5758293) - 0.01) < 1e-6);
  assert.ok(Math.abs(computeZTestPValue(-3.29052673) - 0.001) < 1e-6);
});

test('GRIM detects mathematically impossible means and respects item granularity', () => {
  const impossible = checkGrim('3.45', 12, 1);
  assert.equal(impossible.consistent, false);
  assert.ok(Math.abs(impossible.closestAchievableMean - 41 / 12) < 1e-9);

  const possible = checkGrim('3.42', 12, 1);
  assert.equal(possible.consistent, true);

  const singleItemImpossible = checkGrim('3.45', 10, 1);
  assert.equal(singleItemImpossible.consistent, false);

  const twoItemPossible = checkGrim('3.45', 10, 2);
  assert.equal(twoItemPossible.consistent, true);

  const report = runStatisticalForensics({
    markdown: [
      'Group A reported M = 3.45, N = 12 in the pilot.',
      'Group B reported mean = 3.42 (n = 12) in the replication.',
      '',
      '| Condition | N | Mean |',
      '| --- | --- | --- |',
      '| Control | 18 | 5.19 |',
      '| Treatment | 18 | 5.22 |',
    ].join('\n'),
  });

  assert.equal(report.summary.grimChecks, 4);
  assert.equal(report.summary.grimInconsistencies, 2);
  const grimFindings = report.findings.filter((f) => f.kind === 'grim_inconsistency');
  assert.equal(grimFindings.length, 2);
  assert.equal(grimFindings[0].location.source, 'manuscript');
  assert.equal(grimFindings[1].location.source, 'table');
});

test('Statcheck flags decision errors and p-value mismatches across t, F, chi2, r, and z', () => {
  const markdown = [
    'The primary t-test was reported as t(28) = 1.45, p = .03.',
    'ANOVA yielded F(2, 45) = 1.20, p < .05.',
    'Chi-square analysis showed χ²(2, N = 80) = 2.10, p = .04.',
    'Secondary t-test showed t(30) = 2.95, p = .040.',
    'Correlation was r(40) = 0.45, p = .0028.',
    'Normal approximation gave z = 2.58, p = .010.',
  ].join('\n');

  const report = runStatisticalForensics({ markdown });

  assert.equal(report.summary.statcheckTests, 6);
  assert.equal(report.summary.statcheckDecisionErrors, 3);
  assert.equal(report.summary.statcheckPMismatches, 1);

  const decisionErrors = report.findings.filter((f) => f.kind === 'statcheck_decision_error');
  assert.equal(decisionErrors.length, 3);
  const pMismatches = report.findings.filter((f) => f.kind === 'statcheck_p_mismatch');
  assert.equal(pMismatches.length, 1);
  assert.equal(pMismatches[0].severity, 'warning');

  const rResult = report.statcheckResults.find((r) => r.testType === 'r');
  assert.ok(rResult);
  assert.equal(rResult.consistent, true);

  const zResult = report.statcheckResults.find((r) => r.testType === 'z');
  assert.ok(zResult);
  assert.equal(zResult.consistent, true);
});

test('Denominator and percentage checks catch ratio errors, invalid fractions, and table sum errors', () => {
  const markdown = [
    'Response rate was 14/50 (28.0%) in arm A, 14/50 (35.0%) in arm B, and 42.5% (10/40) in arm C.',
    'An erroneous fraction was reported as 55/50 (110%).',
    '',
    '| Category | N | Percentage |',
    '| --- | --- | --- |',
    '| Mild | 30 | 30.0% |',
    '| Moderate | 35 | 35.0% |',
    '| Severe | 30 | 27.0% |',
    '| Total | 100 | 100.0% |',
    '',
    '| Tier | Share (%) |',
    '| --- | --- |',
    '| A | 33.3% |',
    '| B | 33.3% |',
    '| C | 33.3% |',
  ].join('\n');

  const report = runStatisticalForensics({ markdown });

  const pctFindings = report.findings.filter((f) => f.kind === 'percentage_mismatch');
  const denomFindings = report.findings.filter((f) => f.kind === 'denominator_mismatch');

  assert.equal(pctFindings.length, 3);
  assert.equal(denomFindings.length, 2);
  assert.equal(report.summary.percentageMismatches, 3);
  assert.equal(report.summary.denominatorMismatches, 2);

  const validTableSum = report.percentageResults.find(
    (r) => r.kind === 'table_sum' && r.consistent === true,
  );
  assert.ok(validTableSum);
  assert.ok(Math.abs(validTableSum.reportedPercent - 99.9) < 1e-6);
});

test('runStatisticalForensics inspects EvidenceExtractionMatrix cells alongside manuscript', () => {
  const matrix: EvidenceExtractionMatrix = {
    generatedAt: '2026-12-13T00:00:00Z',
    columns: [
      { id: 'primary_metric', label: 'Primary Metric', description: 'Quantitative result' },
    ],
    rows: [
      {
        evidenceId: 'ev-1',
        cells: {
          primary_metric: {
            value: 'M = 3.45, N = 12; chi2(1) = 1.00, p = .02',
            confidence: 'high',
            humanVerified: false,
          },
        },
      },
    ],
  };

  const report = runStatisticalForensics({ markdown: '', matrix });
  assert.equal(report.summary.grimInconsistencies, 1);
  assert.equal(report.summary.statcheckDecisionErrors, 1);
  assert.equal(report.findings[0].location.source, 'matrix');
  assert.equal(report.findings[0].location.evidenceId, 'ev-1');
  assert.equal(report.findings[0].location.columnId, 'primary_metric');
});

test('runStatisticalForensics reports exact line numbers across large CRLF/LF inputs and repeated calls', () => {
  const fillerLines = Array.from({ length: 400 }, (_, i) => `Narrative filler line ${i + 1} without statistics.`);
  const lines = [
    '', // leading newline (line 1 empty)
    ...fillerLines.slice(0, 150),
    'Line 152 GRIM: M = 3.45, N = 12.',
    ...fillerLines.slice(150, 260),
    'Line 263 statcheck: t(28) = 1.45, p = .03 and F(2, 45) = 1.20, p < .05.',
    ...fillerLines.slice(260, 350),
    'Line 354 ratio: 14/50 (35.0%) observed in treatment cohort.',
    ...fillerLines.slice(350),
  ];

  const lfMarkdown = lines.join('\n');
  const crlfMarkdown = lines.join('\r\n');

  const first = runStatisticalForensics({ markdown: lfMarkdown });
  const second = runStatisticalForensics({ markdown: crlfMarkdown });

  const extractLineSummary = (rep: ReturnType<typeof runStatisticalForensics>) =>
    rep.findings.map((f) => ({ kind: f.kind, line: f.location.line, reported: f.reported }));

  assert.deepEqual(extractLineSummary(first), [
    { kind: 'grim_inconsistency', line: 152, reported: 'M = 3.45, N = 12' },
    { kind: 'statcheck_decision_error', line: 263, reported: 'p = 0.03' },
    { kind: 'statcheck_decision_error', line: 263, reported: 'p < 0.05' },
    { kind: 'percentage_mismatch', line: 354, reported: '35.0% (14/50)' },
  ]);
  // Repeated call with CRLF must reset all hoisted global regexes and yield exact same lines
  assert.deepEqual(extractLineSummary(second), extractLineSummary(first));
});
