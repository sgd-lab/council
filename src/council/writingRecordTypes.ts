import { z } from 'zod';

/**
 * Mandatory honest framing caveat that MUST appear in every UI header
 * and every exported AI-Use Disclosure Statement / Writing Record packet.
 */
export const WRITING_RECORD_HONESTY_CAVEAT =
  'This local writing record is supporting process evidence compiled from editor sessions, not cryptographic proof of authorship.';

export const WRITING_ORIGINS = [
  'typed',
  'pasted',
  'ai_drafted',
  'ai_edited',
  'imported',
] as const;

export type WritingOrigin = (typeof WRITING_ORIGINS)[number];

export const WritingOriginSchema = z.enum(WRITING_ORIGINS);

export const DISCLOSURE_TEMPLATE_IDS = [
  'university_thesis',
  'journal_elsevier_nature',
  'apa_mla_methodology',
  'plain_language',
] as const;

export type DisclosureTemplateId = (typeof DISCLOSURE_TEMPLATE_IDS)[number];

export const DisclosureTemplateIdSchema = z.enum(DISCLOSURE_TEMPLATE_IDS);

export const WRITING_RECORD_EXPORT_FORMATS = ['json', 'md', 'html'] as const;

export type WritingRecordExportFormat = (typeof WRITING_RECORD_EXPORT_FORMATS)[number];

export const WritingRecordExportFormatSchema = z.enum(WRITING_RECORD_EXPORT_FORMATS);

/**
 * Compact 30-second / paragraph delta window flushed asynchronously from
 * the TipTap WritingRecordExtension or external AI-action emitters.
 */
export const WritingRecordEventInputSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  createdAt: z.number().int().min(0).max(9_999_999_999_999).optional(),
  durationMs: z.number().int().min(0).max(3_600_000).default(0),
  origin: WritingOriginSchema,
  wordsAdded: z.number().int().min(0).max(500_000).default(0),
  wordsDeleted: z.number().int().min(0).max(500_000).default(0),
  charsAdded: z.number().int().min(0).max(5_000_000).default(0),
  pasteCharCount: z.number().int().min(0).max(5_000_000).optional(),
  sectionHeading: z.string().trim().max(240).default(''),
  modelId: z.string().trim().max(120).default(''),
  promptSummary: z.string().trim().max(300).default(''),
  contentSha256: z.string().trim().max(128).default(''),
});

export type WritingRecordEventInput = z.infer<typeof WritingRecordEventInputSchema>;

export const WritingRecordBatchRequestSchema = z.object({
  events: z.array(WritingRecordEventInputSchema).min(1).max(200),
});

export type WritingRecordBatchRequest = z.infer<typeof WritingRecordBatchRequestSchema>;

export interface WritingRecordEventRecord {
  id: string;
  sessionId: string;
  createdAt: number;
  durationMs: number;
  origin: WritingOrigin;
  wordsAdded: number;
  wordsDeleted: number;
  charsAdded: number;
  sectionHeading: string;
  modelId: string;
  promptSummary: string;
  contentSha256: string;
  prevHash: string;
  chainHash: string;
}

export interface WritingRecordRevisionLink {
  revisionId: string;
  revisionNumber: number;
  label: string;
  createdAt: number;
}

export interface WritingRecordTimelineItem extends WritingRecordEventRecord {
  linkedRevision: WritingRecordRevisionLink | null;
}

export interface DailyActivityBucket {
  /** YYYY-MM-DD (UTC) */
  date: string;
  typed: number;
  pasted: number;
  ai_drafted: number;
  ai_edited: number;
  imported: number;
  activeMinutes: number;
  eventCount: number;
}

export interface WritingRecordChainStatus {
  valid: boolean;
  checkedCount: number;
  brokenAtEventId?: string;
  latestHash: string;
}

export interface WritingOriginWordBreakdown {
  typed: number;
  pasted: number;
  ai_drafted: number;
  ai_edited: number;
  imported: number;
}

export interface WritingRecordSummary {
  sessionId: string;
  totalEvents: number;
  sessionCount: number;
  totalActiveMinutes: number;
  totalWordsAdded: number;
  totalWordsDeleted: number;
  netWords: number;
  pctTyped: number;
  pctPasted: number;
  pctAiDrafted: number;
  pctAiEdited: number;
  pctImported: number;
  wordsByOrigin: WritingOriginWordBreakdown;
  firstEventAt: number | null;
  lastEventAt: number | null;
  dailyBuckets: DailyActivityBucket[];
  modelsUsed: string[];
  aiActionsUsed: string[];
  estimatedStorageBytes: number;
  chainIntegrity: WritingRecordChainStatus;
  caveat: string;
}

export interface WritingRecordTimelineResponse {
  ok: true;
  sessionId: string;
  items: WritingRecordTimelineItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface WritingRecordSummaryResponse {
  ok: true;
  summary: WritingRecordSummary;
}

export interface WritingRecordBatchResponse {
  ok: true;
  insertedCount: number;
  summary: WritingRecordSummary;
}

export interface DisclosureStatementOptions {
  template: DisclosureTemplateId;
  manuscriptTitle?: string;
  authorName?: string;
  institutionOrVenue?: string;
  customTasksNote?: string;
  toolName?: string;
}

export interface GeneratedDisclosureStatement {
  template: DisclosureTemplateId;
  templateLabel: string;
  heading: string;
  body: string;
  markdown: string;
  caveat: string;
  generatedAtIso: string;
  hasRecordedAiUse: boolean;
}

export const WRITING_RECORD_TIMELINE_QUERY_SCHEMA = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  origin: z.enum(['all', ...WRITING_ORIGINS]).default('all'),
  order: z.enum(['asc', 'desc']).default('desc'),
  search: z.string().trim().max(160).default(''),
});

export const WRITING_RECORD_EXPORT_QUERY_SCHEMA = z.object({
  format: WritingRecordExportFormatSchema.default('md'),
  template: DisclosureTemplateIdSchema.default('university_thesis'),
  download: z
    .union([z.literal('1'), z.literal('0'), z.literal('true'), z.literal('false')])
    .optional(),
  manuscriptTitle: z.string().trim().max(240).optional(),
  authorName: z.string().trim().max(160).optional(),
  institutionOrVenue: z.string().trim().max(200).optional(),
  customTasksNote: z.string().trim().max(500).optional(),
});
