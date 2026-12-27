import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type {
  AgentActivityEvent,
  BoardMessage,
  ChatMessage,
  ChatMessageStatus,
  CitationCheck,
  ClaimReviewDecision,
  ClaimReviewRecord,
  CouncilChannel,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  CustomStormPersona,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  FinalReportDocument,
  ManuscriptSection,
  MonitorState,
  NarratorView,
  OrchestrationStage,
  PrismaScreeningState,
  ProtocolRunDiff,
  ProtocolRunRecord,
  ProtocolRunSnapshot,
  ProtocolRunStatus,
  ProviderRoutingPolicy,
  ReportCommentKind,
  ReportCommentRecord,
  ReportCommentStatus,
  ResearchProtocolRecord,
  ResearchProtocolSpec,
  SessionModelPolicy,
  StormRoundtableData,
} from '../src/council/types';
import { countMarkdownWords, normalizeThinkingLevel, validateSafeSlug } from '../src/council/protocol';
import {
  rollbackMigrations,
  runMigrations,
  type SchemaMigration,
} from './dbMigrations';
import { atomicWriteFileSyncWithRetry, resolveSafeChildPath } from './fsAtomic';

export const ARTIFACT_INLINE_MAX_BYTES = 512 * 1024;
export const BOARD_SESSION_HYDRATION_TAIL_LIMIT = 200;
const ARTIFACT_FTS_MAX_CHARS = 64 * 1024;
const ARTIFACT_PREVIEW_MAX_CHARS = 400;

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

export interface ChatBranchRecord {
  councilId: string;
  branchId: string;
  parentBranchId: string | null;
  forkAfterSeq: number;
  label: string | null;
  createdAt: string;
}

export interface ChatArtifactRecord {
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

export interface PinnedMemoryRecord {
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

export interface CompactionSummaryRecord {
  id: string;
  councilId: string;
  branchId: string;
  scope: 'chat' | 'board';
  level: number;
  startSeq: number;
  endSeq: number;
  parentSummaryId: string | null;
  childSummaryIds: string[];
  structured: Record<string, unknown>;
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

export interface RunCheckpointRecord {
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

export type RunStepTraceStatus = 'ok' | 'cached' | 'error' | 'aborted';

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

export interface RunCheckpointSummary extends RunCheckpointRecord {
  stepCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
  totalCostUsd: number;
  totalLatencyMs: number;
  totalRetries: number;
  errorCount: number;
  cacheHitCount: number;
}

export interface ChatFtsSearchHit {
  itemId: string;
  councilId: string;
  branchId: string;
  itemType: 'message' | 'board' | 'artifact' | 'summary' | 'ledger';
  seq: number | null;
  title: string;
  snippet: string;
  rank: number;
}

export interface ChatEmbeddingRecord {
  itemId: string;
  councilId: string;
  branchId: string;
  itemType: string;
  seq: number | null;
  vector: Float32Array;
  embeddingDim: number;
  embeddingModel: string;
  updatedAt: string;
}

export interface CrashRecoveryReport {
  recoveredCheckpoints: number;
  recoveredMessages: number;
  recoveredSessions: number;
  recoveredMembers: number;
  interruptedRunIds: string[];
}

const DEFAULT_WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
let workspacesRootProvider: () => string = () => DEFAULT_WORKSPACES_ROOT;
let customDbPathForTests: string | null = null;
let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;
const sessionEvidenceFloors = new WeakMap<CouncilSession, number>();
const sessionCitationFloors = new WeakMap<CouncilSession, number>();

// Per-DatabaseSync prepared statement cache & delta-save tracking
const stmtCacheByDb = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
const dynamicUpdateStmtCacheByDb = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
const ensuredMainBranchByDb = new WeakMap<DatabaseSync, Set<string>>();

interface PersistedBoardFastCheck {
  ref: BoardMessage;
  channel: string;
  author: string;
  timestamp: string;
  text: string;
  flagsMask: number;
  feedbackBody: unknown;
  mentionsRef: unknown;
  mentionsLen: number;
  channelMentionsRef: unknown;
  channelMentionsLen: number;
  refsRef: unknown;
  refsLen: number;
}

interface PersistedChatFingerprint {
  branchId: string;
  seq: number;
  contentFingerprint: string;
  updatedAt: string | null;
  ref?: ChatMessage;
  role?: string;
  status?: string;
  text?: string;
  partialText?: string;
  model?: string | null;
  thinkingLevel?: string | null;
  researchMode?: string | null;
  chatMode?: string | null;
  stage?: string | null;
  reportUpdated?: number;
  truncated?: number;
  truncationReason?: string | null;
  errorMessage?: string | null;
  tokenEstimate?: number;
  routingMetaRef?: unknown;
  thinkingSummary?: string | null;
  topicPlanRef?: unknown;
  researchStatsRef?: unknown;
  artifactIdsRef?: unknown;
  artifactIdsLen?: number;
  idempotencyKey?: string | null;
  runId?: string | null;
  startedAt?: string | null;
  createdAt?: string;
}

interface PersistedEvidenceFastCheck {
  ref: EvidenceRecord;
  provider: string;
  requestedProvider: string | null;
  query: string;
  url: string;
  title: string;
  rawSnippet: string;
  extractedFactsRef: unknown;
  extractedFactsLen: number;
  authorsRef: unknown;
  authorsLen: number;
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
  venue: string | null;
  publicationYear: number | null;
  citationCount: number | null;
  epistemicTier: number | null;
  isRetracted: number;
  tierBlocked: number;
  retrievedBy: string;
  retrievedAt: string;
  publishedDate: string | null;
  openAlexId: string | null;
  isOpenAccess: boolean | undefined;
  fallbackUsed: boolean | undefined;
  epistemicTierLabel: string | undefined;
  epistemicTierReason: string | undefined;
  fullTextExcerpt: string | undefined;
  crossmarkChecked: boolean | undefined;
  retractionNote: string | undefined;
  citationStanceRef: unknown;
  pageWordCount: number | undefined;
  imageUrl: string | undefined;
  imageCaption: string | undefined;
  vaultDocId: string | undefined;
  vaultPageNumber: number | undefined;
  vaultChunkId: string | undefined;
  vaultBboxesRef: unknown;
  vaultBboxesLen: number;
  citationHop: number | undefined;
  citationRelation: EvidenceRecord['citationRelation'];
  citedFromEvidenceId: string | undefined;
  identificationSource: EvidenceRecord['identificationSource'];
}

interface PersistedMatrixRefMeta {
  ref: EvidenceExtractionMatrix | undefined;
  rowsRef: unknown;
  colsRef: unknown;
  rowsLen: number;
  colsLen: number;
  generatedAt: string | undefined;
  updatedAt: string | undefined;
}

interface PersistedSessionColumns {
  values: Record<string, string | number | null>;
  matrixMeta: PersistedMatrixRefMeta | null;
  lastReportMarkdownForEvFloor: string | null;
  lastReportEvFloor: number;
}

interface PersistedCouncilRowFingerprints {
  board: Map<number, string>;
  boardFast: Map<number, PersistedBoardFastCheck>;
  chat: Map<string, PersistedChatFingerprint>;
  evidence: Map<string, string>;
  evidenceFast: Map<string, PersistedEvidenceFastCheck>;
  sessionCols: PersistedSessionColumns | null;
}

const persistedFingerprintsByDb = new WeakMap<DatabaseSync, Map<string, PersistedCouncilRowFingerprints>>();

function prepareCached(db: DatabaseSync, sql: string): StatementSync {
  let cache = stmtCacheByDb.get(db);
  if (!cache) {
    cache = new Map();
    stmtCacheByDb.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    cache.set(sql, stmt);
  }
  return stmt;
}

function prepareDynamicSessionUpdate(db: DatabaseSync, sql: string): StatementSync {
  let cache = dynamicUpdateStmtCacheByDb.get(db);
  if (!cache) {
    cache = new Map();
    dynamicUpdateStmtCacheByDb.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    if (cache.size >= 64) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(sql, stmt);
  }
  return stmt;
}

function clearCachesForDb(db: DatabaseSync): void {
  stmtCacheByDb.delete(db);
  dynamicUpdateStmtCacheByDb.delete(db);
  ensuredMainBranchByDb.delete(db);
  persistedFingerprintsByDb.delete(db);
}

function getCouncilFingerprintMap(db: DatabaseSync): Map<string, PersistedCouncilRowFingerprints> {
  let map = persistedFingerprintsByDb.get(db);
  if (!map) {
    map = new Map();
    persistedFingerprintsByDb.set(db, map);
  }
  return map;
}

function invalidateCouncilFingerprints(db: DatabaseSync, councilId: string): void {
  persistedFingerprintsByDb.get(db)?.delete(councilId);
}

function frameStr(val: string | null | undefined): string {
  if (val === null || val === undefined) return '-1:';
  return `${val.length}:${val}`;
}

function serializeBoardMeta(msg: BoardMessage): string {
  return JSON.stringify({
    mentions: msg.mentions ?? [],
    channelMentions: msg.channelMentions ?? [],
    isAll: Boolean(msg.isAll),
    isDone: Boolean(msg.isDone),
    isStall: Boolean(msg.isStall),
    isQuota: Boolean(msg.isQuota),
    isFeedback: Boolean(msg.isFeedback),
    isDefaultFeedback: Boolean(msg.isDefaultFeedback),
    ...(msg.feedbackBody !== undefined ? { feedbackBody: msg.feedbackBody } : {}),
    refs: msg.refs ?? [],
  });
}

function computeBoardFingerprint(
  channel: string,
  author: string,
  createdAt: string,
  metaJson: string,
  text: string,
): string {
  return `${frameStr(channel)}|${frameStr(author)}|${frameStr(createdAt)}|${frameStr(metaJson)}|${text}`;
}

function computeChatContentFingerprint(fields: {
  branchId: string;
  seq: number;
  role: string;
  status: string;
  text: string;
  partialText: string;
  model: string | null;
  thinkingLevel: string | null;
  researchMode: string | null;
  chatMode: string | null;
  stage: string | null;
  reportUpdated: number;
  truncated: number;
  truncationReason: string | null;
  errorMessage: string | null;
  tokenEstimate: number;
  routingMetaJson: string | null;
  thinkingSummary: string | null;
  topicPlanJson: string | null;
  researchStatsJson: string | null;
  artifactIdsJson: string;
  idempotencyKey: string | null;
  runId: string | null;
  startedAt: string | null;
  createdAt: string;
}): string {
  return [
    frameStr(fields.branchId),
    String(fields.seq),
    frameStr(fields.role),
    frameStr(fields.status),
    frameStr(fields.text),
    frameStr(fields.partialText),
    frameStr(fields.model),
    frameStr(fields.thinkingLevel),
    frameStr(fields.researchMode),
    frameStr(fields.chatMode),
    frameStr(fields.stage),
    String(fields.reportUpdated),
    String(fields.truncated),
    frameStr(fields.truncationReason),
    frameStr(fields.errorMessage),
    String(fields.tokenEstimate),
    frameStr(fields.routingMetaJson),
    frameStr(fields.thinkingSummary),
    frameStr(fields.topicPlanJson),
    frameStr(fields.researchStatsJson),
    frameStr(fields.artifactIdsJson),
    frameStr(fields.idempotencyKey),
    frameStr(fields.runId),
    frameStr(fields.startedAt),
    frameStr(fields.createdAt),
  ].join('|');
}

function computeEvidenceFingerprint(fields: {
  provider: string;
  requestedProvider: string | null;
  query: string;
  url: string;
  title: string;
  snippet: string;
  extractedFactsJson: string;
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
  authorsJson: string | null;
  venue: string | null;
  publicationYear: number | null;
  citationCount: number | null;
  epistemicTier: number | null;
  isRetracted: number;
  tierBlocked: number;
  retrievedBy: string;
  retrievedAt: string;
  metadataJson: string;
}): string {
  return [
    frameStr(fields.provider),
    frameStr(fields.requestedProvider),
    frameStr(fields.query),
    frameStr(fields.url),
    frameStr(fields.title),
    frameStr(fields.snippet),
    frameStr(fields.extractedFactsJson),
    frameStr(fields.doi),
    frameStr(fields.arxivId),
    frameStr(fields.pmid),
    frameStr(fields.authorsJson),
    frameStr(fields.venue),
    fields.publicationYear === null ? 'null' : String(fields.publicationYear),
    fields.citationCount === null ? 'null' : String(fields.citationCount),
    fields.epistemicTier === null ? 'null' : String(fields.epistemicTier),
    String(fields.isRetracted),
    String(fields.tierBlocked),
    frameStr(fields.retrievedBy),
    frameStr(fields.retrievedAt),
    frameStr(fields.metadataJson),
  ].join('|');
}

export const CHATS_DB_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'initial_chats_schema_v1',
    up(db: DatabaseSync): void {
      db.exec(`
        -- 1. Sessions
        CREATE TABLE IF NOT EXISTS chat_sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          research_brief TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          orchestration_stage TEXT NOT NULL DEFAULT 'idle',
          active_branch_id TEXT NOT NULL DEFAULT 'main',
          default_model TEXT NOT NULL,
          default_thinking_level TEXT NOT NULL DEFAULT 'HIGH',
          research_mode TEXT NOT NULL DEFAULT 'deep',
          provider_policy_json TEXT NOT NULL,
          model_policy_json TEXT,
          monitor_json TEXT NOT NULL,
          view_json TEXT,
          prefs_json TEXT NOT NULL DEFAULT '[]',
          report_title TEXT NOT NULL DEFAULT '',
          report_markdown TEXT NOT NULL DEFAULT '',
          report_revision INTEGER NOT NULL DEFAULT 0,
          report_word_count INTEGER NOT NULL DEFAULT 0,
          report_edited_by_user INTEGER NOT NULL DEFAULT 0,
          report_truncated INTEGER NOT NULL DEFAULT 0,
          report_truncation_warning TEXT,
          members_json TEXT NOT NULL DEFAULT '[]',
          channels_json TEXT NOT NULL DEFAULT '[]',
          sections_meta_json TEXT NOT NULL DEFAULT '[]',
          sections_json TEXT NOT NULL DEFAULT '[]',
          citations_json TEXT NOT NULL DEFAULT '[]',
          activities_json TEXT NOT NULL DEFAULT '[]',
          prisma_2020_json TEXT,
          rob_assessments_json TEXT,
          storm_json TEXT,
          matrix_json TEXT,
          prisma_screening_json TEXT,
          block_tier4_sources INTEGER NOT NULL DEFAULT 0,
          custom_storm_personas_json TEXT,
          scoped_doc_ids_json TEXT,
          budget_cap_usd REAL,
          last_failed_prompt TEXT,
          member_count INTEGER NOT NULL DEFAULT 0,
          section_count INTEGER NOT NULL DEFAULT 0,
          verified_citations_count INTEGER NOT NULL DEFAULT 0,
          total_citations_count INTEGER NOT NULL DEFAULT 0,
          next_chat_seq INTEGER NOT NULL DEFAULT 1,
          next_board_seq INTEGER NOT NULL DEFAULT 1,
          next_evidence_num INTEGER NOT NULL DEFAULT 1,
          next_citation_num INTEGER NOT NULL DEFAULT 1,
          stream_seq INTEGER NOT NULL DEFAULT 0,
          token_budget_ratio REAL NOT NULL DEFAULT 0.70,
          summarizer_model TEXT,
          compaction_config_json TEXT,
          last_compacted_at TEXT,
          legacy_migrated_from TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON chat_sessions(updated_at DESC);

        -- 2. Branches
        CREATE TABLE IF NOT EXISTS chat_branches (
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          branch_id TEXT NOT NULL,
          parent_branch_id TEXT,
          fork_after_seq INTEGER NOT NULL DEFAULT 0,
          label TEXT,
          created_at TEXT NOT NULL,
          PRIMARY KEY (council_id, branch_id)
        );

        -- 3. Chat messages
        CREATE TABLE IF NOT EXISTS chat_messages (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          branch_id TEXT NOT NULL DEFAULT 'main',
          seq INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
          status TEXT NOT NULL DEFAULT 'complete'
            CHECK (status IN ('pending', 'streaming', 'complete', 'partial', 'interrupted', 'stopped', 'error', 'aborted')),
          text TEXT NOT NULL DEFAULT '',
          partial_text TEXT NOT NULL DEFAULT '',
          model TEXT,
          thinking_level TEXT,
          research_mode TEXT,
          chat_mode TEXT,
          stage TEXT,
          report_updated INTEGER NOT NULL DEFAULT 0,
          truncated INTEGER NOT NULL DEFAULT 0,
          truncation_reason TEXT,
          error_message TEXT,
          token_estimate INTEGER NOT NULL DEFAULT 0,
          routing_meta_json TEXT,
          thinking_summary TEXT,
          topic_plan_json TEXT,
          research_stats_json TEXT,
          artifact_ids_json TEXT NOT NULL DEFAULT '[]',
          idempotency_key TEXT,
          run_id TEXT,
          started_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (council_id, branch_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_chat_messages_window ON chat_messages(council_id, branch_id, seq DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_messages_idem
          ON chat_messages(council_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

        -- 4. Board messages
        CREATE TABLE IF NOT EXISTS chat_board_messages (
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          channel TEXT NOT NULL,
          author TEXT NOT NULL,
          text TEXT NOT NULL,
          artifact_ids_json TEXT NOT NULL DEFAULT '[]',
          meta_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (council_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_board_channel_seq ON chat_board_messages(council_id, channel, seq DESC);

        -- 5. Artifacts
        CREATE TABLE IF NOT EXISTS chat_artifacts (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN (
            'tool_result', 'tool_args', 'search_dump', 'page_excerpt',
            'attachment', 'pasted_note', 'subagent_report',
            'member_conv_archive', 'manuscript_snapshot', 'diagnostic'
          )),
          title TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'text/plain',
          content TEXT NOT NULL,
          external_path TEXT,
          byte_length INTEGER NOT NULL,
          token_estimate INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          preview TEXT NOT NULL,
          source_msg_id TEXT,
          source_seq INTEGER,
          created_by TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_artifacts_council ON chat_artifacts(council_id, created_at DESC);

        -- 6. Pinned memory
        CREATE TABLE IF NOT EXISTS pinned_memory (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN (
            'goal', 'constraint', 'decision', 'definition',
            'source', 'todo', 'pref', 'question', 'research_ledger'
          )),
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          token_estimate INTEGER NOT NULL,
          priority INTEGER NOT NULL DEFAULT 100,
          pinned_by TEXT NOT NULL DEFAULT 'user',
          source_seq_start INTEGER,
          source_seq_end INTEGER,
          source_message_id TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pinned_memory_active
          ON pinned_memory(council_id, active, priority DESC, updated_at DESC);

        -- 7. Hierarchical rolling compaction summaries
        CREATE TABLE IF NOT EXISTS compaction_summaries (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          branch_id TEXT NOT NULL DEFAULT 'main',
          scope TEXT NOT NULL CHECK (scope IN ('chat', 'board')),
          level INTEGER NOT NULL DEFAULT 0,
          start_seq INTEGER NOT NULL,
          end_seq INTEGER NOT NULL,
          parent_summary_id TEXT REFERENCES compaction_summaries(id) ON DELETE SET NULL,
          child_summary_ids_json TEXT NOT NULL DEFAULT '[]',
          structured_json TEXT NOT NULL,
          rendered_markdown TEXT NOT NULL,
          token_estimate INTEGER NOT NULL,
          raw_tokens_replaced INTEGER NOT NULL,
          summarizer_model TEXT NOT NULL,
          verification_status TEXT NOT NULL CHECK (verification_status IN ('verified', 'retried_verified', 'fallback_window')),
          verification_json TEXT NOT NULL,
          superseded INTEGER NOT NULL DEFAULT 0,
          cost_usd REAL NOT NULL DEFAULT 0,
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_compaction_range
          ON compaction_summaries(council_id, branch_id, scope, superseded, start_seq ASC);

        -- 8. Run checkpoints
        CREATE TABLE IF NOT EXISTS run_checkpoints (
          run_id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          branch_id TEXT NOT NULL DEFAULT 'main',
          assistant_msg_id TEXT,
          kind TEXT NOT NULL CHECK (kind IN (
            'full_deep_research', 'targeted_research_append', 'chat_qa',
            'report_edit', 'member_turn', 'storm', 'compaction'
          )),
          status TEXT NOT NULL CHECK (status IN (
            'queued', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted'
          )),
          current_stage TEXT NOT NULL,
          completed_stages_json TEXT NOT NULL DEFAULT '[]',
          checkpoint_json TEXT NOT NULL,
          model TEXT NOT NULL,
          error_message TEXT,
          attempts INTEGER NOT NULL DEFAULT 1,
          started_at TEXT NOT NULL,
          heartbeat_at TEXT NOT NULL,
          completed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_run_checkpoints_council
          ON run_checkpoints(council_id, status, heartbeat_at DESC);

        -- 9. Persistent research ledger
        CREATE TABLE IF NOT EXISTS research_ledger (
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          ev_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          requested_provider TEXT,
          query TEXT NOT NULL,
          url TEXT NOT NULL,
          title TEXT NOT NULL,
          snippet TEXT NOT NULL,
          extracted_facts_json TEXT NOT NULL DEFAULT '[]',
          full_text_artifact_id TEXT REFERENCES chat_artifacts(id) ON DELETE SET NULL,
          doi TEXT,
          arxiv_id TEXT,
          pmid TEXT,
          authors_json TEXT,
          venue TEXT,
          publication_year INTEGER,
          citation_count INTEGER,
          epistemic_tier INTEGER,
          is_retracted INTEGER NOT NULL DEFAULT 0,
          tier_blocked INTEGER NOT NULL DEFAULT 0,
          verdict TEXT DEFAULT 'pending',
          verdict_note TEXT,
          retrieved_by TEXT,
          retrieved_at TEXT NOT NULL,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          PRIMARY KEY (council_id, ev_id)
        );
        CREATE INDEX IF NOT EXISTS idx_research_ledger_url ON research_ledger(council_id, url);

        -- 10. FTS5 search index
        CREATE VIRTUAL TABLE IF NOT EXISTS chat_fts USING fts5(
          item_id UNINDEXED,
          council_id UNINDEXED,
          branch_id UNINDEXED,
          item_type UNINDEXED,
          seq UNINDEXED,
          title,
          text,
          tokenize='porter unicode61'
        );

        -- 11. Float32 dense embeddings
        CREATE TABLE IF NOT EXISTS chat_embeddings (
          item_id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          branch_id TEXT NOT NULL DEFAULT 'main',
          item_type TEXT NOT NULL,
          seq INTEGER,
          embedding_blob BLOB NOT NULL,
          embedding_dim INTEGER NOT NULL,
          embedding_model TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_embeddings_council
          ON chat_embeddings(council_id, embedding_dim);

        -- FTS5 Sync Triggers
        CREATE TRIGGER IF NOT EXISTS trg_chat_messages_fts_ai
        AFTER INSERT ON chat_messages
        WHEN NEW.status IN ('complete', 'partial', 'interrupted', 'stopped')
          AND (length(NEW.text) > 0 OR length(NEW.partial_text) > 0)
        BEGIN
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          VALUES (
            NEW.id,
            NEW.council_id,
            NEW.branch_id,
            'message',
            NEW.seq,
            NEW.role,
            CASE WHEN length(NEW.text) > 0 THEN NEW.text ELSE NEW.partial_text END
          );
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_messages_fts_au
        AFTER UPDATE OF text, partial_text, status ON chat_messages
        WHEN NEW.status != 'streaming' OR OLD.status != 'streaming'
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'message' AND item_id = OLD.id;
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          SELECT
            NEW.id,
            NEW.council_id,
            NEW.branch_id,
            'message',
            NEW.seq,
            NEW.role,
            CASE WHEN length(NEW.text) > 0 THEN NEW.text ELSE NEW.partial_text END
          WHERE NEW.status IN ('complete', 'partial', 'interrupted', 'stopped')
            AND (length(NEW.text) > 0 OR length(NEW.partial_text) > 0);
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_messages_fts_ad
        AFTER DELETE ON chat_messages
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'message' AND item_id = OLD.id;
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_board_fts_ai
        AFTER INSERT ON chat_board_messages
        WHEN length(NEW.text) > 0
        BEGIN
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          VALUES (
            NEW.council_id || ':board:' || NEW.seq,
            NEW.council_id,
            'main',
            'board',
            NEW.seq,
            NEW.author || ' #' || NEW.channel,
            NEW.text
          );
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_board_fts_au
        AFTER UPDATE OF text, author, channel ON chat_board_messages
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'board' AND item_id = OLD.council_id || ':board:' || OLD.seq;
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          SELECT
            NEW.council_id || ':board:' || NEW.seq,
            NEW.council_id,
            'main',
            'board',
            NEW.seq,
            NEW.author || ' #' || NEW.channel,
            NEW.text
          WHERE length(NEW.text) > 0;
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_board_fts_ad
        AFTER DELETE ON chat_board_messages
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'board' AND item_id = OLD.council_id || ':board:' || OLD.seq;
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_artifacts_fts_ai
        AFTER INSERT ON chat_artifacts
        BEGIN
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          VALUES (
            NEW.id,
            NEW.council_id,
            'main',
            'artifact',
            NEW.source_seq,
            NEW.title,
            CASE WHEN length(NEW.content) > 0 THEN substr(NEW.content, 1, 65536) ELSE NEW.preview END
          );
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_artifacts_fts_au
        AFTER UPDATE OF title, content, preview ON chat_artifacts
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'artifact' AND item_id = OLD.id;
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          VALUES (
            NEW.id,
            NEW.council_id,
            'main',
            'artifact',
            NEW.source_seq,
            NEW.title,
            CASE WHEN length(NEW.content) > 0 THEN substr(NEW.content, 1, 65536) ELSE NEW.preview END
          );
        END;

        CREATE TRIGGER IF NOT EXISTS trg_chat_artifacts_fts_ad
        AFTER DELETE ON chat_artifacts
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'artifact' AND item_id = OLD.id;
        END;

        CREATE TRIGGER IF NOT EXISTS trg_compaction_summaries_fts_ai
        AFTER INSERT ON compaction_summaries
        WHEN length(NEW.rendered_markdown) > 0
        BEGIN
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          VALUES (
            NEW.id,
            NEW.council_id,
            NEW.branch_id,
            'summary',
            NEW.end_seq,
            'compaction ' || NEW.scope || ' #' || NEW.start_seq || '-#' || NEW.end_seq,
            NEW.rendered_markdown
          );
        END;

        CREATE TRIGGER IF NOT EXISTS trg_compaction_summaries_fts_ad
        AFTER DELETE ON compaction_summaries
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'summary' AND item_id = OLD.id;
        END;

        CREATE TRIGGER IF NOT EXISTS trg_research_ledger_fts_ai
        AFTER INSERT ON research_ledger
        BEGIN
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          VALUES (
            NEW.council_id || ':' || NEW.ev_id,
            NEW.council_id,
            'main',
            'ledger',
            NULL,
            NEW.ev_id || ' ' || NEW.title,
            NEW.snippet || ' ' || NEW.extracted_facts_json
          );
        END;

        CREATE TRIGGER IF NOT EXISTS trg_research_ledger_fts_au
        AFTER UPDATE OF title, snippet, extracted_facts_json ON research_ledger
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'ledger' AND item_id = OLD.council_id || ':' || OLD.ev_id;
          INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
          VALUES (
            NEW.council_id || ':' || NEW.ev_id,
            NEW.council_id,
            'main',
            'ledger',
            NULL,
            NEW.ev_id || ' ' || NEW.title,
            NEW.snippet || ' ' || NEW.extracted_facts_json
          );
        END;

        CREATE TRIGGER IF NOT EXISTS trg_research_ledger_fts_ad
        AFTER DELETE ON research_ledger
        BEGIN
          DELETE FROM chat_fts WHERE item_type = 'ledger' AND item_id = OLD.council_id || ':' || OLD.ev_id;
        END;
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP TRIGGER IF EXISTS trg_chat_messages_fts_ai;
        DROP TRIGGER IF EXISTS trg_chat_messages_fts_au;
        DROP TRIGGER IF EXISTS trg_chat_messages_fts_ad;
        DROP TRIGGER IF EXISTS trg_chat_board_fts_ai;
        DROP TRIGGER IF EXISTS trg_chat_board_fts_au;
        DROP TRIGGER IF EXISTS trg_chat_board_fts_ad;
        DROP TRIGGER IF EXISTS trg_chat_artifacts_fts_ai;
        DROP TRIGGER IF EXISTS trg_chat_artifacts_fts_au;
        DROP TRIGGER IF EXISTS trg_chat_artifacts_fts_ad;
        DROP TRIGGER IF EXISTS trg_compaction_summaries_fts_ai;
        DROP TRIGGER IF EXISTS trg_compaction_summaries_fts_ad;
        DROP TRIGGER IF EXISTS trg_research_ledger_fts_ai;
        DROP TRIGGER IF EXISTS trg_research_ledger_fts_au;
        DROP TRIGGER IF EXISTS trg_research_ledger_fts_ad;
        DROP TABLE IF EXISTS chat_fts_map;
        DROP TABLE IF EXISTS chat_fts;
        DROP TABLE IF EXISTS chat_embeddings;
        DROP TABLE IF EXISTS research_ledger;
        DROP TABLE IF EXISTS run_checkpoints;
        DROP TABLE IF EXISTS compaction_summaries;
        DROP TABLE IF EXISTS pinned_memory;
        DROP TABLE IF EXISTS chat_artifacts;
        DROP TABLE IF EXISTS chat_board_messages;
        DROP TABLE IF EXISTS chat_messages;
        DROP TABLE IF EXISTS chat_branches;
        DROP TABLE IF EXISTS chat_sessions;
      `);
    },
  },
  {
    version: 2,
    name: 'app_settings_v2',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
    down(db: DatabaseSync): void {
      db.exec('DROP TABLE IF EXISTS app_settings;');
    },
  },
  {
    version: 3,
    name: 'run_step_traces_v3',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS run_step_traces (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          stage TEXT NOT NULL,
          agent_name TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          prompt_redacted TEXT NOT NULL DEFAULT '',
          response_redacted TEXT NOT NULL DEFAULT '',
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          cached_tokens INTEGER NOT NULL DEFAULT 0,
          cost_usd REAL NOT NULL DEFAULT 0,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          retries INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'cached', 'error', 'aborted')),
          error_code TEXT,
          error_message TEXT,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS idx_run_step_traces_run_started
          ON run_step_traces(run_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_run_step_traces_council_started
          ON run_step_traces(council_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_run_checkpoints_council_kind
          ON run_checkpoints(council_id, kind, heartbeat_at DESC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_run_checkpoints_council_kind;
        DROP INDEX IF EXISTS idx_run_step_traces_council_started;
        DROP INDEX IF EXISTS idx_run_step_traces_run_started;
        DROP TABLE IF EXISTS run_step_traces;
      `);
    },
  },
  {
    version: 4,
    name: 'pii_audit_events_v4',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pii_audit_events (
          id TEXT PRIMARY KEY,
          council_id TEXT,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('warn', 'redact', 'block')),
          categories_json TEXT NOT NULL DEFAULT '{}',
          finding_count INTEGER NOT NULL DEFAULT 0,
          preview_redacted TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pii_audit_events_created
          ON pii_audit_events(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_pii_audit_events_council_created
          ON pii_audit_events(council_id, created_at DESC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_pii_audit_events_council_created;
        DROP INDEX IF EXISTS idx_pii_audit_events_created;
        DROP TABLE IF EXISTS pii_audit_events;
      `);
    },
  },
  {
    version: 5,
    name: 'claim_reviews_v5',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS claim_reviews (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
          claim_id TEXT NOT NULL,
          sentence_hash TEXT NOT NULL,
          sentence_text TEXT NOT NULL,
          decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'needs_revision')),
          note TEXT,
          reviewer TEXT NOT NULL DEFAULT 'local-user',
          evidence_ids_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(council_id, claim_id)
        );
        CREATE INDEX IF NOT EXISTS idx_claim_reviews_council_updated
          ON claim_reviews(council_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_claim_reviews_council_decision
          ON claim_reviews(council_id, decision);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_claim_reviews_council_decision;
        DROP INDEX IF EXISTS idx_claim_reviews_council_updated;
        DROP TABLE IF EXISTS claim_reviews;
      `);
    },
  },
  {
    version: 6,
    name: 'research_protocols_v6',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS research_protocols (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          title TEXT NOT NULL,
          protocol_json TEXT NOT NULL,
          protocol_sha256 TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(council_id) REFERENCES chat_sessions(id) ON DELETE CASCADE,
          UNIQUE(council_id, version)
        );
        CREATE INDEX IF NOT EXISTS idx_research_protocols_council_version
          ON research_protocols(council_id, version DESC);

        CREATE TABLE IF NOT EXISTS protocol_runs (
          id TEXT PRIMARY KEY,
          protocol_id TEXT NOT NULL,
          council_id TEXT NOT NULL,
          run_id TEXT,
          baseline_run_id TEXT,
          status TEXT NOT NULL CHECK(status IN ('running','completed','failed','aborted')),
          snapshot_json TEXT NOT NULL,
          diff_json TEXT,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          FOREIGN KEY(protocol_id) REFERENCES research_protocols(id) ON DELETE CASCADE,
          FOREIGN KEY(council_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_protocol_runs_council_started
          ON protocol_runs(council_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_protocol_runs_protocol_started
          ON protocol_runs(protocol_id, started_at DESC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_protocol_runs_protocol_started;
        DROP INDEX IF EXISTS idx_protocol_runs_council_started;
        DROP TABLE IF EXISTS protocol_runs;
        DROP INDEX IF EXISTS idx_research_protocols_council_version;
        DROP TABLE IF EXISTS research_protocols;
      `);
    },
  },
  {
    version: 7,
    name: 'report_comments_v7',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS report_comments (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL,
          parent_id TEXT,
          section_id TEXT,
          anchor_text TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL CHECK(kind IN ('comment','suggestion')),
          body TEXT NOT NULL,
          suggested_text TEXT,
          author_name TEXT NOT NULL DEFAULT 'Local Reviewer',
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','accepted','dismissed')),
          resolved_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(council_id) REFERENCES chat_sessions(id) ON DELETE CASCADE,
          FOREIGN KEY(parent_id) REFERENCES report_comments(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_report_comments_council_status_created
          ON report_comments(council_id, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_report_comments_council_section
          ON report_comments(council_id, section_id);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_report_comments_council_section;
        DROP INDEX IF EXISTS idx_report_comments_council_status_created;
        DROP TABLE IF EXISTS report_comments;
      `);
    },
  },
  {
    version: 8,
    name: 'sync_state_and_backup_runs_v8',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS backup_runs (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('manual','scheduled','project_bundle')),
          archive_path TEXT NOT NULL,
          encrypted INTEGER NOT NULL DEFAULT 0,
          includes_keys INTEGER NOT NULL DEFAULT 0,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('completed','failed','verified','restored')),
          manifest_json TEXT NOT NULL DEFAULT '{}',
          error_message TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_backup_runs_created
          ON backup_runs(created_at DESC);

        CREATE TABLE IF NOT EXISTS sync_targets (
          id TEXT PRIMARY KEY,
          council_id TEXT,
          provider TEXT NOT NULL CHECK(provider IN ('obsidian','overleaf')),
          target_path TEXT NOT NULL,
          config_json TEXT NOT NULL DEFAULT '{}',
          last_synced_at TEXT,
          last_status TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sync_targets_provider_updated
          ON sync_targets(provider, updated_at DESC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_sync_targets_provider_updated;
        DROP TABLE IF EXISTS sync_targets;
        DROP INDEX IF EXISTS idx_backup_runs_created;
        DROP TABLE IF EXISTS backup_runs;
      `);
    },
  },
];

export function setChatsDbWorkspacesRootProvider(provider: () => string): void {
  workspacesRootProvider = provider;
}

export function getChatsDbPath(): string {
  if (customDbPathForTests) return customDbPathForTests;
  return path.join(path.resolve(workspacesRootProvider()), 'chats.db');
}

export function getArtifactsDir(): string {
  const dbPath = getChatsDbPath();
  if (dbPath === ':memory:') {
    return path.join(path.resolve(workspacesRootProvider()), '.artifacts');
  }
  return path.join(path.dirname(dbPath), '.artifacts');
}

export function setChatsDbPathForTests(dbPath: string | null): void {
  closeChatsDb();
  customDbPathForTests = dbPath ? (dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath)) : null;
}

export function closeChatsDb(): void {
  if (dbInstance) {
    clearCachesForDb(dbInstance);
    try {
      dbInstance.close();
    } catch {
      // ignore teardown errors
    }
    dbInstance = null;
    dbInstancePath = null;
  }
}

function applyPragmas(db: DatabaseSync, isMemory: boolean): void {
  const pragmas = isMemory
    ? [
        'PRAGMA foreign_keys = ON;',
        'PRAGMA temp_store = MEMORY;',
        'PRAGMA cache_size = -65536;',
      ]
    : [
        'PRAGMA journal_mode = WAL;',
        'PRAGMA synchronous = NORMAL;',
        'PRAGMA foreign_keys = ON;',
        'PRAGMA busy_timeout = 8000;',
        'PRAGMA temp_store = MEMORY;',
        'PRAGMA cache_size = -65536;',
        'PRAGMA mmap_size = 268435456;',
        'PRAGMA wal_autocheckpoint = 2000;',
      ];
  for (const pragma of pragmas) {
    try {
      db.exec(pragma);
    } catch {
      // ignore unsupported pragma on unusual SQLite builds
    }
  }
}

const CHATS_DB_FTS_MAP_TRIGGERS_SQL = `
  DROP TRIGGER IF EXISTS trg_chat_messages_fts_ai;
  CREATE TRIGGER trg_chat_messages_fts_ai
  AFTER INSERT ON chat_messages
  WHEN NEW.status IN ('complete', 'partial', 'interrupted', 'stopped')
    AND (length(NEW.text) > 0 OR length(NEW.partial_text) > 0)
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'message' AND item_id = NEW.id
    );
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    VALUES (
      NEW.id,
      NEW.council_id,
      NEW.branch_id,
      'message',
      NEW.seq,
      NEW.role,
      CASE WHEN length(NEW.text) > 0 THEN NEW.text ELSE NEW.partial_text END
    );
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    VALUES ('message', NEW.id, NEW.council_id, last_insert_rowid());
  END;

  DROP TRIGGER IF EXISTS trg_chat_messages_fts_au;
  CREATE TRIGGER trg_chat_messages_fts_au
  AFTER UPDATE OF text, partial_text, status ON chat_messages
  WHEN (NEW.status != 'streaming' OR OLD.status != 'streaming')
    AND (NEW.text IS NOT OLD.text OR NEW.partial_text IS NOT OLD.partial_text OR NEW.status IS NOT OLD.status)
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'message' AND item_id = OLD.id
    );
    DELETE FROM chat_fts_map WHERE item_type = 'message' AND item_id = OLD.id;
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    SELECT
      NEW.id,
      NEW.council_id,
      NEW.branch_id,
      'message',
      NEW.seq,
      NEW.role,
      CASE WHEN length(NEW.text) > 0 THEN NEW.text ELSE NEW.partial_text END
    WHERE NEW.status IN ('complete', 'partial', 'interrupted', 'stopped')
      AND (length(NEW.text) > 0 OR length(NEW.partial_text) > 0);
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    SELECT 'message', NEW.id, NEW.council_id, last_insert_rowid()
    WHERE NEW.status IN ('complete', 'partial', 'interrupted', 'stopped')
      AND (length(NEW.text) > 0 OR length(NEW.partial_text) > 0);
  END;

  DROP TRIGGER IF EXISTS trg_chat_messages_fts_ad;
  CREATE TRIGGER trg_chat_messages_fts_ad
  AFTER DELETE ON chat_messages
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'message' AND item_id = OLD.id
    );
    DELETE FROM chat_fts_map WHERE item_type = 'message' AND item_id = OLD.id;
  END;

  DROP TRIGGER IF EXISTS trg_chat_board_fts_ai;
  CREATE TRIGGER trg_chat_board_fts_ai
  AFTER INSERT ON chat_board_messages
  WHEN length(NEW.text) > 0
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'board' AND item_id = NEW.council_id || ':board:' || NEW.seq
    );
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    VALUES (
      NEW.council_id || ':board:' || NEW.seq,
      NEW.council_id,
      'main',
      'board',
      NEW.seq,
      NEW.author || ' #' || NEW.channel,
      NEW.text
    );
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    VALUES ('board', NEW.council_id || ':board:' || NEW.seq, NEW.council_id, last_insert_rowid());
  END;

  DROP TRIGGER IF EXISTS trg_chat_board_fts_au;
  CREATE TRIGGER trg_chat_board_fts_au
  AFTER UPDATE OF text, author, channel ON chat_board_messages
  WHEN NEW.text IS NOT OLD.text OR NEW.author IS NOT OLD.author OR NEW.channel IS NOT OLD.channel
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'board' AND item_id = OLD.council_id || ':board:' || OLD.seq
    );
    DELETE FROM chat_fts_map WHERE item_type = 'board' AND item_id = OLD.council_id || ':board:' || OLD.seq;
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    SELECT
      NEW.council_id || ':board:' || NEW.seq,
      NEW.council_id,
      'main',
      'board',
      NEW.seq,
      NEW.author || ' #' || NEW.channel,
      NEW.text
    WHERE length(NEW.text) > 0;
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    SELECT 'board', NEW.council_id || ':board:' || NEW.seq, NEW.council_id, last_insert_rowid()
    WHERE length(NEW.text) > 0;
  END;

  DROP TRIGGER IF EXISTS trg_chat_board_fts_ad;
  CREATE TRIGGER trg_chat_board_fts_ad
  AFTER DELETE ON chat_board_messages
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'board' AND item_id = OLD.council_id || ':board:' || OLD.seq
    );
    DELETE FROM chat_fts_map WHERE item_type = 'board' AND item_id = OLD.council_id || ':board:' || OLD.seq;
  END;

  DROP TRIGGER IF EXISTS trg_chat_artifacts_fts_ai;
  CREATE TRIGGER trg_chat_artifacts_fts_ai
  AFTER INSERT ON chat_artifacts
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'artifact' AND item_id = NEW.id
    );
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    VALUES (
      NEW.id,
      NEW.council_id,
      'main',
      'artifact',
      NEW.source_seq,
      NEW.title,
      CASE WHEN length(NEW.content) > 0 THEN substr(NEW.content, 1, 65536) ELSE NEW.preview END
    );
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    VALUES ('artifact', NEW.id, NEW.council_id, last_insert_rowid());
  END;

  DROP TRIGGER IF EXISTS trg_chat_artifacts_fts_au;
  CREATE TRIGGER trg_chat_artifacts_fts_au
  AFTER UPDATE OF title, content, preview ON chat_artifacts
  WHEN NEW.title IS NOT OLD.title OR NEW.content IS NOT OLD.content OR NEW.preview IS NOT OLD.preview
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'artifact' AND item_id = OLD.id
    );
    DELETE FROM chat_fts_map WHERE item_type = 'artifact' AND item_id = OLD.id;
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    VALUES (
      NEW.id,
      NEW.council_id,
      'main',
      'artifact',
      NEW.source_seq,
      NEW.title,
      CASE WHEN length(NEW.content) > 0 THEN substr(NEW.content, 1, 65536) ELSE NEW.preview END
    );
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    VALUES ('artifact', NEW.id, NEW.council_id, last_insert_rowid());
  END;

  DROP TRIGGER IF EXISTS trg_chat_artifacts_fts_ad;
  CREATE TRIGGER trg_chat_artifacts_fts_ad
  AFTER DELETE ON chat_artifacts
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'artifact' AND item_id = OLD.id
    );
    DELETE FROM chat_fts_map WHERE item_type = 'artifact' AND item_id = OLD.id;
  END;

  DROP TRIGGER IF EXISTS trg_compaction_summaries_fts_ai;
  CREATE TRIGGER trg_compaction_summaries_fts_ai
  AFTER INSERT ON compaction_summaries
  WHEN length(NEW.rendered_markdown) > 0
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'summary' AND item_id = NEW.id
    );
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    VALUES (
      NEW.id,
      NEW.council_id,
      NEW.branch_id,
      'summary',
      NEW.end_seq,
      'compaction ' || NEW.scope || ' #' || NEW.start_seq || '-#' || NEW.end_seq,
      NEW.rendered_markdown
    );
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    VALUES ('summary', NEW.id, NEW.council_id, last_insert_rowid());
  END;

  DROP TRIGGER IF EXISTS trg_compaction_summaries_fts_ad;
  CREATE TRIGGER trg_compaction_summaries_fts_ad
  AFTER DELETE ON compaction_summaries
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'summary' AND item_id = OLD.id
    );
    DELETE FROM chat_fts_map WHERE item_type = 'summary' AND item_id = OLD.id;
  END;

  DROP TRIGGER IF EXISTS trg_research_ledger_fts_ai;
  CREATE TRIGGER trg_research_ledger_fts_ai
  AFTER INSERT ON research_ledger
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'ledger' AND item_id = NEW.council_id || ':' || NEW.ev_id
    );
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    VALUES (
      NEW.council_id || ':' || NEW.ev_id,
      NEW.council_id,
      'main',
      'ledger',
      NULL,
      NEW.ev_id || ' ' || NEW.title,
      NEW.snippet || ' ' || NEW.extracted_facts_json
    );
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    VALUES ('ledger', NEW.council_id || ':' || NEW.ev_id, NEW.council_id, last_insert_rowid());
  END;

  DROP TRIGGER IF EXISTS trg_research_ledger_fts_au;
  CREATE TRIGGER trg_research_ledger_fts_au
  AFTER UPDATE OF title, snippet, extracted_facts_json ON research_ledger
  WHEN NEW.title IS NOT OLD.title OR NEW.snippet IS NOT OLD.snippet OR NEW.extracted_facts_json IS NOT OLD.extracted_facts_json
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'ledger' AND item_id = OLD.council_id || ':' || OLD.ev_id
    );
    DELETE FROM chat_fts_map WHERE item_type = 'ledger' AND item_id = OLD.council_id || ':' || OLD.ev_id;
    INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
    VALUES (
      NEW.council_id || ':' || NEW.ev_id,
      NEW.council_id,
      'main',
      'ledger',
      NULL,
      NEW.ev_id || ' ' || NEW.title,
      NEW.snippet || ' ' || NEW.extracted_facts_json
    );
    INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
    VALUES ('ledger', NEW.council_id || ':' || NEW.ev_id, NEW.council_id, last_insert_rowid());
  END;

  DROP TRIGGER IF EXISTS trg_research_ledger_fts_ad;
  CREATE TRIGGER trg_research_ledger_fts_ad
  AFTER DELETE ON research_ledger
  BEGIN
    DELETE FROM chat_fts WHERE rowid = (
      SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'ledger' AND item_id = OLD.council_id || ':' || OLD.ev_id
    );
    DELETE FROM chat_fts_map WHERE item_type = 'ledger' AND item_id = OLD.council_id || ':' || OLD.ev_id;
  END;
`;

export function initChatsDb(explicitDb?: DatabaseSync): void {
  const db = explicitDb ?? getChatsDb();

  // Fast-path check: skip DDL/backfill when already upgraded.
  const objects = db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE name IN (
         'chat_fts_map',
         'idx_chat_fts_map_council',
         'idx_run_step_traces_started_at',
         'idx_run_checkpoints_status_heartbeat',
         'idx_chat_messages_streaming',
         'idx_chat_artifacts_external_path',
         'trg_chat_messages_fts_au',
         'trg_research_ledger_fts_ad',
         'run_step_traces'
       )`,
    )
    .all() as Array<{ type: string; name: string; sql: string | null }>;

  const byName = new Map(objects.map((o) => [o.name, o]));
  const hasTracesTable = byName.has('run_step_traces');
  const hasFtsMap = byName.has('chat_fts_map');
  const hasMapIdx = byName.has('idx_chat_fts_map_council');
  const hasAllIndexes =
    byName.has('idx_run_checkpoints_status_heartbeat') &&
    byName.has('idx_chat_messages_streaming') &&
    byName.has('idx_chat_artifacts_external_path') &&
    (!hasTracesTable || byName.has('idx_run_step_traces_started_at'));
  const triggersUpgraded =
    Boolean(byName.get('trg_chat_messages_fts_au')?.sql?.includes('chat_fts_map')) &&
    Boolean(byName.get('trg_research_ledger_fts_ad')?.sql?.includes('chat_fts_map'));

  if (hasFtsMap && hasMapIdx && hasAllIndexes && triggersUpgraded) {
    return;
  }

  db.exec('SAVEPOINT chats_db_init');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_fts_map (
        item_type TEXT NOT NULL,
        item_id TEXT NOT NULL,
        council_id TEXT NOT NULL,
        fts_rowid INTEGER NOT NULL,
        PRIMARY KEY (item_type, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_chat_fts_map_council
        ON chat_fts_map(council_id, item_type, fts_rowid);

      CREATE INDEX IF NOT EXISTS idx_run_checkpoints_status_heartbeat
        ON run_checkpoints(status, heartbeat_at DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_messages_streaming
        ON chat_messages(status) WHERE status = 'streaming';
      CREATE INDEX IF NOT EXISTS idx_chat_artifacts_external_path
        ON chat_artifacts(external_path) WHERE external_path IS NOT NULL;
    `);
    if (hasTracesTable) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_run_step_traces_started_at
          ON run_step_traces(started_at);
      `);
    }

    if (!hasFtsMap || !triggersUpgraded) {
      // Backfill mapping table from existing chat_fts rows (safe & idempotent).
      db.exec(`
        DELETE FROM chat_fts_map;
        INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
        SELECT item_type, item_id, council_id, rowid
        FROM chat_fts
        ORDER BY rowid ASC;
      `);
      const ftsCntRow = db.prepare('SELECT COUNT(*) AS cnt FROM chat_fts').get() as { cnt?: number };
      const mapCntRow = db.prepare('SELECT COUNT(*) AS cnt FROM chat_fts_map').get() as { cnt?: number };
      if (Number(ftsCntRow?.cnt ?? 0) > Number(mapCntRow?.cnt ?? 0)) {
        db.exec('DELETE FROM chat_fts WHERE rowid NOT IN (SELECT fts_rowid FROM chat_fts_map)');
      }
      db.exec(CHATS_DB_FTS_MAP_TRIGGERS_SQL);
    }

    db.exec('RELEASE SAVEPOINT chats_db_init');
    stmtCacheByDb.delete(db);
  } catch (err) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT chats_db_init');
      db.exec('RELEASE SAVEPOINT chats_db_init');
    } catch {
      // ignore savepoint cleanup error
    }
    throw err;
  }
}

export function getChatsDb(): DatabaseSync {
  const targetPath = getChatsDbPath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }

  closeChatsDb();
  const isMemory = targetPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  applyPragmas(db, isMemory);
  runMigrations(db, CHATS_DB_MIGRATIONS);
  initChatsDb(db);

  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

export function rollbackChatsDbTo(targetVersion: number) {
  const db = getChatsDb();
  clearCachesForDb(db);
  return rollbackMigrations(db, CHATS_DB_MIGRATIONS, targetVersion);
}

export function runInTransaction<T>(fn: (db: DatabaseSync) => T, explicitDb?: DatabaseSync): T {
  const db = explicitDb ?? getChatsDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure if already rolled back
    }
    persistedFingerprintsByDb.delete(db);
    ensuredMainBranchByDb.delete(db);
    throw err;
  }
}

function isBusySqliteError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(msg);
}

function sleepSyncMs(ms: number): void {
  if (ms <= 0) return;
  try {
    const view = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // spin fallback
    }
  }
}

export function runInTransactionWithRetry<T>(
  fn: (db: DatabaseSync) => T,
  options?: { maxRetries?: number; baseDelayMs?: number; db?: DatabaseSync },
): T {
  const maxRetries = Math.max(0, options?.maxRetries ?? 4);
  const baseDelayMs = Math.max(5, options?.baseDelayMs ?? 15);
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return runInTransaction(fn, options?.db);
    } catch (err) {
      lastErr = err;
      if (!isBusySqliteError(err) || attempt === maxRetries) {
        throw err;
      }
      sleepSyncMs(Math.min(250, baseDelayMs * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function estimateTokensApprox(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function extractMaxPrefixedNum(ids: Iterable<string>, prefix: 'ev' | 'cit'): number {
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  let maxNum = 0;
  for (const raw of ids) {
    const m = raw.match(re);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return maxNum;
}

export function extractMaxEvidenceNumberFromSession(session: Pick<CouncilSession, 'evidence' | 'report'>): number {
  let maxNum = extractMaxPrefixedNum(
    session.evidence.map((e) => e.id),
    'ev',
  );
  const md = session.report?.markdown;
  if (md) {
    const matches = md.matchAll(/\[ev-(\d+)\]/gi);
    for (const m of matches) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return maxNum;
}

export function extractMaxCitationNumberFromSession(session: Pick<CouncilSession, 'citations'>): number {
  return extractMaxPrefixedNum(
    session.citations.map((c) => c.id),
    'cit',
  );
}

export function hasCouncilSessionInDb(councilId: string): boolean {
  const db = getChatsDb();
  const row = prepareCached(db, 'SELECT 1 AS found FROM chat_sessions WHERE id = ?').get(councilId) as
    | { found?: number }
    | undefined;
  return Boolean(row?.found);
}

export function generateUniqueCouncilId(title: string): string {
  const slug = validateSafeSlug(title.slice(0, 28)) ?? 'council';
  for (let i = 0; i < 8; i += 1) {
    const candidate = `${slug}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    if (!hasCouncilSessionInDb(candidate)) return candidate;
  }
  return `${slug}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
}

export function allocateNextEvidenceNum(councilId: string, minFloor = 1): number {
  const db = getChatsDb();
  const floor = Math.max(1, Math.floor(minFloor));
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `UPDATE chat_sessions
       SET next_evidence_num = MAX(next_evidence_num, ?) + 1,
           updated_at = ?
       WHERE id = ?
       RETURNING next_evidence_num - 1 AS allocated`,
    )
    .get(floor, now, councilId) as { allocated?: number } | undefined;
  if (!row || typeof row.allocated !== 'number') {
    throw new Error(`Cannot allocate evidence ID: council session "${councilId}" not found in chats.db.`);
  }
  const cached = persistedFingerprintsByDb.get(db)?.get(councilId);
  if (cached?.sessionCols) {
    const nextVal = row.allocated + 1;
    if (nextVal > Number(cached.sessionCols.values.next_evidence_num ?? 0)) {
      cached.sessionCols.values.next_evidence_num = nextVal;
    }
    cached.sessionCols.values.updated_at = now;
  }
  return row.allocated;
}

export function allocateNextEvidenceId(councilId: string, minFloor = 1): string {
  return `ev-${allocateNextEvidenceNum(councilId, minFloor)}`;
}

export function allocateNextCitationNum(councilId: string, minFloor = 1): number {
  const db = getChatsDb();
  const floor = Math.max(1, Math.floor(minFloor));
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `UPDATE chat_sessions
       SET next_citation_num = MAX(next_citation_num, ?) + 1,
           updated_at = ?
       WHERE id = ?
       RETURNING next_citation_num - 1 AS allocated`,
    )
    .get(floor, now, councilId) as { allocated?: number } | undefined;
  if (!row || typeof row.allocated !== 'number') {
    throw new Error(`Cannot allocate citation ID: council session "${councilId}" not found in chats.db.`);
  }
  const cached = persistedFingerprintsByDb.get(db)?.get(councilId);
  if (cached?.sessionCols) {
    const nextVal = row.allocated + 1;
    if (nextVal > Number(cached.sessionCols.values.next_citation_num ?? 0)) {
      cached.sessionCols.values.next_citation_num = nextVal;
    }
    cached.sessionCols.values.updated_at = now;
  }
  return row.allocated;
}

export function allocateNextCitationId(councilId: string, minFloor = 1): string {
  return `cit-${allocateNextCitationNum(councilId, minFloor)}`;
}

export function peekNextEvidenceNum(session: CouncilSession): number {
  const memNext = Math.max(
    sessionEvidenceFloors.get(session) ?? 1,
    extractMaxEvidenceNumberFromSession(session) + 1,
  );
  if (!hasCouncilSessionInDb(session.id)) return memNext;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT next_evidence_num FROM chat_sessions WHERE id = ?')
    .get(session.id) as { next_evidence_num?: number } | undefined;
  return Math.max(memNext, Number(row?.next_evidence_num ?? 1));
}

export function allocateSessionEvidenceId(session: CouncilSession): string {
  const memFloor = Math.max(
    sessionEvidenceFloors.get(session) ?? 1,
    extractMaxEvidenceNumberFromSession(session) + 1,
  );
  if (hasCouncilSessionInDb(session.id)) {
    const num = allocateNextEvidenceNum(session.id, memFloor);
    sessionEvidenceFloors.set(session, num + 1);
    return `ev-${num}`;
  }
  sessionEvidenceFloors.set(session, memFloor + 1);
  return `ev-${memFloor}`;
}

export function allocateSessionCitationId(session: CouncilSession): string {
  const memFloor = Math.max(
    sessionCitationFloors.get(session) ?? 1,
    extractMaxCitationNumberFromSession(session) + 1,
  );
  if (hasCouncilSessionInDb(session.id)) {
    const num = allocateNextCitationNum(session.id, memFloor);
    sessionCitationFloors.set(session, num + 1);
    return `cit-${num}`;
  }
  sessionCitationFloors.set(session, memFloor + 1);
  return `cit-${memFloor}`;
}

// ---------------------------------------------------------------------------
// Message / Branch / Board helpers
// ---------------------------------------------------------------------------

function deriveChatMessageStatus(msg: ChatMessage): ChatMessageStatus {
  if (msg.stage === 'error' && (!msg.status || msg.status === 'streaming' || msg.status === 'pending')) {
    return 'error';
  }
  if (msg.stage === 'stopped' && (!msg.status || msg.status === 'streaming' || msg.status === 'pending')) {
    return 'stopped';
  }
  if (msg.stage === 'done' && (!msg.status || msg.status === 'streaming' || msg.status === 'pending')) {
    return 'complete';
  }
  if (msg.status) return msg.status;
  if (msg.stage === 'planning' || msg.stage === 'researching' || msg.stage === 'synthesizing' || msg.stage === 'auditing') {
    return 'streaming';
  }
  return 'complete';
}

interface BranchRow {
  council_id: string;
  branch_id: string;
  parent_branch_id: string | null;
  fork_after_seq: number;
  label: string | null;
  created_at: string;
}

function mapBranchRow(row: BranchRow): ChatBranchRecord {
  return {
    councilId: row.council_id,
    branchId: row.branch_id,
    parentBranchId: row.parent_branch_id,
    forkAfterSeq: Number(row.fork_after_seq),
    label: row.label,
    createdAt: row.created_at,
  };
}

export function ensureMainBranch(councilId: string, createdAt?: string, explicitDb?: DatabaseSync): void {
  const db = explicitDb ?? getChatsDb();
  let ensured = ensuredMainBranchByDb.get(db);
  if (ensured?.has(councilId)) return;
  prepareCached(
    db,
    `INSERT OR IGNORE INTO chat_branches (council_id, branch_id, parent_branch_id, fork_after_seq, label, created_at)
     VALUES (?, 'main', NULL, 0, 'Main', ?)`,
  ).run(councilId, createdAt ?? new Date().toISOString());
  if (!ensured) {
    ensured = new Set();
    ensuredMainBranchByDb.set(db, ensured);
  }
  ensured.add(councilId);
}

export function listBranches(councilId: string): ChatBranchRecord[] {
  const db = getChatsDb();
  const rows = db
    .prepare(
      `SELECT council_id, branch_id, parent_branch_id, fork_after_seq, label, created_at
       FROM chat_branches
       WHERE council_id = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(councilId) as unknown as BranchRow[];
  return rows.map(mapBranchRow);
}

export function createBranch(params: {
  councilId: string;
  branchId?: string;
  parentBranchId: string | null;
  forkAfterSeq: number;
  label?: string;
  createdAt?: string;
}): ChatBranchRecord {
  const db = getChatsDb();
  const branchId = params.branchId?.trim() || `br-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const createdAt = params.createdAt ?? new Date().toISOString();
  const forkAfterSeq = Math.max(0, Math.floor(params.forkAfterSeq));
  const label = params.label?.trim().slice(0, 120) || null;
  db.prepare(
    `INSERT INTO chat_branches (council_id, branch_id, parent_branch_id, fork_after_seq, label, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(params.councilId, branchId, params.parentBranchId, forkAfterSeq, label, createdAt);
  return {
    councilId: params.councilId,
    branchId,
    parentBranchId: params.parentBranchId,
    forkAfterSeq,
    label,
    createdAt,
  };
}

export function setActiveBranch(councilId: string, branchId: string): void {
  const db = getChatsDb();
  const branch = db
    .prepare('SELECT branch_id FROM chat_branches WHERE council_id = ? AND branch_id = ?')
    .get(councilId, branchId) as { branch_id?: string } | undefined;
  if (!branch) {
    throw new Error(`Branch "${branchId}" not found for council "${councilId}".`);
  }
  db.prepare('UPDATE chat_sessions SET active_branch_id = ?, updated_at = ? WHERE id = ?').run(
    branchId,
    new Date().toISOString(),
    councilId,
  );
  invalidateCouncilFingerprints(db, councilId);
}

interface BranchLineageSegment {
  branchId: string;
  minSeqExclusive: number;
  maxSeqInclusive: number;
}

function resolveBranchLineageSegments(
  councilId: string,
  branchId: string,
  explicitDb?: DatabaseSync,
): BranchLineageSegment[] {
  const db = explicitDb ?? getChatsDb();
  const rows = db
    .prepare(
      `SELECT council_id, branch_id, parent_branch_id, fork_after_seq, label, created_at
       FROM chat_branches
       WHERE council_id = ?`,
    )
    .all(councilId) as unknown as BranchRow[];
  const byId = new Map(rows.map((r) => [r.branch_id, mapBranchRow(r)]));
  const start = byId.get(branchId);
  if (!start) {
    return [{ branchId, minSeqExclusive: -1, maxSeqInclusive: Number.MAX_SAFE_INTEGER }];
  }

  const segments: BranchLineageSegment[] = [];
  let cur: ChatBranchRecord | undefined = start;
  let upper = Number.MAX_SAFE_INTEGER;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.branchId)) {
    seen.add(cur.branchId);
    const forkAfter = cur.parentBranchId ? cur.forkAfterSeq : -1;
    if (upper > forkAfter) {
      segments.push({
        branchId: cur.branchId,
        minSeqExclusive: forkAfter,
        maxSeqInclusive: upper,
      });
    }
    upper = Math.min(upper, forkAfter);
    cur = cur.parentBranchId ? byId.get(cur.parentBranchId) : undefined;
  }
  return segments;
}

interface ChatMessageRow {
  id: string;
  council_id: string;
  branch_id: string;
  seq: number;
  role: string;
  status: string;
  text: string;
  partial_text: string;
  model: string | null;
  thinking_level: string | null;
  research_mode: string | null;
  chat_mode: string | null;
  stage: string | null;
  report_updated: number;
  truncated: number;
  truncation_reason: string | null;
  error_message: string | null;
  token_estimate: number;
  routing_meta_json: string | null;
  thinking_summary: string | null;
  topic_plan_json: string | null;
  research_stats_json: string | null;
  artifact_ids_json: string;
  idempotency_key: string | null;
  run_id: string | null;
  started_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapChatMessageRow(row: ChatMessageRow): ChatMessage {
  const routingMeta = safeJsonParse<ChatMessage['routingMeta']>(row.routing_meta_json, undefined);
  const topicPlan = safeJsonParse<ChatMessage['topicPlan']>(row.topic_plan_json, undefined);
  const researchStats = safeJsonParse<ChatMessage['researchStats']>(row.research_stats_json, undefined);
  const artifactIds = safeJsonParse<string[]>(row.artifact_ids_json, []);
  return {
    id: row.id,
    role: row.role === 'user' ? 'user' : 'assistant',
    text: row.text,
    timestamp: row.created_at,
    seq: Number(row.seq),
    branchId: row.branch_id,
    status: row.status as ChatMessageStatus,
    ...(row.partial_text ? { partialText: row.partial_text } : {}),
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    updatedAt: row.updated_at,
    ...(artifactIds.length > 0 ? { artifactIds } : {}),
    tokenEstimate: Number(row.token_estimate),
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
    ...(row.run_id ? { runId: row.run_id } : {}),
    ...(row.truncated ? { truncated: true } : {}),
    ...(row.truncation_reason ? { truncationReason: row.truncation_reason } : {}),
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.thinking_level ? { thinkingLevel: row.thinking_level as ChatMessage['thinkingLevel'] } : {}),
    ...(row.research_mode ? { researchMode: row.research_mode as ChatMessage['researchMode'] } : {}),
    ...(row.chat_mode ? { chatMode: row.chat_mode as ChatMessage['chatMode'] } : {}),
    ...(row.stage ? { stage: row.stage as ChatMessage['stage'] } : {}),
    ...(row.report_updated ? { reportUpdated: true } : {}),
    ...(row.thinking_summary ? { thinkingSummary: row.thinking_summary } : {}),
    ...(topicPlan ? { topicPlan } : {}),
    ...(researchStats ? { researchStats } : {}),
    ...(routingMeta ? { routingMeta } : {}),
  };
}

function getNextSeqForBranch(councilId: string, branchId: string, explicitDb?: DatabaseSync): number {
  const db = explicitDb ?? getChatsDb();
  const segments = resolveBranchLineageSegments(councilId, branchId, db);
  let maxSeq = 0;
  for (const seg of segments) {
    const row = db
      .prepare(
        `SELECT COALESCE(MAX(seq), 0) AS max_seq
         FROM chat_messages
         WHERE council_id = ? AND branch_id = ? AND seq > ? AND seq <= ?`,
      )
      .get(councilId, seg.branchId, seg.minSeqExclusive, seg.maxSeqInclusive) as { max_seq?: number } | undefined;
    const val = Number(row?.max_seq ?? 0);
    if (val > maxSeq) maxSeq = val;
  }
  return maxSeq + 1;
}

export function upsertChatMessage(
  councilId: string,
  msg: ChatMessage,
  options?: { branchId?: string; seq?: number; db?: DatabaseSync; skipSessionSeqUpdate?: boolean },
): ChatMessage {
  const exec = (db: DatabaseSync): ChatMessage => {
    const branchId = options?.branchId ?? msg.branchId ?? getActiveBranchId(councilId, db);
    ensureMainBranch(councilId, msg.timestamp, db);

    if (msg.idempotencyKey) {
      const existingByIdem = prepareCached(
        db,
        'SELECT * FROM chat_messages WHERE council_id = ? AND idempotency_key = ?',
      ).get(councilId, msg.idempotencyKey) as unknown as ChatMessageRow | undefined;
      if (existingByIdem) {
        return mapChatMessageRow(existingByIdem);
      }
    }

    const existingById = prepareCached(
      db,
      'SELECT seq, branch_id, idempotency_key, started_at, created_at FROM chat_messages WHERE id = ?',
    ).get(msg.id) as
      | {
          seq: number;
          branch_id: string;
          idempotency_key: string | null;
          started_at: string | null;
          created_at: string;
        }
      | undefined;

    const seq = existingById
      ? Number(existingById.seq)
      : options?.seq ?? msg.seq ?? getNextSeqForBranch(councilId, branchId, db);
    const effectiveBranch = existingById ? existingById.branch_id : branchId;
    const status = deriveChatMessageStatus(msg);
    const updatedAt = msg.updatedAt ?? new Date().toISOString();
    const createdAt = msg.timestamp || updatedAt;
    const tokenEstimate = msg.tokenEstimate ?? estimateTokensApprox(msg.text || msg.partialText || '');
    const partialText = msg.partialText ?? '';
    const routingMetaJson = msg.routingMeta ? JSON.stringify(msg.routingMeta) : null;
    const topicPlanJson = msg.topicPlan ? JSON.stringify(msg.topicPlan) : null;
    const researchStatsJson = msg.researchStats ? JSON.stringify(msg.researchStats) : null;
    const artifactIds = msg.artifactIds ?? [];
    const artifactIdsJson = JSON.stringify(artifactIds);
    const startedAtParam = msg.startedAt ?? createdAt;

    if (existingById) {
      prepareCached(
        db,
        `UPDATE chat_messages
         SET role = ?, status = ?, text = ?, partial_text = ?, model = ?, thinking_level = ?,
             research_mode = ?, chat_mode = ?, stage = ?, report_updated = ?, truncated = ?,
             truncation_reason = ?, error_message = ?, token_estimate = ?, routing_meta_json = ?,
             thinking_summary = ?, topic_plan_json = ?, research_stats_json = ?, artifact_ids_json = ?,
             run_id = ?, started_at = COALESCE(?, started_at), updated_at = ?
         WHERE id = ?`,
      ).run(
        msg.role,
        status,
        msg.text,
        partialText,
        msg.model ?? null,
        msg.thinkingLevel ?? null,
        msg.researchMode ?? null,
        msg.chatMode ?? null,
        msg.stage ?? null,
        msg.reportUpdated ? 1 : 0,
        msg.truncated ? 1 : 0,
        msg.truncationReason ?? null,
        msg.errorMessage ?? null,
        tokenEstimate,
        routingMetaJson,
        msg.thinkingSummary ?? null,
        topicPlanJson,
        researchStatsJson,
        artifactIdsJson,
        msg.runId ?? null,
        startedAtParam,
        updatedAt,
        msg.id,
      );
    } else {
      prepareCached(
        db,
        `INSERT INTO chat_messages (
          id, council_id, branch_id, seq, role, status, text, partial_text, model, thinking_level,
          research_mode, chat_mode, stage, report_updated, truncated, truncation_reason, error_message,
          token_estimate, routing_meta_json, thinking_summary, topic_plan_json, research_stats_json,
          artifact_ids_json, idempotency_key, run_id, started_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        msg.id,
        councilId,
        effectiveBranch,
        seq,
        msg.role,
        status,
        msg.text,
        partialText,
        msg.model ?? null,
        msg.thinkingLevel ?? null,
        msg.researchMode ?? null,
        msg.chatMode ?? null,
        msg.stage ?? null,
        msg.reportUpdated ? 1 : 0,
        msg.truncated ? 1 : 0,
        msg.truncationReason ?? null,
        msg.errorMessage ?? null,
        tokenEstimate,
        routingMetaJson,
        msg.thinkingSummary ?? null,
        topicPlanJson,
        researchStatsJson,
        artifactIdsJson,
        msg.idempotencyKey ?? null,
        msg.runId ?? null,
        startedAtParam,
        createdAt,
        updatedAt,
      );
    }

    if (!options?.skipSessionSeqUpdate) {
      prepareCached(
        db,
        `UPDATE chat_sessions
         SET next_chat_seq = MAX(next_chat_seq, ?), updated_at = ?
         WHERE id = ?`,
      ).run(seq + 1, updatedAt, councilId);
    }

    const effectiveCreatedAt = existingById ? existingById.created_at : createdAt;
    const effectiveStartedAt = startedAtParam ?? existingById?.started_at ?? null;
    const effectiveIdemKey = existingById ? existingById.idempotency_key : (msg.idempotencyKey ?? null);

    const cached = persistedFingerprintsByDb.get(db)?.get(councilId);
    if (cached) {
      if (!options?.skipSessionSeqUpdate && cached.sessionCols) {
        const prevNextChat = Number(cached.sessionCols.values.next_chat_seq ?? 0);
        if (seq + 1 > prevNextChat) {
          cached.sessionCols.values.next_chat_seq = seq + 1;
        }
        cached.sessionCols.values.updated_at = updatedAt;
      }
      cached.chat.set(msg.id, {
        branchId: effectiveBranch,
        seq,
        contentFingerprint: computeChatContentFingerprint({
          branchId: effectiveBranch,
          seq,
          role: msg.role,
          status,
          text: msg.text,
          partialText,
          model: msg.model ?? null,
          thinkingLevel: msg.thinkingLevel ?? null,
          researchMode: msg.researchMode ?? null,
          chatMode: msg.chatMode ?? null,
          stage: msg.stage ?? null,
          reportUpdated: msg.reportUpdated ? 1 : 0,
          truncated: msg.truncated ? 1 : 0,
          truncationReason: msg.truncationReason ?? null,
          errorMessage: msg.errorMessage ?? null,
          tokenEstimate,
          routingMetaJson,
          thinkingSummary: msg.thinkingSummary ?? null,
          topicPlanJson,
          researchStatsJson,
          artifactIdsJson,
          idempotencyKey: effectiveIdemKey,
          runId: msg.runId ?? null,
          startedAt: effectiveStartedAt,
          createdAt: effectiveCreatedAt,
        }),
        updatedAt,
        ref: msg,
        role: msg.role,
        status,
        text: msg.text,
        partialText,
        model: msg.model ?? null,
        thinkingLevel: msg.thinkingLevel ?? null,
        researchMode: msg.researchMode ?? null,
        chatMode: msg.chatMode ?? null,
        stage: msg.stage ?? null,
        reportUpdated: msg.reportUpdated ? 1 : 0,
        truncated: msg.truncated ? 1 : 0,
        truncationReason: msg.truncationReason ?? null,
        errorMessage: msg.errorMessage ?? null,
        tokenEstimate,
        routingMetaRef: msg.routingMeta,
        thinkingSummary: msg.thinkingSummary ?? null,
        topicPlanRef: msg.topicPlan,
        researchStatsRef: msg.researchStats,
        artifactIdsRef: msg.artifactIds,
        artifactIdsLen: msg.artifactIds?.length ?? 0,
        idempotencyKey: effectiveIdemKey,
        runId: msg.runId ?? null,
        startedAt: effectiveStartedAt,
        createdAt: effectiveCreatedAt,
      });
    }

    return {
      id: msg.id,
      role: msg.role === 'user' ? 'user' : 'assistant',
      text: msg.text,
      timestamp: effectiveCreatedAt,
      seq,
      branchId: effectiveBranch,
      status,
      ...(partialText ? { partialText } : {}),
      ...(effectiveStartedAt ? { startedAt: effectiveStartedAt } : {}),
      updatedAt,
      ...(artifactIds.length > 0 ? { artifactIds } : {}),
      tokenEstimate,
      ...(effectiveIdemKey ? { idempotencyKey: effectiveIdemKey } : {}),
      ...(msg.runId ? { runId: msg.runId } : {}),
      ...(msg.truncated ? { truncated: true } : {}),
      ...(msg.truncationReason ? { truncationReason: msg.truncationReason } : {}),
      ...(msg.errorMessage ? { errorMessage: msg.errorMessage } : {}),
      ...(msg.model ? { model: msg.model } : {}),
      ...(msg.thinkingLevel ? { thinkingLevel: msg.thinkingLevel } : {}),
      ...(msg.researchMode ? { researchMode: msg.researchMode } : {}),
      ...(msg.chatMode ? { chatMode: msg.chatMode } : {}),
      ...(msg.stage ? { stage: msg.stage } : {}),
      ...(msg.reportUpdated ? { reportUpdated: true } : {}),
      ...(msg.thinkingSummary ? { thinkingSummary: msg.thinkingSummary } : {}),
      ...(msg.topicPlan ? { topicPlan: msg.topicPlan } : {}),
      ...(msg.researchStats ? { researchStats: msg.researchStats } : {}),
      ...(msg.routingMeta ? { routingMeta: msg.routingMeta } : {}),
    };
  };

  return options?.db ? exec(options.db) : runInTransaction(exec);
}

export function getActiveBranchId(councilId: string, explicitDb?: DatabaseSync): string {
  const db = explicitDb ?? getChatsDb();
  const row = prepareCached(db, 'SELECT active_branch_id FROM chat_sessions WHERE id = ?').get(councilId) as
    | { active_branch_id?: string }
    | undefined;
  return row?.active_branch_id || 'main';
}

export interface PaginatedChatMessages {
  messages: ChatMessage[];
  branchId: string;
  hasMore: boolean;
  nextBeforeSeq: number | null;
  totalCount: number;
}

export function getChatMessagesPage(
  councilId: string,
  options?: { branchId?: string; limit?: number; beforeSeq?: number | null },
): PaginatedChatMessages {
  const db = getChatsDb();
  const branchId = options?.branchId?.trim() || getActiveBranchId(councilId, db);
  const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 60)));
  const beforeSeq =
    options?.beforeSeq !== undefined && options?.beforeSeq !== null && Number.isFinite(Number(options.beforeSeq))
      ? Math.floor(Number(options.beforeSeq))
      : null;

  const segments = resolveBranchLineageSegments(councilId, branchId, db);
  if (segments.length === 0) {
    return { messages: [], branchId, hasMore: false, nextBeforeSeq: null, totalCount: 0 };
  }

  const segClauses = segments.map(() => '(branch_id = ? AND seq > ? AND seq <= ?)').join(' OR ');
  const segParams: Array<string | number> = [];
  for (const s of segments) {
    segParams.push(s.branchId, s.minSeqExclusive, s.maxSeqInclusive);
  }

  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM chat_messages WHERE council_id = ? AND (${segClauses})`)
    .get(councilId, ...segParams) as { cnt?: number } | undefined;
  const totalCount = Number(countRow?.cnt ?? 0);

  const pageParams: Array<string | number> = [councilId, ...segParams];
  let beforeClause = '';
  if (beforeSeq !== null) {
    beforeClause = ' AND seq < ?';
    pageParams.push(beforeSeq);
  }
  pageParams.push(limit + 1);

  const rows = db
    .prepare(
      `SELECT * FROM chat_messages
       WHERE council_id = ? AND (${segClauses})${beforeClause}
       ORDER BY seq DESC
       LIMIT ?`,
    )
    .all(...pageParams) as unknown as ChatMessageRow[];

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  pageRows.reverse();
  const messages = pageRows.map(mapChatMessageRow);
  const nextBeforeSeq = hasMore && messages.length > 0 ? (messages[0].seq ?? null) : null;

  return {
    messages,
    branchId,
    hasMore,
    nextBeforeSeq,
    totalCount,
  };
}

export function getAllChatMessagesForBranch(
  councilId: string,
  branchId?: string,
  explicitDb?: DatabaseSync,
): ChatMessage[] {
  const db = explicitDb ?? getChatsDb();
  const targetBranch = branchId ?? getActiveBranchId(councilId, db);
  const segments = resolveBranchLineageSegments(councilId, targetBranch, db);
  if (segments.length === 0) return [];
  const segClauses = segments.map(() => '(branch_id = ? AND seq > ? AND seq <= ?)').join(' OR ');
  const segParams: Array<string | number> = [];
  for (const s of segments) {
    segParams.push(s.branchId, s.minSeqExclusive, s.maxSeqInclusive);
  }
  const rows = db
    .prepare(
      `SELECT * FROM chat_messages
       WHERE council_id = ? AND (${segClauses})
       ORDER BY seq ASC`,
    )
    .all(councilId, ...segParams) as unknown as ChatMessageRow[];
  return rows.map(mapChatMessageRow);
}

export function forkChatBranchFromMessage(params: {
  councilId: string;
  targetMessageId: string;
  updatedUserMsg: ChatMessage;
  newAssistantMsg: ChatMessage;
  label?: string;
  newTitle?: string;
  newBrief?: string;
}): {
  branch: ChatBranchRecord;
  messages: ChatMessage[];
  updatedUserMsg: ChatMessage;
  newAssistantMsg: ChatMessage;
} {
  return runInTransaction((db) => {
    const activeBranchId = getActiveBranchId(params.councilId, db);
    ensureMainBranch(params.councilId, params.updatedUserMsg.timestamp, db);

    const targetRow = db
      .prepare('SELECT * FROM chat_messages WHERE council_id = ? AND id = ?')
      .get(params.councilId, params.targetMessageId) as unknown as ChatMessageRow | undefined;
    if (!targetRow) {
      throw new Error(`Target message "${params.targetMessageId}" not found in chats.db.`);
    }

    const forkSeq = Number(targetRow.seq);
    const forkAfterSeq = Math.max(0, forkSeq - 1);
    const branchId = `br-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = params.updatedUserMsg.timestamp || new Date().toISOString();
    const label = params.label?.trim().slice(0, 120) || `Edit at turn #${forkSeq}`;

    db.prepare(
      `INSERT INTO chat_branches (council_id, branch_id, parent_branch_id, fork_after_seq, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(params.councilId, branchId, activeBranchId, forkAfterSeq, label, createdAt);

    const savedUser = upsertChatMessage(
      params.councilId,
      { ...params.updatedUserMsg, branchId, seq: forkSeq },
      { branchId, seq: forkSeq, db },
    );
    const savedAssistant = upsertChatMessage(
      params.councilId,
      { ...params.newAssistantMsg, branchId, seq: forkSeq + 1 },
      { branchId, seq: forkSeq + 1, db },
    );

    const sets: string[] = [
      'active_branch_id = ?',
      'next_chat_seq = MAX(next_chat_seq, ?)',
      'updated_at = ?',
    ];
    const vals: Array<string | number> = [branchId, forkSeq + 2, createdAt];
    if (params.newTitle !== undefined) {
      sets.push('title = ?');
      vals.push(params.newTitle);
    }
    if (params.newBrief !== undefined) {
      sets.push('research_brief = ?');
      vals.push(params.newBrief);
    }
    vals.push(params.councilId);
    db.prepare(`UPDATE chat_sessions SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    invalidateCouncilFingerprints(db, params.councilId);

    const messages = getAllChatMessagesForBranch(params.councilId, branchId, db);
    return {
      branch: {
        councilId: params.councilId,
        branchId,
        parentBranchId: activeBranchId,
        forkAfterSeq,
        label,
        createdAt,
      },
      messages,
      updatedUserMsg: savedUser,
      newAssistantMsg: savedAssistant,
    };
  });
}

// ---------------------------------------------------------------------------
// Board helpers
// ---------------------------------------------------------------------------

interface BoardMessageRow {
  council_id: string;
  seq: number;
  channel: string;
  author: string;
  text: string;
  artifact_ids_json: string;
  meta_json: string;
  created_at: string;
}

function mapBoardMessageRow(row: BoardMessageRow): BoardMessage {
  const meta = safeJsonParse<Partial<BoardMessage>>(row.meta_json, {});
  return {
    seq: Number(row.seq),
    channel: row.channel,
    author: row.author,
    text: row.text,
    timestamp: row.created_at,
    mentions: Array.isArray(meta.mentions) ? meta.mentions : [],
    channelMentions: Array.isArray(meta.channelMentions) ? meta.channelMentions : [],
    isAll: Boolean(meta.isAll),
    isDone: Boolean(meta.isDone),
    isStall: Boolean(meta.isStall),
    isQuota: Boolean(meta.isQuota),
    isFeedback: Boolean(meta.isFeedback),
    isDefaultFeedback: Boolean(meta.isDefaultFeedback),
    ...(meta.feedbackBody !== undefined ? { feedbackBody: meta.feedbackBody } : {}),
    refs: Array.isArray(meta.refs) ? meta.refs : [],
  };
}

export function upsertBoardMessage(
  councilId: string,
  msg: BoardMessage,
  explicitDb?: DatabaseSync,
  options?: { skipSessionSeqUpdate?: boolean },
): void {
  const db = explicitDb ?? getChatsDb();
  const metaJson = serializeBoardMeta(msg);
  prepareCached(
    db,
    `INSERT INTO chat_board_messages (council_id, seq, channel, author, text, artifact_ids_json, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, '[]', ?, ?)
     ON CONFLICT(council_id, seq) DO UPDATE SET
       channel = excluded.channel,
       author = excluded.author,
       text = excluded.text,
       meta_json = excluded.meta_json,
       created_at = excluded.created_at`,
  ).run(
    councilId,
    msg.seq,
    msg.channel,
    msg.author,
    msg.text,
    metaJson,
    msg.timestamp,
  );
  if (!options?.skipSessionSeqUpdate) {
    prepareCached(
      db,
      `UPDATE chat_sessions SET next_board_seq = MAX(next_board_seq, ?) WHERE id = ?`,
    ).run(msg.seq + 1, councilId);
  }
  const cached = persistedFingerprintsByDb.get(db)?.get(councilId);
  if (cached) {
    if (!options?.skipSessionSeqUpdate && cached.sessionCols) {
      const prevNextBoard = Number(cached.sessionCols.values.next_board_seq ?? 0);
      if (msg.seq + 1 > prevNextBoard) {
        cached.sessionCols.values.next_board_seq = msg.seq + 1;
      }
    }
    cached.board.set(
      msg.seq,
      computeBoardFingerprint(msg.channel, msg.author, msg.timestamp, metaJson, msg.text),
    );
    cached.boardFast.delete(msg.seq);
  }
}

export interface PaginatedBoardMessages {
  messages: BoardMessage[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
  totalCount: number;
}

export function getBoardMessagesPage(
  councilId: string,
  options?: { channel?: string; limit?: number; beforeSeq?: number | null },
): PaginatedBoardMessages {
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 100)));
  const channel = options?.channel?.trim() || null;
  const beforeSeq =
    options?.beforeSeq !== undefined && options?.beforeSeq !== null && Number.isFinite(Number(options.beforeSeq))
      ? Math.floor(Number(options.beforeSeq))
      : null;

  const whereParts = ['council_id = ?'];
  const baseParams: Array<string | number> = [councilId];
  if (channel) {
    whereParts.push('channel = ?');
    baseParams.push(channel);
  }
  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM chat_board_messages WHERE ${whereParts.join(' AND ')}`)
    .get(...baseParams) as { cnt?: number } | undefined;
  const totalCount = Number(countRow?.cnt ?? 0);

  const pageParts = [...whereParts];
  const pageParams = [...baseParams];
  if (beforeSeq !== null) {
    pageParts.push('seq < ?');
    pageParams.push(beforeSeq);
  }
  pageParams.push(limit + 1);

  const rows = db
    .prepare(
      `SELECT * FROM chat_board_messages
       WHERE ${pageParts.join(' AND ')}
       ORDER BY seq DESC
       LIMIT ?`,
    )
    .all(...pageParams) as unknown as BoardMessageRow[];

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  pageRows.reverse();
  const messages = pageRows.map(mapBoardMessageRow);
  const nextBeforeSeq = hasMore && messages.length > 0 ? messages[0].seq : null;

  return { messages, hasMore, nextBeforeSeq, totalCount };
}

// ---------------------------------------------------------------------------
// Artifacts (inline <= 512 KB, disk-spill > 512 KB under .artifacts/)
// ---------------------------------------------------------------------------

interface ArtifactRow {
  id: string;
  council_id: string;
  kind: string;
  title: string;
  mime_type: string;
  content: string;
  external_path: string | null;
  byte_length: number;
  token_estimate: number;
  sha256: string;
  preview: string;
  source_msg_id: string | null;
  source_seq: number | null;
  created_by: string | null;
  created_at: string;
}

function mapArtifactMetaRow(row: ArtifactRow): ChatArtifactRecord {
  return {
    id: row.id,
    councilId: row.council_id,
    kind: row.kind as ChatArtifactKind,
    title: row.title,
    mimeType: row.mime_type,
    externalPath: row.external_path,
    byteLength: Number(row.byte_length),
    tokenEstimate: Number(row.token_estimate),
    sha256: row.sha256,
    preview: row.preview,
    sourceMsgId: row.source_msg_id,
    sourceSeq: row.source_seq === null ? null : Number(row.source_seq),
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

export function storeArtifact(params: {
  id?: string;
  councilId: string;
  kind: ChatArtifactKind;
  title: string;
  mimeType?: string;
  content: string;
  sourceMsgId?: string | null;
  sourceSeq?: number | null;
  createdBy?: string | null;
  createdAt?: string;
  db?: DatabaseSync;
}): ChatArtifactRecord {
  const id = params.id?.trim() || `art-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const mimeType = params.mimeType?.trim() || 'text/plain';
  const rawContent = params.content ?? '';
  const byteLength = Buffer.byteLength(rawContent, 'utf8');
  const sha256 = crypto.createHash('sha256').update(rawContent, 'utf8').digest('hex');
  const tokenEstimate = estimateTokensApprox(rawContent);
  const preview = rawContent.slice(0, ARTIFACT_PREVIEW_MAX_CHARS);
  const createdAt = params.createdAt ?? new Date().toISOString();

  let inlineContent = rawContent;
  let externalPath: string | null = null;
  if (byteLength > ARTIFACT_INLINE_MAX_BYTES) {
    const artifactsDir = getArtifactsDir();
    const blobName = `${sha256}.blob`;
    const fullPath = resolveSafeChildPath(artifactsDir, blobName);
    if (!fs.existsSync(fullPath)) {
      atomicWriteFileSyncWithRetry(fullPath, rawContent);
    }
    externalPath = `.artifacts/${blobName}`;
    inlineContent = '';
  }

  const exec = (db: DatabaseSync): ChatArtifactRecord => {
    db.prepare(
      `INSERT INTO chat_artifacts (
        id, council_id, kind, title, mime_type, content, external_path,
        byte_length, token_estimate, sha256, preview,
        source_msg_id, source_seq, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      params.councilId,
      params.kind,
      params.title.trim().slice(0, 200) || params.kind,
      mimeType,
      inlineContent,
      externalPath,
      byteLength,
      tokenEstimate,
      sha256,
      preview,
      params.sourceMsgId ?? null,
      params.sourceSeq ?? null,
      params.createdBy ?? null,
      createdAt,
    );

    // For disk-spilled artifacts, index the leading text slice into chat_fts so recall still finds it.
    if (externalPath && rawContent.length > 0) {
      prepareCached(
        db,
        `DELETE FROM chat_fts WHERE rowid = (
           SELECT fts_rowid FROM chat_fts_map WHERE item_type = 'artifact' AND item_id = ?
         )`,
      ).run(id);
      const ftsRes = prepareCached(
        db,
        `INSERT INTO chat_fts (item_id, council_id, branch_id, item_type, seq, title, text)
         VALUES (?, ?, 'main', 'artifact', ?, ?, ?)`,
      ).run(
        id,
        params.councilId,
        params.sourceSeq ?? null,
        params.title.trim().slice(0, 200) || params.kind,
        rawContent.slice(0, ARTIFACT_FTS_MAX_CHARS),
      );
      prepareCached(
        db,
        `INSERT OR REPLACE INTO chat_fts_map (item_type, item_id, council_id, fts_rowid)
         VALUES ('artifact', ?, ?, ?)`,
      ).run(id, params.councilId, Number(ftsRes.lastInsertRowid));
    }

    return {
      id,
      councilId: params.councilId,
      kind: params.kind,
      title: params.title.trim().slice(0, 200) || params.kind,
      mimeType,
      externalPath,
      byteLength,
      tokenEstimate,
      sha256,
      preview,
      sourceMsgId: params.sourceMsgId ?? null,
      sourceSeq: params.sourceSeq ?? null,
      createdBy: params.createdBy ?? null,
      createdAt,
    };
  };

  return params.db ? exec(params.db) : runInTransaction(exec);
}

export function getArtifact(
  councilId: string,
  artifactId: string,
  options?: { includeContent?: boolean; offsetChars?: number; limitChars?: number },
): ChatArtifactRecord | null {
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM chat_artifacts WHERE council_id = ? AND id = ?')
    .get(councilId, artifactId) as unknown as ArtifactRow | undefined;
  if (!row) return null;
  const meta = mapArtifactMetaRow(row);
  if (options?.includeContent === false) return meta;

  let fullContent = row.content;
  if (row.external_path) {
    const dbPath = getChatsDbPath();
    const baseDir = dbPath === ':memory:' ? path.resolve(workspacesRootProvider()) : path.dirname(dbPath);
    const fullPath = resolveSafeChildPath(baseDir, row.external_path);
    fullContent = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : '';
  }

  const totalChars = fullContent.length;
  const hasSlice = options?.offsetChars !== undefined || options?.limitChars !== undefined;
  if (!hasSlice) {
    return { ...meta, content: fullContent, totalChars, truncated: false };
  }
  const offset = Math.max(0, Math.floor(options?.offsetChars ?? 0));
  const limit = Math.max(1, Math.min(256_000, Math.floor(options?.limitChars ?? 8_000)));
  const sliced = fullContent.slice(offset, offset + limit);
  return {
    ...meta,
    content: sliced,
    totalChars,
    truncated: offset + limit < totalChars,
  };
}

export function listArtifacts(councilId: string, limit = 100): ChatArtifactRecord[] {
  const db = getChatsDb();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT * FROM chat_artifacts
       WHERE council_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(councilId, safeLimit) as unknown as ArtifactRow[];
  return rows.map(mapArtifactMetaRow);
}

// ---------------------------------------------------------------------------
// Pinned Memory CRUD
// ---------------------------------------------------------------------------

interface PinnedMemoryRow {
  id: string;
  council_id: string;
  kind: string;
  title: string;
  content: string;
  token_estimate: number;
  priority: number;
  pinned_by: string;
  source_seq_start: number | null;
  source_seq_end: number | null;
  source_message_id: string | null;
  active: number;
  version: number;
  created_at: string;
  updated_at: string;
}

function mapPinnedMemoryRow(row: PinnedMemoryRow): PinnedMemoryRecord {
  return {
    id: row.id,
    councilId: row.council_id,
    kind: row.kind as PinnedMemoryKind,
    title: row.title,
    content: row.content,
    tokenEstimate: Number(row.token_estimate),
    priority: Number(row.priority),
    pinnedBy: row.pinned_by,
    sourceSeqStart: row.source_seq_start === null ? null : Number(row.source_seq_start),
    sourceSeqEnd: row.source_seq_end === null ? null : Number(row.source_seq_end),
    sourceMessageId: row.source_message_id,
    active: Boolean(row.active),
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listPinnedMemory(
  councilId: string,
  options?: { activeOnly?: boolean },
): PinnedMemoryRecord[] {
  const db = getChatsDb();
  const rows = options?.activeOnly
    ? (db
        .prepare(
          `SELECT * FROM pinned_memory
           WHERE council_id = ? AND active = 1
           ORDER BY priority DESC, updated_at DESC`,
        )
        .all(councilId) as unknown as PinnedMemoryRow[])
    : (db
        .prepare(
          `SELECT * FROM pinned_memory
           WHERE council_id = ?
           ORDER BY active DESC, priority DESC, updated_at DESC`,
        )
        .all(councilId) as unknown as PinnedMemoryRow[]);
  return rows.map(mapPinnedMemoryRow);
}

export function createPinnedMemory(params: {
  id?: string;
  councilId: string;
  kind: PinnedMemoryKind;
  title: string;
  content: string;
  priority?: number;
  pinnedBy?: string;
  sourceSeqStart?: number | null;
  sourceSeqEnd?: number | null;
  sourceMessageId?: string | null;
  active?: boolean;
  db?: DatabaseSync;
}): PinnedMemoryRecord {
  const db = params.db ?? getChatsDb();
  const id = params.id?.trim() || `pin-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();
  const title = params.title.trim().slice(0, 160);
  const content = params.content.trim();
  const tokenEstimate = estimateTokensApprox(`${title}\n${content}`);
  const priority = Number.isFinite(params.priority) ? Math.floor(params.priority!) : 100;
  const pinnedBy = params.pinnedBy?.trim() || 'user';
  const active = params.active !== false ? 1 : 0;

  db.prepare(
    `INSERT INTO pinned_memory (
      id, council_id, kind, title, content, token_estimate, priority, pinned_by,
      source_seq_start, source_seq_end, source_message_id, active, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    id,
    params.councilId,
    params.kind,
    title,
    content,
    tokenEstimate,
    priority,
    pinnedBy,
    params.sourceSeqStart ?? null,
    params.sourceSeqEnd ?? null,
    params.sourceMessageId ?? null,
    active,
    now,
    now,
  );

  const row = db.prepare('SELECT * FROM pinned_memory WHERE id = ?').get(id) as unknown as PinnedMemoryRow;
  return mapPinnedMemoryRow(row);
}

export function updatePinnedMemory(
  councilId: string,
  itemId: string,
  patch: Partial<{
    kind: PinnedMemoryKind;
    title: string;
    content: string;
    priority: number;
    active: boolean;
  }>,
): PinnedMemoryRecord | null {
  const db = getChatsDb();
  const existing = db
    .prepare('SELECT * FROM pinned_memory WHERE council_id = ? AND id = ?')
    .get(councilId, itemId) as unknown as PinnedMemoryRow | undefined;
  if (!existing) return null;

  const nextKind = patch.kind ?? (existing.kind as PinnedMemoryKind);
  const nextTitle = patch.title !== undefined ? patch.title.trim().slice(0, 160) : existing.title;
  const nextContent = patch.content !== undefined ? patch.content.trim() : existing.content;
  const nextPriority = patch.priority !== undefined && Number.isFinite(patch.priority)
    ? Math.floor(patch.priority)
    : existing.priority;
  const nextActive = patch.active !== undefined ? (patch.active ? 1 : 0) : existing.active;
  const nextTokens = estimateTokensApprox(`${nextTitle}\n${nextContent}`);
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE pinned_memory
     SET kind = ?, title = ?, content = ?, token_estimate = ?, priority = ?, active = ?,
         version = version + 1, updated_at = ?
     WHERE council_id = ? AND id = ?`,
  ).run(nextKind, nextTitle, nextContent, nextTokens, nextPriority, nextActive, now, councilId, itemId);

  const updated = db
    .prepare('SELECT * FROM pinned_memory WHERE council_id = ? AND id = ?')
    .get(councilId, itemId) as unknown as PinnedMemoryRow;
  return mapPinnedMemoryRow(updated);
}

export function deletePinnedMemory(councilId: string, itemId: string): boolean {
  const db = getChatsDb();
  const res = db
    .prepare('DELETE FROM pinned_memory WHERE council_id = ? AND id = ?')
    .run(councilId, itemId);
  return Number(res.changes ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Compaction Summaries
// ---------------------------------------------------------------------------

interface CompactionSummaryRow {
  id: string;
  council_id: string;
  branch_id: string;
  scope: string;
  level: number;
  start_seq: number;
  end_seq: number;
  parent_summary_id: string | null;
  child_summary_ids_json: string;
  structured_json: string;
  rendered_markdown: string;
  token_estimate: number;
  raw_tokens_replaced: number;
  summarizer_model: string;
  verification_status: string;
  verification_json: string;
  superseded: number;
  cost_usd: number;
  prompt_tokens: number;
  completion_tokens: number;
  created_at: string;
}

function mapCompactionSummaryRow(row: CompactionSummaryRow): CompactionSummaryRecord {
  return {
    id: row.id,
    councilId: row.council_id,
    branchId: row.branch_id,
    scope: row.scope === 'board' ? 'board' : 'chat',
    level: Number(row.level),
    startSeq: Number(row.start_seq),
    endSeq: Number(row.end_seq),
    parentSummaryId: row.parent_summary_id,
    childSummaryIds: safeJsonParse<string[]>(row.child_summary_ids_json, []),
    structured: safeJsonParse<Record<string, unknown>>(row.structured_json, {}),
    renderedMarkdown: row.rendered_markdown,
    tokenEstimate: Number(row.token_estimate),
    rawTokensReplaced: Number(row.raw_tokens_replaced),
    summarizerModel: row.summarizer_model,
    verificationStatus: row.verification_status as CompactionVerificationStatus,
    verification: safeJsonParse<Record<string, unknown>>(row.verification_json, {}),
    superseded: Boolean(row.superseded),
    costUsd: Number(row.cost_usd ?? 0),
    promptTokens: Number(row.prompt_tokens ?? 0),
    completionTokens: Number(row.completion_tokens ?? 0),
    createdAt: row.created_at,
  };
}

export function insertCompactionSummary(params: {
  id?: string;
  councilId: string;
  branchId?: string;
  scope: 'chat' | 'board';
  level?: number;
  startSeq: number;
  endSeq: number;
  parentSummaryId?: string | null;
  childSummaryIds?: string[];
  structured: Record<string, unknown>;
  renderedMarkdown: string;
  tokenEstimate: number;
  rawTokensReplaced: number;
  summarizerModel: string;
  verificationStatus: CompactionVerificationStatus;
  verification: Record<string, unknown>;
  superseded?: boolean;
  costUsd?: number;
  promptTokens?: number;
  completionTokens?: number;
  db?: DatabaseSync;
}): CompactionSummaryRecord {
  const exec = (db: DatabaseSync): CompactionSummaryRecord => {
    const id = params.id?.trim() || `cmp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const branchId = params.branchId ?? 'main';
    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO compaction_summaries (
        id, council_id, branch_id, scope, level, start_seq, end_seq, parent_summary_id,
        child_summary_ids_json, structured_json, rendered_markdown, token_estimate,
        raw_tokens_replaced, summarizer_model, verification_status, verification_json,
        superseded, cost_usd, prompt_tokens, completion_tokens, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      params.councilId,
      branchId,
      params.scope,
      Math.max(0, Math.floor(params.level ?? 0)),
      Math.floor(params.startSeq),
      Math.floor(params.endSeq),
      params.parentSummaryId ?? null,
      JSON.stringify(params.childSummaryIds ?? []),
      JSON.stringify(params.structured),
      params.renderedMarkdown,
      Math.max(0, Math.floor(params.tokenEstimate)),
      Math.max(0, Math.floor(params.rawTokensReplaced)),
      params.summarizerModel,
      params.verificationStatus,
      JSON.stringify(params.verification),
      params.superseded ? 1 : 0,
      Number(params.costUsd ?? 0),
      Math.max(0, Math.floor(params.promptTokens ?? 0)),
      Math.max(0, Math.floor(params.completionTokens ?? 0)),
      createdAt,
    );

    if (params.childSummaryIds && params.childSummaryIds.length > 0) {
      const stmt = db.prepare(
        `UPDATE compaction_summaries
         SET superseded = 1, parent_summary_id = ?
         WHERE council_id = ? AND id = ?`,
      );
      for (const childId of params.childSummaryIds) {
        stmt.run(id, params.councilId, childId);
      }
    }

    db.prepare('UPDATE chat_sessions SET last_compacted_at = ?, updated_at = ? WHERE id = ?').run(
      createdAt,
      createdAt,
      params.councilId,
    );

    const row = db
      .prepare('SELECT * FROM compaction_summaries WHERE id = ?')
      .get(id) as unknown as CompactionSummaryRow;
    return mapCompactionSummaryRow(row);
  };

  return params.db ? exec(params.db) : runInTransaction(exec);
}

export function listCompactionSummaries(
  councilId: string,
  options?: { branchId?: string; scope?: 'chat' | 'board'; includeSuperseded?: boolean },
): CompactionSummaryRecord[] {
  const db = getChatsDb();
  const where = ['council_id = ?'];
  const params: Array<string | number> = [councilId];
  if (options?.branchId) {
    where.push('branch_id = ?');
    params.push(options.branchId);
  }
  if (options?.scope) {
    where.push('scope = ?');
    params.push(options.scope);
  }
  if (!options?.includeSuperseded) {
    where.push('superseded = 0');
  }
  const rows = db
    .prepare(
      `SELECT * FROM compaction_summaries
       WHERE ${where.join(' AND ')}
       ORDER BY start_seq ASC, level ASC`,
    )
    .all(...params) as unknown as CompactionSummaryRow[];
  return rows.map(mapCompactionSummaryRow);
}

export function getCompactionSummaryById(
  councilId: string,
  summaryId: string,
): CompactionSummaryRecord | null {
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM compaction_summaries WHERE council_id = ? AND id = ?')
    .get(councilId, summaryId) as unknown as CompactionSummaryRow | undefined;
  return row ? mapCompactionSummaryRow(row) : null;
}

export function getCompactionSummaryMessages(
  councilId: string,
  summaryId: string,
): { summary: CompactionSummaryRecord; messages: ChatMessage[]; boardMessages: BoardMessage[] } | null {
  const summary = getCompactionSummaryById(councilId, summaryId);
  if (!summary) return null;
  const db = getChatsDb();

  if (summary.scope === 'board') {
    const rows = db
      .prepare(
        `SELECT * FROM chat_board_messages
         WHERE council_id = ? AND seq >= ? AND seq <= ?
         ORDER BY seq ASC`,
      )
      .all(councilId, summary.startSeq, summary.endSeq) as unknown as BoardMessageRow[];
    return {
      summary,
      messages: [],
      boardMessages: rows.map(mapBoardMessageRow),
    };
  }

  const allOnBranch = getAllChatMessagesForBranch(councilId, summary.branchId, db);
  const ranged = allOnBranch.filter(
    (m) => typeof m.seq === 'number' && m.seq >= summary.startSeq && m.seq <= summary.endSeq,
  );
  return {
    summary,
    messages: ranged,
    boardMessages: [],
  };
}

// ---------------------------------------------------------------------------
// Run Checkpoints
// ---------------------------------------------------------------------------

interface RunCheckpointRow {
  run_id: string;
  council_id: string;
  branch_id: string;
  assistant_msg_id: string | null;
  kind: string;
  status: string;
  current_stage: string;
  completed_stages_json: string;
  checkpoint_json: string;
  model: string;
  error_message: string | null;
  attempts: number;
  started_at: string;
  heartbeat_at: string;
  completed_at: string | null;
}

function mapRunCheckpointRow(row: RunCheckpointRow): RunCheckpointRecord {
  return {
    runId: row.run_id,
    councilId: row.council_id,
    branchId: row.branch_id,
    assistantMsgId: row.assistant_msg_id,
    kind: row.kind as RunCheckpointKind,
    status: row.status as RunCheckpointStatus,
    currentStage: row.current_stage,
    completedStages: safeJsonParse<string[]>(row.completed_stages_json, []),
    checkpoint: safeJsonParse<Record<string, unknown>>(row.checkpoint_json, {}),
    model: row.model,
    errorMessage: row.error_message,
    attempts: Number(row.attempts),
    startedAt: row.started_at,
    heartbeatAt: row.heartbeat_at,
    completedAt: row.completed_at,
  };
}

export function upsertRunCheckpoint(params: {
  runId: string;
  councilId: string;
  branchId?: string;
  assistantMsgId?: string | null;
  kind: RunCheckpointKind;
  status: RunCheckpointStatus;
  currentStage: string;
  completedStages?: string[];
  checkpoint?: Record<string, unknown>;
  model: string;
  errorMessage?: string | null;
  attempts?: number;
  startedAt?: string;
  heartbeatAt?: string;
  completedAt?: string | null;
}): RunCheckpointRecord {
  const db = getChatsDb();
  const now = new Date().toISOString();
  const startedAt = params.startedAt ?? now;
  const heartbeatAt = params.heartbeatAt ?? now;
  db.prepare(
    `INSERT INTO run_checkpoints (
      run_id, council_id, branch_id, assistant_msg_id, kind, status,
      current_stage, completed_stages_json, checkpoint_json, model,
      error_message, attempts, started_at, heartbeat_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      status = excluded.status,
      current_stage = excluded.current_stage,
      completed_stages_json = excluded.completed_stages_json,
      checkpoint_json = excluded.checkpoint_json,
      model = excluded.model,
      error_message = excluded.error_message,
      attempts = excluded.attempts,
      heartbeat_at = excluded.heartbeat_at,
      completed_at = excluded.completed_at`,
  ).run(
    params.runId,
    params.councilId,
    params.branchId ?? 'main',
    params.assistantMsgId ?? null,
    params.kind,
    params.status,
    params.currentStage,
    JSON.stringify(params.completedStages ?? []),
    JSON.stringify(params.checkpoint ?? {}),
    params.model,
    params.errorMessage ?? null,
    Math.max(1, Math.floor(params.attempts ?? 1)),
    startedAt,
    heartbeatAt,
    params.completedAt ?? null,
  );
  const row = db
    .prepare('SELECT * FROM run_checkpoints WHERE run_id = ?')
    .get(params.runId) as unknown as RunCheckpointRow;
  return mapRunCheckpointRow(row);
}

export function getRunCheckpoint(runId: string): RunCheckpointRecord | null {
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM run_checkpoints WHERE run_id = ?')
    .get(runId) as unknown as RunCheckpointRow | undefined;
  return row ? mapRunCheckpointRow(row) : null;
}

export function listRunCheckpoints(
  councilId: string,
  options?: { status?: RunCheckpointStatus; limit?: number },
): RunCheckpointRecord[] {
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const rows = options?.status
    ? (db
        .prepare(
          `SELECT * FROM run_checkpoints
           WHERE council_id = ? AND status = ?
           ORDER BY heartbeat_at DESC
           LIMIT ?`,
        )
        .all(councilId, options.status, limit) as unknown as RunCheckpointRow[])
    : (db
        .prepare(
          `SELECT * FROM run_checkpoints
           WHERE council_id = ?
           ORDER BY heartbeat_at DESC
           LIMIT ?`,
        )
        .all(councilId, limit) as unknown as RunCheckpointRow[]);
  return rows.map(mapRunCheckpointRow);
}

// ---------------------------------------------------------------------------
// Research Ledger (Evidence persistence)
// ---------------------------------------------------------------------------

interface ResearchLedgerRow {
  council_id: string;
  ev_id: string;
  provider: string;
  requested_provider: string | null;
  query: string;
  url: string;
  title: string;
  snippet: string;
  extracted_facts_json: string;
  full_text_artifact_id: string | null;
  doi: string | null;
  arxiv_id: string | null;
  pmid: string | null;
  authors_json: string | null;
  venue: string | null;
  publication_year: number | null;
  citation_count: number | null;
  epistemic_tier: number | null;
  is_retracted: number;
  tier_blocked: number;
  verdict: string | null;
  verdict_note: string | null;
  retrieved_by: string | null;
  retrieved_at: string;
  metadata_json: string;
}

function mapLedgerRowToEvidence(row: ResearchLedgerRow): EvidenceRecord {
  const meta = safeJsonParse<Partial<EvidenceRecord>>(row.metadata_json, {});
  const extractedFacts = safeJsonParse<string[]>(row.extracted_facts_json, []);
  const authors = safeJsonParse<string[] | undefined>(row.authors_json, undefined);
  return {
    ...meta,
    id: row.ev_id,
    provider: row.provider as EvidenceRecord['provider'],
    ...(row.requested_provider ? { requestedProvider: row.requested_provider as EvidenceRecord['requestedProvider'] } : {}),
    query: row.query,
    url: row.url,
    title: row.title,
    rawSnippet: row.snippet,
    extractedFacts,
    ...(row.doi ? { doi: row.doi } : {}),
    ...(row.arxiv_id ? { arxivId: row.arxiv_id } : {}),
    ...(row.pmid ? { pmid: row.pmid } : {}),
    ...(authors ? { authors } : {}),
    ...(row.venue ? { venue: row.venue } : {}),
    ...(row.publication_year !== null ? { publicationYear: Number(row.publication_year) } : {}),
    ...(row.citation_count !== null ? { citationCount: Number(row.citation_count) } : {}),
    ...(row.epistemic_tier !== null ? { epistemicTier: Number(row.epistemic_tier) as EvidenceRecord['epistemicTier'] } : {}),
    ...(row.is_retracted ? { isRetracted: true } : {}),
    ...(row.tier_blocked ? { tierBlocked: true } : {}),
    retrievedBy: row.retrieved_by ?? 'coordinator',
    retrievedAt: row.retrieved_at,
  };
}

function extractEvidenceColumns(ev: EvidenceRecord) {
  const {
    id,
    provider,
    requestedProvider,
    query,
    url,
    title,
    rawSnippet,
    extractedFacts,
    doi,
    arxivId,
    pmid,
    authors,
    venue,
    publicationYear,
    citationCount,
    epistemicTier,
    isRetracted,
    tierBlocked,
    retrievedBy,
    retrievedAt,
    ...restMeta
  } = ev;
  const snippet = rawSnippet ?? '';
  const extractedFactsJson = JSON.stringify(extractedFacts ?? []);
  const authorsJson = authors ? JSON.stringify(authors) : null;
  const effectiveRetrievedBy = retrievedBy ?? 'coordinator';
  const effectiveRetrievedAt = retrievedAt ?? new Date().toISOString();
  const metadataJson = JSON.stringify(restMeta);
  return {
    id,
    provider,
    requestedProvider: requestedProvider ?? null,
    query,
    url,
    title,
    snippet,
    extractedFactsJson,
    doi: doi ?? null,
    arxivId: arxivId ?? null,
    pmid: pmid ?? null,
    authorsJson,
    venue: venue ?? null,
    publicationYear: publicationYear ?? null,
    citationCount: citationCount ?? null,
    epistemicTier: epistemicTier ?? null,
    isRetracted: isRetracted ? 1 : 0,
    tierBlocked: tierBlocked ? 1 : 0,
    retrievedBy: effectiveRetrievedBy,
    retrievedAt: effectiveRetrievedAt,
    hasExplicitRetrievedAt: retrievedAt !== undefined,
    metadataJson,
  };
}

export function upsertResearchLedgerEntry(
  councilId: string,
  ev: EvidenceRecord,
  explicitDb?: DatabaseSync,
): void {
  const db = explicitDb ?? getChatsDb();
  const c = extractEvidenceColumns(ev);

  prepareCached(
    db,
    `INSERT INTO research_ledger (
      council_id, ev_id, provider, requested_provider, query, url, title, snippet,
      extracted_facts_json, full_text_artifact_id, doi, arxiv_id, pmid, authors_json,
      venue, publication_year, citation_count, epistemic_tier, is_retracted, tier_blocked,
      verdict, verdict_note, retrieved_by, retrieved_at, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)
    ON CONFLICT(council_id, ev_id) DO UPDATE SET
      provider = excluded.provider,
      requested_provider = excluded.requested_provider,
      query = excluded.query,
      url = excluded.url,
      title = excluded.title,
      snippet = excluded.snippet,
      extracted_facts_json = excluded.extracted_facts_json,
      doi = excluded.doi,
      arxiv_id = excluded.arxiv_id,
      pmid = excluded.pmid,
      authors_json = excluded.authors_json,
      venue = excluded.venue,
      publication_year = excluded.publication_year,
      citation_count = excluded.citation_count,
      epistemic_tier = excluded.epistemic_tier,
      is_retracted = excluded.is_retracted,
      tier_blocked = excluded.tier_blocked,
      retrieved_by = excluded.retrieved_by,
      retrieved_at = excluded.retrieved_at,
      metadata_json = excluded.metadata_json`,
  ).run(
    councilId,
    c.id,
    c.provider,
    c.requestedProvider,
    c.query,
    c.url,
    c.title,
    c.snippet,
    c.extractedFactsJson,
    c.doi,
    c.arxivId,
    c.pmid,
    c.authorsJson,
    c.venue,
    c.publicationYear,
    c.citationCount,
    c.epistemicTier,
    c.isRetracted,
    c.tierBlocked,
    c.retrievedBy,
    c.retrievedAt,
    c.metadataJson,
  );

  const cached = persistedFingerprintsByDb.get(db)?.get(councilId);
  if (cached) {
    cached.evidence.set(c.id, computeEvidenceFingerprint(c));
    cached.evidenceFast.delete(c.id);
  }
}

export function listResearchLedger(councilId: string, explicitDb?: DatabaseSync): EvidenceRecord[] {
  const db = explicitDb ?? getChatsDb();
  const rows = db
    .prepare(
      `SELECT * FROM research_ledger
       WHERE council_id = ?
       ORDER BY rowid ASC`,
    )
    .all(councilId) as unknown as ResearchLedgerRow[];
  return rows.map(mapLedgerRowToEvidence);
}

// ---------------------------------------------------------------------------
// FTS5 Search & Embeddings
// ---------------------------------------------------------------------------

function buildSafeFtsMatchQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .replace(/["'()*:^~+-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^(AND|OR|NOT|NEAR)$/i.test(t));
  if (tokens.length === 0) return null;
  return tokens
    .slice(0, 12)
    .map((t) => `"${t}"`)
    .join(' OR ');
}

export function searchChatFts(params: {
  councilId: string;
  query: string;
  branchId?: string;
  itemTypes?: Array<'message' | 'board' | 'artifact' | 'summary' | 'ledger'>;
  limit?: number;
}): ChatFtsSearchHit[] {
  const matchExpr = buildSafeFtsMatchQuery(params.query);
  if (!matchExpr) return [];
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(50, Math.floor(params.limit ?? 12)));

  // 2-phase FTS5 search:
  // 1) Unary `+rowid` forces FTS5 to execute MATCH once (INDEX 0:M7) and filter rowids via a bloom-filtered
  //    LIST SUBQUERY over covering index idx_chat_fts_map_council(council_id, item_type, fts_rowid) before
  //    reading chat_fts_content or computing bm25 for unrelated councils.
  // 2) Only compute expensive snippet() on the top-K ranked rowids.
  const mapWhere = ['council_id = ?'];
  const sqlParams: Array<string | number> = [matchExpr, params.councilId];
  if (params.itemTypes && params.itemTypes.length > 0) {
    mapWhere.push(`item_type IN (${params.itemTypes.map(() => '?').join(', ')})`);
    sqlParams.push(...params.itemTypes);
  }

  const rankedWhere = [
    'chat_fts MATCH ?',
    `+rowid IN (SELECT fts_rowid FROM chat_fts_map WHERE ${mapWhere.join(' AND ')})`,
  ];
  if (params.branchId) {
    rankedWhere.push("(branch_id = ? OR item_type IN ('board', 'artifact', 'ledger'))");
    sqlParams.push(params.branchId);
  }
  sqlParams.push(limit, matchExpr);

  const sql = `WITH ranked AS (
         SELECT rowid AS rid, bm25(chat_fts) AS rank
         FROM chat_fts
         WHERE ${rankedWhere.join(' AND ')}
         ORDER BY rank ASC
         LIMIT ?
       )
       SELECT chat_fts.item_id, chat_fts.council_id, chat_fts.branch_id, chat_fts.item_type,
              chat_fts.seq, chat_fts.title,
              snippet(chat_fts, 6, '[', ']', '…', 20) AS snippet,
              r.rank
       FROM ranked r
       JOIN chat_fts ON chat_fts.rowid = r.rid
       WHERE chat_fts MATCH ?
       ORDER BY r.rank ASC`;

  const rows = prepareCached(db, sql).all(...sqlParams) as Array<{
    item_id: string;
    council_id: string;
    branch_id: string;
    item_type: ChatFtsSearchHit['itemType'];
    seq: number | null;
    title: string;
    snippet: string;
    rank: number;
  }>;

  return rows.map((r) => ({
    itemId: r.item_id,
    councilId: r.council_id,
    branchId: r.branch_id,
    itemType: r.item_type,
    seq: r.seq === null ? null : Number(r.seq),
    title: r.title,
    snippet: r.snippet,
    rank: Number(r.rank),
  }));
}

export function upsertChatEmbedding(params: {
  itemId: string;
  councilId: string;
  branchId?: string;
  itemType: string;
  seq?: number | null;
  vector: Float32Array;
  embeddingModel: string;
}): void {
  const db = getChatsDb();
  const blob = Buffer.from(params.vector.buffer, params.vector.byteOffset, params.vector.byteLength);
  db.prepare(
    `INSERT INTO chat_embeddings (
      item_id, council_id, branch_id, item_type, seq, embedding_blob, embedding_dim, embedding_model, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET
      embedding_blob = excluded.embedding_blob,
      embedding_dim = excluded.embedding_dim,
      embedding_model = excluded.embedding_model,
      updated_at = excluded.updated_at`,
  ).run(
    params.itemId,
    params.councilId,
    params.branchId ?? 'main',
    params.itemType,
    params.seq ?? null,
    blob,
    params.vector.length,
    params.embeddingModel,
    new Date().toISOString(),
  );
}

export function getChatEmbeddings(councilId: string, embeddingDim?: number): ChatEmbeddingRecord[] {
  const db = getChatsDb();
  const rows = embeddingDim
    ? (db
        .prepare('SELECT * FROM chat_embeddings WHERE council_id = ? AND embedding_dim = ?')
        .all(councilId, embeddingDim) as Array<{
        item_id: string;
        council_id: string;
        branch_id: string;
        item_type: string;
        seq: number | null;
        embedding_blob: Uint8Array;
        embedding_dim: number;
        embedding_model: string;
        updated_at: string;
      }>)
    : (db
        .prepare('SELECT * FROM chat_embeddings WHERE council_id = ?')
        .all(councilId) as Array<{
        item_id: string;
        council_id: string;
        branch_id: string;
        item_type: string;
        seq: number | null;
        embedding_blob: Uint8Array;
        embedding_dim: number;
        embedding_model: string;
        updated_at: string;
      }>);

  return rows.map((r) => {
    const buf = Buffer.from(r.embedding_blob);
    const vec = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
    return {
      itemId: r.item_id,
      councilId: r.council_id,
      branchId: r.branch_id,
      itemType: r.item_type,
      seq: r.seq === null ? null : Number(r.seq),
      vector: new Float32Array(vec),
      embeddingDim: Number(r.embedding_dim),
      embeddingModel: r.embedding_model,
      updatedAt: r.updated_at,
    };
  });
}

// ---------------------------------------------------------------------------
// PRISMA 2020 & Risk of Bias persistence (C-05)
// ---------------------------------------------------------------------------

export function savePrisma2020State<T>(councilId: string, state: T): void {
  const db = getChatsDb();
  db.prepare('UPDATE chat_sessions SET prisma_2020_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(state),
    new Date().toISOString(),
    councilId,
  );
}

export function loadPrisma2020State<T>(councilId: string): T | null {
  const db = getChatsDb();
  const row = db
    .prepare('SELECT prisma_2020_json FROM chat_sessions WHERE id = ?')
    .get(councilId) as { prisma_2020_json?: string | null } | undefined;
  if (!row?.prisma_2020_json) return null;
  return safeJsonParse<T | null>(row.prisma_2020_json, null);
}

export function saveRobAssessments<T>(councilId: string, entries: Array<[string, T]>): void {
  const db = getChatsDb();
  db.prepare('UPDATE chat_sessions SET rob_assessments_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(entries),
    new Date().toISOString(),
    councilId,
  );
}

export function loadRobAssessments<T>(councilId: string): Map<string, T> {
  const db = getChatsDb();
  const row = db
    .prepare('SELECT rob_assessments_json FROM chat_sessions WHERE id = ?')
    .get(councilId) as { rob_assessments_json?: string | null } | undefined;
  if (!row?.rob_assessments_json) return new Map();
  const parsed = safeJsonParse<Array<[string, T]>>(row.rob_assessments_json, []);
  return Array.isArray(parsed) ? new Map(parsed) : new Map();
}

// ---------------------------------------------------------------------------
// Full Session Save / Load / Summary / Delete
// ---------------------------------------------------------------------------

interface SessionRow {
  id: string;
  title: string;
  research_brief: string;
  status: string;
  orchestration_stage: string;
  active_branch_id: string;
  default_model: string;
  default_thinking_level: string;
  research_mode: string;
  provider_policy_json: string;
  model_policy_json: string | null;
  monitor_json: string;
  view_json: string | null;
  prefs_json: string;
  report_title: string;
  report_markdown: string;
  report_revision: number;
  report_word_count: number;
  report_edited_by_user: number;
  report_truncated: number;
  report_truncation_warning: string | null;
  members_json: string;
  channels_json: string;
  sections_meta_json: string;
  sections_json: string;
  citations_json: string;
  activities_json: string;
  storm_json: string | null;
  matrix_json: string | null;
  prisma_screening_json: string | null;
  block_tier4_sources: number;
  custom_storm_personas_json: string | null;
  scoped_doc_ids_json: string | null;
  budget_cap_usd: number | null;
  last_failed_prompt: string | null;
  member_count: number;
  section_count: number;
  verified_citations_count: number;
  total_citations_count: number;
  next_chat_seq: number;
  next_board_seq: number;
  next_evidence_num: number;
  next_citation_num: number;
  stream_seq: number;
  token_budget_ratio: number;
  summarizer_model: string | null;
  compaction_config_json: string | null;
  last_compacted_at: string | null;
  legacy_migrated_from: string | null;
  created_at: string;
  updated_at: string;
}

function extractSessionColumnValuesFromRow(row: SessionRow): Record<string, string | number | null> {
  return {
    title: row.title,
    research_brief: row.research_brief,
    status: row.status,
    orchestration_stage: row.orchestration_stage,
    active_branch_id: row.active_branch_id,
    default_model: row.default_model,
    default_thinking_level: row.default_thinking_level,
    research_mode: row.research_mode,
    provider_policy_json: row.provider_policy_json,
    model_policy_json: row.model_policy_json ?? null,
    monitor_json: row.monitor_json,
    view_json: row.view_json ?? null,
    prefs_json: row.prefs_json,
    report_title: row.report_title,
    report_markdown: row.report_markdown ?? '',
    report_revision: Number(row.report_revision ?? 0),
    report_word_count: Number(row.report_word_count ?? 0),
    report_edited_by_user: row.report_edited_by_user ? 1 : 0,
    report_truncated: row.report_truncated ? 1 : 0,
    report_truncation_warning: row.report_truncation_warning ?? null,
    members_json: row.members_json,
    channels_json: row.channels_json,
    sections_meta_json: row.sections_meta_json,
    sections_json: row.sections_json,
    citations_json: row.citations_json,
    activities_json: row.activities_json,
    storm_json: row.storm_json ?? null,
    matrix_json: row.matrix_json ?? null,
    prisma_screening_json: row.prisma_screening_json ?? null,
    block_tier4_sources: row.block_tier4_sources ? 1 : 0,
    custom_storm_personas_json: row.custom_storm_personas_json ?? null,
    budget_cap_usd:
      row.budget_cap_usd !== null && row.budget_cap_usd !== undefined ? Number(row.budget_cap_usd) : null,
    last_failed_prompt: row.last_failed_prompt ?? null,
    member_count: Number(row.member_count ?? 0),
    section_count: Number(row.section_count ?? 0),
    verified_citations_count: Number(row.verified_citations_count ?? 0),
    total_citations_count: Number(row.total_citations_count ?? 0),
    next_chat_seq: Number(row.next_chat_seq ?? 1),
    next_board_seq: Number(row.next_board_seq ?? 1),
    next_evidence_num: Number(row.next_evidence_num ?? 1),
    next_citation_num: Number(row.next_citation_num ?? 1),
    legacy_migrated_from: row.legacy_migrated_from ?? null,
    updated_at: row.updated_at,
  };
}

function buildMatrixRefMeta(matrix: EvidenceExtractionMatrix | undefined): PersistedMatrixRefMeta {
  return {
    ref: matrix,
    rowsRef: matrix?.rows,
    colsRef: matrix?.columns,
    rowsLen: matrix?.rows?.length ?? 0,
    colsLen: matrix?.columns?.length ?? 0,
    generatedAt: matrix?.generatedAt,
    updatedAt: (matrix as { updatedAt?: string } | undefined)?.updatedAt,
  };
}

function isMatrixRefUnchanged(
  matrix: EvidenceExtractionMatrix | undefined,
  prev: PersistedMatrixRefMeta | null,
): boolean {
  if (!prev) return false;
  if (matrix !== prev.ref) return false;
  if (!matrix) return true;
  return (
    matrix.rows === prev.rowsRef &&
    matrix.columns === prev.colsRef &&
    (matrix.rows?.length ?? 0) === prev.rowsLen &&
    (matrix.columns?.length ?? 0) === prev.colsLen &&
    matrix.generatedAt === prev.generatedAt &&
    (matrix as { updatedAt?: string }).updatedAt === prev.updatedAt
  );
}

function computeBoardFlagsMask(msg: BoardMessage): number {
  return (
    (msg.isAll ? 1 : 0) |
    (msg.isDone ? 2 : 0) |
    (msg.isStall ? 4 : 0) |
    (msg.isQuota ? 8 : 0) |
    (msg.isFeedback ? 16 : 0) |
    (msg.isDefaultFeedback ? 32 : 0)
  );
}

function buildBoardFastCheck(msg: BoardMessage): PersistedBoardFastCheck {
  return {
    ref: msg,
    channel: msg.channel,
    author: msg.author,
    timestamp: msg.timestamp,
    text: msg.text,
    flagsMask: computeBoardFlagsMask(msg),
    feedbackBody: msg.feedbackBody,
    mentionsRef: msg.mentions,
    mentionsLen: msg.mentions?.length ?? 0,
    channelMentionsRef: msg.channelMentions,
    channelMentionsLen: msg.channelMentions?.length ?? 0,
    refsRef: msg.refs,
    refsLen: msg.refs?.length ?? 0,
  };
}

function matchesBoardFastCheck(msg: BoardMessage, fast: PersistedBoardFastCheck | undefined): boolean {
  if (!fast || fast.ref !== msg) return false;
  return (
    fast.channel === msg.channel &&
    fast.author === msg.author &&
    fast.timestamp === msg.timestamp &&
    fast.text === msg.text &&
    fast.flagsMask === computeBoardFlagsMask(msg) &&
    fast.feedbackBody === msg.feedbackBody &&
    fast.mentionsRef === msg.mentions &&
    fast.mentionsLen === (msg.mentions?.length ?? 0) &&
    fast.channelMentionsRef === msg.channelMentions &&
    fast.channelMentionsLen === (msg.channelMentions?.length ?? 0) &&
    fast.refsRef === msg.refs &&
    fast.refsLen === (msg.refs?.length ?? 0)
  );
}

function buildEvidenceFastCheck(ev: EvidenceRecord): PersistedEvidenceFastCheck {
  return {
    ref: ev,
    provider: ev.provider,
    requestedProvider: ev.requestedProvider ?? null,
    query: ev.query,
    url: ev.url,
    title: ev.title,
    rawSnippet: ev.rawSnippet ?? '',
    extractedFactsRef: ev.extractedFacts,
    extractedFactsLen: ev.extractedFacts?.length ?? 0,
    authorsRef: ev.authors,
    authorsLen: ev.authors?.length ?? 0,
    doi: ev.doi ?? null,
    arxivId: ev.arxivId ?? null,
    pmid: ev.pmid ?? null,
    venue: ev.venue ?? null,
    publicationYear: ev.publicationYear ?? null,
    citationCount: ev.citationCount ?? null,
    epistemicTier: ev.epistemicTier ?? null,
    isRetracted: ev.isRetracted ? 1 : 0,
    tierBlocked: ev.tierBlocked ? 1 : 0,
    retrievedBy: ev.retrievedBy ?? 'coordinator',
    retrievedAt: ev.retrievedAt,
    publishedDate: ev.publishedDate ?? null,
    openAlexId: ev.openAlexId ?? null,
    isOpenAccess: ev.isOpenAccess,
    fallbackUsed: ev.fallbackUsed,
    epistemicTierLabel: ev.epistemicTierLabel,
    epistemicTierReason: ev.epistemicTierReason,
    fullTextExcerpt: ev.fullTextExcerpt,
    crossmarkChecked: ev.crossmarkChecked,
    retractionNote: ev.retractionNote,
    citationStanceRef: ev.citationStance,
    pageWordCount: ev.pageWordCount,
    imageUrl: ev.imageUrl,
    imageCaption: ev.imageCaption,
    vaultDocId: ev.vaultDocId,
    vaultPageNumber: ev.vaultPageNumber,
    vaultChunkId: ev.vaultChunkId,
    vaultBboxesRef: ev.vaultBboxes,
    vaultBboxesLen: ev.vaultBboxes?.length ?? 0,
    citationHop: ev.citationHop,
    citationRelation: ev.citationRelation,
    citedFromEvidenceId: ev.citedFromEvidenceId,
    identificationSource: ev.identificationSource,
  };
}

function matchesEvidenceFastCheck(ev: EvidenceRecord, fast: PersistedEvidenceFastCheck | undefined): boolean {
  if (!fast || fast.ref !== ev) return false;
  return (
    fast.provider === ev.provider &&
    fast.requestedProvider === (ev.requestedProvider ?? null) &&
    fast.query === ev.query &&
    fast.url === ev.url &&
    fast.title === ev.title &&
    fast.rawSnippet === (ev.rawSnippet ?? '') &&
    fast.extractedFactsRef === ev.extractedFacts &&
    fast.extractedFactsLen === (ev.extractedFacts?.length ?? 0) &&
    fast.authorsRef === ev.authors &&
    fast.authorsLen === (ev.authors?.length ?? 0) &&
    fast.doi === (ev.doi ?? null) &&
    fast.arxivId === (ev.arxivId ?? null) &&
    fast.pmid === (ev.pmid ?? null) &&
    fast.venue === (ev.venue ?? null) &&
    fast.publicationYear === (ev.publicationYear ?? null) &&
    fast.citationCount === (ev.citationCount ?? null) &&
    fast.epistemicTier === (ev.epistemicTier ?? null) &&
    fast.isRetracted === (ev.isRetracted ? 1 : 0) &&
    fast.tierBlocked === (ev.tierBlocked ? 1 : 0) &&
    fast.retrievedBy === (ev.retrievedBy ?? 'coordinator') &&
    fast.retrievedAt === ev.retrievedAt &&
    fast.publishedDate === (ev.publishedDate ?? null) &&
    fast.openAlexId === (ev.openAlexId ?? null) &&
    fast.isOpenAccess === ev.isOpenAccess &&
    fast.fallbackUsed === ev.fallbackUsed &&
    fast.epistemicTierLabel === ev.epistemicTierLabel &&
    fast.epistemicTierReason === ev.epistemicTierReason &&
    fast.fullTextExcerpt === ev.fullTextExcerpt &&
    fast.crossmarkChecked === ev.crossmarkChecked &&
    fast.retractionNote === ev.retractionNote &&
    fast.citationStanceRef === ev.citationStance &&
    fast.pageWordCount === ev.pageWordCount &&
    fast.imageUrl === ev.imageUrl &&
    fast.imageCaption === ev.imageCaption &&
    fast.vaultDocId === ev.vaultDocId &&
    fast.vaultPageNumber === ev.vaultPageNumber &&
    fast.vaultChunkId === ev.vaultChunkId &&
    fast.vaultBboxesRef === ev.vaultBboxes &&
    fast.vaultBboxesLen === (ev.vaultBboxes?.length ?? 0) &&
    fast.citationHop === ev.citationHop &&
    fast.citationRelation === ev.citationRelation &&
    fast.citedFromEvidenceId === ev.citedFromEvidenceId &&
    fast.identificationSource === ev.identificationSource
  );
}

function extractMaxReportEvidenceNumber(markdown: string): number {
  let maxNum = 0;
  if (!markdown) return 0;
  const matches = markdown.matchAll(/\[ev-(\d+)\]/gi);
  for (const m of matches) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > maxNum) maxNum = n;
  }
  return maxNum;
}

function seedCouncilFingerprintsFromDb(
  db: DatabaseSync,
  councilId: string,
  minBoardSeq: number | null,
  existingSessionRow?: SessionRow,
): PersistedCouncilRowFingerprints {
  const board = new Map<number, string>();
  const boardRows = (
    minBoardSeq !== null
      ? prepareCached(
          db,
          'SELECT seq, channel, author, text, meta_json, created_at FROM chat_board_messages WHERE council_id = ? AND seq >= ?',
        ).all(councilId, minBoardSeq)
      : prepareCached(
          db,
          'SELECT seq, channel, author, text, meta_json, created_at FROM chat_board_messages WHERE council_id = ?',
        ).all(councilId)
  ) as unknown as BoardMessageRow[];
  for (const r of boardRows) {
    const seq = Number(r.seq);
    board.set(seq, computeBoardFingerprint(r.channel, r.author, r.created_at, r.meta_json, r.text));
  }

  const chat = new Map<string, PersistedChatFingerprint>();
  const chatRows = prepareCached(
    db,
    'SELECT * FROM chat_messages WHERE council_id = ?',
  ).all(councilId) as unknown as ChatMessageRow[];
  for (const r of chatRows) {
    const seq = Number(r.seq);
    chat.set(r.id, {
      branchId: r.branch_id,
      seq,
      contentFingerprint: computeChatContentFingerprint({
        branchId: r.branch_id,
        seq,
        role: r.role,
        status: r.status,
        text: r.text,
        partialText: r.partial_text ?? '',
        model: r.model ?? null,
        thinkingLevel: r.thinking_level ?? null,
        researchMode: r.research_mode ?? null,
        chatMode: r.chat_mode ?? null,
        stage: r.stage ?? null,
        reportUpdated: r.report_updated ? 1 : 0,
        truncated: r.truncated ? 1 : 0,
        truncationReason: r.truncation_reason ?? null,
        errorMessage: r.error_message ?? null,
        tokenEstimate: Number(r.token_estimate),
        routingMetaJson: r.routing_meta_json ?? null,
        thinkingSummary: r.thinking_summary ?? null,
        topicPlanJson: r.topic_plan_json ?? null,
        researchStatsJson: r.research_stats_json ?? null,
        artifactIdsJson: r.artifact_ids_json ?? '[]',
        idempotencyKey: r.idempotency_key ?? null,
        runId: r.run_id ?? null,
        startedAt: r.started_at ?? null,
        createdAt: r.created_at,
      }),
      updatedAt: r.updated_at ?? null,
    });
  }

  const evidence = new Map<string, string>();
  const evRows = prepareCached(
    db,
    'SELECT * FROM research_ledger WHERE council_id = ?',
  ).all(councilId) as unknown as ResearchLedgerRow[];
  for (const r of evRows) {
    evidence.set(
      r.ev_id,
      computeEvidenceFingerprint({
        provider: r.provider,
        requestedProvider: r.requested_provider ?? null,
        query: r.query,
        url: r.url,
        title: r.title,
        snippet: r.snippet ?? '',
        extractedFactsJson: r.extracted_facts_json ?? '[]',
        doi: r.doi ?? null,
        arxivId: r.arxiv_id ?? null,
        pmid: r.pmid ?? null,
        authorsJson: r.authors_json ?? null,
        venue: r.venue ?? null,
        publicationYear: r.publication_year === null ? null : Number(r.publication_year),
        citationCount: r.citation_count === null ? null : Number(r.citation_count),
        epistemicTier: r.epistemic_tier === null ? null : Number(r.epistemic_tier),
        isRetracted: r.is_retracted ? 1 : 0,
        tierBlocked: r.tier_blocked ? 1 : 0,
        retrievedBy: r.retrieved_by ?? 'coordinator',
        retrievedAt: r.retrieved_at,
        metadataJson: r.metadata_json ?? '{}',
      }),
    );
  }

  const sessionCols: PersistedSessionColumns | null = existingSessionRow
    ? {
        values: extractSessionColumnValuesFromRow(existingSessionRow),
        matrixMeta: null,
        lastReportMarkdownForEvFloor: null,
        lastReportEvFloor: 0,
      }
    : null;

  return {
    board,
    boardFast: new Map(),
    chat,
    evidence,
    evidenceFast: new Map(),
    sessionCols,
  };
}

export function saveCouncilSessionToDb(
  session: CouncilSession,
  options?: { legacyMigratedFrom?: string | null; db?: DatabaseSync },
): void {
  const exec = (db: DatabaseSync): void => {
    const reportMarkdown = session.report?.markdown ?? '';
    const activeBranchId = session.activeBranchId || 'main';
    const members = session.members ?? [];
    const sections = session.sections ?? [];
    const citations = session.citations ?? [];
    const evidence = session.evidence ?? [];
    const board = session.board ?? [];
    const chat = session.chat ?? [];
    const activities = (session.liveActivities ?? []).slice(-80);
    const memberCount = members.filter((m) => m.state !== 'killed').length;
    const sectionCount = sections.length;
    const verifiedCitationsCount = citations.filter((c) => c.verdict === 'verified').length;
    const totalCitationsCount = citations.length;
    const legacyFrom = options?.legacyMigratedFrom ?? null;

    let maxBoardSeq = session.boardSeq ?? 0;
    let minBoardSeq: number | null = null;
    for (const b of board) {
      if (b.seq > maxBoardSeq) maxBoardSeq = b.seq;
      if (minBoardSeq === null || b.seq < minBoardSeq) minBoardSeq = b.seq;
    }
    let maxChatSeq = 0;
    for (let i = 0; i < chat.length; i += 1) {
      const s = chat[i].seq ?? i + 1;
      if (s > maxChatSeq) maxChatSeq = s;
    }

    const fpMap = getCouncilFingerprintMap(db);
    let cached = fpMap.get(session.id);
    if (!cached) {
      const existingRow = prepareCached(db, 'SELECT * FROM chat_sessions WHERE id = ?').get(session.id) as
        | SessionRow
        | undefined;
      cached = existingRow
        ? seedCouncilFingerprintsFromDb(db, session.id, minBoardSeq, existingRow)
        : {
            board: new Map(),
            boardFast: new Map(),
            chat: new Map(),
            evidence: new Map(),
            evidenceFast: new Map(),
            sessionCols: null,
          };
      fpMap.set(session.id, cached);
    }

    const prevCols = cached.sessionCols;
    const reportWordCount =
      session.report?.wordCount !== undefined
        ? session.report.wordCount
        : prevCols && prevCols.values.report_markdown === reportMarkdown
          ? Number(prevCols.values.report_word_count ?? 0)
          : countMarkdownWords(reportMarkdown);

    let reportEvFloor: number;
    if (prevCols && prevCols.lastReportMarkdownForEvFloor === reportMarkdown) {
      reportEvFloor = prevCols.lastReportEvFloor;
    } else {
      reportEvFloor = extractMaxReportEvidenceNumber(reportMarkdown);
    }
    const maxEvFloor = Math.max(
      extractMaxPrefixedNum(
        evidence.map((e) => e.id),
        'ev',
      ),
      reportEvFloor,
    ) + 1;
    const maxCitFloor = extractMaxCitationNumberFromSession(session) + 1;
    const nextChatSeqVal = Math.max(1, maxChatSeq + 1);
    const nextBoardSeqVal = Math.max(1, maxBoardSeq + 1);

    try {
      if (!prevCols) {
        // Brand-new session row: full INSERT + seed sessionCols cache.
        const sectionsMeta = sections.map(({ content: _c, ...meta }) => meta);
        const providerPolicyJson = JSON.stringify(session.providerPolicy);
        const modelPolicyJson = session.modelPolicy ? JSON.stringify(session.modelPolicy) : null;
        const monitorJson = JSON.stringify(session.monitor);
        const viewJson = JSON.stringify(session.view);
        const prefsJson = JSON.stringify(session.prefs ?? []);
        const membersJson = JSON.stringify(members);
        const channelsJson = JSON.stringify(session.channels ?? []);
        const sectionsMetaJson = JSON.stringify(sectionsMeta);
        const sectionsJson = JSON.stringify(sections);
        const citationsJson = JSON.stringify(citations);
        const activitiesJson = JSON.stringify(activities);
        const stormJson = session.stormRoundtable ? JSON.stringify(session.stormRoundtable) : null;
        const matrixJson = session.extractionMatrix ? JSON.stringify(session.extractionMatrix) : null;
        const prismaScreeningJson = session.prismaScreening ? JSON.stringify(session.prismaScreening) : null;
        const customStormPersonasJson = session.customStormPersonas?.length
          ? JSON.stringify(session.customStormPersonas)
          : null;
        const reportTitle = session.report?.title ?? session.title;
        const reportRevision = session.report?.revision ?? 0;
        const reportEditedByUser = session.report?.editedByUser ? 1 : 0;
        const reportTruncated = session.report?.truncated ? 1 : 0;
        const reportTruncationWarning = session.report?.truncationWarning ?? null;
        const blockTier4Sources = session.blockTier4Sources ? 1 : 0;
        const budgetCapUsd = session.budgetCapUsd ?? null;
        const lastFailedPrompt = session.lastFailedPrompt ?? null;
        const orchestrationStage = session.orchestrationStage ?? 'idle';
        const defaultThinkingLevel = session.defaultThinkingLevel ?? 'HIGH';
        const researchMode = session.researchMode ?? 'deep';

        prepareCached(
          db,
          `INSERT INTO chat_sessions (
            id, title, research_brief, status, orchestration_stage, active_branch_id,
            default_model, default_thinking_level, research_mode, provider_policy_json,
            model_policy_json, monitor_json, view_json, prefs_json,
            report_title, report_markdown, report_revision, report_word_count,
            report_edited_by_user, report_truncated, report_truncation_warning,
            members_json, channels_json, sections_meta_json, sections_json,
            citations_json, activities_json, storm_json, matrix_json, prisma_screening_json,
            block_tier4_sources, custom_storm_personas_json, budget_cap_usd, last_failed_prompt,
            member_count, section_count, verified_citations_count, total_citations_count,
            next_chat_seq, next_board_seq, next_evidence_num, next_citation_num,
            legacy_migrated_from, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?
          )
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            research_brief = excluded.research_brief,
            status = excluded.status,
            orchestration_stage = excluded.orchestration_stage,
            active_branch_id = excluded.active_branch_id,
            default_model = excluded.default_model,
            default_thinking_level = excluded.default_thinking_level,
            research_mode = excluded.research_mode,
            provider_policy_json = excluded.provider_policy_json,
            model_policy_json = excluded.model_policy_json,
            monitor_json = excluded.monitor_json,
            view_json = excluded.view_json,
            prefs_json = excluded.prefs_json,
            report_title = excluded.report_title,
            report_markdown = excluded.report_markdown,
            report_revision = excluded.report_revision,
            report_word_count = excluded.report_word_count,
            report_edited_by_user = excluded.report_edited_by_user,
            report_truncated = excluded.report_truncated,
            report_truncation_warning = excluded.report_truncation_warning,
            members_json = excluded.members_json,
            channels_json = excluded.channels_json,
            sections_meta_json = excluded.sections_meta_json,
            sections_json = excluded.sections_json,
            citations_json = excluded.citations_json,
            activities_json = excluded.activities_json,
            storm_json = excluded.storm_json,
            matrix_json = excluded.matrix_json,
            prisma_screening_json = excluded.prisma_screening_json,
            block_tier4_sources = excluded.block_tier4_sources,
            custom_storm_personas_json = excluded.custom_storm_personas_json,
            budget_cap_usd = COALESCE(excluded.budget_cap_usd, chat_sessions.budget_cap_usd),
            last_failed_prompt = excluded.last_failed_prompt,
            member_count = excluded.member_count,
            section_count = excluded.section_count,
            verified_citations_count = excluded.verified_citations_count,
            total_citations_count = excluded.total_citations_count,
            next_chat_seq = MAX(chat_sessions.next_chat_seq, excluded.next_chat_seq),
            next_board_seq = MAX(chat_sessions.next_board_seq, excluded.next_board_seq),
            next_evidence_num = MAX(chat_sessions.next_evidence_num, excluded.next_evidence_num),
            next_citation_num = MAX(chat_sessions.next_citation_num, excluded.next_citation_num),
            legacy_migrated_from = COALESCE(chat_sessions.legacy_migrated_from, excluded.legacy_migrated_from),
            updated_at = excluded.updated_at`,
        ).run(
          session.id,
          session.title,
          session.researchBrief,
          session.status,
          orchestrationStage,
          activeBranchId,
          session.defaultModel,
          defaultThinkingLevel,
          researchMode,
          providerPolicyJson,
          modelPolicyJson,
          monitorJson,
          viewJson,
          prefsJson,
          reportTitle,
          reportMarkdown,
          reportRevision,
          reportWordCount,
          reportEditedByUser,
          reportTruncated,
          reportTruncationWarning,
          membersJson,
          channelsJson,
          sectionsMetaJson,
          sectionsJson,
          citationsJson,
          activitiesJson,
          stormJson,
          matrixJson,
          prismaScreeningJson,
          blockTier4Sources,
          customStormPersonasJson,
          budgetCapUsd,
          lastFailedPrompt,
          memberCount,
          sectionCount,
          verifiedCitationsCount,
          totalCitationsCount,
          nextChatSeqVal,
          nextBoardSeqVal,
          maxEvFloor,
          maxCitFloor,
          legacyFrom,
          session.createdAt,
          session.updatedAt,
        );

        cached.sessionCols = {
          values: {
            title: session.title,
            research_brief: session.researchBrief,
            status: session.status,
            orchestration_stage: orchestrationStage,
            active_branch_id: activeBranchId,
            default_model: session.defaultModel,
            default_thinking_level: defaultThinkingLevel,
            research_mode: researchMode,
            provider_policy_json: providerPolicyJson,
            model_policy_json: modelPolicyJson,
            monitor_json: monitorJson,
            view_json: viewJson,
            prefs_json: prefsJson,
            report_title: reportTitle,
            report_markdown: reportMarkdown,
            report_revision: reportRevision,
            report_word_count: reportWordCount,
            report_edited_by_user: reportEditedByUser,
            report_truncated: reportTruncated,
            report_truncation_warning: reportTruncationWarning,
            members_json: membersJson,
            channels_json: channelsJson,
            sections_meta_json: sectionsMetaJson,
            sections_json: sectionsJson,
            citations_json: citationsJson,
            activities_json: activitiesJson,
            storm_json: stormJson,
            matrix_json: matrixJson,
            prisma_screening_json: prismaScreeningJson,
            block_tier4_sources: blockTier4Sources,
            custom_storm_personas_json: customStormPersonasJson,
            budget_cap_usd: budgetCapUsd,
            last_failed_prompt: lastFailedPrompt,
            member_count: memberCount,
            section_count: sectionCount,
            verified_citations_count: verifiedCitationsCount,
            total_citations_count: totalCitationsCount,
            next_chat_seq: nextChatSeqVal,
            next_board_seq: nextBoardSeqVal,
            next_evidence_num: maxEvFloor,
            next_citation_num: maxCitFloor,
            legacy_migrated_from: legacyFrom,
            updated_at: session.updatedAt,
          },
          matrixMeta: buildMatrixRefMeta(session.extractionMatrix),
          lastReportMarkdownForEvFloor: reportMarkdown,
          lastReportEvFloor: reportEvFloor,
        };
      } else {
        // Existing session row: diff columns and issue a targeted UPDATE only for dirty columns.
        const prevVals = prevCols.values;
        const dirtySetClauses: string[] = [];
        const dirtyParams: Array<string | number | null> = [];
        const pendingUpdates: Array<[string, string | number | null]> = [];

        const checkCol = (col: string, nextVal: string | number | null): void => {
          if (prevVals[col] !== nextVal) {
            dirtySetClauses.push(`${col} = ?`);
            dirtyParams.push(nextVal);
            pendingUpdates.push([col, nextVal]);
          }
        };

        checkCol('title', session.title);
        checkCol('research_brief', session.researchBrief);
        checkCol('status', session.status);
        checkCol('orchestration_stage', session.orchestrationStage ?? 'idle');
        checkCol('active_branch_id', activeBranchId);
        checkCol('default_model', session.defaultModel);
        checkCol('default_thinking_level', session.defaultThinkingLevel ?? 'HIGH');
        checkCol('research_mode', session.researchMode ?? 'deep');
        checkCol('provider_policy_json', JSON.stringify(session.providerPolicy));
        checkCol('model_policy_json', session.modelPolicy ? JSON.stringify(session.modelPolicy) : null);
        checkCol('monitor_json', JSON.stringify(session.monitor));
        checkCol('view_json', JSON.stringify(session.view));
        checkCol('prefs_json', JSON.stringify(session.prefs ?? []));
        checkCol('report_title', session.report?.title ?? session.title);
        checkCol('report_markdown', reportMarkdown);
        checkCol('report_revision', session.report?.revision ?? 0);
        checkCol('report_word_count', reportWordCount);
        checkCol('report_edited_by_user', session.report?.editedByUser ? 1 : 0);
        checkCol('report_truncated', session.report?.truncated ? 1 : 0);
        checkCol('report_truncation_warning', session.report?.truncationWarning ?? null);
        checkCol('members_json', JSON.stringify(members));
        checkCol('channels_json', JSON.stringify(session.channels ?? []));

        const sectionsJson = JSON.stringify(sections);
        if (prevVals.sections_json !== sectionsJson) {
          const sectionsMetaJson = JSON.stringify(sections.map(({ content: _c, ...meta }) => meta));
          checkCol('sections_meta_json', sectionsMetaJson);
          checkCol('sections_json', sectionsJson);
        }

        checkCol('citations_json', JSON.stringify(citations));
        checkCol('activities_json', JSON.stringify(activities));
        checkCol('storm_json', session.stormRoundtable ? JSON.stringify(session.stormRoundtable) : null);

        let nextMatrixMeta = prevCols.matrixMeta;
        if (!isMatrixRefUnchanged(session.extractionMatrix, prevCols.matrixMeta)) {
          const matrixJson = session.extractionMatrix ? JSON.stringify(session.extractionMatrix) : null;
          checkCol('matrix_json', matrixJson);
          nextMatrixMeta = buildMatrixRefMeta(session.extractionMatrix);
        }

        checkCol(
          'prisma_screening_json',
          session.prismaScreening ? JSON.stringify(session.prismaScreening) : null,
        );
        checkCol('block_tier4_sources', session.blockTier4Sources ? 1 : 0);
        checkCol(
          'custom_storm_personas_json',
          session.customStormPersonas?.length ? JSON.stringify(session.customStormPersonas) : null,
        );

        // Preserve COALESCE(excluded.budget_cap_usd, chat_sessions.budget_cap_usd)
        const nextBudgetCap = session.budgetCapUsd ?? null;
        if (nextBudgetCap !== null && prevVals.budget_cap_usd !== nextBudgetCap) {
          dirtySetClauses.push('budget_cap_usd = COALESCE(?, budget_cap_usd)');
          dirtyParams.push(nextBudgetCap);
          pendingUpdates.push(['budget_cap_usd', nextBudgetCap]);
        }

        checkCol('last_failed_prompt', session.lastFailedPrompt ?? null);
        checkCol('member_count', memberCount);
        checkCol('section_count', sectionCount);
        checkCol('verified_citations_count', verifiedCitationsCount);
        checkCol('total_citations_count', totalCitationsCount);

        // Preserve MAX(chat_sessions.col, excluded.col) monotonicity even across out-of-band allocations
        const checkMaxCol = (col: string, nextVal: number): void => {
          if (nextVal > Number(prevVals[col] ?? 0)) {
            dirtySetClauses.push(`${col} = MAX(${col}, ?)`);
            dirtyParams.push(nextVal);
            pendingUpdates.push([col, nextVal]);
          }
        };
        checkMaxCol('next_chat_seq', nextChatSeqVal);
        checkMaxCol('next_board_seq', nextBoardSeqVal);
        checkMaxCol('next_evidence_num', maxEvFloor);
        checkMaxCol('next_citation_num', maxCitFloor);

        // Preserve COALESCE(chat_sessions.legacy_migrated_from, excluded.legacy_migrated_from)
        if (prevVals.legacy_migrated_from === null && legacyFrom !== null) {
          dirtySetClauses.push('legacy_migrated_from = COALESCE(legacy_migrated_from, ?)');
          dirtyParams.push(legacyFrom);
          pendingUpdates.push(['legacy_migrated_from', legacyFrom]);
        }

        checkCol('updated_at', session.updatedAt);

        if (dirtySetClauses.length > 0) {
          const updateSql = `UPDATE chat_sessions SET ${dirtySetClauses.join(', ')} WHERE id = ?`;
          dirtyParams.push(session.id);
          prepareDynamicSessionUpdate(db, updateSql).run(...dirtyParams);
          for (const [col, val] of pendingUpdates) {
            prevVals[col] = val;
          }
        }
        prevCols.matrixMeta = nextMatrixMeta;
        prevCols.lastReportMarkdownForEvFloor = reportMarkdown;
        prevCols.lastReportEvFloor = reportEvFloor;
      }

      ensureMainBranch(session.id, session.createdAt, db);

      // 1. Board delta upsert (strictly non-destructive: preserves older SQLite history beyond bounded in-memory tails)
      for (const msg of board) {
        if (matchesBoardFastCheck(msg, cached.boardFast.get(msg.seq))) {
          continue;
        }
        const metaJson = serializeBoardMeta(msg);
        const fp = computeBoardFingerprint(msg.channel, msg.author, msg.timestamp, metaJson, msg.text);
        if (cached.board.get(msg.seq) === fp) {
          cached.boardFast.set(msg.seq, buildBoardFastCheck(msg));
          continue;
        }
        prepareCached(
          db,
          `INSERT INTO chat_board_messages (council_id, seq, channel, author, text, artifact_ids_json, meta_json, created_at)
           VALUES (?, ?, ?, ?, ?, '[]', ?, ?)
           ON CONFLICT(council_id, seq) DO UPDATE SET
             channel = excluded.channel,
             author = excluded.author,
             text = excluded.text,
             meta_json = excluded.meta_json,
             created_at = excluded.created_at`,
        ).run(session.id, msg.seq, msg.channel, msg.author, msg.text, metaJson, msg.timestamp);
        cached.board.set(msg.seq, fp);
        cached.boardFast.set(msg.seq, buildBoardFastCheck(msg));
      }

      // 2. Chat delta upsert (strictly non-destructive: skips unchanged rows while preserving bounded-tail & multi-branch history)
      for (let i = 0; i < chat.length; i += 1) {
        const m = chat[i];
        const prev = cached.chat.get(m.id);
        const branchId = prev ? prev.branchId : (m.branchId ?? activeBranchId);
        const seq = prev ? prev.seq : (m.seq ?? i + 1);
        const status = deriveChatMessageStatus(m);
        const createdAt = m.timestamp || m.updatedAt || '';
        const partialText = m.partialText ?? '';
        const tokenEstimate = m.tokenEstimate ?? estimateTokensApprox(m.text || partialText);
        const startedAt = m.startedAt ?? (createdAt || null);

        if (
          prev &&
          prev.ref === m &&
          prev.role === m.role &&
          prev.status === status &&
          prev.text === m.text &&
          prev.partialText === partialText &&
          prev.model === (m.model ?? null) &&
          prev.thinkingLevel === (m.thinkingLevel ?? null) &&
          prev.researchMode === (m.researchMode ?? null) &&
          prev.chatMode === (m.chatMode ?? null) &&
          prev.stage === (m.stage ?? null) &&
          prev.reportUpdated === (m.reportUpdated ? 1 : 0) &&
          prev.truncated === (m.truncated ? 1 : 0) &&
          prev.truncationReason === (m.truncationReason ?? null) &&
          prev.errorMessage === (m.errorMessage ?? null) &&
          prev.tokenEstimate === tokenEstimate &&
          prev.routingMetaRef === m.routingMeta &&
          prev.thinkingSummary === (m.thinkingSummary ?? null) &&
          prev.topicPlanRef === m.topicPlan &&
          prev.researchStatsRef === m.researchStats &&
          prev.artifactIdsRef === m.artifactIds &&
          prev.artifactIdsLen === (m.artifactIds?.length ?? 0) &&
          prev.idempotencyKey === (m.idempotencyKey ?? null) &&
          prev.runId === (m.runId ?? null) &&
          prev.startedAt === startedAt &&
          prev.createdAt === createdAt &&
          (m.updatedAt === undefined || prev.updatedAt === m.updatedAt)
        ) {
          continue;
        }

        const routingMetaJson = m.routingMeta ? JSON.stringify(m.routingMeta) : null;
        const topicPlanJson = m.topicPlan ? JSON.stringify(m.topicPlan) : null;
        const researchStatsJson = m.researchStats ? JSON.stringify(m.researchStats) : null;
        const artifactIdsJson = JSON.stringify(m.artifactIds ?? []);
        const contentFingerprint = computeChatContentFingerprint({
          branchId,
          seq,
          role: m.role,
          status,
          text: m.text,
          partialText,
          model: m.model ?? null,
          thinkingLevel: m.thinkingLevel ?? null,
          researchMode: m.researchMode ?? null,
          chatMode: m.chatMode ?? null,
          stage: m.stage ?? null,
          reportUpdated: m.reportUpdated ? 1 : 0,
          truncated: m.truncated ? 1 : 0,
          truncationReason: m.truncationReason ?? null,
          errorMessage: m.errorMessage ?? null,
          tokenEstimate,
          routingMetaJson,
          thinkingSummary: m.thinkingSummary ?? null,
          topicPlanJson,
          researchStatsJson,
          artifactIdsJson,
          idempotencyKey: m.idempotencyKey ?? null,
          runId: m.runId ?? null,
          startedAt,
          createdAt,
        });

        if (
          prev &&
          prev.contentFingerprint === contentFingerprint &&
          (m.updatedAt === undefined || prev.updatedAt === m.updatedAt)
        ) {
          prev.ref = m;
          prev.role = m.role;
          prev.status = status;
          prev.text = m.text;
          prev.partialText = partialText;
          prev.model = m.model ?? null;
          prev.thinkingLevel = m.thinkingLevel ?? null;
          prev.researchMode = m.researchMode ?? null;
          prev.chatMode = m.chatMode ?? null;
          prev.stage = m.stage ?? null;
          prev.reportUpdated = m.reportUpdated ? 1 : 0;
          prev.truncated = m.truncated ? 1 : 0;
          prev.truncationReason = m.truncationReason ?? null;
          prev.errorMessage = m.errorMessage ?? null;
          prev.tokenEstimate = tokenEstimate;
          prev.routingMetaRef = m.routingMeta;
          prev.thinkingSummary = m.thinkingSummary ?? null;
          prev.topicPlanRef = m.topicPlan;
          prev.researchStatsRef = m.researchStats;
          prev.artifactIdsRef = m.artifactIds;
          prev.artifactIdsLen = m.artifactIds?.length ?? 0;
          prev.idempotencyKey = m.idempotencyKey ?? null;
          prev.runId = m.runId ?? null;
          prev.startedAt = startedAt;
          prev.createdAt = createdAt;
          continue;
        }

        upsertChatMessage(session.id, m, {
          branchId,
          seq,
          db,
          skipSessionSeqUpdate: true,
        });
      }

      // 3. Evidence (research_ledger) delta upsert (strictly non-destructive)
      for (const ev of evidence) {
        if (matchesEvidenceFastCheck(ev, cached.evidenceFast.get(ev.id))) {
          continue;
        }
        const c = extractEvidenceColumns(ev);
        const fp = computeEvidenceFingerprint(c);
        if (cached.evidence.get(ev.id) === fp) {
          cached.evidenceFast.set(ev.id, buildEvidenceFastCheck(ev));
          continue;
        }
        prepareCached(
          db,
          `INSERT INTO research_ledger (
            council_id, ev_id, provider, requested_provider, query, url, title, snippet,
            extracted_facts_json, full_text_artifact_id, doi, arxiv_id, pmid, authors_json,
            venue, publication_year, citation_count, epistemic_tier, is_retracted, tier_blocked,
            verdict, verdict_note, retrieved_by, retrieved_at, metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)
          ON CONFLICT(council_id, ev_id) DO UPDATE SET
            provider = excluded.provider,
            requested_provider = excluded.requested_provider,
            query = excluded.query,
            url = excluded.url,
            title = excluded.title,
            snippet = excluded.snippet,
            extracted_facts_json = excluded.extracted_facts_json,
            doi = excluded.doi,
            arxiv_id = excluded.arxiv_id,
            pmid = excluded.pmid,
            authors_json = excluded.authors_json,
            venue = excluded.venue,
            publication_year = excluded.publication_year,
            citation_count = excluded.citation_count,
            epistemic_tier = excluded.epistemic_tier,
            is_retracted = excluded.is_retracted,
            tier_blocked = excluded.tier_blocked,
            retrieved_by = excluded.retrieved_by,
            retrieved_at = excluded.retrieved_at,
            metadata_json = excluded.metadata_json`,
        ).run(
          session.id,
          c.id,
          c.provider,
          c.requestedProvider,
          c.query,
          c.url,
          c.title,
          c.snippet,
          c.extractedFactsJson,
          c.doi,
          c.arxivId,
          c.pmid,
          c.authorsJson,
          c.venue,
          c.publicationYear,
          c.citationCount,
          c.epistemicTier,
          c.isRetracted,
          c.tierBlocked,
          c.retrievedBy,
          c.retrievedAt,
          c.metadataJson,
        );
        cached.evidence.set(ev.id, fp);
        cached.evidenceFast.set(ev.id, buildEvidenceFastCheck(ev));
      }
    } catch (err) {
      invalidateCouncilFingerprints(db, session.id);
      throw err;
    }
  };

  if (options?.db) exec(options.db);
  else runInTransaction(exec);
}

export function loadCouncilSessionFromDb(councilId: string): CouncilSession | null {
  const db = getChatsDb();
  const row = prepareCached(db, 'SELECT * FROM chat_sessions WHERE id = ?').get(councilId) as
    | SessionRow
    | undefined;
  if (!row) return null;

  const boardRowsDesc = prepareCached(
    db,
    'SELECT * FROM chat_board_messages WHERE council_id = ? ORDER BY seq DESC LIMIT ?',
  ).all(councilId, BOARD_SESSION_HYDRATION_TAIL_LIMIT) as unknown as BoardMessageRow[];
  boardRowsDesc.reverse();
  const board = boardRowsDesc.map(mapBoardMessageRow);
  const maxBoardSeq = board.reduce((max, b) => Math.max(max, b.seq), 0);
  const boardSeq = Math.max(maxBoardSeq, Number(row.next_board_seq ?? 1) - 1);

  const activeBranchId = row.active_branch_id || 'main';
  const chat = getAllChatMessagesForBranch(councilId, activeBranchId, db);
  const evidence = listResearchLedger(councilId, db);

  // Seed delta-save fingerprint cache from the hydrated rows so subsequent saves skip unchanged rows.
  const seededBoard = new Map<number, string>();
  const seededBoardFast = new Map<number, PersistedBoardFastCheck>();
  for (let i = 0; i < boardRowsDesc.length; i += 1) {
    const r = boardRowsDesc[i];
    const seq = Number(r.seq);
    seededBoard.set(seq, computeBoardFingerprint(r.channel, r.author, r.created_at, r.meta_json, r.text));
    seededBoardFast.set(seq, buildBoardFastCheck(board[i]));
  }
  const seededChat = new Map<string, PersistedChatFingerprint>();
  for (const m of chat) {
    const seq = m.seq ?? 0;
    const branchId = m.branchId ?? activeBranchId;
    const status = deriveChatMessageStatus(m);
    const partialText = m.partialText ?? '';
    const tokenEstimate = m.tokenEstimate ?? estimateTokensApprox(m.text || partialText);
    const startedAt = m.startedAt ?? m.timestamp ?? null;
    seededChat.set(m.id, {
      branchId,
      seq,
      contentFingerprint: computeChatContentFingerprint({
        branchId,
        seq,
        role: m.role,
        status,
        text: m.text,
        partialText,
        model: m.model ?? null,
        thinkingLevel: m.thinkingLevel ?? null,
        researchMode: m.researchMode ?? null,
        chatMode: m.chatMode ?? null,
        stage: m.stage ?? null,
        reportUpdated: m.reportUpdated ? 1 : 0,
        truncated: m.truncated ? 1 : 0,
        truncationReason: m.truncationReason ?? null,
        errorMessage: m.errorMessage ?? null,
        tokenEstimate,
        routingMetaJson: m.routingMeta ? JSON.stringify(m.routingMeta) : null,
        thinkingSummary: m.thinkingSummary ?? null,
        topicPlanJson: m.topicPlan ? JSON.stringify(m.topicPlan) : null,
        researchStatsJson: m.researchStats ? JSON.stringify(m.researchStats) : null,
        artifactIdsJson: JSON.stringify(m.artifactIds ?? []),
        idempotencyKey: m.idempotencyKey ?? null,
        runId: m.runId ?? null,
        startedAt,
        createdAt: m.timestamp,
      }),
      updatedAt: m.updatedAt ?? null,
      ref: m,
      role: m.role,
      status,
      text: m.text,
      partialText,
      model: m.model ?? null,
      thinkingLevel: m.thinkingLevel ?? null,
      researchMode: m.researchMode ?? null,
      chatMode: m.chatMode ?? null,
      stage: m.stage ?? null,
      reportUpdated: m.reportUpdated ? 1 : 0,
      truncated: m.truncated ? 1 : 0,
      truncationReason: m.truncationReason ?? null,
      errorMessage: m.errorMessage ?? null,
      tokenEstimate,
      routingMetaRef: m.routingMeta,
      thinkingSummary: m.thinkingSummary ?? null,
      topicPlanRef: m.topicPlan,
      researchStatsRef: m.researchStats,
      artifactIdsRef: m.artifactIds,
      artifactIdsLen: m.artifactIds?.length ?? 0,
      idempotencyKey: m.idempotencyKey ?? null,
      runId: m.runId ?? null,
      startedAt,
      createdAt: m.timestamp,
    });
  }
  const seededEvidence = new Map<string, string>();
  const seededEvidenceFast = new Map<string, PersistedEvidenceFastCheck>();
  for (const ev of evidence) {
    const c = extractEvidenceColumns(ev);
    seededEvidence.set(ev.id, computeEvidenceFingerprint(c));
    seededEvidenceFast.set(ev.id, buildEvidenceFastCheck(ev));
  }
  const sections = safeJsonParse<ManuscriptSection[]>(row.sections_json, []);
  const citations = safeJsonParse<CitationCheck[]>(row.citations_json, []);
  const members = safeJsonParse<CouncilMember[]>(row.members_json, []);
  const channels = safeJsonParse<CouncilChannel[]>(row.channels_json, []);
  const liveActivities = safeJsonParse<AgentActivityEvent[]>(row.activities_json, []).slice(-80);
  const prefs = safeJsonParse<string[]>(row.prefs_json, []);
  const view = safeJsonParse<NarratorView>(row.view_json, {
    version: 1,
    as_of_seq: boardSeq,
    updated_at: row.updated_at,
    goal: { title: row.title, line: '' },
    headline: '',
    running_summary: '',
    phase: { label: 'Source Discovery', index: 1, total: 4 },
    threads: [],
    workstreams: [],
    attention: [],
    milestones: [],
    risks: [],
    now: {},
  });
  const monitor = safeJsonParse<MonitorState>(row.monitor_json, {
    cronActive: false,
    dormant: true,
    intervalSeconds: 180,
    tickCount: 0,
    quietTicks: 0,
    lastTickAt: null,
    lastStallSignature: null,
    alertsForCurrentStall: 0,
    ticksSinceLastAlert: 0,
    repingedMembers: [],
  });
  const providerPolicy = safeJsonParse<ProviderRoutingPolicy>(row.provider_policy_json, {
    mode: 'auto',
    enabledProviders: [],
    fallbackToGoogleSearch: true,
  });
  const modelPolicy = safeJsonParse<SessionModelPolicy | undefined>(row.model_policy_json, undefined);
  const extractionMatrix = safeJsonParse<EvidenceExtractionMatrix | undefined>(row.matrix_json, undefined);
  const stormRoundtable = safeJsonParse<StormRoundtableData | undefined>(row.storm_json, undefined);
  const prismaScreening = safeJsonParse<PrismaScreeningState | undefined>(row.prisma_screening_json, undefined);
  const customStormPersonas = safeJsonParse<CustomStormPersona[] | undefined>(
    row.custom_storm_personas_json,
    undefined,
  );
  getCouncilFingerprintMap(db).set(councilId, {
    board: seededBoard,
    boardFast: seededBoardFast,
    chat: seededChat,
    evidence: seededEvidence,
    evidenceFast: seededEvidenceFast,
    sessionCols: {
      values: extractSessionColumnValuesFromRow(row),
      matrixMeta: buildMatrixRefMeta(extractionMatrix),
      lastReportMarkdownForEvFloor: null,
      lastReportEvFloor: 0,
    },
  });

  const report: FinalReportDocument = {
    title: row.report_title || row.title,
    markdown: row.report_markdown ?? '',
    updatedAt: row.updated_at,
    revision: Number(row.report_revision ?? 0),
    wordCount: Number(row.report_word_count ?? countMarkdownWords(row.report_markdown ?? '')),
    editedByUser: Boolean(row.report_edited_by_user),
    ...(row.report_truncated ? { truncated: true } : {}),
    ...(row.report_truncation_warning ? { truncationWarning: row.report_truncation_warning } : {}),
  };

  const defaultModel = row.default_model || 'gemini-4-hydrogen';
  return {
    id: row.id,
    title: row.title,
    researchBrief: row.research_brief,
    status: (row.status === 'stalled' || row.status === 'done' ? row.status : 'active') as CouncilSession['status'],
    orchestrationStage: row.orchestration_stage as OrchestrationStage,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    defaultModel,
    defaultThinkingLevel: normalizeThinkingLevel(defaultModel, row.default_thinking_level),
    researchMode: row.research_mode === 'fast' ? 'fast' : 'deep',
    boardSeq,
    channels,
    members,
    board,
    sections,
    evidence,
    citations,
    chat,
    liveActivities,
    report,
    ...(extractionMatrix ? { extractionMatrix } : {}),
    ...(stormRoundtable ? { stormRoundtable } : {}),
    ...(prismaScreening ? { prismaScreening } : {}),
    ...(row.block_tier4_sources ? { blockTier4Sources: true } : {}),
    ...(customStormPersonas && customStormPersonas.length > 0 ? { customStormPersonas } : {}),
    view,
    prefs,
    monitor,
    providerPolicy,
    ...(modelPolicy ? { modelPolicy } : {}),
    ...(row.last_failed_prompt ? { lastFailedPrompt: row.last_failed_prompt } : {}),
    ...(row.budget_cap_usd !== null && row.budget_cap_usd !== undefined
      ? { budgetCapUsd: Number(row.budget_cap_usd) }
      : {}),
    activeBranchId: row.active_branch_id || 'main',
  };
}

export function listCouncilSessionSummariesFromDb(): CouncilSummary[] {
  const db = getChatsDb();
  const rows = db
    .prepare(
      `SELECT id, title, status, orchestration_stage, updated_at,
              member_count, next_board_seq, section_count, report_word_count,
              verified_citations_count, total_citations_count, budget_cap_usd
       FROM chat_sessions
       ORDER BY updated_at DESC`,
    )
    .all() as Array<{
    id: string;
    title: string;
    status: string;
    orchestration_stage: string;
    updated_at: string;
    member_count: number;
    next_board_seq: number;
    section_count: number;
    report_word_count: number;
    verified_citations_count: number;
    total_citations_count: number;
    budget_cap_usd: number | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: (r.status === 'stalled' || r.status === 'done' ? r.status : 'active') as CouncilSummary['status'],
    orchestrationStage: r.orchestration_stage as OrchestrationStage,
    updatedAt: r.updated_at,
    memberCount: Number(r.member_count ?? 0),
    boardSeq: Math.max(0, Number(r.next_board_seq ?? 1) - 1),
    sectionCount: Number(r.section_count ?? 0),
    wordCount: Number(r.report_word_count ?? 0),
    verifiedCitations: Number(r.verified_citations_count ?? 0),
    totalCitations: Number(r.total_citations_count ?? 0),
    ...(r.budget_cap_usd !== null && r.budget_cap_usd !== undefined
      ? { budgetCapUsd: Number(r.budget_cap_usd) }
      : {}),
  }));
}

export function setCouncilBudgetCapInDb(councilId: string, budgetCapUsd: number | null): void {
  const db = getChatsDb();
  const now = new Date().toISOString();
  db.prepare('UPDATE chat_sessions SET budget_cap_usd = ?, updated_at = ? WHERE id = ?').run(
    budgetCapUsd,
    now,
    councilId,
  );
  const cached = persistedFingerprintsByDb.get(db)?.get(councilId);
  if (cached?.sessionCols) {
    cached.sessionCols.values.budget_cap_usd = budgetCapUsd;
    cached.sessionCols.values.updated_at = now;
  }
}

export function getSessionBudgetCapFromDb(councilId: string): number | null {
  const db = getChatsDb();
  const row = db
    .prepare('SELECT budget_cap_usd FROM chat_sessions WHERE id = ?')
    .get(councilId) as { budget_cap_usd?: number | null } | undefined;
  if (!row || row.budget_cap_usd === null || row.budget_cap_usd === undefined) return null;
  const num = Number(row.budget_cap_usd);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export interface SessionCompactionSettings {
  tokenBudgetRatio: number;
  summarizerModel: string | null;
  compactionConfig: Record<string, unknown> | null;
  lastCompactedAt: string | null;
}

export function getSessionCompactionSettings(councilId: string): SessionCompactionSettings {
  const db = getChatsDb();
  const row = db
    .prepare(
      `SELECT token_budget_ratio, summarizer_model, compaction_config_json, last_compacted_at
       FROM chat_sessions WHERE id = ?`,
    )
    .get(councilId) as {
    token_budget_ratio?: number | null;
    summarizer_model?: string | null;
    compaction_config_json?: string | null;
    last_compacted_at?: string | null;
  } | undefined;
  const rawRatio = Number(row?.token_budget_ratio ?? 0.7);
  const clampedRatio = Number.isFinite(rawRatio) ? Math.max(0.45, Math.min(0.9, rawRatio)) : 0.7;
  return {
    tokenBudgetRatio: clampedRatio,
    summarizerModel: row?.summarizer_model ?? null,
    compactionConfig: safeJsonParse<Record<string, unknown> | null>(row?.compaction_config_json, null),
    lastCompactedAt: row?.last_compacted_at ?? null,
  };
}

export function updateSessionCompactionSettings(
  councilId: string,
  patch: {
    tokenBudgetRatio?: number;
    summarizerModel?: string | null;
    compactionConfig?: Record<string, unknown> | null;
  },
): void {
  const db = getChatsDb();
  const sets: string[] = [];
  const params: Array<string | number | null> = [];
  if (patch.tokenBudgetRatio !== undefined && Number.isFinite(patch.tokenBudgetRatio)) {
    sets.push('token_budget_ratio = ?');
    params.push(Math.max(0.45, Math.min(0.9, patch.tokenBudgetRatio)));
  }
  if (patch.summarizerModel !== undefined) {
    sets.push('summarizer_model = ?');
    params.push(patch.summarizerModel ? patch.summarizerModel.trim() : null);
  }
  if (patch.compactionConfig !== undefined) {
    sets.push('compaction_config_json = ?');
    params.push(patch.compactionConfig ? JSON.stringify(patch.compactionConfig) : null);
  }
  if (sets.length === 0) return;
  sets.push('updated_at = ?');
  params.push(new Date().toISOString());
  params.push(councilId);
  db.prepare(`UPDATE chat_sessions SET ${sets.join(', ')} WHERE id = ?`).run(...params);
}

export function getSessionStreamSeqFromDb(councilId: string): number {
  const db = getChatsDb();
  const row = db
    .prepare('SELECT stream_seq FROM chat_sessions WHERE id = ?')
    .get(councilId) as { stream_seq?: number | null } | undefined;
  return Number.isFinite(Number(row?.stream_seq)) && Number(row?.stream_seq) >= 0
    ? Math.floor(Number(row!.stream_seq))
    : 0;
}

export function setSessionStreamSeqInDb(councilId: string, seq: number): void {
  if (!Number.isSafeInteger(seq) || seq < 0) return;
  const db = getChatsDb();
  db.prepare(
    'UPDATE chat_sessions SET stream_seq = MAX(stream_seq, ?) WHERE id = ?',
  ).run(seq, councilId);
}

export function updateChatMessagePartialText(params: {
  councilId: string;
  messageId: string;
  partialText: string;
  runId?: string | null;
  status?: ChatMessageStatus;
  stage?: OrchestrationStage;
  text?: string;
  errorMessage?: string | null;
  updatedAt?: string;
}): boolean {
  const db = getChatsDb();
  const now = params.updatedAt ?? new Date().toISOString();
  const sets = ['partial_text = ?', 'updated_at = ?'];
  const values: Array<string | number | null> = [params.partialText, now];

  if (params.runId !== undefined) {
    sets.push('run_id = COALESCE(?, run_id)');
    values.push(params.runId);
  }
  if (params.status !== undefined) {
    sets.push('status = ?');
    values.push(params.status);
  }
  if (params.stage !== undefined) {
    sets.push('stage = ?');
    values.push(params.stage);
  }
  if (params.text !== undefined) {
    sets.push('text = ?');
    values.push(params.text);
    sets.push('token_estimate = ?');
    values.push(estimateTokensApprox(params.text || params.partialText));
  }
  if (params.errorMessage !== undefined) {
    sets.push('error_message = ?');
    values.push(params.errorMessage);
  }

  values.push(params.messageId, params.councilId);
  const res = db
    .prepare(`UPDATE chat_messages SET ${sets.join(', ')} WHERE id = ? AND council_id = ?`)
    .run(...values);
  const changed = Number(res.changes ?? 0) > 0;
  if (changed) {
    const entry = persistedFingerprintsByDb.get(db)?.get(params.councilId)?.chat.get(params.messageId);
    if (entry) {
      entry.contentFingerprint = '';
      entry.updatedAt = null;
      entry.ref = undefined;
    }
  }
  return changed;
}

export function updateResearchLedgerVerdict(params: {
  councilId: string;
  evId: string;
  verdict: string;
  verdictNote?: string | null;
}): void {
  const db = getChatsDb();
  db.prepare(
    `UPDATE research_ledger
     SET verdict = ?, verdict_note = ?
     WHERE council_id = ? AND ev_id = ?`,
  ).run(params.verdict, params.verdictNote ?? null, params.councilId, params.evId);
}

export function promoteResearchLedgerToPinnedMemory(
  councilId: string,
  entries: Array<{
    title: string;
    content: string;
    priority?: number;
    sourceMessageId?: string | null;
  }>,
): number {
  if (!entries.length || !hasCouncilSessionInDb(councilId)) return 0;
  return runInTransaction((db) => {
    const existingRows = db
      .prepare(
        `SELECT id, title FROM pinned_memory
         WHERE council_id = ? AND kind = 'research_ledger' AND active = 1`,
      )
      .all(councilId) as Array<{ id: string; title: string }>;
    const existingByTitle = new Map(existingRows.map((r) => [r.title.toLowerCase(), r.id]));
    const now = new Date().toISOString();
    let promoted = 0;

    for (const raw of entries.slice(0, 12)) {
      const title = raw.title.trim().slice(0, 140);
      const content = raw.content.trim().slice(0, 1200);
      if (!title || !content) continue;
      const key = title.toLowerCase();
      const existingId = existingByTitle.get(key);
      const tokenEst = estimateTokensApprox(`${title}\n${content}`);
      if (existingId) {
        db.prepare(
          `UPDATE pinned_memory
           SET content = ?, token_estimate = ?, priority = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND council_id = ?`,
        ).run(content, tokenEst, raw.priority ?? 120, now, existingId, councilId);
      } else {
        const id = `pin-${crypto.randomBytes(6).toString('hex')}`;
        db.prepare(
          `INSERT INTO pinned_memory (
            id, council_id, kind, title, content, token_estimate, priority,
            pinned_by, source_seq_start, source_seq_end, source_message_id,
            active, version, created_at, updated_at
          ) VALUES (?, ?, 'research_ledger', ?, ?, ?, ?, 'coordinator', NULL, NULL, ?, 1, 1, ?, ?)`,
        ).run(
          id,
          councilId,
          title,
          content,
          tokenEst,
          raw.priority ?? 120,
          raw.sourceMessageId ?? null,
          now,
          now,
        );
        existingByTitle.set(key, id);
      }
      promoted += 1;
    }
    return promoted;
  });
}

export function listActiveMonitorCouncilIds(): string[] {
  const db = getChatsDb();
  const rows = db
    .prepare('SELECT id, monitor_json FROM chat_sessions WHERE status != \'done\'')
    .all() as Array<{ id: string; monitor_json: string }>;
  const active: string[] = [];
  for (const r of rows) {
    const mon = safeJsonParse<Partial<MonitorState>>(r.monitor_json, {});
    if (mon.cronActive && !mon.dormant) {
      active.push(r.id);
    }
  }
  return active;
}

export function deleteCouncilSessionFromDb(councilId: string): boolean {
  const { deleted, candidatePaths } = runInTransaction((db) => {
    const extRows = db
      .prepare('SELECT DISTINCT external_path FROM chat_artifacts WHERE council_id = ? AND external_path IS NOT NULL')
      .all(councilId) as Array<{ external_path: string }>;
    const paths = extRows.map((r) => r.external_path);

    // Explicitly purge FTS5 rows via indexed chat_fts_map using direct rowid = ? point deletes
    // (O(log N) per row, ~8x faster than IN subquery on FTS5) because SQLite ON DELETE CASCADE does not fire row triggers.
    const ftsRows = prepareCached(
      db,
      'SELECT fts_rowid FROM chat_fts_map WHERE council_id = ?',
    ).all(councilId) as Array<{ fts_rowid: number }>;
    if (ftsRows.length > 0) {
      const delFtsStmt = prepareCached(db, 'DELETE FROM chat_fts WHERE rowid = ?');
      for (const r of ftsRows) {
        delFtsStmt.run(r.fts_rowid);
      }
      prepareCached(db, 'DELETE FROM chat_fts_map WHERE council_id = ?').run(councilId);
    }
    // Remove PII audit records scoped to this council if v4 table exists.
    const hasPiiTable = prepareCached(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pii_audit_events'",
    ).get() as { name?: string } | undefined;
    if (hasPiiTable?.name) {
      prepareCached(db, 'DELETE FROM pii_audit_events WHERE council_id = ?').run(councilId);
    }
    // Belt-and-suspenders cleanup for claim_reviews (also covered by ON DELETE CASCADE).
    const hasClaimReviewsTable = prepareCached(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'claim_reviews'",
    ).get() as { name?: string } | undefined;
    if (hasClaimReviewsTable?.name) {
      prepareCached(db, 'DELETE FROM claim_reviews WHERE council_id = ?').run(councilId);
    }
    // Belt-and-suspenders cleanup for protocol_runs & research_protocols (also covered by ON DELETE CASCADE).
    const hasProtocolRunsTable = prepareCached(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'protocol_runs'",
    ).get() as { name?: string } | undefined;
    if (hasProtocolRunsTable?.name) {
      prepareCached(db, 'DELETE FROM protocol_runs WHERE council_id = ?').run(councilId);
    }
    const hasProtocolsTable = prepareCached(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'research_protocols'",
    ).get() as { name?: string } | undefined;
    if (hasProtocolsTable?.name) {
      prepareCached(db, 'DELETE FROM research_protocols WHERE council_id = ?').run(councilId);
    }
    // Belt-and-suspenders cleanup for report_comments (also covered by ON DELETE CASCADE).
    const hasCommentsTable = prepareCached(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'report_comments'",
    ).get() as { name?: string } | undefined;
    if (hasCommentsTable?.name) {
      prepareCached(db, 'DELETE FROM report_comments WHERE council_id = ?').run(councilId);
    }
    // Clean up council-scoped sync_targets (no ON DELETE CASCADE FK).
    const hasSyncTargetsTable = prepareCached(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sync_targets'",
    ).get() as { name?: string } | undefined;
    if (hasSyncTargetsTable?.name) {
      prepareCached(db, 'DELETE FROM sync_targets WHERE council_id = ?').run(councilId);
    }
    const res = prepareCached(db, 'DELETE FROM chat_sessions WHERE id = ?').run(councilId);
    invalidateCouncilFingerprints(db, councilId);
    ensuredMainBranchByDb.get(db)?.delete(councilId);
    return { deleted: Number(res.changes ?? 0) > 0, candidatePaths: paths };
  });

  if (candidatePaths.length > 0) {
    const db = getChatsDb();
    const dbPath = getChatsDbPath();
    const baseDir = dbPath === ':memory:' ? path.resolve(workspacesRootProvider()) : path.dirname(dbPath);
    for (const relPath of candidatePaths) {
      const stillUsed = prepareCached(
        db,
        'SELECT 1 AS used FROM chat_artifacts WHERE external_path = ? LIMIT 1',
      ).get(relPath) as { used?: number } | undefined;
      if (!stillUsed?.used) {
        try {
          const abs = resolveSafeChildPath(baseDir, relPath);
          if (fs.existsSync(abs)) fs.unlinkSync(abs);
        } catch {
          // ignore orphan blob cleanup failure
        }
      }
    }
  }

  return deleted;
}

// ---------------------------------------------------------------------------
// Startup Crash Recovery (C-07)
// ---------------------------------------------------------------------------

export function recoverInterruptedRunsOnStartup(): CrashRecoveryReport {
  const now = new Date().toISOString();
  return runInTransaction((db) => {
    const runningCheckpoints = db
      .prepare("SELECT run_id FROM run_checkpoints WHERE status = 'running'")
      .all() as Array<{ run_id: string }>;
    const interruptedRunIds = runningCheckpoints.map((r) => r.run_id);

    const cpRes = db
      .prepare(
        `UPDATE run_checkpoints
         SET status = 'interrupted',
             error_message = COALESCE(error_message, 'Server restarted while run was in progress.'),
             heartbeat_at = ?
         WHERE status = 'running'`,
      )
      .run(now);

    // Preserve partial_text verbatim; mark streaming messages as interrupted.
    const msgRes = db
      .prepare(
        `UPDATE chat_messages
         SET status = 'interrupted',
             stage = 'stopped',
             error_message = COALESCE(error_message, 'Interrupted by server restart.'),
             updated_at = ?
         WHERE status = 'streaming'`,
      )
      .run(now);

    const staleSessions = db
      .prepare(
        `SELECT id, orchestration_stage, members_json
         FROM chat_sessions
         WHERE orchestration_stage IN ('planning', 'researching', 'synthesizing', 'auditing')
            OR members_json LIKE '%"state":"working"%'`,
      )
      .all() as Array<{ id: string; orchestration_stage: string; members_json: string }>;

    let recoveredSessions = 0;
    let recoveredMembers = 0;
    const updateSession = db.prepare(
      `UPDATE chat_sessions
       SET orchestration_stage = ?, members_json = ?, updated_at = ?
       WHERE id = ?`,
    );

    for (const s of staleSessions) {
      const nextStage =
        s.orchestration_stage === 'planning' ||
        s.orchestration_stage === 'researching' ||
        s.orchestration_stage === 'synthesizing' ||
        s.orchestration_stage === 'auditing'
          ? 'stopped'
          : s.orchestration_stage;

      const members = safeJsonParse<CouncilMember[]>(s.members_json, []);
      let membersChanged = false;
      for (const m of members) {
        if (m.state === 'working') {
          m.state = 'stopped';
          recoveredMembers += 1;
          membersChanged = true;
        }
      }

      if (nextStage !== s.orchestration_stage || membersChanged) {
        updateSession.run(nextStage, JSON.stringify(members), now, s.id);
        recoveredSessions += 1;
      }
    }

    persistedFingerprintsByDb.delete(db);

    return {
      recoveredCheckpoints: Number(cpRes.changes ?? 0),
      recoveredMessages: Number(msgRes.changes ?? 0),
      recoveredSessions,
      recoveredMembers,
      interruptedRunIds,
    };
  });
}

// ---------------------------------------------------------------------------
// Key-Value App Settings (chats.db v2: app_settings)
// ---------------------------------------------------------------------------

export interface AppSettingRecord<T = unknown> {
  key: string;
  value: T;
  updatedAt: string;
}

export function getAppSetting<T = unknown>(key: string): T | null {
  const cleanKey = key.trim();
  if (!cleanKey) return null;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get(cleanKey) as { value_json?: string } | undefined;
  if (!row || typeof row.value_json !== 'string') return null;
  return safeJsonParse<T | null>(row.value_json, null);
}

export function setAppSetting<T = unknown>(key: string, value: T): AppSettingRecord<T> {
  const cleanKey = key.trim();
  if (!cleanKey) {
    throw new Error('App setting key must be a non-empty string.');
  }
  const now = new Date().toISOString();
  const valueJson = JSON.stringify(value);
  const db = getChatsDb();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_at = excluded.updated_at`,
  ).run(cleanKey, valueJson, now);
  return { key: cleanKey, value, updatedAt: now };
}

export function listAppSettings(prefix?: string): AppSettingRecord[] {
  const db = getChatsDb();
  const cleanPrefix = typeof prefix === 'string' ? prefix.trim() : '';
  const rows = (
    cleanPrefix
      ? db
          .prepare(
            `SELECT key, value_json, updated_at
             FROM app_settings
             WHERE key LIKE ? ESCAPE '\\'
             ORDER BY key ASC`,
          )
          .all(`${cleanPrefix.replace(/[\\%_]/g, '\\$&')}%`)
      : db
          .prepare(
            `SELECT key, value_json, updated_at
             FROM app_settings
             ORDER BY key ASC`,
          )
          .all()
  ) as Array<{ key: string; value_json: string; updated_at: string }>;

  return rows.map((row) => ({
    key: row.key,
    value: safeJsonParse<unknown>(row.value_json, null),
    updatedAt: row.updated_at,
  }));
}

export function deleteAppSetting(key: string): boolean {
  const cleanKey = key.trim();
  if (!cleanKey) return false;
  const db = getChatsDb();
  const res = db.prepare('DELETE FROM app_settings WHERE key = ?').run(cleanKey);
  return Number(res.changes ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Run Step Traces (chats.db v3: run_step_traces)
// ---------------------------------------------------------------------------

interface RunStepTraceRow {
  id: string;
  run_id: string;
  council_id: string;
  stage: string;
  agent_name: string;
  provider: string;
  model: string;
  prompt_redacted: string;
  response_redacted: string;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  cost_usd: number;
  latency_ms: number;
  retries: number;
  status: RunStepTraceStatus;
  error_code: string | null;
  error_message: string | null;
  started_at: string;
  finished_at: string | null;
  metadata_json: string;
}

function mapRunStepTraceRow(row: RunStepTraceRow): RunStepTraceRecord {
  return {
    id: row.id,
    runId: row.run_id,
    councilId: row.council_id,
    stage: row.stage,
    agentName: row.agent_name,
    provider: row.provider,
    model: row.model,
    promptRedacted: row.prompt_redacted ?? '',
    responseRedacted: row.response_redacted ?? '',
    promptTokens: Number(row.prompt_tokens ?? 0),
    completionTokens: Number(row.completion_tokens ?? 0),
    cachedTokens: Number(row.cached_tokens ?? 0),
    costUsd: Number(row.cost_usd ?? 0),
    latencyMs: Number(row.latency_ms ?? 0),
    retries: Number(row.retries ?? 0),
    status: row.status,
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? null,
    metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
  };
}

export function insertRunStepTrace(params: {
  id?: string;
  runId: string;
  councilId: string;
  stage: string;
  agentName: string;
  provider: string;
  model: string;
  promptRedacted?: string;
  responseRedacted?: string;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  latencyMs?: number;
  retries?: number;
  status?: RunStepTraceStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
  startedAt?: string;
  finishedAt?: string | null;
  metadata?: Record<string, unknown>;
}): RunStepTraceRecord {
  const db = getChatsDb();
  const id = params.id?.trim() || `step-${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();
  const startedAt = params.startedAt ?? now;
  const finishedAt = params.finishedAt !== undefined ? params.finishedAt : now;
  const status: RunStepTraceStatus = params.status ?? 'ok';
  const metadataJson = JSON.stringify(params.metadata ?? {});

  db.prepare(
    `INSERT INTO run_step_traces (
      id, run_id, council_id, stage, agent_name, provider, model,
      prompt_redacted, response_redacted,
      prompt_tokens, completion_tokens, cached_tokens, cost_usd, latency_ms, retries,
      status, error_code, error_message, started_at, finished_at, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.runId,
    params.councilId,
    params.stage,
    params.agentName,
    params.provider,
    params.model,
    params.promptRedacted ?? '',
    params.responseRedacted ?? '',
    Math.max(0, Math.floor(params.promptTokens ?? 0)),
    Math.max(0, Math.floor(params.completionTokens ?? 0)),
    Math.max(0, Math.floor(params.cachedTokens ?? 0)),
    Number.isFinite(params.costUsd ?? 0) ? Math.max(0, params.costUsd ?? 0) : 0,
    Math.max(0, Math.round(params.latencyMs ?? 0)),
    Math.max(0, Math.floor(params.retries ?? 0)),
    status,
    params.errorCode ?? null,
    params.errorMessage ?? null,
    startedAt,
    finishedAt,
    metadataJson,
  );

  const row = db
    .prepare('SELECT * FROM run_step_traces WHERE id = ?')
    .get(id) as unknown as RunStepTraceRow;
  return mapRunStepTraceRow(row);
}

export function listRunStepTraces(
  runId: string,
  options?: { limit?: number; councilId?: string },
): RunStepTraceRecord[] {
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(2_000, Math.floor(options?.limit ?? 500)));
  const rows = options?.councilId
    ? (db
        .prepare(
          `SELECT * FROM run_step_traces
           WHERE run_id = ? AND council_id = ?
           ORDER BY started_at ASC, rowid ASC
           LIMIT ?`,
        )
        .all(runId, options.councilId, limit) as unknown as RunStepTraceRow[])
    : (db
        .prepare(
          `SELECT * FROM run_step_traces
           WHERE run_id = ?
           ORDER BY started_at ASC, rowid ASC
           LIMIT ?`,
        )
        .all(runId, limit) as unknown as RunStepTraceRow[]);
  return rows.map(mapRunStepTraceRow);
}

export function listRunCheckpointsWithSummary(
  councilId: string,
  options?: { status?: RunCheckpointStatus; kind?: RunCheckpointKind; limit?: number },
): RunCheckpointSummary[] {
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
  const clauses: string[] = ['cp.council_id = ?'];
  const params: Array<string | number> = [councilId];
  if (options?.status) {
    clauses.push('cp.status = ?');
    params.push(options.status);
  }
  if (options?.kind) {
    clauses.push('cp.kind = ?');
    params.push(options.kind);
  }
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT
        cp.*,
        COALESCE(COUNT(st.id), 0) AS step_count,
        COALESCE(SUM(st.prompt_tokens), 0) AS total_prompt_tokens,
        COALESCE(SUM(st.completion_tokens), 0) AS total_completion_tokens,
        COALESCE(SUM(st.cached_tokens), 0) AS total_cached_tokens,
        COALESCE(SUM(st.cost_usd), 0) AS total_cost_usd,
        COALESCE(SUM(st.latency_ms), 0) AS total_latency_ms,
        COALESCE(SUM(st.retries), 0) AS total_retries,
        COALESCE(SUM(CASE WHEN st.status = 'error' THEN 1 ELSE 0 END), 0) AS error_count,
        COALESCE(SUM(CASE WHEN st.status = 'cached' THEN 1 ELSE 0 END), 0) AS cache_hit_count
       FROM run_checkpoints cp
       LEFT JOIN run_step_traces st ON st.run_id = cp.run_id
       WHERE ${clauses.join(' AND ')}
       GROUP BY cp.run_id
       ORDER BY cp.heartbeat_at DESC
       LIMIT ?`,
    )
    .all(...params) as unknown as Array<
      RunCheckpointRow & {
        step_count: number;
        total_prompt_tokens: number;
        total_completion_tokens: number;
        total_cached_tokens: number;
        total_cost_usd: number;
        total_latency_ms: number;
        total_retries: number;
        error_count: number;
        cache_hit_count: number;
      }
    >;

  return rows.map((row) => ({
    ...mapRunCheckpointRow(row),
    stepCount: Number(row.step_count ?? 0),
    totalPromptTokens: Number(row.total_prompt_tokens ?? 0),
    totalCompletionTokens: Number(row.total_completion_tokens ?? 0),
    totalCachedTokens: Number(row.total_cached_tokens ?? 0),
    totalCostUsd: Number(row.total_cost_usd ?? 0),
    totalLatencyMs: Number(row.total_latency_ms ?? 0),
    totalRetries: Number(row.total_retries ?? 0),
    errorCount: Number(row.error_count ?? 0),
    cacheHitCount: Number(row.cache_hit_count ?? 0),
  }));
}

export function listRecentCheckpointsByStatuses(
  statuses: RunCheckpointStatus[],
  limit = 25,
): RunCheckpointRecord[] {
  if (statuses.length === 0) return [];
  const db = getChatsDb();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const placeholders = statuses.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT * FROM run_checkpoints
       WHERE status IN (${placeholders})
       ORDER BY heartbeat_at DESC
       LIMIT ?`,
    )
    .all(...statuses, safeLimit) as unknown as RunCheckpointRow[];
  return rows.map(mapRunCheckpointRow);
}

export function pruneRunStepTraces(retentionDays = 14): number {
  const db = getChatsDb();
  const safeDays = Math.max(1, Math.min(365, Math.floor(retentionDays)));
  const cutoffIso = new Date(Date.now() - safeDays * 86_400_000).toISOString();
  const res = prepareCached(db, 'DELETE FROM run_step_traces WHERE started_at < ?').run(cutoffIso);
  return Number(res.changes ?? 0);
}

// ---------------------------------------------------------------------------
// PII & Secret Audit Events (chats.db v4: pii_audit_events)
// ---------------------------------------------------------------------------

export type PiiAuditAction = 'warn' | 'redact' | 'block';

export interface PiiAuditEventRecord {
  id: string;
  councilId: string | null;
  provider: string;
  model: string;
  action: PiiAuditAction;
  categories: Record<string, number>;
  findingCount: number;
  previewRedacted: string;
  createdAt: string;
}

interface PiiAuditEventRow {
  id: string;
  council_id: string | null;
  provider: string;
  model: string;
  action: PiiAuditAction;
  categories_json: string;
  finding_count: number;
  preview_redacted: string;
  created_at: string;
}

function mapPiiAuditEventRow(row: PiiAuditEventRow): PiiAuditEventRecord {
  const parsedCats = safeJsonParse<Record<string, unknown>>(row.categories_json, {});
  const categories: Record<string, number> = {};
  if (parsedCats && typeof parsedCats === 'object' && !Array.isArray(parsedCats)) {
    for (const [k, v] of Object.entries(parsedCats)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        categories[k] = Math.floor(v);
      }
    }
  }
  return {
    id: row.id,
    councilId: row.council_id,
    provider: row.provider,
    model: row.model,
    action: row.action,
    categories,
    findingCount: Number(row.finding_count ?? 0),
    previewRedacted: row.preview_redacted ?? '',
    createdAt: row.created_at,
  };
}

export function insertPiiAuditEvent(params: {
  id?: string;
  councilId?: string | null;
  provider: string;
  model: string;
  action: PiiAuditAction;
  categories: Record<string, number>;
  findingCount: number;
  previewRedacted?: string;
  createdAt?: string;
}): PiiAuditEventRecord {
  const db = getChatsDb();
  const id = params.id?.trim() || `pii-${crypto.randomBytes(6).toString('hex')}`;
  const createdAt = params.createdAt ?? new Date().toISOString();
  const councilId = params.councilId?.trim() || null;
  const safePreview = (params.previewRedacted ?? '').slice(0, 280);
  const categoriesJson = JSON.stringify(params.categories ?? {});
  const findingCount = Math.max(0, Math.floor(params.findingCount ?? 0));

  db.prepare(
    `INSERT INTO pii_audit_events (
      id, council_id, provider, model, action, categories_json, finding_count, preview_redacted, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    councilId,
    params.provider,
    params.model,
    params.action,
    categoriesJson,
    findingCount,
    safePreview,
    createdAt,
  );

  const row = db
    .prepare('SELECT * FROM pii_audit_events WHERE id = ?')
    .get(id) as unknown as PiiAuditEventRow;
  return mapPiiAuditEventRow(row);
}

export function listPiiAuditEvents(options?: {
  limit?: number;
  councilId?: string | null;
  action?: PiiAuditAction;
}): PiiAuditEventRecord[] {
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 100)));
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (options?.councilId && options.councilId.trim()) {
    where.push('council_id = ?');
    params.push(options.councilId.trim());
  }
  if (options?.action) {
    where.push('action = ?');
    params.push(options.action);
  }

  const sql = `SELECT * FROM pii_audit_events ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
  params.push(limit);
  const rows = db.prepare(sql).all(...params) as unknown as PiiAuditEventRow[];
  return rows.map(mapPiiAuditEventRow);
}

export function clearPiiAuditEvents(councilId?: string | null): number {
  const db = getChatsDb();
  if (councilId && councilId.trim()) {
    const res = db.prepare('DELETE FROM pii_audit_events WHERE council_id = ?').run(councilId.trim());
    return Number(res.changes ?? 0);
  }
  const res = db.prepare('DELETE FROM pii_audit_events').run();
  return Number(res.changes ?? 0);
}

// ---------------------------------------------------------------------------
// Claim-Level Provenance Reviews (chats.db v5: claim_reviews)
// ---------------------------------------------------------------------------

interface ClaimReviewRow {
  id: string;
  council_id: string;
  claim_id: string;
  sentence_hash: string;
  sentence_text: string;
  decision: ClaimReviewDecision;
  note: string | null;
  reviewer: string;
  evidence_ids_json: string;
  created_at: string;
  updated_at: string;
}

const VALID_CLAIM_REVIEW_DECISIONS = new Set<ClaimReviewDecision>([
  'approved',
  'rejected',
  'needs_revision',
]);

function mapClaimReviewRow(row: ClaimReviewRow): ClaimReviewRecord {
  const parsedEvidence = safeJsonParse<unknown>(row.evidence_ids_json, []);
  const evidenceIds = Array.isArray(parsedEvidence)
    ? parsedEvidence.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  return {
    id: row.id,
    councilId: row.council_id,
    claimId: row.claim_id,
    sentenceHash: row.sentence_hash,
    sentenceText: row.sentence_text,
    decision: row.decision,
    note: row.note ?? null,
    reviewer: row.reviewer || 'local-user',
    evidenceIds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertClaimReview(params: {
  id?: string;
  councilId: string;
  claimId: string;
  sentenceHash: string;
  sentenceText: string;
  decision: ClaimReviewDecision;
  note?: string | null;
  reviewer?: string;
  evidenceIds?: string[];
}): ClaimReviewRecord {
  const councilId = params.councilId.trim();
  const claimId = params.claimId.trim();
  const sentenceHash = params.sentenceHash.trim();
  const sentenceText = params.sentenceText.trim();
  if (!councilId || !claimId || !sentenceHash || !sentenceText) {
    throw new Error('councilId, claimId, sentenceHash, and sentenceText are required for claim review.');
  }
  if (!VALID_CLAIM_REVIEW_DECISIONS.has(params.decision)) {
    throw new Error(`Invalid claim review decision: ${String(params.decision)}`);
  }
  const db = getChatsDb();
  const now = new Date().toISOString();
  const id = params.id?.trim() || `crev-${crypto.randomBytes(6).toString('hex')}`;
  const note =
    typeof params.note === 'string' && params.note.trim().length > 0
      ? params.note.trim().slice(0, 2000)
      : null;
  const reviewer =
    typeof params.reviewer === 'string' && params.reviewer.trim().length > 0
      ? params.reviewer.trim().slice(0, 120)
      : 'local-user';
  const evidenceIds = Array.from(
    new Set(
      (params.evidenceIds ?? [])
        .map((e) => String(e).trim())
        .filter(Boolean),
    ),
  );
  const evidenceIdsJson = JSON.stringify(evidenceIds);

  db.prepare(
    `INSERT INTO claim_reviews (
      id, council_id, claim_id, sentence_hash, sentence_text, decision, note, reviewer, evidence_ids_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(council_id, claim_id) DO UPDATE SET
      sentence_hash = excluded.sentence_hash,
      sentence_text = excluded.sentence_text,
      decision = excluded.decision,
      note = excluded.note,
      reviewer = excluded.reviewer,
      evidence_ids_json = excluded.evidence_ids_json,
      updated_at = excluded.updated_at`,
  ).run(
    id,
    councilId,
    claimId,
    sentenceHash,
    sentenceText,
    params.decision,
    note,
    reviewer,
    evidenceIdsJson,
    now,
    now,
  );

  const row = db
    .prepare('SELECT * FROM claim_reviews WHERE council_id = ? AND claim_id = ?')
    .get(councilId, claimId) as unknown as ClaimReviewRow;
  return mapClaimReviewRow(row);
}

export function getClaimReview(councilId: string, claimId: string): ClaimReviewRecord | null {
  const cleanCouncil = councilId.trim();
  const cleanClaim = claimId.trim();
  if (!cleanCouncil || !cleanClaim) return null;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM claim_reviews WHERE council_id = ? AND claim_id = ?')
    .get(cleanCouncil, cleanClaim) as unknown as ClaimReviewRow | undefined;
  return row ? mapClaimReviewRow(row) : null;
}

export function listClaimReviews(
  councilId: string,
  options?: { decision?: ClaimReviewDecision; limit?: number },
): ClaimReviewRecord[] {
  const cleanCouncil = councilId.trim();
  if (!cleanCouncil) return [];
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(2000, Math.floor(options?.limit ?? 500)));
  const rows = options?.decision
    ? (db
        .prepare(
          `SELECT * FROM claim_reviews
           WHERE council_id = ? AND decision = ?
           ORDER BY updated_at DESC, rowid DESC
           LIMIT ?`,
        )
        .all(cleanCouncil, options.decision, limit) as unknown as ClaimReviewRow[])
    : (db
        .prepare(
          `SELECT * FROM claim_reviews
           WHERE council_id = ?
           ORDER BY updated_at DESC, rowid DESC
           LIMIT ?`,
        )
        .all(cleanCouncil, limit) as unknown as ClaimReviewRow[]);
  return rows.map(mapClaimReviewRow);
}

export function deleteClaimReview(councilId: string, claimId: string): boolean {
  const cleanCouncil = councilId.trim();
  const cleanClaim = claimId.trim();
  if (!cleanCouncil || !cleanClaim) return false;
  const db = getChatsDb();
  const res = db
    .prepare('DELETE FROM claim_reviews WHERE council_id = ? AND claim_id = ?')
    .run(cleanCouncil, cleanClaim);
  return Number(res.changes ?? 0) > 0;
}

export function deleteClaimReviewsForCouncil(councilId: string): number {
  const cleanCouncil = councilId.trim();
  if (!cleanCouncil) return 0;
  const db = getChatsDb();
  const res = db.prepare('DELETE FROM claim_reviews WHERE council_id = ?').run(cleanCouncil);
  return Number(res.changes ?? 0);
}

// ---------------------------------------------------------------------------
// WS11: Research Protocols & Protocol Runs (chats.db v6)
// ---------------------------------------------------------------------------

interface ResearchProtocolRow {
  id: string;
  council_id: string;
  version: number;
  title: string;
  protocol_json: string;
  protocol_sha256: string;
  created_at: string;
  updated_at: string;
}

interface ProtocolRunRow {
  id: string;
  protocol_id: string;
  council_id: string;
  run_id: string | null;
  baseline_run_id: string | null;
  status: ProtocolRunStatus;
  snapshot_json: string;
  diff_json: string | null;
  started_at: string;
  finished_at: string | null;
}

const VALID_PROTOCOL_RUN_STATUSES = new Set<ProtocolRunStatus>([
  'running',
  'completed',
  'failed',
  'aborted',
]);

function mapResearchProtocolRow(row: ResearchProtocolRow): ResearchProtocolRecord {
  return {
    id: row.id,
    councilId: row.council_id,
    version: Number(row.version),
    title: row.title,
    protocol: safeJsonParse<ResearchProtocolSpec>(row.protocol_json, {
      schemaVersion: '1.0',
      title: row.title,
      searchStrings: [],
      databases: [],
      dateWindow: { fromDate: null, toDate: null, executedAt: row.created_at },
      inclusionCriteria: [],
      exclusionCriteria: [],
      models: [],
      prompts: {
        systemPromptSha256: '',
        researchPromptSha256: '',
        includeRedactedPrompts: false,
      },
      settings: {
        researchMode: 'deep',
        thinkingLevel: 'HIGH',
        maxHops: 1,
        compactionRatio: 0.7,
        temperature: null,
        blockTier4Sources: false,
        airGapEnabled: false,
      },
      discoveryRunIds: [],
      honestyNote: '',
      softwareVersion: '0.3.0',
    }),
    protocolSha256: row.protocol_sha256,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProtocolRunRow(row: ProtocolRunRow): ProtocolRunRecord {
  return {
    id: row.id,
    protocolId: row.protocol_id,
    councilId: row.council_id,
    runId: row.run_id ?? null,
    baselineRunId: row.baseline_run_id ?? null,
    status: row.status,
    snapshot: safeJsonParse<ProtocolRunSnapshot>(row.snapshot_json, {
      runId: row.run_id ?? null,
      protocolId: row.protocol_id,
      protocolVersion: 1,
      capturedAt: row.started_at,
      evidenceItems: [],
      citations: [],
      claimProvenance: [],
      tierMix: { '1': 0, '2': 0, '3': 0, '4': 0 },
      totalCostUsd: 0,
      totalLatencyMs: 0,
      reportSections: [],
    }),
    diff: row.diff_json ? safeJsonParse<ProtocolRunDiff | null>(row.diff_json, null) : null,
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? null,
  };
}

export function insertResearchProtocol(params: {
  id?: string;
  councilId: string;
  version?: number;
  title: string;
  protocol: ResearchProtocolSpec;
  protocolSha256: string;
}): ResearchProtocolRecord {
  const councilId = params.councilId.trim();
  const title = params.title.trim();
  const sha = params.protocolSha256.trim();
  if (!councilId || !title || !sha) {
    throw new Error('councilId, title, and protocolSha256 are required to persist a research protocol.');
  }
  const db = getChatsDb();
  const now = new Date().toISOString();
  const id = params.id?.trim() || `proto-${crypto.randomBytes(6).toString('hex')}`;
  let version: number;
  if (typeof params.version === 'number' && Number.isInteger(params.version) && params.version >= 1) {
    version = params.version;
  } else {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM research_protocols WHERE council_id = ?')
      .get(councilId) as { max_ver?: number } | undefined;
    version = Number(maxRow?.max_ver ?? 0) + 1;
  }

  db.prepare(
    `INSERT INTO research_protocols (
      id, council_id, version, title, protocol_json, protocol_sha256, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, councilId, version, title, JSON.stringify(params.protocol), sha, now, now);

  const row = db
    .prepare('SELECT * FROM research_protocols WHERE id = ?')
    .get(id) as unknown as ResearchProtocolRow;
  return mapResearchProtocolRow(row);
}

export function getLatestResearchProtocol(councilId: string): ResearchProtocolRecord | null {
  const cleanCouncil = councilId.trim();
  if (!cleanCouncil) return null;
  const db = getChatsDb();
  const row = db
    .prepare(
      `SELECT * FROM research_protocols
       WHERE council_id = ?
       ORDER BY version DESC, created_at DESC
       LIMIT 1`,
    )
    .get(cleanCouncil) as unknown as ResearchProtocolRow | undefined;
  return row ? mapResearchProtocolRow(row) : null;
}

export function getResearchProtocolById(
  councilId: string,
  protocolId: string,
): ResearchProtocolRecord | null {
  const cleanCouncil = councilId.trim();
  const cleanId = protocolId.trim();
  if (!cleanCouncil || !cleanId) return null;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM research_protocols WHERE council_id = ? AND id = ?')
    .get(cleanCouncil, cleanId) as unknown as ResearchProtocolRow | undefined;
  return row ? mapResearchProtocolRow(row) : null;
}

export function listResearchProtocols(councilId: string): ResearchProtocolRecord[] {
  const cleanCouncil = councilId.trim();
  if (!cleanCouncil) return [];
  const db = getChatsDb();
  const rows = db
    .prepare(
      `SELECT * FROM research_protocols
       WHERE council_id = ?
       ORDER BY version DESC, created_at DESC`,
    )
    .all(cleanCouncil) as unknown as ResearchProtocolRow[];
  return rows.map(mapResearchProtocolRow);
}

export function insertProtocolRun(params: {
  id?: string;
  protocolId: string;
  councilId: string;
  runId?: string | null;
  baselineRunId?: string | null;
  status: ProtocolRunStatus;
  snapshot: ProtocolRunSnapshot;
  diff?: ProtocolRunDiff | null;
  startedAt?: string;
  finishedAt?: string | null;
}): ProtocolRunRecord {
  const protocolId = params.protocolId.trim();
  const councilId = params.councilId.trim();
  if (!protocolId || !councilId) {
    throw new Error('protocolId and councilId are required to insert a protocol run.');
  }
  if (!VALID_PROTOCOL_RUN_STATUSES.has(params.status)) {
    throw new Error(`Invalid protocol run status: ${String(params.status)}`);
  }
  const db = getChatsDb();
  const id = params.id?.trim() || `prun-${crypto.randomBytes(6).toString('hex')}`;
  const startedAt = params.startedAt ?? new Date().toISOString();
  const finishedAt = params.finishedAt ?? (params.status === 'running' ? null : startedAt);

  db.prepare(
    `INSERT INTO protocol_runs (
      id, protocol_id, council_id, run_id, baseline_run_id, status, snapshot_json, diff_json, started_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    protocolId,
    councilId,
    params.runId ?? null,
    params.baselineRunId ?? null,
    params.status,
    JSON.stringify(params.snapshot),
    params.diff ? JSON.stringify(params.diff) : null,
    startedAt,
    finishedAt,
  );

  const row = db
    .prepare('SELECT * FROM protocol_runs WHERE id = ?')
    .get(id) as unknown as ProtocolRunRow;
  return mapProtocolRunRow(row);
}

export function updateProtocolRun(params: {
  id: string;
  councilId: string;
  runId?: string | null;
  status?: ProtocolRunStatus;
  snapshot?: ProtocolRunSnapshot;
  diff?: ProtocolRunDiff | null;
  finishedAt?: string | null;
}): ProtocolRunRecord | null {
  const db = getChatsDb();
  const existing = db
    .prepare('SELECT * FROM protocol_runs WHERE council_id = ? AND id = ?')
    .get(params.councilId.trim(), params.id.trim()) as unknown as ProtocolRunRow | undefined;
  if (!existing) return null;

  const nextStatus = params.status ?? existing.status;
  if (!VALID_PROTOCOL_RUN_STATUSES.has(nextStatus)) {
    throw new Error(`Invalid protocol run status: ${String(nextStatus)}`);
  }
  const nextRunId = params.runId !== undefined ? params.runId : existing.run_id;
  const nextSnapshotJson =
    params.snapshot !== undefined ? JSON.stringify(params.snapshot) : existing.snapshot_json;
  const nextDiffJson =
    params.diff !== undefined ? (params.diff ? JSON.stringify(params.diff) : null) : existing.diff_json;
  const nextFinishedAt =
    params.finishedAt !== undefined
      ? params.finishedAt
      : nextStatus === 'running'
        ? existing.finished_at
        : existing.finished_at ?? new Date().toISOString();

  db.prepare(
    `UPDATE protocol_runs
     SET run_id = ?, status = ?, snapshot_json = ?, diff_json = ?, finished_at = ?
     WHERE council_id = ? AND id = ?`,
  ).run(
    nextRunId,
    nextStatus,
    nextSnapshotJson,
    nextDiffJson,
    nextFinishedAt,
    params.councilId.trim(),
    params.id.trim(),
  );

  const row = db
    .prepare('SELECT * FROM protocol_runs WHERE council_id = ? AND id = ?')
    .get(params.councilId.trim(), params.id.trim()) as unknown as ProtocolRunRow;
  return mapProtocolRunRow(row);
}

export function getProtocolRunById(councilId: string, id: string): ProtocolRunRecord | null {
  const cleanCouncil = councilId.trim();
  const cleanId = id.trim();
  if (!cleanCouncil || !cleanId) return null;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM protocol_runs WHERE council_id = ? AND id = ?')
    .get(cleanCouncil, cleanId) as unknown as ProtocolRunRow | undefined;
  return row ? mapProtocolRunRow(row) : null;
}

export function listProtocolRuns(councilId: string, protocolId?: string): ProtocolRunRecord[] {
  const cleanCouncil = councilId.trim();
  if (!cleanCouncil) return [];
  const db = getChatsDb();
  const rows = protocolId?.trim()
    ? (db
        .prepare(
          `SELECT * FROM protocol_runs
           WHERE council_id = ? AND protocol_id = ?
           ORDER BY started_at DESC, rowid DESC`,
        )
        .all(cleanCouncil, protocolId.trim()) as unknown as ProtocolRunRow[])
    : (db
        .prepare(
          `SELECT * FROM protocol_runs
           WHERE council_id = ?
           ORDER BY started_at DESC, rowid DESC`,
        )
        .all(cleanCouncil) as unknown as ProtocolRunRow[]);
  return rows.map(mapProtocolRunRow);
}

// ---------------------------------------------------------------------------
// WS10: Report Comments & Suggestions (chats.db v7)
// ---------------------------------------------------------------------------

interface ReportCommentRow {
  id: string;
  council_id: string;
  parent_id: string | null;
  section_id: string | null;
  anchor_text: string;
  kind: ReportCommentKind;
  body: string;
  suggested_text: string | null;
  author_name: string;
  status: ReportCommentStatus;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

const VALID_COMMENT_KINDS = new Set<ReportCommentKind>(['comment', 'suggestion']);
const VALID_COMMENT_STATUSES = new Set<ReportCommentStatus>(['open', 'resolved', 'accepted', 'dismissed']);

function mapReportCommentRow(row: ReportCommentRow): ReportCommentRecord {
  return {
    id: row.id,
    councilId: row.council_id,
    parentId: row.parent_id ?? null,
    sectionId: row.section_id ?? null,
    anchorText: row.anchor_text ?? '',
    kind: row.kind,
    body: row.body,
    suggestedText: row.suggested_text ?? null,
    authorName: row.author_name || 'Local Reviewer',
    status: row.status,
    resolvedAt: row.resolved_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createReportComment(params: {
  id?: string;
  councilId: string;
  parentId?: string | null;
  sectionId?: string | null;
  anchorText?: string;
  kind?: ReportCommentKind;
  body: string;
  suggestedText?: string | null;
  authorName?: string;
  status?: ReportCommentStatus;
}): ReportCommentRecord {
  const councilId = params.councilId.trim();
  const body = params.body.trim();
  if (!councilId) throw new Error('councilId is required to create a report comment.');
  if (!body) throw new Error('Comment body must not be empty.');

  const kind: ReportCommentKind = params.kind ?? 'comment';
  if (!VALID_COMMENT_KINDS.has(kind)) {
    throw new Error(`Invalid comment kind: ${String(kind)}`);
  }
  const status: ReportCommentStatus = params.status ?? 'open';
  if (!VALID_COMMENT_STATUSES.has(status)) {
    throw new Error(`Invalid comment status: ${String(status)}`);
  }

  const db = getChatsDb();
  const parentId = params.parentId?.trim() || null;
  let inheritedSectionId: string | null = null;
  if (parentId) {
    const parent = db
      .prepare('SELECT id, section_id FROM report_comments WHERE council_id = ? AND id = ?')
      .get(councilId, parentId) as { id?: string; section_id?: string | null } | undefined;
    if (!parent?.id) {
      throw new Error(`Parent comment "${parentId}" not found for council "${councilId}".`);
    }
    inheritedSectionId = parent.section_id ?? null;
  }

  const id = params.id?.trim() || `cmt-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const sectionId = params.sectionId?.trim().slice(0, 128) || inheritedSectionId || null;
  const anchorText = (params.anchorText ?? '').slice(0, 4000);
  const suggestedText =
    kind === 'suggestion'
      ? params.suggestedText !== undefined && params.suggestedText !== null
        ? String(params.suggestedText).slice(0, 8000)
        : ''
      : null;
  const authorName = (params.authorName?.trim() || 'Local Reviewer').slice(0, 80);
  const resolvedAt = status === 'open' ? null : now;

  db.prepare(
    `INSERT INTO report_comments (
      id, council_id, parent_id, section_id, anchor_text, kind, body, suggested_text,
      author_name, status, resolved_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    councilId,
    parentId,
    sectionId,
    anchorText,
    kind,
    body.slice(0, 8000),
    suggestedText,
    authorName,
    status,
    resolvedAt,
    now,
    now,
  );

  const row = db
    .prepare('SELECT * FROM report_comments WHERE id = ?')
    .get(id) as unknown as ReportCommentRow;
  return mapReportCommentRow(row);
}

export function getReportCommentById(
  councilId: string,
  commentId: string,
): ReportCommentRecord | null {
  const cleanCouncil = councilId.trim();
  const cleanId = commentId.trim();
  if (!cleanCouncil || !cleanId) return null;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM report_comments WHERE council_id = ? AND id = ?')
    .get(cleanCouncil, cleanId) as unknown as ReportCommentRow | undefined;
  return row ? mapReportCommentRow(row) : null;
}

export function listReportComments(
  councilId: string,
  filter?: { status?: ReportCommentStatus | 'all'; sectionId?: string },
): ReportCommentRecord[] {
  const cleanCouncil = councilId.trim();
  if (!cleanCouncil) return [];
  const db = getChatsDb();
  const clauses: string[] = ['council_id = ?'];
  const args: Array<string> = [cleanCouncil];

  if (filter?.status && filter.status !== 'all') {
    clauses.push('status = ?');
    args.push(filter.status);
  }
  if (filter?.sectionId?.trim()) {
    clauses.push('section_id = ?');
    args.push(filter.sectionId.trim());
  }

  const rows = db
    .prepare(
      `SELECT * FROM report_comments
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC, rowid DESC`,
    )
    .all(...args) as unknown as ReportCommentRow[];
  return rows.map(mapReportCommentRow);
}

export function threadReportComments(comments: readonly ReportCommentRecord[]): ReportCommentRecord[] {
  const byId = new Map<string, ReportCommentRecord>();
  // Sort chronologically so replies appear in natural reading order.
  const ordered = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const c of ordered) {
    byId.set(c.id, { ...c, replies: [] });
  }
  const roots: ReportCommentRecord[] = [];
  for (const c of ordered) {
    const node = byId.get(c.id)!;
    if (c.parentId && byId.has(c.parentId)) {
      byId.get(c.parentId)!.replies!.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function updateReportComment(
  councilId: string,
  commentId: string,
  patch: {
    body?: string;
    suggestedText?: string | null;
    anchorText?: string;
    sectionId?: string | null;
    status?: ReportCommentStatus;
    resolvedAt?: string | null;
  },
): ReportCommentRecord | null {
  const cleanCouncil = councilId.trim();
  const cleanId = commentId.trim();
  if (!cleanCouncil || !cleanId) return null;
  const db = getChatsDb();
  const existing = db
    .prepare('SELECT * FROM report_comments WHERE council_id = ? AND id = ?')
    .get(cleanCouncil, cleanId) as unknown as ReportCommentRow | undefined;
  if (!existing) return null;

  const nextStatus = patch.status ?? existing.status;
  if (!VALID_COMMENT_STATUSES.has(nextStatus)) {
    throw new Error(`Invalid comment status: ${String(nextStatus)}`);
  }

  const now = new Date().toISOString();
  const nextBody = patch.body !== undefined ? patch.body.trim().slice(0, 8000) : existing.body;
  if (!nextBody) throw new Error('Comment body must not be empty.');

  const nextSuggested =
    patch.suggestedText !== undefined
      ? patch.suggestedText === null
        ? null
        : String(patch.suggestedText).slice(0, 8000)
      : existing.suggested_text;
  const nextAnchor =
    patch.anchorText !== undefined ? String(patch.anchorText).slice(0, 4000) : existing.anchor_text;
  const nextSection =
    patch.sectionId !== undefined
      ? patch.sectionId?.trim().slice(0, 128) || null
      : existing.section_id;
  const nextResolvedAt =
    patch.resolvedAt !== undefined
      ? patch.resolvedAt
      : nextStatus === 'open'
        ? null
        : existing.resolved_at ?? now;

  db.prepare(
    `UPDATE report_comments
     SET body = ?, suggested_text = ?, anchor_text = ?, section_id = ?,
         status = ?, resolved_at = ?, updated_at = ?
     WHERE council_id = ? AND id = ?`,
  ).run(
    nextBody,
    nextSuggested,
    nextAnchor,
    nextSection,
    nextStatus,
    nextResolvedAt,
    now,
    cleanCouncil,
    cleanId,
  );

  const row = db
    .prepare('SELECT * FROM report_comments WHERE council_id = ? AND id = ?')
    .get(cleanCouncil, cleanId) as unknown as ReportCommentRow;
  return mapReportCommentRow(row);
}

export function deleteReportComment(councilId: string, commentId: string): boolean {
  const cleanCouncil = councilId.trim();
  const cleanId = commentId.trim();
  if (!cleanCouncil || !cleanId) return false;
  const db = getChatsDb();
  const res = db
    .prepare('DELETE FROM report_comments WHERE council_id = ? AND id = ?')
    .run(cleanCouncil, cleanId);
  return Number(res.changes ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// WS8: Backup Runs & Sync Targets (chats.db v8)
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

interface BackupRunRow {
  id: string;
  kind: BackupRunKind;
  archive_path: string;
  encrypted: number;
  includes_keys: number;
  size_bytes: number;
  sha256: string;
  status: BackupRunStatus;
  manifest_json: string;
  error_message: string | null;
  created_at: string;
}

interface SyncTargetRow {
  id: string;
  council_id: string | null;
  provider: SyncTargetProvider;
  target_path: string;
  config_json: string;
  last_synced_at: string | null;
  last_status: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function mapBackupRunRow(row: BackupRunRow): BackupRunRecord {
  let manifest: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.manifest_json || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      manifest = parsed as Record<string, unknown>;
    }
  } catch {
    manifest = {};
  }
  return {
    id: row.id,
    kind: row.kind,
    archivePath: row.archive_path,
    encrypted: Boolean(row.encrypted),
    includesKeys: Boolean(row.includes_keys),
    sizeBytes: Number(row.size_bytes ?? 0),
    sha256: row.sha256,
    status: row.status,
    manifest,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  };
}

function mapSyncTargetRow(row: SyncTargetRow): SyncTargetRecord {
  let config: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.config_json || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      config = parsed as Record<string, unknown>;
    }
  } catch {
    config = {};
  }
  return {
    id: row.id,
    councilId: row.council_id,
    provider: row.provider,
    targetPath: row.target_path,
    config,
    lastSyncedAt: row.last_synced_at,
    lastStatus: row.last_status,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function insertBackupRun(params: {
  id?: string;
  kind: BackupRunKind;
  archivePath: string;
  encrypted?: boolean;
  includesKeys?: boolean;
  sizeBytes?: number;
  sha256?: string;
  status: BackupRunStatus;
  manifest?: Record<string, unknown>;
  errorMessage?: string | null;
  createdAt?: string;
}): BackupRunRecord {
  const db = getChatsDb();
  const id = params.id ?? `bkp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = params.createdAt ?? new Date().toISOString();
  const manifestJson = JSON.stringify(params.manifest ?? {});
  const sizeBytes = Math.max(0, Math.round(params.sizeBytes ?? 0));
  const sha256 = params.sha256 ?? '';

  db.prepare(
    `INSERT INTO backup_runs (
      id, kind, archive_path, encrypted, includes_keys, size_bytes,
      sha256, status, manifest_json, error_message, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.kind,
    params.archivePath,
    params.encrypted ? 1 : 0,
    params.includesKeys ? 1 : 0,
    sizeBytes,
    sha256,
    params.status,
    manifestJson,
    params.errorMessage ?? null,
    createdAt,
  );

  return {
    id,
    kind: params.kind,
    archivePath: params.archivePath,
    encrypted: Boolean(params.encrypted),
    includesKeys: Boolean(params.includesKeys),
    sizeBytes,
    sha256,
    status: params.status,
    manifest: params.manifest ?? {},
    errorMessage: params.errorMessage ?? null,
    createdAt,
  };
}

export function updateBackupRunStatus(
  id: string,
  status: BackupRunStatus,
  errorMessage?: string | null,
): BackupRunRecord | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const db = getChatsDb();
  const existing = db
    .prepare('SELECT * FROM backup_runs WHERE id = ?')
    .get(cleanId) as unknown as BackupRunRow | undefined;
  if (!existing) return null;
  const nextErr = errorMessage === undefined ? existing.error_message : errorMessage;
  db.prepare('UPDATE backup_runs SET status = ?, error_message = ? WHERE id = ?').run(
    status,
    nextErr,
    cleanId,
  );
  const updated = db
    .prepare('SELECT * FROM backup_runs WHERE id = ?')
    .get(cleanId) as unknown as BackupRunRow;
  return mapBackupRunRow(updated);
}

export function getBackupRunById(id: string): BackupRunRecord | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM backup_runs WHERE id = ?')
    .get(cleanId) as unknown as BackupRunRow | undefined;
  return row ? mapBackupRunRow(row) : null;
}

export function listBackupRuns(options: { kind?: BackupRunKind; limit?: number } = {}): BackupRunRecord[] {
  const db = getChatsDb();
  const limit = Math.max(1, Math.min(500, Math.round(options.limit ?? 100)));
  const rows = options.kind
    ? (db
        .prepare('SELECT * FROM backup_runs WHERE kind = ? ORDER BY created_at DESC LIMIT ?')
        .all(options.kind, limit) as unknown as BackupRunRow[])
    : (db
        .prepare('SELECT * FROM backup_runs ORDER BY created_at DESC LIMIT ?')
        .all(limit) as unknown as BackupRunRow[]);
  return rows.map(mapBackupRunRow);
}

export function deleteBackupRun(id: string): boolean {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const db = getChatsDb();
  const res = db.prepare('DELETE FROM backup_runs WHERE id = ?').run(cleanId);
  return Number(res.changes ?? 0) > 0;
}

export function upsertSyncTarget(params: {
  id?: string;
  councilId?: string | null;
  provider: SyncTargetProvider;
  targetPath: string;
  config?: Record<string, unknown>;
  lastSyncedAt?: string | null;
  lastStatus?: string | null;
  lastError?: string | null;
}): SyncTargetRecord {
  const db = getChatsDb();
  const now = new Date().toISOString();
  const normalizedPath = params.targetPath.trim();
  const deterministicId =
    params.id?.trim() ||
    `sync-${params.provider}-${crypto
      .createHash('sha256')
      .update(`${params.provider}|${params.councilId ?? ''}|${normalizedPath.toLowerCase()}`)
      .digest('hex')
      .slice(0, 12)}`;
  const existing = db
    .prepare('SELECT * FROM sync_targets WHERE id = ?')
    .get(deterministicId) as unknown as SyncTargetRow | undefined;

  if (existing) {
    const nextConfigJson =
      params.config !== undefined ? JSON.stringify(params.config) : existing.config_json;
    const nextLastSyncedAt =
      params.lastSyncedAt !== undefined ? params.lastSyncedAt : existing.last_synced_at;
    const nextLastStatus =
      params.lastStatus !== undefined ? params.lastStatus : existing.last_status;
    const nextLastError =
      params.lastError !== undefined ? params.lastError : existing.last_error;
    db.prepare(
      `UPDATE sync_targets
       SET council_id = ?, target_path = ?, config_json = ?,
           last_synced_at = ?, last_status = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      params.councilId === undefined ? existing.council_id : params.councilId,
      normalizedPath,
      nextConfigJson,
      nextLastSyncedAt,
      nextLastStatus,
      nextLastError,
      now,
      deterministicId,
    );
  } else {
    db.prepare(
      `INSERT INTO sync_targets (
        id, council_id, provider, target_path, config_json,
        last_synced_at, last_status, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      deterministicId,
      params.councilId ?? null,
      params.provider,
      normalizedPath,
      JSON.stringify(params.config ?? {}),
      params.lastSyncedAt ?? null,
      params.lastStatus ?? null,
      params.lastError ?? null,
      now,
      now,
    );
  }

  const row = db
    .prepare('SELECT * FROM sync_targets WHERE id = ?')
    .get(deterministicId) as unknown as SyncTargetRow;
  return mapSyncTargetRow(row);
}

export function getSyncTargetById(id: string): SyncTargetRecord | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const db = getChatsDb();
  const row = db
    .prepare('SELECT * FROM sync_targets WHERE id = ?')
    .get(cleanId) as unknown as SyncTargetRow | undefined;
  return row ? mapSyncTargetRow(row) : null;
}

export function listSyncTargets(options: { provider?: SyncTargetProvider; councilId?: string } = {}): SyncTargetRecord[] {
  const db = getChatsDb();
  if (options.provider && options.councilId) {
    const rows = db
      .prepare(
        'SELECT * FROM sync_targets WHERE provider = ? AND council_id = ? ORDER BY updated_at DESC',
      )
      .all(options.provider, options.councilId) as unknown as SyncTargetRow[];
    return rows.map(mapSyncTargetRow);
  }
  if (options.provider) {
    const rows = db
      .prepare('SELECT * FROM sync_targets WHERE provider = ? ORDER BY updated_at DESC')
      .all(options.provider) as unknown as SyncTargetRow[];
    return rows.map(mapSyncTargetRow);
  }
  if (options.councilId) {
    const rows = db
      .prepare('SELECT * FROM sync_targets WHERE council_id = ? ORDER BY updated_at DESC')
      .all(options.councilId) as unknown as SyncTargetRow[];
    return rows.map(mapSyncTargetRow);
  }
  const rows = db
    .prepare('SELECT * FROM sync_targets ORDER BY updated_at DESC')
    .all() as unknown as SyncTargetRow[];
  return rows.map(mapSyncTargetRow);
}

export function deleteSyncTarget(id: string): boolean {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const db = getChatsDb();
  const res = db.prepare('DELETE FROM sync_targets WHERE id = ?').run(cleanId);
  return Number(res.changes ?? 0) > 0;
}
