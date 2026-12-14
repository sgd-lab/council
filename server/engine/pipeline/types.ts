import type {
  ChatMessage,
  CouncilMember,
  CouncilSession,
  EvidenceRecord,
  MemberRole,
  ResearchMode,
  ResearchProviderId,
  ResearchTopicBranch,
  ThinkingLevelOption,
} from '../../../src/council/types';
import type { getResearchModeProfile } from '../../../src/council/researchMode';
import type { SubAgentAllocationPlan } from '../../../src/council/subAgentAllocator';
import type {
  executeParallelResearchBatch,
  ParallelBatchTask,
} from '../../researchMesh';
import type { ResearchPlanSchemaOutput } from '../researchPlan';
import type {
  callWithBoundedContinuation,
  ModelGenerationResult,
} from '../modelGateway';
import type { MultiPartResearchPlan } from '../multiPartPlanner';
import type {
  ParsedSubAgentDirective,
  PlannedSubAgent,
} from '../swarmAllocation';

export interface ChatResearchPipelineOptions {
  targetedResearchMode?: boolean;
  subAgentCount?: number;
  pinnedModel?: string;
}

export interface PipelineMetrics {
  runStartMs: number;
  totalDeepPagesRead: number;
  totalImagesFound: number;
  gapFillRuns: number;
  scoutBriefsCount: number;
  academicPapersIndexed: number;
  citationGraphExpanded: number;
  scoutRoundsCompleted: number;
  chaptersDrafted: number;
  remediationApplied: boolean;
}

export interface PipelineDeps {
  broadcastSession: (session: CouncilSession, options?: { immediate?: boolean }) => void;
  addPieceToCouncil: (
    session: CouncilSession,
    params: {
      name: string;
      role: MemberRole;
      title?: string;
      brief: string;
      model?: string;
      modelRationale?: string;
      parentAgent?: string;
      channels?: string[];
      addedBy?: string;
      skipWake?: boolean;
    },
  ) => CouncilMember[];
  getScopedDocIds: (councilId: string) => string[] | undefined;
  activeRunControllers: Map<string, AbortController>;
}

export interface PipelineContext {
  session: CouncilSession;
  userPrompt: string;
  assistantMsg: ChatMessage | undefined;
  model: string;
  thinkingLevel: ThinkingLevelOption;
  researchMode: ResearchMode;
  modeProfile: ReturnType<typeof getResearchModeProfile>;
  isFollowUp: boolean;
  targetedResearchMode?: boolean;
  explicitSubAgentCount?: number;
  explicitPinnedModel?: string;
  controller: AbortController;
  signal: AbortSignal;
  scopedDocIds?: string[];
  coordinator: CouncilMember | undefined;
  monitor: CouncilMember | undefined;
  fastHelperModel: string;
  activePool: ResearchProviderId[];
  academicEngines: ResearchProviderId[];
  providersUsedSet: Set<ResearchProviderId>;
  metrics: PipelineMetrics;
  deps: PipelineDeps;
  logMonitor: (text: string) => void;
  resetWorkingPieces: () => void;
  setStage: (
    stage: CouncilSession['orchestrationStage'],
    statusText?: string,
    immediateSave?: boolean,
  ) => void;
  handleStopped: () => void;
}

export interface PlanningStageResult {
  plan: ResearchPlanSchemaOutput;
  planRes: ModelGenerationResult;
  validBranches: ResearchPlanSchemaOutput['branches'];
  polishedTitle: string;
  topicBranches: ResearchTopicBranch[];
  allocationPlan: SubAgentAllocationPlan;
  assignmentByAgent: Map<string, SubAgentAllocationPlan['assignmentList'][number]>;
  modelNameById: Map<string, string>;
  plannedAuthorName: string;
  plannedAuditorName: string;
  useChapterAuthors: boolean;
  chapterAuthorSpecList: Array<{
    branchId: string;
    name: string;
    role: 'author';
    title: string;
  }>;
  vaultInjectedCount: number;
  scoutByBranchId: Map<string, CouncilMember>;
  branchCollectedIds: Map<string, string[]>;
  referencedWorkIdsByEvId: Map<string, string[]>;
  round1Tasks: ParallelBatchTask[];
  multiPartPlan?: MultiPartResearchPlan;
  subAgentDirective?: ParsedSubAgentDirective;
  plannedRoster?: PlannedSubAgent[];
}

export interface ScoutStageResult {
  scoutBriefSections: string[];
  scoutBriefByBranchId: Map<string, string>;
  safeIngestOutcomes: (
    outcomes: Awaited<ReturnType<typeof executeParallelResearchBatch>>,
  ) => void;
}

export interface SynthesisStageResult {
  leadAuthor: CouncilMember;
  auditorPiece: CouncilMember;
  finalTitle: string;
  cleanedReport: string;
  citedIds: string[];
  reportRes: Awaited<ReturnType<typeof callWithBoundedContinuation>>;
  sanitized: {
    markdown: string;
    keptVisuals: number;
    keptCharts: number;
    keptDiagrams: number;
    keptFigures: number;
    droppedBlocks: number;
  };
  totalInteractiveVisuals: number;
  reportTruncated: boolean;
  validEvidenceIds: Set<string>;
  allowedImageUrls: Set<string>;
  buildTruncationWarning: () => string;
}

export type EvidenceRecordRef = EvidenceRecord;
