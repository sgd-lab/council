import { z } from 'zod';

export const TERM_COMPATIBILITIES = [
  'aligned',
  'narrower',
  'broader',
  'incompatible',
  'unclear',
] as const;

export const TermCompatibilitySchema = z.enum(TERM_COMPATIBILITIES);
export type TermCompatibility = z.infer<typeof TermCompatibilitySchema>;

export const DRIFT_TRIGGER_COMPATIBILITIES: ReadonlySet<TermCompatibility> = new Set([
  'incompatible',
  'narrower',
  'broader',
]);

export interface TermCompatibilityMeta {
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly severity: 'none' | 'info' | 'warn' | 'error';
}

export const TERM_COMPATIBILITY_META: Record<TermCompatibility, TermCompatibilityMeta> = {
  aligned: {
    label: 'Aligned',
    shortLabel: 'Aligned',
    description: 'Construct definition and measurement scope match your canonical framing.',
    severity: 'none',
  },
  narrower: {
    label: 'Narrower',
    shortLabel: 'Narrower',
    description: 'Source defines or measures a narrower subset of your construct.',
    severity: 'warn',
  },
  broader: {
    label: 'Broader',
    shortLabel: 'Broader',
    description: 'Source uses a broader umbrella construct than your definition.',
    severity: 'warn',
  },
  incompatible: {
    label: 'Incompatible',
    shortLabel: 'Incompatible',
    description: 'Source operationalizes a substantively different construct or incompatible scale.',
    severity: 'error',
  },
  unclear: {
    label: 'Unclear',
    shortLabel: 'Unclear',
    description: 'Source mentions the term without an explicit definition or measure.',
    severity: 'info',
  },
};

export const TrackedTermSchema = z.object({
  id: z.string().min(1).max(160),
  sessionId: z.string().min(1).max(160),
  term: z.string().trim().min(1).max(140),
  canonicalDefinition: z.string().max(2000).default(''),
  canonicalMeasure: z.string().max(400).default(''),
  lockedSourceDocId: z.string().max(200).nullable().default(null),
  updatedAt: z.number().int().nonnegative(),
});
export type TrackedTerm = z.infer<typeof TrackedTermSchema>;

export const TermSourceDefinitionSchema = z.object({
  id: z.string().min(1).max(180),
  termId: z.string().min(1).max(160),
  docId: z.string().min(1).max(200),
  citationLabel: z.string().min(1).max(240),
  definitionText: z.string().max(2400).default(''),
  measurementInstrument: z.string().max(400).default(''),
  compatibility: TermCompatibilitySchema.default('unclear'),
  quote: z.string().max(2400).default(''),
  page: z.number().int().positive().nullable().default(null),
});
export type TermSourceDefinition = z.infer<typeof TermSourceDefinitionSchema>;

export const TrackedTermWithSourcesSchema = TrackedTermSchema.extend({
  sourceDefinitions: z.array(TermSourceDefinitionSchema),
});
export type TrackedTermWithSources = z.infer<typeof TrackedTermWithSourcesSchema>;

export const TermDriftWarningSchema = z.object({
  id: z.string().min(1).max(200),
  termId: z.string().min(1).max(160),
  term: z.string().min(1).max(140),
  matchedTermText: z.string().min(1).max(180),
  sourceDefId: z.string().min(1).max(180),
  docId: z.string().min(1).max(200),
  citationLabel: z.string().min(1).max(240),
  citationToken: z.string().min(1).max(160),
  compatibility: z.enum(['narrower', 'broader', 'incompatible']),
  /** Character offset start inside the scanned draft markdown (inclusive). */
  from: z.number().int().nonnegative(),
  /** Character offset end inside the scanned draft markdown (exclusive). */
  to: z.number().int().nonnegative(),
  /** Term match start offset inside the scanned draft markdown (inclusive). */
  termFrom: z.number().int().nonnegative(),
  /** Term match end offset inside the scanned draft markdown (exclusive). */
  termTo: z.number().int().nonnegative(),
  /** Citation token start offset inside the scanned draft markdown (inclusive). */
  citationFrom: z.number().int().nonnegative(),
  /** Citation token end offset inside the scanned draft markdown (exclusive). */
  citationTo: z.number().int().nonnegative(),
  sentenceText: z.string().max(2400),
  canonicalDefinition: z.string().max(2000),
  canonicalMeasure: z.string().max(400),
  sourceDefinition: z.string().max(2400),
  sourceMeasure: z.string().max(400),
  sourceQuote: z.string().max(2400),
  sourcePage: z.number().int().positive().nullable(),
  suggestedClarifyingPhrase: z.string().max(600),
  /** Stable fingerprint used to persist "Ignore for This Sentence" actions cleanly. */
  sentenceKey: z.string().min(1).max(120),
});
export type TermDriftWarning = z.infer<typeof TermDriftWarningSchema>;

export const ExtractTermRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(160),
  term: z.string().trim().min(2, 'Enter a construct or term of at least 2 characters.').max(120),
  canonicalDefinition: z.string().trim().max(2000).optional(),
  canonicalMeasure: z.string().trim().max(400).optional(),
  modelId: z.string().trim().max(120).optional(),
  offlineOnly: z.boolean().optional(),
  bypassCache: z.boolean().optional(),
});
export type ExtractTermRequest = z.infer<typeof ExtractTermRequestSchema>;

export const UpdateCanonicalTermRequestSchema = z.object({
  canonicalDefinition: z.string().trim().min(1, 'Canonical definition cannot be empty.').max(2000),
  canonicalMeasure: z.string().trim().max(400).optional().default(''),
  lockedSourceDocId: z.string().trim().max(200).nullable().optional().default(null),
  modelId: z.string().trim().max(120).optional(),
  offlineOnly: z.boolean().optional(),
  bypassCache: z.boolean().optional(),
});
export type UpdateCanonicalTermRequest = z.infer<typeof UpdateCanonicalTermRequestSchema>;

export const ScanDraftRequestSchema = z.object({
  draftMarkdown: z.string().max(600_000),
  termIds: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
  ignoredSentenceKeys: z.array(z.string().trim().min(1).max(120)).max(500).optional(),
});
export type ScanDraftRequest = z.infer<typeof ScanDraftRequestSchema>;

export const ScanDraftResponseSchema = z.object({
  ok: z.literal(true),
  sessionId: z.string(),
  scannedAt: z.number().int().nonnegative(),
  scanDurationMs: z.number().nonnegative(),
  trackedTermCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  warnings: z.array(TermDriftWarningSchema),
});
export type ScanDraftResponse = z.infer<typeof ScanDraftResponseSchema>;

export const ListTermsResponseSchema = z.object({
  ok: z.literal(true),
  sessionId: z.string(),
  terms: z.array(TrackedTermWithSourcesSchema),
  warnings: z.array(TermDriftWarningSchema),
  suggestedTerms: z.array(z.string()),
});
export type ListTermsResponse = z.infer<typeof ListTermsResponseSchema>;

export const ExtractTermResponseSchema = z.object({
  ok: z.literal(true),
  term: TrackedTermWithSourcesSchema,
  warnings: z.array(TermDriftWarningSchema),
  retrievedPassageCount: z.number().int().nonnegative(),
  cacheHit: z.boolean(),
});
export type ExtractTermResponse = z.infer<typeof ExtractTermResponseSchema>;

export const UpdateCanonicalTermResponseSchema = z.object({
  ok: z.literal(true),
  term: TrackedTermWithSourcesSchema,
  warnings: z.array(TermDriftWarningSchema),
  reclassifiedCount: z.number().int().nonnegative(),
  cacheHits: z.number().int().nonnegative(),
});
export type UpdateCanonicalTermResponse = z.infer<typeof UpdateCanonicalTermResponseSchema>;
