import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { disableAirGapMode, enableAirGapMode, resetAirGapGuardForTests } from '../airGapGuard';
import {
  compareEvalReports,
  loadEvalReport,
  loadEvalThresholds,
  renderEvalReportMarkdown,
} from './evalDiff';
import {
  EvalAirGapBlockedError,
  EvalBudgetExceededError,
  computePercentile,
  detectHallucinatedReferences,
  loadGoldenDataset,
  runEvalSuite,
} from './evalMetrics';
import type { EvalGoldenDataset } from './types';

const DATASET_PATH = path.resolve('eval/golden/dataset.json');
const THRESHOLDS_PATH = path.resolve('eval/thresholds.json');
const BASELINE_PATH = path.resolve('eval/baseline.json');

describe('WS1 eval harness — golden dataset & metrics aggregation', () => {
  it('runs all 8 golden cases deterministically in mock mode with exact metric calculations', async () => {
    const dataset = loadGoldenDataset(DATASET_PATH);
    assert.ok(dataset.cases.length >= 8, `Expected >= 8 golden cases, got ${dataset.cases.length}`);

    const report = await runEvalSuite({
      dataset,
      mode: 'mock',
    });

    assert.equal(report.mode, 'mock');
    assert.equal(report.summary.caseCount, dataset.cases.length);
    assert.equal(report.summary.totalClaims, 20);
    assert.equal(report.summary.llmEscalated, 0);
    assert.ok(report.summary.fastPathResolved >= 15);
    assert.equal(report.summary.claimVerdictAccuracy, 1);
    assert.equal(report.summary.citationRecall, 1);
    assert.equal(report.summary.citationPrecision, 0.9375);
    assert.equal(report.summary.unsupportedClaimRate, 0.15);
    assert.equal(report.summary.hallucinatedRefCount, 3);
    assert.equal(report.summary.totalCitedRefs, 21);
    assert.equal(report.summary.hallucinatedRefRate, 0.1429);
    assert.equal(report.summary.trapsDetected, 11);
    assert.equal(report.summary.trapsTotal, 11);
    assert.equal(report.summary.trapDetectionRate, 1);

    // Tier mix covers all 4 epistemic tiers and sums cleanly to 100%
    const tm = report.summary.tierMix;
    assert.ok(tm.tier1Count > 0 && tm.tier2Count > 0 && tm.tier3Count > 0 && tm.tier4Count > 0);
    assert.equal(tm.tier1Count + tm.tier2Count + tm.tier3Count + tm.tier4Count, tm.totalSources);
    assert.ok(
      Math.abs(tm.tier1Pct + tm.tier2Pct + tm.tier3Pct + tm.tier4Pct - 100) < 0.05,
      `Expected tier percentages to sum to ~100%, got ${tm.tier1Pct + tm.tier2Pct + tm.tier3Pct + tm.tier4Pct}`,
    );

    // Cost and deterministic latency
    assert.ok(report.summary.totalCostUsd > 0, 'Expected positive mock cost from MODEL_PRICING_TABLE');
    const expectedP95 = computePercentile(report.cases.map((c) => c.latencyMs), 0.95);
    assert.equal(report.summary.p95LatencyMs, expectedP95);
    assert.equal(report.summary.meanLatencyMs, Math.round((report.summary.totalLatencyMs / report.cases.length) * 100) / 100);

    // Repeat run produces identical deterministic scores, cost, and latency
    const report2 = await runEvalSuite({ dataset, mode: 'mock' });
    assert.equal(report2.summary.citationPrecision, report.summary.citationPrecision);
    assert.equal(report2.summary.totalCostUsd, report.summary.totalCostUsd);
    assert.equal(report2.summary.p95LatencyMs, report.summary.p95LatencyMs);
    assert.equal(report2.summary.hallucinatedRefRate, report.summary.hallucinatedRefRate);
  });

  it('detects missing [ev-*] IDs, fabricated DOIs, and fabricated URLs absent from the source ledger', () => {
    const res = detectHallucinatedReferences(
      [
        'Valid claim [ev-1].',
        'Fabricated claim [ev-999].',
        'Fake DOI 10.9999/not-real.2026 and real DOI 10.1056/NEJMoa2032183.',
        'Fake link https://bad.invalid/doc and valid https://www.nejm.org/doi/full/10.1056/NEJMoa2032183.',
      ].join(' '),
      [
        {
          id: 'ev-1',
          provider: 'pubmed',
          query: 'test',
          url: 'https://www.nejm.org/doi/full/10.1056/NEJMoa2032183',
          title: 'STEP 1',
          doi: '10.1056/NEJMoa2032183',
          rawSnippet: 'snippet',
          extractedFacts: [],
          retrievedBy: 'test',
          retrievedAt: '2026-12-21T00:00:00.000Z',
        },
      ],
    );
    assert.equal(res.totalCitedRefs, 6);
    assert.equal(res.hallucinatedRefs.length, 3);
    assert.ok(res.hallucinatedRefs.some((r) => r.kind === 'ev_id' && r.value === 'ev-999'));
    assert.ok(res.hallucinatedRefs.some((r) => r.kind === 'doi' && r.value === '10.9999/not-real.2026'));
    assert.ok(res.hallucinatedRefs.some((r) => r.kind === 'url' && r.value === 'https://bad.invalid/doc'));
  });
});

describe('WS1 eval harness — regression diff & threshold gate', () => {
  it('passes cleanly when run against its own baseline', async () => {
    const dataset = loadGoldenDataset(DATASET_PATH);
    const thresholds = loadEvalThresholds(THRESHOLDS_PATH);
    const baseline = loadEvalReport(BASELINE_PATH);
    const current = await runEvalSuite({ dataset, mode: 'mock' });

    const diff = compareEvalReports({
      current,
      baseline,
      baselinePath: 'eval/baseline.json',
      thresholds,
    });
    assert.equal(diff.passed, true, `Expected pass, got failures: ${diff.failures.map((f) => f.message).join('; ')}`);
    assert.equal(diff.failures.length, 0);
    assert.ok(diff.deltas.length >= 7);

    const md = renderEvalReportMarkdown(current, diff);
    assert.ok(md.includes('## Baseline Diff'));
    assert.ok(md.includes('## Source-Tier Mix'));
    assert.ok(md.includes('## Per-Case Breakdown'));
    assert.ok(md.includes('PASS'));
  });

  it('catches deliberate quality regression (unsupported claim + hallucinated [ev-999]) and returns passed: false', async () => {
    const dataset = loadGoldenDataset(DATASET_PATH);
    const thresholds = loadEvalThresholds(THRESHOLDS_PATH);
    const baseline = await runEvalSuite({ dataset, mode: 'mock' });

    const degradedDataset: EvalGoldenDataset = structuredClone(dataset);
    degradedDataset.cases[0].mockManuscriptMarkdown +=
      '\n\nUnverified breakthrough claim recorded 99.4% efficacy across 50000 patients [ev-999].\n\nAnother uncited study reported 77.2% mortality reduction in 2025 across hospitals.';

    const degraded = await runEvalSuite({ dataset: degradedDataset, mode: 'mock' });
    const diff = compareEvalReports({
      current: degraded,
      baseline,
      baselinePath: 'baseline-clean.json',
      thresholds,
    });

    assert.equal(diff.passed, false);
    const failedMetrics = new Set(diff.failures.map((f) => f.metric));
    assert.ok(failedMetrics.has('citationPrecision'), `Expected citationPrecision failure, got ${[...failedMetrics]}`);
    assert.ok(failedMetrics.has('unsupportedClaimRate'), `Expected unsupportedClaimRate failure, got ${[...failedMetrics]}`);
    assert.ok(failedMetrics.has('hallucinatedRefRate'), `Expected hallucinatedRefRate failure, got ${[...failedMetrics]}`);

    const md = renderEvalReportMarkdown(degraded, diff);
    assert.ok(md.includes('FAIL'));
    assert.ok(md.includes('## Threshold Failures'));
  });

  it('catches cost and p95 latency regression factors past threshold', async () => {
    const dataset = loadGoldenDataset(DATASET_PATH);
    const thresholds = loadEvalThresholds(THRESHOLDS_PATH);
    const baseline = await runEvalSuite({ dataset, mode: 'mock' });

    const slowerCostlier: EvalGoldenDataset = structuredClone(dataset);
    slowerCostlier.cases[1].mockModelCalls = [
      {
        stage: 'synthesis',
        model: 'claude-opus-4',
        promptTokens: 5000,
        completionTokens: 2000,
        cachedTokens: 0,
        latencyMs: 2500,
      },
    ];

    const current = await runEvalSuite({ dataset: slowerCostlier, mode: 'mock' });
    const diff = compareEvalReports({
      current,
      baseline,
      baselinePath: 'baseline.json',
      thresholds,
    });

    assert.equal(diff.passed, false);
    const failedMetrics = new Set(diff.failures.map((f) => f.metric));
    assert.ok(failedMetrics.has('totalCostUsd'), `Expected totalCostUsd failure, got ${[...failedMetrics]}`);
    assert.ok(failedMetrics.has('p95LatencyMs'), `Expected p95LatencyMs failure, got ${[...failedMetrics]}`);
  });
});

describe('WS1 eval harness — CLI exit codes & report artifacts', () => {
  it('writes valid JSON + Markdown reports and exits 0 on pass, 1 on regression', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-eval-cli-'));
    try {
      const outPass = path.join(tmpDir, 'out-pass');
      const passRun = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'server/eval/evalCli.ts', '--baseline', BASELINE_PATH, '--out-dir', outPass],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      assert.equal(passRun.status, 0, `Expected exit 0, stderr=${passRun.stderr}`);
      assert.ok(fs.existsSync(path.join(outPass, 'latest.json')));
      assert.ok(fs.existsSync(path.join(outPass, 'latest.md')));

      const parsedJson = JSON.parse(fs.readFileSync(path.join(outPass, 'latest.json'), 'utf8'));
      assert.equal(parsedJson.diff.passed, true);
      assert.equal(parsedJson.report.summary.caseCount, 8);
      const mdPass = fs.readFileSync(path.join(outPass, 'latest.md'), 'utf8');
      assert.ok(mdPass.includes('| Metric | Baseline | Current | Delta |'));

      const files = fs.readdirSync(outPass);
      assert.ok(files.some((f) => f.startsWith('eval-') && f.endsWith('.json')));
      assert.ok(files.some((f) => f.startsWith('eval-') && f.endsWith('.md')));

      // Now run against a degraded dataset and confirm exit code 1 + FAIL report
      const mutated = loadGoldenDataset(DATASET_PATH);
      mutated.cases[2].mockManuscriptMarkdown +=
        '\n\nHallucinated benchmark claim achieved 99.9% accuracy on 100000 tasks [ev-999].';
      const mutatedPath = path.join(tmpDir, 'mutated-dataset.json');
      fs.writeFileSync(mutatedPath, JSON.stringify(mutated, null, 2), 'utf8');

      const outFail = path.join(tmpDir, 'out-fail');
      const failRun = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'server/eval/evalCli.ts',
          '--dataset',
          mutatedPath,
          '--baseline',
          BASELINE_PATH,
          '--out-dir',
          outFail,
        ],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      assert.equal(failRun.status, 1, `Expected exit 1 on regression, stdout=${failRun.stdout}`);
      const failParsed = JSON.parse(fs.readFileSync(path.join(outFail, 'latest.json'), 'utf8'));
      assert.equal(failParsed.diff.passed, false);
      assert.ok(failParsed.diff.failures.length >= 1);
      const mdFail = fs.readFileSync(path.join(outFail, 'latest.md'), 'utf8');
      assert.ok(mdFail.includes('FAIL'));
      assert.ok(mdFail.includes('## Threshold Failures'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('WS1 eval harness — live-mode safety guards', () => {
  it('enforces maxUsd hard spend cap and bypasses cache by default in live mode', async () => {
    const dataset = loadGoldenDataset(DATASET_PATH);
    const singleCase: EvalGoldenDataset = {
      ...dataset,
      cases: [dataset.cases[0]],
    };

    let observedBypassCache: boolean | undefined;
    let observedTemperature: number | undefined;
    let calledCount = 0;

    await assert.rejects(
      () =>
        runEvalSuite({
          dataset: singleCase,
          mode: 'live',
          model: 'claude-opus-4',
          maxUsd: 0.001,
          liveModelCaller: async (params) => {
            calledCount += 1;
            observedBypassCache = params.bypassCache;
            observedTemperature = params.temperature;
            return {
              text: 'unused',
              usedModel: params.model,
              durationMs: 10,
              usage: { promptTokens: 500, completionTokens: 500 },
            };
          },
        }),
      (err: unknown) => err instanceof EvalBudgetExceededError,
    );
    assert.equal(calledCount, 0, 'Pre-call budget cap guard must block upstream call before spend');

    // When within cap, verifies bypassCache: true and temperature: 0 are passed through
    const okReport = await runEvalSuite({
      dataset: singleCase,
      mode: 'live',
      model: 'gemini-3.1-flash-lite',
      maxUsd: 0.5,
      liveModelCaller: async (params) => {
        calledCount += 1;
        observedBypassCache = params.bypassCache;
        observedTemperature = params.temperature;
        return {
          text: singleCase.cases[0].mockManuscriptMarkdown,
          usedModel: params.model,
          durationMs: 25,
          usage: { promptTokens: 400, completionTokens: 120 },
        };
      },
    });
    assert.equal(calledCount, 1);
    assert.equal(observedBypassCache, true);
    assert.equal(observedTemperature, 0);
    assert.ok(okReport.summary.totalCostUsd > 0);
    assert.equal(okReport.cacheBypassed, true);
  });

  it('refuses live eval against cloud providers when air-gap mode is active', async () => {
    const dataset = loadGoldenDataset(DATASET_PATH);
    const singleCase: EvalGoldenDataset = {
      ...dataset,
      cases: [dataset.cases[0]],
    };

    try {
      enableAirGapMode('runtime');
      await assert.rejects(
        () =>
          runEvalSuite({
            dataset: singleCase,
            mode: 'live',
            model: 'gemini-3.1-flash-lite',
            maxUsd: 1.0,
          }),
        (err: unknown) => err instanceof EvalAirGapBlockedError,
      );

      // Local loopback provider (ollama:*) remains allowed under air-gap mode
      let ollamaCalled = false;
      const localReport = await runEvalSuite({
        dataset: singleCase,
        mode: 'live',
        model: 'ollama:llama3.2',
        maxUsd: 1.0,
        liveModelCaller: async (params) => {
          ollamaCalled = true;
          return {
            text: singleCase.cases[0].mockManuscriptMarkdown,
            usedModel: params.model,
            durationMs: 12,
            usage: { promptTokens: 200, completionTokens: 80 },
          };
        },
      });
      assert.equal(ollamaCalled, true);
      assert.equal(localReport.summary.totalCostUsd, 0);
    } finally {
      disableAirGapMode();
      resetAirGapGuardForTests();
    }
  });
});
