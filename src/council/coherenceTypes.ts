import { z } from 'zod';

export const ARGUMENT_NODE_KINDS = ['aim', 'method', 'result', 'conclusion'] as const;
export const ArgumentNodeKindSchema = z.enum(ARGUMENT_NODE_KINDS);
export type ArgumentNodeKind = z.infer<typeof ArgumentNodeKindSchema>;

export const ARGUMENT_MODALITIES = ['tentative', 'moderate', 'strong'] as const;
export const ArgumentModalitySchema = z.enum(ARGUMENT_MODALITIES);
export type ArgumentModality = z.infer<typeof ArgumentModalitySchema>;

export const ARGUMENT_EDGE_RELATIONS = [
  'addressed_by',
  'yields',
  'supports',
  'contradicts',
  'inflates',
] as const;
export const ArgumentEdgeRelationSchema = z.enum(ARGUMENT_EDGE_RELATIONS);
export type ArgumentEdgeRelation = z.infer<typeof ArgumentEdgeRelationSchema>;

export const COHERENCE_ISSUE_KINDS = [
  'orphan_aim',
  'unsupported_conclusion',
  'claim_inflation',
  'sample_size_drift',
  'term_drift',
] as const;
export const CoherenceIssueKindSchema = z.enum(COHERENCE_ISSUE_KINDS);
export type CoherenceIssueKind = z.infer<typeof CoherenceIssueKindSchema>;

export const COHERENCE_ISSUE_SEVERITIES = ['high', 'medium', 'low'] as const;
export const CoherenceIssueSeveritySchema = z.enum(COHERENCE_ISSUE_SEVERITIES);
export type CoherenceIssueSeverity = z.infer<typeof CoherenceIssueSeveritySchema>;

export const COHERENCE_ISSUE_STATUSES = ['open', 'resolved', 'ignored'] as const;
export const CoherenceIssueStatusSchema = z.enum(COHERENCE_ISSUE_STATUSES);
export type CoherenceIssueStatus = z.infer<typeof CoherenceIssueStatusSchema>;

export const ArgumentNodeSchema = z.object({
  id: z.string().min(1).max(160),
  chapterId: z.string().min(1).max(160),
  chapterTitle: z.string().min(1).max(320),
  chapterOrder: z.number().int().min(0).default(0),
  sessionId: z.string().min(1).max(160),
  kind: ArgumentNodeKindSchema,
  text: z.string().min(1).max(2000),
  modality: ArgumentModalitySchema,
  modalityTriggers: z.array(z.string().max(80)).max(12).optional(),
  sectionHeading: z.string().max(320).default('Introduction'),
  charOffset: z.number().int().min(0).default(0),
});
export type ArgumentNode = z.infer<typeof ArgumentNodeSchema>;

export const ArgumentEdgeSchema = z.object({
  id: z.string().min(1).max(200),
  fromId: z.string().min(1).max(160),
  toId: z.string().min(1).max(160),
  relation: ArgumentEdgeRelationSchema,
  confidence: z.number().min(0).max(1).optional(),
  rationale: z.string().max(600).optional(),
});
export type ArgumentEdge = z.infer<typeof ArgumentEdgeSchema>;

export const CoherenceGraphSchema = z.object({
  nodes: z.array(ArgumentNodeSchema),
  edges: z.array(ArgumentEdgeSchema),
});
export type CoherenceGraph = z.infer<typeof CoherenceGraphSchema>;

export const CoherenceIssueSchema = z.object({
  id: z.string().min(1).max(160),
  severity: CoherenceIssueSeveritySchema,
  kind: CoherenceIssueKindSchema,
  summary: z.string().min(1).max(1200),
  sourceChapterId: z.string().min(1).max(160),
  sourceChapterTitle: z.string().max(320).optional(),
  sourceSessionId: z.string().max(160).optional(),
  targetChapterId: z.string().max(160).optional(),
  targetChapterTitle: z.string().max(320).optional(),
  targetSessionId: z.string().max(160).optional(),
  sourceNodeId: z.string().max(160).optional(),
  targetNodeId: z.string().max(160).optional(),
  sourceSectionHeading: z.string().max(320).optional(),
  sourceCharOffset: z.number().int().min(0).optional(),
  targetSectionHeading: z.string().max(320).optional(),
  targetCharOffset: z.number().int().min(0).optional(),
  evidenceA: z.string().min(1).max(1600),
  evidenceB: z.string().max(1600).optional(),
  status: CoherenceIssueStatusSchema.default('open'),
  resolvedNote: z.string().max(600).optional(),
  updatedAt: z.number().int().nonnegative().optional(),
});
export type CoherenceIssue = z.infer<typeof CoherenceIssueSchema>;

export const CoherenceChapterSummarySchema = z.object({
  chapterId: z.string().min(1).max(160),
  sessionId: z.string().min(1).max(160),
  title: z.string().min(1).max(320),
  orderIndex: z.number().int().min(0),
  wordCount: z.number().int().min(0),
  contentHash: z.string().max(128),
  cached: z.boolean(),
  nodeCount: z.number().int().min(0),
});
export type CoherenceChapterSummary = z.infer<typeof CoherenceChapterSummarySchema>;

export const CoherenceRunStatsSchema = z.object({
  chaptersAnalyzed: z.number().int().min(0),
  cachedChapters: z.number().int().min(0),
  llmChapters: z.number().int().min(0),
  deterministicChapters: z.number().int().min(0),
  durationMs: z.number().nonnegative(),
  modelId: z.string().max(160),
  usedLlm: z.boolean(),
});
export type CoherenceRunStats = z.infer<typeof CoherenceRunStatsSchema>;

export const CoherenceRunRecordSchema = z.object({
  id: z.string().min(1).max(160),
  projectId: z.string().min(1).max(160),
  chaptersHash: z.string().min(1).max(128),
  graph: CoherenceGraphSchema,
  issues: z.array(CoherenceIssueSchema),
  chapters: z.array(CoherenceChapterSummarySchema).default([]),
  stats: CoherenceRunStatsSchema.optional(),
  createdAt: z.number().int().nonnegative(),
});
export type CoherenceRunRecord = z.infer<typeof CoherenceRunRecordSchema>;

export const CoherenceAnalyzeRequestSchema = z.object({
  modelId: z.string().trim().min(1).max(160).optional(),
  bypassCache: z.boolean().optional(),
  offlineOnly: z.boolean().optional(),
});
export type CoherenceAnalyzeRequest = z.infer<typeof CoherenceAnalyzeRequestSchema>;

export const CoherenceIssueUpdateRequestSchema = z.object({
  status: CoherenceIssueStatusSchema,
  resolvedNote: z.string().trim().max(600).optional(),
});
export type CoherenceIssueUpdateRequest = z.infer<typeof CoherenceIssueUpdateRequestSchema>;

export const CoherenceProgressStageSchema = z.enum([
  'loading',
  'deterministic',
  'extracting_chapters',
  'linking_graph',
  'saving',
  'done',
]);
export type CoherenceProgressStage = z.infer<typeof CoherenceProgressStageSchema>;

export interface CoherenceProgressEvent {
  stage: CoherenceProgressStage;
  percent: number;
  message: string;
  chapterIndex?: number;
  totalChapters?: number;
  chapterTitle?: string;
  cached?: boolean;
  run?: CoherenceRunRecord;
}

export interface CoherenceErrorEvent {
  error: string;
  aborted?: boolean;
}

export interface CoherenceLatestResponse {
  ok: true;
  project: {
    id: string;
    title: string;
    kind: string;
    chapterCount: number;
  };
  run: CoherenceRunRecord | null;
  stale: boolean;
}

export const ARGUMENT_NODE_KIND_META: Record<
  ArgumentNodeKind,
  {
    label: string;
    pluralLabel: string;
    shortLabel: string;
    columnIndex: number;
    description: string;
  }
> = {
  aim: {
    label: 'Aim',
    pluralLabel: 'Aims',
    shortLabel: 'AIM',
    columnIndex: 0,
    description: 'Research questions, hypotheses, and stated chapter objectives.',
  },
  method: {
    label: 'Method',
    pluralLabel: 'Methods',
    shortLabel: 'MTH',
    columnIndex: 1,
    description: 'Study designs, cohorts, instruments, and analytical procedures.',
  },
  result: {
    label: 'Result',
    pluralLabel: 'Results',
    shortLabel: 'RES',
    columnIndex: 2,
    description: 'Empirical findings, observed estimates, and hedged quantitative outcomes.',
  },
  conclusion: {
    label: 'Conclusion',
    pluralLabel: 'Conclusions',
    shortLabel: 'CON',
    columnIndex: 3,
    description: 'Synthesized claims, causal interpretations, and takeaway recommendations.',
  },
};

export const MODALITY_META: Record<
  ArgumentModality,
  {
    label: string;
    rank: number;
    description: string;
  }
> = {
  tentative: {
    label: 'Tentative',
    rank: 0,
    description: 'Hedged or exploratory wording (may, might, suggests, associated with).',
  },
  moderate: {
    label: 'Moderate',
    rank: 1,
    description: 'Measured empirical wording (indicates, shows, finds, supports).',
  },
  strong: {
    label: 'Strong',
    rank: 2,
    description: 'Definitive or causal wording (proves, establishes, causes, definitively reduces).',
  },
};

export const COHERENCE_ISSUE_KIND_META: Record<
  CoherenceIssueKind,
  {
    label: string;
    shortLabel: string;
    description: string;
  }
> = {
  orphan_aim: {
    label: 'Orphan Aims',
    shortLabel: 'Orphan Aim',
    description: 'Research aim or question introduced without a downstream method or empirical result.',
  },
  unsupported_conclusion: {
    label: 'Unsupported Conclusions',
    shortLabel: 'Unsupported',
    description: 'Conclusion claim not anchored to any extracted result node across chapters.',
  },
  claim_inflation: {
    label: 'Claim Inflation',
    shortLabel: 'Inflation',
    description: 'Tentative or hedged result escalated into a definitive or causal conclusion.',
  },
  sample_size_drift: {
    label: 'Sample Size Drift',
    shortLabel: 'Sample Drift',
    description: 'Cohort sample count shifts across chapters without an attrition or exclusion note.',
  },
  term_drift: {
    label: 'Term Drift',
    shortLabel: 'Term Drift',
    description: 'Abbreviation expansion, hyphenation, or construct naming shifts across chapters.',
  },
};

export const ARGUMENT_EDGE_RELATION_META: Record<
  ArgumentEdgeRelation,
  {
    label: string;
    tone: 'neutral' | 'positive' | 'danger';
  }
> = {
  addressed_by: { label: 'addressed by', tone: 'neutral' },
  yields: { label: 'yields', tone: 'neutral' },
  supports: { label: 'supports', tone: 'positive' },
  contradicts: { label: 'contradicts', tone: 'danger' },
  inflates: { label: 'inflates', tone: 'danger' },
};
