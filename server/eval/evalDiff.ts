import fs from 'node:fs';
import {
  EvalThresholdsSchema,
  type EvalDiffResult,
  type EvalMetricDelta,
  type EvalReport,
  type EvalThresholdFailure,
  type EvalThresholds,
} from './types';

export const DEFAULT_EVAL_THRESHOLDS: EvalThresholds = EvalThresholdsSchema.parse({});

export function loadEvalThresholds(thresholdsPath?: string): EvalThresholds {
  if (!thresholdsPath || !fs.existsSync(thresholdsPath)) {
    return { ...DEFAULT_EVAL_THRESHOLDS };
  }
  const raw = JSON.parse(fs.readFileSync(thresholdsPath, 'utf8'));
  return EvalThresholdsSchema.parse(raw);
}

export function loadEvalReport(reportPath: string): EvalReport {
  return JSON.parse(fs.readFileSync(reportPath, 'utf8')) as EvalReport;
}

function round(val: number, decimals = 6): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(2)}%`;
}

function fmtSignedPct(v: number): string {
  const pct = (v * 100).toFixed(2);
  return `${v >= 0 ? '+' : ''}${pct}%`;
}

function fmtUsd(v: number): string {
  return `$${v.toFixed(6)}`;
}

export function compareEvalReports(params: {
  current: EvalReport;
  baseline: EvalReport | null;
  baselinePath?: string | null;
  thresholds?: EvalThresholds;
}): EvalDiffResult {
  const thresholds = params.thresholds ?? DEFAULT_EVAL_THRESHOLDS;
  const cur = params.current.summary;
  const base = params.baseline?.summary ?? null;
  const deltas: EvalMetricDelta[] = [];
  const failures: EvalThresholdFailure[] = [];

  // Absolute guardrails always apply, even without a baseline.
  if (cur.citationPrecision < thresholds.minCitationPrecision) {
    failures.push({
      metric: 'citationPrecision',
      kind: 'absolute_bound',
      current: cur.citationPrecision,
      threshold: `>= ${thresholds.minCitationPrecision}`,
      message: `Citation precision ${fmtPct(cur.citationPrecision)} fell below absolute minimum ${fmtPct(thresholds.minCitationPrecision)}.`,
    });
  }
  if (cur.citationRecall < thresholds.minCitationRecall) {
    failures.push({
      metric: 'citationRecall',
      kind: 'absolute_bound',
      current: cur.citationRecall,
      threshold: `>= ${thresholds.minCitationRecall}`,
      message: `Citation recall ${fmtPct(cur.citationRecall)} fell below absolute minimum ${fmtPct(thresholds.minCitationRecall)}.`,
    });
  }
  if (cur.unsupportedClaimRate > thresholds.maxUnsupportedClaimRate) {
    failures.push({
      metric: 'unsupportedClaimRate',
      kind: 'absolute_bound',
      current: cur.unsupportedClaimRate,
      threshold: `<= ${thresholds.maxUnsupportedClaimRate}`,
      message: `Unsupported-claim rate ${fmtPct(cur.unsupportedClaimRate)} exceeded absolute maximum ${fmtPct(thresholds.maxUnsupportedClaimRate)}.`,
    });
  }
  if (cur.hallucinatedRefRate > thresholds.maxHallucinatedRefRate) {
    failures.push({
      metric: 'hallucinatedRefRate',
      kind: 'absolute_bound',
      current: cur.hallucinatedRefRate,
      threshold: `<= ${thresholds.maxHallucinatedRefRate}`,
      message: `Hallucinated-reference rate ${fmtPct(cur.hallucinatedRefRate)} exceeded absolute maximum ${fmtPct(thresholds.maxHallucinatedRefRate)}.`,
    });
  }

  if (base) {
    const checkHigher = (
      metric: string,
      label: string,
      bVal: number,
      cVal: number,
      maxDrop: number | null,
    ) => {
      const delta = round(cVal - bVal, 4);
      const passed = maxDrop === null ? true : bVal - cVal <= maxDrop + 1e-9;
      deltas.push({
        metric,
        label,
        direction: 'higher_is_better',
        baseline: bVal,
        current: cVal,
        delta,
        passed,
        note: maxDrop !== null ? `max drop -${(maxDrop * 100).toFixed(2)}%` : 'informational',
      });
      if (!passed && maxDrop !== null) {
        failures.push({
          metric,
          kind: 'baseline_regression',
          baseline: bVal,
          current: cVal,
          threshold: `drop <= ${maxDrop}`,
          message: `${label} dropped from ${fmtPct(bVal)} to ${fmtPct(cVal)} (${fmtSignedPct(delta)}, max allowed drop -${(maxDrop * 100).toFixed(2)}%).`,
        });
      }
    };

    const checkLowerRate = (
      metric: string,
      label: string,
      bVal: number,
      cVal: number,
      maxIncrease: number | null,
    ) => {
      const delta = round(cVal - bVal, 4);
      const passed = maxIncrease === null ? true : cVal - bVal <= maxIncrease + 1e-9;
      deltas.push({
        metric,
        label,
        direction: 'lower_is_better',
        baseline: bVal,
        current: cVal,
        delta,
        passed,
        note: maxIncrease !== null ? `max rise +${(maxIncrease * 100).toFixed(2)}%` : 'informational',
      });
      if (!passed && maxIncrease !== null) {
        failures.push({
          metric,
          kind: 'baseline_regression',
          baseline: bVal,
          current: cVal,
          threshold: `increase <= ${maxIncrease}`,
          message: `${label} increased from ${fmtPct(bVal)} to ${fmtPct(cVal)} (${fmtSignedPct(delta)}, max allowed rise +${(maxIncrease * 100).toFixed(2)}%).`,
        });
      }
    };

    checkHigher(
      'citationPrecision',
      'Citation Precision',
      base.citationPrecision,
      cur.citationPrecision,
      thresholds.maxCitationPrecisionDrop,
    );
    checkHigher(
      'citationRecall',
      'Citation Recall',
      base.citationRecall,
      cur.citationRecall,
      thresholds.maxCitationRecallDrop,
    );
    checkHigher('citationF1', 'Citation F1', base.citationF1, cur.citationF1, null);
    checkHigher(
      'claimVerdictAccuracy',
      'Claim Verdict Accuracy',
      base.claimVerdictAccuracy,
      cur.claimVerdictAccuracy,
      0.02,
    );
    checkHigher(
      'trapDetectionRate',
      'Trap Detection Rate',
      base.trapDetectionRate,
      cur.trapDetectionRate,
      0,
    );
    checkLowerRate(
      'unsupportedClaimRate',
      'Unsupported-Claim Rate',
      base.unsupportedClaimRate,
      cur.unsupportedClaimRate,
      thresholds.maxUnsupportedClaimRateIncrease,
    );
    checkLowerRate(
      'hallucinatedRefRate',
      'Hallucinated-Ref Rate',
      base.hallucinatedRefRate,
      cur.hallucinatedRefRate,
      thresholds.maxHallucinatedRefRateIncrease,
    );

    const costDelta = round(cur.totalCostUsd - base.totalCostUsd, 6);
    const costLimit =
      base.totalCostUsd > 0 ? base.totalCostUsd * thresholds.maxCostRegressionFactor : Infinity;
    const costPassed = cur.totalCostUsd <= costLimit + 1e-9;
    deltas.push({
      metric: 'totalCostUsd',
      label: 'Total Cost (USD)',
      direction: 'lower_is_better',
      baseline: base.totalCostUsd,
      current: cur.totalCostUsd,
      delta: costDelta,
      passed: costPassed,
      note: `max factor ${thresholds.maxCostRegressionFactor}x`,
    });
    if (!costPassed) {
      failures.push({
        metric: 'totalCostUsd',
        kind: 'baseline_regression',
        baseline: base.totalCostUsd,
        current: cur.totalCostUsd,
        threshold: `<= ${thresholds.maxCostRegressionFactor}x baseline`,
        message: `Total cost rose from ${fmtUsd(base.totalCostUsd)} to ${fmtUsd(cur.totalCostUsd)} (exceeds ${thresholds.maxCostRegressionFactor}x baseline cap ${fmtUsd(costLimit)}).`,
      });
    }

    const latDelta = round(cur.p95LatencyMs - base.p95LatencyMs, 2);
    const latLimit =
      base.p95LatencyMs > 0 ? base.p95LatencyMs * thresholds.maxLatencyRegressionFactor : Infinity;
    const latPassed = cur.p95LatencyMs <= latLimit + 1e-9;
    deltas.push({
      metric: 'p95LatencyMs',
      label: 'p95 Latency (ms)',
      direction: 'lower_is_better',
      baseline: base.p95LatencyMs,
      current: cur.p95LatencyMs,
      delta: latDelta,
      passed: latPassed,
      note: `max factor ${thresholds.maxLatencyRegressionFactor}x`,
    });
    if (!latPassed) {
      failures.push({
        metric: 'p95LatencyMs',
        kind: 'baseline_regression',
        baseline: base.p95LatencyMs,
        current: cur.p95LatencyMs,
        threshold: `<= ${thresholds.maxLatencyRegressionFactor}x baseline`,
        message: `p95 latency rose from ${base.p95LatencyMs.toFixed(2)}ms to ${cur.p95LatencyMs.toFixed(2)}ms (exceeds ${thresholds.maxLatencyRegressionFactor}x baseline cap ${latLimit.toFixed(2)}ms).`,
      });
    }
  }

  const passed = failures.length === 0;
  const summaryLine = passed
    ? `PASS: ${cur.caseCount} cases, precision=${fmtPct(cur.citationPrecision)}, recall=${fmtPct(cur.citationRecall)}, unsupported=${fmtPct(cur.unsupportedClaimRate)}, hallucinated=${fmtPct(cur.hallucinatedRefRate)}, cost=${fmtUsd(cur.totalCostUsd)}, p95=${cur.p95LatencyMs.toFixed(0)}ms`
    : `FAIL (${failures.length} threshold violation${failures.length === 1 ? '' : 's'}): ${failures.map((f) => f.metric).join(', ')}`;

  return {
    baselinePath: params.baselinePath ?? null,
    baselineGeneratedAt: params.baseline?.generatedAt ?? null,
    passed,
    deltas,
    failures,
    summaryLine,
  };
}

export function renderEvalReportMarkdown(report: EvalReport, diff?: EvalDiffResult | null): string {
  const s = report.summary;
  const statusBadge = diff ? (diff.passed ? 'PASS' : 'FAIL') : 'BASELINE_RECORDED';
  const lines: string[] = [
    `# Council Evaluation Report — ${statusBadge}`,
    '',
    `- **Generated:** ${report.generatedAt}`,
    `- **Mode:** \`${report.mode}\` | **Model:** \`${report.model}\``,
    `- **Dataset:** \`${report.datasetVersion}\` (${s.caseCount} cases, ${s.totalClaims} claims)`,
    `- **Cache Bypassed:** \`${report.cacheBypassed}\` | **Max USD Cap:** \`$${report.maxUsd.toFixed(2)}\`${report.gitCommit ? ` | **Commit:** \`${report.gitCommit}\`` : ''}`,
    '',
    '## Aggregate Metrics',
    '',
    '| Metric | Value |',
    '| --- | ---: |',
    `| Citation Precision | ${fmtPct(s.citationPrecision)} |`,
    `| Citation Recall | ${fmtPct(s.citationRecall)} |`,
    `| Citation F1 | ${fmtPct(s.citationF1)} |`,
    `| Claim Verdict Accuracy | ${fmtPct(s.claimVerdictAccuracy)} |`,
    `| Unsupported-Claim Rate | ${fmtPct(s.unsupportedClaimRate)} |`,
    `| Hallucinated-Reference Rate | ${fmtPct(s.hallucinatedRefRate)} (${s.hallucinatedRefCount}/${s.totalCitedRefs}) |`,
    `| Trap Detection Rate | ${fmtPct(s.trapDetectionRate)} (${s.trapsDetected}/${s.trapsTotal}) |`,
    `| Total Cost (USD) | ${fmtUsd(s.totalCostUsd)} |`,
    `| Mean Cost / Case (USD) | ${fmtUsd(s.meanCostUsd)} |`,
    `| Total / Mean / p95 Latency | ${s.totalLatencyMs.toFixed(0)}ms / ${s.meanLatencyMs.toFixed(0)}ms / ${s.p95LatencyMs.toFixed(0)}ms |`,
    `| Fast-Path / LLM Escalated | ${s.fastPathResolved} / ${s.llmEscalated} |`,
    '',
    '## Source-Tier Mix',
    '',
    '| Tier | Count | Share |',
    '| --- | ---: | ---: |',
    `| Tier 1 (Peer-Reviewed / Official) | ${s.tierMix.tier1Count} | ${s.tierMix.tier1Pct.toFixed(2)}% |`,
    `| Tier 2 (Preprint / Working Paper) | ${s.tierMix.tier2Count} | ${s.tierMix.tier2Pct.toFixed(2)}% |`,
    `| Tier 3 (Reputable Press / Trade) | ${s.tierMix.tier3Count} | ${s.tierMix.tier3Pct.toFixed(2)}% |`,
    `| Tier 4 (Social / Blog / Unverified) | ${s.tierMix.tier4Count} | ${s.tierMix.tier4Pct.toFixed(2)}% |`,
  ];

  if (diff && diff.deltas.length > 0) {
    lines.push(
      '',
      '## Baseline Diff',
      '',
      `Compared against \`${diff.baselinePath ?? 'baseline'}\`${diff.baselineGeneratedAt ? ` (${diff.baselineGeneratedAt})` : ''}:`,
      '',
      '| Metric | Baseline | Current | Delta | Rule | Status |',
      '| --- | ---: | ---: | ---: | --- | --- |',
    );
    for (const d of diff.deltas) {
      const isCost = d.metric === 'totalCostUsd';
      const isLat = d.metric === 'p95LatencyMs';
      const fmtVal = (v: number) =>
        isCost ? fmtUsd(v) : isLat ? `${v.toFixed(0)}ms` : fmtPct(v);
      const fmtDelta = (v: number) =>
        isCost
          ? `${v >= 0 ? '+' : ''}${fmtUsd(v)}`
          : isLat
            ? `${v >= 0 ? '+' : ''}${v.toFixed(0)}ms`
            : fmtSignedPct(v);
      lines.push(
        `| ${d.label} | ${fmtVal(d.baseline)} | ${fmtVal(d.current)} | ${fmtDelta(d.delta)} | ${d.note ?? '-'} | ${d.passed ? 'PASS' : 'FAIL'} |`,
      );
    }
  }

  lines.push(
    '',
    '## Per-Case Breakdown',
    '',
    '| Case | Domain | Prec | Rec | Unsup | Halluc | Verdicts | Traps | Cost | Latency |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  );
  for (const c of report.cases) {
    lines.push(
      `| \`${c.caseId}\` | ${c.domain} | ${fmtPct(c.citationPrecision)} | ${fmtPct(c.citationRecall)} | ${fmtPct(c.unsupportedClaimRate)} | ${fmtPct(c.hallucinatedRefRate)} | ${fmtPct(c.claimVerdictAccuracy)} | ${c.trapsDetected}/${c.trapsTotal} | ${fmtUsd(c.costUsd)} | ${c.latencyMs.toFixed(0)}ms |`,
    );
  }

  if (diff && diff.failures.length > 0) {
    lines.push('', '## Threshold Failures', '');
    for (const f of diff.failures) {
      lines.push(`- **${f.metric}** (${f.kind}, \`${f.threshold}\`): ${f.message}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
