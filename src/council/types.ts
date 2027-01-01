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

/**
 * Universal provider IDs. `ollama`, `lmstudio` are local (no key required, $0 cost);
 * `custom` is any user-supplied OpenAI-compatible base URL (+ optional key).
 */
export type LlmProviderId =
  | 'gemini'
  | 'subq'
  | 'coarena'
  | 'crowllm'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'ollama'
  | 'lmstudio'
  | 'custom';

/** Wire protocol used to talk to a provider. */
export type LlmProviderProtocol = 'gemini' | 'openai_compat' | 'anthropic';

export type ApiKeyProviderId =
  | LlmProviderId
  | 'tavily'
  | 'perplexity'
  | 'xai'
  | 'tinyfish'
  | 'brave'
  | 'exa'
  | 'firecrawl'
  | 'elevenlabs';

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
  /** False for local providers (ollama, lmstudio) and optional for custom. */
  requiresKey?: boolean;
  /** True for local runtimes (ollama, lmstudio). */
  isLocal?: boolean;
  /** True when the user can override baseUrl (ollama, lmstudio, custom, openai, openrouter). */
  supportsCustomBaseUrl?: boolean;
  /** User-saved base URL override (custom endpoints / non-default local ports). */
  customBaseUrl?: string;
  /** Built-in default base URL. */
  defaultBaseUrl?: string;
}

export type CircuitBreakerStateType = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export type CircuitFailureKindType = 'rate_limit' | 'server_5xx' | 'timeout' | 'network' | 'stall';

export type ProviderErrorCode =
  | 'PROVIDER_AUTH'
  | 'PROVIDER_QUOTA'
  | 'PROVIDER_RATE_LIMIT'
  | 'PROVIDER_CIRCUIT_OPEN'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_STREAM_STALL'
  | 'PROVIDER_NETWORK'
  | 'PROVIDER_SERVER_ERROR'
  | 'PROVIDER_CONTEXT_OVERFLOW'
  | 'PROVIDER_UNREACHABLE_LOCAL'
  | 'STRUCTURED_OUTPUT_INVALID'
  | 'ALL_PROVIDERS_FAILED'
  | 'AIR_GAP_BLOCKED';

export interface RetryAttemptSummary {
  model: string;
  provider: LlmProviderId;
  attempt: number;
  outcome: 'ok' | 'retry' | 'fallback' | 'failed' | 'skipped_circuit';
  failureKind?: CircuitFailureKindType;
  errorCode?: ProviderErrorCode;
  durationMs: number;
  error?: string;
}

export interface ReliabilitySettings {
  autoFallbackEnabled: boolean;
  providerFallbackChain: string[];
  fallbackChains: Record<string, string[]>;
  streamStallTimeoutMs: number;
  streamStallEnabled: boolean;
  providerTimeoutMs: Record<string, number>;
  structuredRepairMaxAttempts: number;
}

export interface ProviderHealthEntry {
  id: LlmProviderId;
  name: string;
  configured: boolean;
  isLocal: boolean;
  baseUrl?: string;
  modelCount: number;
  status: 'healthy' | 'degraded' | 'cooldown' | 'circuit_open' | 'unconfigured';
  circuitState: CircuitBreakerStateType;
  consecutiveFailures: number;
  openedUntilMs: number | null;
  lastFailureKind?: CircuitFailureKindType;
  failuresByKind: Record<CircuitFailureKindType, number>;
  sampleCount: number;
  successRate: number;
  errorRate: number;
  p50LatencyMs?: number;
  p95LatencyMs?: number;
  lastLatencyMs?: number;
  lastError?: string;
  lastErrorAt?: string;
  lastSuccessAt?: string;
  rpmUsed: number;
  rpmLimit: number;
  inFlight: number;
  concurrencyLimit: number;
  cooldownUntil?: string;
  activeFallbackChain: string[];
  effectiveTimeoutMs: number;
}

export interface ProviderHealthReport {
  generatedAt: string;
  airGapEnabled: boolean;
  settings: ReliabilitySettings;
  providers: ProviderHealthEntry[];
}

export interface ProviderProbeResult {
  providerId: LlmProviderId;
  ok: boolean;
  skipped?: boolean;
  skippedAirGap?: boolean;
  errorCode?: ProviderErrorCode;
  latencyMs: number;
  message: string;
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
  health: 'healthy' | 'degraded' | 'cooldown' | 'circuit_open' | 'unconfigured';
  circuitState?: CircuitBreakerStateType;
  openedUntilMs?: number | null;
  consecutiveFailures?: number;
  lastFailureKind?: CircuitFailureKindType;
  p50LatencyMs?: number;
  p95LatencyMs?: number;
  successRate?: number;
  errorRate?: number;
  sampleCount?: number;
  protocol?: LlmProviderProtocol;
  requiresKey?: boolean;
  isLocal?: boolean;
  customBaseUrl?: string;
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
  /** Normalized PDF highlight boxes for the cited vault chunk (page = vaultPageNumber). */
  vaultBboxes?: PdfBbox[];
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
  citationRelation?: 'seed' | 'reference' | 'cited_by' | 'related' | 'co_cited';
  citedFromEvidenceId?: string;
  identificationSource?:
    | 'search'
    | 'library'
    | 'citation_snowballing_backward'
    | 'citation_snowballing_forward'
    | 'research_alert'
    | string;
  epistemicTier?: EpistemicTier;
  epistemicTierLabel?: EpistemicTierLabel;
  epistemicTierReason?: string;
  citationStance?: CitationStanceSummary;
  crossmarkChecked?: boolean;
  retractionNote?: string;
  tierBlocked?: boolean;
}

export type CitationVerdict =
  | 'verified'
  | 'partially_supported'
  | 'unsupported'
  | 'contradicted'
  | 'unaudited'
  | 'pending';

export type EpistemicTier = 1 | 2 | 3 | 4;

export type EpistemicTierLabel =
  | 'Tier 1: Peer-Reviewed / Official'
  | 'Tier 2: Preprint / Working Paper'
  | 'Tier 3: Reputable Press / Trade'
  | 'Tier 4: Social / Blog / Unverified';

export type CitationStance = 'supporting' | 'contrasting' | 'mentioning';

export interface CitationStanceExcerpt {
  stance: CitationStance;
  fromTitle: string;
  fromEvidenceId?: string;
  quote: string;
}

export interface CitationStanceSummary {
  supporting: number;
  contrasting: number;
  mentioning: number;
  excerpts?: CitationStanceExcerpt[];
}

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
  claimId?: string;
  sentenceHash?: string;
  producingModel?: string;
  auditorModel?: string;
  granularVerdict?:
    | 'supported'
    | 'numeric_mismatch'
    | 'scope_overclaim'
    | 'contradicted'
    | 'unsupported'
    | 'retracted'
    | 'uncited_claim'
    | 'unaudited';
  verificationPath?:
    | 'deterministic_retraction'
    | 'deterministic_uncited'
    | 'deterministic_missing'
    | 'deterministic_blocked'
    | 'local_fast_path'
    | 'llm_frontier';
  confidence?: number;
  matchedChunkIds?: string[];
  matchedTableIds?: string[];
  contradictingEvidenceIds?: string[];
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
  producingModel?: string;
  auditorModel?: string;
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

export type ChatMessageStatus =
  | 'pending'
  | 'streaming'
  | 'complete'
  | 'partial'
  | 'interrupted'
  | 'stopped'
  | 'error'
  | 'aborted';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  seq?: number;
  branchId?: string;
  status?: ChatMessageStatus;
  partialText?: string;
  startedAt?: string;
  updatedAt?: string;
  artifactIds?: string[];
  tokenEstimate?: number;
  idempotencyKey?: string;
  runId?: string;
  truncationReason?: string;
  truncated?: boolean;
  errorMessage?: string;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  researchMode?: ResearchMode;
  chatMode?: 'auto' | 'chat' | 'edit_report' | 'research';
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
  routingMeta?: {
    intent: 'chat_qa' | 'report_edit' | 'targeted_research_append' | 'full_deep_research';
    updatedReport: boolean;
    subAgentsUsed: number;
    partsCompleted: number;
  };
  stage?: 'planning' | 'researching' | 'synthesizing' | 'auditing' | 'done' | 'stopped' | 'error';
}

export interface FinalReportDocument {
  title: string;
  markdown: string;
  updatedAt: string;
  revision: number;
  wordCount: number;
  editedByUser?: boolean;
  truncated?: boolean;
  truncationWarning?: string;
  producingModel?: string;
  auditorModel?: string;
}

// ---------------------------------------------------------------------------
// WS9: Claim-Level Provenance & Reviewer Mode
// ---------------------------------------------------------------------------

export type ClaimReviewDecision = 'approved' | 'rejected' | 'needs_revision';

export type ClaimAuditVerdict =
  | 'supported'
  | 'numeric_mismatch'
  | 'scope_overclaim'
  | 'contradicted'
  | 'unsupported'
  | 'retracted'
  | 'uncited_claim'
  | 'unaudited';

export interface ClaimReviewRecord {
  id: string;
  councilId: string;
  claimId: string;
  sentenceHash: string;
  sentenceText: string;
  decision: ClaimReviewDecision;
  note: string | null;
  reviewer: string;
  evidenceIds: string[];
  createdAt: string;
  updatedAt: string;
  stale?: boolean;
}

export interface ProvenanceSourceSummary {
  id: string;
  title: string;
  url: string;
  doi?: string;
  tier?: EpistemicTier;
  tierLabel?: EpistemicTierLabel;
  provider: EvidenceProviderId;
  passage: string;
  pageNumber?: number;
  vaultDocId?: string;
  vaultBboxes?: PdfBbox[];
  isRetracted?: boolean;
  retractionNote?: string;
  stanceSupporting?: number;
  stanceContrasting?: number;
}

export type ContradictionKind =
  | 'nli_contradicted'
  | 'citation_stance'
  | 'numeric_conflict'
  | 'directional_conflict'
  | 'storm_tension'
  | 'retracted';

export interface ContradictingEvidenceItem {
  evidenceId: string;
  title: string;
  url: string;
  doi?: string;
  tier?: EpistemicTier;
  passage: string;
  pageNumber?: number;
  reason: string;
  kind: ContradictionKind;
  fromTitle?: string;
  severity: 'high' | 'medium';
}

export interface SentenceProvenanceRecord {
  claimId: string;
  sentenceHash: string;
  sentenceText: string;
  sectionSlug: string;
  sectionTitle: string;
  paragraphIndex: number;
  sentenceIndex: number;
  isFactual: boolean;
  factualSignals: string[];
  evidenceIds: string[];
  sources: ProvenanceSourceSummary[];
  auditVerdict: ClaimAuditVerdict;
  legacyVerdict: CitationVerdict;
  verificationPath?:
    | 'deterministic_retraction'
    | 'deterministic_uncited'
    | 'deterministic_missing'
    | 'deterministic_blocked'
    | 'local_fast_path'
    | 'llm_frontier';
  confidence: number;
  rationale: string;
  producingModel: string;
  auditorModel: string;
  checkedAt?: string;
  hasDisagreement: boolean;
  disagreementSummary: string | null;
  contradictingEvidence: ContradictingEvidenceItem[];
  review: ClaimReviewRecord | null;
  reviewStale: boolean;
  matchedChunkIds?: string[];
  matchedTableIds?: string[];
}

export interface ProvenanceSummaryStats {
  totalSentences: number;
  factualSentences: number;
  citedSentences: number;
  supportedCount: number;
  flaggedCount: number;
  unauditedCount: number;
  disagreementCount: number;
  approvedCount: number;
  rejectedCount: number;
  needsRevisionCount: number;
  staleReviewCount: number;
  producingModels: string[];
  auditorModels: string[];
}

export interface ReportProvenanceResponse {
  councilId: string;
  reportRevision: number;
  generatedAt: string;
  sentences: SentenceProvenanceRecord[];
  summary: ProvenanceSummaryStats;
}

export interface ClaimContradictionsResponse {
  councilId: string;
  claimId: string;
  sentenceText: string;
  hasDisagreement: boolean;
  disagreementSummary: string | null;
  contradictingEvidence: ContradictingEvidenceItem[];
  sources: ProvenanceSourceSummary[];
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
  contextWindowSource?: 'live_api' | 'models_dev' | 'fallback';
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
  /** Generic per-provider configured flag + discovered model count (all universal providers). */
  providerCounts?: Partial<Record<LlmProviderId, { configured: boolean; count: number }>>;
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
  humanVerified?: boolean;
  editedAt?: string;
  sourcePage?: number;
  sourceBbox?: PdfBbox;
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
  status?: 'open' | 'resolved' | 'dismissed';
  dispatchedEvidenceIds?: string[];
}

export interface CustomStormPersona {
  id: string;
  personaName: string;
  disciplineLens: string;
  mandate: string;
  model?: string;
}

export interface StormCritiquePatchProposal {
  critiqueId?: string;
  personaName: string;
  targetSectionHeading?: string;
  originalText: string;
  proposedText: string;
  rationale: string;
  citationsUsed: string[];
}

export type StormMachineState =
  | 'IDLE'
  | 'INIT'
  | 'DECOMPOSING'
  | 'CRITIQUING'
  | 'SYNTHESIZING'
  | 'COMPLETED'
  | 'PARTIAL_FAILURE'
  | 'FAILED'
  | 'ABORTED';

export type StormDagPieceRole = 'knight' | 'rook' | 'bishop';

export type StormDagNodeStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'aborted';

export type StormModelTier = 'small' | 'standard' | 'frontier';

export interface StormStateTransition {
  from: StormMachineState;
  to: StormMachineState;
  reason: string;
  timestamp: string;
  nodeId?: string;
}

export interface StormDagNodeTrace {
  id: string;
  piece: StormDagPieceRole;
  label: string;
  dependsOn: string[];
  status: StormDagNodeStatus;
  assignedModel?: string;
  modelTier?: StormModelTier;
  idempotencyKey: string;
  prefixCacheHit?: boolean;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  error?: string;
}

export interface StormAtomicClaim {
  id: string;
  text: string;
  paragraphRef: string;
  linkedEvidenceIds: string[];
  requiresEvidence: boolean;
}

export interface StormModelCascadeSummary {
  smallModel: string;
  frontierModel: string;
  rookModels: Record<string, string>;
}

export interface StormPrefixCacheStats {
  prefixKey: string;
  contentHash: string;
  tokenEstimate: number;
  hits: number;
  misses: number;
  estimatedCachedTokensSaved: number;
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
  runId?: string;
  stateMachineState?: StormMachineState;
  transitions?: StormStateTransition[];
  dagNodes?: StormDagNodeTrace[];
  atomicClaims?: StormAtomicClaim[];
  modelCascade?: StormModelCascadeSummary;
  prefixCache?: StormPrefixCacheStats;
}

export type ChatIntentKind =
  | 'chat'
  | 'resume_or_configure'
  | 'edit_report'
  | 'verify_or_audit'
  | 'deep_research';

export type RoutingPresetId = 'fast' | 'balanced' | 'max_rigor';

export type RoutingTaskKind =
  | 'scouting'
  | 'extraction'
  | 'compaction'
  | 'authoring'
  | 'audit'
  | 'synthesis'
  | 'chat'
  | 'other';

export interface RoutingSettings {
  enabled: boolean;
  preset: RoutingPresetId;
  taskOverrides: Partial<Record<RoutingTaskKind, string>>;
  downgradeThresholdPct: number;
  cacheLlmEnabled: boolean;
  cachePolicy: 'off' | 'deterministic' | 'auto';
}

export interface CostEstimateStageBreakdown {
  stage: string;
  task: RoutingTaskKind;
  model: string;
  provider: LlmProviderId;
  calls: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  lowUsd: number;
  expectedUsd: number;
  highUsd: number;
  pricingSource: CostPricingSource;
}

export interface CostEstimateResult {
  lowUsd: number;
  expectedUsd: number;
  highUsd: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedDurationSec: { low: number; high: number };
  stageBreakdown: CostEstimateStageBreakdown[];
  routedModels: Partial<Record<RoutingTaskKind, string>>;
  preset: RoutingPresetId;
  researchMode: ResearchMode;
  exceedsCap: boolean;
  budgetCapUsd: number | null;
  remainingCapUsd: number | null;
  disclaimer: string;
}

export interface UnifiedCacheTelemetry {
  llmHits: number;
  llmMisses: number;
  llmCoalesced: number;
  llmSavedUsd: number;
  embeddingHits: number;
  embeddingMisses: number;
  diskBytes: number;
  entryCount: number;
  diskEntryCount: number;
  cacheLlmEnabled: boolean;
  cachePolicy: 'off' | 'deterministic' | 'auto';
}

export interface SessionModelPolicy {
  allowedModelIds?: string[];
  subAgentAllowedModelIds?: string[];
  blockedProviders?: LlmProviderId[];
  preferredProvider?: LlmProviderId;
  routingPreset?: RoutingPresetId;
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
  /** Per-session cost & quality routing preset override (fast | balanced | max_rigor). */
  routingPreset?: RoutingPresetId;
  lastFailedPrompt?: string;
  /** Hard USD budget cap for this session; null/undefined = unlimited. */
  budgetCapUsd?: number | null;
  /** Rolled-up token + USD usage ledger summary (full ledger persisted in usage.json). */
  usageSummary?: SessionUsageSummary;
  /** When true, Tier 4 (social/blog/unverified) sources are excluded from scholarly synthesis & flagged. */
  blockTier4Sources?: boolean;
  /** PRISMA 2020 systematic review screening state. */
  prismaScreening?: PrismaScreeningState;
  /** User-defined custom STORM reviewer personas with optional per-persona model overrides. */
  customStormPersonas?: CustomStormPersona[];
  /** Currently active chat branch ID in durable SQLite store (`chats.db`). */
  activeBranchId?: string;
  /** Authoritative monotonic SSE sequence number (C-23, C-25). */
  streamSeq?: number;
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
  totalCostUsd?: number;
  totalTokens?: number;
  budgetCapUsd?: number | null;
}

// ---------------------------------------------------------------------------
// Token & USD cost telemetry
// ---------------------------------------------------------------------------

export type CostPricingSource = 'table' | 'local_free' | 'models_dev' | 'unknown';

export interface CostUsageRecord {
  id: string;
  timestamp: string;
  provider: LlmProviderId;
  model: string;
  agentName?: string;
  stage?: string;
  /** Optional deterministic idempotency key preventing retried calls from double-counting. */
  idempotencyKey?: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
  estimatedCostUsd: number;
  pricingSource: CostPricingSource;
  /** True when token counts were estimated from character length (provider returned no usage). */
  estimatedTokens?: boolean;
  /** True when the provider reported output truncation (max tokens). */
  truncated?: boolean;
}

export interface UsageBucket {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface CacheSavingsSummary {
  exactResponseHits: number;
  singleflightCoalesced: number;
  providerPrefixHits: number;
  savedPromptTokens: number;
  savedCompletionTokens: number;
  providerCachedTokens: number;
  estimatedSavedUsd: number;
}

export interface SessionUsageSummary {
  totalCalls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  byProvider: Record<string, UsageBucket>;
  byModel: Record<string, UsageBucket>;
  byAgent: Record<string, UsageBucket>;
  byStage: Record<string, UsageBucket>;
  cacheSavings?: CacheSavingsSummary;
  budgetCapUsd: number | null;
  budgetExceeded: boolean;
  budgetExceededAt?: string;
  /** 0..1+ fraction of budget consumed (null when no cap). */
  budgetUsedFraction: number | null;
  /** Remaining USD before hitting budgetCapUsd (null when no cap). */
  budgetRemainingUsd?: number | null;
  /** 0..100+ percent of budget consumed (null when no cap). */
  budgetUtilizationPct?: number | null;
  /** True once spend crosses downgradeThresholdPct (default 80%) of budgetCapUsd. */
  budgetWarningTriggered?: boolean;
  /** Suggested lower-cost preset when budgetWarningTriggered is true. */
  suggestedDowngradePreset?: RoutingPresetId | null;
  /** Active soft burn-down warning threshold fraction (0.50..0.99). */
  downgradeThresholdPct?: number;
  updatedAt: string;
  /** Most recent records (newest last, capped ~50) for live telemetry UI. */
  recentRecords: CostUsageRecord[];
}

// ---------------------------------------------------------------------------
// Global Library (shared by server/libraryDb.ts + KnowledgeVaultView/PdfPassageViewer)
// ---------------------------------------------------------------------------

/** Normalized PDF bounding box, 0..1 page coordinates, origin top-left. */
export interface PdfBbox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 1-based page number (optional when implied by the owning chunk). */
  page?: number;
}

export interface LibraryCollection {
  id: string;
  name: string;
  color?: string;
  parentId?: string | null;
  createdAt: string;
  documentCount?: number;
}

export type LibraryDocumentKind =
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'csv'
  | 'markdown'
  | 'text'
  | 'html'
  | 'pptx'
  | 'image'
  | 'other';

export type LibraryReadingStatus = 'to_read' | 'reading' | 'read' | 'key_paper';

export interface LibraryDocumentMetadata {
  id: string;
  sha256: string;
  filename: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  sourceUrl?: string;
  kind: LibraryDocumentKind;
  mimeType: string;
  sizeBytes: number;
  pageCount: number;
  wordCount: number;
  executiveSummary?: string;
  keyPoints: string[];
  entities?: string[];
  tags: string[];
  readingStatus?: LibraryReadingStatus;
  collectionIds: string[];
  linkedCouncilIds: string[];
  ocrEngine?: string;
  embeddingModel?: string;
  /** True when the original binary is stored and streamable via /api/library/documents/:id/file. */
  hasFile: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryPassage {
  chunkId: string;
  docId: string;
  pageNumber: number;
  sectionHeading?: string;
  text: string;
  charStart?: number;
  charEnd?: number;
  bboxes?: PdfBbox[];
  score?: number;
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

// ---------------------------------------------------------------------------
// Phase 2: PRISMA Screening, Revisions, Inline Copilot, CSL, Provenance & Audit Manifest
// ---------------------------------------------------------------------------

export type PrismaDecision = 'include' | 'exclude' | 'maybe' | 'unscreened';

export interface PrismaScreeningRecord {
  evidenceId: string;
  decision: PrismaDecision;
  aiDecision?: PrismaDecision;
  reason: string;
  confidence?: number;
  humanOverride?: boolean;
  criteriaMatched?: string[];
  updatedAt: string;
}

export interface PrismaCounts {
  identified: number;
  deduplicated: number;
  screened: number;
  excluded: number;
  maybe: number;
  included: number;
  unscreened: number;
}

export interface PrismaScreeningState {
  inclusionCriteria: string;
  exclusionCriteria: string;
  records: PrismaScreeningRecord[];
  counts?: PrismaCounts;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// WS5: Citation Graph, Co-Citation Clusters, Snowballing & Research Alerts
// ---------------------------------------------------------------------------

export type CitationGraphEdgeRelation = 'cites' | 'cited_by' | 'related' | 'co_cited';

export interface CitationGraphNode {
  paperKey: string;
  doi?: string | null;
  openAlexId?: string | null;
  title: string;
  authors: string[];
  year?: number | null;
  venue?: string | null;
  citationCount: number;
  influentialScore: number;
  isSeminal: boolean;
  clusterId?: number | null;
  inLibraryDocId?: string | null;
  inEvidenceIds?: string[];
  isSeed?: boolean;
  url?: string | null;
  abstract?: string | null;
  inDegree?: number;
  outDegree?: number;
  coCitationWeight?: number;
  updatedAt: string;
}

export interface CitationGraphEdge {
  sourceKey: string;
  targetKey: string;
  relation: CitationGraphEdgeRelation;
  weight: number;
  provider: string;
  createdAt: string;
}

export interface CitationGraphCluster {
  clusterId: number;
  label: string;
  nodeCount: number;
  seminalCount: number;
  topPaperKeys: string[];
}

export interface MissingKeyPaper {
  paperKey: string;
  doi?: string | null;
  openAlexId?: string | null;
  title: string;
  authors: string[];
  year?: number | null;
  venue?: string | null;
  url?: string | null;
  citationCount: number;
  influentialScore: number;
  isSeminal: boolean;
  citedBySeedCount: number;
  coCitationCount: number;
  rationale: string;
}

export interface CitationGraphPayload {
  councilId?: string | null;
  nodes: CitationGraphNode[];
  edges: CitationGraphEdge[];
  clusters: CitationGraphCluster[];
  seminalPapers: CitationGraphNode[];
  missingKeyPapers: MissingKeyPaper[];
  stats: {
    nodeCount: number;
    edgeCount: number;
    clusterCount: number;
    seminalCount: number;
    missingCount: number;
    inLibraryCount: number;
    inEvidenceCount: number;
    edgeCountsByRelation: Record<CitationGraphEdgeRelation, number>;
  };
  airGapEnabled: boolean;
}

export interface SnowballCandidateResult {
  paperKey: string;
  evidenceId: string;
  title: string;
  doi?: string | null;
  year?: number | null;
  direction: 'backward' | 'forward';
  identificationSource: 'citation_snowballing_backward' | 'citation_snowballing_forward';
}

export interface SnowballToPrismaResponse {
  addedCount: number;
  skippedDuplicates: number;
  backwardAdded: number;
  forwardAdded: number;
  candidates: SnowballCandidateResult[];
  prismaCounts?: {
    identified: number;
    duplicatesRemoved: number;
    recordsScreened: number;
    unscreenedCount: number;
    studiesIncluded: number;
  };
  session?: CouncilSession;
}

export interface ResearchAlertRecord {
  id: string;
  councilId?: string | null;
  query: string;
  providerScope: string[];
  intervalHours: number;
  enabled: boolean;
  lastCheckedAt?: string | null;
  unreadCount: number;
  totalHits: number;
  createdAt: string;
}

export interface ResearchAlertHitRecord {
  id: string;
  alertId: string;
  paperKey: string;
  doi?: string | null;
  title: string;
  year?: number | null;
  venue?: string | null;
  url?: string | null;
  summary: string;
  seen: boolean;
  importedToPrisma: boolean;
  createdAt: string;
}

export interface ResearchAlertsSnapshotResponse {
  featureEnabled: boolean;
  airGapEnabled: boolean;
  unreadCount: number;
  alerts: ResearchAlertRecord[];
  hits: ResearchAlertHitRecord[];
}

export interface ReportRevisionSnapshot {
  id: string;
  councilId: string;
  revision: number;
  markdown: string;
  label: string;
  author: string;
  createdAt: string;
  wordCount: number;
  summary?: string;
}

export type CopilotActionKind =
  | 'verify_claim'
  | 'find_citations'
  | 'tighten'
  | 'counter_argument'
  | 'check_units_scope'
  | 'academic_tone';

export interface CopilotAssistRequest {
  action: CopilotActionKind;
  selectedText: string;
  surroundingContext?: string;
  sectionHeading?: string;
  customInstruction?: string;
  model?: string;
  scopedDocIds?: string[];
}

export interface CopilotAssistResult {
  action: CopilotActionKind;
  originalText: string;
  proposedText: string;
  rationale: string;
  citationsUsed: string[];
  verdict?: CitationVerdict;
  supportingQuotes?: Array<{
    evidenceId?: string;
    docId?: string;
    title: string;
    quote: string;
    pageNumber?: number;
  }>;
}

export type BuiltinCslStyleId =
  | 'apa'
  | 'ieee'
  | 'nature'
  | 'chicago'
  | 'mla'
  | 'vancouver'
  | 'harvard';

export type CslStyleId = BuiltinCslStyleId | `custom:${string}`;

export interface VisualProvenance {
  status: 'data_bound' | 'illustrative_unverified';
  dataRef?: string;
  sourceLabel?: string;
  verifiedNumericMatches?: number;
  totalNumericPoints?: number;
}

export interface AuditManifestClaimEntry {
  checkId: string;
  sectionSlug: string;
  claimText: string;
  evidenceId: string;
  sourceTitle: string;
  sourceUrl?: string;
  doi?: string;
  contentSha256: string;
  epistemicTier?: EpistemicTier;
  verdict: CitationVerdict;
  auditor: string;
  auditorNote: string;
  verbatimQuote?: string;
  pageNumber?: number;
  bboxes?: PdfBbox[];
  checkedAt: string;
}

export interface ResearchAuditManifest {
  version: '2.0';
  generatedAt: string;
  councilId: string;
  title: string;
  reportRevision: number;
  reportSha256: string;
  model?: string;
  summary: {
    totalClaims: number;
    verified: number;
    partiallySupported: number;
    contradicted: number;
    unsupported: number;
    unaudited: number;
    evidenceCount: number;
    retractedCount: number;
    tierBreakdown: Record<EpistemicTier, number>;
  };
  claims: AuditManifestClaimEntry[];
  sources: Array<{
    evidenceId: string;
    title: string;
    url: string;
    doi?: string;
    authors?: string[];
    publicationYear?: number;
    venue?: string;
    epistemicTier?: EpistemicTier;
    epistemicTierReason?: string;
    isRetracted?: boolean;
    retractionNote?: string;
    citationStance?: CitationStanceSummary;
    contentSha256: string;
  }>;
  protocol?: ResearchProtocolManifestEntry;
}

// ---------------------------------------------------------------------------
// WS2 — Resumable, Observable Research Runs & System Diagnostics
// ---------------------------------------------------------------------------

export type RunStepTraceStatus = 'ok' | 'cached' | 'error' | 'aborted';

export type RerunnableStage =
  | 'planning'
  | 'scout'
  | 'critique_matrix'
  | 'synthesis'
  | 'audit'
  | 'storm';

export interface RunStepTraceRecord {
  id: string;
  runId: string;
  councilId: string;
  stage: string;
  agentName: string;
  provider: string;
  model: string;
  promptRedacted: string;
  responseRedacted: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  costUsd: number;
  latencyMs: number;
  retries: number;
  status: RunStepTraceStatus;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
  metadata: Record<string, unknown>;
}

export interface RunSummaryRecord {
  runId: string;
  councilId: string;
  branchId: string;
  assistantMsgId: string | null;
  kind: string;
  status: string;
  currentStage: string;
  completedStages: string[];
  checkpoint: Record<string, unknown>;
  model: string;
  errorMessage: string | null;
  attempts: number;
  startedAt: string;
  heartbeatAt: string;
  completedAt: string | null;
  stepCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
  totalCostUsd: number;
  totalLatencyMs: number;
  totalRetries: number;
  errorCount: number;
  cacheHitCount: number;
  isActive?: boolean;
  replayableStages?: RerunnableStage[];
}

export interface RunTimelineResponse {
  checkpoint: RunSummaryRecord;
  steps: RunStepTraceRecord[];
  summary: {
    stepCount: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalCachedTokens: number;
    totalCostUsd: number;
    totalLatencyMs: number;
    totalRetries: number;
    errorCount: number;
    cacheHitCount: number;
  };
  replayableStages: RerunnableStage[];
  replayPreview: {
    mode: 'offline_trace_replay';
    runId: string;
    totalSteps: number;
    replayedSteps: Array<Record<string, unknown>>;
    note: string;
  };
  isActive: boolean;
}

export type StructuredLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  seq: number;
  ts: string;
  level: StructuredLogLevel;
  scope: string;
  message: string;
  runId?: string;
  councilId?: string;
  stage?: string;
  agent?: string;
  meta?: Record<string, unknown>;
}

export interface DatabaseDiagnosticEntry {
  name: string;
  path: string;
  exists: boolean;
  sizeBytes: number;
  walBytes: number;
  shmBytes: number;
  journalMode: string;
  userVersion: number;
  migrationCount: number;
  status: 'ok' | 'missing' | 'error';
  error?: string;
}

export interface HealthResponse {
  ok: boolean;
  status: 'ok' | 'degraded';
  timestamp: string;
  uptimeSec: number;
  version: string;
  nodeVersion: string;
  airGapEnabled: boolean;
  dbStatuses: Array<{
    name: string;
    status: 'ok' | 'missing' | 'error';
    userVersion: number;
    sizeBytes: number;
  }>;
}

export interface ScholarlyFeatureTableStat {
  table: string;
  feature: string;
  rowCount: number;
  present: boolean;
}

export interface ScholarlyFeaturesDiagnostics {
  projectsDb: DatabaseDiagnosticEntry;
  featureTables: ScholarlyFeatureTableStat[];
  totalRows: number;
  cache: {
    l1Hits: number;
    l2Hits: number;
    misses: number;
    coalesced: number;
    evictions: number;
    inFlight: number;
    hitRate: number;
    l1Entries: number;
    l1BytesUsed: number;
    l1MaxBytes: number;
    l1RamMb: number;
    l2Entries: number;
    l2BytesUsed: number;
    l2MaxBytes: number;
    l2SqliteMb: number;
    byFeature: Record<string, { entries: number; bytes: number }>;
  };
}

export interface PruneFeatureCacheResponse {
  ok: true;
  clearedL1Entries: number;
  clearedL1Bytes: number;
  l2EvictedCount: number;
  l2EvictedBytes: number;
  remainingL2Entries: number;
  remainingL2Bytes: number;
  scholarlyFeatures: ScholarlyFeaturesDiagnostics;
}

export interface SystemDiagnosticsResponse {
  health: HealthResponse;
  process: {
    pid: number;
    version: string;
    nodeVersion: string;
    platform: string;
    arch: string;
    uptimeSec: number;
    memory: {
      rssBytes: number;
      heapUsedBytes: number;
      heapTotalBytes: number;
      externalBytes: number;
      arrayBuffersBytes: number;
    };
  };
  airGap: {
    enabled: boolean;
    source: string;
    recentBlockedCount?: number;
    recentBlocked?: Array<{ url?: string; host?: string; timestamp?: string }>;
  };
  databases: DatabaseDiagnosticEntry[];
  scholarlyFeatures?: ScholarlyFeaturesDiagnostics;
  runs: {
    activeInMemory: Array<{ councilId: string; runId: string }>;
    runningCheckpoints: Array<{
      runId: string;
      councilId: string;
      kind: string;
      status: string;
      currentStage: string;
      heartbeatAt: string;
      errorMessage: string | null;
    }>;
    interruptedCheckpoints: Array<{
      runId: string;
      councilId: string;
      kind: string;
      status: string;
      currentStage: string;
      heartbeatAt: string;
      errorMessage: string | null;
    }>;
  };
  providers: ProviderHealthReport;
  cache: {
    llmHits: number;
    llmMisses: number;
    llmCoalesced: number;
    llmSavedUsd: number;
    embeddingHits: number;
    embeddingMisses: number;
    diskBytes: number;
    entryCount: number;
    diskEntryCount: number;
    hitRate: number;
    cacheLlmEnabled: boolean;
    cachePolicy: string;
  };
  logs: {
    stats: {
      bufferedCount: number;
      maxEntries: number;
      totalDropped: number;
      nextSeq: number;
      format: 'json' | 'text';
    };
    entries: StructuredLogEntry[];
  };
}

// ---------------------------------------------------------------------------
// WS7: Air-Gap & Privacy Mode Types
// ---------------------------------------------------------------------------

export type AirGapLayer =
  | 'fetch'
  | 'http.request'
  | 'http.get'
  | 'https.request'
  | 'https.get'
  | 'net.connect'
  | 'tls.connect';

export type AirGapSource = 'cli' | 'env' | 'persisted' | 'runtime' | 'none';

export interface AirGapDisabledFeature {
  id: string;
  label: string;
  description: string;
}

export interface AirGapBlockedAttempt {
  timestamp: string;
  layer: AirGapLayer;
  target: string;
  host: string;
}

export interface AirGapStatus {
  enabled: boolean;
  installed: boolean;
  source: AirGapSource;
  enabledAt: string | null;
  blockedCount: number;
  recentBlocked: AirGapBlockedAttempt[];
  allowedLocalEndpoints: string[];
  disabledFeatures: AirGapDisabledFeature[];
  bypassCaveat: string;
}

export type PiiMode = 'off' | 'warn' | 'redact' | 'block';

export type PiiCategory =
  | 'api_key'
  | 'private_key'
  | 'email'
  | 'phone'
  | 'ssn'
  | 'credit_card'
  | 'iban'
  | 'custom';

export interface CustomPiiPattern {
  id: string;
  label: string;
  pattern: string;
  category?: PiiCategory;
  enabled?: boolean;
}

export interface PiiFinding {
  category: PiiCategory;
  ruleId: string;
  label: string;
  placeholder: string;
  count: number;
  sampleMasked: string;
}

export interface PiiScanResult {
  mode: PiiMode;
  hasFindings: boolean;
  findingCount: number;
  categories: Partial<Record<PiiCategory, number>>;
  findings: PiiFinding[];
  redactedText: string;
  previewRedacted: string;
}

export interface PiiAuditEventRecord {
  id: string;
  councilId: string | null;
  provider: string;
  model: string;
  action: 'warn' | 'redact' | 'block';
  categories: Record<string, number>;
  findingCount: number;
  previewRedacted: string;
  createdAt: string;
}

export interface PrivacySettings {
  airGapEnabled: boolean;
  allowedLocalEndpoints: string[];
  piiMode: PiiMode;
  customPiiPatterns: CustomPiiPattern[];
}

export interface PrivacySettingsResponse extends PrivacySettings {
  airGapStatus: AirGapStatus;
}

export interface DataInventoryTableEntry {
  name: string;
  rowCount: number;
  note?: string;
}

export interface DataInventoryDbEntry {
  name: string;
  path: string;
  exists: boolean;
  byteSize: number;
  walBytes: number;
  shmBytes: number;
  userVersion: number;
  encryption: {
    encrypted: boolean;
    mode: string;
  };
  totalRows: number;
  tables: DataInventoryTableEntry[];
  error?: string;
}

export interface DataInventoryProviderEntry {
  id: string;
  name: string;
  category: 'llm' | 'search';
  configured: boolean;
  source: string;
  baseUrl?: string;
}

export interface DataInventoryReport {
  generatedAt: string;
  workspacesRoot: string;
  databases: DataInventoryDbEntry[];
  artifactStore: {
    path: string;
    fileCount: number;
    totalBytes: number;
  };
  libraryFiles: {
    path: string;
    fileCount: number;
    totalBytes: number;
  };
  workspaces: {
    totalDirs: number;
    totalFiles: number;
    totalBytes: number;
    items: Array<{
      councilId: string;
      fileCount: number;
      totalBytes: number;
    }>;
  };
  encryption: {
    libraryEncrypted: boolean;
    libraryMode: string;
    keyStoreConfigured: boolean;
    envFlags: {
      encryptLibrary: boolean;
      encryptWorkspace: boolean;
      customDbKey: boolean;
    };
  };
  providers: {
    cloud: DataInventoryProviderEntry[];
    local: DataInventoryProviderEntry[];
  };
  totals: {
    totalBytes: number;
    totalDbBytes: number;
    totalFileBytes: number;
    totalDbRows: number;
    configuredCloudProviders: number;
    configuredLocalProviders: number;
  };
}

export interface ProjectWipePreview {
  councilId: string;
  exists: boolean;
  title: string | null;
  chatsDbRows: Record<string, number>;
  chatsDbTotalRows: number;
  revisionsDbRows: number;
  extractionQueueRows: number;
  discoveryAuditRows: number;
  researchAlertsRows: number;
  researchAlertHitsRows: number;
  piiAuditEventsRows: number;
  artifactBlobsUnreferenced: number;
  workspaceDirExists: boolean;
  workspaceFileCount: number;
  workspaceBytes: number;
  exclusiveLibraryDocs: Array<{ id: string; title: string }>;
  exclusiveLibraryDocCount: number;
  sharedLibraryDocCount: number;
  totalRowsToRemove: number;
}

export interface WipeProjectReport {
  wipedCouncilId: string;
  wipedAt: string;
  removedDbRows: {
    chatsDb: Record<string, number>;
    revisionsDb: number;
    extractionQueueDb: number;
    discoveryAuditDb: number;
    libraryResearchAlerts: number;
    libraryResearchAlertHits: number;
    libraryCouncilDocLinks: number;
    piiAuditEvents: number;
    total: number;
  };
  removedArtifactBlobs: number;
  removedWorkspaceDir: boolean;
  removedWorkspaceBytes: number;
  removedExclusiveLibraryDocs: number;
  preservedSharedLibraryDocs: number;
  purgedCaches: string[];
  verifiedClean: boolean;
  remainingCheck: {
    chatsSessions: number;
    revisions: number;
    extractionJobs: number;
    discoveryRuns: number;
    researchAlerts: number;
    piiAuditEvents: number;
    workspaceDirExists: boolean;
  };
}

// ── WS6: Sandboxed Plugins & MCP Server ─────────────────────────────────────

export type PluginAllowedToolName =
  | 'search_library'
  | 'recall'
  | 'read_artifact'
  | 'verify_claim'
  | 'citation_graph'
  | 'list_annotations'
  | 'run_forensics'
  | 'get_matrix'
  | 'get_report';

export type PluginAllowedPermissionName =
  | 'library:read'
  | 'session:read'
  | 'artifacts:read'
  | 'verification:run'
  | 'citation_graph:read';

export interface LoadedFolderPluginSummary {
  id: string;
  slug: string;
  version: string;
  title: string;
  description: string;
  category: 'verification' | 'synthesis' | 'review' | 'writing' | 'custom';
  badge?: string;
  promptTemplate: string;
  promptSource: 'inline' | 'file';
  promptFile?: string;
  allowedTools: PluginAllowedToolName[];
  permissions: PluginAllowedPermissionName[];
  recommendedMode: 'fast' | 'deep' | 'balanced' | 'max_rigor';
  inputSchema?: Record<string, unknown>;
  enabled: boolean;
  effectiveEnabled: boolean;
  valid: true;
  builtIn: false;
  folderName: string;
  manifestPath: string;
}

export interface PluginManifestErrorSummary {
  folderName: string;
  code: string;
  message: string;
  issues?: string[];
}

export interface PluginsSnapshotResponse {
  globalEnabled: boolean;
  pluginsDir: string;
  builtInSkills: Array<{
    id: string;
    slug: string;
    title: string;
    description: string;
    category: 'verification' | 'synthesis' | 'review' | 'writing' | 'custom';
    promptTemplate: string;
    builtIn: boolean;
    recommendedMode?: ResearchMode;
    badge?: string;
  }>;
  plugins: LoadedFolderPluginSummary[];
  errors: PluginManifestErrorSummary[];
  allowedTools: PluginAllowedToolName[];
  allowedPermissions: PluginAllowedPermissionName[];
  reloadedAt: string;
}

export interface CreatePluginPayload {
  id?: string;
  slug: string;
  version?: string;
  title: string;
  description: string;
  category?: 'verification' | 'synthesis' | 'review' | 'writing' | 'custom';
  badge?: string;
  promptTemplate: string;
  savePromptAsFile?: boolean;
  allowedTools: PluginAllowedToolName[];
  recommendedMode?: 'fast' | 'deep' | 'balanced' | 'max_rigor';
}

export interface McpToolSummary {
  name: string;
  description: string;
  requiredParams: string[];
  isWrite: boolean;
}

export interface McpClientConfigSnippets {
  claudeDesktop: string;
  cursor: string;
  antigravity: string;
}

export interface McpServerStatusResponse {
  httpEnabled: boolean;
  tokenConfigured: boolean;
  tokenEnvVars: string[];
  allowResearch: boolean;
  maxBudgetUsd: number;
  maxRpm: number;
  maxConcurrency: number;
  maxFrameBytes: number;
  airGapActive: boolean;
  endpointPath: string;
  stdioCommand: string;
  rateLimiterStats?: {
    maxRpm: number;
    maxConcurrency: number;
    windowMs: number;
    activeCalls: number;
    trackedClients: number;
    totalAllowed: number;
    totalRejected: number;
    toolMaxRpm: Record<string, number>;
  };
  tools: McpToolSummary[];
  resources: Array<{
    uri: string;
    name: string;
    description?: string;
    mimeType?: string;
  }>;
  clientConfigs: McpClientConfigSnippets;
}

// ---------------------------------------------------------------------------
// WS11: Reproducibility & Research Protocol
// ---------------------------------------------------------------------------

export interface ResearchProtocolDateWindow {
  fromDate: string | null;
  toDate: string | null;
  executedAt: string;
}

export interface ResearchProtocolModelAssignment {
  role: string;
  agentName?: string;
  provider: string;
  modelId: string;
  resolvedVersion?: string | null;
  routingPreset?: string;
}

export interface ResearchProtocolPrompts {
  systemPromptSha256: string;
  researchPromptSha256: string;
  templatesSha256?: string;
  includeRedactedPrompts: boolean;
  systemPromptRedacted?: string;
  researchPromptRedacted?: string;
}

export interface ResearchProtocolSettings {
  researchMode: string;
  thinkingLevel: string;
  maxHops: number;
  compactionRatio: number;
  temperature: number | null;
  blockTier4Sources: boolean;
  airGapEnabled: boolean;
  routingPreset?: string;
}

export interface ResearchProtocolSpec {
  schemaVersion: '1.0';
  title: string;
  searchStrings: string[];
  databases: string[];
  dateWindow: ResearchProtocolDateWindow;
  inclusionCriteria: string[];
  exclusionCriteria: string[];
  models: ResearchProtocolModelAssignment[];
  prompts: ResearchProtocolPrompts;
  settings: ResearchProtocolSettings;
  discoveryRunIds: string[];
  honestyNote: string;
  softwareVersion: string;
}

export interface ResearchProtocolRecord {
  id: string;
  councilId: string;
  version: number;
  title: string;
  protocol: ResearchProtocolSpec;
  protocolSha256: string;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchProtocolManifestEntry {
  id: string;
  version: number;
  title: string;
  sha256: string;
  createdAt: string;
  updatedAt: string;
  spec: ResearchProtocolSpec;
}

export type ProtocolRunStatus = 'running' | 'completed' | 'failed' | 'aborted';

export interface ProtocolSnapshotEvidenceItem {
  id: string;
  title: string;
  doi?: string;
  url?: string;
  provider: string;
  epistemicTier: 1 | 2 | 3 | 4;
}

export interface ProtocolSnapshotCitationItem {
  id: string;
  evidenceId: string;
  claimId?: string;
  verdict: string;
  auditVerdict?: string;
}

export interface ProtocolSnapshotClaimItem {
  claimId: string;
  sentenceHash: string;
  sectionSlug: string;
  auditVerdict: string;
  confidence: number;
  sentenceText: string;
}

export interface ProtocolSnapshotSectionItem {
  slug: string;
  title: string;
  wordCount: number;
  sha256: string;
}

export interface ProtocolRunSnapshot {
  runId: string | null;
  protocolId: string;
  protocolVersion: number;
  capturedAt: string;
  evidenceItems: ProtocolSnapshotEvidenceItem[];
  citations: ProtocolSnapshotCitationItem[];
  claimProvenance: ProtocolSnapshotClaimItem[];
  tierMix: Record<'1' | '2' | '3' | '4', number>;
  totalCostUsd: number;
  totalLatencyMs: number;
  reportSections: ProtocolSnapshotSectionItem[];
}

export interface ProtocolVerdictShift {
  claimKey: string;
  evidenceId?: string;
  before: string;
  after: string;
}

export interface ProtocolClaimChangeDetail {
  claimId: string;
  sectionSlug: string;
  status: 'added' | 'removed' | 'verdict_changed' | 'text_changed';
  beforeVerdict?: string;
  afterVerdict?: string;
  beforeText?: string;
  afterText?: string;
}

export interface ProtocolSectionDiffItem {
  slug: string;
  title: string;
  status: 'added' | 'removed' | 'modified' | 'unchanged';
  wordCountBefore: number;
  wordCountAfter: number;
  wordCountDelta: number;
}

export interface ProtocolRunDiff {
  baselineRunId: string | null;
  rerunRunId: string | null;
  label: 'drift_vs_baseline';
  honestyNote: string;
  evidence: {
    added: ProtocolSnapshotEvidenceItem[];
    removed: ProtocolSnapshotEvidenceItem[];
    unchangedCount: number;
  };
  verdictShifts: ProtocolVerdictShift[];
  claimChanges: {
    added: number;
    removed: number;
    verdictChanged: number;
    textChanged: number;
    details: ProtocolClaimChangeDetail[];
  };
  tierMixDelta: Record<'1' | '2' | '3' | '4', number>;
  costDeltaUsd: number;
  latencyDeltaMs: number;
  sections: ProtocolSectionDiffItem[];
}

export interface ProtocolRunRecord {
  id: string;
  protocolId: string;
  councilId: string;
  runId: string | null;
  baselineRunId: string | null;
  status: ProtocolRunStatus;
  snapshot: ProtocolRunSnapshot;
  diff: ProtocolRunDiff | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ProtocolDiscoveryRunSummary {
  runId: string;
  initialPrompt: string;
  providers: string[];
  status: string;
  totalQueries: number;
  totalUniquePapers: number;
  replayManifestSha256: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface CouncilProtocolResponse {
  councilId: string;
  latest: ResearchProtocolRecord | null;
  versions: ResearchProtocolRecord[];
  runs: ProtocolRunRecord[];
  discoveryRuns: ProtocolDiscoveryRunSummary[];
}

// ---------------------------------------------------------------------------
// WS10: Collaboration, Report Comments/Suggestions, Diffs & Shareable HTML
// ---------------------------------------------------------------------------

export type ReportCommentKind = 'comment' | 'suggestion';
export type ReportCommentStatus = 'open' | 'resolved' | 'accepted' | 'dismissed';

export interface ReportCommentRecord {
  id: string;
  councilId: string;
  parentId: string | null;
  sectionId: string | null;
  anchorText: string;
  kind: ReportCommentKind;
  body: string;
  suggestedText: string | null;
  authorName: string;
  status: ReportCommentStatus;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  replies?: ReportCommentRecord[];
}

export interface ReportCommentsCounts {
  total: number;
  open: number;
  resolved: number;
  accepted: number;
  dismissed: number;
}

export interface ReportCommentsResponse {
  councilId: string;
  comments: ReportCommentRecord[];
  threads: ReportCommentRecord[];
  counts: ReportCommentsCounts;
  localAuthorName: string;
}

export type DiffLineType = 'equal' | 'add' | 'remove';

export interface DiffLineEntry {
  type: DiffLineType;
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLineEntry[];
}

export interface SectionDiffSummary {
  heading: string;
  status: 'added' | 'removed' | 'modified' | 'unchanged';
  addedLines: number;
  removedLines: number;
}

export interface WordDiffSegment {
  type: DiffLineType;
  text: string;
}

export interface RevisionCompareMeta {
  id: string;
  revision: number;
  label: string;
  author: string;
  wordCount: number;
  summary?: string;
  createdAt: string;
}

export interface RevisionCompareResult {
  fromMeta: RevisionCompareMeta;
  toMeta: RevisionCompareMeta;
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  hunks: DiffHunk[];
  lines: DiffLineEntry[];
  sectionChanges: SectionDiffSummary[];
  algorithm: 'myers' | 'patience-myers' | 'chunked-fallback';
}

// ---------------------------------------------------------------------------
// WS8: Backup, Sync & Portability Types
// ---------------------------------------------------------------------------

export type BackupRunKind = 'manual' | 'scheduled' | 'project_bundle';
export type BackupRunStatus = 'completed' | 'failed' | 'verified' | 'restored';
export type SyncTargetProvider = 'obsidian' | 'overleaf';

export interface BackupRunRecord {
  id: string;
  kind: BackupRunKind;
  archivePath: string;
  encrypted: boolean;
  includesKeys: boolean;
  sizeBytes: number;
  sha256: string;
  status: BackupRunStatus;
  manifest: Record<string, unknown>;
  errorMessage: string | null;
  createdAt: string;
}

export interface BackupScheduleConfig {
  scheduleEnabled: boolean;
  intervalHours: number;
  retentionCount: number;
  targetDir: string;
}

export interface SyncTargetRecord {
  id: string;
  councilId: string | null;
  provider: SyncTargetProvider;
  targetPath: string;
  config: Record<string, unknown>;
  lastSyncedAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackupListResponse {
  ok: true;
  runs: BackupRunRecord[];
  schedule: BackupScheduleConfig;
  syncTargets: SyncTargetRecord[];
}

export interface BackupVerifyResponse {
  valid: boolean;
  encrypted: boolean;
  archiveSha256: string;
  errors: string[];
  manifest: {
    formatVersion: number;
    createdAt: string;
    dbVersions: Record<string, number>;
    includesKeys: boolean;
    libraryEncryptionMode?: string;
    files: Record<string, { sha256: string; bytes: number }>;
  } | null;
}

export interface BackupRestoreReceipt {
  ok: true;
  restoredAt: string;
  archivePath: string;
  safetyBackupPath: string | null;
  restoredDatabases: string[];
  restoredFiles: number;
  keysRestored: boolean;
}

export interface ProjectBundleImportCounts {
  branches: number;
  messages: number;
  boardMessages: number;
  artifacts: number;
  pinnedMemory: number;
  compactions: number;
  ledgerEntries: number;
  claimReviews: number;
  protocols: number;
  protocolRuns: number;
  comments: number;
  revisions: number;
  discoveryRuns: number;
  discoveryQueries: number;
}

export interface ProjectBundleImportResponse {
  ok: true;
  skipped: boolean;
  councilId: string;
  sourceCouncilId: string;
  title: string;
  importedCounts: ProjectBundleImportCounts;
}

// ---------------------------------------------------------------------------
// Multi-Chapter Projects & Scholarly Feature Cache (Part 0 Foundation)
// ---------------------------------------------------------------------------

export type ProjectKind =
  | 'thesis'
  | 'book'
  | 'paper'
  | 'investigation'
  | 'systematic_review';

export type ProjectMetadata = Record<string, unknown>;

export interface ProjectChapterRecord {
  id: string;
  projectId: string;
  sessionId: string;
  orderIndex: number;
  title: string;
  wordCount: number;
  contentHash: string;
  updatedAt: number;
}

export interface ProjectRecord {
  id: string;
  title: string;
  kind: ProjectKind;
  createdAt: number;
  updatedAt: number;
  metadata: ProjectMetadata;
}

export interface ProjectWithChaptersRecord extends ProjectRecord {
  chapters: ProjectChapterRecord[];
  chapterCount?: number;
  totalWordCount: number;
}

export interface FeatureCacheStatsSnapshot {
  namespace: string;
  l1Hits: number;
  l2Hits: number;
  misses: number;
  coalesced: number;
  evictions: number;
  l1Entries: number;
  l1BytesUsed: number;
  l1MaxBytes: number;
  inFlight: number;
  l2: {
    totalEntries: number;
    totalBytes: number;
    byFeature: Record<
      string,
      {
        entries: number;
        bytes: number;
        oldestAccess: number | null;
        newestAccess: number | null;
      }
    >;
  };
  l2MaxBytes: number;
  lastHeapUsedBytes: number;
  peakHeapDeltaBytes: number;
}

export type ThesisExportFormat = 'docx' | 'tex' | 'typ' | 'md';

export interface ThesisFrontmatter {
  title: string;
  subtitle?: string;
  author?: string;
  institution?: string;
  department?: string;
  degree?: string;
  date?: string;
  abstract?: string;
  dedication?: string;
}

export interface ThesisExportOptions {
  format: ThesisExportFormat;
  cslStyle: CslStyleId;
  includeTitlePage: boolean;
  includeTableOfContents: boolean;
  numberChapters: boolean;
  numberSections: boolean;
  includeBibliography: boolean;
  pageBreakBetweenChapters: boolean;
}

export interface ThesisPreflightChapterSummary {
  chapterNumber: number;
  chapterId?: string;
  sessionId: string;
  title: string;
  wordCount: number;
  citedCount: number;
  sectionCount: number;
}

export interface ThesisPreflightSummary {
  contentHash: string;
  chapterCount: number;
  totalWordCount: number;
  uniqueCitationCount: number;
  deduplicatedCount: number;
  totalFigureCount: number;
  totalTableCount: number;
  warnings: string[];
  chapters: ThesisPreflightChapterSummary[];
}


