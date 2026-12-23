import { z } from 'zod';

/**
 * Core five scholarly dimensions used to compare a planned research idea
 * against existing literature ("Has My Idea Already Been Done?").
 */
export const IDEA_FACETS = [
  'question',
  'population',
  'method',
  'setting',
  'outcome',
] as const;

export const IdeaFacetSchema = z.enum(IDEA_FACETS);
export type IdeaFacet = z.infer<typeof IdeaFacetSchema>;

export const OVERLAP_STATUSES = [
  'same',
  'partly_same',
  'different',
  'unknown',
] as const;

export const OverlapStatusSchema = z.enum(OVERLAP_STATUSES);
export type OverlapStatus = z.infer<typeof OverlapStatusSchema>;

export interface IdeaFacetMeta {
  readonly id: IdeaFacet;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly placeholder: string;
  readonly weight: number;
}

export const IDEA_FACET_META: Record<IdeaFacet, IdeaFacetMeta> = {
  question: {
    id: 'question',
    label: 'Research Question',
    shortLabel: 'Question',
    description: 'Core hypothesis, causal claim, or central problem being investigated.',
    placeholder: 'e.g. Does intermittent sleep extension reduce burnout in shift workers?',
    weight: 0.28,
  },
  population: {
    id: 'population',
    label: 'Population / Corpus',
    shortLabel: 'Population',
    description: 'Study subjects, species, dataset, model family, or target cohort.',
    placeholder: 'e.g. Early-career ICU nurses across tertiary hospitals',
    weight: 0.2,
  },
  method: {
    id: 'method',
    label: 'Method / Intervention',
    shortLabel: 'Method',
    description: 'Experimental design, algorithm, assay, econometric strategy, or intervention.',
    placeholder: 'e.g. Stepped-wedge cluster randomized controlled trial with actigraphy',
    weight: 0.22,
  },
  setting: {
    id: 'setting',
    label: 'Setting / Context',
    shortLabel: 'Setting',
    description: 'Geographic, clinical, institutional, temporal, or computational environment.',
    placeholder: 'e.g. Public acute-care wards during rotating 12-hour night shifts',
    weight: 0.14,
  },
  outcome: {
    id: 'outcome',
    label: 'Outcome / Measure',
    shortLabel: 'Outcome',
    description: 'Primary endpoints, evaluation metrics, biomarkers, or downstream effects.',
    placeholder: 'e.g. Maslach Burnout Inventory emotional exhaustion score and medication error rate',
    weight: 0.16,
  },
};

export const OVERLAP_STATUS_WEIGHTS: Record<OverlapStatus, number> = {
  same: 1.0,
  partly_same: 0.5,
  different: 0.0,
  unknown: 0.12,
};

export interface OverlapStatusMeta {
  readonly status: OverlapStatus;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const OVERLAP_STATUS_META: Record<OverlapStatus, OverlapStatusMeta> = {
  same: {
    status: 'same',
    label: 'Same',
    shortLabel: 'Same',
    description: 'Closely matches this facet of your planned idea based on verbatim source evidence.',
  },
  partly_same: {
    status: 'partly_same',
    label: 'Partly Same',
    shortLabel: 'Partly',
    description: 'Overlaps substantially on this facet but differs in scope, detail, or framing.',
  },
  different: {
    status: 'different',
    label: 'Different',
    shortLabel: 'Diff',
    description: 'Clearly distinct from your planned idea on this facet based on source text.',
  },
  unknown: {
    status: 'unknown',
    label: 'Unknown',
    shortLabel: 'Unknown',
    description: 'Insufficient verbatim evidence in the retrieved abstract/text to classify.',
  },
};

export const NoveltyCellSchema = z.object({
  status: OverlapStatusSchema,
  explanation: z.string().trim().min(1).max(1200),
  verbatimPassage: z.string().max(1800),
  sourcePage: z.number().int().min(1).max(50_000).optional(),
  confidence: z.number().min(0).max(1),
  /** True when `verbatimPassage` was verified as a literal substring of the paper's source text. */
  grounded: z.boolean().optional(),
});

export type NoveltyCell = z.infer<typeof NoveltyCellSchema>;

export const NoveltyCellsRecordSchema = z.object({
  question: NoveltyCellSchema,
  population: NoveltyCellSchema,
  method: NoveltyCellSchema,
  setting: NoveltyCellSchema,
  outcome: NoveltyCellSchema,
});

export type NoveltyCellsRecord = Record<IdeaFacet, NoveltyCell>;

export const DecomposedFacetsSchema = z.object({
  question: z.string().trim().min(1).max(800),
  population: z.string().trim().min(1).max(800),
  method: z.string().trim().min(1).max(800),
  setting: z.string().trim().min(1).max(800),
  outcome: z.string().trim().min(1).max(800),
});

export type DecomposedFacets = Record<IdeaFacet, string>;

export const NoveltyCandidatePaperSchema = z.object({
  paperId: z.string().trim().min(1).max(256),
  title: z.string().trim().min(1).max(600),
  authors: z.array(z.string().trim().min(1).max(200)).max(60),
  year: z.number().int().min(1800).max(2100).nullable(),
  venue: z.string().max(400),
  doi: z.string().max(200).nullable(),
  citationCount: z.number().int().min(0).nullable(),
  url: z.string().max(1200),
  cells: NoveltyCellsRecordSchema,
  overallOverlapScore: z.number().min(0).max(1),
  /** Optional local Library/RAG Vault document ID for one-click "Open in PDF Viewer". */
  vaultDocId: z.string().trim().min(1).max(160).optional(),
  /** Optional OpenAlex work ID (e.g. W2741809807) for one-click "Add to Citation Graph". */
  openAlexId: z.string().trim().min(1).max(120).optional(),
  /** Provenance tag indicating retrieval channel ('vault' | 'openalex' | 'semantic_scholar' | 'citation_graph' | 'crossref' | 'pubmed' | 'arxiv'). */
  sourceChannel: z.string().trim().max(80).optional(),
  /** Whether the paper came from 1-hop backward/forward citation expansion. */
  citationRelation: z.enum(['seed', 'reference', 'cited_by', 'related', 'vault']).optional(),
});

export type NoveltyCandidatePaper = z.infer<typeof NoveltyCandidatePaperSchema>;

export const NoveltyReportSchema = z.object({
  id: z.string().trim().min(1).max(128),
  sessionId: z.string().trim().min(1).max(160),
  rawIdea: z.string().trim().min(1).max(12_000),
  decomposedFacets: DecomposedFacetsSchema,
  searchQueries: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
  candidates: z.array(NoveltyCandidatePaperSchema),
  residualNoveltyBullets: z.array(z.string().trim().min(1).max(800)).max(16),
  suggestedContributionWording: z.string().trim().min(1).max(4_000),
  createdAt: z.number().int().nonnegative(),
  /** Metadata about cache reuse and retrieval breadth. */
  meta: z
    .object({
      modelId: z.string().max(160),
      fromCache: z.boolean(),
      cacheTier: z.enum(['l1', 'l2', 'miss']).optional(),
      retrievedTotal: z.number().int().nonnegative(),
      deduplicatedTotal: z.number().int().nonnegative(),
      graphExpandedCount: z.number().int().nonnegative(),
      vaultMatchedCount: z.number().int().nonnegative(),
      usedFallbackScoring: z.boolean(),
      durationMs: z.number().nonnegative(),
    })
    .optional(),
});

export type NoveltyReport = z.infer<typeof NoveltyReportSchema>;

export const NOVELTY_PROGRESS_STAGES = [
  'decomposing',
  'searching',
  'expanding_graph',
  'scoring_papers',
  'synthesizing',
  'done',
] as const;

export const NoveltyProgressStageSchema = z.enum(NOVELTY_PROGRESS_STAGES);
export type NoveltyProgressStage = z.infer<typeof NoveltyProgressStageSchema>;

export const NoveltyProgressEventSchema = z.object({
  stage: NoveltyProgressStageSchema,
  percent: z.number().min(0).max(100),
  message: z.string().min(1).max(400),
  detail: z.string().max(400).optional(),
  decomposedFacets: DecomposedFacetsSchema.optional(),
  searchQueries: z.array(z.string()).optional(),
  counts: z
    .object({
      vaultHits: z.number().int().nonnegative().optional(),
      academicHits: z.number().int().nonnegative().optional(),
      graphHits: z.number().int().nonnegative().optional(),
      scoredPapers: z.number().int().nonnegative().optional(),
      totalToScore: z.number().int().nonnegative().optional(),
    })
    .optional(),
  report: NoveltyReportSchema.optional(),
});

export type NoveltyProgressEvent = z.infer<typeof NoveltyProgressEventSchema>;

export const NoveltyErrorEventSchema = z.object({
  error: z.string().min(1).max(1000),
  code: z.string().max(80).optional(),
  aborted: z.boolean().optional(),
});

export type NoveltyErrorEvent = z.infer<typeof NoveltyErrorEventSchema>;

export const NoveltyAnalyzeRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(160).optional(),
  rawIdea: z.string().trim().min(10, 'Describe your planned idea in at least 10 characters.').max(12_000),
  overrideFacets: DecomposedFacetsSchema.partial().optional(),
  modelId: z.string().trim().min(1).max(160).optional(),
  maxCandidates: z.number().int().min(3).max(25).optional(),
  bypassCache: z.boolean().optional(),
  offlineOnly: z.boolean().optional(),
});

export type NoveltyAnalyzeRequest = z.infer<typeof NoveltyAnalyzeRequestSchema>;

export const NoveltyInsertWordingRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(160).optional(),
  customWording: z.string().trim().min(10).max(6_000).optional(),
  sectionHeading: z.string().trim().min(1).max(160).optional(),
});

export type NoveltyInsertWordingRequest = z.infer<typeof NoveltyInsertWordingRequestSchema>;

export interface NoveltyAnalysisRecord {
  id: string;
  sessionId: string;
  ideaHash: string;
  report: NoveltyReport;
  createdAt: number;
}
