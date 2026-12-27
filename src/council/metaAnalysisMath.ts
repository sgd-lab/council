import type {
  ComputedStudyEffect,
  EggerRegressionResult,
  HeterogeneityStats,
  LeaveOneOutEntry,
  MetaAnalysisComputation,
  MetaEffectMetric,
  MetaModelMode,
  MetaRawInputs,
  MetaStudyRecord,
  PooledEstimate,
} from './metaAnalysisTypes';

/** Exact two-sided 95% standard normal critical value Φ⁻¹(0.975). */
export const Z_975 = 1.959963984540054;

// ─────────────────────────────────────────────────────────────────────────────
// Pure Closed-Form Statistical Distributions (Zero LLM, Zero External Deps)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Complementary error function erfc(x) using Abramowitz & Stegun 7.1.26
 * rational approximation (max error < 1.5e-7).
 */
export function erfc(x: number): number {
  const absX = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * absX);
  const poly =
    t *
    (0.254829592 +
      t *
        (-0.284496736 +
          t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const res = poly * Math.exp(-absX * absX);
  return x >= 0 ? res : 2 - res;
}

/** Standard normal CDF Φ(z). */
export function normalCdf(z: number): number {
  return 0.5 * erfc(-z / Math.SQRT2);
}

/** Two-tailed p-value from standard normal Z statistic. */
export function normalTwoTailedPValue(z: number): number {
  if (!Number.isFinite(z)) return 0;
  return Math.max(0, Math.min(1, erfc(Math.abs(z) / Math.SQRT2)));
}

/** Log-gamma function ln Γ(z) via Lanczos approximation (g = 7, n = 9). */
export function logGamma(z: number): number {
  const coeffs = [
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
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let x = coeffs[0];
  for (let i = 1; i < coeffs.length; i += 1) {
    x += coeffs[i] / (shifted + i);
  }
  const t = shifted + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Regularized lower incomplete gamma P(a, x) via series expansion (valid for x < a + 1). */
function gammaPSeries(a: number, x: number): number {
  const maxIter = 200;
  const eps = 1e-12;
  let ap = a;
  let sum = 1 / a;
  let del = sum;
  for (let n = 1; n <= maxIter; n += 1) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * eps) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
}

/** Regularized upper incomplete gamma Q(a, x) via modified Lentz continued fraction (x >= a + 1). */
function gammaQContinuedFraction(a: number, x: number): number {
  const maxIter = 200;
  const eps = 1e-12;
  const fpMin = 1e-300;
  let b = x + 1 - a;
  let c = 1 / fpMin;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= maxIter; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = b + an / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

/** Upper tail probability P(χ²_df >= q) for Cochran's Q heterogeneity test. */
export function chiSquareUpperTailPValue(q: number, df: number): number {
  if (!Number.isFinite(q) || !Number.isFinite(df) || df <= 0) return 1;
  if (q <= 0) return 1;
  const a = df / 2;
  const x = q / 2;
  const val = x < a + 1 ? 1 - gammaPSeries(a, x) : gammaQContinuedFraction(a, x);
  return Math.max(0, Math.min(1, val));
}

/** Continued fraction for regularized incomplete beta I_x(a, b) (Numerical Recipes betacf). */
function betaContinuedFraction(a: number, b: number, x: number): number {
  const maxIter = 200;
  const eps = 1e-12;
  const fpMin = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

/** Regularized incomplete beta function I_x(a, b). */
function regularizedIncompleteBeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(a, b, x)) / a;
  }
  return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

/** Two-tailed p-value from Student's t distribution with `df` degrees of freedom. */
export function studentTTwoTailedPValue(t: number, df: number): number {
  if (!Number.isFinite(t) || !Number.isFinite(df) || df <= 0) return 1;
  const x = df / (df + t * t);
  const p = regularizedIncompleteBeta(df / 2, 0.5, x);
  return Math.max(0, Math.min(1, p));
}

/**
 * Exact 97.5th percentile t_{0.975, df} (two-sided 95% critical value)
 * via monotonic bisection on `studentTTwoTailedPValue`.
 */
export function studentTQuantile975(df: number): number {
  if (!Number.isFinite(df) || df <= 0) return Z_975;
  if (df > 10_000) return Z_975;
  let lo = 1.95;
  let hi = df <= 1 ? 15 : 20;
  while (studentTTwoTailedPValue(hi, df) > 0.05) {
    hi *= 2;
  }
  for (let i = 0; i < 64; i += 1) {
    const mid = 0.5 * (lo + hi);
    const p = studentTTwoTailedPValue(mid, df);
    if (p > 0.05) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-Study Effect Size Computations (MD, Hedges' g, logOR, logRR, Precomputed)
// ─────────────────────────────────────────────────────────────────────────────

export interface EffectSizeCalcResult {
  effect: number;
  variance: number;
  se: number;
  ciLow: number;
  ciHigh: number;
  displayEffect: number;
  displayCiLow: number;
  displayCiHigh: number;
  isRatioScale: boolean;
  continuityCorrected: boolean;
  error: string | null;
}

function isPositiveFinite(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNum(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isRatioMetric(metric: MetaEffectMetric, rawInputs?: MetaRawInputs): boolean {
  if (metric === 'logOR' || metric === 'logRR') return true;
  if (metric === 'precomputed' && rawInputs?.scale === 'log') return true;
  return false;
}

function finalizeEffectResult(
  effect: number,
  variance: number,
  ratioScale: boolean,
  continuityCorrected: boolean,
): EffectSizeCalcResult {
  const se = Math.sqrt(variance);
  const ciLow = effect - Z_975 * se;
  const ciHigh = effect + Z_975 * se;
  return {
    effect,
    variance,
    se,
    ciLow,
    ciHigh,
    displayEffect: ratioScale ? Math.exp(effect) : effect,
    displayCiLow: ratioScale ? Math.exp(ciLow) : ciLow,
    displayCiHigh: ratioScale ? Math.exp(ciHigh) : ciHigh,
    isRatioScale: ratioScale,
    continuityCorrected,
    error: null,
  };
}

function invalidEffectResult(error: string, ratioScale: boolean): EffectSizeCalcResult {
  return {
    effect: Number.NaN,
    variance: Number.NaN,
    se: Number.NaN,
    ciLow: Number.NaN,
    ciHigh: Number.NaN,
    displayEffect: Number.NaN,
    displayCiLow: Number.NaN,
    displayCiHigh: Number.NaN,
    isRatioScale: ratioScale,
    continuityCorrected: false,
    error,
  };
}

/**
 * Computes a single study's effect size, variance, standard error, and 95% CI
 * from raw inputs for MD, Hedges' g (SMD), logOR, logRR, or Precomputed.
 */
export function computeStudyEffectSize(
  metric: MetaEffectMetric,
  raw: MetaRawInputs,
): EffectSizeCalcResult {
  const ratioScale = isRatioMetric(metric, raw);

  if (metric === 'MD') {
    const { n1, mean1, sd1, n2, mean2, sd2 } = raw;
    if (
      !isPositiveFinite(n1) ||
      !isFiniteNum(mean1) ||
      !isPositiveFinite(sd1) ||
      !isPositiveFinite(n2) ||
      !isFiniteNum(mean2) ||
      !isPositiveFinite(sd2)
    ) {
      return invalidEffectResult('Requires valid n1, mean1, sd1, n2, mean2, sd2 (n > 0, sd > 0).', false);
    }
    const md = mean1 - mean2;
    const variance = (sd1 * sd1) / n1 + (sd2 * sd2) / n2;
    if (!Number.isFinite(variance) || variance <= 0) {
      return invalidEffectResult('Computed variance is non-positive.', false);
    }
    return finalizeEffectResult(md, variance, false, false);
  }

  if (metric === 'SMD') {
    const { n1, mean1, sd1, n2, mean2, sd2 } = raw;
    if (
      !isPositiveFinite(n1) ||
      !isFiniteNum(mean1) ||
      !isPositiveFinite(sd1) ||
      !isPositiveFinite(n2) ||
      !isFiniteNum(mean2) ||
      !isPositiveFinite(sd2)
    ) {
      return invalidEffectResult('Requires valid n1, mean1, sd1, n2, mean2, sd2 (n >= 2, sd > 0).', false);
    }
    const df = n1 + n2 - 2;
    if (df <= 0 || n1 < 2 || n2 < 2) {
      return invalidEffectResult('Hedges\' g requires n1 >= 2 and n2 >= 2.', false);
    }
    const sdPooled = Math.sqrt(((n1 - 1) * sd1 * sd1 + (n2 - 1) * sd2 * sd2) / df);
    if (!Number.isFinite(sdPooled) || sdPooled <= 0) {
      return invalidEffectResult('Pooled standard deviation must be > 0.', false);
    }
    const d = (mean1 - mean2) / sdPooled;
    // Small-sample bias correction factor J (Hedges, 1981; Borenstein et al., 2009)
    const j = 1 - 3 / (4 * df - 1);
    const g = j * d;
    const varD = (n1 + n2) / (n1 * n2) + (d * d) / (2 * (n1 + n2));
    const varG = j * j * varD;
    if (!Number.isFinite(varG) || varG <= 0) {
      return invalidEffectResult('Computed variance for Hedges\' g is invalid.', false);
    }
    return finalizeEffectResult(g, varG, false, false);
  }

  if (metric === 'logOR') {
    const { events1, total1, events2, total2 } = raw;
    if (
      !isFiniteNum(events1) ||
      !isPositiveFinite(total1) ||
      !isFiniteNum(events2) ||
      !isPositiveFinite(total2)
    ) {
      return invalidEffectResult('Requires valid events1, total1, events2, total2.', true);
    }
    if (events1 < 0 || events2 < 0 || events1 > total1 || events2 > total2) {
      return invalidEffectResult('Events must satisfy 0 <= events <= total in both arms.', true);
    }
    const a = events1;
    const b = total1 - events1;
    const c = events2;
    const d = total2 - events2;
    const hasZeroCell = a === 0 || b === 0 || c === 0 || d === 0;
    const corr = hasZeroCell ? 0.5 : 0;
    const aAdj = a + corr;
    const bAdj = b + corr;
    const cAdj = c + corr;
    const dAdj = d + corr;

    const logOr = Math.log((aAdj * dAdj) / (bAdj * cAdj));
    const variance = 1 / aAdj + 1 / bAdj + 1 / cAdj + 1 / dAdj;
    if (!Number.isFinite(logOr) || !Number.isFinite(variance) || variance <= 0) {
      return invalidEffectResult('Unable to compute log Odds Ratio from binary cells.', true);
    }
    return finalizeEffectResult(logOr, variance, true, hasZeroCell);
  }

  if (metric === 'logRR') {
    const { events1, total1, events2, total2 } = raw;
    if (
      !isFiniteNum(events1) ||
      !isPositiveFinite(total1) ||
      !isFiniteNum(events2) ||
      !isPositiveFinite(total2)
    ) {
      return invalidEffectResult('Requires valid events1, total1, events2, total2.', true);
    }
    if (events1 < 0 || events2 < 0 || events1 > total1 || events2 > total2) {
      return invalidEffectResult('Events must satisfy 0 <= events <= total in both arms.', true);
    }
    const hasZeroCell =
      events1 === 0 || events2 === 0 || events1 === total1 || events2 === total2;
    const aAdj = hasZeroCell ? events1 + 0.5 : events1;
    const n1Adj = hasZeroCell ? total1 + 1.0 : total1;
    const cAdj = hasZeroCell ? events2 + 0.5 : events2;
    const n2Adj = hasZeroCell ? total2 + 1.0 : total2;

    const logRr = Math.log((aAdj / n1Adj) / (cAdj / n2Adj));
    const variance = (1 / aAdj - 1 / n1Adj) + (1 / cAdj - 1 / n2Adj);
    if (!Number.isFinite(logRr) || !Number.isFinite(variance) || variance <= 0) {
      return invalidEffectResult('Unable to compute log Risk Ratio from binary cells.', true);
    }
    return finalizeEffectResult(logRr, variance, true, hasZeroCell);
  }

  // Precomputed effect + SE or effect + 95% CI
  const { effect, se, ciLow, ciHigh } = raw;
  if (!isFiniteNum(effect)) {
    return invalidEffectResult('Precomputed study requires a finite effect estimate.', ratioScale);
  }
  let resolvedSe: number | null = null;
  if (isPositiveFinite(se)) {
    resolvedSe = se;
  } else if (isFiniteNum(ciLow) && isFiniteNum(ciHigh) && ciHigh > ciLow) {
    resolvedSe = (ciHigh - ciLow) / (2 * Z_975);
  }
  if (!isPositiveFinite(resolvedSe)) {
    return invalidEffectResult('Precomputed study requires positive SE or valid (ciLow < ciHigh).', ratioScale);
  }
  return finalizeEffectResult(effect, resolvedSe * resolvedSe, ratioScale, false);
}

// ─────────────────────────────────────────────────────────────────────────────
// Core Fixed-Effect (IV) & Random-Effects (DerSimonian-Laird) Pooling Engine
// ─────────────────────────────────────────────────────────────────────────────

interface PoolItem {
  studyId: string;
  studyLabel: string;
  effect: number;
  variance: number;
  se: number;
}

interface CorePoolOutput {
  fixed: PooledEstimate;
  random: PooledEstimate;
  heterogeneity: HeterogeneityStats;
  fixedWeightsPct: Map<string, number>;
  randomWeightsPct: Map<string, number>;
}

function buildPooledEstimate(
  effect: number,
  se: number,
  ratioScale: boolean,
): PooledEstimate {
  const ciLow = effect - Z_975 * se;
  const ciHigh = effect + Z_975 * se;
  const zScore = se > 0 ? effect / se : 0;
  const pValue = normalTwoTailedPValue(zScore);
  return {
    effect,
    se,
    ciLow,
    ciHigh,
    displayEffect: ratioScale ? Math.exp(effect) : effect,
    displayCiLow: ratioScale ? Math.exp(ciLow) : ciLow,
    displayCiHigh: ratioScale ? Math.exp(ciHigh) : ciHigh,
    zScore,
    pValue,
  };
}

function poolCoreItems(items: ReadonlyArray<PoolItem>, ratioScale: boolean): CorePoolOutput {
  const k = items.length;
  const fixedW = items.map((it) => 1 / it.variance);
  let sumW = 0;
  let sumWY = 0;
  let sumW2 = 0;
  for (let i = 0; i < k; i += 1) {
    sumW += fixedW[i];
    sumWY += fixedW[i] * items[i].effect;
    sumW2 += fixedW[i] * fixedW[i];
  }

  const feEffect = sumWY / sumW;
  const feSe = Math.sqrt(1 / sumW);
  const fixed = buildPooledEstimate(feEffect, feSe, ratioScale);

  // Cochran's Q, df, pQ, I², and DerSimonian-Laird τ²
  let q = 0;
  for (let i = 0; i < k; i += 1) {
    const diff = items[i].effect - feEffect;
    q += fixedW[i] * diff * diff;
  }
  const df = Math.max(0, k - 1);
  const pQ = k > 1 ? chiSquareUpperTailPValue(q, df) : 1;
  const rawISq = k > 1 && q > 0 ? ((q - df) / q) * 100 : 0;
  const iSquared = Math.max(0, Math.min(100, rawISq));
  const cConst = k > 1 ? sumW - sumW2 / sumW : 0;
  const tauSquared = k > 1 && cConst > 0 ? Math.max(0, (q - df) / cConst) : 0;
  const tau = Math.sqrt(tauSquared);

  // DerSimonian-Laird random-effects pooling
  const randomW = items.map((it) => 1 / (it.variance + tauSquared));
  let sumRW = 0;
  let sumRWY = 0;
  for (let i = 0; i < k; i += 1) {
    sumRW += randomW[i];
    sumRWY += randomW[i] * items[i].effect;
  }
  const reEffect = sumRWY / sumRW;
  const reSe = Math.sqrt(1 / sumRW);
  const random = buildPooledEstimate(reEffect, reSe, ratioScale);

  // 95% Prediction Interval (Higgins et al., 2009; defined when k >= 3)
  let predictionInterval: HeterogeneityStats['predictionInterval'] = null;
  if (k >= 3) {
    const tCrit = studentTQuantile975(k - 2);
    const piHalf = tCrit * Math.sqrt(tauSquared + reSe * reSe);
    const piLow = reEffect - piHalf;
    const piHigh = reEffect + piHalf;
    predictionInterval = {
      low: piLow,
      high: piHigh,
      displayLow: ratioScale ? Math.exp(piLow) : piLow,
      displayHigh: ratioScale ? Math.exp(piHigh) : piHigh,
    };
  }

  const fixedWeightsPct = new Map<string, number>();
  const randomWeightsPct = new Map<string, number>();
  for (let i = 0; i < k; i += 1) {
    fixedWeightsPct.set(items[i].studyId, (fixedW[i] / sumW) * 100);
    randomWeightsPct.set(items[i].studyId, (randomW[i] / sumRW) * 100);
  }

  return {
    fixed,
    random,
    heterogeneity: {
      q,
      df,
      pQ,
      iSquared,
      tauSquared,
      tau,
      predictionInterval,
    },
    fixedWeightsPct,
    randomWeightsPct,
  };
}

/**
 * Leave-One-Out sensitivity analysis across confirmed included studies.
 * Uses exact O(1) algebraic Sherman-Morrison downdates for fixed-effect pooling &
 * Cochran's Q / I² / DerSimonian-Laird τ², plus a lean scalar pass for random-effects
 * when τ² > 0 — avoiding O(k) redundant Map allocations, χ² p-values, and t-quantile
 * bisections while preserving exact floating-point parity with `poolCoreItems`.
 */
export function computeLeaveOneOut(
  items: ReadonlyArray<PoolItem>,
  model: MetaModelMode,
  ratioScale: boolean,
): LeaveOneOutEntry[] {
  const k = items.length;
  if (k < 2) return [];

  const effects = new Float64Array(k);
  const variances = new Float64Array(k);
  const fixedW = new Float64Array(k);

  let totalSumW = 0;
  let totalSumWY = 0;
  let totalSumW2 = 0;

  for (let i = 0; i < k; i += 1) {
    const y = items[i].effect;
    const v = items[i].variance;
    const w = 1 / v;
    effects[i] = y;
    variances[i] = v;
    fixedW[i] = w;
    totalSumW += w;
    totalSumWY += w * y;
    totalSumW2 += w * w;
  }

  const fullFeEffect = totalSumWY / totalSumW;
  let fullQ = 0;
  for (let i = 0; i < k; i += 1) {
    const diff = effects[i] - fullFeEffect;
    fullQ += fixedW[i] * diff * diff;
  }

  const kSub = k - 1;
  const dfSub = Math.max(0, kSub - 1);
  const isFixed = model === 'fixed';
  const results = new Array<LeaveOneOutEntry>(k);

  for (let i = 0; i < k; i += 1) {
    const wi = fixedW[i];
    const yi = effects[i];
    const sumWSub = totalSumW - wi;
    const sumWYSub = totalSumWY - wi * yi;
    const sumW2Sub = totalSumW2 - wi * wi;

    const feEffect = sumWYSub / sumWSub;

    // Exact centered algebraic downdate:
    // Q_{-i} = Q_full - w_i * (y_i - theta_FE)^2 * (sumW / sumW_{-i})
    let qSub = 0;
    if (kSub > 1) {
      const di = yi - fullFeEffect;
      qSub = fullQ - wi * di * di * (totalSumW / sumWSub);
      if (qSub < 0) qSub = 0;
    }

    const rawISq = kSub > 1 && qSub > 0 ? ((qSub - dfSub) / qSub) * 100 : 0;
    const iSquared = Math.max(0, Math.min(100, rawISq));
    const cConst = kSub > 1 ? sumWSub - sumW2Sub / sumWSub : 0;
    const tauSquared = kSub > 1 && cConst > 0 ? Math.max(0, (qSub - dfSub) / cConst) : 0;

    let pooledEffect: number;
    let se: number;

    if (isFixed || tauSquared === 0) {
      pooledEffect = feEffect;
      se = Math.sqrt(1 / sumWSub);
    } else {
      let sumRW = 0;
      let sumRWY = 0;
      for (let j = 0; j < k; j += 1) {
        if (j === i) continue;
        const rw = 1 / (variances[j] + tauSquared);
        sumRW += rw;
        sumRWY += rw * effects[j];
      }
      pooledEffect = sumRWY / sumRW;
      se = Math.sqrt(1 / sumRW);
    }

    const ciLow = pooledEffect - Z_975 * se;
    const ciHigh = pooledEffect + Z_975 * se;
    const zScore = se > 0 ? pooledEffect / se : 0;
    const pValue = normalTwoTailedPValue(zScore);

    results[i] = {
      omittedStudyId: items[i].studyId,
      omittedStudyLabel: items[i].studyLabel,
      pooledEffect,
      se,
      ciLow,
      ciHigh,
      displayEffect: ratioScale ? Math.exp(pooledEffect) : pooledEffect,
      displayCiLow: ratioScale ? Math.exp(ciLow) : ciLow,
      displayCiHigh: ratioScale ? Math.exp(ciHigh) : ciHigh,
      pValue,
      iSquared,
      tauSquared,
    };
  }

  return results;
}

/**
 * Egger's linear regression test for funnel plot asymmetry (Egger et al., BMJ 1997).
 * Regresses standard normal deviate (effect / SE) on precision (1 / SE).
 * Requires k >= 3 confirmed studies with non-constant precision.
 */
export function computeEggerTest(items: ReadonlyArray<PoolItem>): EggerRegressionResult | null {
  const k = items.length;
  if (k < 3) return null;

  const xs = items.map((it) => 1 / it.se); // precision
  const ys = items.map((it) => it.effect / it.se); // SND

  const meanX = xs.reduce((acc, v) => acc + v, 0) / k;
  const meanY = ys.reduce((acc, v) => acc + v, 0) / k;

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < k; i += 1) {
    const dx = xs[i] - meanX;
    sxx += dx * dx;
    sxy += dx * (ys[i] - meanY);
  }

  if (sxx <= 1e-12) return null;

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;

  let sse = 0;
  for (let i = 0; i < k; i += 1) {
    const pred = intercept + slope * xs[i];
    const resid = ys[i] - pred;
    sse += resid * resid;
  }

  const df = k - 2;
  const mse = sse / df;
  const seIntercept = Math.sqrt(mse * (1 / k + (meanX * meanX) / sxx));
  if (!Number.isFinite(seIntercept) || seIntercept <= 0) {
    return {
      intercept,
      seIntercept: 0,
      slope,
      tStat: 0,
      df,
      pValue: 1,
      significantAsymmetry: false,
    };
  }
  const tStat = intercept / seIntercept;
  const pValue = studentTTwoTailedPValue(tStat, df);

  return {
    intercept,
    seIntercept,
    slope,
    tStat,
    df,
    pValue,
    significantAsymmetry: pValue < 0.05,
  };
}

/**
 * Runs the complete deterministic meta-analysis pipeline on staged study records.
 * STRICT HUMAN-IN-THE-LOOP GATE:
 * Unconfirmed rows (`confirmed === false`) and rows with `excludedReason` are
 * NEVER included in fixed/random pooled effects, weights, heterogeneity, LOO, or Egger's test.
 */
export function runMetaAnalysis(
  studies: ReadonlyArray<MetaStudyRecord>,
  overrideMetric?: MetaEffectMetric,
): MetaAnalysisComputation & { warnings: string[] } {
  const effectMetric: MetaEffectMetric =
    overrideMetric ?? studies[0]?.effectMetric ?? 'SMD';
  const ratioScale = isRatioMetric(effectMetric, studies[0]?.rawInputs);
  const warnings: string[] = [];

  let confirmedCount = 0;
  let pendingCount = 0;
  let excludedCount = 0;
  const incompatibleLabels: string[] = [];
  const doubleZeroLabels: string[] = [];

  const provisional: Array<{
    rec: MetaStudyRecord;
    calc: EffectSizeCalcResult;
    included: boolean;
    validationError: string | null;
  }> = [];

  const poolItems: PoolItem[] = [];

  for (const rec of studies) {
    const calc = computeStudyEffectSize(rec.effectMetric, rec.rawInputs);
    const hasExclusion = Boolean(rec.excludedReason && rec.excludedReason.trim());
    if (hasExclusion) {
      excludedCount += 1;
    } else if (rec.confirmed) {
      confirmedCount += 1;
    } else {
      pendingCount += 1;
    }

    const isBinaryMetric = rec.effectMetric === 'logOR' || rec.effectMetric === 'logRR';
    const isDoubleZero =
      isBinaryMetric && rec.rawInputs.events1 === 0 && rec.rawInputs.events2 === 0;
    const isScaleMismatch = calc.isRatioScale !== ratioScale;

    let validationError = calc.error;
    if (!hasExclusion && rec.confirmed) {
      if (isDoubleZero) {
        doubleZeroLabels.push(rec.studyLabel);
        validationError =
          validationError ??
          'Double-zero binary trial (0 events in both arms) excluded from pooling.';
      } else if (isScaleMismatch) {
        incompatibleLabels.push(`${rec.studyLabel} (${rec.effectMetric})`);
        validationError =
          validationError ??
          `Incompatible effect scale (${calc.isRatioScale ? 'ratio' : 'continuous'} vs ${ratioScale ? 'ratio' : 'continuous'} ${effectMetric}); excluded from pooling.`;
      }
    }

    const included =
      rec.confirmed &&
      !hasExclusion &&
      !isDoubleZero &&
      !isScaleMismatch &&
      calc.error === null &&
      Number.isFinite(calc.variance) &&
      calc.variance > 0;
    provisional.push({ rec, calc, included, validationError });

    if (included) {
      poolItems.push({
        studyId: rec.id,
        studyLabel: rec.studyLabel,
        effect: calc.effect,
        variance: calc.variance,
        se: calc.se,
      });
    }
  }

  if (incompatibleLabels.length > 0) {
    warnings.push(
      `Mixed ratio and continuous effect scales detected; excluded ${incompatibleLabels.length} incompatible ${incompatibleLabels.length === 1 ? 'study' : 'studies'} from ${effectMetric} pooling: ${incompatibleLabels.join(', ')}.`,
    );
  }
  if (doubleZeroLabels.length > 0) {
    warnings.push(
      `Excluded ${doubleZeroLabels.length} double-zero binary ${doubleZeroLabels.length === 1 ? 'trial' : 'trials'} (events1 === 0 && events2 === 0) from pooling: ${doubleZeroLabels.join(', ')}.`,
    );
  }

  let fixed: PooledEstimate | null = null;
  let random: PooledEstimate | null = null;
  let heterogeneity: HeterogeneityStats | null = null;
  let fixedWeightsPct = new Map<string, number>();
  let randomWeightsPct = new Map<string, number>();
  let leaveOneOutFixed: LeaveOneOutEntry[] = [];
  let leaveOneOutRandom: LeaveOneOutEntry[] = [];
  let egger: EggerRegressionResult | null = null;

  if (poolItems.length >= 1) {
    const core = poolCoreItems(poolItems, ratioScale);
    fixed = core.fixed;
    random = core.random;
    heterogeneity = core.heterogeneity;
    fixedWeightsPct = core.fixedWeightsPct;
    randomWeightsPct = core.randomWeightsPct;
    leaveOneOutFixed = computeLeaveOneOut(poolItems, 'fixed', ratioScale);
    leaveOneOutRandom = computeLeaveOneOut(poolItems, 'random', ratioScale);
    egger = computeEggerTest(poolItems);
  }

  const computedStudies: ComputedStudyEffect[] = provisional.map(
    ({ rec, calc, included, validationError }) => ({
      studyId: rec.id,
      studyLabel: rec.studyLabel,
      year: rec.year,
      docId: rec.docId,
      effectMetric: rec.effectMetric,
      effect: calc.effect,
      variance: calc.variance,
      se: calc.se,
      ciLow: calc.ciLow,
      ciHigh: calc.ciHigh,
      displayEffect: calc.displayEffect,
      displayCiLow: calc.displayCiLow,
      displayCiHigh: calc.displayCiHigh,
      isRatioScale: calc.isRatioScale,
      continuityCorrected: calc.continuityCorrected,
      fixedWeightPct: included ? (fixedWeightsPct.get(rec.id) ?? 0) : 0,
      randomWeightPct: included ? (randomWeightsPct.get(rec.id) ?? 0) : 0,
      confirmed: rec.confirmed,
      excludedReason: rec.excludedReason,
      includedInPool: included,
      validationError,
      pdfPage: rec.pdfPage,
      pdfBbox: rec.pdfBbox,
      sourceTableCellText: rec.sourceTableCellText,
    }),
  );

  return {
    effectMetric,
    isRatioScale: ratioScale,
    nullValue: 0,
    displayNullValue: ratioScale ? 1 : 0,
    totalStudies: studies.length,
    confirmedCount,
    pendingCount,
    excludedCount,
    includedStudiesCount: poolItems.length,
    studies: computedStudies,
    fixed,
    random,
    heterogeneity,
    leaveOneOut: {
      fixed: leaveOneOutFixed,
      random: leaveOneOutRandom,
    },
    egger,
    warnings,
  };
}
