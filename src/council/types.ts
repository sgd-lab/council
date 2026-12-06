export type ChessPiece =
  | 'king'
  | 'queen'
  | 'rook'
  | 'knight'
  | 'bishop'
  | 'pawn'
  | 'sentinel'
  | 'scribe';

export type MemberRole =
  | 'coordinator'
  | 'strategist'
  | 'author'
  | 'scout'
  | 'auditor'
  | 'extractor'
  | 'monitor'
  | 'narrator';

export type MemberState =
  | 'waiting'
  | 'working'
  | 'stopped'
  | 'stalled'
  | 'killed';

export type WakeMode = 'mentions' | 'any';

export type WorkspaceIsolation = 'inherit' | 'section_lock' | 'branch';

export type ThinkingLevelOption =
  | 'AUTO'
  | 'ULTRA_FAST'
  | 'FAST'
  | 'MINIMAL'
  | 'LOW'
  | 'MEDIUM'
  | 'HIGH'
  | 'XHIGH'
  | 'MAX'
  | 'ON'
  | 'OFF'
  | (string & {});

export type LlmProviderId = 'gemini' | 'subq' | 'coarena' | 'crowllm';

export type ApiKeyProviderId =
  | LlmProviderId
  | 'tavily'
  | 'perplexity'
  | 'xai'
  | 'tinyfish'
  | 'brave'
  | 'exa'
  | 'firecrawl';

export type ReasoningMode = 'effort' | 'toggle' | 'fixed' | 'none';

export type ReasoningSource =
  | 'user_override'
  | 'provider_api'
  | 'models_dev'
  | 'snapshot'
  | 'unknown';

export type ReasoningOverrideMode = 'auto' | 'effort' | 'toggle' | 'fixed' | 'none';

export interface ReasoningSupport {
  supported: boolean;
  mode: ReasoningMode;
  levels: string[];
  default: string | null;
  source: ReasoningSource;
}

export interface ReasoningOverrideEntry {
  mode: ReasoningOverrideMode;
  levels?: string[];
  updatedAt: string;
}

export interface ProviderKeySummary {
  id: ApiKeyProviderId;
  name: string;
  category: 'llm' | 'search';
  envVar: string;
  baseUrl?: string;
  consoleUrl: string;
  description: string;
  configured: boolean;
  source: 'vault' | 'env' | 'none';
  maskedKey: string | null;
  rpmLimit: number;
  concurrencyLimit: number;
  defaultRpm: number;
  defaultConcurrency: number;
  hasLimitOverride: boolean;
  updatedAt?: string;
}

export interface LlmProviderStatus {
  id: LlmProviderId;
  name: string;
  envVar: string;
  baseUrl?: string;
  consoleUrl: string;
  description: string;
  configured: boolean;
  keySource: 'vault' | 'env' | 'none';
  maskedKey: string | null;
  modelCount: number;
  freeModelCount: number;
  rpmLimit: number;
  rpmUsed: number;
  remainingRpm: number;
  inFlight: number;
  concurrencyLimit: number;
  limitSource: 'headers' | 'custom' | 'default';
  cooldownUntil?: string;
  lastLatencyMs?: number;
  lastError?: string;
  health: 'healthy' | 'degraded' | 'cooldown' | 'unconfigured';
}

export interface KeyTestResult {
  ok: boolean;
  providerId: ApiKeyProviderId;
  latencyMs: number;
  message: string;
  discoveredModels?: number;
  sampleModels?: string[];
  detectedRpmLimit?: number;
  detectedRemainingRpm?: number;
}

export type ResearchProviderId =
  | 'google_search'
  | 'context_dev'
  | 'tavily'
  | 'perplexity'
  | 'xai'
  | 'tinyfish'
  | 'brave'
  | 'exa'
  | 'firecrawl'
  | 'openalex'
  | 'arxiv'
  | 'pubmed'
  | 'crossref';

export type ProviderRoutingMode = 'auto' | ResearchProviderId;

export interface ProviderRoutingPolicy {
  mode: ProviderRoutingMode;
  enabledProviders: ResearchProviderId[];
  fallbackToGoogleSearch: boolean;
}

export interface ResearchProviderStatus {
  id: ResearchProviderId;
  name: string;
  envVar: string;
  configured: boolean;
  builtIn?: boolean;
  endpoint: string;
  specialty: string;
  capabilities: string[];
  rpmLimit: number;
  rpmUsed: number;
  concurrencyLimit: number;
  cooldownUntil?: string;
  lastLatencyMs?: number;
  lastError?: string;
}

export type AgentStepKind =
  | 'dispatch'
  | 'model_selection'
  | 'thinking'
  | 'search'
  | 'page_read'
  | 'processing'
  | 'audit_check'
  | 'handoff'
  | 'response'
  | 'error';

export interface AgentSearchSourceItem {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
  evidenceId?: string;
}

export interface AgentPageReadItem {
  title: string;
  url: string;
  domain: string;
  wordCount?: number;
  excerpt?: string;
  hasImage?: boolean;
  evidenceId?: string;
}

export interface AgentModelAssignmentEntry {
  agentName: string;
  role: MemberRole;
  model: string;
  shortLabel: string;
  provider: LlmProviderId;
  rationale: string;
}

export interface AgentAuditCheckItem {
  claimText: string;
  evidenceId: string;
  verdict: CitationVerdict;
  note: string;
}

export interface AgentTurnEntry {
  id: string;
  timestamp: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  text: string;
  kind?: AgentStepKind;
  title?: string;
  model?: string;
  durationMs?: number;
  parentAgent?: string;
  thinkingText?: string;
  searchQuery?: string;
  searchProvider?: string;
  searchResults?: AgentSearchSourceItem[];
  pagesRead?: AgentPageReadItem[];
  handoffTarget?: string;
  handoffArtifactTitle?: string;
  handoffReportMarkdown?: string;
  modelPool?: Array<{ id: string; shortLabel: string; provider: LlmProviderId; tier: string }>;
  modelAssignments?: AgentModelAssignmentEntry[];
  auditItems?: AgentAuditCheckItem[];
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: unknown;
}

export type AgentActivityKind =
  | 'delegation'
  | 'thinking'
  | 'search'
  | 'read'
  | 'draft'
  | 'audit'
  | 'handoff_report'
  | 'synthesis'
  | 'error';

export interface AgentActivitySource {
  title: string;
  url: string;
  domain: string;
}

export interface AgentActivityEvent {
  id: string;
  timestamp: string;
  agentName: string;
  role: MemberRole;
  model: string;
  kind: AgentActivityKind;
  status: 'running' | 'done' | 'error';
  title: string;
  detail?: string;
  thoughtText?: string;
  searchQuery?: string;
  provider?: string;
  sources?: AgentActivitySource[];
  targetAgent?: string;
  sectionSlug?: string;
  wordCount?: number;
  citationCount?: number;
  durationMs?: number;
}

export interface CouncilMember {
  name: string;
  groupPrefix?: string;
  parentAgent?: string;
  modelRationale?: string;
  currentAction?: string;
  lastThought?: string;
  lastSearchQuery?: string;
  handoffStatus?: 'assigned' | 'working' | 'submitted' | 'integrated';
  chessPiece: ChessPiece;
  role: MemberRole;
  title: string;
  brief: string;
  state: MemberState;
  model: string;
  channels: string[];
  ownedSections: string[];
  workspace: WorkspaceIsolation;
  wakeMode: WakeMode;
  waitSince: number;
  lastReadSeq: number;
  lastPostSeq: number | null;
  lastPostTime: string | null;
  addedBy: string;
  addedAt: string;
  forkedFrom?: string;
  quotaWarning?: string;
  lastError?: string;
  turnCount: number;
  conversation: AgentTurnEntry[];
}

export interface CouncilChannel {
  name: string;
  topic: string;
  createdBy: string;
  createdAt: string;
  archived: boolean;
}

export interface BoardMessage {
  seq: number;
  channel: string;
  author: string;
  text: string;
  timestamp: string;
  mentions: string[];
  channelMentions: string[];
  isAll: boolean;
  isDone: boolean;
  isStall: boolean;
  isQuota: boolean;
  isFeedback: boolean;
  isDefaultFeedback: boolean;
  feedbackBody?: string;
  refs: number[];
}

export type EvidenceProviderId = ResearchProviderId | 'vault_rag';

export interface EvidenceRecord {
  id: string;
  provider: EvidenceProviderId;
  requestedProvider?: ProviderRoutingMode;
  fallbackUsed?: boolean;
  query: string;
  url: string;
  title: string;
  rawSnippet: string;
  fullTextExcerpt?: string;
  pageWordCount?: number;
  imageUrl?: string;
  imageCaption?: string;
  extractedFacts: string[];
  retrievedBy: string;
  retrievedAt: string;
  publishedDate?: string;
  vaultDocId?: string;
  vaultPageNumber?: number;
  vaultChunkId?: string;
  doi?: string;
  authors?: string[];
  venue?: string;
  publicationYear?: number;
  citationCount?: number;
  openAlexId?: string;
  arxivId?: string;
  pmid?: string;
  isOpenAccess?: boolean;
  isRetracted?: boolean;
  citationHop?: number;
  citationRelation?: 'seed' | 'reference' | 'cited_by';
  citedFromEvidenceId?: string;
}

export type CitationVerdict = 'verified' | 'unsupported' | 'contradicted' | 'pending';

export interface CitationCheck {
  id: string;
  sectionSlug: string;
  claimText: string;
  evidenceId: string;
  verdict: CitationVerdict;
  auditor: string;
  auditorNote: string;
  checkedAt: string;
  boardSeq?: number;
}

export interface ManuscriptSection {
  slug: string;
  title: string;
  owner: string;
  order: number;
  status: 'queued' | 'drafting' | 'in_audit' | 'verified';
  content: string;
  wordCount: number;
  evidenceIds: string[];
  updatedAt: string;
  revision: number;
}

export interface ResearchTopicBranch {
  id: string;
  topic: string;
  subtopics: string[];
  researchQuestions?: string[];
  assignedScout: string;
  providerHint?: ResearchProviderId;
  roundsCompleted?: number;
  totalRounds?: number;
  status: 'planned' | 'researching' | 'synthesized';
}

export type ResearchMode = 'fast' | 'deep';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  researchMode?: ResearchMode;
  thinkingSummary?: string;
  topicPlan?: {
    mainThesis: string;
    branches: ResearchTopicBranch[];
  };
  researchStats?: {
    sourcesIndexed: number;
    pagesDeepRead: number;
    gapFillRuns: number;
    providersUsed: ResearchProviderId[];
    imagesFound: number;
    elapsedMs?: number;
    scoutBriefsCount?: number;
    remediationApplied?: boolean;
    academicPapersIndexed?: number;
    citationGraphExpanded?: number;
    scoutRoundsCompleted?: number;
    chaptersDrafted?: number;
    matrixRowsCount?: number;
    stormBlindSpotsCount?: number;
  };
  reportUpdated?: boolean;
  stage?: 'planning' | 'researching' | 'synthesizing' | 'auditing' | 'done' | 'stopped' | 'error';
}

export interface FinalReportDocument {
  title: string;
  markdown: string;
  updatedAt: string;
  revision: number;
  wordCount: number;
  editedByUser?: boolean;
}

export type OrchestrationStage =
  | 'idle'
  | 'planning'
  | 'researching'
  | 'synthesizing'
  | 'auditing'
  | 'done'
  | 'stopped'
  | 'error';

export type WorkstreamState =
  | 'queued'
  | 'active'
  | 'blocked'
  | 'review'
  | 'done'
  | 'failed';

export type AttentionKind =
  | 'decision'
  | 'failure'
  | 'review'
  | 'stuck'
  | 'quota'
  | 'error'
  | 'fyi';

export type AttentionSeverity = 'high' | 'med' | 'low';

export interface NarratorRef {
  seq?: number;
  member?: string;
}

export interface NarratorAction {
  type: 'open_conv' | 'board_post' | 'url' | 'file';
  target: string | number;
  label: string;
}

export interface NarratorShortCopy {
  title: string;
  line: string;
}

export interface NarratorAttentionItem {
  id: string;
  kind: AttentionKind;
  severity: AttentionSeverity;
  title: string;
  why: string;
  short: NarratorShortCopy;
  refs: NarratorRef[];
  actions: NarratorAction[];
}

export interface NarratorWorkstream {
  id: string;
  title: string;
  owners: string[];
  state: WorkstreamState;
  note: string;
  channel?: string;
  progress?: { done: number; total: number };
  short: NarratorShortCopy;
  refs: NarratorRef[];
}

export interface NarratorThread {
  id: string;
  title: string;
  goal: string;
  now: string;
  workstreams: string[];
  attention: string[];
}

export interface NarratorView {
  version: 1;
  as_of_seq: number;
  updated_at: string;
  goal: {
    title: string;
    line: string;
  };
  headline: string;
  running_summary: string;
  phase: {
    label: string;
    index: number;
    total: number;
  };
  threads: NarratorThread[];
  workstreams: NarratorWorkstream[];
  attention: NarratorAttentionItem[];
  milestones: Array<{ id: string; text: string; refs: NarratorRef[] }>;
  risks: Array<{ id: string; text: string; refs: NarratorRef[] }>;
  now: Record<string, string>;
  feedback_ack?: {
    through_seq: number;
    text: string;
  };
}

export interface MonitorState {
  cronActive: boolean;
  dormant: boolean;
  intervalSeconds: number;
  tickCount: number;
  quietTicks: number;
  lastTickAt: string | null;
  lastStallSignature: string | null;
  alertsForCurrentStall: number;
  ticksSinceLastAlert: number;
  repingedMembers: string[];
}

export interface ModelCatalogEntry {
  id: string;
  provider?: LlmProviderId;
  label: string;
  shortLabel: string;
  description?: string;
  tier: 'default' | 'fast' | 'deep';
  requiresPaidKey?: boolean;
  isFree?: boolean;
  supportedThinkingLevels: ThinkingLevelOption[];
  defaultThinkingLevel: ThinkingLevelOption;
  reasoningSupport?: ReasoningSupport;
  reasoningOverride?: ReasoningOverrideEntry;
  rateLimit?: {
    rpmLimit: number;
    concurrencyLimit: number;
    source: 'headers' | 'custom' | 'default';
  };
  quotaRemaining: number;
  quotaResets: string;
  quotaNote?: string;
  available: boolean;
  discoveredLive?: boolean;
  visibleInChat?: boolean;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
}

export interface ModelCatalogMeta {
  visibleModelIds: string[];
  maxVisibleModels: number;
  lastRefreshedAt: string;
  source: 'live_api' | 'curated_fallback';
  totalDiscovered: number;
  geminiConfigured?: boolean;
  subqConfigured?: boolean;
  subqCount?: number;
  coarenaConfigured?: boolean;
  coarenaCount?: number;
  crowllmConfigured?: boolean;
  crowllmCount?: number;
  modelsDevSource?: 'live_cache' | 'snapshot' | 'none';
  modelsDevUpdatedAt?: string | null;
  refreshError?: string;
}

export interface ExtractionMatrixColumn {
  id: string;
  label: string;
  description: string;
  isCustom?: boolean;
}

export interface ExtractionMatrixCell {
  value: string;
  quote?: string;
  confidence: 'high' | 'medium' | 'low' | 'not_reported';
}

export interface ExtractionMatrixRow {
  evidenceId: string;
  cells: Record<string, ExtractionMatrixCell>;
}

export interface EvidenceExtractionMatrix {
  generatedAt: string;
  model?: string;
  columns: ExtractionMatrixColumn[];
  rows: ExtractionMatrixRow[];
}

export interface StormPersonaCritique {
  id: string;
  personaName: string;
  disciplineLens: string;
  model: string;
  coreThesisChallenge: string;
  keyCritiques: Array<{
    point: string;
    severity: 'high' | 'medium' | 'low';
    citedEvidenceIds: string[];
  }>;
  probingQuestions: string[];
  recommendedQueries: string[];
}

export interface StormBlindSpot {
  id: string;
  title: string;
  description: string;
  raisedBy: string;
  severity: 'high' | 'medium' | 'low';
  suggestedQuery?: string;
  addressedInGapFill?: boolean;
}

export interface StormRoundtableData {
  generatedAt: string;
  focusPrompt?: string;
  personas: StormPersonaCritique[];
  consensusPoints: string[];
  unresolvedTensions: Array<{
    topic: string;
    positionA: string;
    positionB: string;
    evidenceIds: string[];
  }>;
  blindSpots: StormBlindSpot[];
  targetedFollowUpQueries: string[];
}

export type ChatIntentKind =
  | 'chat'
  | 'resume_or_configure'
  | 'edit_report'
  | 'verify_or_audit'
  | 'deep_research';

export interface SessionModelPolicy {
  allowedModelIds?: string[];
  subAgentAllowedModelIds?: string[];
  blockedProviders?: LlmProviderId[];
  preferredProvider?: LlmProviderId;
  note?: string;
}

export interface CouncilSession {
  id: string;
  title: string;
  researchBrief: string;
  status: 'active' | 'stalled' | 'done';
  orchestrationStage: OrchestrationStage;
  createdAt: string;
  updatedAt: string;
  defaultModel: string;
  defaultThinkingLevel: ThinkingLevelOption;
  researchMode?: ResearchMode;
  boardSeq: number;
  channels: CouncilChannel[];
  members: CouncilMember[];
  board: BoardMessage[];
  sections: ManuscriptSection[];
  evidence: EvidenceRecord[];
  citations: CitationCheck[];
  chat: ChatMessage[];
  liveActivities?: AgentActivityEvent[];
  report: FinalReportDocument;
  extractionMatrix?: EvidenceExtractionMatrix;
  stormRoundtable?: StormRoundtableData;
  view: NarratorView;
  prefs: string[];
  monitor: MonitorState;
  providerPolicy: ProviderRoutingPolicy;
  modelPolicy?: SessionModelPolicy;
  lastFailedPrompt?: string;
}

export interface CouncilSummary {
  id: string;
  title: string;
  status: 'active' | 'stalled' | 'done';
  orchestrationStage: OrchestrationStage;
  updatedAt: string;
  memberCount: number;
  boardSeq: number;
  sectionCount: number;
  wordCount: number;
  verifiedCitations: number;
  totalCitations: number;
}

export interface SearchQueryResult {
  requestedProvider: ProviderRoutingMode;
  usedProvider: ResearchProviderId;
  fallbackUsed: boolean;
  fallbackReason?: string;
  latencyMs: number;
  query: string;
  results: Array<{
    title: string;
    url: string;
    snippet: string;
    publishedDate?: string;
    facts: string[];
    doi?: string;
    authors?: string[];
    venue?: string;
    publicationYear?: number;
    citationCount?: number;
    openAlexId?: string;
    arxivId?: string;
    pmid?: string;
    isOpenAccess?: boolean;
    isRetracted?: boolean;
    referencedWorkIds?: string[];
  }>;
}
