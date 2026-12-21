import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareEvalReports, loadEvalReport, loadEvalThresholds, renderEvalReportMarkdown } from './evalDiff';
import {
  DEFAULT_LIVE_MODEL,
  DEFAULT_MAX_USD,
  DEFAULT_MOCK_MODEL,
  loadGoldenDataset,
  runEvalSuite,
} from './evalMetrics';
import type { EvalDiffResult, EvalMode, EvalReport } from './types';

export interface EvalCliOptions {
  mode: EvalMode;
  datasetPath: string;
  baselinePath: string;
  thresholdsPath: string;
  outDir: string;
  updateBaseline: boolean;
  maxUsd: number;
  model?: string;
  allowCache: boolean;
  jsonOnly: boolean;
  help: boolean;
}

export function parseEvalCliArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): EvalCliOptions {
  const envMode = env.COUNCIL_EVAL_MODE?.trim().toLowerCase();
  const mode: EvalMode = envMode === 'live' ? 'live' : 'mock';
  const envMaxUsd = Number(env.COUNCIL_EVAL_MAX_USD);

  const opts: EvalCliOptions = {
    mode,
    datasetPath: path.resolve('eval/golden/dataset.json'),
    baselinePath: path.resolve('eval/baseline.json'),
    thresholdsPath: path.resolve('eval/thresholds.json'),
    outDir: path.resolve('eval/reports'),
    updateBaseline: false,
    maxUsd: Number.isFinite(envMaxUsd) && envMaxUsd > 0 ? envMaxUsd : DEFAULT_MAX_USD,
    model: undefined,
    allowCache: false,
    jsonOnly: false,
    help: false,
  };

  let explicitBaseline = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      return argv[++i];
    };

    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--mode') {
      const val = next().toLowerCase();
      if (val !== 'mock' && val !== 'live') {
        throw new Error(`Invalid --mode "${val}". Expected "mock" or "live".`);
      }
      opts.mode = val;
    } else if (arg === '--dataset') {
      opts.datasetPath = path.resolve(next());
    } else if (arg === '--baseline') {
      opts.baselinePath = path.resolve(next());
      explicitBaseline = true;
    } else if (arg === '--thresholds') {
      opts.thresholdsPath = path.resolve(next());
    } else if (arg === '--out-dir') {
      opts.outDir = path.resolve(next());
    } else if (arg === '--update-baseline') {
      opts.updateBaseline = true;
    } else if (arg === '--max-usd') {
      const val = Number(next());
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --max-usd value. Expected a positive number.`);
      }
      opts.maxUsd = val;
    } else if (arg === '--model') {
      opts.model = next().trim();
    } else if (arg === '--allow-cache') {
      opts.allowCache = true;
    } else if (arg === '--json-only') {
      opts.jsonOnly = true;
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }

  if (!explicitBaseline && opts.mode === 'live') {
    opts.baselinePath = path.resolve('eval/baseline-live.json');
  }

  return opts;
}

function formatTimestampForFile(iso: string): string {
  return iso.replace(/[:.]/g, '-');
}

function writeFileEnsureDir(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

export async function runEvalCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  exitCode: number;
  report?: EvalReport;
  diff?: EvalDiffResult | null;
  latestJsonPath?: string;
  latestMdPath?: string;
}> {
  const opts = parseEvalCliArgs(argv, env);
  if (opts.help) {
    console.log(
      [
        'Usage: npm run eval -- [options]',
        '',
        'Options:',
        '  --mode mock|live         Eval mode (default: mock, env: COUNCIL_EVAL_MODE)',
        '  --dataset <path>         Golden dataset JSON (default: eval/golden/dataset.json)',
        '  --baseline <path>        Baseline report JSON (default: eval/baseline.json)',
        '  --thresholds <path>      Regression thresholds JSON (default: eval/thresholds.json)',
        '  --out-dir <path>         Output report directory (default: eval/reports)',
        '  --update-baseline        Write current run as the baseline JSON',
        '  --max-usd <n>            Hard spend cap for live runs (default: 1.00, env: COUNCIL_EVAL_MAX_USD)',
        `  --model <id>             Model ID (default: ${DEFAULT_MOCK_MODEL} | ${DEFAULT_LIVE_MODEL})`,
        '  --allow-cache            Allow llmResponseCache during live runs (bypassed by default)',
        '  --json-only              Print JSON summary only to stdout',
        '  --help                   Show this message',
      ].join('\n'),
    );
    return { exitCode: 0 };
  }

  const dataset = loadGoldenDataset(opts.datasetPath);
  const thresholds = loadEvalThresholds(opts.thresholdsPath);
  const model = opts.model || (opts.mode === 'live' ? DEFAULT_LIVE_MODEL : DEFAULT_MOCK_MODEL);

  const report = await runEvalSuite({
    dataset,
    mode: opts.mode,
    model,
    maxUsd: opts.maxUsd,
    bypassCache: !opts.allowCache,
  });

  const baselineExists = fs.existsSync(opts.baselinePath);
  const baseline = !opts.updateBaseline && baselineExists ? loadEvalReport(opts.baselinePath) : null;
  const diff = opts.updateBaseline
    ? null
    : compareEvalReports({
        current: report,
        baseline,
        baselinePath: baseline ? path.relative(process.cwd(), opts.baselinePath) : null,
        thresholds,
      });

  if (opts.updateBaseline) {
    writeFileEnsureDir(opts.baselinePath, `${JSON.stringify(report, null, 2)}\n`);
  }

  const ts = formatTimestampForFile(report.generatedAt);
  const jsonPayload = `${JSON.stringify({ report, diff }, null, 2)}\n`;
  const mdPayload = renderEvalReportMarkdown(report, diff);

  const timestampedJsonPath = path.join(opts.outDir, `eval-${ts}.json`);
  const timestampedMdPath = path.join(opts.outDir, `eval-${ts}.md`);
  const latestJsonPath = path.join(opts.outDir, 'latest.json');
  const latestMdPath = path.join(opts.outDir, 'latest.md');

  writeFileEnsureDir(timestampedJsonPath, jsonPayload);
  writeFileEnsureDir(latestJsonPath, jsonPayload);
  writeFileEnsureDir(timestampedMdPath, mdPayload);
  writeFileEnsureDir(latestMdPath, mdPayload);

  if (opts.jsonOnly) {
    console.log(JSON.stringify({ report: { ...report, cases: report.cases.map((c) => ({ ...c, checks: undefined })) }, diff }));
  } else {
    const s = report.summary;
    console.log(
      [
        `Council Eval [${opts.mode}] model=${model} cases=${s.caseCount} claims=${s.totalClaims}`,
        `  precision=${(s.citationPrecision * 100).toFixed(2)}%  recall=${(s.citationRecall * 100).toFixed(2)}%  f1=${(s.citationF1 * 100).toFixed(2)}%  verdicts=${(s.claimVerdictAccuracy * 100).toFixed(2)}%`,
        `  unsupported=${(s.unsupportedClaimRate * 100).toFixed(2)}%  hallucinated=${(s.hallucinatedRefRate * 100).toFixed(2)}% (${s.hallucinatedRefCount}/${s.totalCitedRefs})  traps=${s.trapsDetected}/${s.trapsTotal}`,
        `  tiers: T1=${s.tierMix.tier1Pct}% T2=${s.tierMix.tier2Pct}% T3=${s.tierMix.tier3Pct}% T4=${s.tierMix.tier4Pct}%`,
        `  cost=$${s.totalCostUsd.toFixed(6)}  latency: mean=${s.meanLatencyMs.toFixed(0)}ms p95=${s.p95LatencyMs.toFixed(0)}ms`,
        opts.updateBaseline
          ? `  baseline updated -> ${opts.baselinePath}`
          : diff?.summaryLine ?? '  no baseline compared',
        `  reports -> ${latestMdPath} | ${latestJsonPath}`,
      ].join('\n'),
    );
    if (diff && !diff.passed) {
      console.error('Regression failures:');
      for (const f of diff.failures) {
        console.error(`  - ${f.message}`);
      }
    }
  }

  return {
    exitCode: diff && !diff.passed ? 1 : 0,
    report,
    diff,
    latestJsonPath,
    latestMdPath,
  };
}

const isDirectEntry = (() => {
  if (typeof process.argv[1] !== 'string' || !process.argv[1]) return false;
  const current = path.resolve(fileURLToPath(import.meta.url));
  const invoked = path.resolve(process.argv[1]);
  return process.platform === 'win32'
    ? current.toLowerCase() === invoked.toLowerCase()
    : current === invoked;
})();

if (isDirectEntry) {
  runEvalCli(process.argv.slice(2))
    .then((result) => {
      process.exitCode = result.exitCode;
    })
    .catch((err) => {
      console.error(`[eval] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
