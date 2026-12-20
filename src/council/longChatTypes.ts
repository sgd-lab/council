import type { BoardMessage, ChatMessage, LlmProviderId } from './types';

export type ChatArtifactKind =
  | 'tool_result'
  | 'tool_args'
  | 'search_dump'
  | 'page_excerpt'
  | 'attachment'
  | 'pasted_note'
  | 'subagent_report'
  | 'member_conv_archive'
  | 'manuscript_snapshot'
  | 'diagnostic';

export type PinnedMemoryKind =
  | 'goal'
  | 'constraint'
  | 'decision'
  | 'definition'
  | 'source'
  | 'todo'
  | 'pref'
  | 'question'
  | 'research_ledger';

export type RunCheckpointKind =
  | 'full_deep_research'
  | 'targeted_research_append'
  | 'chat_qa'
  | 'report_edit'
  | 'member_turn'
  | 'storm'
  | 'compaction';

export type RunCheckpointStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type CompactionVerificationStatus = 'verified' | 'retried_verified' | 'fallback_window';

export interface ChatBranchItem {
  councilId: string;
  branchId: string;
  parentBranchId: string | null;
  forkAfterSeq: number;
  label: string | null;
  createdAt: string;
}

export interface ChatArtifactItem {
  id: string;
  councilId: string;
  kind: ChatArtifactKind;
  title: string;
  mimeType: string;
  content?: string;
  externalPath: string | null;
  byteLength: number;
  tokenEstimate: number;
  sha256: string;
  preview: string;
  sourceMsgId: string | null;
  sourceSeq: number | null;
  createdBy: string | null;
  createdAt: string;
  truncated?: boolean;
  totalChars?: number;
}

export interface PinnedMemoryItem {
  id: string;
  councilId: string;
  kind: PinnedMemoryKind;
  title: string;
  content: string;
  tokenEstimate: number;
  priority: number;
  pinnedBy: string;
  sourceSeqStart: number | null;
  sourceSeqEnd: number | null;
  sourceMessageId: string | null;
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface StructuredCompactionSummary {
  goal?: string;
  decisions?: Array<{ text: string; seqRefs?: number[] }>;
  facts?: Array<{ text: string; citations?: string[]; seqRefs?: number[] }>;
  sources?: Array<{ evId: string; title?: string; keyFinding?: string }>;
  open_items?: Array<{ text: string; owner?: string; seqRefs?: number[] }>;
  rejected_ideas?: Array<{ text: string; reason?: string; seqRefs?: number[] }>;
  user_prefs?: string[];
}

export interface CompactionSummaryItem {
  id: string;
  councilId: string;
  branchId: string;
  scope: 'chat' | 'board';
  level: number;
  startSeq: number;
  endSeq: number;
  parentSummaryId: string | null;
  childSummaryIds: string[];
  structured: StructuredCompactionSummary;
  renderedMarkdown: string;
  tokenEstimate: number;
  rawTokensReplaced: number;
  summarizerModel: string;
  verificationStatus: CompactionVerificationStatus;
  verification: Record<string, unknown>;
  superseded: boolean;
  costUsd: number;
  promptTokens: number;
  completionTokens: number;
  createdAt: string;
}

export interface CompactionExpandedMessages {
  summary: CompactionSummaryItem;
  messages: ChatMessage[];
  boardMessages: BoardMessage[];
}

export interface RunCheckpointItem {
  runId: string;
  councilId: string;
  branchId: string;
  assistantMsgId: string | null;
  kind: RunCheckpointKind;
  status: RunCheckpointStatus;
  currentStage: string;
  completedStages: string[];
  checkpoint: Record<string, unknown>;
  model: string;
  errorMessage: string | null;
  attempts: number;
  startedAt: string;
  heartbeatAt: string;
  completedAt: string | null;
}

export interface PaginatedChatMessages {
  messages: ChatMessage[];
  branchId: string;
  hasMore: boolean;
  nextBeforeSeq: number | null;
  totalCount: number;
}

export interface PaginatedBoardMessages {
  messages: BoardMessage[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
  totalCount: number;
}

export interface ContextBudgetLayerBreakdown {
  systemTokens: number;
  pinnedTokens: number;
  summaryTokens: number;
  recentTokens: number;
  recalledTokens: number;
  artifactTokens: number;
}

export interface ContextBudgetSnapshot {
  model: string;
  provider: LlmProviderId;
  inputTokenLimit: number;
  outputTokenLimit: number;
  contextWindowSource: 'live_api' | 'models_dev' | 'fallback';
  outputReserve: number;
  safetyReserve: number;
  usableInputBudget: number;
  tokenBudgetRatio: number;
  triggerThreshold: number;
  usedInputTokens: number;
  remainingInputTokens: number;
  utilization: number;
  utilizationPercent: number;
  shouldCompact: boolean;
  overBudget: boolean;
  calibrationFactor: number;
  layers: ContextBudgetLayerBreakdown;
}

export interface ContextBudgetResponse {
  budget: ContextBudgetSnapshot;
  counts: {
    pinnedItems: number;
    summaryBlocks: number;
    uncompactedTurns: number;
    compactedThroughSeq: number;
  };
  summarizerModel: string | null;
  lastCompactedAt: string | null;
}

export interface CompactionResultResponse {
  ok: boolean;
  streamSeq?: number;
  status: string;
  summary?: CompactionSummaryItem | null;
  deferredReason?: string;
  error?: string;
  rawTokensReplaced?: number;
  newSummaryTokens?: number;
}

export interface RecallResultItem {
  itemId: string;
  itemType: string;
  seq: number | null;
  title: string;
  snippet: string;
  score: number;
  provenanceHeader?: string;
  artifactId?: string;
  evId?: string;
}

export interface RecallResponse {
  items: RecallResultItem[];
  usedVectorSearch?: boolean;
  totalTokens?: number;
}

export type StreamHealthStatus = 'connected' | 'reconnecting' | 'degraded' | 'idle';

export interface StreamHealthInfo {
  status: StreamHealthStatus;
  lastSeq: number | null;
  lastEventAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
}
