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
});

export type DraftAuditSummaryCounts = z.infer<typeof DraftAuditSummaryCountsSchema>;

export const DraftAuditDetailSchema = z.object({
  audit: DraftAuditRecordSchema,
  items: z.array(DraftAuditItemSchema),
  summary: DraftAuditSummaryCountsSchema,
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
