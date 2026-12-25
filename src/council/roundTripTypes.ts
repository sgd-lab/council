import { z } from 'zod';

export const ROUND_TRIP_ITEM_KINDS = ['comment', 'insertion', 'deletion'] as const;
export type RoundTripItemKind = (typeof ROUND_TRIP_ITEM_KINDS)[number];

export const ROUND_TRIP_ACTION_TYPES = ['accept', 'reject', 'answer', 'find_evidence'] as const;
export type RoundTripActionType = (typeof ROUND_TRIP_ACTION_TYPES)[number];

export const ROUND_TRIP_ITEM_STATUSES = [
  'open',
  'accepted',
  'rejected',
  'answered',
  'resolved',
  'applied',
] as const;
export type RoundTripItemStatus = (typeof ROUND_TRIP_ITEM_STATUSES)[number];

export const PRESERVED_CITATION_SOURCES = [
  'bookmark',
  'hyperlink',
  'fallback_bracket',
  'fallback_author_year',
] as const;
export type PreservedCitationSource = (typeof PRESERVED_CITATION_SOURCES)[number];

export const PreservedCitationRefSchema = z.object({
  rawMarker: z.string().min(1).max(300),
  docId: z.string().min(1).max(200),
  evidenceId: z.string().max(120).optional(),
  page: z.number().int().min(1).max(100_000).nullable(),
  label: z.string().max(300),
  source: z.enum(PRESERVED_CITATION_SOURCES),
});

export type PreservedCitationRef = z.infer<typeof PreservedCitationRefSchema>;

export const LinkedEvidenceRefSchema = z.object({
  docId: z.string().min(1).max(200),
  chunkId: z.string().max(200).optional(),
  title: z.string().min(1).max(500),
  citationLabel: z.string().min(1).max(300),
  page: z.number().int().min(1).max(100_000).nullable().optional(),
  excerpt: z.string().max(2_000),
  doi: z.string().max(200).optional(),
});

export type LinkedEvidenceRef = z.infer<typeof LinkedEvidenceRefSchema>;

export interface ParsedRoundTripChange {
  kind: RoundTripItemKind;
  externalId: string;
  author: string;
  date: string;
  pageRef: string;
  pageNumber: number;
  paragraphIndex: number;
  sectionHeading: string;
  anchorText: string;
  commentText: string;
  proposedText: string;
  surroundingText: string;
  sourcePart: 'document' | 'footnote';
  preservedCitations: PreservedCitationRef[];
}

export interface ParsedRoundTripDocument {
  changes: ParsedRoundTripChange[];
  allPreservedCitations: PreservedCitationRef[];
  totalDetectedCitationTokens: number;
  citationPreservationPct: number;
  estimatedPages: number;
  paragraphCount: number;
  footnoteCount: number;
  reviewers: string[];
  plainParagraphs: string[];
}

export interface RoundTripImportSummary {
  trackedChangesCount: number;
  insertionsCount: number;
  deletionsCount: number;
  commentsCount: number;
  footnotesCount: number;
  totalItems: number;
  preservedCitationsCount: number;
  totalDetectedCitationsCount: number;
  citationPreservationPct: number;
  reviewers: string[];
  estimatedPages: number;
  countsByAction: Record<RoundTripActionType, number>;
  countsByStatus: Record<RoundTripItemStatus, number>;
}

export interface RoundTripImportRecord {
  id: string;
  sessionId: string;
  filename: string;
  reviewerName: string;
  createdAt: number;
  summary: RoundTripImportSummary;
}

export interface RoundTripItemRecord {
  id: string;
  importId: string;
  kind: RoundTripItemKind;
  author: string;
  date: string;
  pageRef: string;
  paragraphIndex: number;
  sectionHeading: string;
  anchorText: string;
  commentText: string;
  proposedText: string;
  preservedCitations: PreservedCitationRef[];
  actionType: RoundTripActionType;
  triageReason: string;
  status: RoundTripItemStatus;
  responseText: string;
  linkedEvidence: LinkedEvidenceRef[];
  createdAt: number;
}

export const UpdateRoundTripItemRequestSchema = z.object({
  status: z.enum(ROUND_TRIP_ITEM_STATUSES).optional(),
  actionType: z.enum(ROUND_TRIP_ACTION_TYPES).optional(),
  responseText: z.string().max(12_000).optional(),
  proposedText: z.string().max(12_000).optional(),
  linkedEvidence: z.array(LinkedEvidenceRefSchema).max(25).optional(),
  appendEvidence: LinkedEvidenceRefSchema.optional(),
});

export type UpdateRoundTripItemRequest = z.infer<typeof UpdateRoundTripItemRequestSchema>;

export const ResponseLetterRequestSchema = z.object({
  format: z.enum(['md', 'docx']).default('md'),
  addressee: z.string().max(240).optional(),
  manuscriptTitle: z.string().max(400).optional(),
  openingNote: z.string().max(4_000).optional(),
  closingNote: z.string().max(2_000).optional(),
  includeUnresolved: z.boolean().optional(),
});

export type ResponseLetterRequest = z.infer<typeof ResponseLetterRequestSchema>;

export interface RoundTripImportResponse {
  ok: true;
  importRecord: RoundTripImportRecord;
  items: RoundTripItemRecord[];
}

export interface RoundTripListResponse {
  ok: true;
  sessionId: string;
  imports: RoundTripImportRecord[];
  activeImport: RoundTripImportRecord | null;
  items: RoundTripItemRecord[];
}

export interface UpdateRoundTripItemResponse {
  ok: true;
  item: RoundTripItemRecord;
  summary: RoundTripImportSummary;
}

export interface ApplyAcceptedEditsItemOutcome {
  itemId: string;
  applied: boolean;
  reason: string;
  preservedCitationCount: number;
}

export interface ApplyAcceptedEditsResponse {
  ok: true;
  importId: string;
  appliedCount: number;
  skippedCount: number;
  preservedCitationsRetained: number;
  outcomes: ApplyAcceptedEditsItemOutcome[];
  markdown: string;
  items: RoundTripItemRecord[];
  summary: RoundTripImportSummary;
}

export interface ResponseLetterMarkdownResponse {
  ok: true;
  importId: string;
  filename: string;
  markdown: string;
  itemCount: number;
  generatedAt: number;
}

export interface RoundTripActionMeta {
  id: RoundTripActionType;
  label: string;
  shortLabel: string;
  description: string;
}

export const ROUND_TRIP_ACTION_META: Record<RoundTripActionType, RoundTripActionMeta> = {
  accept: {
    id: 'accept',
    label: 'Accept Edit',
    shortLabel: 'Accept',
    description: 'Copyedit, phrasing, or tracked revision ready to accept into draft.',
  },
  reject: {
    id: 'reject',
    label: 'Reject Edit',
    shortLabel: 'Reject',
    description: 'Decline the suggested change and explain rationale in the response letter.',
  },
  answer: {
    id: 'answer',
    label: 'Answer Question',
    shortLabel: 'Answer',
    description: 'Conceptual or methodological question requiring a written author clarification.',
  },
  find_evidence: {
    id: 'find_evidence',
    label: 'Find Evidence',
    shortLabel: 'Find Evidence',
    description: 'Requests a citation, empirical verification, or supporting source from the Vault.',
  },
};

export const ROUND_TRIP_STATUS_LABELS: Record<RoundTripItemStatus, string> = {
  open: 'Open',
  accepted: 'Accepted',
  rejected: 'Rejected',
  answered: 'Answered',
  resolved: 'Resolved',
  applied: 'Applied to Draft',
};

export const ROUND_TRIP_KIND_LABELS: Record<RoundTripItemKind, string> = {
  comment: 'Comment',
  insertion: 'Insertion',
  deletion: 'Deletion',
};

export function createEmptyRoundTripSummary(): RoundTripImportSummary {
  return {
    trackedChangesCount: 0,
    insertionsCount: 0,
    deletionsCount: 0,
    commentsCount: 0,
    footnotesCount: 0,
    totalItems: 0,
    preservedCitationsCount: 0,
    totalDetectedCitationsCount: 0,
    citationPreservationPct: 100,
    reviewers: [],
    estimatedPages: 1,
    countsByAction: {
      accept: 0,
      reject: 0,
      answer: 0,
      find_evidence: 0,
    },
    countsByStatus: {
      open: 0,
      accepted: 0,
      rejected: 0,
      answered: 0,
      resolved: 0,
      applied: 0,
    },
  };
}

export function recomputeSummaryFromItems(
  base: Partial<RoundTripImportSummary>,
  items: ReadonlyArray<RoundTripItemRecord>,
): RoundTripImportSummary {
  const countsByAction: Record<RoundTripActionType, number> = {
    accept: 0,
    reject: 0,
    answer: 0,
    find_evidence: 0,
  };
  const countsByStatus: Record<RoundTripItemStatus, number> = {
    open: 0,
    accepted: 0,
    rejected: 0,
    answered: 0,
    resolved: 0,
    applied: 0,
  };
  let insertionsCount = 0;
  let deletionsCount = 0;
  let commentsCount = 0;
  const reviewerSet = new Set<string>(base.reviewers ?? []);

  for (const item of items) {
    countsByAction[item.actionType] = (countsByAction[item.actionType] ?? 0) + 1;
    countsByStatus[item.status] = (countsByStatus[item.status] ?? 0) + 1;
    if (item.kind === 'insertion') insertionsCount += 1;
    else if (item.kind === 'deletion') deletionsCount += 1;
    else commentsCount += 1;
    if (item.author.trim()) reviewerSet.add(item.author.trim());
  }

  return {
    trackedChangesCount: insertionsCount + deletionsCount,
    insertionsCount,
    deletionsCount,
    commentsCount,
    footnotesCount: base.footnotesCount ?? 0,
    totalItems: items.length,
    preservedCitationsCount: base.preservedCitationsCount ?? 0,
    totalDetectedCitationsCount: base.totalDetectedCitationsCount ?? 0,
    citationPreservationPct: base.citationPreservationPct ?? 100,
    reviewers: Array.from(reviewerSet),
    estimatedPages: Math.max(1, base.estimatedPages ?? 1),
    countsByAction,
    countsByStatus,
  };
}
