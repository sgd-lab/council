import type {
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  PrismaDecision,
} from '../../council/types';

export type MatrixSubMode = 'matrix' | 'prisma' | 'rob';

export type ExtractionCellStatus = 'extracted' | 'not_reported' | 'extraction_failed';

export type ExtractionCellWithStatus = ExtractionMatrixCell & {
  status?: ExtractionCellStatus;
  error?: string;
};

export interface MatrixRowEntry {
  row: EvidenceExtractionMatrix['rows'][number];
  evidence: EvidenceRecord;
}

export interface EditingCellState {
  evidenceId: string;
  columnId: string;
  value: string;
  confidence: ExtractionMatrixCell['confidence'];
}

export type ExtractionJobState =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ExtractionJobStatus {
  id: string;
  councilId: string;
  status: ExtractionJobState;
  model: string;
  totalCells: number;
  pendingCells: number;
  runningCells: number;
  completedCells: number;
  failedCells: number;
  verifiedCells: number;
  progressPct: number;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface ExtractionQueueCellRecord {
  jobId: string;
  evidenceId: string;
  columnId: string;
  status: 'pending' | 'running' | 'completed' | 'extraction_failed';
  retryCount: number;
  error?: string;
  value?: string;
  quote?: string;
  confidence?: ExtractionMatrixCell['confidence'];
  sourcePage?: number;
  humanVerified: boolean;
  updatedAt: string;
}

export type PrismaStage = 'title_abstract' | 'full_text';

export type PrismaExclusionReasonCode =
  | 'wrong_population'
  | 'wrong_intervention'
  | 'wrong_comparator'
  | 'wrong_outcome'
  | 'wrong_study_design'
  | 'duplicate'
  | 'insufficient_data'
  | 'full_text_unavailable'
  | 'other';

export interface PrismaDeduplicationPair {
  canonicalId?: string;
  duplicateId?: string;
  matchType?: string;
  keptId?: string;
  droppedId?: string;
  reason?: string;
  matchKey?: string;
}

export interface PrismaDeduplicationResult {
  totalInput?: number;
  identified?: number;
  uniqueCount?: number;
  duplicatesRemoved: number;
  keptIds?: string[];
  droppedIds?: string[];
  pairs?: PrismaDeduplicationPair[];
  auditLog?: PrismaDeduplicationPair[];
}

export interface Prisma2020Counts {
  identified: number;
  duplicatesRemoved: number;
  recordsScreened: number;
  recordsExcludedTitleAbstract: number;
  reportsSoughtForRetrieval: number;
  reportsNotRetrieved: number;
  reportsAssessedForEligibility: number;
  reportsExcludedFullText: number;
  fullTextExclusionReasons: Record<PrismaExclusionReasonCode, number>;
  studiesIncluded: number;
  maybeCount: number;
  unscreenedCount: number;
}

export interface PrismaStageDecisionRecord {
  evidenceId: string;
  stage: PrismaStage;
  decision: PrismaDecision;
  reviewerId?: string;
  exclusionReasonCode?: PrismaExclusionReasonCode;
  reason?: string;
  updatedAt?: string;
}

export interface Prisma2020State {
  records?: PrismaStageDecisionRecord[];
  stageDecisions?: Record<string, Record<string, PrismaStageDecisionRecord>>;
  decisions?: PrismaStageDecisionRecord[];
  updatedAt?: string;
}

export interface PrismaConflictItem {
  evidenceId: string;
  decisionA: PrismaDecision;
  decisionB: PrismaDecision;
  reasonA?: string;
  reasonB?: string;
}

export interface PrismaConflictReport {
  stage: PrismaStage;
  reviewerA: string;
  reviewerB: string;
  totalCompared: number;
  agreements: number;
  disagreements: number;
  percentAgreement: number;
  cohensKappa: number | null;
  kappaInterpretation: string;
  conflicts: PrismaConflictItem[];
}

export interface ActiveLearningCandidate {
  evidenceId: string;
  priorityScore: number;
  relevanceProbability: number;
  rank: number;
}

export interface ActiveLearningStoppingHeuristic {
  labeledCount: number;
  includedCount: number;
  excludedCount: number;
  unlabeledCount: number;
  consecutiveIrrelevantCount: number;
  consecutiveIrrelevantThreshold: number;
  estimatedRecall: number;
  shouldStop: boolean;
  reason: string;
}

export interface ActiveLearningRankingResult {
  rankedCandidates: ActiveLearningCandidate[];
  stoppingHeuristic: ActiveLearningStoppingHeuristic;
}

export type RiskOfBiasToolId = 'rob2' | 'robins_i' | 'nos_cohort' | 'nos_case_control';

export type RiskOfBiasJudgment =
  | 'low'
  | 'some_concerns'
  | 'moderate'
  | 'serious'
  | 'critical'
  | 'high'
  | 'no_information';

export interface RiskOfBiasDomainTemplate {
  id: string;
  label: string;
  shortLabel?: string;
  description?: string;
  allowedJudgments?: RiskOfBiasJudgment[];
  maxStars?: number;
}

export interface RiskOfBiasTemplate {
  tool: RiskOfBiasToolId;
  name: string;
  description?: string;
  studyDesign?: string;
  scoringMode?: 'judgment' | 'stars';
  maxTotalStars?: number;
  domains: RiskOfBiasDomainTemplate[];
  allowedJudgments?: RiskOfBiasJudgment[];
  starBased?: boolean;
}

export interface RiskOfBiasDomainRating {
  judgment?: RiskOfBiasJudgment;
  stars?: number;
  rationale?: string;
}

export interface RiskOfBiasAssessment {
  evidenceId: string;
  tool: RiskOfBiasToolId;
  domains: Record<string, RiskOfBiasDomainRating>;
  overallJudgment: RiskOfBiasJudgment;
  totalStars?: number;
  maxTotalStars?: number;
  maxStars?: number;
  notes?: string;
  assessor?: string;
  updatedAt?: string;
}

export interface RiskOfBiasTrafficLightSummary {
  tool: RiskOfBiasToolId;
  totalStudies: number;
  overallCounts: Record<string, number>;
  domainCounts: Record<string, Record<string, number>>;
}

export const CONFIDENCE_LABEL: Record<ExtractionMatrixCell['confidence'], string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  not_reported: 'Not reported',
};

export const CONFIDENCE_TONE: Record<ExtractionMatrixCell['confidence'], string> = {
  high: 'text-signal-done',
  medium: 'text-ink-secondary',
  low: 'text-signal-warn',
  not_reported: 'text-ink-faint',
};

export const CONFIDENCE_RANK: Record<ExtractionMatrixCell['confidence'], number> = {
  high: 3,
  medium: 2,
  low: 1,
  not_reported: 0,
};

export const PRISMA_EXCLUSION_REASON_OPTIONS: Array<{
  value: PrismaExclusionReasonCode;
  label: string;
}> = [
  { value: 'wrong_population', label: 'Wrong population' },
  { value: 'wrong_intervention', label: 'Wrong intervention' },
  { value: 'wrong_comparator', label: 'Wrong comparator' },
  { value: 'wrong_outcome', label: 'Wrong outcome' },
  { value: 'wrong_study_design', label: 'Wrong study design' },
  { value: 'duplicate', label: 'Duplicate record' },
  { value: 'insufficient_data', label: 'Insufficient data' },
  { value: 'full_text_unavailable', label: 'Full text unavailable' },
  { value: 'other', label: 'Other reason' },
];

export const DEFAULT_ROB_TEMPLATES: Record<RiskOfBiasToolId, RiskOfBiasTemplate> = {
  rob2: {
    tool: 'rob2',
    name: 'Cochrane RoB 2',
    description: 'Randomized controlled trials (5 domains)',
    domains: [
      { id: 'D1', label: 'Randomization process', shortLabel: 'D1 Randomization' },
      { id: 'D2', label: 'Deviations from intended interventions', shortLabel: 'D2 Deviations' },
      { id: 'D3', label: 'Missing outcome data', shortLabel: 'D3 Missing Data' },
      { id: 'D4', label: 'Measurement of the outcome', shortLabel: 'D4 Measurement' },
      { id: 'D5', label: 'Selection of the reported result', shortLabel: 'D5 Selection' },
    ],
    allowedJudgments: ['low', 'some_concerns', 'high', 'no_information'],
  },
  robins_i: {
    tool: 'robins_i',
    name: 'ROBINS-I',
    description: 'Non-randomized studies of interventions (7 domains)',
    domains: [
      { id: 'D1', label: 'Confounding', shortLabel: 'D1 Confounding' },
      { id: 'D2', label: 'Selection of participants', shortLabel: 'D2 Selection' },
      { id: 'D3', label: 'Classification of interventions', shortLabel: 'D3 Classification' },
      { id: 'D4', label: 'Deviations from intended interventions', shortLabel: 'D4 Deviations' },
      { id: 'D5', label: 'Missing data', shortLabel: 'D5 Missing' },
      { id: 'D6', label: 'Measurement of outcomes', shortLabel: 'D6 Measurement' },
      { id: 'D7', label: 'Selection of reported result', shortLabel: 'D7 Reporting' },
    ],
    allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
  },
  nos_cohort: {
    tool: 'nos_cohort',
    name: 'Newcastle-Ottawa (Cohort)',
    description: 'Cohort studies star rating (max 9 stars)',
    starBased: true,
    domains: [
      { id: 'selection', label: 'Selection', shortLabel: 'Selection', maxStars: 4 },
      { id: 'comparability', label: 'Comparability', shortLabel: 'Comparability', maxStars: 2 },
      { id: 'outcome', label: 'Outcome', shortLabel: 'Outcome', maxStars: 3 },
    ],
    allowedJudgments: ['low', 'some_concerns', 'high', 'no_information'],
  },
  nos_case_control: {
    tool: 'nos_case_control',
    name: 'Newcastle-Ottawa (Case-Control)',
    description: 'Case-control studies star rating (max 9 stars)',
    starBased: true,
    domains: [
      { id: 'selection', label: 'Selection', shortLabel: 'Selection', maxStars: 4 },
      { id: 'comparability', label: 'Comparability', shortLabel: 'Comparability', maxStars: 2 },
      { id: 'exposure', label: 'Exposure', shortLabel: 'Exposure', maxStars: 3 },
    ],
    allowedJudgments: ['low', 'some_concerns', 'high', 'no_information'],
  },
};

export const ROB_JUDGMENT_META: Record<
  RiskOfBiasJudgment,
  { label: string; short: string; badgeClass: string; dotClass: string }
> = {
  low: {
    label: 'Low risk',
    short: 'Low',
    badgeClass: 'bg-done-tint border-done-border text-signal-done',
    dotClass: 'bg-signal-done',
  },
  some_concerns: {
    label: 'Some concerns',
    short: 'Concerns',
    badgeClass: 'bg-warn-tint border-warn-border text-signal-warn',
    dotClass: 'bg-signal-warn',
  },
  moderate: {
    label: 'Moderate risk',
    short: 'Moderate',
    badgeClass: 'bg-warn-tint border-warn-border text-signal-warn',
    dotClass: 'bg-signal-warn',
  },
  serious: {
    label: 'Serious risk',
    short: 'Serious',
    badgeClass: 'bg-error-tint border-error-border text-signal-error',
    dotClass: 'bg-signal-error',
  },
  critical: {
    label: 'Critical risk',
    short: 'Critical',
    badgeClass: 'bg-error-tint border-error-border text-signal-error',
    dotClass: 'bg-signal-error',
  },
  high: {
    label: 'High risk',
    short: 'High',
    badgeClass: 'bg-error-tint border-error-border text-signal-error',
    dotClass: 'bg-signal-error',
  },
  no_information: {
    label: 'No information',
    short: 'N/I',
    badgeClass: 'bg-desk border-hairline text-ink-muted',
    dotClass: 'bg-ink-faint',
  },
};
