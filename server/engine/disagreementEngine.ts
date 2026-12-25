import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import {
  DisagreementAnalysisSchema,
  MODERATOR_FACTOR_META,
  StudyAttributeRowSchema,
  StudyDirectionSchema,
  type DetectedConflictClaim,
  type DisagreementAnalysis,
  type DisagreementProgressEvent,
  type DisagreementStudyPatchRequest,
  type ModeratorFactor,
  type ModeratorHypothesis,
  type StudyAttributeRow,
  type StudyDirection,
} from '../../src/council/disagreementTypes';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import type {
  CouncilSession,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  ExtractionMatrixColumn,
} from '../../src/council/types';
import { isAirGapEnabled } from '../airGapGuard';
import { saveDisagreementAnalysis } from '../disagreementDb';
import { getLibraryDocumentDetail } from '../libraryDb';
import { isLlmProviderConfigured } from '../llmProviderClient';
import { FAST_MODEL } from './engineUtils';
import {
  computeStableHash,
  FeatureAbortError,
  featureRuntime,
  isAbortError,
  mapWithConcurrency,
  type FeatureRuntime,
} from './featureRuntime';
import { callStructuredJsonWithReliability } from './modelGateway';

export const DISAGREEMENT_ENGINE_VERSION = 'disagreement-v1';
const EXTRACTION_CONCURRENCY = 3;
const MAX_STUDIES_ANALYZED = 60;
const MIN_SEPARATION_SCORE = 0.15;

// ── Internal Structured LLM Schemas ─────────────────────────────────────────

const LlmStudyAttributeExtractionSchema = z.object({
  year: z.number().int().min(1800).max(2100).nullable().optional(),
  sampleSize: z.number().int().min(0).max(100_000_000).nullable().optional(),
  population: z.string().trim().max(320).optional(),
  doseOrIntervention: z.string().trim().max(320).optional(),
  measure: z.string().trim().max(320).optional(),
  followUpMonths: z.number().min(0).max(1200).nullable().optional(),
  design: z.string().trim().max(240).optional(),
  direction: StudyDirectionSchema.optional(),
  effectSummary: z.string().trim().max(600).optional(),
  evidenceQuote: z.string().trim().max(1200).optional(),
});

const LlmHypothesisFormulationSchema = z.object({
  hypotheses: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(120),
        statement: z.string().trim().min(6).max(1200),
        testabilitySuggestion: z.string().trim().min(6).max(1200),
      }),
    )
    .max(20),
});

export interface DisagreementEngineDependencies {
  runtime?: FeatureRuntime;
  saveAnalysis?: typeof saveDisagreementAnalysis;
  extractStudyLlm?: (params: {
    claimText: string;
    studyLabel: string;
    sourceText: string;
    partial: StudyAttributeRow;
    modelId: string;
    signal: AbortSignal;
  }) => Promise<Partial<StudyAttributeRow> | null>;
  formulateHypothesesLlm?: (params: {
    claimText: string;
    studies: ReadonlyArray<StudyAttributeRow>;
    deterministicHypotheses: ReadonlyArray<ModeratorHypothesis>;
    modelId: string;
    signal: AbortSignal;
  }) => Promise<Array<{ id: string; statement: string; testabilitySuggestion: string }> | null>;
  isProviderConfiguredFn?: (modelId: string) => boolean;
}

export interface AnalyzeStudyDisagreementParams {
  session: CouncilSession | null;
  sessionId: string;
  claimText: string;
  evidenceIds?: string[];
  studiesOverride?: StudyAttributeRow[];
  modelId?: string;
  bypassCache?: boolean;
  offlineOnly?: boolean;
  signal?: AbortSignal;
}

// ── Normalization & Parsing Helpers ─────────────────────────────────────────

const EMPTY_CATEGORY_TOKENS = new Set([
  '',
  '-',
  '--',
  '—',
  'n/a',
  'na',
  'none',
  'null',
  'unknown',
  'not reported',
  'not specified',
  'unspecified',
  'unclear',
]);

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new FeatureAbortError('Disagreement analysis aborted by caller.');
  }
}

export function normalizeCategoryValue(raw: string | null | undefined): string {
  if (!raw) return '';
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[.,;:]+$/g, '')
    .replace(/\s+/g, ' ');
  if (EMPTY_CATEGORY_TOKENS.has(cleaned)) return '';
  return cleaned;
}

function formatNumericValue(value: number, factor: 'year' | 'sample' | 'followup'): string {
  if (factor === 'year') return String(Math.round(value));
  if (factor === 'sample') return `n=${Math.round(value).toLocaleString('en-US')}`;
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} months`;
}

export function parseYearFromText(text: string): number | null {
  const match = text.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return parsed >= 1800 && parsed <= 2100 ? parsed : null;
}

export function parseSampleSizeFromText(text: string): number | null {
  if (!text) return null;
  const patterns: RegExp[] = [
    /\b(?:n|sample\s*size)\s*[=:]\s*([0-9][0-9,]{0,9})\b/i,
    /\b([0-9][0-9,]{1,8})\s+(?:participants?|patients?|subjects?|adults?|individuals?|students?|trials?|schools?|hospitals?|sites?|samples?|cells?|mice|rats|cohorts?)\b/i,
    /^\s*([0-9][0-9,]{1,8})\s*$/,
  ];
  for (const re of patterns) {
    const match = text.match(re);
    if (match?.[1]) {
      const n = Number.parseInt(match[1].replace(/,/g, ''), 10);
      if (Number.isFinite(n) && n >= 1 && n <= 100_000_000) {
        return n;
      }
    }
  }
  return null;
}

export function parseFollowUpMonthsFromText(text: string): number | null {
  if (!text) return null;
  const cleaned = text.trim();
  if (!cleaned) return null;

  const yearMatch = cleaned.match(
    /\b(\d+(?:\.\d+)?)\s*(?:-|\s)?(?:years?|yrs?|yr)\b(?:\s*(?:follow[- ]?up|horizon|duration|later|post))?/i,
  );
  if (yearMatch?.[1]) {
    const num = Number.parseFloat(yearMatch[1]);
    if (Number.isFinite(num) && num >= 0 && num <= 100) {
      return Math.round(num * 12 * 10) / 10;
    }
  }

  const monthMatch = cleaned.match(/\b(\d+(?:\.\d+)?)\s*(?:-|\s)?(?:months?|mos?|mo)\b/i);
  if (monthMatch?.[1]) {
    const num = Number.parseFloat(monthMatch[1]);
    if (Number.isFinite(num) && num >= 0 && num <= 1200) {
      return Math.round(num * 10) / 10;
    }
  }

  const weekMatch = cleaned.match(/\b(\d+(?:\.\d+)?)\s*(?:-|\s)?(?:weeks?|wks?|wk)\b/i);
  if (weekMatch?.[1]) {
    const num = Number.parseFloat(weekMatch[1]);
    if (Number.isFinite(num) && num >= 0 && num <= 5200) {
      return Math.round((num / 4.345) * 10) / 10;
    }
  }

  const dayMatch = cleaned.match(/\b(\d+(?:\.\d+)?)\s*(?:-|\s)?(?:days?)\b/i);
  if (dayMatch?.[1]) {
    const num = Number.parseFloat(dayMatch[1]);
    if (Number.isFinite(num) && num >= 0 && num <= 36500) {
      return Math.round((num / 30.4375) * 10) / 10;
    }
  }

  const bareNumber = cleaned.match(/^\s*(\d+(?:\.\d+)?)\s*$/);
  if (bareNumber?.[1]) {
    const num = Number.parseFloat(bareNumber[1]);
    if (Number.isFinite(num) && num >= 0 && num <= 1200) {
      return Math.round(num * 10) / 10;
    }
  }

  return null;
}

export function inferStudyDirectionFromText(text: string): StudyDirection {
  const lower = text.toLowerCase();
  const hasNegative =
    /\b(adverse|harmful|worsened|decreased|reduced efficacy|negative effect|opposite effect|counterproductive|impaired|contradict(?:s|ed|ing)?|inferior|detrimental)\b/i.test(
      lower,
    );
  const hasNull =
    /\b(no significant|no effect|null effect|null result|did not differ|no difference|not statistically significant|no association|failed to replicate|inconclusive|p\s*>\s*0\.05|p\s*=\s*0\.[1-9]\d*|zero effect|no benefit|no improvement)\b/i.test(
      lower,
    );
  const hasPositive =
    /\b(significant(?:ly)?\s+(?:improv[a-z]*|increas[a-z]*|reduc(?:ed\s+(?:risk|mortality|error|cost|symptoms))|benefit|higher|better|positive)|positive effect|outperformed|effective|supported|beneficial|robust\s+gain|p\s*<\s*0\.0[0-5]\d*)\b/i.test(
      lower,
    );
  const hasMixed =
    /\b(mixed|heterogeneous|subgroup[- ]dependent|only in|moderated by|partially supported|inconsistent|divergent)\b/i.test(
      lower,
    );

  if (hasMixed || (hasPositive && (hasNull || hasNegative))) return 'mixed';
  if (hasNull) return 'null';
  if (hasNegative) return 'negative';
  if (hasPositive) return 'positive';
  return 'mixed';
}

function inferDesignFromText(text: string): string {
  const lower = text.toLowerCase();
  if (/\b(double[- ]blind|randomized controlled|randomised controlled|\brct\b|randomized trial)\b/i.test(lower)) {
    return 'RCT';
  }
  if (/\b(meta-analysis|systematic review)\b/i.test(lower)) {
    return 'Meta-analysis';
  }
  if (/\b(prospective cohort|longitudinal cohort|cohort study)\b/i.test(lower)) {
    return 'Prospective Cohort';
  }
  if (/\b(retrospective|case[- ]control)\b/i.test(lower)) {
    return 'Retrospective / Case-Control';
  }
  if (/\b(observational|cross[- ]sectional|survey)\b/i.test(lower)) {
    return 'Observational';
  }
  if (/\b(quasi[- ]experimental|difference[- ]in[- ]differences|natural experiment)\b/i.test(lower)) {
    return 'Quasi-Experimental';
  }
  if (/\b(simulation|in silico|benchmark|ablation|synthetic)\b/i.test(lower)) {
    return 'Benchmark / Simulation';
  }
  if (/\b(in vitro|animal|preclinical|murine)\b/i.test(lower)) {
    return 'Preclinical / Lab';
  }
  return 'Not reported';
}

function inferDoseFromText(text: string): string {
  const doseMatch = text.match(
    /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|iu|%|hrs?|hours?\/week|sessions?\/week|days?\/week|params?|parameters?|tokens?)(?:\s*(?:daily|weekly|per day|per week|bid|qd))?)\b/i,
  );
  if (doseMatch?.[1]) return doseMatch[1].trim();
  const intensityMatch = text.match(/\b(high[- ]dose|low[- ]dose|standard[- ]dose|intensive|brief|placebo[- ]controlled|multimodal)\b/i);
  if (intensityMatch?.[1]) return intensityMatch[1].trim();
  return 'Not reported';
}

function inferMeasureFromText(text: string): string {
  const measurePatterns: RegExp[] = [
    /\b(self[- ]report(?:ed)?(?:\s+scale|\s+survey|\s+questionnaire)?|biomarker|actigraphy|polysomnography|fMRI|EEG|HbA1c|LDL|BMI|PHQ-9|GAD-7|MMSE|mortality|hospitalization|readmission|F1\s*score|AUROC|AUC|accuracy|perplexity|BLEU|MMLU|GSM8K|latency|throughput|LCOE|cycle\s*life|coulombic\s*efficiency)\b/i,
    /\bmeasured\s+(?:by|via|using)\s+([a-z0-9\- ]{3,48})/i,
  ];
  for (const re of measurePatterns) {
    const match = text.match(re);
    const val = (match?.[1] ?? match?.[0] ?? '').trim();
    if (val) return val.replace(/[.,;]+$/, '');
  }
  return 'Not reported';
}

function inferPopulationFromText(text: string): string {
  const match = text.match(
    /\b(healthy adults?|older adults?|elderly|pediatric|adolescents?|college students?|outpatients?|inpatients?|hospitalized patients?|ICU patients?|primary care|general population|clinical sample|community sample|enterprise teams?|open[- ]source models?|commercial cells?)\b/i,
  );
  if (match?.[1]) return match[1].trim();
  return 'Not reported';
}

// ── Pure Statistical & Deterministic Moderator Separation Engine ────────────

/**
 * Computes multi-class Gini impurity: 1 - sum(p_c^2).
 * Returns 0 for pure sets (all one direction) and up to 0.75 for 4 uniform directions.
 */
export function computeGiniImpurity(directions: ReadonlyArray<StudyDirection>): number {
  const total = directions.length;
  if (total === 0) return 0;
  const counts: Record<StudyDirection, number> = {
    positive: 0,
    null: 0,
    negative: 0,
    mixed: 0,
  };
  for (const d of directions) {
    counts[d] += 1;
  }
  let sumSq = 0;
  for (const d of ['positive', 'null', 'negative', 'mixed'] as const) {
    if (counts[d] > 0) {
      const p = counts[d] / total;
      sumSq += p * p;
    }
  }
  return clamp01(1 - sumSq);
}

interface ContrastSpec {
  id: string;
  targetLabel: string;
  contrastLabel: string;
  targetDirection: StudyDirection;
  isTarget: (d: StudyDirection) => boolean;
  isContrast: (d: StudyDirection) => boolean;
}

const CONTRAST_SPECS: ReadonlyArray<ContrastSpec> = [
  {
    id: 'null_vs_positive',
    targetLabel: 'null',
    contrastLabel: 'positive',
    targetDirection: 'null',
    isTarget: (d) => d === 'null',
    isContrast: (d) => d === 'positive',
  },
  {
    id: 'negative_vs_positive',
    targetLabel: 'negative',
    contrastLabel: 'positive',
    targetDirection: 'negative',
    isTarget: (d) => d === 'negative',
    isContrast: (d) => d === 'positive',
  },
  {
    id: 'nonpositive_vs_positive',
    targetLabel: 'null/negative',
    contrastLabel: 'positive',
    targetDirection: 'null',
    isTarget: (d) => d === 'null' || d === 'negative',
    isContrast: (d) => d === 'positive',
  },
  {
    id: 'negative_vs_null',
    targetLabel: 'negative',
    contrastLabel: 'null',
    targetDirection: 'negative',
    isTarget: (d) => d === 'negative',
    isContrast: (d) => d === 'null',
  },
  {
    id: 'mixed_vs_positive',
    targetLabel: 'mixed',
    contrastLabel: 'positive',
    targetDirection: 'mixed',
    isTarget: (d) => d === 'mixed',
    isContrast: (d) => d === 'positive',
  },
];

interface PartitionEvaluation {
  separationScore: number;
  purityScore: number;
  giniGain: number;
  targetLabel: string;
  contrastLabel: string;
  targetDirection: StudyDirection;
  inGroupTargetCount: number;
  totalTargetCount: number;
  inGroupContrastCount: number;
  totalContrastCount: number;
  supportingDocIds: string[];
  contradictingDocIds: string[];
  ratioLabel: string;
}

function evaluateBinaryPartition(
  inGroup: ReadonlyArray<StudyAttributeRow>,
  outGroup: ReadonlyArray<StudyAttributeRow>,
): PartitionEvaluation | null {
  if (inGroup.length === 0 || outGroup.length === 0) return null;

  const all = [...inGroup, ...outGroup];
  const parentGini = computeGiniImpurity(all.map((s) => s.direction));
  if (parentGini <= 0) return null;

  const leftGini = computeGiniImpurity(inGroup.map((s) => s.direction));
  const rightGini = computeGiniImpurity(outGroup.map((s) => s.direction));
  const weightedGini = (inGroup.length / all.length) * leftGini + (outGroup.length / all.length) * rightGini;
  const giniGain = clamp01((parentGini - weightedGini) / parentGini);

  let best: PartitionEvaluation | null = null;

  for (const spec of CONTRAST_SPECS) {
    const totalTarget = all.filter((s) => spec.isTarget(s.direction));
    const totalContrast = all.filter((s) => spec.isContrast(s.direction));
    if (totalTarget.length === 0 || totalContrast.length === 0) continue;

    // Avoid trivial single-study contrast unless total dataset is small (3-4 studies)
    if (all.length >= 6 && (totalTarget.length < 2 || totalContrast.length < 2)) continue;

    const inTarget = inGroup.filter((s) => spec.isTarget(s.direction));
    const inContrast = inGroup.filter((s) => spec.isContrast(s.direction));
    const outTarget = outGroup.filter((s) => spec.isTarget(s.direction));
    const outContrast = outGroup.filter((s) => spec.isContrast(s.direction));

    const tpr = inTarget.length / totalTarget.length;
    const fpr = inContrast.length / totalContrast.length;
    const purity = tpr - fpr;
    if (purity <= 0.05) continue;

    const purityScore = clamp01(purity);
    // Combine Fisher-style directional purity with multi-class Gini gain.
    // A perfect 100% separation gives purity=1.0 and giniGain=1.0 -> separationScore=1.0.
    // For tiny n=2 or n=3 samples, dampen slightly unless separation is completely pure.
    const rawScore = 0.6 * purityScore + 0.4 * giniGain;
    const sampleScale =
      all.length >= 4 || (purityScore >= 0.999 && totalTarget.length >= 1 && totalContrast.length >= 1)
        ? 1
        : 0.85;
    // Slight preference for specific contrast (null_vs_positive) over broader union on exact ties
    const specificityTieBreak = spec.id === 'nonpositive_vs_positive' ? -0.0001 : 0;
    const separationScore = round4(clamp01(rawScore * sampleScale));

    // Supporting docs: target studies inside the predicted group + contrast studies outside it
    const supportingDocIds = [
      ...inTarget.map((s) => s.docId),
      ...outContrast.map((s) => s.docId),
    ];
    // Contradicting docs: contrast studies inside the predicted group + target studies missed outside it
    const contradictingDocIds = [
      ...inContrast.map((s) => s.docId),
      ...outTarget.map((s) => s.docId),
    ];

    const ratioLabel = `${inTarget.length}/${totalTarget.length} ${spec.targetLabel} vs ${inContrast.length}/${totalContrast.length} ${spec.contrastLabel}`;

    const candidate: PartitionEvaluation = {
      separationScore,
      purityScore: round4(purityScore),
      giniGain: round4(giniGain),
      targetLabel: spec.targetLabel,
      contrastLabel: spec.contrastLabel,
      targetDirection: spec.targetDirection,
      inGroupTargetCount: inTarget.length,
      totalTargetCount: totalTarget.length,
      inGroupContrastCount: inContrast.length,
      totalContrastCount: totalContrast.length,
      supportingDocIds,
      contradictingDocIds,
      ratioLabel,
    };

    const bestKey = best
      ? best.separationScore + (best.targetLabel === 'null/negative' ? -0.0001 : 0)
      : -1;
    const candKey = candidate.separationScore + specificityTieBreak;
    if (
      !best ||
      candKey > bestKey ||
      (Math.abs(candKey - bestKey) < 1e-6 &&
        candidate.totalTargetCount + candidate.totalContrastCount >
          best.totalTargetCount + best.totalContrastCount)
    ) {
      best = candidate;
    }
  }

  return best;
}

export interface NumericSplitResult {
  factor: 'year' | 'sample' | 'followup';
  operator: '>' | '<=';
  threshold: number;
  nonNullCount: number;
  totalStudyCount: number;
  evaluation: PartitionEvaluation;
  hypothesis: ModeratorHypothesis;
}

function getNumericFieldValue(
  study: StudyAttributeRow,
  factor: 'year' | 'sample' | 'followup',
): number | null {
  if (factor === 'year') return study.year;
  if (factor === 'sample') return study.sampleSize;
  return study.followUpMonths;
}

function buildNumericTestabilitySuggestion(
  factor: 'year' | 'sample' | 'followup',
  operator: '>' | '<=',
  threshold: number,
  targetLabel: string,
): string {
  const formatted = formatNumericValue(threshold, factor);
  if (factor === 'followup') {
    return `Run a subgroup meta-regression stratifying studies at follow-up ${operator} ${formatted} and test for effect decay over time via a time-by-treatment interaction.`;
  }
  if (factor === 'sample') {
    return `Conduct a small-study / Egger funnel sensitivity check stratifying cohorts at ${operator} ${formatted} to test whether ${targetLabel} results reflect statistical power or publication bias.`;
  }
  return `Perform a cumulative meta-analysis ordered by publication year (splitting at ${operator} ${formatted}) to test whether secular protocol changes or diagnostic drift account for ${targetLabel} outcomes.`;
}

function buildNumericStatement(
  factor: 'year' | 'sample' | 'followup',
  operator: '>' | '<=',
  threshold: number,
  ev: PartitionEvaluation,
): string {
  const formatted = formatNumericValue(threshold, factor);
  const allTarget = ev.inGroupTargetCount === ev.totalTargetCount;
  const quantifier = allTarget
    ? `All ${ev.totalTargetCount} ${ev.targetLabel} ${ev.totalTargetCount === 1 ? 'study' : 'studies'}`
    : `${ev.inGroupTargetCount} of ${ev.totalTargetCount} ${ev.targetLabel} studies`;

  if (factor === 'followup') {
    const phrase = operator === '>' ? `measured outcomes after ${formatted}` : `measured outcomes within ${formatted}`;
    return `${quantifier} ${phrase} (${ev.ratioLabel}), suggesting follow-up horizon may moderate observed effects.`;
  }
  if (factor === 'sample') {
    const phrase = operator === '>' ? `enrolled larger samples (${operator} ${formatted})` : `enrolled smaller samples (${operator} ${formatted})`;
    return `${quantifier} ${phrase} (${ev.ratioLabel}), suggesting sample size or statistical power may separate conflicting findings.`;
  }
  const phrase = operator === '>' ? `were published after ${formatted}` : `were published in or before ${formatted}`;
  return `${quantifier} ${phrase} (${ev.ratioLabel}), suggesting temporal or methodological drift across publication years.`;
}

/**
 * Pure deterministic numeric splitter for `year`, `sample`, and `followup`.
 * Evaluates candidate thresholds separating conflicting directions via Gini impurity
 * reduction and Fisher-style directional purity, cleanly ignoring missing/null rows.
 */
export function findBestNumericModeratorSplit(
  studies: ReadonlyArray<StudyAttributeRow>,
  factor: 'year' | 'sample' | 'followup',
): NumericSplitResult | null {
  const valid = studies.filter((s) => {
    const val = getNumericFieldValue(s, factor);
    return typeof val === 'number' && Number.isFinite(val);
  });

  if (valid.length < 3) return null;
  if (computeGiniImpurity(valid.map((s) => s.direction)) <= 0) return null;

  const uniqueValues = Array.from(
    new Set(valid.map((s) => getNumericFieldValue(s, factor) as number)),
  ).sort((a, b) => a - b);

  if (uniqueValues.length < 2) return null;

  // Candidate thresholds: every observed value v[i] (for i < len - 1) so splits read cleanly
  // (e.g., "> 12 months" instead of "> 15 months" when positive ends at 12 and null begins at 18).
  const candidates: number[] = [];
  for (let i = 0; i < uniqueValues.length - 1; i += 1) {
    candidates.push(uniqueValues[i]);
  }

  let best: {
    operator: '>' | '<=';
    threshold: number;
    evaluation: PartitionEvaluation;
  } | null = null;

  for (const threshold of candidates) {
    const above = valid.filter((s) => (getNumericFieldValue(s, factor) as number) > threshold);
    const atOrBelow = valid.filter((s) => (getNumericFieldValue(s, factor) as number) <= threshold);
    if (above.length === 0 || atOrBelow.length === 0) continue;

    for (const [operator, inGroup, outGroup] of [
      ['>' as const, above, atOrBelow],
      ['<=' as const, atOrBelow, above],
    ] as const) {
      const evaluation = evaluateBinaryPartition(inGroup, outGroup);
      if (!evaluation) continue;
      if (evaluation.separationScore < MIN_SEPARATION_SCORE) continue;

      if (
        !best ||
        evaluation.separationScore > best.evaluation.separationScore + 1e-6 ||
        (Math.abs(evaluation.separationScore - best.evaluation.separationScore) <= 1e-6 &&
          evaluation.purityScore > best.evaluation.purityScore + 1e-6)
      ) {
        best = { operator, threshold, evaluation };
      }
    }
  }

  if (!best) return null;

  const splitRule = `${MODERATOR_FACTOR_META[factor].shortLabel} ${best.operator} ${formatNumericValue(best.threshold, factor)}`;
  const hypothesisId = `mod-${factor}-${computeStableHash([factor, best.operator, best.threshold, best.evaluation.targetLabel]).slice(0, 8)}`;

  const hypothesis: ModeratorHypothesis = {
    id: hypothesisId,
    factor,
    statement: buildNumericStatement(factor, best.operator, best.threshold, best.evaluation),
    separationScore: best.evaluation.separationScore,
    supportingDocIds: best.evaluation.supportingDocIds,
    contradictingDocIds: best.evaluation.contradictingDocIds,
    badge: 'HYPOTHESIS_TO_TEST',
    testabilitySuggestion: buildNumericTestabilitySuggestion(
      factor,
      best.operator,
      best.threshold,
      best.evaluation.targetLabel,
    ),
    splitRule,
    ratioLabel: best.evaluation.ratioLabel,
    purityScore: best.evaluation.purityScore,
    giniGain: best.evaluation.giniGain,
    targetDirection: best.evaluation.targetDirection,
  };

  return {
    factor,
    operator: best.operator,
    threshold: best.threshold,
    nonNullCount: valid.length,
    totalStudyCount: studies.length,
    evaluation: best.evaluation,
    hypothesis,
  };
}

export interface CategoricalSplitResult {
  factor: 'design' | 'measure' | 'dose';
  categoryLabel: string;
  normalizedCategory: string;
  nonNullCount: number;
  totalStudyCount: number;
  evaluation: PartitionEvaluation;
  hypothesis: ModeratorHypothesis;
}

function getCategoricalFieldValue(
  study: StudyAttributeRow,
  factor: 'design' | 'measure' | 'dose',
): string {
  if (factor === 'design') return study.design;
  if (factor === 'measure') return study.measure;
  return study.doseOrIntervention;
}

function buildCategoricalTestabilitySuggestion(
  factor: 'design' | 'measure' | 'dose',
  categoryLabel: string,
  targetLabel: string,
): string {
  if (factor === 'design') {
    return `Conduct a sensitivity analysis excluding "${categoryLabel}" studies (or stratifying by study design) to verify whether ${targetLabel} results persist under randomized controls.`;
  }
  if (factor === 'measure') {
    return `Test measurement invariance by stratifying analyses on "${categoryLabel}" vs objective/alternative endpoints to evaluate whether instrument sensitivity drives ${targetLabel} outcomes.`;
  }
  return `Fit a dose-response or intervention-intensity subgroup model comparing "${categoryLabel}" against alternative regimens to test whether exposure thresholds explain ${targetLabel} outcomes.`;
}

function buildCategoricalStatement(
  factor: 'design' | 'measure' | 'dose',
  categoryLabel: string,
  ev: PartitionEvaluation,
): string {
  const allTarget = ev.inGroupTargetCount === ev.totalTargetCount;
  const quantifier = allTarget
    ? `All ${ev.totalTargetCount} ${ev.targetLabel} ${ev.totalTargetCount === 1 ? 'study' : 'studies'}`
    : `${ev.inGroupTargetCount} of ${ev.totalTargetCount} ${ev.targetLabel} studies`;

  if (factor === 'design') {
    return `${quantifier} used a "${categoryLabel}" study design (${ev.ratioLabel}), suggesting methodological design may account for the divergence.`;
  }
  if (factor === 'measure') {
    return `${quantifier} relied on "${categoryLabel}" as the outcome measure (${ev.ratioLabel}), suggesting endpoint operationalization may moderate the findings.`;
  }
  return `${quantifier} used "${categoryLabel}" as the dose/intervention (${ev.ratioLabel}), suggesting intervention intensity or protocol differences may explain the conflict.`;
}

/**
 * Pure deterministic categorical splitter for `design`, `measure`, and `dose`.
 * Computes contingency purity & Gini impurity reduction across normalized categories,
 * cleanly ignoring missing/unspecified entries.
 */
export function findBestCategoricalModeratorSplit(
  studies: ReadonlyArray<StudyAttributeRow>,
  factor: 'design' | 'measure' | 'dose',
): CategoricalSplitResult | null {
  const normalizedRows = studies
    .map((study) => {
      const raw = getCategoricalFieldValue(study, factor).trim();
      const norm = normalizeCategoryValue(raw);
      return { study, raw, norm };
    })
    .filter((entry) => entry.norm.length > 0);

  if (normalizedRows.length < 3) return null;
  if (computeGiniImpurity(normalizedRows.map((r) => r.study.direction)) <= 0) return null;

  const groups = new Map<string, { displayLabel: string; rows: StudyAttributeRow[] }>();
  for (const item of normalizedRows) {
    const existing = groups.get(item.norm);
    if (existing) {
      existing.rows.push(item.study);
    } else {
      groups.set(item.norm, { displayLabel: item.raw, rows: [item.study] });
    }
  }

  if (groups.size < 2) return null;

  const allValidStudies = normalizedRows.map((r) => r.study);
  let best: {
    normKey: string;
    displayLabel: string;
    evaluation: PartitionEvaluation;
  } | null = null;

  for (const [normKey, group] of groups.entries()) {
    const inGroup = group.rows;
    const inDocIds = new Set(inGroup.map((s) => s.docId));
    const outGroup = allValidStudies.filter((s) => !inDocIds.has(s.docId));
    if (inGroup.length === 0 || outGroup.length === 0) continue;

    const evaluation = evaluateBinaryPartition(inGroup, outGroup);
    if (!evaluation) continue;
    if (evaluation.separationScore < MIN_SEPARATION_SCORE) continue;

    if (
      !best ||
      evaluation.separationScore > best.evaluation.separationScore + 1e-6 ||
      (Math.abs(evaluation.separationScore - best.evaluation.separationScore) <= 1e-6 &&
        inGroup.length > (groups.get(best.normKey)?.rows.length ?? 0))
    ) {
      best = { normKey, displayLabel: group.displayLabel, evaluation };
    }
  }

  if (!best) return null;

  const splitRule = `${MODERATOR_FACTOR_META[factor].shortLabel} = "${best.displayLabel}"`;
  const hypothesisId = `mod-${factor}-${computeStableHash([factor, best.normKey, best.evaluation.targetLabel]).slice(0, 8)}`;

  const hypothesis: ModeratorHypothesis = {
    id: hypothesisId,
    factor,
    statement: buildCategoricalStatement(factor, best.displayLabel, best.evaluation),
    separationScore: best.evaluation.separationScore,
    supportingDocIds: best.evaluation.supportingDocIds,
    contradictingDocIds: best.evaluation.contradictingDocIds,
    badge: 'HYPOTHESIS_TO_TEST',
    testabilitySuggestion: buildCategoricalTestabilitySuggestion(
      factor,
      best.displayLabel,
      best.evaluation.targetLabel,
    ),
    splitRule,
    ratioLabel: best.evaluation.ratioLabel,
    purityScore: best.evaluation.purityScore,
    giniGain: best.evaluation.giniGain,
    targetDirection: best.evaluation.targetDirection,
  };

  return {
    factor,
    categoryLabel: best.displayLabel,
    normalizedCategory: best.normKey,
    nonNullCount: allValidStudies.length,
    totalStudyCount: studies.length,
    evaluation: best.evaluation,
    hypothesis,
  };
}

/**
 * Runs all 6 deterministic numeric & categorical moderator splitters in < 5 ms
 * with ZERO LLM calls. Returns candidate moderator hypotheses sorted by descending
 * separationScore, strictly badged `HYPOTHESIS_TO_TEST`.
 */
export function runDeterministicModeratorSeparators(
  studies: ReadonlyArray<StudyAttributeRow>,
): ModeratorHypothesis[] {
  if (studies.length < 2) return [];
  if (computeGiniImpurity(studies.map((s) => s.direction)) <= 0) return [];

  const hypotheses: ModeratorHypothesis[] = [];

  for (const numericFactor of ['followup', 'sample', 'year'] as const) {
    const res = findBestNumericModeratorSplit(studies, numericFactor);
    if (res) hypotheses.push(res.hypothesis);
  }

  for (const catFactor of ['design', 'measure', 'dose'] as const) {
    const res = findBestCategoricalModeratorSplit(studies, catFactor);
    if (res) hypotheses.push(res.hypothesis);
  }

  hypotheses.sort((a, b) => {
    const scoreDiff = b.separationScore - a.separationScore;
    if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
    const purityDiff = (b.purityScore ?? 0) - (a.purityScore ?? 0);
    if (Math.abs(purityDiff) > 1e-6) return purityDiff;
    return b.supportingDocIds.length - a.supportingDocIds.length;
  });

  return hypotheses;
}

// ── Step A: Matrix Reuse + Evidence Attribute Extraction ────────────────────

interface MatrixColumnRoleMap {
  sample?: string;
  dose?: string;
  measure?: string;
  design?: string;
  year?: string;
  followup?: string;
  direction?: string;
  population?: string;
  effect?: string;
}

function mapMatrixColumnsToModeratorFields(
  columns: ReadonlyArray<ExtractionMatrixColumn>,
): MatrixColumnRoleMap {
  const map: MatrixColumnRoleMap = {};
  for (const col of columns) {
    const key = `${col.id} ${col.label} ${col.description}`.toLowerCase();
    if (!map.sample && /\b(sample|cohort size|participants|patients|n\b|subjects)\b/.test(key)) {
      map.sample = col.id;
    } else if (!map.followup && /\b(follow[- ]?up|duration|horizon|months|length)\b/.test(key)) {
      map.followup = col.id;
    } else if (!map.dose && /\b(dose|dosage|intervention|exposure|protocol|regimen|treatment)\b/.test(key)) {
      map.dose = col.id;
    } else if (!map.measure && /\b(measure|outcome|endpoint|metric|scale|assay|instrument)\b/.test(key)) {
      map.measure = col.id;
    } else if (!map.design && /\b(design|method|study type|methodology|trial|rct)\b/.test(key)) {
      map.design = col.id;
    } else if (!map.year && /\b(year|published|date)\b/.test(key)) {
      map.year = col.id;
    } else if (!map.population && /\b(population|setting|demographics|group)\b/.test(key)) {
      map.population = col.id;
    } else if (!map.direction && /\b(direction|verdict|finding|result|effect|conclusion)\b/.test(key)) {
      map.direction = col.id;
    } else if (!map.effect && /\b(effect|finding|key finding|main result|summary|size)\b/.test(key)) {
      map.effect = col.id;
    }
  }
  return map;
}

function getUsableCell(
  cells: Record<string, ExtractionMatrixCell> | undefined,
  colId: string | undefined,
): ExtractionMatrixCell | null {
  if (!cells || !colId) return null;
  const cell = cells[colId];
  if (!cell || cell.confidence === 'not_reported') return null;
  if (!normalizeCategoryValue(cell.value)) return null;
  return cell;
}

function buildCitationLabel(ev: EvidenceRecord): string {
  const firstAuthor = ev.authors?.[0]?.trim();
  const year =
    ev.publicationYear ??
    (ev.publishedDate ? parseYearFromText(ev.publishedDate) : null);
  if (firstAuthor) {
    const surname = firstAuthor.includes(',')
      ? firstAuthor.split(',')[0].trim()
      : firstAuthor.split(/\s+/).slice(-1)[0] || firstAuthor;
    const etAl = (ev.authors?.length ?? 0) > 1 ? ' et al.' : '';
    return year ? `${surname}${etAl} (${year})` : `${surname}${etAl}`;
  }
  const shortTitle = ev.title.trim().slice(0, 46);
  return year ? `${shortTitle}${ev.title.length > 46 ? '…' : ''} (${year})` : shortTitle || ev.id;
}

function extractFirstQuote(ev: EvidenceRecord, fallbackCellQuote?: string): string {
  if (fallbackCellQuote && fallbackCellQuote.trim().length >= 12) {
    return fallbackCellQuote.trim().slice(0, 600);
  }
  const source = (ev.fullTextExcerpt || ev.rawSnippet || ev.title || '').trim();
  const sentences = source.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length >= 15);
  return (sentences[0] ?? source).slice(0, 500);
}

function resolveDocPageFromLibrary(ev: EvidenceRecord, quote: string): { docId: string; page?: number } {
  const docId = ev.vaultDocId?.trim() || ev.id;
  if (typeof ev.vaultPageNumber === 'number' && ev.vaultPageNumber >= 1) {
    return { docId, page: ev.vaultPageNumber };
  }
  if (!ev.vaultDocId) {
    return { docId };
  }
  try {
    const detail = getLibraryDocumentDetail(ev.vaultDocId);
    if (!detail) return { docId };
    const needle = quote.trim().toLowerCase().slice(0, 48);
    if (needle.length >= 12) {
      const matchedChunk = detail.chunks.find((c) => c.text.toLowerCase().includes(needle));
      const matchedPage = matchedChunk?.pageNumber ?? matchedChunk?.page;
      if (typeof matchedPage === 'number' && matchedPage >= 1) {
        return { docId, page: matchedPage };
      }
    }
    const firstChunkPage = detail.chunks[0]?.pageNumber ?? detail.chunks[0]?.page;
    return {
      docId,
      ...(typeof firstChunkPage === 'number' && firstChunkPage >= 1 ? { page: firstChunkPage } : {}),
    };
  } catch {
    return { docId };
  }
}

function tokenizeClaimKeywords(claimText: string): string[] {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'been', 'were',
    'are', 'was', 'does', 'into', 'than', 'more', 'less', 'also', 'such', 'study',
    'studies', 'effect', 'effects', 'claim', 'show', 'shows', 'found', 'between',
  ]);
  return claimText
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stop.has(w));
}

function selectRelevantEvidenceForClaim(
  session: CouncilSession | null,
  claimText: string,
  explicitEvidenceIds?: string[],
): EvidenceRecord[] {
  if (!session || !Array.isArray(session.evidence) || session.evidence.length === 0) {
    return [];
  }

  if (explicitEvidenceIds && explicitEvidenceIds.length > 0) {
    const allowed = new Set(explicitEvidenceIds);
    const exact = session.evidence.filter(
      (ev) => allowed.has(ev.id) || (ev.vaultDocId ? allowed.has(ev.vaultDocId) : false),
    );
    if (exact.length > 0) return exact.slice(0, MAX_STUDIES_ANALYZED);
  }

  // Prefer evidence directly linked to a matching citation check if present
  const normalizedClaim = claimText.trim().toLowerCase();
  const auditMatchedIds = new Set<string>();
  for (const item of session.citations ?? []) {
    const itemClaim = item.claimText.trim().toLowerCase();
    if (
      itemClaim === normalizedClaim ||
      itemClaim.includes(normalizedClaim.slice(0, 48)) ||
      normalizedClaim.includes(itemClaim.slice(0, 48))
    ) {
      if (item.evidenceId) auditMatchedIds.add(item.evidenceId);
      for (const cid of item.contradictingEvidenceIds ?? []) {
        auditMatchedIds.add(cid);
      }
    }
  }

  const keywords = tokenizeClaimKeywords(claimText);
  const scored = session.evidence.map((ev) => {
    const blob = `${ev.title} ${ev.rawSnippet} ${ev.fullTextExcerpt ?? ''}`.toLowerCase();
    let score = auditMatchedIds.has(ev.id) ? 10 : 0;
    for (const kw of keywords) {
      if (blob.includes(kw)) score += 1;
    }
    return { ev, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const matched = scored.filter((s) => s.score > 0).map((s) => s.ev);
  if (matched.length >= 3) {
    return matched.slice(0, MAX_STUDIES_ANALYZED);
  }
  return session.evidence.slice(0, MAX_STUDIES_ANALYZED);
}

function extractSingleStudyFromMatrixAndEvidence(params: {
  ev: EvidenceRecord;
  matrix: EvidenceExtractionMatrix | undefined;
  colMap: MatrixColumnRoleMap;
  auditVerdictMap: Map<string, string>;
}): { row: StudyAttributeRow; reusedCells: number; missingCoreCount: number; sourceText: string } {
  const { ev, matrix, colMap, auditVerdictMap } = params;
  const matrixRow = matrix?.rows.find((r) => r.evidenceId === ev.id);
  const cells = matrixRow?.cells;

  let reusedCells = 0;
  let cellQuote: string | undefined;
  let cellPage: number | undefined;

  const pullCell = (colId: string | undefined): string => {
    const cell = getUsableCell(cells, colId);
    if (!cell) return '';
    reusedCells += 1;
    if (!cellQuote && cell.quote) cellQuote = cell.quote;
    if (!cellPage && typeof cell.sourcePage === 'number' && cell.sourcePage >= 1) {
      cellPage = cell.sourcePage;
    }
    return cell.value.trim();
  };

  const sampleStr = pullCell(colMap.sample);
  const doseStr = pullCell(colMap.dose);
  const measureStr = pullCell(colMap.measure);
  const designStr = pullCell(colMap.design);
  const yearStr = pullCell(colMap.year);
  const followupStr = pullCell(colMap.followup);
  const populationStr = pullCell(colMap.population);
  const directionStr = pullCell(colMap.direction);
  const effectStr = pullCell(colMap.effect);

  const sourceText = `${ev.title}. ${ev.rawSnippet || ''} ${(ev.fullTextExcerpt || '').slice(0, 1800)}`.trim();

  const year =
    (yearStr ? parseYearFromText(yearStr) : null) ??
    ev.publicationYear ??
    (ev.publishedDate ? parseYearFromText(ev.publishedDate) : null) ??
    parseYearFromText(sourceText);

  const sampleSize =
    (sampleStr ? parseSampleSizeFromText(sampleStr) : null) ??
    parseSampleSizeFromText(sourceText);

  const followUpMonths =
    (followupStr ? parseFollowUpMonthsFromText(followupStr) : null) ??
    parseFollowUpMonthsFromText(sourceText);

  const design = designStr || inferDesignFromText(sourceText);
  const doseOrIntervention = doseStr || inferDoseFromText(sourceText);
  const measure = measureStr || inferMeasureFromText(sourceText);
  const population = populationStr || inferPopulationFromText(sourceText);

  const auditVerdict = auditVerdictMap.get(ev.id);
  let direction: StudyDirection;
  if (directionStr) {
    direction = inferStudyDirectionFromText(directionStr);
  } else if (auditVerdict === 'contradicted') {
    direction = inferStudyDirectionFromText(sourceText) === 'null' ? 'null' : 'negative';
  } else {
    direction = inferStudyDirectionFromText(`${effectStr} ${sourceText}`);
  }

  const effectSummary = (
    effectStr ||
    directionStr ||
    ev.rawSnippet.slice(0, 220) ||
    ev.title
  ).trim().slice(0, 600);

  const evidenceQuote = extractFirstQuote(ev, cellQuote);
  const libLoc = resolveDocPageFromLibrary(ev, evidenceQuote);
  const page = cellPage ?? libLoc.page;

  let missingCoreCount = 0;
  if (sampleSize === null) missingCoreCount += 1;
  if (followUpMonths === null) missingCoreCount += 1;
  if (!normalizeCategoryValue(design)) missingCoreCount += 1;
  if (!normalizeCategoryValue(measure)) missingCoreCount += 1;
  if (!normalizeCategoryValue(doseOrIntervention)) missingCoreCount += 1;

  const row = StudyAttributeRowSchema.parse({
    docId: libLoc.docId,
    citationLabel: buildCitationLabel(ev),
    year,
    sampleSize,
    population,
    doseOrIntervention,
    measure,
    followUpMonths,
    design,
    direction,
    effectSummary,
    evidenceQuote,
    ...(page ? { page } : {}),
    evidenceId: ev.id,
    sourceUrl: ev.url || undefined,
    title: ev.title || undefined,
  });

  return { row, reusedCells, missingCoreCount, sourceText };
}

async function defaultExtractStudyLlm(params: {
  claimText: string;
  studyLabel: string;
  sourceText: string;
  partial: StudyAttributeRow;
  modelId: string;
  signal: AbortSignal;
}): Promise<Partial<StudyAttributeRow> | null> {
  const result = await callStructuredJsonWithReliability({
    schema: LlmStudyAttributeExtractionSchema,
    stageLabel: 'disagreement_study_attribute_extraction',
    model: params.modelId,
    thinkingLevel: 'LOW',
    stage: 'disagreement_extract_study',
    agentName: 'conflict-moderator-extractor',
    signal: params.signal,
    timeoutMs: 18_000,
    maxOutputTokens: 700,
    systemInstruction:
      'You extract structured methodological moderator attributes for a single study relative to a disputed claim. Return ONLY valid JSON matching the schema. Use null for missing numeric fields (year, sampleSize, followUpMonths) and "Not reported" for missing text fields. Never invent numbers not present in the source excerpt.',
    contents: `Disputed Claim: "${params.claimText}"\nStudy: ${params.studyLabel}\nExisting Extracted Hints: ${JSON.stringify({
      year: params.partial.year,
      sampleSize: params.partial.sampleSize,
      followUpMonths: params.partial.followUpMonths,
      design: params.partial.design,
      measure: params.partial.measure,
      doseOrIntervention: params.partial.doseOrIntervention,
      direction: params.partial.direction,
    })}\n\nSource Excerpt:\n${params.sourceText.slice(0, 2200)}\n\nReturn strict JSON: {"year":number|null,"sampleSize":number|null,"population":string,"doseOrIntervention":string,"measure":string,"followUpMonths":number|null,"design":string,"direction":"positive"|"null"|"negative"|"mixed","effectSummary":string,"evidenceQuote":string}`,
  });

  if (!result.data) return null;
  const d = result.data;
  return {
    ...(d.year !== undefined ? { year: d.year } : {}),
    ...(d.sampleSize !== undefined ? { sampleSize: d.sampleSize } : {}),
    ...(d.population ? { population: d.population } : {}),
    ...(d.doseOrIntervention ? { doseOrIntervention: d.doseOrIntervention } : {}),
    ...(d.measure ? { measure: d.measure } : {}),
    ...(d.followUpMonths !== undefined ? { followUpMonths: d.followUpMonths } : {}),
    ...(d.design ? { design: d.design } : {}),
    ...(d.direction ? { direction: d.direction } : {}),
    ...(d.effectSummary ? { effectSummary: d.effectSummary } : {}),
    ...(d.evidenceQuote ? { evidenceQuote: d.evidenceQuote } : {}),
  };
}

async function defaultFormulateHypothesesLlm(params: {
  claimText: string;
  studies: ReadonlyArray<StudyAttributeRow>;
  deterministicHypotheses: ReadonlyArray<ModeratorHypothesis>;
  modelId: string;
  signal: AbortSignal;
}): Promise<Array<{ id: string; statement: string; testabilitySuggestion: string }> | null> {
  const compactTable = params.studies.slice(0, 30).map((s) => ({
    docId: s.docId,
    label: s.citationLabel,
    direction: s.direction,
    year: s.year,
    n: s.sampleSize,
    followUpMonths: s.followUpMonths,
    design: s.design,
    measure: s.measure,
    dose: s.doseOrIntervention,
  }));

  const compactPartitions = params.deterministicHypotheses.slice(0, 6).map((h) => ({
    id: h.id,
    factor: h.factor,
    splitRule: h.splitRule,
    ratioLabel: h.ratioLabel,
    separationScore: h.separationScore,
    draftStatement: h.statement,
    draftTestability: h.testabilitySuggestion,
  }));

  const result = await callStructuredJsonWithReliability({
    schema: LlmHypothesisFormulationSchema,
    stageLabel: 'disagreement_hypothesis_formulation',
    model: params.modelId,
    thinkingLevel: 'LOW',
    stage: 'disagreement_formulate_hypotheses',
    agentName: 'conflict-moderator-synthesizer',
    signal: params.signal,
    timeoutMs: 22_000,
    maxOutputTokens: 1200,
    systemInstruction:
      'You are an epistemic research methodologist. Rewrite the deterministic moderator partitions into clear, cautious, non-causal scholarly hypotheses to test (NEVER state them as proven findings). Preserve the exact ratio numbers and IDs provided. For every hypothesis, provide one concrete empirical testabilitySuggestion (e.g., subgroup meta-regression, sensitivity exclusion, or measurement invariance check). Return strict JSON.',
    contents: `Disputed Claim: "${params.claimText}"\n\nDeterministic Moderator Partitions (keep exact IDs):\n${JSON.stringify(compactPartitions, null, 2)}\n\nStudy Table:\n${JSON.stringify(compactTable)}\n\nReturn JSON: {"hypotheses":[{"id":"...","statement":"cautious hypothesis citing the exact split and ratio","testabilitySuggestion":"concrete empirical test"}]}`,
  });

  return result.data?.hypotheses ?? null;
}

// ── Session Conflict Claim Auto-Detector ────────────────────────────────────

export function detectSessionConflictClaims(session: CouncilSession | null): DetectedConflictClaim[] {
  if (!session) return [];
  const results: DetectedConflictClaim[] = [];
  const seen = new Set<string>();

  const pushClaim = (item: DetectedConflictClaim) => {
    const key = item.claimText.trim().toLowerCase().slice(0, 140);
    if (!key || key.length < 5 || seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  // 1. Claims from citations audit with contradicted verdict or contradictingEvidenceIds
  const auditByClaim = new Map<string, { claimText: string; evidenceIds: Set<string>; hasConflict: boolean }>();
  for (const audit of session.citations ?? []) {
    const text = audit.claimText?.trim();
    if (!text || text.length < 6) continue;
    const key = text.toLowerCase();
    const bucket = auditByClaim.get(key) ?? {
      claimText: text,
      evidenceIds: new Set<string>(),
      hasConflict: false,
    };
    if (audit.evidenceId) bucket.evidenceIds.add(audit.evidenceId);
    for (const cid of audit.contradictingEvidenceIds ?? []) {
      bucket.evidenceIds.add(cid);
      bucket.hasConflict = true;
    }
    if (audit.verdict === 'contradicted' || audit.granularVerdict === 'contradicted') {
      bucket.hasConflict = true;
    }
    auditByClaim.set(key, bucket);
  }

  for (const [, bucket] of auditByClaim) {
    if (bucket.hasConflict) {
      pushClaim({
        id: `audit-${computeStableHash([bucket.claimText]).slice(0, 8)}`,
        claimText: bucket.claimText.slice(0, 360),
        source: 'citation_audit',
        conflictingStudyCount: Math.max(2, bucket.evidenceIds.size),
        evidenceIds: Array.from(bucket.evidenceIds),
      });
    }
  }

  // 2. Divergent studies detected directly in ExtractionMatrix + Evidence
  if (session.extractionMatrix && session.extractionMatrix.rows.length >= 2) {
    const colMap = mapMatrixColumnsToModeratorFields(session.extractionMatrix.columns);
    const dirCounts: Record<StudyDirection, number> = { positive: 0, null: 0, negative: 0, mixed: 0 };
    const matrixEvIds: string[] = [];
    for (const row of session.extractionMatrix.rows) {
      matrixEvIds.push(row.evidenceId);
      const dirCell = getUsableCell(row.cells, colMap.direction) ?? getUsableCell(row.cells, colMap.effect);
      const ev = session.evidence.find((e) => e.id === row.evidenceId);
      const dir = inferStudyDirectionFromText(`${dirCell?.value ?? ''} ${ev?.rawSnippet ?? ''}`);
      dirCounts[dir] += 1;
    }
    const activeDirs = Object.values(dirCounts).filter((c) => c > 0).length;
    if (activeDirs >= 2 && session.researchBrief?.trim()) {
      pushClaim({
        id: `matrix-${computeStableHash([session.id, session.researchBrief]).slice(0, 8)}`,
        claimText: session.researchBrief.trim().slice(0, 360),
        source: 'extraction_matrix',
        conflictingStudyCount: matrixEvIds.length,
        evidenceIds: matrixEvIds.slice(0, 40),
      });
    }
  }

  // 3. Fallback: research brief / title if session has >= 2 evidence records
  if (results.length === 0 && session.evidence.length >= 2) {
    const brief = (session.researchBrief || session.title || '').trim();
    if (brief.length >= 5) {
      pushClaim({
        id: `brief-${computeStableHash([session.id, brief]).slice(0, 8)}`,
        claimText: brief.slice(0, 360),
        source: 'research_brief',
        conflictingStudyCount: session.evidence.length,
        evidenceIds: session.evidence.slice(0, 40).map((e) => e.id),
      });
    }
  }

  return results.slice(0, 12);
}

// ── Main Disagreement Analysis Pipeline (Cached via FeatureRuntime) ─────────

export function computeStudyMatrixHash(studies: ReadonlyArray<StudyAttributeRow>): string {
  const canonical = [...studies]
    .sort((a, b) => a.docId.localeCompare(b.docId))
    .map((s) => ({
      docId: s.docId,
      year: s.year,
      sampleSize: s.sampleSize,
      population: s.population,
      doseOrIntervention: s.doseOrIntervention,
      measure: s.measure,
      followUpMonths: s.followUpMonths,
      design: s.design,
      direction: s.direction,
    }));
  return computeStableHash(canonical);
}

export async function analyzeStudyDisagreement(
  params: AnalyzeStudyDisagreementParams,
  onProgress?: (event: DisagreementProgressEvent) => void,
  deps: DisagreementEngineDependencies = {},
): Promise<DisagreementAnalysis> {
  const startedAt = performance.now();
  const signal = params.signal ?? new AbortController().signal;
  throwIfAborted(signal);

  const claimText = params.claimText.trim();
  const sessionId = params.sessionId.trim();
  const modelId = params.modelId?.trim() || params.session?.defaultModel || FAST_MODEL;
  const runtime = deps.runtime ?? featureRuntime;
  const saveFn = deps.saveAnalysis ?? saveDisagreementAnalysis;
  const isConfigured =
    deps.isProviderConfiguredFn ??
    ((m: string) => {
      try {
        return isLlmProviderConfigured(getProviderFromModelId(m));
      } catch {
        return false;
      }
    });
  const canUseLlm = !params.offlineOnly && !isAirGapEnabled() && isConfigured(modelId);

  const emit = (event: DisagreementProgressEvent) => {
    if (!signal.aborted) {
      onProgress?.(event);
    }
  };

  // Step A: Assemble study attributes (reusing ExtractionMatrix cells first)
  emit({
    stage: 'extracting',
    percent: 12,
    message: 'Pulling existing extraction matrix cells and study attributes…',
  });

  let studies: StudyAttributeRow[] = [];
  let reusedMatrixCellsCount = 0;
  let usedLlmExtraction = false;

  if (params.studiesOverride && params.studiesOverride.length > 0) {
    studies = params.studiesOverride.map((row) => StudyAttributeRowSchema.parse(row));
  } else {
    const selectedEvidence = selectRelevantEvidenceForClaim(
      params.session,
      claimText,
      params.evidenceIds,
    );
    const matrix = params.session?.extractionMatrix;
    const colMap = matrix ? mapMatrixColumnsToModeratorFields(matrix.columns) : {};
    const auditVerdictMap = new Map<string, string>();
    for (const item of params.session?.citations ?? []) {
      if (!item.evidenceId) continue;
      if (auditVerdictMap.get(item.evidenceId) !== 'contradicted') {
        auditVerdictMap.set(item.evidenceId, item.granularVerdict ?? item.verdict);
      }
    }

    const seenDocIds = new Set<string>();
    const preliminary = selectedEvidence.map((ev) => {
      const res = extractSingleStudyFromMatrixAndEvidence({ ev, matrix, colMap, auditVerdictMap });
      if (seenDocIds.has(res.row.docId)) {
        res.row = { ...res.row, docId: `${res.row.docId}#${ev.id}` };
      }
      seenDocIds.add(res.row.docId);
      return res;
    });
    reusedMatrixCellsCount = preliminary.reduce((sum, item) => sum + item.reusedCells, 0);

    // Only call LLM for studies with >= 3 missing core attributes
    const needLlm = canUseLlm
      ? preliminary.filter((item) => item.missingCoreCount >= 3).slice(0, 12)
      : [];

    if (needLlm.length > 0) {
      emit({
        stage: 'extracting',
        percent: 32,
        message: `Reused ${reusedMatrixCellsCount} matrix cells; filling missing attributes for ${needLlm.length} studies…`,
        studyCount: preliminary.length,
        reusedMatrixCellsCount,
      });

      const extractFn = deps.extractStudyLlm ?? defaultExtractStudyLlm;
      const enrichedMap = new Map<string, Partial<StudyAttributeRow>>();
      await mapWithConcurrency(
        needLlm,
        EXTRACTION_CONCURRENCY,
        signal,
        async (item) => {
          try {
            const patch = await extractFn({
              claimText,
              studyLabel: item.row.citationLabel,
              sourceText: item.sourceText,
              partial: item.row,
              modelId,
              signal,
            });
            if (patch) {
              enrichedMap.set(item.row.docId, patch);
              usedLlmExtraction = true;
            }
          } catch (err) {
            if (isAbortError(err)) throw err;
          }
        },
      );

      studies = preliminary.map((item) => {
        const patch = enrichedMap.get(item.row.docId);
        if (!patch) return item.row;
        return StudyAttributeRowSchema.parse({
          ...item.row,
          year: item.row.year ?? patch.year ?? null,
          sampleSize: item.row.sampleSize ?? patch.sampleSize ?? null,
          followUpMonths: item.row.followUpMonths ?? patch.followUpMonths ?? null,
          population:
            normalizeCategoryValue(item.row.population) ? item.row.population : (patch.population || item.row.population),
          doseOrIntervention:
            normalizeCategoryValue(item.row.doseOrIntervention)
              ? item.row.doseOrIntervention
              : (patch.doseOrIntervention || item.row.doseOrIntervention),
          measure:
            normalizeCategoryValue(item.row.measure) ? item.row.measure : (patch.measure || item.row.measure),
          design:
            normalizeCategoryValue(item.row.design) ? item.row.design : (patch.design || item.row.design),
          direction: patch.direction ?? item.row.direction,
          effectSummary: patch.effectSummary || item.row.effectSummary,
          evidenceQuote: patch.evidenceQuote || item.row.evidenceQuote,
        });
      });
    } else {
      studies = preliminary.map((item) => item.row);
    }
  }

  throwIfAborted(signal);

  const claimHash = computeStableHash([claimText.toLowerCase()]);
  const studyMatrixHash = computeStudyMatrixHash(studies);
  const cacheKey = computeStableHash([
    DISAGREEMENT_ENGINE_VERSION,
    claimHash,
    studyMatrixHash,
    canUseLlm ? modelId : 'deterministic',
  ]);

  if (!params.bypassCache) {
    const cached = runtime.getCached<DisagreementAnalysis>(cacheKey);
    if (cached.hit && cached.value) {
      const crossSession = cached.value.sessionId !== sessionId;
      const hydrated = DisagreementAnalysisSchema.parse({
        ...cached.value,
        id: crossSession ? `disagree-${crypto.randomUUID().slice(0, 12)}` : cached.value.id,
        sessionId,
        createdAt: crossSession ? Date.now() : cached.value.createdAt,
        meta: {
          ...(cached.value.meta ?? { claimHash, studyMatrixHash }),
          fromCache: true,
          cacheTier: cached.tier === 'L1' ? 'l1' : 'l2',
          totalMs: round4(performance.now() - startedAt),
        },
      });
      if (crossSession) {
        saveFn({
          id: hydrated.id,
          sessionId: hydrated.sessionId,
          claimHash,
          analysis: hydrated,
          createdAt: hydrated.createdAt,
        });
      }
      emit({
        stage: 'done',
        percent: 100,
        message: `Loaded cached conflict moderator analysis (${hydrated.hypotheses.length} hypotheses).`,
        studyCount: hydrated.studies.length,
        reusedMatrixCellsCount,
        hypothesisCount: hydrated.hypotheses.length,
        analysis: hydrated,
      });
      return hydrated;
    }
  }

  // Step B: Deterministic Zero-LLM Separation Detector
  emit({
    stage: 'partitioning',
    percent: 58,
    message: `Running deterministic Gini & purity splitters across ${studies.length} studies…`,
    studyCount: studies.length,
    reusedMatrixCellsCount,
  });

  const detStart = performance.now();
  const deterministicHypotheses = runDeterministicModeratorSeparators(studies);
  const deterministicMs = round4(performance.now() - detStart);

  throwIfAborted(signal);

  // Step C: Optional LLM Formulation strictly grounded in top deterministic partitions
  let finalHypotheses = deterministicHypotheses;
  let usedLlmFormulation = false;

  if (canUseLlm && deterministicHypotheses.length > 0) {
    emit({
      stage: 'formulating',
      percent: 80,
      message: `Formulating cautious hypotheses for ${deterministicHypotheses.length} candidate moderator splits…`,
      studyCount: studies.length,
      reusedMatrixCellsCount,
      hypothesisCount: deterministicHypotheses.length,
    });

    try {
      const formulateFn = deps.formulateHypothesesLlm ?? defaultFormulateHypothesesLlm;
      const refined = await formulateFn({
        claimText,
        studies,
        deterministicHypotheses,
        modelId,
        signal,
      });

      if (refined && refined.length > 0) {
        const refinedById = new Map(refined.map((item) => [item.id, item]));
        finalHypotheses = deterministicHypotheses.map((det) => {
          const match = refinedById.get(det.id);
          if (!match) return det;
          return {
            ...det,
            statement: match.statement.trim() || det.statement,
            testabilitySuggestion: match.testabilitySuggestion.trim() || det.testabilitySuggestion,
            // Strictly enforce deterministic invariants & badge
            badge: 'HYPOTHESIS_TO_TEST',
            separationScore: det.separationScore,
            supportingDocIds: det.supportingDocIds,
            contradictingDocIds: det.contradictingDocIds,
          };
        });
        usedLlmFormulation = true;
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      // Gracefully keep deterministic hypotheses on LLM error
    }
  }

  const now = Date.now();
  const analysisId = `disagree-${crypto.randomUUID().slice(0, 12)}`;
  const analysis: DisagreementAnalysis = DisagreementAnalysisSchema.parse({
    id: analysisId,
    sessionId,
    claimText,
    studies,
    hypotheses: finalHypotheses,
    createdAt: now,
    meta: {
      claimHash,
      studyMatrixHash,
      modelId: canUseLlm ? modelId : 'deterministic',
      fromCache: false,
      cacheTier: 'miss',
      usedLlmExtraction,
      usedLlmFormulation,
      reusedMatrixCellsCount,
      deterministicMs,
      totalMs: round4(performance.now() - startedAt),
      updatedAt: now,
    },
  });

  // Save in FeatureRuntime L1/L2 cache + SQLite disagreement_analyses table
  runtime.setCached(cacheKey, analysis, {
    feature: 'disagreement_analysis',
    contentHash: studyMatrixHash,
  });

  saveFn({
    id: analysis.id,
    sessionId: analysis.sessionId,
    claimHash,
    analysis,
    createdAt: analysis.createdAt,
  });

  emit({
    stage: 'done',
    percent: 100,
    message: `Identified ${analysis.hypotheses.length} candidate moderator ${analysis.hypotheses.length === 1 ? 'hypothesis' : 'hypotheses'} across ${analysis.studies.length} studies.`,
    studyCount: analysis.studies.length,
    reusedMatrixCellsCount,
    hypothesisCount: analysis.hypotheses.length,
    analysis,
  });

  return analysis;
}

// ── Zero-LLM Instant Recompute on Manual Study Attribute Edit ───────────────

export function recomputeDisagreementOnStudyEdit(
  analysis: DisagreementAnalysis,
  patch: DisagreementStudyPatchRequest,
): { analysis: DisagreementAnalysis; recomputeMs: number } {
  const startedAt = performance.now();
  const idx = analysis.studies.findIndex((s) => s.docId === patch.docId);
  if (idx === -1) {
    throw new Error(`Study with docId "${patch.docId}" was not found in analysis "${analysis.id}".`);
  }

  const prev = analysis.studies[idx];
  const updatedRow: StudyAttributeRow = StudyAttributeRowSchema.parse({
    ...prev,
    ...(patch.citationLabel !== undefined ? { citationLabel: patch.citationLabel } : {}),
    ...(patch.year !== undefined ? { year: patch.year } : {}),
    ...(patch.sampleSize !== undefined ? { sampleSize: patch.sampleSize } : {}),
    ...(patch.population !== undefined ? { population: patch.population } : {}),
    ...(patch.doseOrIntervention !== undefined ? { doseOrIntervention: patch.doseOrIntervention } : {}),
    ...(patch.measure !== undefined ? { measure: patch.measure } : {}),
    ...(patch.followUpMonths !== undefined ? { followUpMonths: patch.followUpMonths } : {}),
    ...(patch.design !== undefined ? { design: patch.design } : {}),
    ...(patch.direction !== undefined ? { direction: patch.direction } : {}),
    ...(patch.effectSummary !== undefined ? { effectSummary: patch.effectSummary } : {}),
    ...(patch.evidenceQuote !== undefined ? { evidenceQuote: patch.evidenceQuote } : {}),
    ...(patch.page !== undefined
      ? patch.page === null
        ? { page: undefined }
        : { page: patch.page }
      : {}),
  });

  const updatedStudies = analysis.studies.map((row, i) => (i === idx ? updatedRow : row));
  const updatedHypotheses = runDeterministicModeratorSeparators(updatedStudies);
  const recomputeMs = round4(performance.now() - startedAt);
  const claimHash = analysis.meta?.claimHash ?? computeStableHash([analysis.claimText.toLowerCase()]);
  const studyMatrixHash = computeStudyMatrixHash(updatedStudies);

  const updatedAnalysis: DisagreementAnalysis = DisagreementAnalysisSchema.parse({
    ...analysis,
    studies: updatedStudies,
    hypotheses: updatedHypotheses,
    meta: {
      ...(analysis.meta ?? { claimHash, studyMatrixHash }),
      claimHash,
      studyMatrixHash,
      usedLlmFormulation: false,
      deterministicMs: recomputeMs,
      totalMs: recomputeMs,
      updatedAt: Date.now(),
    },
  });

  return { analysis: updatedAnalysis, recomputeMs };
}

// ── Discussion Markdown Formatter ───────────────────────────────────────────

export function formatDisagreementDiscussionMarkdown(params: {
  analysis: DisagreementAnalysis;
  hypothesisIds?: string[];
  sectionHeading?: string;
  includeStudyTable?: boolean;
}): string {
  const { analysis } = params;
  const heading = (params.sectionHeading?.trim() || 'Discussion: Candidate Moderators of Conflicting Evidence').replace(/^#+\s*/, '');
  const selectedHypotheses =
    params.hypothesisIds && params.hypothesisIds.length > 0
      ? analysis.hypotheses.filter((h) => params.hypothesisIds?.includes(h.id))
      : analysis.hypotheses;

  const docById = new Map(analysis.studies.map((s) => [s.docId, s]));
  const counts: Record<StudyDirection, number> = { positive: 0, null: 0, negative: 0, mixed: 0 };
  for (const s of analysis.studies) counts[s.direction] += 1;

  const lines: string[] = [
    '',
    `## ${heading}`,
    '',
    `Across **${analysis.studies.length} studies** addressing the claim *"${analysis.claimText}"* (${counts.positive} positive, ${counts.null} null, ${counts.negative} negative${counts.mixed > 0 ? `, ${counts.mixed} mixed` : ''}), structured attribute partitioning highlights the following **hypotheses to test** (not established causal findings):`,
    '',
  ];

  if (selectedHypotheses.length === 0) {
    lines.push(
      '- No single methodological moderator cleanly separated study outcomes across the recorded attributes; heterogeneity may reflect unmeasured confounders or sampling variation.',
    );
  } else {
    for (const h of selectedHypotheses) {
      const factorLabel = MODERATOR_FACTOR_META[h.factor].label;
      const pct = Math.round(h.separationScore * 100);
      const supportingCitations = h.supportingDocIds
        .slice(0, 6)
        .map((id) => docById.get(id)?.citationLabel ?? id)
        .join(', ');
      lines.push(
        `- **${factorLabel} (Hypothesis to Test — Separation ${pct}%${h.ratioLabel ? `, ${h.ratioLabel}` : ''}):** ${h.statement} *Suggested empirical test:* ${h.testabilitySuggestion}${supportingCitations ? ` (Illustrative studies: ${supportingCitations}.)` : ''}`,
      );
    }
  }

  if (params.includeStudyTable && analysis.studies.length > 0) {
    lines.push(
      '',
      '| Study | Direction | Sample | Dose / Intervention | Measure | Follow-up (mo) | Design | Year |',
      '| --- | --- | ---: | --- | --- | ---: | --- | ---: |',
    );
    for (const s of analysis.studies) {
      const esc = (v: string) => v.replace(/\|/g, '\\|').replace(/\n/g, ' ');
      lines.push(
        `| ${esc(s.citationLabel)} | ${s.direction} | ${s.sampleSize ?? '—'} | ${esc(s.doseOrIntervention || '—')} | ${esc(s.measure || '—')} | ${s.followUpMonths ?? '—'} | ${esc(s.design || '—')} | ${s.year ?? '—'} |`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}
