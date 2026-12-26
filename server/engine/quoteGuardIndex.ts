import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { FastCache } from '../fastCache';
import {
  getLibraryDb,
  getLibraryDocumentDetail,
  listLibraryDocuments,
  type LibraryDocumentDetailFull,
} from '../libraryDb';
import {
  deleteDocShingles,
  getAllIndexedDocMetaMap,
  getIndexedDocMeta,
  getShingleIndexStats,
  queryShinglesByFingerprints,
  replaceDocShingles,
  type ShingleIndexInsertRow,
  type ShingleMatchRow,
} from '../quoteGuardDb';
import {
  computeKgramHashes,
  evaluateQuoteAgainstSource,
  extractQuotedSpans,
  maskCodeRegionsPreservingOffsets,
  normalizeTypographicEquivalents,
  parseQuoteEditorialBrackets,
  SHINGLE_K,
  tokenizeWithOffsets,
  WINNOW_WINDOW,
  winnow5Grams,
  type TextToken,
} from '../../src/lib/quoteGuardDiff';
import type {
  AlteredQuoteHit,
  BorrowedWordingHit,
  QuoteGuardIndexStats,
  QuoteGuardReindexResult,
  QuoteGuardScanResult,
} from '../../src/council/quoteGuardTypes';

// ── Bounded In-Memory Chunk Cache (RAM <= 12 MB) ─────────────────────────────

interface CachedChunkEntry {
  docId: string;
  docTitle: string;
  citationLabel: string;
  chunkId: string;
  page: number | null;
  text: string;
  tokens: TextToken[];
  tokenSet: ReadonlySet<string>;
}

const chunkTextCache = new FastCache<CachedChunkEntry>({
  maxEntries: 1_500,
  maxBytes: 12 * 1024 * 1024, // 12 MB hard RAM ceiling
  ttlMs: 30 * 60_000,
});

interface CachedDocHeader {
  docId: string;
  title: string;
  citationLabel: string;
  chunkIds: string[];
  allChunksCached: boolean;
}

const docHeaderCache = new FastCache<CachedDocHeader>({
  maxEntries: 400,
  maxBytes: 2 * 1024 * 1024,
  ttlMs: 30 * 60_000,
});

function chunkCacheKey(docId: string, chunkId: string): string {
  return `${docId}::${chunkId}`;
}

export function clearQuoteGuardMemoryCache(): void {
  chunkTextCache.clear();
  docHeaderCache.clear();
}

export function getQuoteGuardMemoryCacheStats(): {
  chunkEntries: number;
  chunkBytes: number;
  docEntries: number;
} {
  const c = chunkTextCache.getStats();
  const d = docHeaderCache.getStats();
  return {
    chunkEntries: c.size,
    chunkBytes: c.bytesUsed,
    docEntries: d.size,
  };
}

function buildCitationLabel(detail: {
  title: string;
  authors?: string[];
  year?: number | null;
}): string {
  const firstAuthor = detail.authors?.[0]?.trim();
  let surname = '';
  if (firstAuthor) {
    if (firstAuthor.includes(',')) {
      surname = firstAuthor.split(',')[0].trim();
    } else {
      const parts = firstAuthor.split(/\s+/);
      surname = parts[parts.length - 1] ?? firstAuthor;
    }
  }
  const suffix = (detail.authors?.length ?? 0) > 1 ? ' et al.' : '';
  if (surname && detail.year) {
    return `${surname}${suffix} (${detail.year})`;
  }
  if (surname) {
    return `${surname}${suffix}`;
  }
  const shortTitle = detail.title.trim().slice(0, 42);
  return detail.year ? `${shortTitle} (${detail.year})` : shortTitle || 'Library Source';
}

function computeChunksContentHash(
  docId: string,
  sha256: string | undefined,
  chunks: ReadonlyArray<{ id: string; text: string }>,
): string {
  const h = crypto.createHash('sha256');
  h.update(`v1|${docId}|${sha256 ?? ''}|`);
  for (let i = 0; i < chunks.length; i += 1) {
    h.update(chunks[i].id);
    h.update(':');
    h.update(chunks[i].text);
    h.update('\n');
  }
  return h.digest('hex');
}

function cacheDocumentChunks(detail: LibraryDocumentDetailFull): CachedDocHeader {
  const citationLabel = buildCitationLabel(detail);
  const chunkIds: string[] = [];

  for (let i = 0; i < detail.chunks.length; i += 1) {
    const ch = detail.chunks[i];
    if (!ch.text || ch.text.trim().length < 16) continue;
    chunkIds.push(ch.id);
    const tokens = tokenizeWithOffsets(ch.text);
    const tokenSet = new Set(tokens.map((t) => t.token));
    const entry: CachedChunkEntry = {
      docId: detail.id,
      docTitle: detail.title,
      citationLabel,
      chunkId: ch.id,
      page: typeof ch.pageNumber === 'number' && ch.pageNumber > 0 ? ch.pageNumber : null,
      text: ch.text,
      tokens,
      tokenSet,
    };
    const estBytes = ch.text.length * 2 + tokens.length * 48 + 256;
    chunkTextCache.set(chunkCacheKey(detail.id, ch.id), entry, undefined, estBytes);
  }

  const header: CachedDocHeader = {
    docId: detail.id,
    title: detail.title,
    citationLabel,
    chunkIds,
    allChunksCached: true,
  };
  docHeaderCache.set(detail.id, header, undefined, 256 + chunkIds.length * 32);
  return header;
}

const libDbStmtCache = new WeakMap<
  ReturnType<typeof getLibraryDb>,
  {
    docHeaderStmt: ReturnType<ReturnType<typeof getLibraryDb>['prepare']>;
    chunkStmt: ReturnType<ReturnType<typeof getLibraryDb>['prepare']>;
  }
>();

function getLibraryLookupStmts() {
  const db = getLibraryDb();
  let cached = libDbStmtCache.get(db);
  if (!cached) {
    cached = {
      docHeaderStmt: db.prepare('SELECT id, title, authors_json, year FROM documents WHERE id = ?'),
      chunkStmt: db.prepare(
        'SELECT id, page_number, text FROM document_chunks WHERE doc_id = ? AND id = ?',
      ),
    };
    libDbStmtCache.set(db, cached);
  }
  return cached;
}

function getOrLoadDocHeaderLightweight(docId: string): CachedDocHeader | null {
  const cached = docHeaderCache.get(docId);
  if (cached) return cached;

  const { docHeaderStmt } = getLibraryLookupStmts();
  const row = docHeaderStmt.get(docId) as
    | {
        id: string;
        title: string;
        authors_json: string | null;
        year: number | null;
      }
    | undefined;
  if (!row) return null;

  let authors: string[] = [];
  if (row.authors_json) {
    try {
      const parsed: unknown = JSON.parse(row.authors_json);
      if (Array.isArray(parsed)) {
        authors = parsed.filter((a): a is string => typeof a === 'string');
      }
    } catch {
      authors = [];
    }
  }

  const header: CachedDocHeader = {
    docId: row.id,
    title: row.title,
    citationLabel: buildCitationLabel({ title: row.title, authors, year: row.year }),
    chunkIds: [],
    allChunksCached: false,
  };
  docHeaderCache.set(row.id, header, undefined, 256);
  return header;
}

function loadChunkEntry(docId: string, chunkId: string): CachedChunkEntry | null {
  const key = chunkCacheKey(docId, chunkId);
  const cached = chunkTextCache.get(key);
  if (cached) return cached;

  // Lightweight single-chunk DB lookup avoids loading/tokenizing the entire document on a single-chunk miss
  const header = getOrLoadDocHeaderLightweight(docId);
  if (!header) return null;

  const { chunkStmt } = getLibraryLookupStmts();
  const chunkRow = chunkStmt.get(docId, chunkId) as
    | {
        id: string;
        page_number: number | null;
        text: string;
      }
    | undefined;
  if (!chunkRow || !chunkRow.text || chunkRow.text.trim().length < 16) return null;

  const tokens = tokenizeWithOffsets(chunkRow.text);
  const tokenSet = new Set(tokens.map((t) => t.token));
  const entry: CachedChunkEntry = {
    docId: header.docId,
    docTitle: header.title,
    citationLabel: header.citationLabel,
    chunkId: chunkRow.id,
    page: typeof chunkRow.page_number === 'number' && chunkRow.page_number > 0 ? chunkRow.page_number : null,
    text: chunkRow.text,
    tokens,
    tokenSet,
  };
  const estBytes = chunkRow.text.length * 2 + tokens.length * 48 + 256;
  chunkTextCache.set(key, entry, undefined, estBytes);
  if (!header.chunkIds.includes(chunkRow.id)) {
    header.chunkIds.push(chunkRow.id);
  }
  return entry;
}

function loadDocumentChunksForFallback(docId: string): CachedChunkEntry[] {
  const header = docHeaderCache.get(docId);
  if (header && header.allChunksCached) {
    const entries: CachedChunkEntry[] = [];
    let allFound = true;
    for (const cid of header.chunkIds) {
      const c = chunkTextCache.get(chunkCacheKey(docId, cid));
      if (!c) {
        allFound = false;
        break;
      }
      entries.push(c);
    }
    if (allFound) return entries;
  }

  const detail = getLibraryDocumentDetail(docId);
  if (!detail) return [];
  const nextHeader = cacheDocumentChunks(detail);
  const out: CachedChunkEntry[] = [];
  for (const cid of nextHeader.chunkIds) {
    const c = chunkTextCache.get(chunkCacheKey(docId, cid));
    if (c) out.push(c);
  }
  return out;
}

// ── Incremental Shingle Indexing ─────────────────────────────────────────────

export interface IndexDocumentResult {
  docId: string;
  indexed: boolean;
  shingleCount: number;
  rawTextBytes: number;
}

/**
 * Incrementally indexes a single library document's chunks into `library_shingle_index`
 * using 32-bit winnowed 5-gram hashes (k=5, window=4). Skips unchanged documents by content hash.
 */
export function indexLibraryDocumentShingles(
  docId: string,
  detailOverride?: LibraryDocumentDetailFull | null,
  options: { force?: boolean } = {},
): IndexDocumentResult {
  const detail = detailOverride ?? getLibraryDocumentDetail(docId);
  if (!detail) {
    return { docId, indexed: false, shingleCount: 0, rawTextBytes: 0 };
  }

  const contentHash = computeChunksContentHash(detail.id, detail.sha256, detail.chunks);
  const existingMeta = getIndexedDocMeta(detail.id);
  let rawTextBytes = 0;
  for (let i = 0; i < detail.chunks.length; i += 1) {
    rawTextBytes += Buffer.byteLength(detail.chunks[i].text, 'utf8');
  }

  if (!options.force && existingMeta && existingMeta.contentHash === contentHash) {
    return {
      docId: detail.id,
      indexed: false,
      shingleCount: existingMeta.shingleCount,
      rawTextBytes,
    };
  }

  const rows: ShingleIndexInsertRow[] = [];
  for (let i = 0; i < detail.chunks.length; i += 1) {
    const ch = detail.chunks[i];
    if (!ch.text || ch.text.trim().length < 16) continue;
    const tokens = tokenizeWithOffsets(ch.text);
    if (tokens.length < SHINGLE_K) continue;

    const shingles = winnow5Grams(tokens, WINNOW_WINDOW, SHINGLE_K);
    for (let j = 0; j < shingles.length; j += 1) {
      rows.push({
        chunkId: ch.id,
        fingerprint: shingles[j].fingerprint,
        tokenOffset: shingles[j].tokenOffset,
      });
    }
  }

  replaceDocShingles(detail.id, contentHash, detail.chunks.length, rows);
  cacheDocumentChunks(detail);

  return {
    docId: detail.id,
    indexed: true,
    shingleCount: rows.length,
    rawTextBytes,
  };
}

/**
 * Removes shingle rows & memory cache entries when a library document is deleted.
 */
export function removeLibraryDocumentShingles(docId: string): void {
  deleteDocShingles(docId);
  const header = docHeaderCache.get(docId);
  if (header) {
    for (const cid of header.chunkIds) {
      chunkTextCache.delete(chunkCacheKey(docId, cid));
    }
    docHeaderCache.delete(docId);
  }
}

/**
 * Incrementally indexes all (or scoped) library documents into `library_shingle_index`.
 */
export function reindexLibraryShingles(options: {
  sessionId?: string;
  scopedDocIds?: string[];
  force?: boolean;
} = {}): QuoteGuardReindexResult {
  const startedAt = performance.now();
  const targetDocIds = resolveTargetDocIds(options.sessionId, options.scopedDocIds);
  const existingMetaMap = getAllIndexedDocMetaMap();

  let indexedDocs = 0;
  let skippedDocs = 0;
  let totalShingles = 0;
  let totalRawBytes = 0;

  for (let i = 0; i < targetDocIds.length; i += 1) {
    const docId = targetDocIds[i];
    const existing = existingMetaMap.get(docId);

    // Fast skip without loading chunks if not forcing and doc already has meta
    if (!options.force && existing) {
      totalShingles += existing.shingleCount;
      skippedDocs += 1;
      continue;
    }

    const res = indexLibraryDocumentShingles(docId, undefined, { force: options.force });
    totalShingles += res.shingleCount;
    totalRawBytes += res.rawTextBytes;
    if (res.indexed) {
      indexedDocs += 1;
    } else {
      skippedDocs += 1;
    }
  }

  const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
  // Compact 32-bit fingerprint payload estimate (4 bytes per fingerprint)
  const estimatedIndexBytes = totalShingles * 4;

  return {
    indexedDocs,
    skippedDocs,
    totalShingles,
    totalRawBytes,
    estimatedIndexBytes,
    durationMs,
  };
}

export function getQuoteGuardIndexStats(): QuoteGuardIndexStats {
  return getShingleIndexStats();
}

function resolveTargetDocIds(sessionId?: string, scopedDocIds?: string[]): string[] {
  if (scopedDocIds && scopedDocIds.length > 0) {
    return Array.from(new Set(scopedDocIds.filter((id) => id.trim().length > 0)));
  }
  if (sessionId) {
    const councilDocs = listLibraryDocuments({ councilId: sessionId }).slice(0, 500);
    if (councilDocs.length > 0) {
      return councilDocs.map((d) => d.id);
    }
  }
  const allDocs = listLibraryDocuments().slice(0, 500);
  return allDocs.map((d) => d.id);
}

// ── Alignment & Source Window Extraction for Altered Quotes ──────────────────

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'were', 'was', 'are', 'have',
  'has', 'had', 'been', 'into', 'than', 'then', 'when', 'where', 'which', 'their',
  'there', 'these', 'those', 'about', 'after', 'before', 'between', 'under', 'over',
  'such', 'also', 'more', 'most', 'some', 'only', 'very', 'just', 'each', 'other',
]);

/**
 * Finds the best contiguous source substring inside `chunk` corresponding to `draftQuote`.
 * Uses token-position consensus (median offset shift) so even quotes with missing `"not"`
 * or altered numbers align accurately to the exact source sentence/clause.
 */
function alignSourceWindowForQuote(
  chunk: CachedChunkEntry,
  draftQuoteTokens: ReadonlyArray<TextToken>,
): { verbatim: string; tokenOverlap: number } | null {
  const srcTokens = chunk.tokens;
  if (srcTokens.length === 0 || draftQuoteTokens.length === 0) return null;

  // Build inverted positions map for source tokens
  const srcPosMap = new Map<string, number[]>();
  for (let i = 0; i < srcTokens.length; i += 1) {
    const tok = srcTokens[i].token;
    let list = srcPosMap.get(tok);
    if (!list) {
      list = [];
      srcPosMap.set(tok, list);
    }
    list.push(i);
  }

  // Vote on alignment offset `srcIdx - draftIdx` (weighted higher for non-stop words)
  const offsetVotes = new Map<number, number>();
  for (let d = 0; d < draftQuoteTokens.length; d += 1) {
    const tok = draftQuoteTokens[d].token;
    const positions = srcPosMap.get(tok);
    if (!positions) continue;
    const weight = STOP_WORDS.has(tok) ? 1 : 3;
    for (let p = 0; p < positions.length; p += 1) {
      const shift = positions[p] - d;
      // Bucket shift within +-2 tokens so insertions/deletions reinforce the same anchor
      for (let delta = -2; delta <= 2; delta += 1) {
        const key = shift + delta;
        const boost = delta === 0 ? weight : Math.max(1, weight - 1);
        offsetVotes.set(key, (offsetVotes.get(key) ?? 0) + boost);
      }
    }
  }

  if (offsetVotes.size === 0) return null;

  let bestShift = 0;
  let bestScore = -1;
  for (const [shift, score] of offsetVotes.entries()) {
    if (score > bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }

  // Coarse search window around the consensus alignment
  const margin = Math.max(4, Math.ceil(draftQuoteTokens.length * 0.35));
  const searchStart = Math.max(0, bestShift - margin);
  const searchEnd = Math.min(srcTokens.length - 1, bestShift + draftQuoteTokens.length - 1 + margin);

  // Refine exact start & end indices by anchoring first & last matching draft tokens in the window
  const firstDraftTok = draftQuoteTokens[0].token;
  const secondDraftTok = draftQuoteTokens[1]?.token;
  const lastDraftTok = draftQuoteTokens[draftQuoteTokens.length - 1].token;
  const prevLastDraftTok = draftQuoteTokens[draftQuoteTokens.length - 2]?.token;

  let startTokIdx = Math.max(0, Math.min(srcTokens.length - 1, bestShift));
  for (let i = searchStart; i <= Math.min(searchEnd, bestShift + margin); i += 1) {
    if (srcTokens[i].token === firstDraftTok) {
      startTokIdx = i;
      break;
    }
    if (secondDraftTok && srcTokens[i].token === secondDraftTok && i > 0) {
      startTokIdx = i - 1;
      break;
    }
  }

  const expectedEnd = Math.min(srcTokens.length - 1, startTokIdx + draftQuoteTokens.length - 1);
  let endTokIdx = expectedEnd;
  for (let i = Math.min(srcTokens.length - 1, expectedEnd + margin); i >= Math.max(startTokIdx, expectedEnd - margin); i -= 1) {
    if (srcTokens[i].token === lastDraftTok) {
      endTokIdx = i;
      break;
    }
    if (prevLastDraftTok && srcTokens[i].token === prevLastDraftTok && i + 1 < srcTokens.length) {
      endTokIdx = i + 1;
      break;
    }
  }

  if (endTokIdx < startTokIdx) {
    endTokIdx = Math.min(srcTokens.length - 1, startTokIdx + draftQuoteTokens.length - 1);
  }

  // Compute token recall of draft tokens inside aligned source window
  const windowTokenSet = new Set<string>();
  for (let i = startTokIdx; i <= endTokIdx; i += 1) {
    windowTokenSet.add(srcTokens[i].token);
  }
  let matchedDraftCount = 0;
  for (let d = 0; d < draftQuoteTokens.length; d += 1) {
    if (windowTokenSet.has(draftQuoteTokens[d].token)) {
      matchedDraftCount += 1;
    }
  }
  const tokenOverlap = matchedDraftCount / Math.max(1, draftQuoteTokens.length);

  let charStart = srcTokens[startTokIdx].start;
  let charEnd = srcTokens[endTokIdx].end;
  // Include immediate trailing sentence punctuation if present right after the last token
  const trailingChar = chunk.text[charEnd];
  if (trailingChar && /[.,;!?%]/.test(trailingChar)) {
    charEnd += 1;
  }

  const verbatim = chunk.text.slice(charStart, charEnd).trim();
  if (!verbatim) return null;

  return { verbatim, tokenOverlap };
}

// ── Contiguous Run & Sliding-Window Jaccard Expansion for Borrowed Wording ──

interface RawBorrowedCandidate {
  from: number;
  to: number;
  draftExcerpt: string;
  sourceSnippet: string;
  docId: string;
  docTitle: string;
  citationLabel: string;
  page: number | null;
  chunkId: string;
  sharedWordCount: number;
  overlapPct: number;
  jaccardSimilarity: number;
  matchReason: 'contiguous_ngram' | 'jaccard_overlap' | 'both';
}

/**
 * Expands seed shingle hits between masked draft tokens and a candidate library chunk into
 * maximal contiguous shared-word spans (`>= minBorrowedWords`) or high-Jaccard prose windows (`>= jaccardThreshold`).
 */
function expandBorrowedSpansInChunk(
  draftText: string,
  draftTokens: ReadonlyArray<TextToken>,
  chunk: CachedChunkEntry,
  seedPairs: ReadonlyArray<{ draftTokIdx: number; srcTokIdx: number }>,
  minBorrowedWords: number,
  jaccardThreshold: number,
): RawBorrowedCandidate[] {
  const srcTokens = chunk.tokens;
  if (draftTokens.length < minBorrowedWords || srcTokens.length < minBorrowedWords) return [];

  const hits: RawBorrowedCandidate[] = [];
  // Deduplicate seed diagonals (`srcIdx - draftIdx`) within small tolerance so we don't re-expand identical runs
  const visitedRanges: Array<[number, number]> = [];
  const isCovered = (dStart: number, dEnd: number): boolean =>
    visitedRanges.some(([a, b]) => dStart >= a && dEnd <= b);

  for (let s = 0; s < seedPairs.length; s += 1) {
    const { draftTokIdx, srcTokIdx } = seedPairs[s];
    if (isCovered(draftTokIdx, draftTokIdx + SHINGLE_K - 1)) continue;

    // 1. Expand backward & forward allowing up to 1 single-word skip/substitution inside a tight run
    let dLeft = draftTokIdx;
    let sLeft = srcTokIdx;
    while (dLeft > 0 && sLeft > 0) {
      if (draftTokens[dLeft - 1].token === srcTokens[sLeft - 1].token) {
        dLeft -= 1;
        sLeft -= 1;
      } else if (
        dLeft >= 2 &&
        sLeft >= 2 &&
        draftTokens[dLeft - 2].token === srcTokens[sLeft - 2].token
      ) {
        dLeft -= 2;
        sLeft -= 2;
      } else if (dLeft >= 2 && draftTokens[dLeft - 2].token === srcTokens[sLeft - 1].token) {
        dLeft -= 2;
        sLeft -= 1;
      } else if (sLeft >= 2 && draftTokens[dLeft - 1].token === srcTokens[sLeft - 2].token) {
        dLeft -= 1;
        sLeft -= 2;
      } else {
        break;
      }
    }

    let dRight = Math.min(draftTokens.length - 1, draftTokIdx + SHINGLE_K - 1);
    let sRight = Math.min(srcTokens.length - 1, srcTokIdx + SHINGLE_K - 1);
    while (dRight + 1 < draftTokens.length && sRight + 1 < srcTokens.length) {
      if (draftTokens[dRight + 1].token === srcTokens[sRight + 1].token) {
        dRight += 1;
        sRight += 1;
      } else if (
        dRight + 2 < draftTokens.length &&
        sRight + 2 < srcTokens.length &&
        draftTokens[dRight + 2].token === srcTokens[sRight + 2].token
      ) {
        dRight += 2;
        sRight += 2;
      } else if (
        dRight + 2 < draftTokens.length &&
        draftTokens[dRight + 2].token === srcTokens[sRight + 1].token
      ) {
        dRight += 2;
        sRight += 1;
      } else if (
        sRight + 2 < srcTokens.length &&
        draftTokens[dRight + 1].token === srcTokens[sRight + 2].token
      ) {
        dRight += 1;
        sRight += 2;
      } else {
        break;
      }
    }

    // Never cross a hard paragraph break (`\n\n`) inside the draft
    const rawFrom = draftTokens[dLeft].start;
    const rawTo = draftTokens[dRight].end;
    const excerptCheck = draftText.slice(rawFrom, rawTo);
    if (excerptCheck.includes('\n\n')) {
      // Trim to the paragraph containing the seed token
      const seedPos = draftTokens[draftTokIdx].start;
      const paraStart = draftText.lastIndexOf('\n\n', seedPos);
      const paraEnd = draftText.indexOf('\n\n', seedPos);
      const minChar = paraStart >= 0 ? paraStart + 2 : 0;
      const maxChar = paraEnd >= 0 ? paraEnd : draftText.length;
      while (dLeft < draftTokIdx && draftTokens[dLeft].start < minChar) {
        dLeft += 1;
        if (sLeft < sRight) sLeft += 1;
      }
      while (dRight > draftTokIdx && draftTokens[dRight].end > maxChar) {
        dRight -= 1;
        if (sRight > sLeft) sRight -= 1;
      }
    }

    // Compute exact contiguous shared word count & Jaccard overlap on the expanded window
    const draftWinSet = new Set<string>();
    const srcWinSet = new Set<string>();
    for (let i = dLeft; i <= dRight; i += 1) draftWinSet.add(draftTokens[i].token);
    for (let i = sLeft; i <= sRight; i += 1) srcWinSet.add(srcTokens[i].token);

    let intersection = 0;
    for (const tok of draftWinSet) {
      if (srcWinSet.has(tok)) intersection += 1;
    }
    const union = draftWinSet.size + srcWinSet.size - intersection;
    const jaccard = union > 0 ? intersection / union : 0;

    // Count exact shared ordered tokens across [dLeft..dRight]
    let sharedWordCount = 0;
    for (let i = dLeft; i <= dRight; i += 1) {
      if (srcWinSet.has(draftTokens[i].token)) {
        sharedWordCount += 1;
      }
    }

    // Also measure longest strictly contiguous exact token run (indel-tolerant DP)
    let longestRun = 0;
    const dLen = dRight - dLeft + 1;
    const sLen = sRight - sLeft + 1;
    const prevDp = new Uint16Array(sLen + 1);
    for (let i = 0; i < dLen; i += 1) {
      const dTok = draftTokens[dLeft + i].token;
      for (let j = sLen - 1; j >= 0; j -= 1) {
        if (dTok === srcTokens[sLeft + j].token) {
          const val = prevDp[j] + 1;
          prevDp[j + 1] = val;
          if (val > longestRun) longestRun = val;
        } else {
          prevDp[j + 1] = 0;
        }
      }
    }

    const meetsContiguous = sharedWordCount >= minBorrowedWords && longestRun >= Math.min(minBorrowedWords, 5);
    const meetsJaccard =
      dRight - dLeft + 1 >= minBorrowedWords &&
      sharedWordCount >= Math.max(5, minBorrowedWords - 1) &&
      jaccard >= jaccardThreshold;

    if (!meetsContiguous && !meetsJaccard) continue;

    visitedRanges.push([dLeft, dRight]);

    const from = draftTokens[dLeft].start;
    const to = draftTokens[dRight].end;
    const draftExcerpt = draftText.slice(from, to).trim();

    // Expand source snippet by a small context window (+/- 4 tokens) for readable popover comparison
    const ctxLeft = Math.max(0, sLeft - 4);
    const ctxRight = Math.min(srcTokens.length - 1, sRight + 4);
    const sourceSnippet = chunk.text
      .slice(srcTokens[ctxLeft].start, srcTokens[ctxRight].end)
      .replace(/\s+/g, ' ')
      .trim();

    const overlapPct = Math.round(
      Math.max(jaccard, sharedWordCount / Math.max(1, dRight - dLeft + 1)) * 100,
    );

    const matchReason: RawBorrowedCandidate['matchReason'] =
      meetsContiguous && meetsJaccard
        ? 'both'
        : meetsContiguous
          ? 'contiguous_ngram'
          : 'jaccard_overlap';

    hits.push({
      from,
      to,
      draftExcerpt,
      sourceSnippet,
      docId: chunk.docId,
      docTitle: chunk.docTitle,
      citationLabel: chunk.citationLabel,
      page: chunk.page,
      chunkId: chunk.chunkId,
      sharedWordCount,
      overlapPct: Math.min(100, Math.max(1, overlapPct)),
      jaccardSimilarity: Math.round(jaccard * 1000) / 1000,
      matchReason,
    });
  }

  return hits;
}

function mergeOverlappingBorrowedHits(
  candidates: RawBorrowedCandidate[],
  maxHits: number,
): BorrowedWordingHit[] {
  if (candidates.length === 0) return [];
  // Prefer higher sharedWordCount, then higher jaccard, then earlier position
  const sorted = [...candidates].sort((a, b) => {
    if (b.sharedWordCount !== a.sharedWordCount) return b.sharedWordCount - a.sharedWordCount;
    if (b.jaccardSimilarity !== a.jaccardSimilarity) return b.jaccardSimilarity - a.jaccardSimilarity;
    return a.from - b.from;
  });

  const kept: RawBorrowedCandidate[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const cand = sorted[i];
    const overlapsExisting = kept.some((k) => {
      const overlapStart = Math.max(k.from, cand.from);
      const overlapEnd = Math.min(k.to, cand.to);
      if (overlapEnd <= overlapStart) return false;
      const overlapLen = overlapEnd - overlapStart;
      const minLen = Math.max(1, Math.min(k.to - k.from, cand.to - cand.from));
      return overlapLen / minLen >= 0.35;
    });
    if (overlapsExisting) continue;
    kept.push(cand);
    if (kept.length >= maxHits) break;
  }

  kept.sort((a, b) => a.from - b.from);
  return kept.map((item, idx) => ({
    ...item,
    id: `bw-${idx + 1}-${item.from}-${item.to}`,
  }));
}

// ── Main Zero-LLM Draft Scanner ──────────────────────────────────────────────

export interface CheckDraftOptions {
  sessionId?: string;
  minBorrowedWords?: number;
  jaccardThreshold?: number;
  maxHits?: number;
  /** Skip automatic lazy indexing check when caller already verified index is up to date. */
  skipLazyIndex?: boolean;
}

/**
 * Zero-LLM deterministic scan of a draft against the user's scoped library documents:
 * 1. **Altered-Quote Detector**: Checks every `"..."`, `“...”`, and `> ...` quote against library passages
 *    using 5-gram Winnowing lookup + O(ND) Myers character diffing (ignoring valid `[...]` & `[sic]`).
 * 2. **Unquoted Borrowed-Wording Detector**: Masks quoted spans and scans remaining prose for contiguous
 *    shared n-gram runs (`>= minBorrowedWords`, default 7) or high Jaccard overlap (`>= 0.45`).
 */
export function checkDraftAgainstLibrary(
  draftText: string,
  scopedDocIds?: string[],
  options: CheckDraftOptions = {},
): QuoteGuardScanResult {
  const startedAt = performance.now();
  const minBorrowedWords = Math.max(5, Math.min(20, options.minBorrowedWords ?? 7));
  const jaccardThreshold = Math.max(0.25, Math.min(0.95, options.jaccardThreshold ?? 0.45));
  const maxHits = Math.max(1, Math.min(200, options.maxHits ?? 80));

  const targetDocIds = resolveTargetDocIds(options.sessionId, scopedDocIds);
  const draftAllTokens = tokenizeWithOffsets(draftText);

  if (!draftText.trim() || targetDocIds.length === 0) {
    return {
      alteredQuotes: [],
      borrowedSpans: [],
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      indexedDocCount: targetDocIds.length,
      scannedWordCount: draftAllTokens.length,
      quotedSpanCount: 0,
    };
  }

  // Ensure any unindexed scoped documents are indexed lazily (content-hash skipped if already indexed)
  if (!options.skipLazyIndex) {
    const metaMap = getAllIndexedDocMetaMap();
    for (let i = 0; i < targetDocIds.length; i += 1) {
      if (!metaMap.has(targetDocIds[i])) {
        indexLibraryDocumentShingles(targetDocIds[i]);
      }
    }
  }

  // ── 1. Altered-Quote Detector ─────────────────────────────────────────────
  const quotedSpans = extractQuotedSpans(draftText, 5);
  const alteredQuotes: AlteredQuoteHit[] = [];

  // Pre-parse all quoted spans and batch all quote fingerprints into 1 SQLite query (eliminates N+1)
  interface PreparedQuoteSpan {
    span: (typeof quotedSpans)[number];
    quoteTokens: TextToken[];
    uniqueQuoteFps: number[];
  }
  const preparedQuotes: PreparedQuoteSpan[] = [];
  const allQuoteFpSet = new Set<number>();

  for (let q = 0; q < quotedSpans.length; q += 1) {
    const span = quotedSpans[q];
    const parsedBrackets = parseQuoteEditorialBrackets(span.innerText);
    const searchText = parsedBrackets.cleanedForSearch || span.innerText;
    const quoteTokens = tokenizeWithOffsets(searchText);
    if (quoteTokens.length < 4) continue;

    const quoteHashes = computeKgramHashes(quoteTokens, SHINGLE_K);
    const uniqueQuoteFps: number[] = [];
    if (quoteHashes.length > 0) {
      const seenInQuote = new Set<number>();
      for (let h = 0; h < quoteHashes.length; h += 1) {
        const fp = quoteHashes[h];
        if (!seenInQuote.has(fp)) {
          seenInQuote.add(fp);
          uniqueQuoteFps.push(fp);
          allQuoteFpSet.add(fp);
        }
      }
    }
    preparedQuotes.push({ span, quoteTokens, uniqueQuoteFps });
  }

  const quoteMatchesByFp = new Map<number, ShingleMatchRow[]>();
  if (allQuoteFpSet.size > 0) {
    const batchedMatches = queryShinglesByFingerprints(Array.from(allQuoteFpSet), targetDocIds);
    for (let m = 0; m < batchedMatches.length; m += 1) {
      const row = batchedMatches[m];
      let list = quoteMatchesByFp.get(row.fingerprint);
      if (!list) {
        list = [];
        quoteMatchesByFp.set(row.fingerprint, list);
      }
      list.push(row);
    }
  }

  for (let q = 0; q < preparedQuotes.length && alteredQuotes.length < maxHits; q += 1) {
    const { span, quoteTokens, uniqueQuoteFps } = preparedQuotes[q];

    // Fast path: aggregate pre-fetched winnowed shingle hits for this quote
    const candidateScoreByChunk = new Map<string, { docId: string; chunkId: string; hits: number }>();

    for (let f = 0; f < uniqueQuoteFps.length; f += 1) {
      const matches = quoteMatchesByFp.get(uniqueQuoteFps[f]);
      if (!matches) continue;
      for (let m = 0; m < matches.length; m += 1) {
        const row = matches[m];
        const key = chunkCacheKey(row.docId, row.chunkId);
        const existing = candidateScoreByChunk.get(key);
        if (existing) {
          existing.hits += 1;
        } else {
          candidateScoreByChunk.set(key, {
            docId: row.docId,
            chunkId: row.chunkId,
            hits: 1,
          });
        }
      }
    }

    // Secondary fallback for heavily-altered short quotes where every 5-gram was broken
    // (e.g. missing "not" + changed number in a 10-word quote)
    let rankedChunks: CachedChunkEntry[] = [];
    if (candidateScoreByChunk.size > 0) {
      const topKeys = Array.from(candidateScoreByChunk.values())
        .sort((a, b) => b.hits - a.hits)
        .slice(0, 6);
      for (const item of topKeys) {
        const entry = loadChunkEntry(item.docId, item.chunkId);
        if (entry) rankedChunks.push(entry);
      }
    } else if (targetDocIds.length <= 40) {
      // Lightweight token-overlap scan over scoped docs (capped at 40 docs so latency stays < 5ms)
      const distinctive = quoteTokens
        .map((t) => t.token)
        .filter((t) => t.length >= 4 && !STOP_WORDS.has(t));
      const uniqueDistinctive = Array.from(new Set(distinctive));
      if (uniqueDistinctive.length >= 3) {
        const scoredFallback: Array<{ chunk: CachedChunkEntry; score: number }> = [];
        for (let d = 0; d < targetDocIds.length; d += 1) {
          const chunks = loadDocumentChunksForFallback(targetDocIds[d]);
          for (let c = 0; c < chunks.length; c += 1) {
            const ch = chunks[c];
            let hits = 0;
            for (let t = 0; t < uniqueDistinctive.length; t += 1) {
              if (ch.tokenSet.has(uniqueDistinctive[t])) hits += 1;
            }
            const ratio = hits / uniqueDistinctive.length;
            if (ratio >= 0.6) {
              scoredFallback.push({ chunk: ch, score: ratio });
            }
          }
        }
        scoredFallback.sort((a, b) => b.score - a.score);
        rankedChunks = scoredFallback.slice(0, 4).map((x) => x.chunk);
      }
    }

    if (rankedChunks.length === 0) continue;

    // Evaluate aligned verbatim passage for each top candidate chunk; pick the closest match
    let bestMatch: {
      chunk: CachedChunkEntry;
      verbatim: string;
      tokenOverlap: number;
      evalRes: ReturnType<typeof evaluateQuoteAgainstSource>;
    } | null = null;

    for (let c = 0; c < rankedChunks.length; c += 1) {
      const chunk = rankedChunks[c];
      const aligned = alignSourceWindowForQuote(chunk, quoteTokens);
      if (!aligned || aligned.tokenOverlap < 0.55) continue;

      const evalRes = evaluateQuoteAgainstSource(aligned.verbatim, span.innerText);

      // Exact match (or valid `[...]` / `[sic]` editorial quote) -> immediately cleared!
      if (!evalRes.hasSubstantiveChange) {
        bestMatch = { chunk, verbatim: aligned.verbatim, tokenOverlap: aligned.tokenOverlap, evalRes };
        break;
      }

      if (
        !bestMatch ||
        evalRes.similarity > bestMatch.evalRes.similarity ||
        (evalRes.similarity === bestMatch.evalRes.similarity &&
          aligned.tokenOverlap > bestMatch.tokenOverlap)
      ) {
        bestMatch = { chunk, verbatim: aligned.verbatim, tokenOverlap: aligned.tokenOverlap, evalRes };
      }
    }

    if (!bestMatch || !bestMatch.evalRes.hasSubstantiveChange) continue;

    // Require strong alignment similarity so unrelated quotes from external books aren't falsely paired
    if (bestMatch.evalRes.similarity < 0.45 && bestMatch.tokenOverlap < 0.65) continue;

    alteredQuotes.push({
      id: `aq-${alteredQuotes.length + 1}-${span.from}-${span.to}`,
      from: span.from,
      to: span.to,
      innerFrom: span.innerFrom,
      innerTo: span.innerTo,
      quoteKind: span.quoteKind,
      draftQuote: normalizeTypographicEquivalents(span.innerText),
      sourceVerbatim: normalizeTypographicEquivalents(bestMatch.verbatim),
      docId: bestMatch.chunk.docId,
      docTitle: bestMatch.chunk.docTitle,
      citationLabel: bestMatch.chunk.citationLabel,
      page: bestMatch.chunk.page,
      chunkId: bestMatch.chunk.chunkId,
      similarity: Math.round(bestMatch.evalRes.similarity * 1000) / 1000,
      editDistance: bestMatch.evalRes.editDistance,
      changeSummary: bestMatch.evalRes.changeSummary,
      diffSegments: bestMatch.evalRes.segments,
    });
  }

  // ── 2. Unquoted Borrowed-Wording Detector ─────────────────────────────────
  let maskedDraft = maskCodeRegionsPreservingOffsets(draftText);
  if (quotedSpans.length > 0) {
    const chars = maskedDraft.split('');
    for (let q = 0; q < quotedSpans.length; q += 1) {
      const span = quotedSpans[q];
      for (let idx = span.from; idx < span.to && idx < chars.length; idx += 1) {
        if (chars[idx] !== '\n') {
          chars[idx] = ' ';
        }
      }
    }
    maskedDraft = chars.join('');
  }

  const proseTokens = tokenizeWithOffsets(maskedDraft);
  let borrowedSpans: BorrowedWordingHit[] = [];

  if (proseTokens.length >= minBorrowedWords) {
    // Compute 5-gram hashes on unquoted prose.
    // For large drafts (> 4,000 words), stride-2 or winnowed draft hashes keep SQLite queries < 40ms
    // while still hitting every >= 8-word shared run with ~100% recall.
    const allProseHashes = computeKgramHashes(proseTokens, SHINGLE_K);
    const draftFpToOffsets = new Map<number, number[]>();

    // Always query every 5-gram (stride-1) to preserve the winnowing guarantee against winnowed source fingerprints
    const queryStride = 1;
    for (let i = 0; i < allProseHashes.length; i += queryStride) {
      const fp = allProseHashes[i];
      let list = draftFpToOffsets.get(fp);
      if (!list) {
        list = [];
        draftFpToOffsets.set(fp, list);
      }
      if (list.length < 12) {
        list.push(i);
      }
    }

    const uniqueQueryFps = Array.from(draftFpToOffsets.keys());
    const shingleMatches = queryShinglesByFingerprints(uniqueQueryFps, targetDocIds);

    // Group matching seed pairs by `(docId, chunkId)`
    const seedsByChunk = new Map<
      string,
      { docId: string; chunkId: string; pairs: Array<{ draftTokIdx: number; srcTokIdx: number }> }
    >();

    for (let i = 0; i < shingleMatches.length; i += 1) {
      const m = shingleMatches[i];
      const draftOffsets = draftFpToOffsets.get(m.fingerprint);
      if (!draftOffsets) continue;
      const key = chunkCacheKey(m.docId, m.chunkId);
      let bucket = seedsByChunk.get(key);
      if (!bucket) {
        bucket = { docId: m.docId, chunkId: m.chunkId, pairs: [] };
        seedsByChunk.set(key, bucket);
      }
      for (let d = 0; d < draftOffsets.length; d += 1) {
        bucket.pairs.push({ draftTokIdx: draftOffsets[d], srcTokIdx: m.tokenOffset });
      }
    }

    // Expand candidate spans only for chunks that matched at least 1 winnowed 5-gram
    const rawBorrowed: RawBorrowedCandidate[] = [];
    for (const bucket of seedsByChunk.values()) {
      const chunk = loadChunkEntry(bucket.docId, bucket.chunkId);
      if (!chunk) continue;
      const expanded = expandBorrowedSpansInChunk(
        draftText,
        proseTokens,
        chunk,
        bucket.pairs,
        minBorrowedWords,
        jaccardThreshold,
      );
      for (let e = 0; e < expanded.length; e += 1) {
        rawBorrowed.push(expanded[e]);
      }
    }

    borrowedSpans = mergeOverlappingBorrowedHits(rawBorrowed, maxHits);
  }

  const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;

  return {
    alteredQuotes,
    borrowedSpans,
    durationMs,
    indexedDocCount: targetDocIds.length,
    scannedWordCount: draftAllTokens.length,
    quotedSpanCount: quotedSpans.length,
  };
}
