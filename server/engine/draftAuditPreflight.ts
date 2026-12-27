import {
  computeDraftAuditSourceSummary,
  type DraftAuditDropMatchBatchResponse,
  type DraftAuditDropMatchResultItem,
  type DraftAuditExistenceVerdict,
  type DraftAuditPreflightStreamEvent,
  type DraftAuditSourceMatchMethod,
  type DraftAuditSourceRecord,
  type DraftAuditSourceStatus,
  type DraftAuditSourceSummary,
} from '../../src/council/draftAuditTypes';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import {
  lookupCrossrefDoiMetadata,
  normalizeArxivId,
  resolveOpenAccessFullText,
  runAcademicSearchProvider,
  searchPubMed,
  type CrossrefDoiLookupResult,
  type OpenAccessFullTextResolution,
} from '../academicSearch';
import { isAirGapEnabled } from '../airGapGuard';
import { getCouncilSession } from '../councilEngine';
import { parseDocumentBuffer } from '../documentParser';
import {
  getDraftAuditById,
  getDraftAuditSourceById,
  listDraftAuditSources,
  requeueAuditItemsForMatchedSource,
  updateDraftAuditSource,
  type UpdateDraftAuditSourcePatch,
} from '../draftAuditDb';
import { fetchRemoteDocumentBuffer, isPdfBuffer, safeSlugFilename } from '../importers';
import {
  findLibraryDocumentByDoi,
  listLibraryDocuments,
  setDocumentCouncilLink,
  type LibraryDocumentDetailFull,
  type LibraryDocumentFull,
} from '../libraryDb';
import { ingestLibraryDocument } from '../ragVault';
import { tokenizeForRetrieval } from '../verification/passageRetriever';
import {
  normalizeDoiClean,
  normalizeTitleForComparison,
  type AcademicPaperHit,
} from './draftAuditEngine';
import {
  computeStableHash,
  featureRuntime,
  isAbortError,
  mapWithConcurrency,
  type FeatureRuntime,
} from './featureRuntime';

export const PREFLIGHT_CONCURRENCY = 4;
const PREFLIGHT_CACHE_VERSION = 'v1';
const MAX_REMOTE_OA_PDF_BYTES = 22 * 1024 * 1024;
const MAX_DROPPED_PDF_BYTES = 25 * 1024 * 1024;

export interface DraftAuditPreflightDeps {
  getSession?: (sessionId: string) => CouncilSession | null | undefined;
  listLibraryDocs?: (councilId?: string) => LibraryDocumentFull[];
  findLibraryDocByDoi?: (doi: string) => LibraryDocumentFull | null;
  linkDocToCouncil?: (docId: string, councilId: string, linked: boolean) => void;
  isAirGapActive?: () => boolean;
  lookupCrossrefDoi?: (
    doi: string,
    signal?: AbortSignal,
  ) => Promise<CrossrefDoiLookupResult | null>;
  searchProvider?: (
    provider: 'openalex' | 'crossref' | 'arxiv',
    query: string,
    limit: number,
    signal?: AbortSignal,
  ) => Promise<AcademicPaperHit[]>;
  searchPubMedQuery?: (
    query: string,
    limit: number,
    signal?: AbortSignal,
  ) => Promise<AcademicPaperHit[]>;
  resolveOpenAccess?: (
    params: {
      doi?: string;
      arxivId?: string;
      pmid?: string;
      title?: string;
      authors?: string[];
      year?: number;
    },
    opts?: { signal?: AbortSignal },
  ) => Promise<OpenAccessFullTextResolution | null>;
  fetchRemoteBuffer?: (
    url: string,
    maxBytes?: number,
    signal?: AbortSignal,
  ) => Promise<{ buffer: Buffer; contentType: string; finalUrl: string } | null>;
  ingestDocument?: (
    file: { originalname: string; mimetype: string; buffer: Buffer; size: number },
    options: {
      councilId?: string | null;
      title?: string;
      authors?: string[];
      year?: number;
      doi?: string;
      arxivId?: string;
      pmid?: string;
      sourceUrl?: string;
      tags?: string[];
    },
  ) => Promise<Pick<LibraryDocumentDetailFull, 'id' | 'title' | 'doi' | 'authors' | 'year'>>;
  parsePdfBuffer?: (
    buffer: Buffer,
    options: { docId: string; filename: string; mimeType?: string },
  ) => Promise<{
    title?: string;
    pages: ReadonlyArray<{ pageNumber: number; text: string }>;
  }>;
  runtime?: FeatureRuntime;
  concurrency?: number;
}

export interface RunPreflightOptions {
  offlineOnly?: boolean;
  autoFetchOa?: boolean;
  forceRecheck?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: DraftAuditPreflightStreamEvent) => void;
  deps?: DraftAuditPreflightDeps;
}

export interface DroppedPdfInput {
  originalname: string;
  mimetype?: string;
  buffer: Buffer;
}

export interface MatchDroppedPdfsOptions {
  targetSourceId?: string;
  signal?: AbortSignal;
  deps?: DraftAuditPreflightDeps;
}

interface ExternalVerificationOutcome {
  existenceVerdict: DraftAuditExistenceVerdict;
  existenceReason: string;
  canonicalTitle: string | null;
  canonicalAuthors: string[];
  canonicalYear: number | null;
  canonicalVenue: string | null;
  canonicalDoi: string | null;
  canonicalArxivId: string | null;
  canonicalPmid: string | null;
  landingUrl: string | null;
}

function resolveDefaultPreflightDeps(deps?: DraftAuditPreflightDeps) {
  return {
    getSession: deps?.getSession ?? ((sid: string) => getCouncilSession(sid)),
    listLibraryDocs:
      deps?.listLibraryDocs ??
      ((councilId?: string) => {
        const scoped = councilId ? listLibraryDocuments({ councilId }) : [];
        const all = listLibraryDocuments({});
        const seen = new Set(scoped.map((d) => d.id));
        return [...scoped, ...all.filter((d) => !seen.has(d.id))];
      }),
    findLibraryDocByDoi: deps?.findLibraryDocByDoi ?? findLibraryDocumentByDoi,
    linkDocToCouncil:
      deps?.linkDocToCouncil ??
      ((docId: string, councilId: string, linked: boolean) => {
        try {
          setDocumentCouncilLink(docId, councilId, linked);
        } catch {
          // non-fatal link error
        }
      }),
    isAirGapActive: deps?.isAirGapActive ?? isAirGapEnabled,
    lookupCrossrefDoi:
      deps?.lookupCrossrefDoi ??
      ((doi: string, signal?: AbortSignal) => lookupCrossrefDoiMetadata(doi, { signal })),
    searchProvider:
      deps?.searchProvider ??
      ((provider: 'openalex' | 'crossref' | 'arxiv', query: string, limit: number, signal?: AbortSignal) =>
        runAcademicSearchProvider(provider, query, limit, signal)),
    searchPubMedQuery:
      deps?.searchPubMedQuery ??
      ((query: string, limit: number, signal?: AbortSignal) => searchPubMed(query, limit, signal)),
    resolveOpenAccess:
      deps?.resolveOpenAccess ??
      ((params, opts) => resolveOpenAccessFullText(params, opts?.signal)),
    fetchRemoteBuffer: deps?.fetchRemoteBuffer ?? fetchRemoteDocumentBuffer,
    ingestDocument:
      deps?.ingestDocument ??
      ((file, options) => ingestLibraryDocument(file, options)),
    parsePdfBuffer:
      deps?.parsePdfBuffer ??
      ((buffer, options) => parseDocumentBuffer(buffer, options)),
    runtime: deps?.runtime ?? featureRuntime,
    concurrency: Math.max(1, Math.min(6, deps?.concurrency ?? PREFLIGHT_CONCURRENCY)),
  };
}

// ── Text & Metadata Matching Utilities ───────────────────────────────────────

function extractSurname(raw: string): string {
  const cleaned = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\bet\s+al\.?/gi, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.includes(',')) {
    const before = cleaned.split(',')[0].trim();
    const parts = before.split(/\s+/).filter(Boolean);
    return (parts[parts.length - 1] ?? '').toLowerCase().replace(/[^a-z-]/g, '');
  }
  const words = cleaned
    .split(/\s+/)
    .filter((w) => w.length > 1 && !/^[A-Z]\.?$/.test(w));
  const last = words[words.length - 1] ?? '';
  return last.toLowerCase().replace(/[^a-z-]/g, '');
}

function extractSurnameSet(authors: ReadonlyArray<string>): Set<string> {
  const out = new Set<string>();
  for (const a of authors) {
    const s = extractSurname(a);
    if (s.length >= 2) out.add(s);
  }
  return out;
}

export function computeTitleSimilarity(titleA: string | null | undefined, titleB: string | null | undefined): number {
  const normA = normalizeTitleForComparison(titleA ?? '');
  const normB = normalizeTitleForComparison(titleB ?? '');
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;
  if (
    normA.length >= 16 &&
    normB.length >= 16 &&
    (normA.includes(normB) || normB.includes(normA))
  ) {
    return 0.92;
  }

  const toksA = new Set(tokenizeForRetrieval(normA));
  const toksB = new Set(tokenizeForRetrieval(normB));
  if (toksA.size === 0 || toksB.size === 0) return 0;

  let inter = 0;
  for (const t of toksA) {
    if (toksB.has(t)) inter += 1;
  }
  if (inter === 0) return 0;
  const jaccard = inter / (toksA.size + toksB.size - inter);
  const minRecall = inter / Math.min(toksA.size, toksB.size);
  // Blend Jaccard and subset recall so omitted subtitles don't tank similarity
  return Math.min(1, jaccard * 0.65 + minRecall * 0.35);
}

function hasAuthorOverlap(
  draftAuthors: ReadonlyArray<string>,
  candidateAuthors: ReadonlyArray<string>,
): boolean {
  const setA = extractSurnameSet(draftAuthors);
  const setB = extractSurnameSet(candidateAuthors);
  if (setA.size === 0 || setB.size === 0) return false;
  for (const s of setA) {
    if (setB.has(s)) return true;
  }
  return false;
}

function scoreSourceAgainstCandidate(
  source: Pick<
    DraftAuditSourceRecord,
    'parsedTitle' | 'parsedAuthors' | 'parsedYear' | 'parsedDoi' | 'parsedArxivId' | 'parsedPmid'
  >,
  candidate: {
    title?: string | null;
    authors?: ReadonlyArray<string>;
    year?: number | null;
    doi?: string | null;
    arxivId?: string | null;
    pmid?: string | null;
  },
): number {
  const srcDoi = normalizeDoiClean(source.parsedDoi);
  const candDoi = normalizeDoiClean(candidate.doi);
  if (srcDoi && candDoi && srcDoi === candDoi) return 1.0;

  const srcArxiv = source.parsedArxivId ? normalizeArxivId(source.parsedArxivId) : undefined;
  const candArxiv = candidate.arxivId ? normalizeArxivId(candidate.arxivId) : undefined;
  if (srcArxiv && candArxiv && srcArxiv === candArxiv) return 0.99;

  if (source.parsedPmid && candidate.pmid && source.parsedPmid.trim() === candidate.pmid.trim()) {
    return 0.99;
  }

  const titleSim = computeTitleSimilarity(source.parsedTitle, candidate.title);
  const authorHit = hasAuthorOverlap(source.parsedAuthors, candidate.authors ?? []);
  const yearDiff =
    typeof source.parsedYear === 'number' && typeof candidate.year === 'number'
      ? Math.abs(source.parsedYear - candidate.year)
      : null;

  let score = titleSim * 0.72;
  if (authorHit) score += 0.20;
  if (yearDiff === 0) score += 0.10;
  else if (yearDiff === 1) score += 0.05;
  else if (yearDiff !== null && yearDiff >= 5 && titleSim < 0.75) score -= 0.12;

  return Math.max(0, Math.min(1, score));
}

function isSubstantiveLibraryFullTextDoc(doc: LibraryDocumentFull): boolean {
  return doc.chunkCount > 0 || doc.wordCount >= 120 || doc.hasFile;
}

function isGenericInlineTitle(title: string | null | undefined): boolean {
  if (!title) return true;
  const t = title.trim();
  return (
    t.length < 10 ||
    /^inline\s+(?:doi|arxiv|pmid)\b/i.test(t) ||
    /^10\.\d{4,9}\//.test(t)
  );
}

// ── Local Library & Session Matching ─────────────────────────────────────────

interface LocalSourceMatch {
  doc: LibraryDocumentFull | null;
  evidence: EvidenceRecord | null;
  matchedVia: DraftAuditSourceMatchMethod;
  confidence: number;
}

function findLocalSourceMatch(
  source: DraftAuditSourceRecord,
  libraryDocs: ReadonlyArray<LibraryDocumentFull>,
  session: CouncilSession | null | undefined,
  findLibraryDocByDoiFn: (doi: string) => LibraryDocumentFull | null,
): LocalSourceMatch | null {
  const doisToCheck = Array.from(
    new Set(
      [source.canonicalDoi, source.parsedDoi]
        .map((d) => normalizeDoiClean(d))
        .filter((v): v is string => Boolean(v)),
    ),
  );

  // 1. Exact DOI match in Library Vault
  for (const doi of doisToCheck) {
    const byDoi =
      libraryDocs.find((d) => normalizeDoiClean(d.doi) === doi) ??
      findLibraryDocByDoiFn(doi);
    if (byDoi && isSubstantiveLibraryFullTextDoc(byDoi)) {
      return { doc: byDoi, evidence: null, matchedVia: 'library_doi', confidence: 1.0 };
    }
  }

  // 2. Exact arXiv ID match in Library Vault
  const normArxiv = source.parsedArxivId ? normalizeArxivId(source.parsedArxivId) : undefined;
  if (normArxiv) {
    const byArxiv = libraryDocs.find(
      (d) =>
        d.arxivId &&
        normalizeArxivId(d.arxivId) === normArxiv &&
        isSubstantiveLibraryFullTextDoc(d),
    );
    if (byArxiv) {
      return { doc: byArxiv, evidence: null, matchedVia: 'library_arxiv', confidence: 0.99 };
    }
  }

  // 3. Exact PMID match in Library Vault
  if (source.parsedPmid) {
    const targetPmid = source.parsedPmid.trim();
    const byPmid = libraryDocs.find(
      (d) => d.pmid?.trim() === targetPmid && isSubstantiveLibraryFullTextDoc(d),
    );
    if (byPmid) {
      return { doc: byPmid, evidence: null, matchedVia: 'library_pmid', confidence: 0.99 };
    }
  }

  // 4. Fuzzy title + author + year match across Library Vault
  let bestDoc: { doc: LibraryDocumentFull; score: number } | null = null;
  for (const doc of libraryDocs) {
    if (!isSubstantiveLibraryFullTextDoc(doc)) continue;
    const score = scoreSourceAgainstCandidate(source, {
      title: doc.title,
      authors: doc.authors,
      year: doc.year,
      doi: doc.doi,
      arxivId: doc.arxivId,
      pmid: doc.pmid,
    });
    if (score >= 0.62 && (!bestDoc || score > bestDoc.score)) {
      bestDoc = { doc, score };
    }
  }
  if (bestDoc) {
    return {
      doc: bestDoc.doc,
      evidence: null,
      matchedVia: 'library_fuzzy',
      confidence: bestDoc.score,
    };
  }

  // 5. Session evidence linked to a Library doc (or carrying full-text excerpt)
  for (const ev of session?.evidence ?? []) {
    const score = scoreSourceAgainstCandidate(source, {
      title: ev.title,
      authors: ev.authors,
      year: ev.publicationYear,
      doi: ev.doi,
      arxivId: ev.arxivId,
      pmid: ev.pmid,
    });
    if (score >= 0.65) {
      if (ev.vaultDocId) {
        const linkedDoc = libraryDocs.find((d) => d.id === ev.vaultDocId) ?? null;
        if (linkedDoc && isSubstantiveLibraryFullTextDoc(linkedDoc)) {
          return {
            doc: linkedDoc,
            evidence: ev,
            matchedVia: 'session_evidence',
            confidence: score,
          };
        }
      }
      if ((ev.fullTextExcerpt ?? '').trim().length >= 500) {
        return {
          doc: null,
          evidence: ev,
          matchedVia: 'session_evidence',
          confidence: score,
        };
      }
    }
  }

  return null;
}

// ── External Academic Index Existence Verification ───────────────────────────

async function searchBestAcademicMatch(
  source: DraftAuditSourceRecord,
  deps: ReturnType<typeof resolveDefaultPreflightDeps>,
  signal?: AbortSignal,
): Promise<{ hit: AcademicPaperHit; score: number; provider: string } | null> {
  const titleQuery = !isGenericInlineTitle(source.parsedTitle) ? source.parsedTitle!.trim() : '';
  const firstAuthor = source.parsedAuthors[0] ? extractSurname(source.parsedAuthors[0]) : '';
  const queryParts = [titleQuery, firstAuthor, source.parsedYear ?? '']
    .map((p) => String(p).trim())
    .filter(Boolean);
  const query = queryParts.join(' ').slice(0, 220);

  const candidates: Array<{ hit: AcademicPaperHit; provider: string }> = [];

  if (source.parsedArxivId) {
    try {
      const arxivHits = await deps.searchProvider('arxiv', source.parsedArxivId, 3, signal);
      for (const hit of arxivHits) candidates.push({ hit, provider: 'arxiv' });
      const exactArxiv = pickBestHit(source, candidates);
      if (exactArxiv && exactArxiv.score >= 0.88) {
        return exactArxiv;
      }
    } catch {
      // continue to other providers
    }
  }

  if (source.parsedPmid) {
    try {
      const pmHits = await deps.searchPubMedQuery(source.parsedPmid, 3, signal);
      for (const hit of pmHits) candidates.push({ hit, provider: 'pubmed' });
      const exactPmid = pickBestHit(source, candidates);
      if (exactPmid && exactPmid.score >= 0.88) {
        return exactPmid;
      }
    } catch {
      // continue
    }
  }

  if (query.length >= 6) {
    const providerOrder: Array<'openalex' | 'crossref' | 'arxiv'> = ['openalex', 'crossref'];
    if (source.parsedArxivId) providerOrder.push('arxiv');

    for (const provider of providerOrder) {
      if (signal?.aborted) break;
      try {
        const hits = await deps.searchProvider(provider, query, 5, signal);
        for (const hit of hits) candidates.push({ hit, provider });
        // Early stop if we already got a strong hit
        const bestSoFar = pickBestHit(source, candidates);
        if (bestSoFar && bestSoFar.score >= 0.72) {
          return bestSoFar;
        }
      } catch {
        // continue to next provider
      }
    }

    // Also try PubMed if no strong match yet
    if (!signal?.aborted) {
      try {
        const pmHits = await deps.searchPubMedQuery(query, 4, signal);
        for (const hit of pmHits) candidates.push({ hit, provider: 'pubmed' });
      } catch {
        // non-fatal
      }
    }
  }

  return pickBestHit(source, candidates);
}

function pickBestHit(
  source: DraftAuditSourceRecord,
  candidates: ReadonlyArray<{ hit: AcademicPaperHit; provider: string }>,
): { hit: AcademicPaperHit; score: number; provider: string } | null {
  let best: { hit: AcademicPaperHit; score: number; provider: string } | null = null;
  for (const entry of candidates) {
    const score = scoreSourceAgainstCandidate(source, {
      title: entry.hit.title,
      authors: entry.hit.authors,
      year: entry.hit.publicationYear,
      doi: entry.hit.doi,
      arxivId: entry.hit.arxivId,
      pmid: entry.hit.pmid,
    });

    const titleSim = computeTitleSimilarity(source.parsedTitle, entry.hit.title);
    const authorHit = hasAuthorOverlap(source.parsedAuthors, entry.hit.authors);
    const idExact =
      (source.parsedArxivId &&
        entry.hit.arxivId &&
        normalizeArxivId(source.parsedArxivId) === normalizeArxivId(entry.hit.arxivId)) ||
      (source.parsedPmid &&
        entry.hit.pmid &&
        source.parsedPmid.trim() === entry.hit.pmid.trim());

    const isCredible =
      Boolean(idExact) ||
      (isGenericInlineTitle(source.parsedTitle) && score >= 0.6) ||
      titleSim >= 0.56 ||
      (titleSim >= 0.40 && authorHit && score >= 0.54);

    if (isCredible && (!best || score > best.score)) {
      best = { hit: entry.hit, score, provider: entry.provider };
    }
  }
  return best;
}

async function verifySourceExistenceExternal(
  source: DraftAuditSourceRecord,
  deps: ReturnType<typeof resolveDefaultPreflightDeps>,
  signal?: AbortSignal,
): Promise<ExternalVerificationOutcome> {
  const cacheHash = computeStableHash([
    source.parsedDoi ?? '',
    source.parsedArxivId ?? '',
    source.parsedPmid ?? '',
    normalizeTitleForComparison(source.parsedTitle ?? ''),
    source.parsedAuthors.join('|').toLowerCase(),
    String(source.parsedYear ?? ''),
  ]);

  const computed = await deps.runtime.getOrCompute<ExternalVerificationOutcome>(
    {
      feature: 'draft_audit_source_existence',
      contentHash: cacheHash,
      version: PREFLIGHT_CACHE_VERSION,
      modelId: 'deterministic-indexes',
      signal,
      timeoutMs: 25_000,
    },
    async () => {
      const parsedDoi = normalizeDoiClean(source.parsedDoi);

      // Branch 1: Explicit DOI present -> verify DOI directly in Crossref first
      if (parsedDoi) {
        let cr: CrossrefDoiLookupResult | null = null;
        try {
          cr = await deps.lookupCrossrefDoi(parsedDoi, signal);
        } catch {
          cr = null;
        }

        if (cr?.found) {
          const crAuthors = cr.authors ?? [];
          const hasDraftTitle = !isGenericInlineTitle(source.parsedTitle);
          const titleSim = hasDraftTitle
            ? computeTitleSimilarity(source.parsedTitle, cr.title)
            : 1.0;
          const authorHit =
            source.parsedAuthors.length > 0 && crAuthors.length > 0
              ? hasAuthorOverlap(source.parsedAuthors, crAuthors)
              : true;

          // Flag DOI mismatch when DOI resolves to a clearly different paper!
          if (hasDraftTitle && titleSim < 0.28 && !authorHit) {
            return {
              existenceVerdict: 'doi_mismatch',
              existenceReason: `DOI ${parsedDoi} resolves in Crossref to "${cr.title || 'Untitled'}" (${cr.publicationYear ?? 'n.d.'}), which does not match your draft reference "${source.parsedTitle}".`,
              canonicalTitle: cr.title || null,
              canonicalAuthors: crAuthors,
              canonicalYear: cr.publicationYear ?? null,
              canonicalVenue: cr.venue ?? null,
              canonicalDoi: normalizeDoiClean(cr.doi) ?? parsedDoi,
              canonicalArxivId: null,
              canonicalPmid: null,
              landingUrl: cr.url ?? `https://doi.org/${parsedDoi}`,
            };
          }

          return {
            existenceVerdict: 'verified_real',
            existenceReason: `Verified in Crossref (${parsedDoi}).`,
            canonicalTitle: cr.title || source.parsedTitle,
            canonicalAuthors: crAuthors.length > 0 ? crAuthors : source.parsedAuthors,
            canonicalYear: cr.publicationYear ?? source.parsedYear,
            canonicalVenue: cr.venue ?? null,
            canonicalDoi: normalizeDoiClean(cr.doi) ?? parsedDoi,
            canonicalArxivId: source.parsedArxivId,
            canonicalPmid: source.parsedPmid,
            landingUrl: cr.url ?? `https://doi.org/${parsedDoi}`,
          };
        }

        // DOI did not resolve in Crossref -> check if the title exists under a DIFFERENT DOI!
        const fallbackHit = await searchBestAcademicMatch(source, deps, signal);
        if (fallbackHit) {
          const hitDoi = normalizeDoiClean(fallbackHit.hit.doi);
          if (hitDoi && hitDoi !== parsedDoi) {
            return {
              existenceVerdict: 'doi_mismatch',
              existenceReason: `DOI ${parsedDoi} was not found in Crossref, but "${fallbackHit.hit.title}" exists in ${fallbackHit.provider} under DOI ${hitDoi}.`,
              canonicalTitle: fallbackHit.hit.title || null,
              canonicalAuthors: fallbackHit.hit.authors ?? [],
              canonicalYear: fallbackHit.hit.publicationYear ?? null,
              canonicalVenue: fallbackHit.hit.venue ?? null,
              canonicalDoi: hitDoi,
              canonicalArxivId: fallbackHit.hit.arxivId ?? source.parsedArxivId,
              canonicalPmid: fallbackHit.hit.pmid ?? source.parsedPmid,
              landingUrl: fallbackHit.hit.url ?? null,
            };
          }
          return {
            existenceVerdict: 'verified_real',
            existenceReason: `Verified via ${fallbackHit.provider}.`,
            canonicalTitle: fallbackHit.hit.title || source.parsedTitle,
            canonicalAuthors:
              fallbackHit.hit.authors.length > 0 ? fallbackHit.hit.authors : source.parsedAuthors,
            canonicalYear: fallbackHit.hit.publicationYear ?? source.parsedYear,
            canonicalVenue: fallbackHit.hit.venue ?? null,
            canonicalDoi: hitDoi ?? parsedDoi,
            canonicalArxivId: fallbackHit.hit.arxivId ?? source.parsedArxivId,
            canonicalPmid: fallbackHit.hit.pmid ?? source.parsedPmid,
            landingUrl: fallbackHit.hit.url ?? null,
          };
        }

        return {
          existenceVerdict: 'not_found',
          existenceReason: `DOI ${parsedDoi} did not resolve in Crossref, and no matching paper was found in OpenAlex, PubMed, or arXiv.`,
          canonicalTitle: null,
          canonicalAuthors: [],
          canonicalYear: null,
          canonicalVenue: null,
          canonicalDoi: null,
          canonicalArxivId: null,
          canonicalPmid: null,
          landingUrl: null,
        };
      }

      // Branch 2: No DOI -> search arXiv / PubMed / OpenAlex / Crossref
      const best = await searchBestAcademicMatch(source, deps, signal);
      if (best) {
        return {
          existenceVerdict: 'verified_real',
          existenceReason: `Verified in ${best.provider} (match ${(best.score * 100).toFixed(0)}%).`,
          canonicalTitle: best.hit.title || source.parsedTitle,
          canonicalAuthors:
            best.hit.authors.length > 0 ? best.hit.authors : source.parsedAuthors,
          canonicalYear: best.hit.publicationYear ?? source.parsedYear,
          canonicalVenue: best.hit.venue ?? null,
          canonicalDoi: normalizeDoiClean(best.hit.doi) ?? null,
          canonicalArxivId: best.hit.arxivId ?? source.parsedArxivId,
          canonicalPmid: best.hit.pmid ?? source.parsedPmid,
          landingUrl: best.hit.url ?? null,
        };
      }

      return {
        existenceVerdict: 'not_found',
        existenceReason:
          'No matching publication found across Crossref, OpenAlex, PubMed, or arXiv. Check for typos, unpublished manuscripts, or fabricated citations.',
        canonicalTitle: null,
        canonicalAuthors: [],
        canonicalYear: null,
        canonicalVenue: null,
        canonicalDoi: null,
        canonicalArxivId: null,
        canonicalPmid: null,
        landingUrl: null,
      };
    },
  );
  return computed.value;
}

// ── Single-Source Preflight Worker ───────────────────────────────────────────

async function evaluateSinglePreflightSource(
  source: DraftAuditSourceRecord,
  context: {
    auditId: string;
    sessionId: string;
    session: CouncilSession | null | undefined;
    libraryDocs: LibraryDocumentFull[];
    offline: boolean;
    autoFetchOa: boolean;
    signal?: AbortSignal;
    deps: ReturnType<typeof resolveDefaultPreflightDeps>;
  },
): Promise<DraftAuditSourceRecord> {
  const { auditId, sessionId, session, libraryDocs, offline, autoFetchOa, signal, deps } = context;

  // Step 1: Check local Library Vault & session evidence first (always works offline)
  const localHit = findLocalSourceMatch(source, libraryDocs, session, deps.findLibraryDocByDoi);
  if (localHit) {
    if (localHit.doc) {
      deps.linkDocToCouncil(localHit.doc.id, sessionId, true);
    }
    const patch: UpdateDraftAuditSourcePatch = {
      status: 'in_library',
      existenceVerdict: 'verified_real',
      existenceReason: localHit.doc
        ? `Matched full-text document in your Library (${localHit.matchedVia.replace('_', ' ')}).`
        : 'Matched full-text session evidence.',
      libraryDocId: localHit.doc?.id ?? null,
      matchedVia: localHit.matchedVia,
      canonicalTitle: localHit.doc?.title ?? localHit.evidence?.title ?? source.parsedTitle,
      canonicalAuthors:
        localHit.doc?.authors?.length
          ? localHit.doc.authors
          : localHit.evidence?.authors?.length
            ? localHit.evidence.authors
            : source.parsedAuthors,
      canonicalYear:
        localHit.doc?.year ?? localHit.evidence?.publicationYear ?? source.parsedYear,
      canonicalVenue: localHit.evidence?.venue ?? source.canonicalVenue,
      canonicalDoi:
        normalizeDoiClean(localHit.doc?.doi ?? localHit.evidence?.doi) ?? source.parsedDoi,
    };
    return updateDraftAuditSource(source.id, patch) ?? { ...source, ...patch };
  }

  // Step 2: Respect offlineOnly / Air-Gap mode
  if (offline) {
    const patch: UpdateDraftAuditSourcePatch = {
      status: 'unchecked_offline',
      existenceVerdict: 'unchecked_offline',
      existenceReason: deps.isAirGapActive()
        ? 'Air-Gap mode is active — external index lookup and OA PDF fetching were skipped.'
        : 'Offline / Local Library mode enabled — skipped external index lookup.',
    };
    return updateDraftAuditSource(source.id, patch) ?? { ...source, ...patch };
  }

  // Step 3: Verify existence against academic indexes (Crossref, OpenAlex, PubMed, arXiv)
  const verified = await verifySourceExistenceExternal(source, deps, signal);

  if (verified.existenceVerdict !== 'verified_real') {
    const patch: UpdateDraftAuditSourcePatch = {
      status: 'flagged_nonexistent',
      existenceVerdict: verified.existenceVerdict,
      existenceReason: verified.existenceReason,
      canonicalTitle: verified.canonicalTitle,
      canonicalAuthors: verified.canonicalAuthors,
      canonicalYear: verified.canonicalYear,
      canonicalVenue: verified.canonicalVenue,
      canonicalDoi: verified.canonicalDoi,
      oaPdfUrl: verified.landingUrl,
    };
    return updateDraftAuditSource(source.id, patch) ?? { ...source, ...patch };
  }

  // Re-check local Library using newly discovered canonical DOI/title (in case draft lacked DOI)
  const enrichedSource: DraftAuditSourceRecord = {
    ...source,
    canonicalTitle: verified.canonicalTitle,
    canonicalAuthors: verified.canonicalAuthors,
    canonicalYear: verified.canonicalYear,
    canonicalVenue: verified.canonicalVenue,
    canonicalDoi: verified.canonicalDoi,
  };
  const postVerifyLocal = findLocalSourceMatch(
    enrichedSource,
    libraryDocs,
    session,
    deps.findLibraryDocByDoi,
  );
  if (postVerifyLocal?.doc) {
    deps.linkDocToCouncil(postVerifyLocal.doc.id, sessionId, true);
    const patch: UpdateDraftAuditSourcePatch = {
      status: 'in_library',
      existenceVerdict: 'verified_real',
      existenceReason: `Verified paper and matched full text in your Library via canonical metadata.`,
      libraryDocId: postVerifyLocal.doc.id,
      matchedVia: postVerifyLocal.matchedVia,
      canonicalTitle: verified.canonicalTitle ?? postVerifyLocal.doc.title,
      canonicalAuthors:
        verified.canonicalAuthors.length > 0 ? verified.canonicalAuthors : postVerifyLocal.doc.authors,
      canonicalYear: verified.canonicalYear ?? postVerifyLocal.doc.year ?? null,
      canonicalVenue: verified.canonicalVenue,
      canonicalDoi: verified.canonicalDoi ?? postVerifyLocal.doc.doi ?? null,
    };
    return updateDraftAuditSource(source.id, patch) ?? { ...source, ...patch };
  }

  // Step 4: Auto-fetch Open-Access full text / PDF for verified real papers
  let oaResult: OpenAccessFullTextResolution | null = null;
  if (autoFetchOa && !signal?.aborted) {
    try {
      oaResult = await deps.resolveOpenAccess(
        {
          doi: verified.canonicalDoi ?? source.parsedDoi ?? undefined,
          arxivId: verified.canonicalArxivId ?? source.parsedArxivId ?? undefined,
          pmid: verified.canonicalPmid ?? source.parsedPmid ?? undefined,
          title: verified.canonicalTitle ?? source.parsedTitle ?? undefined,
          authors: verified.canonicalAuthors.length > 0 ? verified.canonicalAuthors : source.parsedAuthors,
          year: verified.canonicalYear ?? source.parsedYear ?? undefined,
        },
        { signal },
      );
    } catch {
      oaResult = null;
    }

    const bestTitle = verified.canonicalTitle || source.parsedTitle || source.refKey;
    const bestAuthors =
      verified.canonicalAuthors.length > 0 ? verified.canonicalAuthors : source.parsedAuthors;
    const bestYear = verified.canonicalYear ?? source.parsedYear ?? undefined;
    const bestDoi = verified.canonicalDoi ?? source.parsedDoi ?? undefined;
    const bestArxiv = verified.canonicalArxivId ?? source.parsedArxivId ?? undefined;
    const bestPmid = verified.canonicalPmid ?? source.parsedPmid ?? undefined;

    const normalizedArxiv = bestArxiv ? normalizeArxivId(bestArxiv) : undefined;
    const effectivePdfUrl =
      oaResult?.pdfUrl ?? (normalizedArxiv ? `https://arxiv.org/pdf/${normalizedArxiv}.pdf` : undefined);
    const effectiveOaSource = oaResult?.source ?? (normalizedArxiv ? 'arxiv' : 'open-access');

    if (effectivePdfUrl && !signal?.aborted) {
      const downloaded = await deps.fetchRemoteBuffer(
        effectivePdfUrl,
        MAX_REMOTE_OA_PDF_BYTES,
        signal,
      );
      if (downloaded && isPdfBuffer(downloaded.buffer)) {
        try {
          const ingested = await deps.ingestDocument(
            {
              originalname: safeSlugFilename(bestTitle, '.pdf'),
              mimetype: 'application/pdf',
              buffer: downloaded.buffer,
              size: downloaded.buffer.byteLength,
            },
            {
              councilId: sessionId,
              title: bestTitle,
              authors: bestAuthors,
              year: bestYear,
              doi: bestDoi,
              arxivId: bestArxiv,
              pmid: bestPmid,
              sourceUrl: downloaded.finalUrl || effectivePdfUrl,
              tags: ['open-access', 'draft-audit-preflight', effectiveOaSource],
            },
          );
          const patch: UpdateDraftAuditSourcePatch = {
            status: 'oa_fetched',
            existenceVerdict: 'verified_real',
            existenceReason: `Verified & auto-fetched Open-Access PDF via ${effectiveOaSource}.`,
            libraryDocId: ingested.id,
            matchedVia: 'oa_pdf',
            oaSource: effectiveOaSource,
            oaPdfUrl: downloaded.finalUrl || effectivePdfUrl,
            canonicalTitle: verified.canonicalTitle,
            canonicalAuthors: verified.canonicalAuthors,
            canonicalYear: verified.canonicalYear,
            canonicalVenue: verified.canonicalVenue,
            canonicalDoi: verified.canonicalDoi,
          };
          const updated = updateDraftAuditSource(source.id, patch) ?? { ...source, ...patch };
          requeueAuditItemsForMatchedSource(auditId, updated);
          return updated;
        } catch {
          // Fall through to JATS fullTextMarkdown or missing_pdf
        }
      }
    }

    if (oaResult?.fullTextMarkdown && oaResult.fullTextMarkdown.trim().length >= 600 && !signal?.aborted) {
      try {
        const mdBuffer = Buffer.from(oaResult.fullTextMarkdown, 'utf8');
        const ingested = await deps.ingestDocument(
          {
            originalname: safeSlugFilename(bestTitle, '.md'),
            mimetype: 'text/markdown',
            buffer: mdBuffer,
            size: mdBuffer.byteLength,
          },
          {
            councilId: sessionId,
            title: bestTitle,
            authors: bestAuthors,
            year: bestYear,
            doi: bestDoi,
            arxivId: bestArxiv,
            pmid: bestPmid,
            sourceUrl: oaResult.landingUrl || verified.landingUrl || undefined,
            tags: ['open-access', 'draft-audit-preflight', oaResult.source],
          },
        );
        const patch: UpdateDraftAuditSourcePatch = {
          status: 'oa_fetched',
          existenceVerdict: 'verified_real',
          existenceReason: `Verified & auto-fetched Open-Access full text via ${oaResult.source}.`,
          libraryDocId: ingested.id,
          matchedVia: 'oa_fulltext',
          oaSource: oaResult.source,
          oaPdfUrl: oaResult.landingUrl ?? verified.landingUrl ?? null,
          canonicalTitle: verified.canonicalTitle,
          canonicalAuthors: verified.canonicalAuthors,
          canonicalYear: verified.canonicalYear,
          canonicalVenue: verified.canonicalVenue,
          canonicalDoi: verified.canonicalDoi,
        };
        const updated = updateDraftAuditSource(source.id, patch) ?? { ...source, ...patch };
        requeueAuditItemsForMatchedSource(auditId, updated);
        return updated;
      } catch {
        // Fall through to missing_pdf
      }
    }
  }

  // Step 5: Verified real paper, but paywalled or OA PDF unavailable -> Missing PDFs Only bucket
  const patch: UpdateDraftAuditSourcePatch = {
    status: 'missing_pdf',
    existenceVerdict: 'verified_real',
    existenceReason: oaResult?.pdfUrl
      ? `Verified paper (${verified.existenceReason}); OA PDF download could not be completed — drop the PDF to verify full text.`
      : `Verified real paper, but no open-access full-text PDF was available (likely paywalled). Drop the PDF to verify full text.`,
    oaSource: oaResult?.source ?? null,
    oaPdfUrl: oaResult?.pdfUrl ?? oaResult?.landingUrl ?? verified.landingUrl ?? null,
    canonicalTitle: verified.canonicalTitle,
    canonicalAuthors: verified.canonicalAuthors,
    canonicalYear: verified.canonicalYear,
    canonicalVenue: verified.canonicalVenue,
    canonicalDoi: verified.canonicalDoi,
  };
  return updateDraftAuditSource(source.id, patch) ?? { ...source, ...patch };
}

// ── Orchestrators: Full Preflight & Single-Row Recheck ───────────────────────

export async function runDraftAuditSourcePreflight(
  auditId: string,
  options: RunPreflightOptions = {},
): Promise<{ sources: DraftAuditSourceRecord[]; summary: DraftAuditSourceSummary }> {
  const deps = resolveDefaultPreflightDeps(options.deps);
  const audit = getDraftAuditById(auditId);
  if (!audit) {
    throw new Error(`Draft audit not found: ${auditId}`);
  }

  const initialSources = listDraftAuditSources(auditId);
  const initialSummary = computeDraftAuditSourceSummary(initialSources);

  options.onEvent?.({
    type: 'preflight_init',
    auditId,
    sources: initialSources,
    summary: initialSummary,
  });

  if (initialSources.length === 0) {
    options.onEvent?.({
      type: 'preflight_complete',
      auditId,
      sources: initialSources,
      summary: initialSummary,
    });
    return { sources: initialSources, summary: initialSummary };
  }

  const offline = Boolean(options.offlineOnly) || deps.isAirGapActive();
  const autoFetchOa = options.autoFetchOa !== false;
  const forceRecheck = Boolean(options.forceRecheck);

  const session = deps.getSession(audit.sessionId) ?? null;
  const libraryDocs = deps.listLibraryDocs(audit.sessionId);

  const workingSources = [...initialSources];
  const indexById = new Map(workingSources.map((s, idx) => [s.id, idx]));

  const readyStatuses = new Set<DraftAuditSourceStatus>([
    'in_library',
    'oa_fetched',
    'matched_from_drop',
  ]);
  const toProcess = workingSources.filter(
    (s) => forceRecheck || !readyStatuses.has(s.status),
  );

  let checkedCount = workingSources.length - toProcess.length;

  try {
    await mapWithConcurrency(
      toProcess,
      deps.concurrency,
      options.signal,
      async (src, _idx, workerSignal) => {
        if (workerSignal.aborted) {
          throw workerSignal.reason ?? new Error('Preflight aborted');
        }
        const updated = await evaluateSinglePreflightSource(src, {
          auditId,
          sessionId: audit.sessionId,
          session,
          libraryDocs,
          offline,
          autoFetchOa,
          signal: workerSignal,
          deps,
        });
        const slot = indexById.get(src.id);
        if (slot !== undefined) {
          workingSources[slot] = updated;
        }
        checkedCount += 1;
        const summary = computeDraftAuditSourceSummary(workingSources);
        options.onEvent?.({
          type: 'preflight_source',
          auditId,
          source: updated,
          checkedCount,
          totalCount: workingSources.length,
          summary,
        });
        return updated;
      },
    );
  } catch (err) {
    if (options.signal?.aborted || isAbortError(err)) {
      const latest = listDraftAuditSources(auditId);
      const summary = computeDraftAuditSourceSummary(latest);
      options.onEvent?.({
        type: 'preflight_paused',
        auditId,
        summary,
        reason: 'Source preflight paused by client.',
      });
      return { sources: latest, summary };
    }
    const message = err instanceof Error ? err.message : 'Source preflight failed.';
    options.onEvent?.({
      type: 'preflight_error',
      auditId,
      message,
    });
    throw err;
  }

  const finalSources = listDraftAuditSources(auditId);
  const finalSummary = computeDraftAuditSourceSummary(finalSources);
  options.onEvent?.({
    type: 'preflight_complete',
    auditId,
    sources: finalSources,
    summary: finalSummary,
  });
  return { sources: finalSources, summary: finalSummary };
}

export async function recheckSingleDraftAuditSource(
  auditId: string,
  sourceId: string,
  options: Omit<RunPreflightOptions, 'onEvent' | 'forceRecheck'> = {},
): Promise<{
  source: DraftAuditSourceRecord;
  sources: DraftAuditSourceRecord[];
  summary: DraftAuditSourceSummary;
}> {
  const deps = resolveDefaultPreflightDeps(options.deps);
  const audit = getDraftAuditById(auditId);
  if (!audit) {
    throw new Error(`Draft audit not found: ${auditId}`);
  }
  const existing = getDraftAuditSourceById(sourceId);
  if (!existing || existing.auditId !== auditId) {
    throw new Error(`Draft audit source not found: ${sourceId}`);
  }

  const offline = Boolean(options.offlineOnly) || deps.isAirGapActive();
  const autoFetchOa = options.autoFetchOa !== false;
  const session = deps.getSession(audit.sessionId) ?? null;
  const libraryDocs = deps.listLibraryDocs(audit.sessionId);

  const updated = await evaluateSinglePreflightSource(existing, {
    auditId,
    sessionId: audit.sessionId,
    session,
    libraryDocs,
    offline,
    autoFetchOa,
    signal: options.signal,
    deps,
  });

  const sources = listDraftAuditSources(auditId);
  const summary = computeDraftAuditSourceSummary(sources);
  return { source: updated, sources, summary };
}

// ── Folder / Multi-PDF Drop Auto-Matching ────────────────────────────────────

interface ExtractedPdfFingerprint {
  filename: string;
  filenameTokens: Set<string>;
  filenameYear: number | null;
  dois: Set<string>;
  arxivIds: Set<string>;
  pmids: Set<string>;
  titleGuess: string;
  firstPagesText: string;
  firstPagesNormalized: string;
  firstPagesTokens: Set<string>;
}

function extractPdfFingerprint(
  filename: string,
  parsedTitle: string | undefined,
  pages: ReadonlyArray<{ pageNumber: number; text: string }>,
): ExtractedPdfFingerprint {
  const firstPagesText = pages
    .slice(0, 2)
    .map((p) => p.text)
    .join('\n')
    .slice(0, 12_000);

  const dois = new Set<string>();
  for (const m of firstPagesText.matchAll(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/g)) {
    const clean = normalizeDoiClean(m[1]);
    if (clean) dois.add(clean);
  }
  const filenameDoi = filename.match(/(10\.\d{4,9}[_-][A-Za-z0-9._-]+)/);
  if (filenameDoi) {
    const clean = normalizeDoiClean(filenameDoi[1].replace(/_/g, '/'));
    if (clean) dois.add(clean);
  }

  const arxivIds = new Set<string>();
  for (const m of firstPagesText.matchAll(
    /(?:arxiv\.org\/(?:abs|pdf)\/|\barxiv\s*[:#]?\s*)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/gi,
  )) {
    const id = normalizeArxivId(m[1]);
    if (id) arxivIds.add(id);
  }
  const fnArxiv = filename.match(/\b(\d{4}\.\d{4,5}(?:v\d+)?)\b/);
  if (fnArxiv) {
    const id = normalizeArxivId(fnArxiv[1]);
    if (id) arxivIds.add(id);
  }

  const pmids = new Set<string>();
  for (const m of firstPagesText.matchAll(/\bPMID\s*[:#]?\s*(\d{6,9})\b/gi)) {
    pmids.add(m[1]);
  }

  // Pick a clean title guess from parsed title or prominent lines on page 1
  const page1Lines = (pages[0]?.text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 16 && l.length <= 220 && !/^https?:\/\//i.test(l));
  const titleGuess =
    (parsedTitle && parsedTitle.trim().length >= 12 && !/\.pdf$/i.test(parsedTitle.trim())
      ? parsedTitle.trim()
      : page1Lines.slice(0, 3).join(' ').slice(0, 220)) || '';

  const baseName = filename.replace(/\.pdf$/i, '');
  const filenameYearMatch = baseName.match(/\b((?:19|20)\d{2})\b/);
  const filenameYear = filenameYearMatch ? Number(filenameYearMatch[1]) : null;
  const filenameTokens = new Set(
    tokenizeForRetrieval(baseName.replace(/[_-]+/g, ' ')),
  );
  const firstPagesNormalized = normalizeTitleForComparison(firstPagesText);
  const firstPagesTokens = new Set(tokenizeForRetrieval(firstPagesText));

  return {
    filename,
    filenameTokens,
    filenameYear,
    dois,
    arxivIds,
    pmids,
    titleGuess,
    firstPagesText,
    firstPagesNormalized,
    firstPagesTokens,
  };
}

function scoreDroppedPdfAgainstSource(
  fp: ExtractedPdfFingerprint,
  source: DraftAuditSourceRecord,
): { score: number; method: string } {
  const sourceDois = [source.canonicalDoi, source.parsedDoi]
    .map((d) => normalizeDoiClean(d))
    .filter((v): v is string => Boolean(v));
  for (const d of sourceDois) {
    if (fp.dois.has(d)) {
      return { score: 1.0, method: 'doi' };
    }
  }

  const sourceArxiv = source.parsedArxivId ? normalizeArxivId(source.parsedArxivId) : undefined;
  if (sourceArxiv && fp.arxivIds.has(sourceArxiv)) {
    return { score: 0.98, method: 'arxiv' };
  }

  if (source.parsedPmid && fp.pmids.has(source.parsedPmid.trim())) {
    return { score: 0.98, method: 'pmid' };
  }

  const targetTitles = [source.canonicalTitle, source.parsedTitle].filter(
    (t): t is string => Boolean(t && !isGenericInlineTitle(t)),
  );
  const targetSurnames = extractSurnameSet([
    ...source.canonicalAuthors,
    ...source.parsedAuthors,
  ]);
  const targetYear = source.canonicalYear ?? source.parsedYear;

  let bestContentScore = 0;
  for (const title of targetTitles) {
    const titleSim = computeTitleSimilarity(title, fp.titleGuess);
    const normTitle = normalizeTitleForComparison(title);
    const exactSubstringInPage =
      normTitle.length >= 18 && fp.firstPagesNormalized.includes(normTitle);

    const titleToks = Array.from(new Set(tokenizeForRetrieval(title)));
    let titleRecallInPage = 0;
    if (titleToks.length > 0) {
      const hits = titleToks.filter((t) => fp.firstPagesTokens.has(t)).length;
      titleRecallInPage = hits / titleToks.length;
    }

    let surnameHit = false;
    for (const s of targetSurnames) {
      if (fp.firstPagesTokens.has(s) || fp.firstPagesText.toLowerCase().includes(s)) {
        surnameHit = true;
        break;
      }
    }
    const yearHit =
      typeof targetYear === 'number' &&
      (fp.firstPagesText.includes(String(targetYear)) ||
        fp.firstPagesText.includes(String(targetYear - 1)) ||
        fp.firstPagesText.includes(String(targetYear + 1)));

    let candidateScore = exactSubstringInPage
      ? 0.90
      : Math.max(titleSim * 0.78, titleRecallInPage * 0.70);
    if (surnameHit) candidateScore += 0.14;
    if (yearHit) candidateScore += 0.06;
    if (candidateScore > bestContentScore) bestContentScore = Math.min(0.96, candidateScore);
  }

  if (bestContentScore >= 0.52) {
    return { score: bestContentScore, method: 'content_title_author' };
  }

  // Fallback: filename matching (e.g., "Chen_2023_Sleep_Restriction.pdf")
  let filenameScore = 0;
  let filenameSurnameHit = false;
  for (const s of targetSurnames) {
    if (fp.filenameTokens.has(s) || fp.filename.toLowerCase().includes(s)) {
      filenameSurnameHit = true;
      break;
    }
  }
  const filenameYearHit =
    typeof targetYear === 'number' &&
    fp.filenameYear !== null &&
    Math.abs(fp.filenameYear - targetYear) <= 1;

  let filenameTitleOverlap = 0;
  for (const title of targetTitles) {
    const titleToks = Array.from(new Set(tokenizeForRetrieval(title)));
    if (titleToks.length === 0) continue;
    const hits = titleToks.filter((t) => fp.filenameTokens.has(t)).length;
    const ratio = hits / Math.min(titleToks.length, Math.max(3, fp.filenameTokens.size));
    if (ratio > filenameTitleOverlap) filenameTitleOverlap = Math.min(1, ratio);
  }

  if (filenameSurnameHit) filenameScore += 0.34;
  if (filenameYearHit) filenameScore += 0.22;
  filenameScore += filenameTitleOverlap * 0.36;

  // Require at least two signals (e.g., surname + year, or surname + title tokens, or strong title tokens)
  const hasEnoughFilenameEvidence =
    (filenameSurnameHit && (filenameYearHit || filenameTitleOverlap >= 0.3)) ||
    filenameTitleOverlap >= 0.65;

  if (hasEnoughFilenameEvidence && filenameScore >= 0.48) {
    return { score: Math.min(0.84, filenameScore), method: 'filename_fallback' };
  }

  return { score: Math.max(bestContentScore, filenameScore), method: 'none' };
}

export async function matchAndIngestDroppedPdfs(
  auditId: string,
  files: ReadonlyArray<DroppedPdfInput>,
  options: MatchDroppedPdfsOptions = {},
): Promise<DraftAuditDropMatchBatchResponse> {
  const deps = resolveDefaultPreflightDeps(options.deps);
  const audit = getDraftAuditById(auditId);
  if (!audit) {
    throw new Error(`Draft audit not found: ${auditId}`);
  }

  const allSources = listDraftAuditSources(auditId);
  const claimedSourceIds = new Set<string>();
  const results: DraftAuditDropMatchResultItem[] = [];
  let matchedCount = 0;
  let unmatchedCount = 0;
  let invalidCount = 0;
  let totalRequeuedItems = 0;

  const priorityOrder = (status: DraftAuditSourceStatus): number => {
    switch (status) {
      case 'missing_pdf':
        return 0;
      case 'unchecked_offline':
        return 1;
      case 'pending':
        return 2;
      case 'flagged_nonexistent':
        return 3;
      default:
        return 4;
    }
  };

  for (const file of files) {
    if (options.signal?.aborted) break;

    if (!file.buffer || file.buffer.byteLength === 0 || file.buffer.byteLength > MAX_DROPPED_PDF_BYTES) {
      invalidCount += 1;
      results.push({
        filename: file.originalname,
        outcome: 'invalid_file',
        matchedSourceId: null,
        matchedRefKey: null,
        matchedTitle: null,
        libraryDocId: null,
        matchScore: 0,
        matchMethod: null,
        requeuedItemsCount: 0,
        message: 'File is empty or exceeds the 25 MB per-PDF limit.',
      });
      continue;
    }

    if (!isPdfBuffer(file.buffer)) {
      invalidCount += 1;
      results.push({
        filename: file.originalname,
        outcome: 'invalid_file',
        matchedSourceId: null,
        matchedRefKey: null,
        matchedTitle: null,
        libraryDocId: null,
        matchScore: 0,
        matchMethod: null,
        requeuedItemsCount: 0,
        message: 'File is not a valid PDF (missing %PDF- header).',
      });
      continue;
    }

    try {
      let targetSource: DraftAuditSourceRecord | null = null;
      let matchScore = 0;
      let matchMethod = '';

      if (options.targetSourceId && files.length === 1) {
        const direct = allSources.find((s) => s.id === options.targetSourceId) ?? null;
        if (direct) {
          targetSource = direct;
          matchScore = 1.0;
          matchMethod = 'manual_upload';
        }
      }

      if (!targetSource) {
        const parsed = await deps.parsePdfBuffer(file.buffer, {
          docId: `drop-probe-${Date.now()}`,
          filename: file.originalname,
          mimeType: 'application/pdf',
        });
        const fp = extractPdfFingerprint(file.originalname, parsed.title, parsed.pages);

        const sortedCandidates = [...allSources].sort(
          (a, b) => priorityOrder(a.status) - priorityOrder(b.status),
        );

        let bestCandidate: { source: DraftAuditSourceRecord; score: number; method: string } | null = null;
        for (const candidate of sortedCandidates) {
          if (claimedSourceIds.has(candidate.id)) continue;
          const scored = scoreDroppedPdfAgainstSource(fp, candidate);
          const minThreshold = scored.method === 'filename_fallback' ? 0.48 : 0.52;
          if (scored.score < minThreshold) continue;

          // Slightly prefer unresolved sources over already-ready sources on near ties
          const statusBonus = priorityOrder(candidate.status) <= 3 ? 0.04 : 0;
          const adjusted = scored.score + statusBonus;
          const bestAdjusted = bestCandidate
            ? bestCandidate.score + (priorityOrder(bestCandidate.source.status) <= 3 ? 0.04 : 0)
            : -1;
          if (adjusted > bestAdjusted) {
            bestCandidate = { source: candidate, score: scored.score, method: scored.method };
          }
        }

        if (bestCandidate) {
          targetSource = bestCandidate.source;
          matchScore = bestCandidate.score;
          matchMethod = bestCandidate.method;
        }
      }

      if (!targetSource) {
        unmatchedCount += 1;
        results.push({
          filename: file.originalname,
          outcome: 'unmatched',
          matchedSourceId: null,
          matchedRefKey: null,
          matchedTitle: null,
          libraryDocId: null,
          matchScore: 0,
          matchMethod: null,
          requeuedItemsCount: 0,
          message: 'No matching reference found in this draft bibliography.',
        });
        continue;
      }

      claimedSourceIds.add(targetSource.id);
      const bestTitle =
        targetSource.canonicalTitle ||
        targetSource.parsedTitle ||
        file.originalname.replace(/\.pdf$/i, '');
      const bestAuthors =
        targetSource.canonicalAuthors.length > 0
          ? targetSource.canonicalAuthors
          : targetSource.parsedAuthors;
      const bestYear = targetSource.canonicalYear ?? targetSource.parsedYear ?? undefined;
      const bestDoi = targetSource.canonicalDoi ?? targetSource.parsedDoi ?? undefined;

      const ingested = await deps.ingestDocument(
        {
          originalname: file.originalname,
          mimetype: 'application/pdf',
          buffer: file.buffer,
          size: file.buffer.byteLength,
        },
        {
          councilId: audit.sessionId,
          title: bestTitle,
          authors: bestAuthors,
          year: bestYear,
          doi: bestDoi,
          arxivId: targetSource.parsedArxivId ?? undefined,
          pmid: targetSource.parsedPmid ?? undefined,
          tags: ['draft-audit-upload', 'pdf'],
        },
      );

      deps.linkDocToCouncil(ingested.id, audit.sessionId, true);

      const updatedSource = updateDraftAuditSource(targetSource.id, {
        status: 'matched_from_drop',
        existenceVerdict: 'verified_real',
        existenceReason: `Matched dropped PDF "${file.originalname}" (${matchMethod.replace(/_/g, ' ')}) and ingested into Library.`,
        libraryDocId: ingested.id,
        matchedVia: options.targetSourceId ? 'manual_upload' : 'folder_drop',
        canonicalTitle: targetSource.canonicalTitle ?? ingested.title ?? bestTitle,
        canonicalAuthors:
          targetSource.canonicalAuthors.length > 0
            ? targetSource.canonicalAuthors
            : ingested.authors ?? bestAuthors,
        canonicalYear: targetSource.canonicalYear ?? ingested.year ?? bestYear ?? null,
        canonicalDoi: targetSource.canonicalDoi ?? ingested.doi ?? bestDoi ?? null,
      });

      const requeued = requeueAuditItemsForMatchedSource(auditId, updatedSource ?? targetSource);
      totalRequeuedItems += requeued;
      matchedCount += 1;

      results.push({
        filename: file.originalname,
        outcome: 'matched',
        matchedSourceId: targetSource.id,
        matchedRefKey: targetSource.refKey,
        matchedTitle: bestTitle,
        libraryDocId: ingested.id,
        matchScore: Number(matchScore.toFixed(3)),
        matchMethod,
        requeuedItemsCount: requeued,
        message:
          requeued > 0
            ? `Matched "${bestTitle}" and queued ${requeued} citation${requeued === 1 ? '' : 's'} for full-text re-verification.`
            : `Matched "${bestTitle}" and added to Library for full-text verification.`,
      });
    } catch (err) {
      invalidCount += 1;
      results.push({
        filename: file.originalname,
        outcome: 'error',
        matchedSourceId: null,
        matchedRefKey: null,
        matchedTitle: null,
        libraryDocId: null,
        matchScore: 0,
        matchMethod: null,
        requeuedItemsCount: 0,
        message: err instanceof Error ? err.message : 'Failed to parse or ingest PDF.',
      });
    }
  }

  const sources = listDraftAuditSources(auditId);
  const sourceSummary = computeDraftAuditSourceSummary(sources);

  return {
    ok: true,
    matchedCount,
    unmatchedCount,
    invalidCount,
    requeuedItemsCount: totalRequeuedItems,
    results,
    sources,
    sourceSummary,
  };
}
