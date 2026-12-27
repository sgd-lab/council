import {
  computeDraftAuditSourceSummary,
  type DraftAuditDropMatchBatchResponse,
  type DraftAuditDropMatchResultItem,
  type DraftAuditSourceRecord,
  type DraftAuditSourceStatus,
  type DraftAuditSourceSummary,
} from '../../src/council/draftAuditTypes';
import { normalizeArxivId } from '../academicSearch';
import { parseDocumentBuffer } from '../documentParser';
import {
  getDraftAuditById,
  getDraftAuditSourceById,
  listDraftAuditSources,
  requeueAuditItemsForMatchedSource,
  updateDraftAuditSource,
} from '../draftAuditDb';
import { isPdfBuffer } from '../importers';
import {
  getLibraryDocumentDetail,
  listLibraryDocuments,
  setDocumentCouncilLink,
  type LibraryDocumentDetailFull,
  type LibraryDocumentFull,
} from '../libraryDb';
import { ingestLibraryDocument } from '../ragVault';
import { tokenizeForRetrieval } from '../verification/passageRetriever';
import { normalizeDoiClean, normalizeTitleForComparison } from './draftAuditEngine';

export const MAX_DROPPED_PDF_BYTES = 22 * 1024 * 1024; // 22 MB per PDF

export interface DroppedPdfInput {
  originalname: string;
  mimetype?: string;
  buffer: Buffer;
}

export interface FolderMatcherDeps {
  listLibraryDocs?: (councilId?: string) => LibraryDocumentFull[];
  getLibraryDocDetail?: (docId: string) => LibraryDocumentDetailFull | null;
  linkDocToCouncil?: (docId: string, councilId: string, linked: boolean) => void;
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
}

export interface MatchDroppedPdfsOptions {
  targetSourceId?: string;
  signal?: AbortSignal;
  deps?: FolderMatcherDeps;
}

export interface ExtractedPdfFingerprint {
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

function resolveMatcherDeps(deps?: FolderMatcherDeps) {
  return {
    listLibraryDocs:
      deps?.listLibraryDocs ??
      ((councilId?: string) => {
        const scoped = councilId ? listLibraryDocuments({ councilId }) : [];
        const all = listLibraryDocuments({});
        const seen = new Set(scoped.map((d) => d.id));
        return [...scoped, ...all.filter((d) => !seen.has(d.id))];
      }),
    getLibraryDocDetail: deps?.getLibraryDocDetail ?? ((docId: string) => getLibraryDocumentDetail(docId)),
    linkDocToCouncil:
      deps?.linkDocToCouncil ??
      ((docId: string, councilId: string, linked: boolean) => {
        try {
          setDocumentCouncilLink(docId, councilId, linked);
        } catch {
          // non-fatal link error
        }
      }),
    ingestDocument:
      deps?.ingestDocument ?? ((file, options) => ingestLibraryDocument(file, options)),
    parsePdfBuffer:
      deps?.parsePdfBuffer ?? ((buffer, options) => parseDocumentBuffer(buffer, options)),
  };
}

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

function isGenericInlineTitle(title: string | null | undefined): boolean {
  if (!title) return true;
  const t = title.trim();
  return (
    t.length < 10 ||
    /^inline\s+(?:doi|arxiv|pmid)\b/i.test(t) ||
    /^10\.\d{4,9}\//.test(t)
  );
}

function computeTitleSimilarityLocal(a: string | null | undefined, b: string | null | undefined): number {
  const na = normalizeTitleForComparison(a ?? '');
  const nb = normalizeTitleForComparison(b ?? '');
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if ((na.length >= 16 && nb.includes(na)) || (nb.length >= 16 && na.includes(nb))) {
    return 0.92;
  }
  const tokA = new Set(tokenizeForRetrieval(na));
  const tokB = new Set(tokenizeForRetrieval(nb));
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let shared = 0;
  for (const t of tokA) {
    if (tokB.has(t)) shared += 1;
  }
  const union = tokA.size + tokB.size - shared;
  const jaccard = union > 0 ? shared / union : 0;
  const containment = shared / Math.min(tokA.size, tokB.size);
  return Math.min(1, jaccard * 0.65 + containment * 0.35);
}

export function extractPdfFingerprint(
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
  const addArxivId = (raw: string) => {
    const id = normalizeArxivId(raw);
    if (!id) return;
    arxivIds.add(id.toLowerCase());
    arxivIds.add(id.replace(/v\d+$/i, '').toLowerCase());
  };
  for (const m of firstPagesText.matchAll(
    /(?:arxiv\.org\/(?:abs|pdf)\/|\barxiv\s*[:#]?\s*)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/gi,
  )) {
    addArxivId(m[1]);
  }
  const fnArxiv = filename.match(/\b(\d{4}\.\d{4,5}(?:v\d+)?)\b/);
  if (fnArxiv) {
    addArxivId(fnArxiv[1]);
  }

  const pmids = new Set<string>();
  for (const m of firstPagesText.matchAll(/\bPMID\s*[:#]?\s*(\d{6,9})\b/gi)) {
    pmids.add(m[1]);
  }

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
  const filenameTokens = new Set(tokenizeForRetrieval(baseName.replace(/[_-]+/g, ' ')));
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

export function scoreDroppedPdfAgainstSource(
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

  const sourceArxivRaw = source.parsedArxivId ? normalizeArxivId(source.parsedArxivId) : undefined;
  const sourceArxivBase = sourceArxivRaw
    ? sourceArxivRaw.replace(/v\d+$/i, '').toLowerCase()
    : undefined;
  if (
    sourceArxivRaw &&
    (fp.arxivIds.has(sourceArxivRaw.toLowerCase()) ||
      (sourceArxivBase ? fp.arxivIds.has(sourceArxivBase) : false))
  ) {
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
    const titleSim = computeTitleSimilarityLocal(title, fp.titleGuess);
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
      ? 0.9
      : Math.max(titleSim * 0.78, titleRecallInPage * 0.7);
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

  const hasEnoughFilenameEvidence =
    (filenameSurnameHit && (filenameYearHit || filenameTitleOverlap >= 0.3)) ||
    filenameTitleOverlap >= 0.65;

  if (hasEnoughFilenameEvidence && filenameScore >= 0.48) {
    return { score: Math.min(0.84, filenameScore), method: 'filename_fallback' };
  }

  return { score: Math.max(bestContentScore, filenameScore), method: 'none' };
}

function sourcePriorityOrder(status: DraftAuditSourceStatus): number {
  switch (status) {
    case 'missing_pdf':
      return 0;
    case 'unchecked_offline':
      return 1;
    case 'pending':
      return 2;
    case 'flagged_nonexistent':
      return 3;
    case 'skipped_abstract_only':
      return 4;
    default:
      return 5;
  }
}

interface ParsedBatchFile {
  index: number;
  file: DroppedPdfInput;
  fp: ExtractedPdfFingerprint;
}

/**
 * Match a folder or batch of dropped PDFs against an audit's bibliography sources
 * using global 1-to-1 greedy assignment (sorted by highest match confidence across
 * all `(pdf, source)` pairs so exact DOI matches never collide with weaker fuzzy matches),
 * ingest matched PDFs into the Library Vault, update `draft_audit_sources`, and
 * requeue any affected `source_unavailable` / abstract-only audit items.
 */
export async function matchAndIngestDroppedPdfs(
  auditId: string,
  files: ReadonlyArray<DroppedPdfInput>,
  options: MatchDroppedPdfsOptions = {},
): Promise<DraftAuditDropMatchBatchResponse> {
  const deps = resolveMatcherDeps(options.deps);
  const audit = getDraftAuditById(auditId);
  if (!audit) {
    throw new Error(`Draft audit not found: ${auditId}`);
  }

  const allSources = listDraftAuditSources(auditId);
  const sourceById = new Map(allSources.map((s) => [s.id, s]));

  const results: Array<DraftAuditDropMatchResultItem | null> = new Array(files.length).fill(null);
  let matchedCount = 0;
  let unmatchedCount = 0;
  let invalidCount = 0;
  let totalRequeuedItems = 0;

  // Phase 1: Validate every PDF (%PDF- header + 22 MB cap) & extract fingerprints
  const parsedFiles: ParsedBatchFile[] = [];

  for (let i = 0; i < files.length; i += 1) {
    if (options.signal?.aborted) break;
    const file = files[i];

    if (
      !file.buffer ||
      file.buffer.byteLength === 0 ||
      file.buffer.byteLength > MAX_DROPPED_PDF_BYTES
    ) {
      invalidCount += 1;
      results[i] = {
        filename: file.originalname,
        outcome: 'invalid_file',
        matchedSourceId: null,
        matchedRefKey: null,
        matchedTitle: null,
        libraryDocId: null,
        matchScore: 0,
        matchMethod: null,
        requeuedItemsCount: 0,
        message: 'File is empty or exceeds the 22 MB per-PDF limit.',
        extractedTitle: null,
        extractedDoi: null,
      };
      continue;
    }

    if (!isPdfBuffer(file.buffer)) {
      invalidCount += 1;
      results[i] = {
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
        extractedTitle: null,
        extractedDoi: null,
      };
      continue;
    }

    try {
      const parsed = await deps.parsePdfBuffer(file.buffer, {
        docId: `drop-probe-${Date.now()}-${i}`,
        filename: file.originalname,
        mimeType: 'application/pdf',
      });
      const fp = extractPdfFingerprint(file.originalname, parsed.title, parsed.pages);
      parsedFiles.push({ index: i, file, fp });
    } catch (err) {
      // If targeted single-row upload fails text extraction (e.g., scanned image PDF), still allow manual binding
      if (options.targetSourceId && files.length === 1) {
        const fp = extractPdfFingerprint(file.originalname, undefined, []);
        parsedFiles.push({ index: i, file, fp });
      } else {
        invalidCount += 1;
        results[i] = {
          filename: file.originalname,
          outcome: 'error',
          matchedSourceId: null,
          matchedRefKey: null,
          matchedTitle: null,
          libraryDocId: null,
          matchScore: 0,
          matchMethod: null,
          requeuedItemsCount: 0,
          message: err instanceof Error ? err.message : 'Failed to parse PDF.',
          extractedTitle: null,
          extractedDoi: null,
        };
      }
    }
  }

  // Phase 2: Global optimal 1-to-1 assignment across all (file, source) pairs
  const assignedByFileIndex = new Map<
    number,
    { source: DraftAuditSourceRecord; score: number; method: string }
  >();
  const claimedSourceIds = new Set<string>();

  if (options.targetSourceId && parsedFiles.length === 1) {
    const direct = sourceById.get(options.targetSourceId) ?? null;
    if (direct) {
      assignedByFileIndex.set(parsedFiles[0].index, {
        source: direct,
        score: 1.0,
        method: 'manual_upload',
      });
      claimedSourceIds.add(direct.id);
    }
  } else {
    interface ScoredEdge {
      fileIndex: number;
      sourceId: string;
      score: number;
      adjustedScore: number;
      method: string;
    }
    const edges: ScoredEdge[] = [];
    for (const pf of parsedFiles) {
      for (const candidate of allSources) {
        const scored = scoreDroppedPdfAgainstSource(pf.fp, candidate);
        const minThreshold = scored.method === 'filename_fallback' ? 0.48 : 0.52;
        if (scored.score < minThreshold) continue;
        // Prefer unresolved sources over already-ready sources on near ties
        const statusBonus = sourcePriorityOrder(candidate.status) <= 4 ? 0.04 : 0;
        edges.push({
          fileIndex: pf.index,
          sourceId: candidate.id,
          score: scored.score,
          adjustedScore: scored.score + statusBonus,
          method: scored.method,
        });
      }
    }
    edges.sort((a, b) => b.adjustedScore - a.adjustedScore || b.score - a.score);

    const assignedFiles = new Set<number>();
    for (const edge of edges) {
      if (assignedFiles.has(edge.fileIndex) || claimedSourceIds.has(edge.sourceId)) continue;
      const src = sourceById.get(edge.sourceId);
      if (!src) continue;
      assignedFiles.add(edge.fileIndex);
      claimedSourceIds.add(edge.sourceId);
      assignedByFileIndex.set(edge.fileIndex, {
        source: src,
        score: edge.score,
        method: edge.method,
      });
    }
  }

  // Phase 3: Ingest matched PDFs into Library Vault, update sources, and report unmatched files
  for (const pf of parsedFiles) {
    if (options.signal?.aborted) break;
    const firstDoi = pf.fp.dois.values().next().value ?? null;
    const extractedTitle = pf.fp.titleGuess || null;

    const assignment = assignedByFileIndex.get(pf.index);
    if (!assignment) {
      unmatchedCount += 1;
      results[pf.index] = {
        filename: pf.file.originalname,
        outcome: 'unmatched',
        matchedSourceId: null,
        matchedRefKey: null,
        matchedTitle: null,
        libraryDocId: null,
        matchScore: 0,
        matchMethod: null,
        requeuedItemsCount: 0,
        message: 'No matching reference found in this draft bibliography.',
        extractedTitle,
        extractedDoi: firstDoi,
      };
      continue;
    }

    const { source: targetSource, score: matchScore, method: matchMethod } = assignment;

    try {
      const bestTitle =
        targetSource.canonicalTitle ||
        targetSource.parsedTitle ||
        extractedTitle ||
        pf.file.originalname.replace(/\.pdf$/i, '');
      const bestAuthors =
        targetSource.canonicalAuthors.length > 0
          ? targetSource.canonicalAuthors
          : targetSource.parsedAuthors;
      const bestYear = targetSource.canonicalYear ?? targetSource.parsedYear ?? undefined;
      const bestDoi = targetSource.canonicalDoi ?? targetSource.parsedDoi ?? firstDoi ?? undefined;

      const ingested = await deps.ingestDocument(
        {
          originalname: pf.file.originalname,
          mimetype: 'application/pdf',
          buffer: pf.file.buffer,
          size: pf.file.buffer.byteLength,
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
        existenceReason: `Matched dropped PDF "${pf.file.originalname}" (${matchMethod.replace(/_/g, ' ')}) and ingested into Library.`,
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

      results[pf.index] = {
        filename: pf.file.originalname,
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
        extractedTitle,
        extractedDoi: firstDoi,
      };
    } catch (err) {
      invalidCount += 1;
      results[pf.index] = {
        filename: pf.file.originalname,
        outcome: 'error',
        matchedSourceId: null,
        matchedRefKey: null,
        matchedTitle: null,
        libraryDocId: null,
        matchScore: 0,
        matchMethod: null,
        requeuedItemsCount: 0,
        message: err instanceof Error ? err.message : 'Failed to ingest matched PDF.',
        extractedTitle,
        extractedDoi: firstDoi,
      };
    }
  }

  const finalResults = results.filter((r): r is DraftAuditDropMatchResultItem => r !== null);
  const sources = listDraftAuditSources(auditId);
  const sourceSummary = computeDraftAuditSourceSummary(sources);

  return {
    ok: true,
    matchedCount,
    unmatchedCount,
    invalidCount,
    requeuedItemsCount: totalRequeuedItems,
    results: finalResults,
    sources,
    sourceSummary,
  };
}

/** Alias matching spec naming for clarity and backwards compatibility. */
export const matchDroppedPdfsToAuditSources = matchAndIngestDroppedPdfs;

/**
 * Manually bind an existing Library Vault document to a specific `missing_pdf`
 * or `flagged_nonexistent` draft audit source, link it to the Council session,
 * and requeue any previously `source_unavailable` / abstract-only audit items.
 */
export function bindLibraryDocToAuditSource(
  auditId: string,
  sourceId: string,
  docId: string,
  depsInput?: FolderMatcherDeps,
): {
  source: DraftAuditSourceRecord;
  sources: DraftAuditSourceRecord[];
  summary: DraftAuditSourceSummary;
  requeuedItemsCount: number;
} {
  const deps = resolveMatcherDeps(depsInput);
  const audit = getDraftAuditById(auditId);
  if (!audit) {
    throw new Error(`Draft audit not found: ${auditId}`);
  }
  const existing = getDraftAuditSourceById(sourceId);
  if (!existing || existing.auditId !== auditId) {
    throw new Error(`Draft audit source not found: ${sourceId}`);
  }

  const detail = deps.getLibraryDocDetail(docId);
  const fallbackSummary = !detail
    ? deps.listLibraryDocs(audit.sessionId).find((d) => d.id === docId) ?? null
    : null;
  const doc = detail ?? fallbackSummary;
  if (!doc) {
    throw new Error(`Library document not found: ${docId}`);
  }

  deps.linkDocToCouncil(doc.id, audit.sessionId, true);

  const updated = updateDraftAuditSource(sourceId, {
    status: 'in_library',
    existenceVerdict: 'verified_real',
    existenceReason: `Manually linked to Library document "${doc.title}".`,
    libraryDocId: doc.id,
    matchedVia: 'manual_bind',
    canonicalTitle: existing.canonicalTitle ?? doc.title ?? existing.parsedTitle,
    canonicalAuthors:
      existing.canonicalAuthors.length > 0
        ? existing.canonicalAuthors
        : doc.authors?.length
          ? doc.authors
          : existing.parsedAuthors,
    canonicalYear: existing.canonicalYear ?? doc.year ?? existing.parsedYear ?? null,
    canonicalDoi: existing.canonicalDoi ?? normalizeDoiClean(doc.doi) ?? existing.parsedDoi ?? null,
  });

  const finalSource = updated ?? existing;
  const requeuedItemsCount = requeueAuditItemsForMatchedSource(auditId, finalSource);
  const sources = listDraftAuditSources(auditId);
  const summary = computeDraftAuditSourceSummary(sources);

  return {
    source: finalSource,
    sources,
    summary,
    requeuedItemsCount,
  };
}

/**
 * Mark a paywalled/missing reference as explicitly proceeding with abstract/metadata only.
 */
export function skipAuditSourceAbstractOnly(
  auditId: string,
  sourceId: string,
): {
  source: DraftAuditSourceRecord;
  sources: DraftAuditSourceRecord[];
  summary: DraftAuditSourceSummary;
} {
  const audit = getDraftAuditById(auditId);
  if (!audit) {
    throw new Error(`Draft audit not found: ${auditId}`);
  }
  const existing = getDraftAuditSourceById(sourceId);
  if (!existing || existing.auditId !== auditId) {
    throw new Error(`Draft audit source not found: ${sourceId}`);
  }

  const updated = updateDraftAuditSource(sourceId, {
    status: 'skipped_abstract_only',
    existenceReason:
      existing.existenceReason || 'User chose to proceed with abstract/metadata verification only.',
  });

  const sources = listDraftAuditSources(auditId);
  const summary = computeDraftAuditSourceSummary(sources);
  return {
    source: updated ?? existing,
    sources,
    summary,
  };
}
