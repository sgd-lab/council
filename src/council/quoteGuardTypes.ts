import { z } from 'zod';

// ── Provenance Note Tagging ──────────────────────────────────────────────────

export const LIBRARY_NOTE_TAGS = ['quote', 'paraphrase', 'my_thought'] as const;

export const LibraryNoteTagSchema = z.enum(LIBRARY_NOTE_TAGS);
export type LibraryNoteTag = z.infer<typeof LibraryNoteTagSchema>;

export const LIBRARY_NOTE_TAG_META: Record<
  LibraryNoteTag,
  {
    label: string;
    shortLabel: string;
    description: string;
  }
> = {
  quote: {
    label: 'Quote',
    shortLabel: 'Quote',
    description: 'Verbatim excerpt copied directly from the source text.',
  },
  paraphrase: {
    label: 'Paraphrase',
    shortLabel: 'Paraphrase',
    description: 'Source idea rewritten in your own words with original wording preserved.',
  },
  my_thought: {
    label: 'My Thought',
    shortLabel: 'My Thought',
    description: 'Original synthesis, critique, or research note authored by you.',
  },
};

export const LibraryNoteRecordSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  docId: z.string().nullable(),
  page: z.number().int().positive().nullable(),
  tag: LibraryNoteTagSchema,
  text: z.string(),
  sourceVerbatim: z.string(),
  createdAt: z.number().int(),
});
export type LibraryNoteRecord = z.infer<typeof LibraryNoteRecordSchema>;

export const CreateLibraryNoteRequestSchema = z.object({
  sessionId: z.string().min(1).max(200),
  docId: z.string().min(1).max(200).nullable().optional(),
  page: z.number().int().positive().max(100_000).nullable().optional(),
  tag: LibraryNoteTagSchema,
  text: z.string().trim().min(1, 'Note text is required').max(40_000),
  sourceVerbatim: z.string().max(40_000).optional().default(''),
});
export type CreateLibraryNoteRequest = z.infer<typeof CreateLibraryNoteRequestSchema>;

export const UpdateLibraryNoteRequestSchema = z.object({
  tag: LibraryNoteTagSchema.optional(),
  text: z.string().trim().min(1).max(40_000).optional(),
  sourceVerbatim: z.string().max(40_000).optional(),
  page: z.number().int().positive().max(100_000).nullable().optional(),
});
export type UpdateLibraryNoteRequest = z.infer<typeof UpdateLibraryNoteRequestSchema>;

export const ListLibraryNotesQuerySchema = z.object({
  sessionId: z.string().min(1).max(200).optional(),
  docId: z.string().min(1).max(200).optional(),
  tag: LibraryNoteTagSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional().default(200),
});
export type ListLibraryNotesQuery = z.infer<typeof ListLibraryNotesQuerySchema>;

// ── Myers Character Diff & Quote Guard Hits ──────────────────────────────────

export const MyersDiffOpSchema = z.enum(['equal', 'insert', 'delete']);
export type MyersDiffOp = z.infer<typeof MyersDiffOpSchema>;

export const MyersDiffSegmentSchema = z.object({
  op: MyersDiffOpSchema,
  text: z.string(),
});
export type MyersDiffSegment = z.infer<typeof MyersDiffSegmentSchema>;

export const QuoteKindSchema = z.enum(['inline_double', 'inline_smart', 'blockquote']);
export type QuoteKind = z.infer<typeof QuoteKindSchema>;

export const AlteredQuoteHitSchema = z.object({
  id: z.string().min(1),
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  /** Character offset of the inner quoted text excluding surrounding quote marks or `> ` markers. */
  innerFrom: z.number().int().nonnegative(),
  innerTo: z.number().int().nonnegative(),
  quoteKind: QuoteKindSchema,
  draftQuote: z.string(),
  sourceVerbatim: z.string(),
  docId: z.string().min(1),
  docTitle: z.string(),
  citationLabel: z.string(),
  page: z.number().int().positive().nullable(),
  chunkId: z.string(),
  similarity: z.number().min(0).max(1),
  editDistance: z.number().int().nonnegative(),
  changeSummary: z.string(),
  diffSegments: z.array(MyersDiffSegmentSchema),
});
export type AlteredQuoteHit = z.infer<typeof AlteredQuoteHitSchema>;

export const BorrowedWordingHitSchema = z.object({
  id: z.string().min(1),
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  draftExcerpt: z.string(),
  sourceSnippet: z.string(),
  docId: z.string().min(1),
  docTitle: z.string(),
  citationLabel: z.string(),
  page: z.number().int().positive().nullable(),
  chunkId: z.string(),
  sharedWordCount: z.number().int().nonnegative(),
  overlapPct: z.number().min(0).max(100),
  jaccardSimilarity: z.number().min(0).max(1),
  matchReason: z.enum(['contiguous_ngram', 'jaccard_overlap', 'both']),
});
export type BorrowedWordingHit = z.infer<typeof BorrowedWordingHitSchema>;

// ── Scan & Reindex API Contracts ─────────────────────────────────────────────

export const QuoteGuardScanRequestSchema = z.object({
  sessionId: z.string().min(1).max(200).optional(),
  draftText: z.string().max(600_000),
  scopedDocIds: z.array(z.string().min(1).max(200)).max(500).optional(),
  minBorrowedWords: z.number().int().min(5).max(20).optional().default(7),
  jaccardThreshold: z.number().min(0.25).max(0.95).optional().default(0.45),
  maxHits: z.number().int().min(1).max(200).optional().default(80),
});
export type QuoteGuardScanRequest = z.infer<typeof QuoteGuardScanRequestSchema>;

export const QuoteGuardScanResultSchema = z.object({
  alteredQuotes: z.array(AlteredQuoteHitSchema),
  borrowedSpans: z.array(BorrowedWordingHitSchema),
  durationMs: z.number().nonnegative(),
  indexedDocCount: z.number().int().nonnegative(),
  scannedWordCount: z.number().int().nonnegative(),
  quotedSpanCount: z.number().int().nonnegative(),
});
export type QuoteGuardScanResult = z.infer<typeof QuoteGuardScanResultSchema>;

export const QuoteGuardReindexRequestSchema = z.object({
  sessionId: z.string().min(1).max(200).optional(),
  scopedDocIds: z.array(z.string().min(1).max(200)).max(1_000).optional(),
  force: z.boolean().optional().default(false),
});
export type QuoteGuardReindexRequest = z.infer<typeof QuoteGuardReindexRequestSchema>;

export const QuoteGuardReindexResultSchema = z.object({
  indexedDocs: z.number().int().nonnegative(),
  skippedDocs: z.number().int().nonnegative(),
  totalShingles: z.number().int().nonnegative(),
  totalRawBytes: z.number().int().nonnegative(),
  estimatedIndexBytes: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
});
export type QuoteGuardReindexResult = z.infer<typeof QuoteGuardReindexResultSchema>;

export const QuoteGuardIndexStatsSchema = z.object({
  indexedDocs: z.number().int().nonnegative(),
  totalShingles: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  lastIndexedAt: z.number().int().nullable(),
});
export type QuoteGuardIndexStats = z.infer<typeof QuoteGuardIndexStatsSchema>;

export interface QuoteGuardSettings {
  enabled: boolean;
  minBorrowedWords: number;
  jaccardThreshold: number;
}

export const DEFAULT_QUOTE_GUARD_SETTINGS: QuoteGuardSettings = {
  enabled: true,
  minBorrowedWords: 7,
  jaccardThreshold: 0.45,
};
