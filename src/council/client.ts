import {
  appendAuthTokenToUrl,
  buildAuthHeaders,
  getCouncilApiToken,
  setCouncilApiToken,
  withAuthFetchInit,
} from './apiAuth';
import type {
  AirGapStatus,
  ApiKeyProviderId,
  BackupListResponse,
  BackupRestoreReceipt,
  BackupRunRecord,
  BackupScheduleConfig,
  BackupVerifyResponse,
  BoardMessage,
  ProjectBundleImportResponse,
  SyncTargetRecord,
  CitationCheck,
  CitationGraphPayload,
  ClaimContradictionsResponse,
  ClaimReviewDecision,
  ClaimReviewRecord,
  CopilotAssistRequest,
  CopilotAssistResult,
  CostEstimateResult,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  CreatePluginPayload,
  CslStyleId,
  CustomPiiPattern,
  CustomStormPersona,
  DataInventoryReport,
  EpistemicTier,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  ExtractionMatrixColumn,
  FinalReportDocument,
  HealthResponse,
  KeyTestResult,
  LibraryCollection,
  LibraryDocumentMetadata,
  LibraryPassage,
  LlmProviderId,
  LlmProviderStatus,
  LoadedFolderPluginSummary,
  McpServerStatusResponse,
  MemberRole,
  ModelCatalogEntry,
  ModelCatalogMeta,
  NarratorView,
  PdfBbox,
  PiiAuditEventRecord,
  PiiMode,
  PiiScanResult,
  PluginsSnapshotResponse,
  PrismaCounts,
  PrismaDecision,
  PrismaScreeningRecord,
  PrismaScreeningState,
  PrivacySettings,
  PrivacySettingsResponse,
  ProjectWipePreview,
  ProviderHealthReport,
  ProviderKeySummary,
  ProviderProbeResult,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ReasoningOverrideMode,
  ReliabilitySettings,
  CouncilProtocolResponse,
  ProtocolRunDiff,
  ProtocolRunRecord,
  ReportCommentKind,
  ReportCommentRecord,
  ReportCommentsCounts,
  ReportCommentsResponse,
  ReportCommentStatus,
  ResearchProtocolDateWindow,
  ResearchProtocolRecord,
  ResearchProtocolSettings,
  ReportProvenanceResponse,
  ReportRevisionSnapshot,
  RevisionCompareResult,
  RerunnableStage,
  ResearchAlertHitRecord,
  ResearchAlertRecord,
  ResearchAlertsSnapshotResponse,
  ResearchMode,
  ResearchProviderStatus,
  RoutingPresetId,
  RoutingSettings,
  RunSummaryRecord,
  RunTimelineResponse,
  SearchQueryResult,
  SessionUsageSummary,
  SnowballToPrismaResponse,
  StormBlindSpot,
  StormCritiquePatchProposal,
  StormRoundtableData,
  StructuredLogLevel,
  SystemDiagnosticsResponse,
  PruneFeatureCacheResponse,
  ThinkingLevelOption,
  FeatureCacheStatsSnapshot,
  ProjectChapterRecord,
  ProjectKind,
  ProjectMetadata,
  ProjectWithChaptersRecord,
  UnifiedCacheTelemetry,
  WipeProjectReport,
} from './types';
import type {
  NoveltyAnalysisRecord,
  NoveltyAnalyzeRequest,
  NoveltyErrorEvent,
  NoveltyInsertWordingRequest,
  NoveltyProgressEvent,
  NoveltyReport,
} from './noveltyTypes';
import type {
  DraftAuditDetail,
  DraftAuditDropMatchBatchResponse,
  DraftAuditExportFormat,
  DraftAuditItem,
  DraftAuditPreflightRequest,
  DraftAuditPreflightStreamEvent,
  DraftAuditRecord,
  DraftAuditSourceRecord,
  DraftAuditSourceSummary,
  DraftAuditStreamEvent,
  DraftAuditSummaryCounts,
  StartDraftAuditJsonRequest,
  UpdateDraftAuditItemRequest,
} from './draftAuditTypes';
import type {
  DetectedConflictClaim,
  DisagreementAnalysis,
  DisagreementAnalysisRecord,
  DisagreementAnalyzeRequest,
  DisagreementErrorEvent,
  DisagreementInsertDiscussionRequest,
  DisagreementProgressEvent,
  DisagreementStudyPatchRequest,
} from './disagreementTypes';
import type {
  ExtractTermRequest,
  ExtractTermResponse,
  ListTermsResponse,
  ScanDraftRequest,
  ScanDraftResponse,
  UpdateCanonicalTermRequest,
  UpdateCanonicalTermResponse,
} from './termDriftTypes';
import type {
  CreateLibraryNoteRequest,
  LibraryNoteRecord,
  LibraryNoteTag,
  QuoteGuardIndexStats,
  QuoteGuardReindexRequest,
  QuoteGuardReindexResult,
  QuoteGuardScanRequest,
  QuoteGuardScanResult,
  UpdateLibraryNoteRequest,
} from './quoteGuardTypes';
import type {
  CoherenceAnalyzeRequest,
  CoherenceErrorEvent,
  CoherenceIssue,
  CoherenceIssueUpdateRequest,
  CoherenceLatestResponse,
  CoherenceProgressEvent,
  CoherenceRunRecord,
} from './coherenceTypes';
import type {
  ApplyAcceptedEditsResponse,
  ResponseLetterMarkdownResponse,
  ResponseLetterRequest,
  RoundTripImportResponse,
  RoundTripListResponse,
  UpdateRoundTripItemRequest,
  UpdateRoundTripItemResponse,
} from './roundTripTypes';
import type {
  DisclosureTemplateId,
  WritingOrigin,
  WritingRecordBatchResponse,
  WritingRecordEventInput,
  WritingRecordExportFormat,
  WritingRecordSummaryResponse,
  WritingRecordTimelineResponse,
} from './writingRecordTypes';
import type {
  MetaAnalysisGetResponse,
  MetaAnalysisSeedResponse,
  MetaEffectMetric,
  MetaModelMode,
  MetaRawInputs,
  MetaStudyMutationResponse,
} from './metaAnalysisTypes';

export type { LibraryCollection, LibraryDocumentMetadata, LibraryPassage, PdfBbox, SessionUsageSummary };

export interface ProvidersSnapshotResponse {
  providers: ResearchProviderStatus[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta;
}

export interface LibraryDocument {
  id: string;
  title: string;
  filename: string;
  mimeType?: string;
  pageCount?: number;
  wordCount?: number;
  chunkCount?: number;
  sizeBytes?: number;
  tags: string[];
  readingStatus?: import('./types').LibraryReadingStatus;
  collectionIds: string[];
  linkedCouncilIds: string[];
  doi?: string;
  arxivId?: string;
  pmid?: string;
  sourceUrl?: string;
  authors?: string[] | string;
  venue?: string;
  year?: number | string;
  executiveSummary?: string;
  keyPoints?: string[];
  addedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  hasFile?: boolean;
  kind?: string;
}

export type LibraryReadingStatusCounts = Record<import('./types').LibraryReadingStatus, number>;

export interface LibrarySnapshot {
  documents: LibraryDocument[];
  collections: LibraryCollection[];
  tags: string[];
  readingStatusCounts?: LibraryReadingStatusCounts;
}

export interface LibraryDuplicateCandidate
  extends Omit<
    LibraryDocument,
    | 'authors'
    | 'year'
    | 'venue'
    | 'doi'
    | 'arxivId'
    | 'pmid'
    | 'sourceUrl'
    | 'executiveSummary'
    | 'readingStatus'
    | 'hasFile'
    | 'pageCount'
    | 'wordCount'
    | 'createdAt'
    | 'updatedAt'
  > {
  sha256: string;
  authors: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  sourceUrl?: string | null;
  executiveSummary?: string | null;
  readingStatus: import('./types').LibraryReadingStatus;
  hasFile: boolean;
  pageCount: number;
  wordCount: number;
  annotationCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface LibrarySuggestedMergedMetadata {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
  sourceUrl: string | null;
  executiveSummary: string;
  readingStatus: import('./types').LibraryReadingStatus;
  tags: string[];
  collectionIds: string[];
  linkedCouncilIds: string[];
}

export interface LibraryDuplicateCluster {
  clusterId: string;
  matchReason: 'exact_file' | 'exact_doi' | 'exact_identifier' | 'similar_title';
  matchLabel: string;
  confidence: number;
  suggestedPrimaryId: string;
  documents: LibraryDuplicateCandidate[];
  suggestedMerged: LibrarySuggestedMergedMetadata;
}

export interface LibraryDuplicateScanResponse {
  fingerprint: string;
  clusters: LibraryDuplicateCluster[];
  totalDuplicateDocuments: number;
  scannedCount: number;
}

export interface LibraryDocumentMetadataPatch {
  title?: string;
  tags?: string[];
  readingStatus?: import('./types').LibraryReadingStatus;
  collectionIds?: string[];
  authors?: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  sourceUrl?: string | null;
  executiveSummary?: string | null;
  propagateToSessions?: boolean;
}

export interface LibraryMergeResponse {
  ok: true;
  document: LibraryDocument;
  removedIds: string[];
  mergedCount: number;
  transferredAnnotations: number;
  adoptedContentFromId: string | null;
  remappedSessions: number;
  readingStatusCounts?: LibraryReadingStatusCounts;
  tags?: string[];
}

export interface LibraryDocumentDetail extends LibraryDocument {
  pages?: Array<{ pageNumber: number; text: string }>;
  chunks?: Array<{
    id?: string;
    chunkId?: string;
    page?: number;
    pageNumber?: number;
    text: string;
    bbox?: PdfBbox | [number, number, number, number];
    bboxes?: PdfBbox[];
  }>;
}

export interface LibraryImportResult {
  documents: LibraryDocument[];
  errors: Array<{ filename?: string; input?: string; error: string }>;
}

export interface ManuscriptImportMatchedDoc {
  docId: string;
  title: string;
  authors: string[];
  year?: number;
  doi?: string;
  matchReason: 'doi' | 'citation_key' | 'title';
  matchedToken?: string;
}

export interface ManuscriptImportPreviewPayload {
  format: 'docx' | 'md' | 'tex';
  filename: string;
  contentHash: string;
  title: string;
  markdown: string;
  wordCount: number;
  headingCount: number;
  footnoteCount: number;
  tableCount: number;
  mathBlockCount: number;
  citationKeys: string[];
  detectedDois: string[];
  warnings: string[];
  matchedLibraryDocs: ManuscriptImportMatchedDoc[];
}

export interface LibraryHit {
  docId: string;
  docTitle?: string;
  page?: number;
  pageNumber?: number;
  bbox?: PdfBbox | [number, number, number, number];
  bboxes?: PdfBbox[];
  text: string;
  score?: number;
}

export interface LibraryAskResult {
  message: import('./ragCore').VaultAskMessage;
}

export interface OllamaModelsResponse {
  models: Array<{
    id: string;
    name?: string;
    sizeBytes?: number;
    family?: string;
    parameterSize?: string;
  }>;
  reachable: boolean;
  error?: string;
  baseUrl?: string;
}

export interface CouncilUsage extends Omit<Partial<SessionUsageSummary>, 'byAgent'> {
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  totalTokens: number;
  costUsd: number;
  totalCostUsd?: number;
  budgetUsd: number | null;
  budgetCapUsd?: number | null;
  byAgent?: Record<string, { tokens?: number; totalTokens?: number; costUsd: number; calls?: number }>;
}

import type {
  ChatArtifactItem,
  ChatBranchItem,
  CompactionExpandedMessages,
  CompactionResultResponse,
  CompactionSummaryItem,
  ContextBudgetResponse,
  PaginatedBoardMessages,
  PaginatedChatMessages,
  PinnedMemoryItem,
  PinnedMemoryKind,
  RecallResponse,
  RunCheckpointItem,
  RunCheckpointStatus,
} from './longChatTypes';

export interface RequestOptions {
  timeoutMs?: number;
  retries?: number;
  signal?: AbortSignal;
}

const DEFAULT_GET_TIMEOUT_MS = 30_000;
const DEFAULT_MUTATE_TIMEOUT_MS = 60_000;
const RETRYABLE_HTTP_STATUSES = new Set([502, 503, 504]);

export function parseStreamSeqHeader(headers: Headers | null | undefined): number | null {
  if (!headers) return null;
  const raw = headers.get('X-Council-Stream-Seq') ?? headers.get('x-council-stream-seq');
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function attachStreamSeqIfPresent<T>(data: T, headerSeq: number | null): T {
  if (headerSeq === null || !data || typeof data !== 'object' || Array.isArray(data)) {
    return data;
  }
  const rec = data as Record<string, unknown>;
  const existing = rec.streamSeq;
  if (typeof existing !== 'number' || !Number.isSafeInteger(existing) || existing < headerSeq) {
    return { ...rec, streamSeq: headerSeq } as T;
  }
  return data;
}

function createAbortWithTimeout(
  timeoutMs: number,
  callerSignal?: AbortSignal | null,
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

function sleepWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Request aborted'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Request aborted'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function parseStrictJsonResponse(res: Response, path: string): Promise<unknown> {
  const rawText = await res.text();
  if (!rawText.trim()) {
    if (!res.ok) return {};
    throw new Error(`Empty response body from ${path} (${res.status})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    if (!res.ok) {
      throw new Error(`Request failed (${res.status}): ${rawText.slice(0, 180)}`);
    }
    throw new Error(
      `Malformed JSON response from ${path}: ${err instanceof Error ? err.message : 'parse error'}`,
    );
  }
  if (res.ok && (parsed === null || typeof parsed !== 'object')) {
    throw new Error(`Invalid JSON envelope from ${path}: expected object or array.`);
  }
  return parsed;
}

export interface CouncilClientConfig {
  baseUrl?: string;
  apiToken?: string;
  defaultGetTimeoutMs?: number;
  defaultMutateTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class CouncilClient {
  private base: string;
  private apiToken?: string;
  private defaultGetTimeoutMs: number;
  private defaultMutateTimeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(config: CouncilClientConfig = {}) {
    this.base = config.baseUrl ?? '';
    this.apiToken = config.apiToken?.trim() || undefined;
    this.defaultGetTimeoutMs = config.defaultGetTimeoutMs ?? DEFAULT_GET_TIMEOUT_MS;
    this.defaultMutateTimeoutMs = config.defaultMutateTimeoutMs ?? DEFAULT_MUTATE_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  setApiToken(token: string | null, options?: { persist?: boolean }): void {
    this.apiToken = token?.trim() || undefined;
    setCouncilApiToken(token, options);
  }

  getApiToken(): string {
    return getCouncilApiToken(this.apiToken);
  }

  private authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return this.fetchImpl(input, withAuthFetchInit(init, this.apiToken));
  }

  private async request<T>(
    path: string,
    init?: RequestInit & { timeoutMs?: number; retries?: number },
  ): Promise<T> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const isIdempotentGet = method === 'GET' || method === 'HEAD';
    const timeoutMs =
      init?.timeoutMs ?? (isIdempotentGet ? this.defaultGetTimeoutMs : this.defaultMutateTimeoutMs);
    const maxRetries = isIdempotentGet ? Math.max(0, Math.min(3, init?.retries ?? 2)) : 0;

    const { timeoutMs: _t, retries: _r, signal: callerSignal, headers, ...restInit } = init ?? {};
    let attempt = 0;

    while (true) {
      const guard = createAbortWithTimeout(timeoutMs, callerSignal);
      try {
        const res = await this.fetchImpl(`${this.base}${path}`, {
          ...restInit,
          method,
          headers: buildAuthHeaders(
            { 'Content-Type': 'application/json', ...(headers ?? {}) },
            this.apiToken,
          ),
          signal: guard.signal,
        });

        if (!res.ok && isIdempotentGet && RETRYABLE_HTTP_STATUSES.has(res.status) && attempt < maxRetries) {
          guard.cleanup();
          attempt += 1;
          const backoffMs = Math.min(2000, 250 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 120);
          await sleepWithAbort(backoffMs, callerSignal);
          continue;
        }

        const headerSeq = parseStreamSeqHeader(res.headers);
        const parsed = await parseStrictJsonResponse(res, path);
        if (!res.ok) {
          const msg =
            parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
              ? (parsed as { error: string }).error
              : `Request failed (${res.status})`;
          throw new Error(msg);
        }
        return attachStreamSeqIfPresent(parsed as T, headerSeq);
      } catch (err) {
        const isAbort = callerSignal?.aborted || (err instanceof Error && err.name === 'AbortError');
        if (guard.didTimeout()) {
          throw new Error(`Request to ${path} timed out after ${Math.round(timeoutMs / 1000)}s.`);
        }
        const canRetryNetwork = isIdempotentGet && !isAbort && attempt < maxRetries && err instanceof TypeError;
        if (canRetryNetwork) {
          guard.cleanup();
          attempt += 1;
          const backoffMs = Math.min(2000, 250 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 120);
          await sleepWithAbort(backoffMs, callerSignal);
          continue;
        }
        throw err;
      } finally {
        guard.cleanup();
      }
    }
  }

  listCouncils(): Promise<{ councils: CouncilSummary[] }> {
    return this.request('/api/councils');
  }

  getCouncil(id: string): Promise<CouncilSession> {
    return this.request(`/api/councils/${encodeURIComponent(id)}`);
  }

  createCouncil(body: {
    title: string;
    researchBrief: string;
    preset?: 'balanced' | 'deep_investigation' | 'rapid_brief';
    providerPolicy?: ProviderRoutingPolicy;
    autoRun?: boolean;
  }): Promise<CouncilSession> {
    return this.request('/api/councils', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteCouncil(id: string): Promise<{ ok: boolean }> {
    return this.request(`/api/councils/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  renameCouncil(
    id: string,
    title: string,
  ): Promise<{ ok?: boolean; id: string; title: string; summary?: CouncilSummary; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  getUsage(id: string): Promise<CouncilUsage> {
    return this.request(`/api/councils/${encodeURIComponent(id)}/usage`);
  }

  setBudget(
    id: string,
    budgetUsd: number | null,
  ): Promise<{ budgetUsd?: number | null; usage?: SessionUsageSummary }> {
    return this.request(`/api/councils/${encodeURIComponent(id)}/budget`, {
      method: 'PUT',
      body: JSON.stringify({ budgetUsd, budgetCapUsd: budgetUsd }),
    });
  }

  getOllamaModels(baseUrl?: string): Promise<OllamaModelsResponse> {
    const q = baseUrl ? `?baseUrl=${encodeURIComponent(baseUrl)}` : '';
    return this.request(`/api/providers/ollama/models${q}`);
  }

  // ── Global library ────────────────────────────────────────────────
  getLibrary(filter?: {
    collectionId?: string;
    tag?: string;
    readingStatus?: import('./types').LibraryReadingStatus;
    q?: string;
  }): Promise<LibrarySnapshot> {
    const params = new URLSearchParams();
    if (filter?.collectionId) params.set('collectionId', filter.collectionId);
    if (filter?.tag) params.set('tag', filter.tag);
    if (filter?.readingStatus) params.set('readingStatus', filter.readingStatus);
    if (filter?.q) params.set('q', filter.q);
    const qs = params.toString();
    return this.request(`/api/library/documents${qs ? `?${qs}` : ''}`);
  }

  getLibraryDocument(docId: string): Promise<LibraryDocumentDetail> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}`);
  }

  getLibraryFileUrl(docId: string): string {
    return `${this.base}/api/library/documents/${encodeURIComponent(docId)}/file`;
  }

  async getLibraryRawText(docId: string): Promise<string | null> {
    try {
      const res = await this.authFetch(this.getLibraryFileUrl(docId));
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  }

  async uploadLibraryFiles(
    files: File[],
    opts?: { councilId?: string; collectionId?: string; timeoutMs?: number },
  ): Promise<LibraryImportResult> {
    const form = new FormData();
    if (opts?.councilId) form.append('councilId', opts.councilId);
    if (opts?.collectionId) form.append('collectionId', opts.collectionId);
    for (const file of files) form.append('files', file);
    const guard = createAbortWithTimeout(opts?.timeoutMs ?? this.defaultMutateTimeoutMs);
    try {
      const res = await this.authFetch(`${this.base}/api/library/upload`, {
        method: 'POST',
        body: form,
        signal: guard.signal,
      });
      const parsed = await parseStrictJsonResponse(res, '/api/library/upload');
      if (!res.ok) {
        const msg =
          parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
            ? (parsed as { error: string }).error
            : `Upload failed (${res.status})`;
        throw new Error(msg);
      }
      return parsed as LibraryImportResult;
    } catch (err) {
      if (guard.didTimeout()) {
        throw new Error('Library upload timed out. Try smaller files or fewer files per batch.');
      }
      throw err;
    } finally {
      guard.cleanup();
    }
  }

  updateLibraryDocument(
    docId: string,
    patch: LibraryDocumentMetadataPatch,
  ): Promise<{
    document: LibraryDocument;
    readingStatusCounts?: LibraryReadingStatusCounts;
    syncedSessions?: number;
  }> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  batchUpdateLibraryDocuments(payload: {
    ids: string[];
    readingStatus?: import('./types').LibraryReadingStatus;
    addTags?: string[];
    removeTags?: string[];
  }): Promise<{
    ok: true;
    documents: LibraryDocument[];
    updatedCount: number;
    readingStatusCounts?: LibraryReadingStatusCounts;
    tags?: string[];
  }> {
    return this.request('/api/library/documents/batch-update', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  scanLibraryDuplicates(opts?: { refresh?: boolean; signal?: AbortSignal }): Promise<LibraryDuplicateScanResponse> {
    const qs = opts?.refresh ? '?refresh=1' : '';
    return this.request(`/api/library/duplicates${qs}`, { signal: opts?.signal });
  }

  mergeLibraryDuplicates(payload: {
    primaryId: string;
    duplicateIds: string[];
    resolved?: {
      title?: string;
      authors?: string[];
      year?: number | null;
      venue?: string | null;
      doi?: string | null;
      arxivId?: string | null;
      pmid?: string | null;
      sourceUrl?: string | null;
      executiveSummary?: string;
      readingStatus?: import('./types').LibraryReadingStatus;
      tags?: string[];
      collectionIds?: string[];
    };
  }): Promise<LibraryMergeResponse> {
    return this.request('/api/library/duplicates/merge', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  deleteLibraryDocument(docId: string): Promise<{ ok: boolean }> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}`, {
      method: 'DELETE',
    });
  }

  batchDeleteLibraryDocuments(ids: string[]): Promise<{ ok: boolean; deleted?: number }> {
    return this.request('/api/library/documents/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  }

  linkLibraryDocument(
    docId: string,
    councilId: string,
    linked: boolean,
  ): Promise<{ document: LibraryDocument }> {
    return this.request(`/api/library/documents/${encodeURIComponent(docId)}/link`, {
      method: 'POST',
      body: JSON.stringify({ councilId, linked }),
    });
  }

  createLibraryCollection(name: string): Promise<{ collection: LibraryCollection }> {
    return this.request('/api/library/collections', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  renameLibraryCollection(id: string, name: string): Promise<{ collection: LibraryCollection }> {
    return this.request(`/api/library/collections/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
  }

  deleteLibraryCollection(id: string): Promise<{ ok: boolean }> {
    return this.request(`/api/library/collections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  searchLibrary(body: {
    query: string;
    topK?: number;
    scopedDocIds?: string[];
    councilId?: string;
  }): Promise<{ query: string; hits: LibraryHit[] }> {
    return this.request('/api/library/search', { method: 'POST', body: JSON.stringify(body) });
  }

  askLibrary(body: {
    question: string;
    scopedDocIds?: string[];
    councilId?: string;
    topK?: number;
  }): Promise<LibraryAskResult> {
    return this.request('/api/library/ask', { method: 'POST', body: JSON.stringify(body) });
  }

  importIdentifiers(body: {
    text: string;
    councilId?: string;
    collectionId?: string;
  }): Promise<LibraryImportResult> {
    return this.request('/api/import/identifiers', { method: 'POST', body: JSON.stringify(body) });
  }

  importReferences(body: {
    content: string;
    format: 'bibtex' | 'ris';
    councilId?: string;
    collectionId?: string;
  }): Promise<LibraryImportResult> {
    return this.request('/api/import/references', { method: 'POST', body: JSON.stringify(body) });
  }

  importZotero(body: {
    mode: 'local' | 'web';
    sqlitePath?: string;
    userId?: string;
    apiKey?: string;
    collectionId?: string;
    councilId?: string;
  }): Promise<LibraryImportResult> {
    return this.request('/api/import/zotero', { method: 'POST', body: JSON.stringify(body) });
  }

  postMessage(
    councilId: string,
    body: { text: string; channel?: string; asAuthor?: string },
  ): Promise<BoardMessage & { streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  relayFeedback(
    councilId: string,
    body: { feedback: string; isDefault?: boolean },
  ): Promise<{ message: BoardMessage; view?: NarratorView; prefs: string[]; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/feedback`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  spawnPiece(
    councilId: string,
    body: {
      name: string;
      role: MemberRole;
      title?: string;
      brief: string;
      model?: string;
      channels?: string[];
      ownedSections?: string[];
      fork?: string;
      n?: number;
    },
  ): Promise<{ pieces: CouncilMember[]; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/pieces`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  killPiece(
    councilId: string,
    name: string,
  ): Promise<{ killed: CouncilMember[]; streamSeq?: number }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pieces/${encodeURIComponent(name)}/kill`,
      { method: 'POST' },
    );
  }

  switchPieceModel(
    councilId: string,
    name: string,
    model: string,
  ): Promise<{ piece: CouncilMember; streamSeq?: number }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pieces/${encodeURIComponent(name)}/model`,
      { method: 'POST', body: JSON.stringify({ model }) },
    );
  }

  runPieceTurn(councilId: string, name: string): Promise<{ ok: boolean }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pieces/${encodeURIComponent(name)}/run`,
      { method: 'POST' },
    );
  }

  manageChannel(
    councilId: string,
    body: {
      op: 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive';
      channel?: string;
      topic?: string;
      name?: string;
    },
  ): Promise<{ ok: boolean; result?: unknown; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/channels`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  runMonitorTick(councilId: string): Promise<{
    decision: { action: string; reason: string; target?: string };
    alertPost?: BoardMessage;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/monitor/tick`, {
      method: 'POST',
    });
  }

  getProviders(refresh = false): Promise<ProvidersSnapshotResponse> {
    return this.request(`/api/providers${refresh ? '?refresh=1' : ''}`);
  }

  saveProviderKey(
    providerId: ApiKeyProviderId,
    body: {
      apiKey?: string;
      baseUrl?: string;
      customBaseUrl?: string;
      rpmLimit?: number;
      concurrencyLimit?: number;
    },
  ): Promise<{ key: ProviderKeySummary } & ProvidersSnapshotResponse> {
    const resolvedBaseUrl = body.baseUrl ?? body.customBaseUrl;
    const path = resolvedBaseUrl
      ? `/api/providers/${encodeURIComponent(providerId)}/config`
      : `/api/keys/${encodeURIComponent(providerId)}`;
    return this.request(path, {
      method: 'PUT',
      body: JSON.stringify({
        ...body,
        ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      }),
    });
  }

  testCustomProvider(body: {
    baseUrl: string;
    apiKey?: string;
    model?: string;
  }): Promise<{ ok: boolean; latencyMs: number; models: string[]; message: string }> {
    return this.request('/api/providers/custom/test', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteProviderKey(
    providerId: ApiKeyProviderId,
  ): Promise<{ ok: boolean } & ProvidersSnapshotResponse> {
    return this.request(`/api/keys/${encodeURIComponent(providerId)}`, {
      method: 'DELETE',
    });
  }

  testProviderKey(
    providerId: ApiKeyProviderId,
    body?: { apiKey?: string },
  ): Promise<KeyTestResult> {
    return this.request(`/api/keys/${encodeURIComponent(providerId)}/test`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  updateModelReasoningOverride(body: {
    modelId: string;
    mode: ReasoningOverrideMode;
    levels?: string[];
  }): Promise<{
    models: ModelCatalogEntry[];
    catalogMeta: ModelCatalogMeta;
  }> {
    return this.request('/api/models/reasoning-override', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  updateProviderLimits(
    providerId: ApiKeyProviderId,
    body: { rpmLimit?: number; concurrencyLimit?: number },
  ): Promise<ProvidersSnapshotResponse> {
    return this.request(`/api/providers/${encodeURIComponent(providerId)}/limits`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  getProvidersHealth(): Promise<ProviderHealthReport> {
    return this.request('/api/providers/health');
  }

  probeProvidersHealth(providerIds?: LlmProviderId[]): Promise<{
    results: ProviderProbeResult[];
    report: ProviderHealthReport;
  }> {
    return this.request('/api/providers/health/probe', {
      method: 'POST',
      body: JSON.stringify(providerIds ? { providerIds } : {}),
      timeoutMs: 45_000,
    });
  }

  getReliabilitySettings(): Promise<{ settings: ReliabilitySettings }> {
    return this.request('/api/settings/reliability');
  }

  updateReliabilitySettings(
    patch: Partial<ReliabilitySettings>,
  ): Promise<{ settings: ReliabilitySettings; report: ProviderHealthReport }> {
    return this.request('/api/settings/reliability', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  getRoutingSettings(): Promise<{
    settings: RoutingSettings;
    presets: Array<{ id: RoutingPresetId; label: string; tagline: string; description: string }>;
  }> {
    return this.request('/api/settings/routing');
  }

  updateRoutingSettings(
    patch: Partial<Omit<RoutingSettings, 'taskOverrides'>> & {
      taskOverrides?: Record<string, string | null | undefined>;
    },
  ): Promise<{
    settings: RoutingSettings;
    presets: Array<{ id: RoutingPresetId; label: string; tagline: string; description: string }>;
  }> {
    return this.request('/api/settings/routing', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  estimateRunCost(input: {
    prompt: string;
    councilId?: string;
    preset?: RoutingPresetId;
    researchMode?: ResearchMode;
    model?: string;
    corpusTokens?: number;
    corpusDocCount?: number;
    budgetCapUsd?: number | null;
    currentSpendUsd?: number;
  }): Promise<CostEstimateResult> {
    return this.request('/api/councils/estimate-cost', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  setCouncilRoutingPreset(
    councilId: string,
    preset: RoutingPresetId | null,
  ): Promise<{
    ok: boolean;
    routingPreset: RoutingPresetId | null;
    streamSeq?: number;
    session?: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/routing-preset`, {
      method: 'POST',
      body: JSON.stringify({ preset }),
    });
  }

  performBudgetAction(
    councilId: string,
    payload: {
      action: 'downgrade_fast' | 'raise_cap' | 'stop';
      newCapUsd?: number | null;
      raiseByPct?: number;
    },
  ): Promise<{
    ok: boolean;
    action: 'downgrade_fast' | 'raise_cap' | 'stop';
    message: string;
    routingPreset: RoutingPresetId | null;
    usage: CouncilUsage;
    streamSeq?: number;
    session?: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/budget-action`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  getCacheStats(councilId?: string): Promise<
    UnifiedCacheTelemetry & {
      totals: {
        hits: number;
        l1Hits: number;
        l2Hits: number;
        misses: number;
        coalesced: number;
        entries: number;
        diskEntries: number;
        bytesUsed: number;
        diskBytes: number;
        hitRate: number;
      };
      savings: {
        aggregate: {
          exactResponseHits: number;
          singleflightCoalesced: number;
          providerPrefixHits: number;
          savedPromptTokens: number;
          savedCompletionTokens: number;
          providerCachedTokens: number;
          estimatedSavedUsd: number;
        };
      };
    }
  > {
    const qs = councilId ? `?councilId=${encodeURIComponent(councilId)}` : '';
    return this.request(`/api/cache/stats${qs}`);
  }

  clearCache(namespace?: string): Promise<{ ok: boolean; cleared: string[] }> {
    return this.request('/api/cache/clear', {
      method: 'POST',
      body: JSON.stringify(namespace ? { namespace } : {}),
    });
  }

  updateVisibleModels(visibleModelIds: string[]): Promise<{
    models: ModelCatalogEntry[];
    catalogMeta: ModelCatalogMeta;
  }> {
    return this.request('/api/models/preferences', {
      method: 'PUT',
      body: JSON.stringify({ visibleModelIds }),
    });
  }

  updateProviderPolicy(
    councilId: string,
    policy: ProviderRoutingPolicy,
  ): Promise<{ providerPolicy: ProviderRoutingPolicy; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/provider-policy`, {
      method: 'PUT',
      body: JSON.stringify(policy),
    });
  }

  testProviderSearch(body: {
    query: string;
    provider: ProviderRoutingMode;
    maxResults?: number;
  }): Promise<SearchQueryResult> {
    return this.request('/api/providers/test', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  startChatResearch(body: {
    prompt: string;
    model?: string;
    thinkingLevel?: ThinkingLevelOption;
    providerMode?: ProviderRoutingMode;
    researchMode?: ResearchMode;
    scopedDocIds?: string[];
  }): Promise<CouncilSession> {
    return this.request('/api/chat/research', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  continueChat(
    councilId: string,
    body: {
      prompt: string;
      model?: string;
      thinkingLevel?: ThinkingLevelOption;
      providerMode?: ProviderRoutingMode;
      researchMode?: ResearchMode;
      scopedDocIds?: string[];
    },
  ): Promise<CouncilSession> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/chat`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  stopChatResearch(councilId: string): Promise<CouncilSession> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/stop`, {
      method: 'POST',
    });
  }

  editChatMessage(
    councilId: string,
    messageId: string,
    body: {
      prompt: string;
      model?: string;
      thinkingLevel?: ThinkingLevelOption;
      providerMode?: ProviderRoutingMode;
      researchMode?: ResearchMode;
      chatMode?: 'auto' | 'chat' | 'edit_report' | 'research';
    },
  ): Promise<CouncilSession> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/chat/${encodeURIComponent(messageId)}/edit`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  retryChatMessage(
    councilId: string,
    messageId: string,
    body?: {
      model?: string;
      thinkingLevel?: ThinkingLevelOption;
      providerMode?: ProviderRoutingMode;
      researchMode?: ResearchMode;
      chatMode?: 'auto' | 'chat' | 'edit_report' | 'research';
    },
  ): Promise<CouncilSession> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/chat/${encodeURIComponent(messageId)}/retry`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    );
  }

  saveReport(
    councilId: string,
    body: { markdown: string; title?: string },
  ): Promise<{ report: FinalReportDocument; title: string; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/report`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  updateModelSettings(
    councilId: string,
    body: { model: string; thinkingLevel: ThinkingLevelOption },
  ): Promise<{ defaultModel: string; defaultThinkingLevel: ThinkingLevelOption; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/settings`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  getExportUrl(councilId: string, format: 'md' | 'bib' | 'tex' | 'csv' = 'md'): string {
    const query = format === 'md' ? '' : `?format=${encodeURIComponent(format)}`;
    return `${this.base}/api/councils/${encodeURIComponent(councilId)}/export${query}`;
  }

  getPublicationExportUrl(
    councilId: string,
    kind:
      | 'docx'
      | 'typst'
      | 'tex'
      | 'md'
      | 'bib'
      | 'ris'
      | 'csl-json'
      | 'proof-html'
      | 'proof-json'
      | 'share-html'
      | 'councilpack',
    style: CslStyleId = 'apa',
  ): string {
    const id = encodeURIComponent(councilId);
    const s = encodeURIComponent(style);
    switch (kind) {
      case 'docx':
        return `${this.base}/api/councils/${id}/export/docx?style=${s}`;
      case 'typst':
        return `${this.base}/api/councils/${id}/export/typst?style=${s}`;
      case 'ris':
        return `${this.base}/api/councils/${id}/export/ris`;
      case 'csl-json':
        return `${this.base}/api/councils/${id}/export/csl-json`;
      case 'proof-html':
        return `${this.base}/api/councils/${id}/export/proof-bundle?format=html&style=${s}`;
      case 'proof-json':
        return `${this.base}/api/councils/${id}/export/proof-bundle?format=json&style=${s}`;
      case 'share-html':
        return `${this.base}/api/councils/${id}/export/share-html?style=${s}`;
      case 'councilpack':
        return `${this.base}/api/councils/${id}/export/councilpack?download=1`;
      case 'tex':
      case 'md':
      case 'bib':
        return `${this.base}/api/councils/${id}/export/formatted?format=${encodeURIComponent(kind)}&style=${s}`;
    }
  }

  getShareHtmlUrl(
    councilId: string,
    style: CslStyleId = 'apa',
    opts?: {
      includeReferences?: boolean;
      includeComments?: boolean;
      includeProvenance?: boolean;
      print?: boolean;
    },
  ): string {
    const params = new URLSearchParams({ style });
    if (opts?.includeReferences !== undefined) {
      params.set('includeReferences', opts.includeReferences ? '1' : '0');
    }
    if (opts?.includeComments !== undefined) {
      params.set('includeComments', opts.includeComments ? '1' : '0');
    }
    if (opts?.includeProvenance !== undefined) {
      params.set('includeProvenance', opts.includeProvenance ? '1' : '0');
    }
    if (opts?.print) {
      params.set('print', '1');
    }
    return `${this.base}/api/councils/${encodeURIComponent(councilId)}/export/share-html?${params.toString()}`;
  }

  // ── Phase 2: Epistemic Rigor, Matrix/PRISMA, Closed-Loop STORM, Revisions & Copilot ──

  updateEpistemicSettings(
    councilId: string,
    body: { blockTier4Sources: boolean },
  ): Promise<{ session: CouncilSession }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/epistemic-settings`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  enrichEpistemicMetadata(
    councilId: string,
    body?: { checkRetractions?: boolean; classifyStance?: boolean },
  ): Promise<{
    session: CouncilSession;
    enrichedCount: number;
    retractedCount: number;
    tierBreakdown: Record<EpistemicTier, number>;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/epistemic/enrich`, {
      method: 'POST',
      body: JSON.stringify(body ?? { checkRetractions: true, classifyStance: true }),
    });
  }

  runFullNliAudit(
    councilId: string,
    body?: { model?: string },
  ): Promise<{
    session: CouncilSession;
    checks: CitationCheck[];
    summary: {
      total: number;
      verified: number;
      partiallySupported: number;
      contradicted: number;
      unsupported: number;
      unaudited: number;
    };
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/epistemic/audit`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  updateMatrixCell(
    councilId: string,
    body: {
      evidenceId: string;
      columnId: string;
      value: string;
      quote?: string;
      confidence?: ExtractionMatrixCell['confidence'];
      humanVerified?: boolean;
    },
  ): Promise<{
    ok?: boolean;
    evidenceId?: string;
    columnId?: string;
    cell?: ExtractionMatrixCell | null;
    generatedAt?: string;
    streamSeq?: number;
    session?: CouncilSession;
    matrix?: EvidenceExtractionMatrix;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/cell`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  reextractMatrix(
    councilId: string,
    body: { evidenceId?: string; columnId?: string; model?: string },
  ): Promise<{ session: CouncilSession; matrix: EvidenceExtractionMatrix }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/reextract`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteMatrixColumn(
    councilId: string,
    columnId: string,
  ): Promise<{
    ok?: boolean;
    deletedColumnId?: string;
    columns?: ExtractionMatrixColumn[];
    generatedAt?: string;
    streamSeq?: number;
    session?: CouncilSession;
    matrix?: EvidenceExtractionMatrix;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/matrix/columns/${encodeURIComponent(columnId)}`,
      { method: 'DELETE' },
    );
  }

  reorderMatrixColumns(
    councilId: string,
    columnIds: string[],
  ): Promise<{
    ok?: boolean;
    columns?: ExtractionMatrixColumn[];
    generatedAt?: string;
    streamSeq?: number;
    session?: CouncilSession;
    matrix?: EvidenceExtractionMatrix;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/columns/reorder`, {
      method: 'PATCH',
      body: JSON.stringify({ columnIds }),
    });
  }

  runPrismaScreening(
    councilId: string,
    body: { inclusionCriteria: string; exclusionCriteria: string; model?: string },
  ): Promise<{ session: CouncilSession; prismaScreening: PrismaScreeningState }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/prisma/screen`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updatePrismaDecision(
    councilId: string,
    body: { evidenceId: string; decision: PrismaDecision; reason?: string },
  ): Promise<{
    ok?: boolean;
    evidenceId?: string;
    record?: PrismaScreeningRecord | null;
    counts?: PrismaCounts;
    updatedAt?: string;
    inclusionCriteria?: string;
    exclusionCriteria?: string;
    streamSeq?: number;
    session?: CouncilSession;
    prismaScreening?: PrismaScreeningState;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/prisma/decision`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  saveStormPersonas(
    councilId: string,
    personas: CustomStormPersona[],
  ): Promise<{
    ok?: boolean;
    customStormPersonas: CustomStormPersona[];
    streamSeq?: number;
    session?: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/personas`, {
      method: 'PUT',
      body: JSON.stringify({ personas }),
    });
  }

  dispatchStormScout(
    councilId: string,
    body: { blindSpotId: string; query?: string },
  ): Promise<{
    session: CouncilSession;
    blindSpot: StormBlindSpot;
    newEvidenceIds: string[];
    newEvidence: EvidenceRecord[];
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/dispatch-scout`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  proposeStormPatch(
    councilId: string,
    body: {
      personaName: string;
      critiquePoint: string;
      citedEvidenceIds?: string[];
      model?: string;
    },
  ): Promise<{ proposal: StormCritiquePatchProposal }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/propose-patch`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateStormBlindSpotStatus(
    councilId: string,
    blindSpotId: string,
    status: 'open' | 'resolved' | 'dismissed',
  ): Promise<{
    ok?: boolean;
    blindSpot: StormBlindSpot;
    streamSeq?: number;
    session?: CouncilSession;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/storm/blind-spots/${encodeURIComponent(blindSpotId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  }

  listRevisions(
    councilId: string,
    options?: { includeMarkdown?: boolean; limit?: number },
  ): Promise<{ revisions: Array<Omit<ReportRevisionSnapshot, 'markdown'> & { markdown?: string }> }> {
    const params = new URLSearchParams();
    if (options?.includeMarkdown === false) {
      params.set('includeMarkdown', 'false');
    }
    if (typeof options?.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0) {
      params.set('limit', String(Math.floor(options.limit)));
    }
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/revisions${qs ? `?${qs}` : ''}`,
    );
  }

  getRevision(
    councilId: string,
    revId: string,
  ): Promise<{ snapshot: ReportRevisionSnapshot }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/revisions/${encodeURIComponent(revId)}`,
    );
  }

  createRevisionCheckpoint(
    councilId: string,
    body?: { label?: string; author?: string; summary?: string; markdown?: string },
  ): Promise<{ snapshot: ReportRevisionSnapshot }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/revisions`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  restoreRevision(
    councilId: string,
    revId: string,
  ): Promise<{ session: CouncilSession; snapshot: ReportRevisionSnapshot }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/revisions/${encodeURIComponent(revId)}/restore`,
      { method: 'POST' },
    );
  }

  runCopilotAssist(
    councilId: string,
    body: CopilotAssistRequest,
  ): Promise<{ result: CopilotAssistResult }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/copilot/assist`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  extractMatrix(
    councilId: string,
    columns?: Array<{ id?: string; label: string; description?: string; isCustom?: boolean }>,
  ): Promise<{
    matrix: import('./types').EvidenceExtractionMatrix;
    session: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/extract`, {
      method: 'POST',
      body: JSON.stringify(columns ? { columns } : {}),
    });
  }

  addMatrixColumn(
    councilId: string,
    body: { label: string; description?: string },
  ): Promise<{
    matrix: import('./types').EvidenceExtractionMatrix;
    session: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/matrix/column`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  runStormRoundtable(
    councilId: string,
    body?: { focusPrompt?: string; customPersonas?: CustomStormPersona[] },
    options?: { signal?: AbortSignal },
  ): Promise<{
    roundtable: StormRoundtableData;
    session: CouncilSession;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/storm/run`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      signal: options?.signal,
    });
  }

  getVault(councilId: string): Promise<import('./ragCore').VaultWorkspaceState> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault`);
  }

  getVaultDocument(
    councilId: string,
    docId: string,
  ): Promise<import('./ragCore').VaultDocumentDetail> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/vault/documents/${encodeURIComponent(docId)}`,
    );
  }

  async uploadVaultFiles(
    councilId: string,
    files: File[],
    opts?: { timeoutMs?: number },
  ): Promise<{
    documents: import('./ragCore').VaultDocumentDetail[];
    errors: Array<{ filename: string; error: string }>;
    vault: import('./ragCore').VaultWorkspaceState;
  }> {
    const form = new FormData();
    for (const file of files) {
      form.append('files', file);
    }
    const path = `/api/councils/${encodeURIComponent(councilId)}/vault/upload`;
    const guard = createAbortWithTimeout(opts?.timeoutMs ?? this.defaultMutateTimeoutMs);
    try {
      const res = await this.authFetch(`${this.base}${path}`, {
        method: 'POST',
        body: form,
        signal: guard.signal,
      });
      const parsed = await parseStrictJsonResponse(res, path);
      if (!res.ok) {
        const msg =
          parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
            ? (parsed as { error: string }).error
            : `Upload failed (${res.status})`;
        throw new Error(msg);
      }
      return parsed as {
        documents: import('./ragCore').VaultDocumentDetail[];
        errors: Array<{ filename: string; error: string }>;
        vault: import('./ragCore').VaultWorkspaceState;
      };
    } catch (err) {
      if (guard.didTimeout()) {
        throw new Error('Vault upload timed out. Try smaller files or fewer files per batch.');
      }
      throw err;
    } finally {
      guard.cleanup();
    }
  }

  pasteVaultDocument(
    councilId: string,
    body: { title: string; content: string; format?: 'markdown' | 'csv' | 'json' | 'text' },
  ): Promise<{
    document: import('./ragCore').VaultDocumentDetail;
    vault: import('./ragCore').VaultWorkspaceState;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault/paste`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteVaultDocument(
    councilId: string,
    docId: string,
  ): Promise<{ ok: boolean; vault: import('./ragCore').VaultWorkspaceState }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/vault/documents/${encodeURIComponent(docId)}`,
      { method: 'DELETE' },
    );
  }

  searchVault(
    councilId: string,
    body: { query: string; topK?: number; scopedDocIds?: string[] },
  ): Promise<{
    query: string;
    usedVectorSearch: boolean;
    totalIndexedChunks: number;
    hits: import('./ragCore').VaultSearchHit[];
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault/search`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  askVault(
    councilId: string,
    body: { question: string; scopedDocIds?: string[]; topK?: number },
  ): Promise<{
    message: import('./ragCore').VaultAskMessage;
    vault: import('./ragCore').VaultWorkspaceState;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/vault/ask`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  wakeAllPieces(
    councilId: string,
    body?: { directive?: string },
  ): Promise<{ woken: string[]; session: CouncilSession }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/orchestrate/wake-all`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    );
  }

  runCitationAuditPass(councilId: string): Promise<{
    checkedCount: number;
    verifiedCount: number;
    flaggedCount: number;
    session: CouncilSession;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/orchestrate/audit`,
      { method: 'POST' },
    );
  }

  allocateSubAgentModels(
    councilId: string,
    preferredModel?: string,
  ): Promise<{
    plan: import('./subAgentAllocator').SubAgentAllocationPlan;
    session: CouncilSession;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/orchestrate/allocate-models`,
      {
        method: 'POST',
        body: JSON.stringify(preferredModel ? { preferredModel } : {}),
      },
    );
  }

  // ── Phase 1–3 Long-Chat Pagination, Artifacts, Memory, Compaction & Resume ──

  getMessagesPage(
    councilId: string,
    opts?: { limit?: number; beforeSeq?: number; branchId?: string },
  ): Promise<PaginatedChatMessages> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts?.beforeSeq !== undefined) params.set('beforeSeq', String(opts.beforeSeq));
    if (opts?.branchId) params.set('branchId', opts.branchId);
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/messages${qs ? `?${qs}` : ''}`,
    );
  }

  getBoardPage(
    councilId: string,
    opts?: { limit?: number; beforeSeq?: number; channel?: string },
  ): Promise<PaginatedBoardMessages> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts?.beforeSeq !== undefined) params.set('beforeSeq', String(opts.beforeSeq));
    if (opts?.channel && opts.channel !== '*') params.set('channel', opts.channel);
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/board${qs ? `?${qs}` : ''}`,
    );
  }

  listArtifacts(councilId: string, limit = 100): Promise<{ artifacts: ChatArtifactItem[] }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/artifacts?limit=${encodeURIComponent(String(limit))}`,
    );
  }

  getArtifact(
    councilId: string,
    artifactId: string,
    opts?: { includeContent?: boolean; offsetChars?: number; limitChars?: number },
  ): Promise<{ artifact: ChatArtifactItem }> {
    const params = new URLSearchParams();
    if (opts?.includeContent === false) params.set('includeContent', 'false');
    if (opts?.offsetChars !== undefined) params.set('offsetChars', String(opts.offsetChars));
    if (opts?.limitChars !== undefined) params.set('limitChars', String(opts.limitChars));
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/artifacts/${encodeURIComponent(artifactId)}${qs ? `?${qs}` : ''}`,
    );
  }

  listPinnedMemory(
    councilId: string,
    activeOnly = false,
  ): Promise<{ items: PinnedMemoryItem[]; totalTokens: number }> {
    const qs = activeOnly ? '?activeOnly=true' : '';
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/pinned-memory${qs}`);
  }

  createPinnedMemory(
    councilId: string,
    body: {
      kind: PinnedMemoryKind;
      title: string;
      content: string;
      priority?: number;
      pinnedBy?: string;
      sourceSeqStart?: number | null;
      sourceSeqEnd?: number | null;
      sourceMessageId?: string | null;
      active?: boolean;
    },
  ): Promise<{ item: PinnedMemoryItem; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/pinned-memory`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updatePinnedMemory(
    councilId: string,
    itemId: string,
    patch: {
      kind?: PinnedMemoryKind;
      title?: string;
      content?: string;
      priority?: number;
      active?: boolean;
    },
  ): Promise<{ item: PinnedMemoryItem; streamSeq?: number }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pinned-memory/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  }

  deletePinnedMemory(
    councilId: string,
    itemId: string,
  ): Promise<{ ok: boolean; id: string; streamSeq?: number }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/pinned-memory/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    );
  }

  listCompactions(
    councilId: string,
    opts?: { branchId?: string; scope?: 'chat' | 'board'; includeSuperseded?: boolean },
  ): Promise<{ summaries: CompactionSummaryItem[] }> {
    const params = new URLSearchParams();
    if (opts?.branchId) params.set('branchId', opts.branchId);
    if (opts?.scope) params.set('scope', opts.scope);
    if (opts?.includeSuperseded) params.set('includeSuperseded', 'true');
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/compactions${qs ? `?${qs}` : ''}`,
    );
  }

  getCompactionMessages(
    councilId: string,
    summaryId: string,
  ): Promise<CompactionExpandedMessages> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/compactions/${encodeURIComponent(summaryId)}/messages`,
    );
  }

  compactSession(
    councilId: string,
    body?: {
      model?: string;
      branchId?: string;
      scope?: 'chat' | 'board';
      targetRatio?: number;
      minVerbatimTailTurns?: number;
      summarizerModel?: string;
      force?: boolean;
    },
  ): Promise<CompactionResultResponse> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/compact`, {
      method: 'POST',
      body: JSON.stringify(body ?? { force: true }),
      timeoutMs: 120_000,
    });
  }

  getContextBudget(
    councilId: string,
    opts?: { model?: string; branchId?: string; requestedMaxOutputTokens?: number },
  ): Promise<ContextBudgetResponse> {
    const params = new URLSearchParams();
    if (opts?.model) params.set('model', opts.model);
    if (opts?.branchId) params.set('branchId', opts.branchId);
    if (opts?.requestedMaxOutputTokens !== undefined) {
      params.set('requestedMaxOutputTokens', String(opts.requestedMaxOutputTokens));
    }
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/context-budget${qs ? `?${qs}` : ''}`,
    );
  }

  updateContextBudgetRatio(
    councilId: string,
    tokenBudgetRatio: number,
  ): Promise<{ ok: boolean; tokenBudgetRatio: number; summarizerModel: string | null; streamSeq?: number }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/context-budget`, {
      method: 'PATCH',
      body: JSON.stringify({ tokenBudgetRatio }),
    });
  }

  listBranches(councilId: string): Promise<{ branches: ChatBranchItem[] }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/branches`);
  }

  listCheckpoints(
    councilId: string,
    opts?: { status?: RunCheckpointStatus; limit?: number },
  ): Promise<{ checkpoints: RunCheckpointItem[] }> {
    const params = new URLSearchParams();
    if (opts?.status) params.set('status', opts.status);
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/checkpoints${qs ? `?${qs}` : ''}`,
    );
  }

  resumeRun(
    councilId: string,
    runId: string,
  ): Promise<{ ok: boolean; runId: string; streamSeq: number; session: CouncilSession }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/runs/${encodeURIComponent(runId)}/resume`,
      { method: 'POST', timeoutMs: 90_000 },
    );
  }

  listCouncilRuns(
    councilId: string,
    opts?: { status?: RunCheckpointStatus; kind?: string; limit?: number },
  ): Promise<{ runs: RunSummaryRecord[] }> {
    const params = new URLSearchParams();
    if (opts?.status) params.set('status', opts.status);
    if (opts?.kind) params.set('kind', opts.kind);
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/runs${qs ? `?${qs}` : ''}`,
    );
  }

  getCouncilRunTimeline(
    councilId: string,
    runId: string,
    opts?: { limit?: number },
  ): Promise<RunTimelineResponse> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/runs/${encodeURIComponent(runId)}/timeline${qs ? `?${qs}` : ''}`,
    );
  }

  cancelCouncilRun(
    councilId: string,
    runId: string,
  ): Promise<{ ok: boolean; runId: string; status: string; streamSeq?: number; session: CouncilSession }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST' },
    );
  }

  replayCouncilRun(
    councilId: string,
    runId: string,
  ): Promise<{ ok: boolean; runId: string; replayedFromRunId: string; kind: string; streamSeq?: number; session: CouncilSession }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/runs/${encodeURIComponent(runId)}/replay`,
      { method: 'POST', timeoutMs: 90_000 },
    );
  }

  rerunCouncilRunFromStage(
    councilId: string,
    runId: string,
    stage: RerunnableStage,
  ): Promise<{ ok: boolean; runId: string; rerunFromRunId: string; stage: RerunnableStage; kind: string; streamSeq?: number; session: CouncilSession }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/runs/${encodeURIComponent(runId)}/rerun-from`,
      {
        method: 'POST',
        body: JSON.stringify({ stage }),
        timeoutMs: 90_000,
      },
    );
  }

  getSystemHealth(): Promise<HealthResponse> {
    return this.request('/health');
  }

  getSystemDiagnostics(opts?: {
    logLevel?: StructuredLogLevel | 'all';
    logLimit?: number;
    logSearch?: string;
  }): Promise<SystemDiagnosticsResponse> {
    const params = new URLSearchParams();
    if (opts?.logLevel) params.set('logLevel', opts.logLevel);
    if (opts?.logLimit !== undefined) params.set('logLimit', String(opts.logLimit));
    if (opts?.logSearch) params.set('logSearch', opts.logSearch);
    const qs = params.toString();
    return this.request(`/api/system/diagnostics${qs ? `?${qs}` : ''}`);
  }

  pruneDiagnosticsFeatureCache(opts?: {
    maxBytes?: number;
    clearL1?: boolean;
    feature?: string;
  }): Promise<PruneFeatureCacheResponse> {
    return this.request('/api/system/diagnostics/prune-feature-cache', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    });
  }

  recallChat(
    councilId: string,
    opts: {
      q?: string;
      scope?: 'all' | 'chat' | 'board' | 'artifacts' | 'summaries' | 'ledger';
      limit?: number;
      branchId?: string;
      artifactId?: string;
      offsetChars?: number;
      limitChars?: number;
    },
  ): Promise<RecallResponse> {
    const params = new URLSearchParams();
    if (opts.q) params.set('q', opts.q);
    if (opts.scope) params.set('scope', opts.scope);
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts.branchId) params.set('branchId', opts.branchId);
    if (opts.artifactId) params.set('artifactId', opts.artifactId);
    if (opts.offsetChars !== undefined) params.set('offsetChars', String(opts.offsetChars));
    if (opts.limitChars !== undefined) params.set('limitChars', String(opts.limitChars));
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/recall?${params.toString()}`,
    );
  }

  // ── WS5: Citation Graph, Snowballing & Local Research Alerts ──

  buildCitationGraph(body: {
    councilId?: string;
    seedDois?: string[];
    seedOpenAlexIds?: string[];
    maxSeeds?: number;
    maxHops?: 1 | 2;
    includeRelated?: boolean;
    includeForward?: boolean;
    offlineOnly?: boolean;
  }): Promise<{
    graph: CitationGraphPayload;
    builtAt: string;
    offlineOnly: boolean;
    airGapEnabled: boolean;
    seedsProcessed: number;
    fetchedCount: number;
  }> {
    return this.request('/api/citation-graph/build', {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs: 60_000,
    });
  }

  getCitationGraph(councilId: string): Promise<CitationGraphPayload> {
    return this.request(`/api/citation-graph/${encodeURIComponent(councilId)}`);
  }

  snowballCitationGraph(
    councilId: string,
    body: {
      direction: 'backward' | 'forward' | 'both';
      seedKeys?: string[];
      paperKeys?: string[];
      limit?: number;
      offlineOnly?: boolean;
    },
  ): Promise<SnowballToPrismaResponse> {
    return this.request(`/api/citation-graph/${encodeURIComponent(councilId)}/snowball`, {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs: 45_000,
    });
  }

  listResearchAlerts(councilId?: string): Promise<ResearchAlertsSnapshotResponse> {
    const qs = councilId ? `?councilId=${encodeURIComponent(councilId)}` : '';
    return this.request(`/api/research-alerts${qs}`);
  }

  createResearchAlert(body: {
    councilId?: string | null;
    query: string;
    providerScope?: string[];
    intervalHours?: number;
    enabled?: boolean;
  }): Promise<{ alert: ResearchAlertRecord; airGapEnabled: boolean }> {
    return this.request('/api/research-alerts', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateResearchAlert(
    id: string,
    body: {
      query?: string;
      providerScope?: string[];
      intervalHours?: number;
      enabled?: boolean;
    },
  ): Promise<{ alert: ResearchAlertRecord }> {
    return this.request(`/api/research-alerts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteResearchAlert(id: string): Promise<{ ok: boolean; id: string }> {
    return this.request(`/api/research-alerts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  checkResearchAlert(id: string): Promise<{
    checked: boolean;
    blockedByAirGap: boolean;
    alertId: string;
    newHits: ResearchAlertHitRecord[];
    totalSeen: number;
    checkedAt?: string;
    error?: string;
  }> {
    return this.request(`/api/research-alerts/${encodeURIComponent(id)}/check`, {
      method: 'POST',
      timeoutMs: 30_000,
    });
  }

  ackResearchAlertHit(
    hitId: string,
    body: { seen?: boolean; sendToPrisma?: boolean; councilId?: string },
  ): Promise<{
    hit: ResearchAlertHitRecord;
    importedEvidenceId?: string;
    skippedDuplicate?: boolean;
  }> {
    return this.request(`/api/research-alerts/hits/${encodeURIComponent(hitId)}/ack`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  // --- WS7: Air-Gap & Privacy Mode ---

  getAirGapStatus(): Promise<AirGapStatus> {
    return this.request('/api/system/air-gap');
  }

  setAirGapMode(
    enabled: boolean,
    allowedLocalEndpoints?: string[],
  ): Promise<AirGapStatus> {
    return this.request('/api/system/air-gap', {
      method: 'POST',
      body: JSON.stringify({
        enabled,
        ...(allowedLocalEndpoints !== undefined ? { allowedLocalEndpoints } : {}),
      }),
    });
  }

  getPrivacySettings(): Promise<PrivacySettingsResponse> {
    return this.request('/api/settings/privacy');
  }

  updatePrivacySettings(
    patch: Partial<PrivacySettings>,
  ): Promise<PrivacySettingsResponse> {
    return this.request('/api/settings/privacy', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  scanTextForPii(body: {
    text: string;
    mode?: PiiMode;
    customPatterns?: CustomPiiPattern[];
  }): Promise<PiiScanResult> {
    return this.request('/api/privacy/scan', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  getPiiAuditEvents(params?: {
    limit?: number;
    councilId?: string;
    action?: 'warn' | 'redact' | 'block';
  }): Promise<{ events: PiiAuditEventRecord[]; total: number }> {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.councilId) qs.set('councilId', params.councilId);
    if (params?.action) qs.set('action', params.action);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/privacy/audit${suffix}`);
  }

  clearPiiAuditEvents(councilId?: string): Promise<{ ok: boolean; cleared: number }> {
    const suffix = councilId ? `?councilId=${encodeURIComponent(councilId)}` : '';
    return this.request(`/api/privacy/audit${suffix}`, { method: 'DELETE' });
  }

  getDataInventory(): Promise<DataInventoryReport> {
    return this.request('/api/system/data-inventory?format=json');
  }

  async downloadDataInventoryCsv(): Promise<string> {
    const res = await this.authFetch(`${this.base}/api/system/data-inventory?format=csv`);
    if (!res.ok) {
      throw new Error(`Data inventory CSV export failed (HTTP ${res.status}).`);
    }
    return res.text();
  }

  getProjectWipePreview(councilId: string): Promise<ProjectWipePreview> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/wipe-preview`);
  }

  wipeProject(
    councilId: string,
    body: { includeExclusiveLibraryDocs?: boolean; confirmCouncilId: string },
  ): Promise<WipeProjectReport> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/wipe`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  // ── WS6: Sandboxed Plugins & MCP Server ───────────────────────────────────

  getPlugins(): Promise<PluginsSnapshotResponse> {
    return this.request('/api/plugins');
  }

  reloadPlugins(): Promise<PluginsSnapshotResponse> {
    return this.request('/api/plugins/reload', { method: 'POST' });
  }

  setPluginsGlobalEnabled(globalEnabled: boolean): Promise<PluginsSnapshotResponse> {
    return this.request('/api/plugins', {
      method: 'PATCH',
      body: JSON.stringify({ globalEnabled }),
    });
  }

  togglePlugin(id: string, enabled: boolean): Promise<PluginsSnapshotResponse> {
    return this.request(`/api/plugins/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
  }

  createPlugin(
    body: CreatePluginPayload,
  ): Promise<{ plugin: LoadedFolderPluginSummary; snapshot: PluginsSnapshotResponse }> {
    return this.request('/api/plugins', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deletePlugin(
    id: string,
  ): Promise<{ ok: boolean; deletedId: string; deletedSlug: string; snapshot: PluginsSnapshotResponse }> {
    return this.request(`/api/plugins/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  getMcpStatus(): Promise<McpServerStatusResponse> {
    return this.request('/api/mcp/status');
  }

  // ── WS9: Claim-Level Provenance & Reviewer Mode ───────────────────────────

  getReportProvenance(
    councilId: string,
    options?: { includeNonFactual?: boolean },
  ): Promise<ReportProvenanceResponse> {
    const qs = options?.includeNonFactual ? '?includeNonFactual=true' : '';
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/provenance${qs}`);
  }

  getClaimContradictions(
    councilId: string,
    claimId: string,
  ): Promise<ClaimContradictionsResponse> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/claims/${encodeURIComponent(claimId)}/contradictions`,
    );
  }

  listClaimReviews(
    councilId: string,
    decision?: ClaimReviewDecision,
  ): Promise<{
    councilId: string;
    reviews: ClaimReviewRecord[];
    counts: { approved: number; rejected: number; needsRevision: number; total: number };
  }> {
    const qs = decision ? `?decision=${encodeURIComponent(decision)}` : '';
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/claim-reviews${qs}`);
  }

  upsertClaimReview(
    councilId: string,
    claimId: string,
    body: {
      sentenceHash: string;
      sentenceText: string;
      decision: ClaimReviewDecision;
      note?: string | null;
      reviewer?: string;
      evidenceIds?: string[];
    },
  ): Promise<{
    review: ClaimReviewRecord;
    summary: ReportProvenanceResponse['summary'];
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/claim-reviews/${encodeURIComponent(claimId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    );
  }

  deleteClaimReview(
    councilId: string,
    claimId: string,
  ): Promise<{
    ok: boolean;
    deleted: boolean;
    summary: ReportProvenanceResponse['summary'];
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/claim-reviews/${encodeURIComponent(claimId)}`,
      { method: 'DELETE' },
    );
  }

  // ── WS11: Reproducibility & Research Protocol ─────────────────────────────

  getCouncilProtocol(councilId: string): Promise<CouncilProtocolResponse> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/protocol`);
  }

  captureCouncilProtocol(
    councilId: string,
    body?: {
      title?: string;
      includeRedactedPrompts?: boolean;
      captureBaselineRun?: boolean;
      dateWindow?: Partial<ResearchProtocolDateWindow>;
      searchStrings?: string[];
      databases?: string[];
      inclusionCriteria?: string[];
      exclusionCriteria?: string[];
      settings?: Partial<ResearchProtocolSettings>;
    },
  ): Promise<{ protocol: ResearchProtocolRecord; baselineRun: ProtocolRunRecord | null }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/protocol/capture`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  updateCouncilProtocol(
    councilId: string,
    body: {
      title?: string;
      searchStrings?: string[];
      databases?: string[];
      dateWindow?: Partial<ResearchProtocolDateWindow>;
      inclusionCriteria?: string[];
      exclusionCriteria?: string[];
      settings?: Partial<ResearchProtocolSettings>;
      includeRedactedPrompts?: boolean;
    },
  ): Promise<{ protocol: ResearchProtocolRecord }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/protocol`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  rerunCouncilProtocol(
    councilId: string,
    protocolId: string,
    body?: { baselineRunId?: string | null; mode?: 'deterministic' | 'live' },
  ): Promise<{
    protocolRun: ProtocolRunRecord;
    diff: ProtocolRunDiff | null;
    baselineRun: ProtocolRunRecord | null;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/protocol/${encodeURIComponent(protocolId)}/rerun`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    );
  }

  getProtocolRunDiff(
    councilId: string,
    runId: string,
    baselineRunId?: string | null,
  ): Promise<{
    protocolRun: ProtocolRunRecord;
    baselineRun: ProtocolRunRecord | null;
    diff: ProtocolRunDiff | null;
  }> {
    const qs = baselineRunId ? `?baselineRunId=${encodeURIComponent(baselineRunId)}` : '';
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/protocol/runs/${encodeURIComponent(runId)}/diff${qs}`,
    );
  }

  // ── WS10: Comments, Suggestions, Named Snapshots & Revision Compare ──

  listReportComments(
    councilId: string,
    opts?: { status?: ReportCommentStatus | 'all'; sectionId?: string },
  ): Promise<ReportCommentsResponse> {
    const params = new URLSearchParams();
    if (opts?.status) params.set('status', opts.status);
    if (opts?.sectionId) params.set('sectionId', opts.sectionId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/comments${qs}`);
  }

  createReportComment(
    councilId: string,
    body: {
      parentId?: string | null;
      sectionId?: string | null;
      anchorText?: string;
      kind?: ReportCommentKind;
      body: string;
      suggestedText?: string | null;
      authorName?: string;
      persistAuthorName?: boolean;
    },
  ): Promise<{
    comment: ReportCommentRecord;
    counts: ReportCommentsCounts;
    localAuthorName: string;
  }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/comments`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateReportComment(
    councilId: string,
    commentId: string,
    patch: {
      body?: string;
      suggestedText?: string | null;
      anchorText?: string;
      sectionId?: string | null;
      status?: ReportCommentStatus;
      action?: 'accept' | 'resolve' | 'reopen' | 'dismiss';
      authorName?: string;
    },
  ): Promise<{
    comment: ReportCommentRecord;
    counts: ReportCommentsCounts;
    applied: boolean;
    session?: CouncilSession;
    snapshot?: ReportRevisionSnapshot;
  }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  }

  deleteReportComment(
    councilId: string,
    commentId: string,
  ): Promise<{ deleted: boolean; commentId: string; counts: ReportCommentsCounts }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' },
    );
  }

  createNamedRevisionSnapshot(
    councilId: string,
    body: { label: string; note?: string; author?: string; markdown?: string },
  ): Promise<{ snapshot: ReportRevisionSnapshot }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/revisions/snapshot`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  labelRevisionSnapshot(
    councilId: string,
    revisionOrId: string | number,
    label: string,
  ): Promise<{ snapshot: ReportRevisionSnapshot }> {
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/revisions/${encodeURIComponent(String(revisionOrId))}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ label }),
      },
    );
  }

  compareRevisions(
    councilId: string,
    fromRev: string | number,
    toRev: string | number,
  ): Promise<RevisionCompareResult> {
    const params = new URLSearchParams({
      from: String(fromRev),
      to: String(toRev),
    });
    return this.request(
      `/api/councils/${encodeURIComponent(councilId)}/revisions/compare?${params.toString()}`,
    );
  }

  // --- WS8: Backup, Sync & Portability ---

  listBackups(): Promise<BackupListResponse> {
    return this.request('/api/backups');
  }

  createFullBackup(body: {
    passphrase?: string;
    includeKeys?: boolean;
    targetDir?: string;
  }): Promise<{ ok: true; run: BackupRunRecord; manifest: Record<string, unknown>; prunedPaths: string[] }> {
    return this.request('/api/backups/create', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  verifyFullBackup(body: {
    runId?: string;
    archivePath?: string;
    passphrase?: string;
  }): Promise<BackupVerifyResponse> {
    return this.request('/api/backups/verify', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  restoreFullBackup(body: {
    runId?: string;
    archivePath?: string;
    passphrase?: string;
    restoreKeys?: boolean;
  }): Promise<BackupRestoreReceipt> {
    return this.request('/api/backups/restore', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateBackupSchedule(patch: Partial<BackupScheduleConfig>): Promise<{ ok: true; schedule: BackupScheduleConfig }> {
    return this.request('/api/backups/schedule', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  getProjectBundleExportUrl(councilId: string): string {
    return `${this.base}/api/councils/${encodeURIComponent(councilId)}/bundle/export`;
  }

  getOverleafZipUrl(councilId: string, style: CslStyleId = 'apa', includeReferences = true): string {
    const params = new URLSearchParams({
      style,
      includeReferences: includeReferences ? 'true' : 'false',
    });
    return `${this.base}/api/councils/${encodeURIComponent(councilId)}/export/overleaf-zip?${params.toString()}`;
  }

  async importProjectBundleFile(
    file: File,
    options?: { newTitle?: string; conflictPolicy?: 'new_id' | 'skip' },
  ): Promise<ProjectBundleImportResponse> {
    if (file.name.toLowerCase().endsWith('.json') || file.type === 'application/json') {
      const raw = JSON.parse(await file.text()) as Record<string, unknown>;
      return this.importCouncilPack(raw, options?.newTitle);
    }
    const form = new FormData();
    form.append('file', file);
    if (options?.newTitle?.trim()) form.append('newTitle', options.newTitle.trim());
    if (options?.conflictPolicy) form.append('conflictPolicy', options.conflictPolicy);
    const res = await this.authFetch(`${this.base}/api/councils/bundle/import`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Bundle import failed (HTTP ${res.status})`);
    }
    return data as ProjectBundleImportResponse;
  }

  importCouncilPack(
    bundle: Record<string, unknown>,
    newTitle?: string,
  ): Promise<ProjectBundleImportResponse> {
    return this.request('/api/councils/import/councilpack', {
      method: 'POST',
      body: JSON.stringify({ bundle, ...(newTitle?.trim() ? { newTitle: newTitle.trim() } : {}) }),
    });
  }

  importProtocolYaml(
    councilId: string,
    yaml: string,
  ): Promise<{ protocol: ResearchProtocolRecord }> {
    return this.request(`/api/councils/${encodeURIComponent(councilId)}/protocol/import`, {
      method: 'POST',
      body: JSON.stringify({ yaml }),
    });
  }

  getLibraryPage(params: {
    limit?: number;
    offset?: number;
    collectionId?: string;
    tag?: string;
    q?: string;
    councilId?: string;
    kind?: string;
  }): Promise<{
    documents: LibraryDocument[];
    collections: LibraryCollection[];
    tags: string[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  }> {
    const qs = new URLSearchParams();
    qs.set('limit', String(params.limit ?? 50));
    qs.set('offset', String(params.offset ?? 0));
    if (params.collectionId) qs.set('collectionId', params.collectionId);
    if (params.tag) qs.set('tag', params.tag);
    if (params.q) qs.set('q', params.q);
    if (params.councilId) qs.set('councilId', params.councilId);
    if (params.kind) qs.set('kind', params.kind);
    return this.request(`/api/library?${qs.toString()}`);
  }

  listSyncTargets(): Promise<{ ok: true; targets: SyncTargetRecord[] }> {
    return this.request('/api/sync/targets');
  }

  triggerObsidianSync(body: {
    vaultDir: string;
    direction?: 'bidirectional' | 'export' | 'import';
    councilId?: string;
    literatureSubdir?: string;
    manuscriptsSubdir?: string;
  }): Promise<Record<string, unknown>> {
    return this.request('/api/sync/obsidian', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  triggerOverleafSync(body: {
    repoDir: string;
    direction?: 'bidirectional' | 'export' | 'import';
    councilId?: string;
    initGitIfMissing?: boolean;
  }): Promise<Record<string, unknown>> {
    return this.request('/api/sync/overleaf', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  // ── Unified Subagent & Thread Orchestration APIs (Phase 1 contract) ─────
  getThreadFamily(
    threadId: string,
  ): Promise<import('../stores/orchestrationTypes').ThreadFamilyResponse> {
    return this.request(`/api/orchestration/threads/${encodeURIComponent(threadId)}/family`);
  }

  getThreadSubagents(
    threadId: string,
  ): Promise<import('../stores/orchestrationTypes').ThreadSubagentsResponse> {
    return this.request(`/api/orchestration/threads/${encodeURIComponent(threadId)}/subagents`);
  }

  getCouncilSubagents(
    councilId: string,
  ): Promise<import('../stores/orchestrationTypes').ThreadSubagentsResponse> {
    return this.request(`/api/orchestration/councils/${encodeURIComponent(councilId)}/subagents`);
  }

  steerThread(
    threadId: string,
    body: {
      text: string;
      attachments?: ReadonlyArray<import('../stores/orchestrationTypes').OrchestrationChatAttachment>;
      commandId?: string;
      messageId?: string;
      modelSelection?: import('../stores/orchestrationTypes').OrchestrationModelSelection;
    },
  ): Promise<{
    committed: boolean;
    mode: 'steered_active_run' | 'dispatched_turn';
    threadId: string;
    commandId: string;
    messageId: string;
    storedEvents: unknown[];
  }> {
    return this.request(`/api/orchestration/threads/${encodeURIComponent(threadId)}/steer`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  stopSubagentThread(
    threadId: string,
    body?: { reason?: string; commandId?: string },
  ): Promise<Record<string, unknown>> {
    return this.request(`/api/orchestration/threads/${encodeURIComponent(threadId)}/stop`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  retrySubagentThread(
    threadId: string,
    body?: {
      modelSelection?: import('../stores/orchestrationTypes').OrchestrationModelSelection;
      promptOverride?: string;
      commandId?: string;
    },
  ): Promise<{
    committed: boolean;
    threadId: string;
    commandId: string;
    messageId: string;
    modelSwitched: boolean;
  }> {
    return this.request(`/api/orchestration/threads/${encodeURIComponent(threadId)}/retry`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  stopWave(
    threadId: string,
    body?: { wavePhase?: string; reason?: string; commandId?: string },
  ): Promise<Record<string, unknown>> {
    return this.request(`/api/orchestration/threads/${encodeURIComponent(threadId)}/stop-wave`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  respondToRuntimeRequest(
    threadId: string,
    requestId: string,
    body: {
      decision: 'approved' | 'rejected' | 'answered';
      response?: string;
      answeredBy?: string;
      attachments?: ReadonlyArray<import('../stores/orchestrationTypes').OrchestrationChatAttachment>;
      commandId?: string;
    },
  ): Promise<Record<string, unknown>> {
    return this.request(
      `/api/orchestration/threads/${encodeURIComponent(threadId)}/requests/${encodeURIComponent(requestId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  // ── Multi-Chapter Projects & Scholarly Feature Cache ────────────────────────
  listProjects(
    query?: {
      kind?: ProjectKind;
      search?: string;
      sessionId?: string;
      limit?: number;
      offset?: number;
    },
    signal?: AbortSignal,
  ): Promise<{ ok: true; projects: ProjectWithChaptersRecord[]; total: number }> {
    const params = new URLSearchParams();
    if (query?.kind) params.set('kind', query.kind);
    if (query?.search) params.set('search', query.search);
    if (query?.sessionId) params.set('sessionId', query.sessionId);
    if (query?.limit !== undefined) params.set('limit', String(query.limit));
    if (query?.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return this.request(`/api/projects${qs ? `?${qs}` : ''}`, { signal });
  }

  createProject(body: {
    title: string;
    kind?: ProjectKind;
    metadata?: ProjectMetadata;
    chapters?: Array<{
      title: string;
      sessionId?: string;
      createSession?: boolean;
      content?: string;
      wordCount?: number;
    }>;
  }): Promise<{ ok: true; project: ProjectWithChaptersRecord; createdSessionIds: string[] }> {
    return this.request('/api/projects', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  getProject(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; project: ProjectWithChaptersRecord }> {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}`, { signal });
  }

  updateProject(
    projectId: string,
    body: {
      title?: string;
      kind?: ProjectKind;
      metadata?: ProjectMetadata;
      mergeMetadata?: boolean;
    },
  ): Promise<{ ok: true; project: ProjectWithChaptersRecord }> {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteProject(projectId: string): Promise<{ ok: true; deleted: true; projectId: string }> {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
  }

  addProjectChapter(
    projectId: string,
    body: {
      title: string;
      sessionId?: string;
      createSession?: boolean;
      orderIndex?: number;
      content?: string;
      wordCount?: number;
      contentHash?: string;
    },
  ): Promise<{
    ok: true;
    chapter: ProjectChapterRecord;
    createdSessionId: string | null;
    project: ProjectWithChaptersRecord;
  }> {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}/chapters`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateProjectChapter(
    projectId: string,
    chapterId: string,
    body: {
      title?: string;
      sessionId?: string;
      wordCount?: number;
      content?: string;
      contentHash?: string;
      expectedPrevHash?: string;
    },
  ): Promise<{
    ok: true;
    changed: boolean;
    chapter: ProjectChapterRecord;
    project: ProjectWithChaptersRecord;
  }> {
    return this.request(
      `/api/projects/${encodeURIComponent(projectId)}/chapters/${encodeURIComponent(chapterId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
  }

  reorderProjectChapters(
    projectId: string,
    chapterIds: string[],
  ): Promise<{
    ok: true;
    chapters: ProjectChapterRecord[];
    project: ProjectWithChaptersRecord;
  }> {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}/chapters/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ chapterIds }),
    });
  }

  deleteProjectChapter(
    projectId: string,
    chapterId: string,
  ): Promise<{
    ok: true;
    deleted: true;
    chapterId: string;
    project: ProjectWithChaptersRecord;
  }> {
    return this.request(
      `/api/projects/${encodeURIComponent(projectId)}/chapters/${encodeURIComponent(chapterId)}`,
      {
        method: 'DELETE',
      },
    );
  }

  getFeatureCacheStats(
    signal?: AbortSignal,
  ): Promise<{ ok: true; stats: FeatureCacheStatsSnapshot }> {
    return this.request('/api/projects/cache/stats', { signal });
  }

  pruneFeatureCache(maxBytes?: number): Promise<{
    ok: true;
    pruneResult: {
      evictedCount: number;
      evictedBytes: number;
      remainingEntries: number;
      remainingBytes: number;
      maxBytes: number;
    };
    stats: FeatureCacheStatsSnapshot;
  }> {
    return this.request('/api/projects/cache/prune', {
      method: 'POST',
      body: JSON.stringify(maxBytes !== undefined ? { maxBytes } : {}),
    });
  }

  // ── Feature 1: Novelty & Overlap Grid ("Has My Idea Already Been Done?") ──

  async streamNoveltyAnalysis(
    body: NoveltyAnalyzeRequest,
    options?: {
      signal?: AbortSignal;
      onEvent?: (event: NoveltyProgressEvent) => void;
    },
  ): Promise<NoveltyReport> {
    const res = await this.authFetch(`${this.base}/api/novelty/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal: options?.signal,
    });

    if (!res.ok) {
      let msg = `Novelty analysis failed (${res.status})`;
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody?.error) msg = errBody.error;
      } catch {
        // Ignore non-JSON error body
      }
      throw new Error(msg);
    }

    if (!res.body) {
      throw new Error('Novelty stream response did not contain a readable body.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalReport: NoveltyReport | null = null;
    let streamError: string | null = null;

    const processFrame = (rawFrame: string) => {
      const lines = rawFrame.split(/\r?\n/);
      let eventType = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      try {
        const parsed = JSON.parse(rawData) as NoveltyProgressEvent | NoveltyErrorEvent;
        if (eventType === 'error') {
          const errPayload = parsed as NoveltyErrorEvent;
          streamError = errPayload.error || 'Novelty analysis failed.';
          return;
        }
        const progress = parsed as NoveltyProgressEvent;
        options?.onEvent?.(progress);
        if (progress.report) {
          finalReport = progress.report;
        }
      } catch {
        // Ignore malformed partial SSE frame
      }
    };

    let finishedNormally = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          finishedNormally = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundaryIdx = buffer.indexOf('\n\n');
        while (boundaryIdx !== -1) {
          const frame = buffer.slice(0, boundaryIdx);
          buffer = buffer.slice(boundaryIdx + 2);
          processFrame(frame);
          if (streamError) break;
          boundaryIdx = buffer.indexOf('\n\n');
        }
        if (streamError) break;
      }
      if (!streamError) {
        const trailing = (buffer + decoder.decode()).replace(/\r\n/g, '\n');
        if (trailing.trim()) {
          processFrame(trailing);
        }
      }
    } finally {
      if (!finishedNormally) {
        try {
          await reader.cancel();
        } catch {
          // Stream already closed
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // Already released
      }
    }

    if (streamError) {
      throw new Error(streamError);
    }
    if (!finalReport) {
      throw new Error('Novelty analysis stream closed before producing a report.');
    }
    return finalReport;
  }

  listNoveltyAnalyses(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    sessionId: string;
    analyses: NoveltyAnalysisRecord[];
  }> {
    return this.request(`/api/novelty/${encodeURIComponent(sessionId)}`, { signal });
  }

  insertNoveltyWording(
    analysisId: string,
    body: NoveltyInsertWordingRequest = {},
  ): Promise<{
    ok: true;
    analysisId: string;
    sessionId: string;
    insertedMarkdown: string;
    session: CouncilSession;
  }> {
    return this.request(`/api/novelty/${encodeURIComponent(analysisId)}/insert-wording`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  deleteNoveltyAnalysis(
    analysisId: string,
  ): Promise<{ ok: true; deleted: true; id: string }> {
    return this.request(`/api/novelty/${encodeURIComponent(analysisId)}`, {
      method: 'DELETE',
    });
  }

  async streamDisagreementAnalysis(
    body: DisagreementAnalyzeRequest,
    options?: {
      signal?: AbortSignal;
      onEvent?: (event: DisagreementProgressEvent) => void;
    },
  ): Promise<DisagreementAnalysis> {
    const res = await this.authFetch(`${this.base}/api/disagreement/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal: options?.signal,
    });

    if (!res.ok) {
      let msg = `Disagreement analysis failed (${res.status})`;
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody.error) msg = errBody.error;
      } catch {
        // Ignore parse failure
      }
      throw new Error(msg);
    }

    if (!res.body) {
      throw new Error('Streaming response body is unavailable.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalAnalysis: DisagreementAnalysis | null = null;
    let streamError: string | null = null;

    const processFrame = (rawFrame: string) => {
      const lines = rawFrame.split(/\r?\n/);
      let eventType = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      try {
        const parsed = JSON.parse(rawData) as
          | DisagreementProgressEvent
          | DisagreementErrorEvent;
        if (eventType === 'error') {
          const errPayload = parsed as DisagreementErrorEvent;
          streamError = errPayload.error || 'Disagreement analysis failed.';
          return;
        }
        const progress = parsed as DisagreementProgressEvent;
        options?.onEvent?.(progress);
        if (progress.analysis) {
          finalAnalysis = progress.analysis;
        }
      } catch {
        // Ignore partial SSE frame
      }
    };

    let finishedNormally = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          finishedNormally = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundaryIdx = buffer.indexOf('\n\n');
        while (boundaryIdx !== -1) {
          const frame = buffer.slice(0, boundaryIdx);
          buffer = buffer.slice(boundaryIdx + 2);
          processFrame(frame);
          if (streamError) break;
          boundaryIdx = buffer.indexOf('\n\n');
        }
        if (streamError) break;
      }
      if (!streamError) {
        const trailing = (buffer + decoder.decode()).replace(/\r\n/g, '\n');
        if (trailing.trim()) {
          processFrame(trailing);
        }
      }
    } finally {
      if (!finishedNormally) {
        try {
          await reader.cancel();
        } catch {
          // Stream already closed
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // Already released
      }
    }

    if (streamError) {
      throw new Error(streamError);
    }
    if (!finalAnalysis) {
      throw new Error('Disagreement analysis stream closed before producing an analysis.');
    }
    return finalAnalysis;
  }

  listDisagreementAnalyses(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    sessionId: string;
    analyses: DisagreementAnalysisRecord[];
    suggestedClaims: DetectedConflictClaim[];
  }> {
    return this.request(`/api/disagreement/${encodeURIComponent(sessionId)}`, { signal });
  }

  patchDisagreementStudy(
    analysisId: string,
    body: DisagreementStudyPatchRequest,
  ): Promise<{
    ok: true;
    analysis: DisagreementAnalysis;
    recomputeMs: number;
  }> {
    return this.request(`/api/disagreement/${encodeURIComponent(analysisId)}/study`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  insertDisagreementDiscussion(
    analysisId: string,
    body: DisagreementInsertDiscussionRequest = {},
  ): Promise<{
    ok: true;
    analysisId: string;
    sessionId: string;
    insertedMarkdown: string;
    session: CouncilSession;
  }> {
    return this.request(
      `/api/disagreement/${encodeURIComponent(analysisId)}/insert-discussion`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  deleteDisagreementAnalysis(
    analysisId: string,
  ): Promise<{ ok: true; deleted: true; id: string }> {
    return this.request(`/api/disagreement/${encodeURIComponent(analysisId)}`, {
      method: 'DELETE',
    });
  }

  // ── Feature 3: Construct & Definition Consistency Guard (/api/terms) ──────

  extractTrackedTerm(
    body: ExtractTermRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExtractTermResponse> {
    return this.request('/api/terms/extract', {
      method: 'POST',
      body: JSON.stringify(body),
      signal: options?.signal,
    });
  }

  listTrackedTerms(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<ListTermsResponse> {
    return this.request(`/api/terms/${encodeURIComponent(sessionId)}`, { signal });
  }

  updateCanonicalTerm(
    termId: string,
    body: UpdateCanonicalTermRequest,
    options?: { signal?: AbortSignal },
  ): Promise<UpdateCanonicalTermResponse> {
    return this.request(`/api/terms/${encodeURIComponent(termId)}/canonical`, {
      method: 'PUT',
      body: JSON.stringify(body),
      signal: options?.signal,
    });
  }

  scanDraftForTermDrift(
    sessionId: string,
    body: ScanDraftRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ScanDraftResponse> {
    return this.request(`/api/terms/${encodeURIComponent(sessionId)}/scan-draft`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: options?.signal,
    });
  }

  deleteTrackedTerm(
    termId: string,
  ): Promise<{ ok: true; deleted: true; id: string }> {
    return this.request(`/api/terms/${encodeURIComponent(termId)}`, {
      method: 'DELETE',
    });
  }

  // ── Feature 4: Full-Manuscript Citation Fact-Checker (/api/draft-audit) ───

  startDraftAuditFromSession(
    body: StartDraftAuditJsonRequest,
    options?: { signal?: AbortSignal },
  ): Promise<{ ok: true } & DraftAuditDetail> {
    return this.request('/api/draft-audit/start', {
      method: 'POST',
      body: JSON.stringify(body),
      signal: options?.signal,
    });
  }

  async startDraftAuditFromFile(
    sessionId: string,
    file: File,
    options?: { offlineOnly?: boolean; runImmediately?: boolean; signal?: AbortSignal },
  ): Promise<{ ok: true } & DraftAuditDetail> {
    const formData = new FormData();
    formData.append('sessionId', sessionId);
    formData.append('file', file);
    if (options?.offlineOnly) formData.append('offlineOnly', 'true');
    if (options?.runImmediately) formData.append('runImmediately', 'true');

    const res = await this.authFetch(`${this.base}/api/draft-audit/start`, {
      method: 'POST',
      body: formData,
      signal: options?.signal,
    });
    const text = await res.text();
    let parsed: ({ ok: true } & DraftAuditDetail) & { error?: string };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Draft audit upload failed (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      throw new Error(parsed.error || `Draft audit upload failed (HTTP ${res.status}).`);
    }
    return parsed;
  }

  listSessionDraftAudits(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; sessionId: string; audits: DraftAuditRecord[] }> {
    return this.request(`/api/draft-audit/session/${encodeURIComponent(sessionId)}`, { signal });
  }

  getDraftAudit(
    auditId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true } & DraftAuditDetail> {
    return this.request(`/api/draft-audit/${encodeURIComponent(auditId)}`, { signal });
  }

  pauseDraftAudit(auditId: string): Promise<{ ok: true } & DraftAuditDetail> {
    return this.request(`/api/draft-audit/${encodeURIComponent(auditId)}/pause`, {
      method: 'POST',
    });
  }

  resumeDraftAudit(
    auditId: string,
    body?: { offlineOnly?: boolean; modelId?: string },
    options?: { signal?: AbortSignal },
  ): Promise<{ ok: true } & DraftAuditDetail> {
    return this.request(`/api/draft-audit/${encodeURIComponent(auditId)}/resume`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      signal: options?.signal,
    });
  }

  updateDraftAuditItem(
    itemId: string,
    body: UpdateDraftAuditItemRequest,
  ): Promise<{ ok: true; item: DraftAuditItem; summary?: DraftAuditSummaryCounts }> {
    return this.request(`/api/draft-audit/item/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteDraftAudit(auditId: string): Promise<{ ok: true; deleted: true; id: string }> {
    return this.request(`/api/draft-audit/${encodeURIComponent(auditId)}`, {
      method: 'DELETE',
    });
  }

  getDraftAuditExportUrl(auditId: string, format: DraftAuditExportFormat = 'xlsx'): string {
    return `${this.base}/api/draft-audit/${encodeURIComponent(auditId)}/export?format=${encodeURIComponent(format)}`;
  }

  streamDraftAudit(
    auditId: string,
    handlers: {
      onEvent: (event: DraftAuditStreamEvent) => void;
      onError?: (err: Error) => void;
      onClose?: () => void;
    },
    options?: { offlineOnly?: boolean; modelId?: string },
  ): () => void {
    const params = new URLSearchParams();
    if (options?.offlineOnly) params.set('offlineOnly', '1');
    if (options?.modelId) params.set('modelId', options.modelId);
    const qs = params.toString();
    const url = appendAuthTokenToUrl(
      `${this.base}/api/draft-audit/${encodeURIComponent(auditId)}/stream${qs ? `?${qs}` : ''}`,
      this.apiToken,
    );

    const es = new EventSource(url);
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      es.close();
      handlers.onClose?.();
    };

    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as DraftAuditStreamEvent;
        handlers.onEvent(parsed);
        if (parsed.type === 'complete' || parsed.type === 'paused' || parsed.type === 'error') {
          cleanup();
        }
      } catch (err) {
        handlers.onError?.(
          err instanceof Error ? err : new Error('Failed to parse draft audit stream event.'),
        );
      }
    };

    es.onerror = () => {
      if (closed) return;
      handlers.onError?.(new Error('Draft audit stream disconnected unexpectedly.'));
      cleanup();
    };

    return cleanup;
  }

  getDraftAuditSources(
    auditId: string,
    signalOrOptions?: AbortSignal | { status?: string; signal?: AbortSignal },
  ): Promise<{
    ok: true;
    auditId: string;
    sources: DraftAuditSourceRecord[];
    summary: DraftAuditSourceSummary;
  }> {
    const isSignal = signalOrOptions instanceof AbortSignal;
    const status = !isSignal ? signalOrOptions?.status : undefined;
    const signal = isSignal ? signalOrOptions : signalOrOptions?.signal;
    const qs = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    return this.request(`/api/draft-audit/${encodeURIComponent(auditId)}/sources${qs}`, { signal });
  }

  runDraftAuditPreflight(
    auditId: string,
    body?: DraftAuditPreflightRequest,
    options?: { signal?: AbortSignal },
  ): Promise<{
    ok: true;
    auditId: string;
    sources: DraftAuditSourceRecord[];
    summary: DraftAuditSourceSummary;
  }> {
    return this.request(`/api/draft-audit/${encodeURIComponent(auditId)}/preflight`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      signal: options?.signal,
    });
  }

  pauseDraftAuditPreflight(auditId: string): Promise<{
    ok: true;
    auditId: string;
    sources: DraftAuditSourceRecord[];
    summary: DraftAuditSourceSummary;
  }> {
    return this.request(`/api/draft-audit/${encodeURIComponent(auditId)}/preflight/pause`, {
      method: 'POST',
    });
  }

  streamDraftAuditPreflight(
    auditId: string,
    handlers: {
      onEvent: (event: DraftAuditPreflightStreamEvent) => void;
      onError?: (err: Error) => void;
      onClose?: () => void;
    },
    options?: { offlineOnly?: boolean; autoFetchOa?: boolean; forceRecheck?: boolean },
  ): () => void {
    const params = new URLSearchParams();
    if (options?.offlineOnly) params.set('offlineOnly', '1');
    if (options?.autoFetchOa === false) params.set('autoFetchOa', '0');
    if (options?.forceRecheck) params.set('forceRecheck', '1');
    const qs = params.toString();
    const url = appendAuthTokenToUrl(
      `${this.base}/api/draft-audit/${encodeURIComponent(auditId)}/preflight/stream${qs ? `?${qs}` : ''}`,
      this.apiToken,
    );

    const es = new EventSource(url);
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      es.close();
      handlers.onClose?.();
    };

    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as DraftAuditPreflightStreamEvent;
        handlers.onEvent(parsed);
        if (
          parsed.type === 'preflight_complete' ||
          parsed.type === 'preflight_paused' ||
          parsed.type === 'preflight_error'
        ) {
          cleanup();
        }
      } catch (err) {
        handlers.onError?.(
          err instanceof Error ? err : new Error('Failed to parse preflight stream event.'),
        );
      }
    };

    es.onerror = () => {
      if (closed) return;
      handlers.onError?.(new Error('Draft audit preflight stream disconnected unexpectedly.'));
      cleanup();
    };

    return cleanup;
  }

  async uploadDraftAuditSourcePdfs(
    auditId: string,
    files: ReadonlyArray<File>,
    options?: { targetSourceId?: string; signal?: AbortSignal },
  ): Promise<
    DraftAuditDropMatchBatchResponse & {
      audit?: DraftAuditRecord;
      summary?: DraftAuditSummaryCounts;
    }
  > {
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file, file.name);
    }
    if (options?.targetSourceId) {
      formData.append('targetSourceId', options.targetSourceId);
    }

    const res = await this.authFetch(
      `${this.base}/api/draft-audit/${encodeURIComponent(auditId)}/sources/match-pdfs`,
      {
        method: 'POST',
        body: formData,
        signal: options?.signal,
      },
    );
    const text = await res.text();
    let parsed: (DraftAuditDropMatchBatchResponse & {
      audit?: DraftAuditRecord;
      summary?: DraftAuditSummaryCounts;
      error?: string;
    });
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`PDF drop upload failed (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      throw new Error(parsed.error || `PDF drop upload failed (HTTP ${res.status}).`);
    }
    return parsed;
  }

  bindDraftAuditSourceDoc(
    auditId: string,
    sourceId: string,
    docId: string,
    options?: { signal?: AbortSignal },
  ): Promise<{
    ok: true;
    auditId: string;
    source: DraftAuditSourceRecord;
    sources: DraftAuditSourceRecord[];
    summary: DraftAuditSourceSummary;
    requeuedItemsCount: number;
    audit?: DraftAuditRecord;
    auditSummary?: DraftAuditSummaryCounts;
  }> {
    return this.request(
      `/api/draft-audit/${encodeURIComponent(auditId)}/sources/${encodeURIComponent(sourceId)}/bind-doc`,
      {
        method: 'POST',
        body: JSON.stringify({ docId }),
        signal: options?.signal,
      },
    );
  }

  skipDraftAuditSourceAbstractOnly(
    auditId: string,
    sourceId: string,
    options?: { signal?: AbortSignal },
  ): Promise<{
    ok: true;
    auditId: string;
    source: DraftAuditSourceRecord;
    sources: DraftAuditSourceRecord[];
    summary: DraftAuditSourceSummary;
    requeuedItemsCount: number;
  }> {
    return this.request(
      `/api/draft-audit/${encodeURIComponent(auditId)}/sources/${encodeURIComponent(sourceId)}/bind-doc`,
      {
        method: 'POST',
        body: JSON.stringify({ action: 'skip_abstract_only' }),
        signal: options?.signal,
      },
    );
  }

  recheckDraftAuditSource(
    auditId: string,
    sourceId: string,
    body?: DraftAuditPreflightRequest,
    options?: { signal?: AbortSignal },
  ): Promise<{
    ok: true;
    auditId: string;
    source: DraftAuditSourceRecord;
    sources: DraftAuditSourceRecord[];
    summary: DraftAuditSourceSummary;
  }> {
    return this.request(
      `/api/draft-audit/${encodeURIComponent(auditId)}/sources/${encodeURIComponent(sourceId)}/recheck`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
        signal: options?.signal,
      },
    );
  }

  // ── Feature 5: Quote & Borrowed-Wording Guard (/api/notes, /api/quote-guard) ─

  listLibraryNotes(
    filter: { sessionId?: string; docId?: string; tag?: LibraryNoteTag; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<{ ok: true; notes: LibraryNoteRecord[] }> {
    const params = new URLSearchParams();
    if (filter.sessionId) params.set('sessionId', filter.sessionId);
    if (filter.docId) params.set('docId', filter.docId);
    if (filter.tag) params.set('tag', filter.tag);
    if (typeof filter.limit === 'number') params.set('limit', String(filter.limit));
    const qs = params.toString();
    return this.request(`/api/notes${qs ? `?${qs}` : ''}`, { signal });
  }

  createLibraryNote(
    body: CreateLibraryNoteRequest,
  ): Promise<{ ok: true; note: LibraryNoteRecord }> {
    return this.request('/api/notes', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateLibraryNote(
    id: string,
    body: UpdateLibraryNoteRequest,
  ): Promise<{ ok: true; note: LibraryNoteRecord }> {
    return this.request(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteLibraryNote(id: string): Promise<{ ok: true; deleted: true; id: string }> {
    return this.request(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  scanQuoteGuard(
    body: Partial<QuoteGuardScanRequest> & { draftText: string },
    signal?: AbortSignal,
  ): Promise<{ ok: true } & QuoteGuardScanResult> {
    return this.request('/api/quote-guard/scan', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  }

  reindexQuoteGuard(
    body: Partial<QuoteGuardReindexRequest> = {},
    signal?: AbortSignal,
  ): Promise<{ ok: true } & QuoteGuardReindexResult> {
    return this.request('/api/quote-guard/reindex', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  }

  getQuoteGuardStats(
    signal?: AbortSignal,
  ): Promise<{ ok: true; stats: QuoteGuardIndexStats }> {
    return this.request('/api/quote-guard/stats', { signal });
  }

  // ── Feature 6: Multi-Chapter Argument Coherence Engine (/api/coherence) ────

  getLatestCoherenceRun(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoherenceLatestResponse> {
    return this.request(`/api/coherence/${encodeURIComponent(projectId)}/latest`, {
      signal,
    });
  }

  updateCoherenceIssue(
    runId: string,
    issueId: string,
    body: CoherenceIssueUpdateRequest,
    signal?: AbortSignal,
  ): Promise<{ ok: true; run: CoherenceRunRecord; issue: CoherenceIssue }> {
    return this.request(
      `/api/coherence/${encodeURIComponent(runId)}/issue/${encodeURIComponent(issueId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
        signal,
      },
    );
  }

  async streamCoherenceAnalysis(
    projectId: string,
    body: CoherenceAnalyzeRequest = {},
    handlers: {
      onProgress?: (event: CoherenceProgressEvent) => void;
      onDone?: (run: CoherenceRunRecord, event: CoherenceProgressEvent) => void;
      onError?: (err: Error, aborted?: boolean) => void;
    } = {},
    signal?: AbortSignal,
  ): Promise<CoherenceRunRecord> {
    const res = await this.authFetch(
      `${this.base}/api/coherence/${encodeURIComponent(projectId)}/analyze`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
      },
    );

    if (!res.ok) {
      let msg = `Coherence analysis failed (${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) msg = errJson.error;
      } catch {
        // Ignore parse failure
      }
      const err = new Error(msg);
      handlers.onError?.(err, false);
      throw err;
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      const json = (await res.json()) as { run?: CoherenceRunRecord; error?: string };
      if (!json.run) {
        throw new Error(json.error || 'Coherence analysis returned no run data.');
      }
      const doneEvent: CoherenceProgressEvent = {
        stage: 'done',
        percent: 100,
        message: 'Coherence analysis complete.',
        run: json.run,
      };
      handlers.onProgress?.(doneEvent);
      handlers.onDone?.(json.run, doneEvent);
      return json.run;
    }

    const reader = res.body?.getReader();
    if (!reader) {
      throw new Error('Browser did not expose a readable SSE stream.');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let finalRun: CoherenceRunRecord | null = null;
    let streamError: Error | null = null;

    const dispatchBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      try {
        const parsed = JSON.parse(rawData) as CoherenceProgressEvent | CoherenceErrorEvent;
        if (
          eventName === 'error' ||
          (parsed && typeof parsed === 'object' && 'error' in parsed && Boolean((parsed as CoherenceErrorEvent).error))
        ) {
          const errPayload = parsed as CoherenceErrorEvent;
          const err = new Error(errPayload.error || 'Coherence analysis failed.');
          streamError = err;
          handlers.onError?.(err, Boolean(errPayload.aborted));
          return;
        }
        const progress = parsed as CoherenceProgressEvent;
        handlers.onProgress?.(progress);
        if (eventName === 'done' || progress.stage === 'done') {
          if (progress.run) {
            finalRun = progress.run;
            handlers.onDone?.(progress.run, progress);
          }
        }
      } catch {
        // Ignore malformed SSE comment/fragment
      }
    };

    let finishedNormally = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          finishedNormally = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          dispatchBlock(block);
          if (streamError) break;
          sepIdx = buffer.indexOf('\n\n');
        }
        if (streamError) break;
      }
      if (!streamError) {
        const trailing = (buffer + decoder.decode()).replace(/\r\n/g, '\n');
        if (trailing.trim()) {
          dispatchBlock(trailing);
        }
      }
    } finally {
      if (!finishedNormally) {
        try {
          await reader.cancel();
        } catch {
          // Stream already closed
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // Already released
      }
    }

    if (streamError) throw streamError;
    if (!finalRun) {
      throw new Error('Coherence analysis stream ended before returning a result.');
    }
    return finalRun;
  }

  // ── Feature 7: Supervisor Round Trip (Word Tracked Changes, Comments & Response Letter) ──

  async importRoundTripDocx(
    sessionId: string,
    file: File,
    options?: { reviewerName?: string; signal?: AbortSignal },
  ): Promise<RoundTripImportResponse> {
    const formData = new FormData();
    formData.append('sessionId', sessionId);
    if (options?.reviewerName?.trim()) {
      formData.append('reviewerName', options.reviewerName.trim());
    }
    formData.append('file', file, file.name);

    const res = await this.authFetch(`${this.base}/api/roundtrip/import`, {
      method: 'POST',
      body: formData,
      signal: options?.signal,
    });
    if (!res.ok) {
      let message = `Import failed (${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) message = errJson.error;
      } catch {
        // Fallback to HTTP status message
      }
      throw new Error(message);
    }
    return (await res.json()) as RoundTripImportResponse;
  }

  getRoundTripForSession(
    sessionId: string,
    options?: { importId?: string; signal?: AbortSignal },
  ): Promise<RoundTripListResponse> {
    const query = options?.importId
      ? `?importId=${encodeURIComponent(options.importId)}`
      : '';
    return this.request<RoundTripListResponse>(
      `/api/roundtrip/${encodeURIComponent(sessionId)}${query}`,
      { signal: options?.signal },
    );
  }

  updateRoundTripItem(
    itemId: string,
    patch: UpdateRoundTripItemRequest,
    signal?: AbortSignal,
  ): Promise<UpdateRoundTripItemResponse> {
    return this.request<UpdateRoundTripItemResponse>(
      `/api/roundtrip/item/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
        signal,
      },
    );
  }

  applyAcceptedRoundTripEdits(
    importId: string,
    signal?: AbortSignal,
  ): Promise<ApplyAcceptedEditsResponse> {
    return this.request<ApplyAcceptedEditsResponse>(
      `/api/roundtrip/${encodeURIComponent(importId)}/apply-accepted`,
      {
        method: 'POST',
        body: JSON.stringify({}),
        signal,
      },
    );
  }

  generateRoundTripResponseLetter(
    importId: string,
    body?: Partial<Omit<ResponseLetterRequest, 'format'>>,
    signal?: AbortSignal,
  ): Promise<ResponseLetterMarkdownResponse> {
    return this.request<ResponseLetterMarkdownResponse>(
      `/api/roundtrip/${encodeURIComponent(importId)}/response-letter`,
      {
        method: 'POST',
        body: JSON.stringify({ ...(body ?? {}), format: 'md' }),
        signal,
      },
    );
  }

  async downloadRoundTripResponseLetterDocx(
    importId: string,
    body?: Partial<Omit<ResponseLetterRequest, 'format'>>,
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; filename: string }> {
    const res = await this.authFetch(
      `${this.base}/api/roundtrip/${encodeURIComponent(importId)}/response-letter`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(body ?? {}), format: 'docx' }),
        signal,
      },
    );
    if (!res.ok) {
      let message = `DOCX export failed (${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) message = errJson.error;
      } catch {
        // Fallback
      }
      throw new Error(message);
    }
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const nameMatch = disposition.match(/filename="?([^";]+)"?/i);
    const filename = nameMatch?.[1] || 'response-letter.docx';
    const blob = await res.blob();
    return { blob, filename };
  }

  deleteRoundTripImport(
    importId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/api/roundtrip/${encodeURIComponent(importId)}`,
      { method: 'DELETE', signal },
    );
  }

  // ── Feature 8: My Writing Record (Local Authorship Telemetry & AI-Use Disclosure) ──

  flushWritingRecordBatch(
    sessionId: string,
    events: ReadonlyArray<WritingRecordEventInput>,
    signal?: AbortSignal,
  ): Promise<WritingRecordBatchResponse> {
    return this.request<WritingRecordBatchResponse>(
      `/api/writing-record/${encodeURIComponent(sessionId)}/batch`,
      {
        method: 'POST',
        body: JSON.stringify({ events }),
        signal,
      },
    );
  }

  getWritingRecordSummary(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<WritingRecordSummaryResponse> {
    return this.request<WritingRecordSummaryResponse>(
      `/api/writing-record/${encodeURIComponent(sessionId)}/summary`,
      { signal },
    );
  }

  getWritingRecordTimeline(
    sessionId: string,
    params?: {
      limit?: number;
      offset?: number;
      origin?: 'all' | WritingOrigin;
      order?: 'asc' | 'desc';
      search?: string;
    },
    signal?: AbortSignal,
  ): Promise<WritingRecordTimelineResponse> {
    const qs = new URLSearchParams();
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    if (params?.origin) qs.set('origin', params.origin);
    if (params?.order) qs.set('order', params.order);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<WritingRecordTimelineResponse>(
      `/api/writing-record/${encodeURIComponent(sessionId)}/timeline${suffix}`,
      { signal },
    );
  }

  async exportWritingRecordPacket(
    sessionId: string,
    options: {
      format: WritingRecordExportFormat;
      template: DisclosureTemplateId;
      manuscriptTitle?: string;
      authorName?: string;
      institutionOrVenue?: string;
      customTasksNote?: string;
      download?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; filename: string; contentType: string }> {
    const qs = new URLSearchParams();
    qs.set('format', options.format);
    qs.set('template', options.template);
    if (options.download) qs.set('download', '1');
    if (options.manuscriptTitle) qs.set('manuscriptTitle', options.manuscriptTitle);
    if (options.authorName) qs.set('authorName', options.authorName);
    if (options.institutionOrVenue) qs.set('institutionOrVenue', options.institutionOrVenue);
    if (options.customTasksNote) qs.set('customTasksNote', options.customTasksNote);

    const res = await this.authFetch(
      `${this.base}/api/writing-record/${encodeURIComponent(sessionId)}/export?${qs.toString()}`,
      { signal },
    );
    if (!res.ok) {
      let message = `Writing record export failed (${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) message = errJson.error;
      } catch {
        // Fallback
      }
      throw new Error(message);
    }
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const nameMatch = disposition.match(/filename="?([^";]+)"?/i);
    const ext = options.format === 'json' ? 'json' : options.format === 'html' ? 'html' : 'md';
    const filename = nameMatch?.[1] || `writing-record-${sessionId.slice(0, 12)}.${ext}`;
    const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream';
    const blob = await res.blob();
    return { blob, filename, contentType };
  }

  // ── Feature 12: Meta-Analysis You Can Click Through ──

  getMetaAnalysis(
    sessionId: string,
    analysisName?: string,
    signal?: AbortSignal,
  ): Promise<MetaAnalysisGetResponse> {
    const qs = analysisName ? `?analysisName=${encodeURIComponent(analysisName)}` : '';
    return this.request<MetaAnalysisGetResponse>(
      `/api/meta-analysis/${encodeURIComponent(sessionId)}${qs}`,
      { signal },
    );
  }

  seedMetaAnalysisFromMatrix(
    sessionId: string,
    options?: {
      analysisName?: string;
      effectMetric?: MetaEffectMetric;
      replaceExisting?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<MetaAnalysisSeedResponse> {
    return this.request<MetaAnalysisSeedResponse>(
      `/api/meta-analysis/${encodeURIComponent(sessionId)}/seed-from-matrix`,
      {
        method: 'POST',
        body: JSON.stringify(options ?? {}),
        signal,
      },
    );
  }

  createMetaStudy(
    sessionId: string,
    payload: {
      analysisName?: string;
      effectMetric: MetaEffectMetric;
      docId?: string | null;
      studyLabel: string;
      year?: number | null;
      rawInputs: MetaRawInputs;
      pdfPage?: number | null;
      pdfBbox?: PdfBbox | null;
      sourceTableCellText?: string;
    },
    signal?: AbortSignal,
  ): Promise<MetaStudyMutationResponse> {
    return this.request<MetaStudyMutationResponse>(
      `/api/meta-analysis/${encodeURIComponent(sessionId)}/study`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
        signal,
      },
    );
  }

  updateMetaStudy(
    studyId: string,
    patch: {
      analysisName?: string;
      effectMetric?: MetaEffectMetric;
      docId?: string | null;
      studyLabel?: string;
      year?: number | null;
      rawInputs?: MetaRawInputs;
      pdfPage?: number | null;
      pdfBbox?: PdfBbox | null;
      sourceTableCellText?: string;
      confirmed?: boolean;
      excludedReason?: string | null;
    },
    signal?: AbortSignal,
  ): Promise<MetaStudyMutationResponse> {
    return this.request<MetaStudyMutationResponse>(
      `/api/meta-analysis/study/${encodeURIComponent(studyId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
        signal,
      },
    );
  }

  deleteMetaStudy(
    studyId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true }> {
    return this.request<{ ok: true }>(
      `/api/meta-analysis/study/${encodeURIComponent(studyId)}`,
      { method: 'DELETE', signal },
    );
  }

  async exportMetaAnalysis(
    sessionId: string,
    options: {
      format: 'csv' | 'svg';
      model: MetaModelMode;
      analysisName?: string;
      download?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; filename: string; contentType: string }> {
    const qs = new URLSearchParams();
    qs.set('format', options.format);
    qs.set('model', options.model);
    if (options.analysisName) qs.set('analysisName', options.analysisName);
    if (options.download) qs.set('download', '1');
    const res = await this.authFetch(
      `${this.base}/api/meta-analysis/${encodeURIComponent(sessionId)}/export?${qs.toString()}`,
      { signal },
    );
    if (!res.ok) {
      let message = `Meta-analysis export failed (${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) message = errJson.error;
      } catch {
        // Fallback
      }
      throw new Error(message);
    }
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const nameMatch = disposition.match(/filename="?([^";]+)"?/i);
    const filename = nameMatch?.[1] || `meta-analysis.${options.format}`;
    const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream';
    const blob = await res.blob();
    return { blob, filename, contentType };
  }

  async linkLibraryDocToEvidence(
    councilId: string,
    payload: { docId: string; pageNumber?: number; excerpt?: string },
    signal?: AbortSignal,
  ): Promise<{ session: CouncilSession; evidence: EvidenceRecord; created: boolean }> {
    const res = await this.authFetch(
      `${this.base}/api/councils/${encodeURIComponent(councilId)}/evidence/from-library`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      },
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to cite Library paper (${res.status})`);
    }
    return (await res.json()) as { session: CouncilSession; evidence: EvidenceRecord; created: boolean };
  }

  async previewImportedManuscript(
    file: File,
    signal?: AbortSignal,
  ): Promise<{ preview: ManuscriptImportPreviewPayload }> {
    const formData = new FormData();
    formData.append('file', file);
    const res = await this.authFetch(`${this.base}/api/councils/import-manuscript/preview`, {
      method: 'POST',
      body: formData,
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to parse manuscript (${res.status})`);
    }
    return (await res.json()) as { preview: ManuscriptImportPreviewPayload };
  }

  async commitImportedManuscript(
    payload: {
      title: string;
      markdown: string;
      mode: 'new' | 'replace';
      councilId?: string;
      matchedLibraryDocIds?: string[];
    },
    signal?: AbortSignal,
  ): Promise<{ session: CouncilSession; linkedEvidenceCount: number }> {
    const res = await this.authFetch(`${this.base}/api/councils/import-manuscript/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to import manuscript (${res.status})`);
    }
    return (await res.json()) as { session: CouncilSession; linkedEvidenceCount: number };
  }

  async previewWholeThesisExport(
    payload: {
      projectId?: string;
      chapters?: Array<{ chapterId?: string; sessionId: string; title?: string }>;
      frontmatter: import('./types').ThesisFrontmatter;
      format: import('./types').ThesisExportFormat;
      cslStyle: import('./types').CslStyleId;
      includeTitlePage: boolean;
      includeTableOfContents: boolean;
      numberChapters: boolean;
      numberSections: boolean;
      includeBibliography: boolean;
      pageBreakBetweenChapters: boolean;
    },
    signal?: AbortSignal,
  ): Promise<{ ok: true; summary: import('./types').ThesisPreflightSummary }> {
    const res = await this.authFetch(`${this.base}/api/projects/thesis-export/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Thesis preflight failed (${res.status})`);
    }
    return (await res.json()) as { ok: true; summary: import('./types').ThesisPreflightSummary };
  }

  async exportWholeThesis(
    payload: {
      projectId?: string;
      chapters?: Array<{ chapterId?: string; sessionId: string; title?: string }>;
      frontmatter: import('./types').ThesisFrontmatter;
      format: import('./types').ThesisExportFormat;
      cslStyle: import('./types').CslStyleId;
      includeTitlePage: boolean;
      includeTableOfContents: boolean;
      numberChapters: boolean;
      numberSections: boolean;
      includeBibliography: boolean;
      pageBreakBetweenChapters: boolean;
      saveFrontmatter?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; filename: string; contentType: string }> {
    const res = await this.authFetch(`${this.base}/api/projects/thesis-export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Whole-thesis export failed (${res.status})`);
    }
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    const filename = match?.[1] || `thesis-${payload.cslStyle}.${payload.format}`;
    const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream';
    const blob = await res.blob();
    return { blob, filename, contentType };
  }

  // ── Phase 4: Custom CSL Styles ────────────────────────────────────────────

  async listCustomCslStyles(
    signal?: AbortSignal,
  ): Promise<{ styles: import('./cslCustomRules').CustomCslStyleRecord[] }> {
    const res = await this.authFetch(`${this.base}/api/csl-styles`, { signal });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to load custom citation styles (${res.status})`);
    }
    return (await res.json()) as {
      styles: import('./cslCustomRules').CustomCslStyleRecord[];
    };
  }

  async uploadCustomCslStyle(
    payload: { xml: string; filename?: string },
    signal?: AbortSignal,
  ): Promise<{
    style: import('./cslCustomRules').CustomCslStyleRecord;
    preview: { inline: string; bibliography: string };
    warnings: string[];
  }> {
    const res = await this.authFetch(`${this.base}/api/csl-styles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to import CSL style (${res.status})`);
    }
    return (await res.json()) as {
      style: import('./cslCustomRules').CustomCslStyleRecord;
      preview: { inline: string; bibliography: string };
      warnings: string[];
    };
  }

  async deleteCustomCslStyle(styleId: string): Promise<{ ok: true; deleted: boolean }> {
    const res = await this.authFetch(`${this.base}/api/csl-styles/${encodeURIComponent(styleId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to delete CSL style (${res.status})`);
    }
    return (await res.json()) as { ok: true; deleted: boolean };
  }

  // ── Phase 4: Cross-Chapter Find & Replace ─────────────────────────────────

  async findAcrossProject(
    projectId: string,
    payload: {
      query: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      useRegex?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    totalMatches: number;
    chapters: Array<{
      chapterId: string;
      sessionId: string;
      title: string;
      orderIndex: number;
      matchCount: number;
      matches: Array<{
        index: number;
        length: number;
        lineNumber: number;
        matchedText: string;
        previewBefore: string;
        previewAfter: string;
      }>;
    }>;
  }> {
    const res = await this.authFetch(`${this.base}/api/projects/${encodeURIComponent(projectId)}/find`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Cross-chapter search failed (${res.status})`);
    }
    return (await res.json()) as {
      ok: true;
      totalMatches: number;
      chapters: Array<{
        chapterId: string;
        sessionId: string;
        title: string;
        orderIndex: number;
        matchCount: number;
        matches: Array<{
          index: number;
          length: number;
          lineNumber: number;
          matchedText: string;
          previewBefore: string;
          previewAfter: string;
        }>;
      }>;
    };
  }

  async replaceAcrossProject(
    projectId: string,
    payload: {
      query: string;
      replacement: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      useRegex?: boolean;
      sessionIds?: string[];
    },
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    totalReplacements: number;
    affectedChapters: number;
    undoSnapshots: Array<{
      chapterId: string;
      sessionId: string;
      title: string;
      previousMarkdown: string;
      replacementCount: number;
    }>;
  }> {
    const res = await this.authFetch(`${this.base}/api/projects/${encodeURIComponent(projectId)}/replace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Cross-chapter replace failed (${res.status})`);
    }
    return (await res.json()) as {
      ok: true;
      totalReplacements: number;
      affectedChapters: number;
      undoSnapshots: Array<{
        chapterId: string;
        sessionId: string;
        title: string;
        previousMarkdown: string;
        replacementCount: number;
      }>;
    };
  }

  async undoProjectReplace(
    projectId: string,
    snapshots: Array<{ sessionId: string; previousMarkdown: string }>,
  ): Promise<{ ok: true; restoredCount: number }> {
    const res = await this.authFetch(`${this.base}/api/projects/${encodeURIComponent(projectId)}/replace/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshots }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to undo cross-chapter replace (${res.status})`);
    }
    return (await res.json()) as { ok: true; restoredCount: number };
  }

  // ── Phase 4: Per-Chapter Writing Goals ────────────────────────────────────

  async getSessionWritingGoal(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<{ sessionId: string; targetWords: number; updatedAt: string | null }> {
    const res = await this.authFetch(`${this.base}/api/projects/goals/${encodeURIComponent(sessionId)}`, { signal });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to load writing goal (${res.status})`);
    }
    return (await res.json()) as {
      sessionId: string;
      targetWords: number;
      updatedAt: string | null;
    };
  }

  async setSessionWritingGoal(
    sessionId: string,
    targetWords: number,
  ): Promise<{ ok: true; sessionId: string; targetWords: number; updatedAt: string }> {
    const res = await this.authFetch(`${this.base}/api/projects/goals/${encodeURIComponent(sessionId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetWords }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to save writing goal (${res.status})`);
    }
    return (await res.json()) as {
      ok: true;
      sessionId: string;
      targetWords: number;
      updatedAt: string;
    };
  }
}

export const councilClient = new CouncilClient();
