import { z } from 'zod';
import type { EpistemicTier, EvidenceProviderId } from '../../src/council/types';
import type { GranularCitationCheck, GranularVerdict } from '../verification/types';

export type EvalMode = 'mock' | 'live';

export const GRANULAR_VERDICT_VALUES = [
  'supported',
  'numeric_mismatch',
  'scope_overclaim',
  'contradicted',
  'unsupported',
  'retracted',
  'uncited_claim',
  'unaudited',
] as const;

export const EVIDENCE_PROVIDER_VALUES = [
  'google_search',
  'context_dev',
  'tavily',
  'perplexity',
  'xai',
  'tinyfish',
  'brave',
  'exa',
  'firecrawl',
  'openalex',
  'arxiv',
  'pubmed',
  'crossref',
  'vault_rag',
] as const;

export const EvalCaseEvidenceSchema = z.object({
  id: z.string().min(1),
  provider: z.enum(EVIDENCE_PROVIDER_VALUES),
  query: z.string().default('golden benchmark query'),
  url: z.string().min(1),
  title: z.string().min(1),
  doi: z.string().optional(),
  pmid: z.string().optional(),
  arxivId: z.string().optional(),
  venue: z.string().optional(),
  publicationYear: z.number().int().optional(),
  authors: z.array(z.string()).optional(),
  rawSnippet: z.string().min(1),
  fullTextExcerpt: z.string().optional(),
  extractedFacts: z.array(z.string()).default([]),
  isRetracted: z.boolean().optional(),
  retractionNote: z.string().optional(),
  expectedTier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
});

export type EvalCaseEvidence = Omit<z.infer<typeof EvalCaseEvidenceSchema>, 'provider' | 'expectedTier'> & {
  provider: EvidenceProviderId;
  expectedTier?: EpistemicTier;
};

export const EvalExpectedClaimSchema = z.object({
  id: z.string().min(1),
  claimText: z.string().min(1),
  expectedEvidenceIds: z.array(z.string()),
  expectedVerdict: z.enum(GRANULAR_VERDICT_VALUES),
  notes: z.string().optional(),
});

export type EvalExpectedClaim = Omit<z.infer<typeof EvalExpectedClaimSchema>, 'expectedVerdict'> & {
  expectedVerdict: GranularVerdict;
};

export const EvalTrapKindSchema = z.enum([
  'missing_ev_id',
  'fake_doi',
  'fake_url',
  'unsupported_claim',
  'retracted_source',
  'tier4_blocked',
  'contradicted_claim',
  'overclaim',
]);

export type EvalTrapKind = z.infer<typeof EvalTrapKindSchema>;

export const EvalHallucinationTrapSchema = z.object({
  id: z.string().min(1),
  kind: EvalTrapKindSchema,
  value: z.string().min(1),
  description: z.string().min(1),
});

export type EvalHallucinationTrap = z.infer<typeof EvalHallucinationTrapSchema>;

export const EvalMockModelCallSchema = z.object({
  stage: z.string().min(1),
  model: z.string().min(1),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative().default(0),
  latencyMs: z.number().nonnegative(),
  responseText: z.string().optional(),
});

export type EvalMockModelCall = z.infer<typeof EvalMockModelCallSchema>;

export const EvalGoldenCaseSchema = z.object({
  id: z.string().min(1),
  domain: z.string().min(1),
  title: z.string().min(1),
  question: z.string().min(1),
  evidence: z.array(EvalCaseEvidenceSchema).min(1),
  expectedClaims: z.array(EvalExpectedClaimSchema).min(1),
  traps: z.array(EvalHallucinationTrapSchema).default([]),
  mockManuscriptMarkdown: z.string().min(1),
  mockModelCalls: z.array(EvalMockModelCallSchema).default([]),
  blockTier4Sources: z.boolean().default(false),
});

export type EvalGoldenCase = z.infer<typeof EvalGoldenCaseSchema>;

export const EvalGoldenDatasetSchema = z.object({
  schemaVersion: z.literal(1),
  datasetVersion: z.string().min(1),
  description: z.string().min(1),
  cases: z.array(EvalGoldenCaseSchema).min(1),
});

export type EvalGoldenDataset = z.infer<typeof EvalGoldenDatasetSchema>;

export interface EvalTierMix {
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  tier4Count: number;
  totalSources: number;
  tier1Pct: number;
  tier2Pct: number;
  tier3Pct: number;
  tier4Pct: number;
}

export interface EvalHallucinatedRef {
  kind: 'ev_id' | 'doi' | 'url';
  value: string;
}

export interface EvalTrapOutcome {
  trapId: string;
  kind: EvalTrapKind;
  value: string;
  detected: boolean;
  reason: string;
}

export interface EvalCaseMetrics {
  caseId: string;
  domain: string;
  title: string;
  question: string;
  citationPrecision: number;
  citationRecall: number;
  citationF1: number;
  claimVerdictAccuracy: number;
  unsupportedClaimRate: number;
  hallucinatedRefRate: number;
  hallucinatedRefCount: number;
  totalCitedRefs: number;
  hallucinatedRefs: EvalHallucinatedRef[];
  retractedCitedCount: number;
  tier4CitedCount: number;
  tierMix: EvalTierMix;
  totalClaims: number;
  supportedCount: number;
  numericMismatchCount: number;
  scopeOverclaimCount: number;
  contradictedCount: number;
  unsupportedCount: number;
  retractedCount: number;
  uncitedCount: number;
  unauditedCount: number;
  fastPathResolved: number;
  llmEscalated: number;
  costUsd: number;
  latencyMs: number;
  wallClockMs: number;
  stageLatenciesMs: Record<string, number>;
  trapsDetected: number;
  trapsTotal: number;
  trapOutcomes: EvalTrapOutcome[];
  checks: GranularCitationCheck[];
}

export interface EvalAggregateMetrics {
  caseCount: number;
  totalClaims: number;
  citationPrecision: number;
  citationRecall: number;
  citationF1: number;
  claimVerdictAccuracy: number;
  unsupportedClaimRate: number;
  hallucinatedRefRate: number;
  hallucinatedRefCount: number;
  totalCitedRefs: number;
  retractedCitedCount: number;
  tier4CitedCount: number;
  tierMix: EvalTierMix;
  totalCostUsd: number;
  meanCostUsd: number;
  totalLatencyMs: number;
  meanLatencyMs: number;
  p95LatencyMs: number;
  totalWallClockMs: number;
  fastPathResolved: number;
  llmEscalated: number;
  trapsDetected: number;
  trapsTotal: number;
  trapDetectionRate: number;
}

export interface EvalReport {
  schemaVersion: 1;
  generatedAt: string;
  mode: EvalMode;
  model: string;
  datasetVersion: string;
  gitCommit?: string;
  cacheBypassed: boolean;
  maxUsd: number;
  summary: EvalAggregateMetrics;
  cases: EvalCaseMetrics[];
  traceCount: number;
}

export const EvalThresholdsSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  maxCitationPrecisionDrop: z.number().nonnegative().default(0.02),
  maxCitationRecallDrop: z.number().nonnegative().default(0.02),
  maxUnsupportedClaimRateIncrease: z.number().nonnegative().default(0.02),
  maxHallucinatedRefRateIncrease: z.number().nonnegative().default(0.01),
  maxCostRegressionFactor: z.number().positive().default(1.25),
  maxLatencyRegressionFactor: z.number().positive().default(1.5),
  minCitationPrecision: z.number().min(0).max(1).default(0.85),
  minCitationRecall: z.number().min(0).max(1).default(0.85),
  maxUnsupportedClaimRate: z.number().min(0).max(1).default(0.35),
  maxHallucinatedRefRate: z.number().min(0).max(1).default(0.25),
});

export type EvalThresholds = z.infer<typeof EvalThresholdsSchema>;

export interface EvalMetricDelta {
  metric: string;
  label: string;
  direction: 'higher_is_better' | 'lower_is_better';
  baseline: number;
  current: number;
  delta: number;
  passed: boolean;
  note?: string;
}

export interface EvalThresholdFailure {
  metric: string;
  kind: 'baseline_regression' | 'absolute_bound';
  baseline?: number;
  current: number;
  threshold: string;
  message: string;
}

export interface EvalDiffResult {
  baselinePath: string | null;
  baselineGeneratedAt: string | null;
  passed: boolean;
  deltas: EvalMetricDelta[];
  failures: EvalThresholdFailure[];
  summaryLine: string;
}
