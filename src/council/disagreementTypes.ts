import { z } from 'zod';

export const STUDY_DIRECTIONS = ['positive', 'null', 'negative', 'mixed'] as const;
export type StudyDirection = (typeof STUDY_DIRECTIONS)[number];

export const StudyDirectionSchema = z.enum(STUDY_DIRECTIONS);

export const STUDY_DIRECTION_META: Record<
  StudyDirection,
  {
    label: string;
    shortLabel: string;
    description: string;
  }
> = {
  positive: {
    label: 'Positive',
    shortLabel: 'Positive',
    description: 'Reports a statistically or substantively positive effect supporting the claim.',
  },
  null: {
    label: 'Null',
    shortLabel: 'Null',
    description: 'Reports no significant difference or a null effect.',
  },
  negative: {
    label: 'Negative',
    shortLabel: 'Negative',
    description: 'Reports an opposite-direction or adverse effect contradicting the claim.',
  },
  mixed: {
    label: 'Mixed',
    shortLabel: 'Mixed',
    description: 'Reports heterogeneous, subgroup-dependent, or split outcomes.',
  },
};

export const MODERATOR_FACTORS = [
  'sample',
  'dose',
  'measure',
  'design',
  'year',
  'followup',
] as const;
export type ModeratorFactor = (typeof MODERATOR_FACTORS)[number];

export const ModeratorFactorSchema = z.enum(MODERATOR_FACTORS);

export const MODERATOR_FACTOR_META: Record<
  ModeratorFactor,
  {
    label: string;
    shortLabel: string;
    kind: 'numeric' | 'categorical';
    unit?: string;
    description: string;
  }
> = {
  sample: {
    label: 'Sample Size',
    shortLabel: 'Sample',
    kind: 'numeric',
    unit: 'n',
    description: 'Cohort size or total number of participants/observations.',
  },
  dose: {
    label: 'Dose / Intervention',
    shortLabel: 'Dose',
    kind: 'categorical',
    description: 'Intervention dosage, protocol intensity, or exposure specification.',
  },
  measure: {
    label: 'Outcome Measure',
    shortLabel: 'Measure',
    kind: 'categorical',
    description: 'Primary endpoint, assay, scale, or measurement instrument.',
  },
  design: {
    label: 'Study Design',
    shortLabel: 'Design',
    kind: 'categorical',
    description: 'Methodology such as RCT, cohort, cross-sectional, or in-vitro study.',
  },
  year: {
    label: 'Publication Year',
    shortLabel: 'Year',
    kind: 'numeric',
    description: 'Publication or data collection year capturing temporal shifts.',
  },
  followup: {
    label: 'Follow-up Duration',
    shortLabel: 'Follow-up',
    kind: 'numeric',
    unit: 'mo',
    description: 'Observation horizon or follow-up duration in months.',
  },
};

export const StudyAttributeRowSchema = z.object({
  docId: z.string().trim().min(1).max(200),
  citationLabel: z.string().trim().min(1).max(240),
  year: z.number().int().min(1800).max(2100).nullable(),
  sampleSize: z.number().int().min(0).max(100_000_000).nullable(),
  population: z.string().trim().max(320),
  doseOrIntervention: z.string().trim().max(320),
  measure: z.string().trim().max(320),
  followUpMonths: z.number().min(0).max(1200).nullable(),
  design: z.string().trim().max(240),
  direction: StudyDirectionSchema,
  effectSummary: z.string().trim().max(600),
  evidenceQuote: z.string().trim().max(1200),
  page: z.number().int().min(1).max(50_000).optional(),
  evidenceId: z.string().trim().max(120).optional(),
  sourceUrl: z.string().trim().max(1024).optional(),
  title: z.string().trim().max(400).optional(),
});

export type StudyAttributeRow = z.infer<typeof StudyAttributeRowSchema>;

export const ModeratorBadgeSchema = z.literal('HYPOTHESIS_TO_TEST');
export type ModeratorBadge = z.infer<typeof ModeratorBadgeSchema>;

export const ModeratorHypothesisSchema = z.object({
  id: z.string().trim().min(1).max(120),
  factor: ModeratorFactorSchema,
  statement: z.string().trim().min(4).max(1200),
  separationScore: z.number().min(0).max(1),
  supportingDocIds: z.array(z.string().trim().min(1)).max(250),
  contradictingDocIds: z.array(z.string().trim().min(1)).max(250),
  badge: ModeratorBadgeSchema,
  testabilitySuggestion: z.string().trim().min(4).max(1200),
  splitRule: z.string().trim().max(260).optional(),
  ratioLabel: z.string().trim().max(180).optional(),
  purityScore: z.number().min(0).max(1).optional(),
  giniGain: z.number().min(0).max(1).optional(),
  targetDirection: StudyDirectionSchema.optional(),
});

export type ModeratorHypothesis = z.infer<typeof ModeratorHypothesisSchema>;

export const DisagreementAnalysisMetaSchema = z.object({
  claimHash: z.string().trim().min(1).max(128),
  studyMatrixHash: z.string().trim().min(1).max(128),
  modelId: z.string().trim().max(160).optional(),
  fromCache: z.boolean().optional(),
  cacheTier: z.enum(['l1', 'l2', 'miss']).optional(),
  usedLlmExtraction: z.boolean().optional(),
  usedLlmFormulation: z.boolean().optional(),
  reusedMatrixCellsCount: z.number().int().min(0).optional(),
  deterministicMs: z.number().min(0).optional(),
  totalMs: z.number().min(0).optional(),
  updatedAt: z.number().int().optional(),
});

export type DisagreementAnalysisMeta = z.infer<typeof DisagreementAnalysisMetaSchema>;

export const DisagreementAnalysisSchema = z.object({
  id: z.string().trim().min(1).max(120),
  sessionId: z.string().trim().min(1).max(200),
  claimText: z.string().trim().min(3).max(1200),
  studies: z.array(StudyAttributeRowSchema).max(250),
  hypotheses: z.array(ModeratorHypothesisSchema).max(30),
  createdAt: z.number().int(),
  meta: DisagreementAnalysisMetaSchema.optional(),
});

export type DisagreementAnalysis = z.infer<typeof DisagreementAnalysisSchema>;

export interface DisagreementAnalysisRecord {
  id: string;
  sessionId: string;
  claimHash: string;
  analysis: DisagreementAnalysis;
  createdAt: number;
}

export const DetectedConflictClaimSchema = z.object({
  id: z.string().trim().min(1).max(120),
  claimText: z.string().trim().min(3).max(1200),
  source: z.enum(['citation_audit', 'extraction_matrix', 'evidence_conflict', 'research_brief']),
  conflictingStudyCount: z.number().int().min(0),
  evidenceIds: z.array(z.string().trim().min(1)).max(100),
});

export type DetectedConflictClaim = z.infer<typeof DetectedConflictClaimSchema>;

export const DisagreementProgressStageSchema = z.enum([
  'extracting',
  'partitioning',
  'formulating',
  'done',
]);
export type DisagreementProgressStage = z.infer<typeof DisagreementProgressStageSchema>;

export const DisagreementProgressEventSchema = z.object({
  stage: DisagreementProgressStageSchema,
  percent: z.number().min(0).max(100),
  message: z.string(),
  studyCount: z.number().int().min(0).optional(),
  reusedMatrixCellsCount: z.number().int().min(0).optional(),
  hypothesisCount: z.number().int().min(0).optional(),
  analysis: DisagreementAnalysisSchema.optional(),
});

export type DisagreementProgressEvent = z.infer<typeof DisagreementProgressEventSchema>;

export const DisagreementErrorEventSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  aborted: z.boolean().optional(),
});

export type DisagreementErrorEvent = z.infer<typeof DisagreementErrorEventSchema>;

// ── API Request Schemas ──────────────────────────────────────────────────────

export const DisagreementAnalyzeRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  claimText: z.string().trim().min(5, 'Enter a claim or finding with at least 5 characters.').max(1200),
  evidenceIds: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  studiesOverride: z.array(StudyAttributeRowSchema).max(200).optional(),
  modelId: z.string().trim().min(1).max(160).optional(),
  bypassCache: z.boolean().optional(),
  offlineOnly: z.boolean().optional(),
});

export type DisagreementAnalyzeRequest = z.infer<typeof DisagreementAnalyzeRequestSchema>;

export const DisagreementStudyPatchRequestSchema = z.object({
  docId: z.string().trim().min(1).max(200),
  citationLabel: z.string().trim().min(1).max(240).optional(),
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
  page: z.number().int().min(1).max(50_000).nullable().optional(),
});

export type DisagreementStudyPatchRequest = z.infer<typeof DisagreementStudyPatchRequestSchema>;

export const DisagreementInsertDiscussionRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(200).optional(),
  hypothesisIds: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  sectionHeading: z.string().trim().min(1).max(160).optional(),
  includeStudyTable: z.boolean().optional(),
});

export type DisagreementInsertDiscussionRequest = z.infer<
  typeof DisagreementInsertDiscussionRequestSchema
>;
