import { z } from 'zod';
import type { PdfBbox } from './types';

export const META_EFFECT_METRICS = ['MD', 'SMD', 'logOR', 'logRR', 'precomputed'] as const;
export type MetaEffectMetric = (typeof META_EFFECT_METRICS)[number];
export const MetaEffectMetricSchema = z.enum(META_EFFECT_METRICS);

export const META_MODEL_MODES = ['fixed', 'random'] as const;
export type MetaModelMode = (typeof META_MODEL_MODES)[number];
export const MetaModelModeSchema = z.enum(META_MODEL_MODES);

export const PdfBboxSchema = z.object({
  page: z.number().int().min(1).max(10_000).optional(),
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  w: z.number().finite().min(0).max(1),
  h: z.number().finite().min(0).max(1),
});

export const ContinuousInputsSchema = z.object({
  n1: z.number().finite().positive(),
  mean1: z.number().finite(),
  sd1: z.number().finite().positive(),
  n2: z.number().finite().positive(),
  mean2: z.number().finite(),
  sd2: z.number().finite().positive(),
});

export const BinaryInputsSchema = z.object({
  events1: z.number().finite().min(0),
  total1: z.number().finite().positive(),
  events2: z.number().finite().min(0),
  total2: z.number().finite().positive(),
}).refine((d) => d.events1 <= d.total1 && d.events2 <= d.total2, {
  message: 'Event counts cannot exceed arm totals.',
});

export const PrecomputedInputsSchema = z.object({
  effect: z.number().finite(),
  se: z.number().finite().positive().optional(),
  ciLow: z.number().finite().optional(),
  ciHigh: z.number().finite().optional(),
  scale: z.enum(['linear', 'log']).optional(),
}).refine(
  (d) =>
    (typeof d.se === 'number' && d.se > 0) ||
    (typeof d.ciLow === 'number' && typeof d.ciHigh === 'number' && d.ciHigh > d.ciLow),
  {
    message: 'Precomputed inputs require either positive SE or valid (ciLow < ciHigh).',
  },
);

export type ContinuousInputs = z.infer<typeof ContinuousInputsSchema>;
export type BinaryInputs = z.infer<typeof BinaryInputsSchema>;
export type PrecomputedInputs = z.infer<typeof PrecomputedInputsSchema>;

/**
 * Flexible raw input bag persisted in SQLite `raw_inputs_json` so users can edit
 * partially extracted numbers in the staging table before confirming them.
 */
export const MetaRawInputsSchema = z.object({
  // Continuous (MD / SMD)
  n1: z.number().finite().nonnegative().nullable().optional(),
  mean1: z.number().finite().nullable().optional(),
  sd1: z.number().finite().nonnegative().nullable().optional(),
  n2: z.number().finite().nonnegative().nullable().optional(),
  mean2: z.number().finite().nullable().optional(),
  sd2: z.number().finite().nonnegative().nullable().optional(),
  // Binary (logOR / logRR)
  events1: z.number().finite().nonnegative().nullable().optional(),
  total1: z.number().finite().nonnegative().nullable().optional(),
  events2: z.number().finite().nonnegative().nullable().optional(),
  total2: z.number().finite().nonnegative().nullable().optional(),
  // Precomputed
  effect: z.number().finite().nullable().optional(),
  se: z.number().finite().nonnegative().nullable().optional(),
  ciLow: z.number().finite().nullable().optional(),
  ciHigh: z.number().finite().nullable().optional(),
  scale: z.enum(['linear', 'log']).optional(),
});

export type MetaRawInputs = z.infer<typeof MetaRawInputsSchema>;

export interface MetaStudyRecord {
  id: string;
  sessionId: string;
  analysisName: string;
  effectMetric: MetaEffectMetric;
  docId: string | null;
  studyLabel: string;
  year: number | null;
  rawInputs: MetaRawInputs;
  pdfPage: number | null;
  pdfBbox: PdfBbox | null;
  sourceTableCellText: string;
  confirmed: boolean;
  confirmedAt: number | null;
  excludedReason: string | null;
}

export interface ComputedStudyEffect {
  studyId: string;
  studyLabel: string;
  year: number | null;
  docId: string | null;
  effectMetric: MetaEffectMetric;
  /** Analysis-scale effect (MD, Hedges' g, log(OR), log(RR), or precomputed). */
  effect: number;
  variance: number;
  se: number;
  ciLow: number;
  ciHigh: number;
  /** Display-scale effect (exponentiated for logOR / logRR / log-precomputed). */
  displayEffect: number;
  displayCiLow: number;
  displayCiHigh: number;
  isRatioScale: boolean;
  continuityCorrected: boolean;
  /** Weight % under Fixed-Effect inverse-variance model (0 if excluded/unconfirmed). */
  fixedWeightPct: number;
  /** Weight % under Random-Effects DerSimonian-Laird model (0 if excluded/unconfirmed). */
  randomWeightPct: number;
  confirmed: boolean;
  excludedReason: string | null;
  includedInPool: boolean;
  validationError: string | null;
  pdfPage: number | null;
  pdfBbox: PdfBbox | null;
  sourceTableCellText: string;
}

export interface PooledEstimate {
  effect: number;
  se: number;
  ciLow: number;
  ciHigh: number;
  displayEffect: number;
  displayCiLow: number;
  displayCiHigh: number;
  zScore: number;
  pValue: number;
}

export interface HeterogeneityStats {
  q: number;
  df: number;
  pQ: number;
  iSquared: number;
  tauSquared: number;
  tau: number;
  predictionInterval: {
    low: number;
    high: number;
    displayLow: number;
    displayHigh: number;
  } | null;
}

export interface LeaveOneOutEntry {
  omittedStudyId: string;
  omittedStudyLabel: string;
  pooledEffect: number;
  se: number;
  ciLow: number;
  ciHigh: number;
  displayEffect: number;
  displayCiLow: number;
  displayCiHigh: number;
  pValue: number;
  iSquared: number;
  tauSquared: number;
}

export interface EggerRegressionResult {
  intercept: number;
  seIntercept: number;
  slope: number;
  tStat: number;
  df: number;
  pValue: number;
  significantAsymmetry: boolean;
}

export interface MetaAnalysisComputation {
  effectMetric: MetaEffectMetric;
  isRatioScale: boolean;
  nullValue: number;
  displayNullValue: number;
  totalStudies: number;
  confirmedCount: number;
  pendingCount: number;
  excludedCount: number;
  includedStudiesCount: number;
  studies: ComputedStudyEffect[];
  fixed: PooledEstimate | null;
  random: PooledEstimate | null;
  heterogeneity: HeterogeneityStats | null;
  leaveOneOut: {
    fixed: LeaveOneOutEntry[];
    random: LeaveOneOutEntry[];
  };
  egger: EggerRegressionResult | null;
}

export const SeedMetaAnalysisRequestSchema = z.object({
  analysisName: z.string().trim().min(1).max(160).default('Primary Outcome'),
  effectMetric: MetaEffectMetricSchema.default('SMD'),
  replaceExisting: z.boolean().optional().default(false),
});

export const CreateMetaStudyRequestSchema = z.object({
  analysisName: z.string().trim().min(1).max(160).default('Primary Outcome'),
  effectMetric: MetaEffectMetricSchema.default('SMD'),
  docId: z.string().trim().max(160).nullable().optional(),
  studyLabel: z.string().trim().min(1).max(200),
  year: z.number().int().min(1800).max(2100).nullable().optional(),
  rawInputs: MetaRawInputsSchema.default({}),
  pdfPage: z.number().int().min(1).max(10_000).nullable().optional(),
  pdfBbox: PdfBboxSchema.nullable().optional(),
  sourceTableCellText: z.string().trim().max(500).default(''),
});

export const UpdateMetaStudyRequestSchema = z.object({
  analysisName: z.string().trim().min(1).max(160).optional(),
  effectMetric: MetaEffectMetricSchema.optional(),
  docId: z.string().trim().max(160).nullable().optional(),
  studyLabel: z.string().trim().min(1).max(200).optional(),
  year: z.number().int().min(1800).max(2100).nullable().optional(),
  rawInputs: MetaRawInputsSchema.optional(),
  pdfPage: z.number().int().min(1).max(10_000).nullable().optional(),
  pdfBbox: PdfBboxSchema.nullable().optional(),
  sourceTableCellText: z.string().trim().max(500).optional(),
  confirmed: z.boolean().optional(),
  excludedReason: z.string().trim().max(240).nullable().optional(),
});

export const MetaAnalysisExportQuerySchema = z.object({
  format: z.enum(['csv', 'svg']).default('csv'),
  model: MetaModelModeSchema.default('random'),
  analysisName: z.string().trim().max(160).optional(),
  download: z
    .union([z.literal('1'), z.literal('0'), z.literal('true'), z.literal('false')])
    .optional(),
});

export interface MetaAnalysisGetResponse {
  ok: true;
  sessionId: string;
  analysisName: string;
  availableAnalyses: string[];
  studies: MetaStudyRecord[];
  computation: MetaAnalysisComputation;
}

export interface MetaAnalysisSeedResponse {
  ok: true;
  seededCount: number;
  analysisName: string;
  studies: MetaStudyRecord[];
  computation: MetaAnalysisComputation;
}

export interface MetaStudyMutationResponse {
  ok: true;
  study: MetaStudyRecord;
  computation: MetaAnalysisComputation;
}
