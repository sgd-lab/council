import type { EvidenceExtractionMatrix } from '../src/council/types';

export type ForensicsFindingKind =
  | 'grim_inconsistency'
  | 'statcheck_decision_error'
  | 'statcheck_p_mismatch'
  | 'percentage_mismatch'
  | 'denominator_mismatch';

export type ForensicsSeverity = 'error' | 'warning' | 'info';

export type StatTestType = 't' | 'F' | 'chi2' | 'r' | 'z';

export type PValueOperator = '=' | '<' | '>' | '<=' | '>=';

export interface ForensicsLocation {
  source: 'manuscript' | 'matrix' | 'table';
  line?: number;
  columnId?: string;
  evidenceId?: string;
  snippet: string;
}

export interface ForensicsFinding {
  id: string;
  kind: ForensicsFindingKind;
  severity: ForensicsSeverity;
  message: string;
  reported: string;
  expected: string;
  location: ForensicsLocation;
  details: Record<string, number | string | boolean | null>;
}

export interface GrimCheckResult {
  reportedMean: number;
  decimals: number;
  sampleSize: number;
  items: number;
  consistent: boolean;
  closestAchievableMean: number;
  location: ForensicsLocation;
}

export interface StatcheckResult {
  testType: StatTestType;
  statistic: number;
  df1?: number;
  df2?: number;
  reportedOperator: PValueOperator;
  reportedP: number;
  computedP: number;
  decisionError: boolean;
  pMismatch: boolean;
  consistent: boolean;
  location: ForensicsLocation;
}

export interface PercentageCheckResult {
  kind: 'ratio' | 'table_sum';
  numerator?: number;
  denominator?: number;
  reportedPercent: number;
  expectedPercent: number;
  consistent: boolean;
  issue?: 'percentage_mismatch' | 'denominator_mismatch';
  location: ForensicsLocation;
}

export interface StatisticalForensicsSummary {
  totalChecks: number;
  grimChecks: number;
  grimInconsistencies: number;
  statcheckTests: number;
  statcheckDecisionErrors: number;
  statcheckPMismatches: number;
  percentageChecks: number;
  percentageMismatches: number;
  denominatorMismatches: number;
  errorCount: number;
  warningCount: number;
  passRate: number;
}

export interface StatisticalForensicsReport {
  version: '1.0';
  generatedAt: string;
  alpha: number;
  summary: StatisticalForensicsSummary;
  findings: ForensicsFinding[];
  grimResults: GrimCheckResult[];
  statcheckResults: StatcheckResult[];
  percentageResults: PercentageCheckResult[];
}

export interface StatisticalForensicsTextEntry {
  text: string;
  source?: 'manuscript' | 'matrix' | 'table';
  evidenceId?: string;
  columnId?: string;
}

export interface StatisticalForensicsInput {
  markdown?: string;
  matrix?: EvidenceExtractionMatrix;
  texts?: StatisticalForensicsTextEntry[];
  alpha?: number;
  grimItems?: number;
  grimTolerance?: number;
  pValueTolerance?: number;
  percentageTolerance?: number;
}

const LANCZOS_COEFFS = [
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

const MAX_ITERATIONS = 200;
const EPS = 3e-15;
const FPMIN = 1e-300;

export function logGamma(z: number): number {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let x = LANCZOS_COEFFS[0];
  for (let i = 1; i < LANCZOS_COEFFS.length; i += 1) {
    x += LANCZOS_COEFFS[i] / (shifted + i);
  }
  const t = shifted + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

function betacf(a: number, b: number, x: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) {
    d = FPMIN;
  }
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAX_ITERATIONS; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) {
      d = FPMIN;
    }
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) {
      c = FPMIN;
    }
    d = 1 / d;
    h *= d * c;
    aa = -((a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) {
      d = FPMIN;
    }
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) {
      c = FPMIN;
    }
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) {
      break;
    }
  }
  return h;
}

export function betai(a: number, b: number, x: number): number {
  if (x <= 0) {
    return 0;
  }
  if (x >= 1) {
    return 1;
  }
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

function gser(a: number, x: number): number {
  if (x <= 0) {
    return 0;
  }
  const gln = logGamma(a);
  let ap = a;
  let sum = 1 / a;
  let del = sum;
  for (let n = 1; n <= MAX_ITERATIONS; n += 1) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * EPS) {
      break;
    }
  }
  return sum * Math.exp(-x + a * Math.log(x) - gln);
}

function gcf(a: number, x: number): number {
  const gln = logGamma(a);
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= MAX_ITERATIONS; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) {
      d = FPMIN;
    }
    c = b + an / c;
    if (Math.abs(c) < FPMIN) {
      c = FPMIN;
    }
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) {
      break;
    }
  }
  return Math.exp(-x + a * Math.log(x) - gln) * h;
}

export function gammp(a: number, x: number): number {
  if (x <= 0 || a <= 0) {
    return 0;
  }
  if (x < a + 1) {
    return gser(a, x);
  }
  return 1 - gcf(a, x);
}

export function gammq(a: number, x: number): number {
  if (x <= 0 || a <= 0) {
    return 1;
  }
  if (x < a + 1) {
    return 1 - gser(a, x);
  }
  return gcf(a, x);
}

export function erfc(x: number): number {
  if (x === 0) {
    return 1;
  }
  if (x > 0) {
    return gammq(0.5, x * x);
  }
  return 2 - gammq(0.5, x * x);
}

export function computeTTestPValue(t: number, df: number): number {
  if (!Number.isFinite(t) || !Number.isFinite(df) || df <= 0) {
    return Number.NaN;
  }
  if (t === 0) {
    return 1;
  }
  const x = df / (df + t * t);
  return Math.min(1, Math.max(0, betai(df / 2, 0.5, x)));
}

export function computeFTestPValue(f: number, df1: number, df2: number): number {
  if (!Number.isFinite(f) || !Number.isFinite(df1) || !Number.isFinite(df2) || df1 <= 0 || df2 <= 0 || f < 0) {
    return Number.NaN;
  }
  if (f === 0) {
    return 1;
  }
  const x = df2 / (df2 + df1 * f);
  return Math.min(1, Math.max(0, betai(df2 / 2, df1 / 2, x)));
}

export function computeChiSquarePValue(chi2: number, df: number): number {
  if (!Number.isFinite(chi2) || !Number.isFinite(df) || df <= 0 || chi2 < 0) {
    return Number.NaN;
  }
  if (chi2 === 0) {
    return 1;
  }
  return Math.min(1, Math.max(0, gammq(df / 2, chi2 / 2)));
}

export function computeCorrelationPValue(r: number, df: number): number {
  if (!Number.isFinite(r) || !Number.isFinite(df) || df <= 0) {
    return Number.NaN;
  }
  const absR = Math.abs(r);
  if (absR >= 1) {
    return 0;
  }
  if (absR === 0) {
    return 1;
  }
  return Math.min(1, Math.max(0, betai(df / 2, 0.5, 1 - absR * absR)));
}

export function computeZTestPValue(z: number): number {
  if (!Number.isFinite(z)) {
    return Number.NaN;
  }
  return Math.min(1, Math.max(0, erfc(Math.abs(z) / Math.SQRT2)));
}

export function checkGrim(
  reportedMeanStr: string,
  sampleSize: number,
  items = 1,
  tolerance = 0,
): { consistent: boolean; reportedMean: number; decimals: number; closestAchievableMean: number } {
  const normalized = reportedMeanStr.replace(/\u2212/g, '-').trim();
  const reportedMean = Number(normalized);
  const decimalIdx = normalized.indexOf('.');
  const decimals = decimalIdx >= 0 ? normalized.slice(decimalIdx + 1).replace(/[^0-9]/g, '').length : 0;
  if (!Number.isFinite(reportedMean) || !Number.isInteger(sampleSize) || sampleSize <= 0 || !Number.isInteger(items) || items <= 0) {
    return {
      consistent: true,
      reportedMean,
      decimals,
      closestAchievableMean: reportedMean,
    };
  }
  const granularity = sampleSize * items;
  const halfStep = 0.5 * Math.pow(10, -decimals) + Math.max(0, tolerance);
  const centerK = Math.round(reportedMean * granularity);
  let bestK = centerK;
  let bestDiff = Math.abs(centerK / granularity - reportedMean);
  for (const candidate of [centerK - 1, centerK + 1]) {
    const diff = Math.abs(candidate / granularity - reportedMean);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestK = candidate;
    }
  }
  const closestAchievableMean = bestK / granularity;
  const consistent = bestDiff <= halfStep + 1e-12;
  return {
    consistent,
    reportedMean,
    decimals,
    closestAchievableMean,
  };
}

function normalizeMinus(value: string): string {
  return value.replace(/[\u2212\u2013\u2014]/g, '-');
}

function parseNumberToken(token: string): number {
  const cleaned = normalizeMinus(token).replace(/,/g, '').trim();
  if (cleaned.startsWith('.')) {
    return Number(`0${cleaned}`);
  }
  if (cleaned.startsWith('-.')) {
    return Number(`-0${cleaned.slice(1)}`);
  }
  return Number(cleaned);
}

function countDecimals(token: string): number {
  const cleaned = normalizeMinus(token).trim().toLowerCase();
  if (cleaned.includes('e')) {
    const [mantissa, expPart] = cleaned.split('e');
    const exp = Number(expPart);
    const dotIdx = mantissa.indexOf('.');
    const mantissaDecimals = dotIdx >= 0 ? mantissa.slice(dotIdx + 1).length : 0;
    return Math.max(0, mantissaDecimals - (Number.isFinite(exp) ? exp : 0));
  }
  const dotIdx = cleaned.indexOf('.');
  return dotIdx >= 0 ? cleaned.slice(dotIdx + 1).replace(/[^0-9]/g, '').length : 0;
}

function normalizeOperator(raw: string): PValueOperator {
  const trimmed = raw.trim();
  if (trimmed === '\u2264' || trimmed === '<=') {
    return '<=';
  }
  if (trimmed === '\u2265' || trimmed === '>=') {
    return '>=';
  }
  if (trimmed === '<') {
    return '<';
  }
  if (trimmed === '>') {
    return '>';
  }
  return '=';
}

function buildLineStarts(text: string): number[] {
  const starts: number[] = [0];
  let idx = text.indexOf('\n');
  while (idx !== -1) {
    starts.push(idx + 1);
    idx = text.indexOf('\n', idx + 1);
  }
  return starts;
}

function lineNumberFromStarts(lineStarts: number[], index: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lineStarts[mid] <= index) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

const P_TAIL = String.raw`[,;]\s*[*_]?p[*_]?\s*([=<>≤≥]|<=|>=)\s*((?:\d*\.?\d+)(?:e[-+]?\d+)?)`;
const MEAN_THEN_N_RE =
  /\b(?:M|mean)\s*[:=]\s*([-−]?\d+\.\d+)(?:[^;\n]{0,40}?)\b[Nn]\s*[:=]\s*(\d+)\b/gi;
const N_THEN_MEAN_RE =
  /\b[Nn]\s*[:=]\s*(\d+)(?:[^;\n]{0,40}?)\b(?:M|mean)\s*[:=]\s*([-−]?\d+\.\d+)\b/gi;
const T_STAT_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9_])[*_]?t[*_]?\s*\(\s*(\d+(?:\.\d+)?)\s*\)\s*=\s*([-−]?\d*\.?\d+)\s*` +
    P_TAIL,
  'gi',
);
const F_STAT_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9_])[*_]?F[*_]?\s*\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)\s*=\s*(\d*\.?\d+)\s*` +
    P_TAIL,
  'g',
);
const CHI2_STAT_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9_])[*_]?(?:chi2|chi-square|X2|χ²|χ2)[*_]?\s*\(\s*(\d+(?:\.\d+)?)(?:\s*,\s*[Nn]\s*=\s*\d+)?\s*\)\s*=\s*(\d*\.?\d+)\s*` +
    P_TAIL,
  'gi',
);
const R_STAT_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9_])[*_]?r[*_]?\s*\(\s*(\d+(?:\.\d+)?)\s*\)\s*=\s*([-−]?\d*\.?\d+)\s*` +
    P_TAIL,
  'gi',
);
const Z_STAT_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9_])[*_]?[zZ][*_]?\s*=\s*([-−]?\d*\.?\d+)\s*` + P_TAIL,
  'g',
);
const FRAC_THEN_PCT_RE =
  /\b(\d+)\s*(?:\/|\bof\b|\bout of\b)\s*(\d+)\s*\(\s*(\d+(?:\.\d+)?)\s*%\s*\)/gi;
const PCT_THEN_FRAC_RE =
  /\b(\d+(?:\.\d+)?)\s*%\s*\(\s*(?:[nN]\s*=\s*)?(\d+)\s*(?:\/|\bof\b|\bout of\b)\s*(\d+)\s*\)/gi;
const MEAN_HEADER_RE = /^(?:m|mean|avg|average)(?:\s*\([^)]*\))?$/i;
const N_HEADER_RE = /^(?:n|sample\s*size|count)(?:\s*\([^)]*\))?$/i;
const TOTAL_PREFIX_RE = /^(?:total|sum|all|overall)\b/;
const TOTAL_ROW_RE = /^(?:\*{0,2})(?:total|sum|all)(?:\*{0,2})$/i;
const MEAN_CELL_RE = /([-−]?\d+\.\d+)/;
const INT_CELL_RE = /^\s*(\d+)\s*$/;
const DIST_PCT_HEADER_RE = /^(?:%|percent(?:age)?|share|proportion|distribution)(?:\s*\(%\))?$/i;
const PCT_OF_TOTAL_HEADER_RE = /^%\s*of\s*total$/i;
const PCT_CELL_RE = /^(\d+(?:\.\d+)?)\s*%?$/;
const PCT_INLINE_RE = /\d+(?:\.\d+)?\s*%/;
const NUM_INLINE_RE = /(\d+(?:\.\d+)?)/;
const INT_INLINE_RE = /(\d+)/;
const MARKDOWN_BOLD_RE = /[*_]/g;

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 24);
  const end = Math.min(text.length, index + length + 24);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

function evaluateStatcheck(
  testType: StatTestType,
  statistic: number,
  df1: number | undefined,
  df2: number | undefined,
  operator: PValueOperator,
  reportedPToken: string,
  alpha: number,
  pValueTolerance: number,
  location: ForensicsLocation,
): StatcheckResult | null {
  const reportedP = parseNumberToken(reportedPToken);
  if (!Number.isFinite(reportedP) || reportedP < 0 || reportedP > 1) {
    return null;
  }
  let computedP = Number.NaN;
  if (testType === 't' && df1 !== undefined) {
    computedP = computeTTestPValue(statistic, df1);
  } else if (testType === 'F' && df1 !== undefined && df2 !== undefined) {
    computedP = computeFTestPValue(statistic, df1, df2);
  } else if (testType === 'chi2' && df1 !== undefined) {
    computedP = computeChiSquarePValue(statistic, df1);
  } else if (testType === 'r' && df1 !== undefined) {
    computedP = computeCorrelationPValue(statistic, df1);
  } else if (testType === 'z') {
    computedP = computeZTestPValue(statistic);
  }
  if (!Number.isFinite(computedP)) {
    return null;
  }
  const decimals = countDecimals(reportedPToken);
  const roundingBound = Math.max(0.5 * Math.pow(10, -decimals), 1e-6) + Math.max(0, pValueTolerance);
  const computedSignificant = computedP < alpha;
  let reportedSignificant: boolean | null = null;
  if (operator === '=') {
    reportedSignificant = reportedP < alpha;
  } else if (operator === '<' || operator === '<=') {
    if (reportedP <= alpha) {
      reportedSignificant = true;
    }
  } else if (operator === '>' || operator === '>=') {
    if (reportedP >= alpha) {
      reportedSignificant = false;
    }
  }
  const decisionError = reportedSignificant !== null && reportedSignificant !== computedSignificant;
  let pMismatch = false;
  if (operator === '=') {
    pMismatch = Math.abs(computedP - reportedP) > roundingBound;
  } else if (operator === '<') {
    pMismatch = computedP >= reportedP + roundingBound;
  } else if (operator === '<=') {
    pMismatch = computedP > reportedP + roundingBound;
  } else if (operator === '>') {
    pMismatch = computedP <= reportedP - roundingBound;
  } else if (operator === '>=') {
    pMismatch = computedP < reportedP - roundingBound;
  }
  return {
    testType,
    statistic,
    df1,
    df2,
    reportedOperator: operator,
    reportedP,
    computedP,
    decisionError,
    pMismatch,
    consistent: !decisionError && !pMismatch,
    location,
  };
}

interface ParsedMarkdownTable {
  startLine: number;
  headers: string[];
  rows: Array<{ line: number; cells: string[] }>;
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isMarkdownSeparatorRow(line: string): boolean {
  const cells = splitMarkdownTableRow(line);
  return cells.length >= 2 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function extractMarkdownTables(text: string): ParsedMarkdownTable[] {
  const lines = text.split(/\r?\n/);
  const tables: ParsedMarkdownTable[] = [];
  let i = 0;
  while (i < lines.length - 2) {
    const headerLine = lines[i];
    const sepLine = lines[i + 1];
    if (headerLine.includes('|') && sepLine.includes('|') && isMarkdownSeparatorRow(sepLine)) {
      const headers = splitMarkdownTableRow(headerLine);
      const rows: Array<{ line: number; cells: string[] }> = [];
      let j = i + 2;
      while (j < lines.length && lines[j].includes('|') && lines[j].trim().length > 0) {
        rows.push({ line: j + 1, cells: splitMarkdownTableRow(lines[j]) });
        j += 1;
      }
      if (rows.length > 0) {
        tables.push({ startLine: i + 1, headers, rows });
      }
      i = j;
    } else {
      i += 1;
    }
  }
  return tables;
}

function formatP(p: number): string {
  if (p < 0.0001) {
    return p.toExponential(2);
  }
  return p.toFixed(4);
}

function formatStatLabel(res: StatcheckResult): string {
  if (res.testType === 'F') {
    return `F(${res.df1}, ${res.df2}) = ${res.statistic}`;
  }
  if (res.testType === 'z') {
    return `z = ${res.statistic}`;
  }
  const symbol = res.testType === 'chi2' ? 'chi2' : res.testType;
  return `${symbol}(${res.df1}) = ${res.statistic}`;
}

export function runStatisticalForensics(
  input: StatisticalForensicsInput | string,
): StatisticalForensicsReport {
  const normalizedInput: StatisticalForensicsInput =
    typeof input === 'string' ? { markdown: input } : input;
  const alpha = normalizedInput.alpha ?? 0.05;
  const grimItems = normalizedInput.grimItems ?? 1;
  const grimTolerance = normalizedInput.grimTolerance ?? 0;
  const pValueTolerance = normalizedInput.pValueTolerance ?? 0.0005;
  const percentageTolerance = normalizedInput.percentageTolerance ?? 0.05;

  const segments: Array<{
    text: string;
    source: 'manuscript' | 'matrix' | 'table';
    evidenceId?: string;
    columnId?: string;
  }> = [];

  if (normalizedInput.markdown && normalizedInput.markdown.trim().length > 0) {
    segments.push({ text: normalizedInput.markdown, source: 'manuscript' });
  }
  if (normalizedInput.matrix) {
    for (const row of normalizedInput.matrix.rows) {
      for (const [columnId, cell] of Object.entries(row.cells)) {
        const combined = [cell.value, cell.quote].filter(Boolean).join(' — ');
        if (combined.trim().length > 0) {
          segments.push({
            text: combined,
            source: 'matrix',
            evidenceId: row.evidenceId,
            columnId,
          });
        }
      }
    }
  }
  if (normalizedInput.texts) {
    for (const entry of normalizedInput.texts) {
      if (entry.text.trim().length > 0) {
        segments.push({
          text: entry.text,
          source: entry.source ?? 'manuscript',
          evidenceId: entry.evidenceId,
          columnId: entry.columnId,
        });
      }
    }
  }

  const grimResults: GrimCheckResult[] = [];
  const statcheckResults: StatcheckResult[] = [];
  const percentageResults: PercentageCheckResult[] = [];
  const findings: ForensicsFinding[] = [];
  const seenGrimKeys = new Set<string>();
  const seenStatKeys = new Set<string>();
  const seenPctKeys = new Set<string>();
  let findingSeq = 0;

  const nextFindingId = (prefix: string): string => {
    findingSeq += 1;
    return `${prefix}-${findingSeq}`;
  };

  for (const segment of segments) {
    const text = segment.text;
    const lineStarts = buildLineStarts(text);

    MEAN_THEN_N_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MEAN_THEN_N_RE.exec(text)) !== null) {
      const meanToken = match[1];
      const nVal = Number(match[2]);
      const line = lineNumberFromStarts(lineStarts, match.index);
      const dedupKey = `${segment.source}:${segment.evidenceId ?? ''}:${line}:${meanToken}:${nVal}`;
      if (seenGrimKeys.has(dedupKey)) {
        continue;
      }
      seenGrimKeys.add(dedupKey);
      const check = checkGrim(meanToken, nVal, grimItems, grimTolerance);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, match.index, match[0].length),
      };
      grimResults.push({
        reportedMean: check.reportedMean,
        decimals: check.decimals,
        sampleSize: nVal,
        items: grimItems,
        consistent: check.consistent,
        closestAchievableMean: check.closestAchievableMean,
        location,
      });
      if (!check.consistent) {
        findings.push({
          id: nextFindingId('grim'),
          kind: 'grim_inconsistency',
          severity: 'error',
          message: `Reported mean M = ${meanToken} is mathematically impossible for integer N = ${nVal} (items = ${grimItems}). Closest achievable mean is ${check.closestAchievableMean.toFixed(Math.max(2, check.decimals))}.`,
          reported: `M = ${meanToken}, N = ${nVal}`,
          expected: `Closest achievable M = ${check.closestAchievableMean.toFixed(Math.max(2, check.decimals))}`,
          location,
          details: {
            reportedMean: check.reportedMean,
            sampleSize: nVal,
            items: grimItems,
            decimals: check.decimals,
            closestAchievableMean: Number(check.closestAchievableMean.toFixed(6)),
          },
        });
      }
    }

    N_THEN_MEAN_RE.lastIndex = 0;
    while ((match = N_THEN_MEAN_RE.exec(text)) !== null) {
      const nVal = Number(match[1]);
      const meanToken = match[2];
      const line = lineNumberFromStarts(lineStarts, match.index);
      const dedupKey = `${segment.source}:${segment.evidenceId ?? ''}:${line}:${meanToken}:${nVal}`;
      if (seenGrimKeys.has(dedupKey)) {
        continue;
      }
      seenGrimKeys.add(dedupKey);
      const check = checkGrim(meanToken, nVal, grimItems, grimTolerance);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, match.index, match[0].length),
      };
      grimResults.push({
        reportedMean: check.reportedMean,
        decimals: check.decimals,
        sampleSize: nVal,
        items: grimItems,
        consistent: check.consistent,
        closestAchievableMean: check.closestAchievableMean,
        location,
      });
      if (!check.consistent) {
        findings.push({
          id: nextFindingId('grim'),
          kind: 'grim_inconsistency',
          severity: 'error',
          message: `Reported mean M = ${meanToken} is mathematically impossible for integer N = ${nVal} (items = ${grimItems}). Closest achievable mean is ${check.closestAchievableMean.toFixed(Math.max(2, check.decimals))}.`,
          reported: `M = ${meanToken}, N = ${nVal}`,
          expected: `Closest achievable M = ${check.closestAchievableMean.toFixed(Math.max(2, check.decimals))}`,
          location,
          details: {
            reportedMean: check.reportedMean,
            sampleSize: nVal,
            items: grimItems,
            decimals: check.decimals,
            closestAchievableMean: Number(check.closestAchievableMean.toFixed(6)),
          },
        });
      }
    }

    const pushStatcheck = (res: StatcheckResult | null, key: string) => {
      if (!res || seenStatKeys.has(key)) {
        return;
      }
      seenStatKeys.add(key);
      statcheckResults.push(res);
      if (res.decisionError) {
        findings.push({
          id: nextFindingId('stat-dec'),
          kind: 'statcheck_decision_error',
          severity: 'error',
          message: `Decision error for ${formatStatLabel(res)}: reported p ${res.reportedOperator} ${res.reportedP}, but recomputed two-tailed p = ${formatP(res.computedP)} (alpha = ${alpha}).`,
          reported: `p ${res.reportedOperator} ${res.reportedP}`,
          expected: `p = ${formatP(res.computedP)}`,
          location: res.location,
          details: {
            testType: res.testType,
            statistic: res.statistic,
            df1: res.df1 ?? null,
            df2: res.df2 ?? null,
            reportedP: res.reportedP,
            computedP: Number(res.computedP.toPrecision(6)),
            alpha,
          },
        });
      } else if (res.pMismatch) {
        findings.push({
          id: nextFindingId('stat-p'),
          kind: 'statcheck_p_mismatch',
          severity: 'warning',
          message: `P-value mismatch for ${formatStatLabel(res)}: reported p ${res.reportedOperator} ${res.reportedP}, recomputed two-tailed p = ${formatP(res.computedP)}.`,
          reported: `p ${res.reportedOperator} ${res.reportedP}`,
          expected: `p = ${formatP(res.computedP)}`,
          location: res.location,
          details: {
            testType: res.testType,
            statistic: res.statistic,
            df1: res.df1 ?? null,
            df2: res.df2 ?? null,
            reportedP: res.reportedP,
            computedP: Number(res.computedP.toPrecision(6)),
            alpha,
          },
        });
      }
    };

    T_STAT_RE.lastIndex = 0;
    while ((match = T_STAT_RE.exec(text)) !== null) {
      const df = parseNumberToken(match[1]);
      const stat = parseNumberToken(match[2]);
      const op = normalizeOperator(match[3]);
      const pToken = match[4];
      const line = lineNumberFromStarts(lineStarts, match.index);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, match.index, match[0].length),
      };
      pushStatcheck(
        evaluateStatcheck('t', stat, df, undefined, op, pToken, alpha, pValueTolerance, location),
        `${segment.source}:${segment.evidenceId ?? ''}:${match.index}:t`,
      );
    }

    F_STAT_RE.lastIndex = 0;
    while ((match = F_STAT_RE.exec(text)) !== null) {
      const df1 = parseNumberToken(match[1]);
      const df2 = parseNumberToken(match[2]);
      const stat = parseNumberToken(match[3]);
      const op = normalizeOperator(match[4]);
      const pToken = match[5];
      const line = lineNumberFromStarts(lineStarts, match.index);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, match.index, match[0].length),
      };
      pushStatcheck(
        evaluateStatcheck('F', stat, df1, df2, op, pToken, alpha, pValueTolerance, location),
        `${segment.source}:${segment.evidenceId ?? ''}:${match.index}:F`,
      );
    }

    CHI2_STAT_RE.lastIndex = 0;
    while ((match = CHI2_STAT_RE.exec(text)) !== null) {
      const df = parseNumberToken(match[1]);
      const stat = parseNumberToken(match[2]);
      const op = normalizeOperator(match[3]);
      const pToken = match[4];
      const line = lineNumberFromStarts(lineStarts, match.index);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, match.index, match[0].length),
      };
      pushStatcheck(
        evaluateStatcheck('chi2', stat, df, undefined, op, pToken, alpha, pValueTolerance, location),
        `${segment.source}:${segment.evidenceId ?? ''}:${match.index}:chi2`,
      );
    }

    R_STAT_RE.lastIndex = 0;
    while ((match = R_STAT_RE.exec(text)) !== null) {
      const df = parseNumberToken(match[1]);
      const stat = parseNumberToken(match[2]);
      const op = normalizeOperator(match[3]);
      const pToken = match[4];
      const line = lineNumberFromStarts(lineStarts, match.index);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, match.index, match[0].length),
      };
      pushStatcheck(
        evaluateStatcheck('r', stat, df, undefined, op, pToken, alpha, pValueTolerance, location),
        `${segment.source}:${segment.evidenceId ?? ''}:${match.index}:r`,
      );
    }

    Z_STAT_RE.lastIndex = 0;
    while ((match = Z_STAT_RE.exec(text)) !== null) {
      const stat = parseNumberToken(match[1]);
      const op = normalizeOperator(match[2]);
      const pToken = match[3];
      const line = lineNumberFromStarts(lineStarts, match.index);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, match.index, match[0].length),
      };
      pushStatcheck(
        evaluateStatcheck('z', stat, undefined, undefined, op, pToken, alpha, pValueTolerance, location),
        `${segment.source}:${segment.evidenceId ?? ''}:${match.index}:z`,
      );
    }

    const checkRatioPercent = (
      numerator: number,
      denominator: number,
      pctToken: string,
      matchIndex: number,
      matchLen: number,
    ) => {
      const line = lineNumberFromStarts(lineStarts, matchIndex);
      const key = `${segment.source}:${segment.evidenceId ?? ''}:${matchIndex}:${numerator}/${denominator}:${pctToken}`;
      if (seenPctKeys.has(key)) {
        return;
      }
      seenPctKeys.add(key);
      const reportedPercent = parseNumberToken(pctToken);
      const decimals = countDecimals(pctToken);
      const location: ForensicsLocation = {
        source: segment.source,
        line,
        evidenceId: segment.evidenceId,
        columnId: segment.columnId,
        snippet: snippetAround(text, matchIndex, matchLen),
      };
      if (denominator <= 0 || numerator < 0 || numerator > denominator) {
        percentageResults.push({
          kind: 'ratio',
          numerator,
          denominator,
          reportedPercent,
          expectedPercent: denominator > 0 ? (numerator / denominator) * 100 : Number.NaN,
          consistent: false,
          issue: 'denominator_mismatch',
          location,
        });
        findings.push({
          id: nextFindingId('denom'),
          kind: 'denominator_mismatch',
          severity: 'error',
          message: `Invalid fraction ${numerator}/${denominator} reported alongside ${pctToken}% (numerator must be between 0 and positive denominator).`,
          reported: `${numerator}/${denominator} (${pctToken}%)`,
          expected: `0 <= numerator <= denominator and denominator > 0`,
          location,
          details: { numerator, denominator, reportedPercent },
        });
        return;
      }
      const expectedPercent = (numerator / denominator) * 100;
      const bound = 0.5 * Math.pow(10, -decimals) + Math.max(0, percentageTolerance);
      const consistent = Math.abs(expectedPercent - reportedPercent) <= bound + 1e-9;
      percentageResults.push({
        kind: 'ratio',
        numerator,
        denominator,
        reportedPercent,
        expectedPercent,
        consistent,
        issue: consistent ? undefined : 'percentage_mismatch',
        location,
      });
      if (!consistent) {
        findings.push({
          id: nextFindingId('pct'),
          kind: 'percentage_mismatch',
          severity: 'error',
          message: `Percentage mismatch: ${numerator}/${denominator} equals ${expectedPercent.toFixed(Math.max(1, decimals))}%, not ${pctToken}%.`,
          reported: `${pctToken}% (${numerator}/${denominator})`,
          expected: `${expectedPercent.toFixed(Math.max(1, decimals))}%`,
          location,
          details: {
            numerator,
            denominator,
            reportedPercent,
            expectedPercent: Number(expectedPercent.toFixed(4)),
            tolerance: Number(bound.toFixed(4)),
          },
        });
      }
    };

    FRAC_THEN_PCT_RE.lastIndex = 0;
    while ((match = FRAC_THEN_PCT_RE.exec(text)) !== null) {
      checkRatioPercent(Number(match[1]), Number(match[2]), match[3], match.index, match[0].length);
    }

    PCT_THEN_FRAC_RE.lastIndex = 0;
    while ((match = PCT_THEN_FRAC_RE.exec(text)) !== null) {
      checkRatioPercent(Number(match[2]), Number(match[3]), match[1], match.index, match[0].length);
    }

    const tables = extractMarkdownTables(text);
    for (const table of tables) {
      const meanColIdx = table.headers.findIndex((h) => MEAN_HEADER_RE.test(h.trim()));
      const nColIdx = table.headers.findIndex((h) => N_HEADER_RE.test(h.trim()));
      if (meanColIdx >= 0 && nColIdx >= 0) {
        for (const row of table.rows) {
          const firstCell = (row.cells[0] ?? '').toLowerCase();
          if (TOTAL_PREFIX_RE.test(firstCell)) {
            continue;
          }
          const meanCell = row.cells[meanColIdx] ?? '';
          const nCell = row.cells[nColIdx] ?? '';
          const meanMatch = meanCell.match(MEAN_CELL_RE);
          const nMatch = nCell.match(INT_CELL_RE);
          if (meanMatch && nMatch) {
            const meanToken = meanMatch[1];
            const nVal = Number(nMatch[1]);
            const dedupKey = `table:${segment.evidenceId ?? ''}:${row.line}:${meanToken}:${nVal}`;
            if (!seenGrimKeys.has(dedupKey)) {
              seenGrimKeys.add(dedupKey);
              const check = checkGrim(meanToken, nVal, grimItems, grimTolerance);
              const location: ForensicsLocation = {
                source: 'table',
                line: row.line,
                evidenceId: segment.evidenceId,
                columnId: segment.columnId,
                snippet: row.cells.join(' | '),
              };
              grimResults.push({
                reportedMean: check.reportedMean,
                decimals: check.decimals,
                sampleSize: nVal,
                items: grimItems,
                consistent: check.consistent,
                closestAchievableMean: check.closestAchievableMean,
                location,
              });
              if (!check.consistent) {
                findings.push({
                  id: nextFindingId('grim'),
                  kind: 'grim_inconsistency',
                  severity: 'error',
                  message: `Table row mean M = ${meanToken} is mathematically impossible for integer N = ${nVal} (items = ${grimItems}). Closest achievable mean is ${check.closestAchievableMean.toFixed(Math.max(2, check.decimals))}.`,
                  reported: `M = ${meanToken}, N = ${nVal}`,
                  expected: `Closest achievable M = ${check.closestAchievableMean.toFixed(Math.max(2, check.decimals))}`,
                  location,
                  details: {
                    reportedMean: check.reportedMean,
                    sampleSize: nVal,
                    items: grimItems,
                    decimals: check.decimals,
                    closestAchievableMean: Number(check.closestAchievableMean.toFixed(6)),
                  },
                });
              }
            }
          }
        }
      }

      const totalRow = table.rows.find((row) =>
        TOTAL_ROW_RE.test((row.cells[0] ?? '').trim()),
      );
      const dataRows = table.rows.filter((row) => row !== totalRow);

      if (totalRow && nColIdx >= 0 && dataRows.length >= 2) {
        const totalNMatch = (totalRow.cells[nColIdx] ?? '').replace(MARKDOWN_BOLD_RE, '').match(INT_INLINE_RE);
        if (totalNMatch) {
          const reportedTotalN = Number(totalNMatch[1]);
          const rowCounts: number[] = [];
          for (const row of dataRows) {
            const cMatch = (row.cells[nColIdx] ?? '').replace(MARKDOWN_BOLD_RE, '').match(INT_CELL_RE);
            if (cMatch) {
              rowCounts.push(Number(cMatch[1]));
            }
          }
          if (rowCounts.length === dataRows.length) {
            const sumCounts = rowCounts.reduce((acc, v) => acc + v, 0);
            if (sumCounts !== reportedTotalN) {
              const location: ForensicsLocation = {
                source: 'table',
                line: totalRow.line,
                evidenceId: segment.evidenceId,
                columnId: segment.columnId,
                snippet: totalRow.cells.join(' | '),
              };
              percentageResults.push({
                kind: 'table_sum',
                numerator: sumCounts,
                denominator: reportedTotalN,
                reportedPercent: reportedTotalN,
                expectedPercent: sumCounts,
                consistent: false,
                issue: 'denominator_mismatch',
                location,
              });
              findings.push({
                id: nextFindingId('denom'),
                kind: 'denominator_mismatch',
                severity: 'error',
                message: `Table count sum (${sumCounts}) does not match reported Total N (${reportedTotalN}).`,
                reported: `Total N = ${reportedTotalN}`,
                expected: `Sum of rows = ${sumCounts}`,
                location,
                details: { sumCounts, reportedTotalN, rowCount: rowCounts.length },
              });
            }
          }
        }
      }

      for (let colIdx = 0; colIdx < table.headers.length; colIdx += 1) {
        const header = table.headers[colIdx].trim();
        const isDistributionPctHeader =
          DIST_PCT_HEADER_RE.test(header) ||
          PCT_OF_TOTAL_HEADER_RE.test(header);
        const hasTotalPct =
          totalRow !== undefined &&
          PCT_INLINE_RE.test((totalRow.cells[colIdx] ?? '').replace(MARKDOWN_BOLD_RE, ''));
        if (!isDistributionPctHeader && !hasTotalPct) {
          continue;
        }
        const pctValues: Array<{ value: number; decimals: number }> = [];
        for (const row of dataRows) {
          const cell = (row.cells[colIdx] ?? '').replace(MARKDOWN_BOLD_RE, '').trim();
          const m = cell.match(PCT_CELL_RE);
          if (m && (cell.includes('%') || isDistributionPctHeader)) {
            pctValues.push({ value: Number(m[1]), decimals: countDecimals(m[1]) });
          }
        }
        if (pctValues.length < 2 || pctValues.length !== dataRows.length) {
          continue;
        }
        let expectedTotal = 100;
        if (totalRow) {
          const totalPctMatch = (totalRow.cells[colIdx] ?? '').replace(MARKDOWN_BOLD_RE, '').match(NUM_INLINE_RE);
          if (totalPctMatch) {
            expectedTotal = Number(totalPctMatch[1]);
          }
        }
        const sumPct = pctValues.reduce((acc, item) => acc + item.value, 0);
        const roundingBound =
          pctValues.reduce((acc, item) => acc + 0.5 * Math.pow(10, -item.decimals), 0) +
          Math.max(0, percentageTolerance);
        const consistent = Math.abs(sumPct - expectedTotal) <= roundingBound + 1e-9;
        const location: ForensicsLocation = {
          source: 'table',
          line: totalRow ? totalRow.line : table.startLine,
          evidenceId: segment.evidenceId,
          columnId: segment.columnId,
          snippet: `${header}: sum = ${sumPct.toFixed(2)}% across ${pctValues.length} rows`,
        };
        percentageResults.push({
          kind: 'table_sum',
          reportedPercent: Number(sumPct.toFixed(4)),
          expectedPercent: expectedTotal,
          consistent,
          issue: consistent ? undefined : 'percentage_mismatch',
          location,
        });
        if (!consistent) {
          findings.push({
            id: nextFindingId('pct-sum'),
            kind: 'percentage_mismatch',
            severity: 'error',
            message: `Table column "${header}" percentages sum to ${sumPct.toFixed(2)}%, outside rounding bounds (${expectedTotal}% +/- ${roundingBound.toFixed(2)}%) for ${pctValues.length} rows.`,
            reported: `${sumPct.toFixed(2)}%`,
            expected: `${expectedTotal}% (+/- ${roundingBound.toFixed(2)}%)`,
            location,
            details: {
              columnHeader: header,
              sumPercent: Number(sumPct.toFixed(4)),
              expectedTotal,
              roundingBound: Number(roundingBound.toFixed(4)),
              rowCount: pctValues.length,
            },
          });
        }
      }
    }
  }

  const grimInconsistencies = grimResults.filter((r) => !r.consistent).length;
  const statcheckDecisionErrors = statcheckResults.filter((r) => r.decisionError).length;
  const statcheckPMismatches = statcheckResults.filter((r) => !r.decisionError && r.pMismatch).length;
  const percentageMismatches = percentageResults.filter((r) => r.issue === 'percentage_mismatch').length;
  const denominatorMismatches = percentageResults.filter((r) => r.issue === 'denominator_mismatch').length;
  const totalChecks = grimResults.length + statcheckResults.length + percentageResults.length;
  const passedChecks =
    grimResults.filter((r) => r.consistent).length +
    statcheckResults.filter((r) => r.consistent).length +
    percentageResults.filter((r) => r.consistent).length;
  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  return {
    version: '1.0',
    generatedAt: new Date().toISOString(),
    alpha,
    summary: {
      totalChecks,
      grimChecks: grimResults.length,
      grimInconsistencies,
      statcheckTests: statcheckResults.length,
      statcheckDecisionErrors,
      statcheckPMismatches,
      percentageChecks: percentageResults.length,
      percentageMismatches,
      denominatorMismatches,
      errorCount,
      warningCount,
      passRate: totalChecks > 0 ? Number((passedChecks / totalChecks).toFixed(4)) : 1,
    },
    findings,
    grimResults,
    statcheckResults,
    percentageResults,
  };
}
