import { z } from 'zod';

export const DRAFT_AUDIT_STATUSES = [
  'pending',
  'running',
  'paused',
  'completed',
  'failed',
] as const;

export type DraftAuditStatus = (typeof DRAFT_AUDIT_STATUSES)[number];
export const DraftAuditStatusSchema = z.enum(DRAFT_AUDIT_STATUSES);

export const DRAFT_AUDIT_PREFLIGHT_STATUSES = [
  'idle',
  'running',
  'completed',
  'paused',
] as const;

export type DraftAuditPreflightStatus = (typeof DRAFT_AUDIT_PREFLIGHT_STATUSES)[number];
export const DraftAuditPreflightStatusSchema = z.enum(DRAFT_AUDIT_PREFLIGHT_STATUSES);

export const DRAFT_AUDIT_VERDICTS = [
  'supported',
  'stretched',
  'not_supported',
  'cites_review_not_original',
  'source_unavailable',
] as const;

export type DraftAuditVerdict = (typeof DRAFT_AUDIT_VERDICTS)[number];
export const DraftAuditVerdictSchema = z.enum(DRAFT_AUDIT_VERDICTS);

export const DRAFT_AUDIT_USER_DECISIONS = [
  'pending',
  'confirmed_issue',
  'dismissed',
  'fixed',
] as const;

export type DraftAuditUserDecision = (typeof DRAFT_AUDIT_USER_DECISIONS)[number];
export const DraftAuditUserDecisionSchema = z.enum(DRAFT_AUDIT_USER_DECISIONS);

export const METADATA_DIFF_FIELDS = [
  'title',
  'authors',
  'year',
  'venue',
  'doi',
  'retraction',
] as const;

export type MetadataDiffField = (typeof METADATA_DIFF_FIELDS)[number];
export const MetadataDiffFieldSchema = z.enum(METADATA_DIFF_FIELDS);

export const METADATA_DIFF_SEVERITIES = ['minor', 'notable', 'critical'] as const;
export type MetadataDiffSeverity = (typeof METADATA_DIFF_SEVERITIES)[number];

export const MetadataFieldDiffSchema = z.object({
  field: MetadataDiffFieldSchema,
  draftValue: z.string(),
  sourceValue: z.string(),
  severity: z.enum(METADATA_DIFF_SEVERITIES),
  note: z.string().optional(),
});

export type MetadataFieldDiff = z.infer<typeof MetadataFieldDiffSchema>;

export const DRAFT_AUDIT_RESOLUTION_SOURCES = [
  'library',
  'session_evidence',
  'crossref',
  'openalex',
  'unresolved',
] as const;

export type DraftAuditResolutionSource = (typeof DRAFT_AUDIT_RESOLUTION_SOURCES)[number];
export const DraftAuditResolutionSourceSchema = z.enum(DRAFT_AUDIT_RESOLUTION_SOURCES);

export const DraftAuditRecordSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  filename: z.string().min(1),
  contentHash: z.string().min(1),
  totalCitations: z.number().int().nonnegative(),
  completedCitations: z.number().int().nonnegative(),
  status: DraftAuditStatusSchema,
  preflightStatus: DraftAuditPreflightStatusSchema.default('idle'),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

export type DraftAuditRecord = z.infer<typeof DraftAuditRecordSchema>;

export const DraftAuditItemSchema = z.object({
  id: z.string().min(1),
  auditId: z.string().min(1),
  orderIndex: z.number().int().nonnegative(),
  locationLabel: z.string(),
  draftSentence: z.string(),
  rawCitationText: z.string(),
  resolvedDocId: z.string().nullable(),
  resolvedTitle: z.string().nullable().optional(),
  resolvedUrl: z.string().nullable().optional(),
  resolvedDoi: z.string().nullable().optional(),
  resolutionSource: DraftAuditResolutionSourceSchema.default('unresolved'),
  resolutionConfidence: z.number().min(0).max(1),
  metadataDiffs: z.array(MetadataFieldDiffSchema),
  verdict: DraftAuditVerdictSchema,
  sourcePassage: z.string(),
  sourcePage: z.number().int().positive().nullable(),
  mismatchExplanation: z.string(),
  originalSourceHint: z.string().nullable(),
  userDecision: DraftAuditUserDecisionSchema,
  userNote: z.string(),
  processed: z.boolean().default(false),
});

export type DraftAuditItem = z.infer<typeof DraftAuditItemSchema>;

export const DraftAuditSummaryCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  supported: z.number().int().nonnegative(),
  stretched: z.number().int().nonnegative(),
  notSupported: z.number().int().nonnegative(),
  citesReviewNotOriginal: z.number().int().nonnegative(),
  sourceUnavailable: z.number().int().nonnegative(),
  metadataMismatch: z.number().int().nonnegative(),
  confirmedIssue: z.number().int().nonnegative(),
  dismissed: z.number().int().nonnegative(),
  fixed: z.number().int().nonnegative(),
  pendingReview: z.number().int().nonnegative(),
  fullTextVerified: z.number().int().nonnegative().default(0),
  abstractOnlyVerified: z.number().int().nonnegative().default(0),
  missingSource: z.number().int().nonnegative().default(0),
});

export type DraftAuditSummaryCounts = z.infer<typeof DraftAuditSummaryCountsSchema>;

// ── Draft Audit Source Preflight ("Drop a Draft, Get the Sources") ───────────

export const DRAFT_AUDIT_SOURCE_STATUSES = [
  'pending',
  'in_library',
  'oa_fetched',
  'matched_from_drop',
  'missing_pdf',
  'flagged_nonexistent',
  'unchecked_offline',
  'skipped_abstract_only',
] as const;

export type DraftAuditSourceStatus = (typeof DRAFT_AUDIT_SOURCE_STATUSES)[number];
export const DraftAuditSourceStatusSchema = z.enum(DRAFT_AUDIT_SOURCE_STATUSES);

export const DRAFT_AUDIT_EXISTENCE_VERDICTS = [
  'pending',
  'verified_real',
  'doi_mismatch',
  'not_found',
  'unchecked_offline',
] as const;

export type DraftAuditExistenceVerdict = (typeof DRAFT_AUDIT_EXISTENCE_VERDICTS)[number];
export const DraftAuditExistenceVerdictSchema = z.enum(DRAFT_AUDIT_EXISTENCE_VERDICTS);

export const DRAFT_AUDIT_SOURCE_MATCH_METHODS = [
  'library_doi',
  'library_arxiv',
  'library_pmid',
  'library_fuzzy',
  'session_evidence',
  'oa_pdf',
  'oa_fulltext',
  'folder_drop',
  'manual_upload',
  'manual_bind',
] as const;

export type DraftAuditSourceMatchMethod = (typeof DRAFT_AUDIT_SOURCE_MATCH_METHODS)[number];
export const DraftAuditSourceMatchMethodSchema = z.enum(DRAFT_AUDIT_SOURCE_MATCH_METHODS);

export const DRAFT_AUDIT_COVERAGE_LEVELS = [
  'full_text',
  'abstract_only',
  'missing_source',
] as const;

export type DraftAuditCoverageLevel = (typeof DRAFT_AUDIT_COVERAGE_LEVELS)[number];

export const DraftAuditSourceRecordSchema = z.object({
  id: z.string(),
  auditId: z.string(),
  refIndex: z.number().int().nonnegative(),
  refKey: z.string(),
  rawReference: z.string(),
  parsedTitle: z.string().nullable(),
  parsedAuthors: z.array(z.string()),
  parsedYear: z.number().int().nullable(),
  parsedDoi: z.string().nullable(),
  parsedPmid: z.string().nullable(),
  parsedArxivId: z.string().nullable(),
  status: DraftAuditSourceStatusSchema,
  existenceVerdict: DraftAuditExistenceVerdictSchema,
  existenceReason: z.string(),
  libraryDocId: z.string().nullable(),
  matchedVia: DraftAuditSourceMatchMethodSchema.nullable(),
  oaSource: z.string().nullable(),
  oaPdfUrl: z.string().nullable(),
  canonicalTitle: z.string().nullable(),
  canonicalAuthors: z.array(z.string()),
  canonicalYear: z.number().int().nullable(),
  canonicalVenue: z.string().nullable(),
  canonicalDoi: z.string().nullable(),
  citationCountInDraft: z.number().int().nonnegative(),
  updatedAt: z.string(),
});

export type DraftAuditSourceRecord = z.infer<typeof DraftAuditSourceRecordSchema>;

export const DraftAuditSourceSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  checked: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  inLibrary: z.number().int().nonnegative(),
  oaFetched: z.number().int().nonnegative(),
  matchedFromDrop: z.number().int().nonnegative(),
  readyCount: z.number().int().nonnegative(),
  missingPdf: z.number().int().nonnegative(),
  flaggedNonexistent: z.number().int().nonnegative(),
  doiMismatch: z.number().int().nonnegative(),
  notFound: z.number().int().nonnegative(),
  uncheckedOffline: z.number().int().nonnegative(),
  skippedAbstractOnly: z.number().int().nonnegative().default(0),
  fullTextCoveragePct: z.number().int().min(0).max(100).default(0),
  totalCitationsCoveredByFullText: z.number().int().nonnegative(),
  totalCitationsAbstractOnly: z.number().int().nonnegative(),
  totalCitationsFlaggedOrMissing: z.number().int().nonnegative(),
});

export type DraftAuditSourceSummary = z.infer<typeof DraftAuditSourceSummarySchema>;

export const DraftAuditPreflightRequestSchema = z.object({
  offlineOnly: z.boolean().optional(),
  autoFetchOa: z.boolean().optional(),
  forceRecheck: z.boolean().optional(),
});

export type DraftAuditPreflightRequest = z.infer<typeof DraftAuditPreflightRequestSchema>;

export const BindDraftAuditSourceDocRequestSchema = z.union([
  z.object({
    docId: z.string().trim().min(1).max(160),
    action: z.literal('bind_doc').optional(),
  }),
  z.object({
    action: z.literal('skip_abstract_only'),
  }),
]);

export type BindDraftAuditSourceDocRequest = z.infer<typeof BindDraftAuditSourceDocRequestSchema>;

export const DraftAuditDropMatchResultItemSchema = z.object({
  filename: z.string(),
  outcome: z.enum(['matched', 'already_in_library', 'unmatched', 'invalid_file', 'error']),
  matchedSourceId: z.string().nullable(),
  matchedRefKey: z.string().nullable(),
  matchedTitle: z.string().nullable(),
  libraryDocId: z.string().nullable(),
  matchScore: z.number().min(0).max(1),
  matchMethod: z.string().nullable(),
  requeuedItemsCount: z.number().int().nonnegative(),
  message: z.string(),
  extractedTitle: z.string().nullable().optional(),
  extractedDoi: z.string().nullable().optional(),
});

export type DraftAuditDropMatchResultItem = z.infer<typeof DraftAuditDropMatchResultItemSchema>;

export const DraftAuditDropMatchBatchResponseSchema = z.object({
  ok: z.literal(true),
  matchedCount: z.number().int().nonnegative(),
  unmatchedCount: z.number().int().nonnegative(),
  invalidCount: z.number().int().nonnegative(),
  requeuedItemsCount: z.number().int().nonnegative(),
  results: z.array(DraftAuditDropMatchResultItemSchema),
  sources: z.array(DraftAuditSourceRecordSchema),
  sourceSummary: DraftAuditSourceSummarySchema,
});

export type DraftAuditDropMatchBatchResponse = z.infer<
  typeof DraftAuditDropMatchBatchResponseSchema
>;

export type DraftAuditPreflightStreamEvent =
  | {
      type: 'preflight_init';
      auditId: string;
      sources: DraftAuditSourceRecord[];
      summary: DraftAuditSourceSummary;
    }
  | {
      type: 'preflight_source';
      auditId: string;
      source: DraftAuditSourceRecord;
      checkedCount: number;
      totalCount: number;
      summary: DraftAuditSourceSummary;
    }
  | {
      type: 'preflight_complete';
      auditId: string;
      sources: DraftAuditSourceRecord[];
      summary: DraftAuditSourceSummary;
    }
  | {
      type: 'preflight_paused';
      auditId: string;
      summary: DraftAuditSourceSummary;
      reason: string;
    }
  | {
      type: 'preflight_error';
      auditId: string;
      message: string;
    };

export const DraftAuditDetailSchema = z.object({
  audit: DraftAuditRecordSchema,
  items: z.array(DraftAuditItemSchema),
  summary: DraftAuditSummaryCountsSchema,
  sources: z.array(DraftAuditSourceRecordSchema).optional(),
  sourceSummary: DraftAuditSourceSummarySchema.optional(),
});

export type DraftAuditDetail = z.infer<typeof DraftAuditDetailSchema>;

export const DRAFT_AUDIT_FILTER_TABS = [
  'all',
  'supported',
  'stretched',
  'not_supported',
  'cites_review_not_original',
  'source_unavailable',
  'metadata_mismatch',
] as const;

export type DraftAuditFilterTab = (typeof DRAFT_AUDIT_FILTER_TABS)[number];

export const DRAFT_AUDIT_EXPORT_FORMATS = ['xlsx', 'csv', 'md'] as const;
export type DraftAuditExportFormat = (typeof DRAFT_AUDIT_EXPORT_FORMATS)[number];
export const DraftAuditExportFormatSchema = z.enum(DRAFT_AUDIT_EXPORT_FORMATS);

export const StartDraftAuditJsonRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(160),
  filename: z.string().trim().min(1).max(260).optional(),
  markdown: z.string().max(1_500_000).optional(),
  offlineOnly: z.boolean().optional(),
  modelId: z.string().trim().min(1).max(120).optional(),
  runImmediately: z.boolean().optional(),
  preflightOnly: z.boolean().optional(),
});

export type StartDraftAuditJsonRequest = z.infer<typeof StartDraftAuditJsonRequestSchema>;

export const UpdateDraftAuditItemRequestSchema = z.object({
  userDecision: DraftAuditUserDecisionSchema.optional(),
  userNote: z.string().max(2000).optional(),
});

export type UpdateDraftAuditItemRequest = z.infer<typeof UpdateDraftAuditItemRequestSchema>;

export const ExportDraftAuditQuerySchema = z.object({
  format: DraftAuditExportFormatSchema.default('xlsx'),
});

export const WordAddinAuditDocumentRequestSchema = z.object({
  text: z.string().trim().min(1).max(500_000),
  filename: z.string().trim().min(1).max(260).optional(),
  councilId: z.string().trim().min(1).max(160).optional(),
  offlineOnly: z.boolean().optional(),
});

export type WordAddinAuditDocumentRequest = z.infer<typeof WordAddinAuditDocumentRequestSchema>;

export type DraftAuditStreamEvent =
  | {
      type: 'init';
      audit: DraftAuditRecord;
      summary: DraftAuditSummaryCounts;
      items: DraftAuditItem[];
    }
  | {
      type: 'item';
      auditId: string;
      item: DraftAuditItem;
      completedCitations: number;
      totalCitations: number;
      summary: DraftAuditSummaryCounts;
    }
  | {
      type: 'checkpoint';
      auditId: string;
      completedCitations: number;
      totalCitations: number;
      persistedAt: number;
    }
  | {
      type: 'complete';
      audit: DraftAuditRecord;
      summary: DraftAuditSummaryCounts;
    }
  | {
      type: 'paused';
      audit: DraftAuditRecord;
      summary: DraftAuditSummaryCounts;
      reason: string;
    }
  | {
      type: 'error';
      auditId: string;
      message: string;
    };

export function getDraftAuditItemCoverageLevel(
  item: Pick<
    DraftAuditItem,
    'resolvedDocId' | 'resolutionSource' | 'verdict' | 'sourcePage' | 'sourcePassage'
  >,
): DraftAuditCoverageLevel {
  if (item.verdict === 'source_unavailable' || item.resolutionSource === 'unresolved') {
    return 'missing_source';
  }
  if (
    item.resolvedDocId ||
    item.resolutionSource === 'library' ||
    (item.resolutionSource === 'session_evidence' && item.sourcePage !== null)
  ) {
    return 'full_text';
  }
  if (
    item.resolutionSource === 'crossref' ||
    item.resolutionSource === 'openalex' ||
    item.resolutionSource === 'session_evidence'
  ) {
    return item.sourcePassage.trim().length >= 20 ? 'abstract_only' : 'missing_source';
  }
  return 'missing_source';
}

export function computeDraftAuditSourceSummary(
  sources: ReadonlyArray<DraftAuditSourceRecord>,
): DraftAuditSourceSummary {
  let pending = 0;
  let inLibrary = 0;
  let oaFetched = 0;
  let matchedFromDrop = 0;
  let missingPdf = 0;
  let flaggedNonexistent = 0;
  let doiMismatch = 0;
  let notFound = 0;
  let uncheckedOffline = 0;
  let skippedAbstractOnly = 0;
  let totalCitationsCoveredByFullText = 0;
  let totalCitationsAbstractOnly = 0;
  let totalCitationsFlaggedOrMissing = 0;

  for (const s of sources) {
    const cites = Math.max(0, s.citationCountInDraft || 0);
    switch (s.status) {
      case 'pending':
        pending += 1;
        break;
      case 'in_library':
        inLibrary += 1;
        totalCitationsCoveredByFullText += cites;
        break;
      case 'oa_fetched':
        oaFetched += 1;
        totalCitationsCoveredByFullText += cites;
        break;
      case 'matched_from_drop':
        matchedFromDrop += 1;
        totalCitationsCoveredByFullText += cites;
        break;
      case 'missing_pdf':
        missingPdf += 1;
        totalCitationsAbstractOnly += cites;
        break;
      case 'skipped_abstract_only':
        skippedAbstractOnly += 1;
        totalCitationsAbstractOnly += cites;
        break;
      case 'flagged_nonexistent':
        flaggedNonexistent += 1;
        totalCitationsFlaggedOrMissing += cites;
        break;
      case 'unchecked_offline':
        uncheckedOffline += 1;
        totalCitationsFlaggedOrMissing += cites;
        break;
    }
    if (s.existenceVerdict === 'doi_mismatch') doiMismatch += 1;
    if (s.existenceVerdict === 'not_found') notFound += 1;
  }

  const readyCount = inLibrary + oaFetched + matchedFromDrop;
  const fullTextCoveragePct =
    sources.length > 0 ? Math.round((readyCount / sources.length) * 100) : 0;

  return {
    total: sources.length,
    checked: sources.length - pending,
    pending,
    inLibrary,
    oaFetched,
    matchedFromDrop,
    readyCount,
    missingPdf,
    flaggedNonexistent,
    doiMismatch,
    notFound,
    uncheckedOffline,
    skippedAbstractOnly,
    fullTextCoveragePct,
    totalCitationsCoveredByFullText,
    totalCitationsAbstractOnly,
    totalCitationsFlaggedOrMissing,
  };
}

export function computeDraftAuditSummaryCounts(
  items: ReadonlyArray<DraftAuditItem>,
  audit?: Pick<DraftAuditRecord, 'totalCitations' | 'completedCitations'>,
): DraftAuditSummaryCounts {
  let supported = 0;
  let stretched = 0;
  let notSupported = 0;
  let citesReviewNotOriginal = 0;
  let sourceUnavailable = 0;
  let metadataMismatch = 0;
  let confirmedIssue = 0;
  let dismissed = 0;
  let fixed = 0;
  let pendingReview = 0;
  let processedCount = 0;
  let fullTextVerified = 0;
  let abstractOnlyVerified = 0;
  let missingSource = 0;

  for (const item of items) {
    if (item.processed) {
      processedCount += 1;
      switch (item.verdict) {
        case 'supported':
          supported += 1;
          break;
        case 'stretched':
          stretched += 1;
          break;
        case 'not_supported':
          notSupported += 1;
          break;
        case 'cites_review_not_original':
          citesReviewNotOriginal += 1;
          break;
        case 'source_unavailable':
          sourceUnavailable += 1;
          break;
      }
      if (item.metadataDiffs.length > 0) {
        metadataMismatch += 1;
      }
      const coverage = getDraftAuditItemCoverageLevel(item);
      if (coverage === 'full_text') fullTextVerified += 1;
      else if (coverage === 'abstract_only') abstractOnlyVerified += 1;
      else missingSource += 1;
    }

    switch (item.userDecision) {
      case 'confirmed_issue':
        confirmedIssue += 1;
        break;
      case 'dismissed':
        dismissed += 1;
        break;
      case 'fixed':
        fixed += 1;
        break;
      case 'pending':
        pendingReview += 1;
        break;
    }
  }

  return {
    total: audit ? Math.max(audit.totalCitations, items.length) : items.length,
    completed: audit ? Math.max(audit.completedCitations, processedCount) : processedCount,
    supported,
    stretched,
    notSupported,
    citesReviewNotOriginal,
    sourceUnavailable,
    metadataMismatch,
    confirmedIssue,
    dismissed,
    fixed,
    pendingReview,
    fullTextVerified,
    abstractOnlyVerified,
    missingSource,
  };
}

export function getDraftAuditVerdictLabel(verdict: DraftAuditVerdict): string {
  switch (verdict) {
    case 'supported':
      return 'Supported';
    case 'stretched':
      return 'Stretched';
    case 'not_supported':
      return 'Not Supported';
    case 'cites_review_not_original':
      return 'Cites Review';
    case 'source_unavailable':
      return 'Source Unavailable';
  }
}

export function getMetadataDiffFieldLabel(field: MetadataDiffField): string {
  switch (field) {
    case 'title':
      return 'Title';
    case 'authors':
      return 'Authors';
    case 'year':
      return 'Year';
    case 'venue':
      return 'Venue';
    case 'doi':
      return 'DOI';
    case 'retraction':
      return 'Retraction Notice';
  }
}
