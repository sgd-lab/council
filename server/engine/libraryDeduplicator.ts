import crypto from 'node:crypto';
import { FastCoalescingCache } from '../fastCache';
import {
  normalizeDoiInput,
  normalizeReadingStatus,
  pickHighestReadingStatus,
} from '../../src/council/libraryReadingStatus';
import type { LibraryReadingStatus } from '../../src/council/types';

export type DuplicateMatchReason =
  | 'exact_file'
  | 'exact_doi'
  | 'exact_identifier'
  | 'similar_title';

export interface DuplicateCandidateDoc {
  id: string;
  sha256: string;
  filename: string;
  title: string;
  authors: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  sourceUrl?: string | null;
  executiveSummary?: string | null;
  tags: string[];
  readingStatus?: LibraryReadingStatus;
  collectionIds: string[];
  linkedCouncilIds: string[];
  hasFile: boolean;
  pageCount: number;
  wordCount: number;
  chunkCount?: number;
  annotationCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SuggestedMergedMetadata {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
  sourceUrl: string | null;
  executiveSummary: string;
  readingStatus: LibraryReadingStatus;
  tags: string[];
  collectionIds: string[];
  linkedCouncilIds: string[];
}

export interface DuplicateCluster {
  clusterId: string;
  matchReason: DuplicateMatchReason;
  matchLabel: string;
  confidence: number;
  suggestedPrimaryId: string;
  documents: DuplicateCandidateDoc[];
  suggestedMerged: SuggestedMergedMetadata;
}

export interface DuplicateScanResult {
  fingerprint: string;
  clusters: DuplicateCluster[];
  totalDuplicateDocuments: number;
  scannedCount: number;
}

const DUPLICATE_CACHE_VERSION = 'v1';

const duplicateScanCache = new FastCoalescingCache<DuplicateScanResult>({
  maxEntries: 64,
  maxBytes: 4 * 1024 * 1024,
  ttlMs: 30_000,
});

const TITLE_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into',
  'is', 'it', 'of', 'on', 'or', 'that', 'the', 'to', 'using', 'via', 'with',
]);

export function normalizeDoiForMatch(doi?: string | null): string {
  if (!doi) return '';
  return normalizeDoiInput(doi).toLowerCase();
}

export function normalizeIdentifierForMatch(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/^arxiv:\s*/i, '')
    .replace(/^pmid:\s*/i, '')
    .replace(/v\d+$/i, '');
}

export function normalizeTitleForMatch(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeTitleForMatch(title: string): string[] {
  const norm = normalizeTitleForMatch(title);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter((tok) => tok.length >= 2 && !TITLE_STOPWORDS.has(tok));
}

export function jaccardTitleSimilarity(tokensA: readonly string[], tokensB: readonly string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function extractPrimaryAuthorSurname(authors: readonly string[]): string {
  const first = authors[0]?.trim();
  if (!first) return '';
  if (first.includes(',')) {
    return first.split(',')[0]!.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  }
  const parts = first.split(/\s+/).filter(Boolean);
  return (parts[parts.length - 1] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function scorePrimaryCandidate(doc: DuplicateCandidateDoc): number {
  let score = 0;
  if (doc.hasFile) score += 1000;
  score += Math.min(300, (doc.pageCount || 0) * 8);
  score += Math.min(180, Math.floor((doc.wordCount || 0) / 100));
  if (doc.doi && doc.doi.trim()) score += 140;
  if (doc.authors && doc.authors.length > 0) score += 90 + Math.min(40, doc.authors.length * 8);
  if (doc.year) score += 50;
  if (doc.venue && doc.venue.trim()) score += 45;
  if (doc.executiveSummary && doc.executiveSummary.trim().length > 20) score += 35;
  score += (doc.annotationCount ?? 0) * 40;
  score += (doc.linkedCouncilIds?.length ?? 0) * 25;
  score += (doc.tags?.length ?? 0) * 10;
  const status = normalizeReadingStatus(doc.readingStatus);
  if (status === 'key_paper') score += 70;
  else if (status === 'read') score += 45;
  else if (status === 'reading') score += 25;
  return score;
}

function looksLikeFilenameTitle(title: string, filename: string): boolean {
  const t = title.trim().toLowerCase();
  if (!t) return true;
  if (/\.(pdf|docx|txt|md|tex)$/i.test(t)) return true;
  const stem = filename.replace(/\.[^.]+$/, '').trim().toLowerCase();
  return Boolean(stem && t === stem && /[_-]/.test(stem));
}

const DRAFT_SUFFIX_RE = /\((?:preprint|draft|copy|working\s+paper|manuscript|v\d+)\)\s*$/i;

function pickRichestTitle(docs: readonly DuplicateCandidateDoc[], primary: DuplicateCandidateDoc): string {
  const ordered = [primary, ...docs.filter((d) => d.id !== primary.id)];
  const humanTitled = ordered.filter((d) => !looksLikeFilenameTitle(d.title, d.filename));
  const pool = humanTitled.length > 0 ? humanTitled : ordered;
  const cleanPublished = pool.filter((d) => !DRAFT_SUFFIX_RE.test(d.title.trim()));
  const preferredPool = cleanPublished.length > 0 ? cleanPublished : pool;

  const primaryClean = preferredPool.find((d) => d.id === primary.id);
  if (primaryClean && primaryClean.title.trim().length >= 16) {
    return primaryClean.title.trim();
  }

  let best = preferredPool[0]!.title.trim();
  for (const candidate of preferredPool) {
    const t = candidate.title.trim();
    if (t.length > best.length && t.length <= 280) {
      best = t;
    }
  }
  return best || primary.title;
}

function pickRichestAuthors(docs: readonly DuplicateCandidateDoc[], primary: DuplicateCandidateDoc): string[] {
  const ordered = [primary, ...docs.filter((d) => d.id !== primary.id)];
  let best = primary.authors ?? [];
  for (const candidate of ordered) {
    const authors = (candidate.authors ?? []).map((a) => a.trim()).filter(Boolean);
    if (authors.length > best.length) {
      best = authors;
    } else if (authors.length === best.length && authors.join('').length > best.join('').length) {
      best = authors;
    }
  }
  return best;
}

function pickFirstNonEmptyString(
  docs: readonly DuplicateCandidateDoc[],
  primary: DuplicateCandidateDoc,
  getter: (d: DuplicateCandidateDoc) => string | null | undefined,
): string | null {
  const primaryVal = getter(primary)?.trim();
  if (primaryVal) return primaryVal;
  for (const d of docs) {
    if (d.id === primary.id) continue;
    const val = getter(d)?.trim();
    if (val) return val;
  }
  return null;
}

function pickLongestNonEmptyString(
  docs: readonly DuplicateCandidateDoc[],
  primary: DuplicateCandidateDoc,
  getter: (d: DuplicateCandidateDoc) => string | null | undefined,
): string {
  let best = getter(primary)?.trim() ?? '';
  for (const d of docs) {
    const val = getter(d)?.trim() ?? '';
    if (val.length > best.length) best = val;
  }
  return best;
}

export function buildMergedDocumentPreview(
  docs: readonly DuplicateCandidateDoc[],
  preferredPrimaryId?: string,
): { primaryId: string; suggestedMerged: SuggestedMergedMetadata } {
  if (docs.length === 0) {
    throw new Error('Cannot build merge preview for empty document list.');
  }
  const ranked = [...docs].sort((a, b) => {
    const diff = scorePrimaryCandidate(b) - scorePrimaryCandidate(a);
    if (diff !== 0) return diff;
    return a.createdAt.localeCompare(b.createdAt);
  });
  const primary =
    (preferredPrimaryId ? docs.find((d) => d.id === preferredPrimaryId) : undefined) ?? ranked[0]!;

  const tagSet = new Set<string>();
  const collSet = new Set<string>();
  const councilSet = new Set<string>();
  for (const d of docs) {
    for (const t of d.tags ?? []) {
      const clean = t.trim().toLowerCase();
      if (clean) tagSet.add(clean);
    }
    for (const cid of d.collectionIds ?? []) {
      if (cid) collSet.add(cid);
    }
    for (const lid of d.linkedCouncilIds ?? []) {
      if (lid) councilSet.add(lid);
    }
  }

  let year: number | null = primary.year ?? null;
  if (year === null) {
    for (const d of docs) {
      if (typeof d.year === 'number' && Number.isFinite(d.year)) {
        year = d.year;
        break;
      }
    }
  }

  const rawDoi = pickFirstNonEmptyString(docs, primary, (d) => d.doi);
  const suggestedMerged: SuggestedMergedMetadata = {
    title: pickRichestTitle(docs, primary),
    authors: pickRichestAuthors(docs, primary),
    year,
    venue: pickFirstNonEmptyString(docs, primary, (d) => d.venue),
    doi: rawDoi ? normalizeDoiInput(rawDoi) : null,
    arxivId: pickFirstNonEmptyString(docs, primary, (d) => d.arxivId),
    pmid: pickFirstNonEmptyString(docs, primary, (d) => d.pmid),
    sourceUrl: pickFirstNonEmptyString(docs, primary, (d) => d.sourceUrl),
    executiveSummary: pickLongestNonEmptyString(docs, primary, (d) => d.executiveSummary),
    readingStatus: pickHighestReadingStatus(docs.map((d) => d.readingStatus)),
    tags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
    collectionIds: Array.from(collSet),
    linkedCouncilIds: Array.from(councilSet),
  };

  return {
    primaryId: primary.id,
    suggestedMerged,
  };
}

const REASON_RANK: Record<DuplicateMatchReason, number> = {
  exact_file: 4,
  exact_doi: 3,
  exact_identifier: 2,
  similar_title: 1,
};

const REASON_LABEL: Record<DuplicateMatchReason, string> = {
  exact_file: 'Identical file',
  exact_doi: 'Same DOI',
  exact_identifier: 'Same identifier',
  similar_title: 'Matching title',
};

const REASON_CONFIDENCE: Record<DuplicateMatchReason, number> = {
  exact_file: 1.0,
  exact_doi: 0.99,
  exact_identifier: 0.96,
  similar_title: 0.86,
};

export function computeLibraryDuplicateFingerprint(docs: readonly DuplicateCandidateDoc[]): string {
  const hash = crypto.createHash('sha256');
  hash.update(DUPLICATE_CACHE_VERSION);
  const sorted = [...docs].sort((a, b) => a.id.localeCompare(b.id));
  for (const d of sorted) {
    hash.update('|');
    hash.update(d.id);
    hash.update(':');
    hash.update(d.updatedAt || '');
    hash.update(':');
    hash.update(d.sha256 || '');
    hash.update(':');
    hash.update(d.doi || '');
    hash.update(':');
    hash.update(d.title || '');
    hash.update(':');
    hash.update(String(d.year ?? ''));
    hash.update(':');
    hash.update(d.readingStatus ?? 'to_read');
    hash.update(':');
    hash.update(String(d.annotationCount ?? 0));
  }
  return hash.digest('hex');
}

export function detectLibraryDuplicateClusters(
  docs: readonly DuplicateCandidateDoc[],
  opts?: { bypassCache?: boolean },
): DuplicateScanResult {
  const fingerprint = computeLibraryDuplicateFingerprint(docs);
  const cacheKey = `dup:${DUPLICATE_CACHE_VERSION}:${fingerprint}`;
  if (!opts?.bypassCache) {
    const cached = duplicateScanCache.get(cacheKey);
    if (cached) return cached;
  }

  const n = docs.length;
  if (n < 2) {
    const emptyResult: DuplicateScanResult = {
      fingerprint,
      clusters: [],
      totalDuplicateDocuments: 0,
      scannedCount: n,
    };
    duplicateScanCache.set(cacheKey, emptyResult);
    return emptyResult;
  }

  // Disjoint Set Union (Union-Find) for transitive duplicate clustering
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i += 1) parent[i] = i;
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };

  const clusterBestReason = new Map<number, DuplicateMatchReason>();
  const union = (a: number, b: number, reason: DuplicateMatchReason): void => {
    const ra = find(a);
    const rb = find(b);
    const existingA = clusterBestReason.get(ra);
    const existingB = clusterBestReason.get(rb);
    let best: DuplicateMatchReason = reason;
    if (existingA && REASON_RANK[existingA] > REASON_RANK[best]) best = existingA;
    if (existingB && REASON_RANK[existingB] > REASON_RANK[best]) best = existingB;
    if (ra !== rb) {
      parent[rb] = ra;
      clusterBestReason.delete(rb);
    }
    clusterBestReason.set(ra, best);
  };

  // 1. Exact SHA-256 content hash
  const bySha = new Map<string, number>();
  // 2. Exact normalized DOI
  const byDoi = new Map<string, number>();
  // 3. Exact normalized arXiv ID / PMID
  const byArxiv = new Map<string, number>();
  const byPmid = new Map<string, number>();
  // 4. Exact normalized title
  const byExactTitle = new Map<string, number>();
  // 5. Inverted token index for O(N) fuzzy title matching (avoids O(N^2) on large libraries)
  const tokenToIndices = new Map<string, number[]>();

  const normTitles = new Array<string>(n);
  const titleTokens = new Array<string[]>(n);
  const firstSurnames = new Array<string>(n);

  for (let i = 0; i < n; i += 1) {
    const doc = docs[i]!;
    const sha = (doc.sha256 || '').trim().toLowerCase();
    if (sha.length >= 16) {
      const prev = bySha.get(sha);
      if (prev !== undefined) union(prev, i, 'exact_file');
      else bySha.set(sha, i);
    }

    const doi = normalizeDoiForMatch(doc.doi);
    if (doi) {
      const prev = byDoi.get(doi);
      if (prev !== undefined) union(prev, i, 'exact_doi');
      else byDoi.set(doi, i);
    }

    const arxiv = normalizeIdentifierForMatch(doc.arxivId);
    if (arxiv) {
      const prev = byArxiv.get(arxiv);
      if (prev !== undefined) union(prev, i, 'exact_identifier');
      else byArxiv.set(arxiv, i);
    }

    const pmid = normalizeIdentifierForMatch(doc.pmid);
    if (pmid) {
      const prev = byPmid.get(pmid);
      if (prev !== undefined) union(prev, i, 'exact_identifier');
      else byPmid.set(pmid, i);
    }

    const normTitle = normalizeTitleForMatch(doc.title);
    normTitles[i] = normTitle;
    const tokens = tokenizeTitleForMatch(doc.title);
    titleTokens[i] = tokens;
    firstSurnames[i] = extractPrimaryAuthorSurname(doc.authors ?? []);

    if (normTitle.length >= 12) {
      const prev = byExactTitle.get(normTitle);
      if (prev !== undefined) {
        const docPrev = docs[prev]!;
        const doiA = normalizeDoiForMatch(docPrev.doi);
        const doiB = normalizeDoiForMatch(doc.doi);
        // Never merge two docs with explicitly DIFFERENT DOIs based solely on title
        if (!doiA || !doiB || doiA === doiB) {
          union(prev, i, 'similar_title');
        }
      } else {
        byExactTitle.set(normTitle, i);
      }
    }

    if (tokens.length >= 4) {
      // Index up to 6 longest/rarest tokens to bound fan-out
      const indexedTokens = [...new Set(tokens)]
        .sort((a, b) => b.length - a.length)
        .slice(0, 6);
      for (const tok of indexedTokens) {
        const list = tokenToIndices.get(tok);
        if (list) {
          if (list.length < 40) list.push(i);
        } else {
          tokenToIndices.set(tok, [i]);
        }
      }
    }
  }

  // Fuzzy title matching via candidate pairs from inverted index
  const checkedPairs = new Set<string>();
  for (let i = 0; i < n; i += 1) {
    const tokensA = titleTokens[i]!;
    if (tokensA.length < 4) continue;
    const docA = docs[i]!;
    const doiA = normalizeDoiForMatch(docA.doi);
    const candidateCounts = new Map<number, number>();
    const indexedTokens = [...new Set(tokensA)]
      .sort((a, b) => b.length - a.length)
      .slice(0, 6);
    for (const tok of indexedTokens) {
      const list = tokenToIndices.get(tok);
      if (!list) continue;
      for (const j of list) {
        if (j <= i) continue;
        candidateCounts.set(j, (candidateCounts.get(j) ?? 0) + 1);
      }
    }
    for (const [j, shared] of candidateCounts.entries()) {
      if (shared < 2) continue;
      if (find(i) === find(j)) continue;
      const pairKey = `${i}:${j}`;
      if (checkedPairs.has(pairKey)) continue;
      checkedPairs.add(pairKey);

      const docB = docs[j]!;
      const doiB = normalizeDoiForMatch(docB.doi);
      if (doiA && doiB && doiA !== doiB) continue;

      const sim = jaccardTitleSimilarity(tokensA, titleTokens[j]!);
      if (sim < 0.82) continue;

      const yearA = docA.year ?? null;
      const yearB = docB.year ?? null;
      const yearsCompatible = yearA === null || yearB === null || Math.abs(yearA - yearB) <= 1;
      const surnameA = firstSurnames[i]!;
      const surnameB = firstSurnames[j]!;
      const authorMatches = Boolean(surnameA && surnameB && surnameA === surnameB);

      if (sim >= 0.9 || (yearsCompatible && (authorMatches || yearA !== null && yearA === yearB))) {
        union(i, j, 'similar_title');
      }
    }
  }

  // Collect clusters with >= 2 docs
  const groups = new Map<number, DuplicateCandidateDoc[]>();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(docs[i]!);
    else groups.set(root, [docs[i]!]);
  }

  const clusters: DuplicateCluster[] = [];
  let totalDuplicateDocuments = 0;

  for (const [root, members] of groups.entries()) {
    if (members.length < 2) continue;
    const matchReason = clusterBestReason.get(root) ?? 'similar_title';
    const { primaryId, suggestedMerged } = buildMergedDocumentPreview(members);
    const orderedMembers = [
      ...members.filter((m) => m.id === primaryId),
      ...members
        .filter((m) => m.id !== primaryId)
        .sort((a, b) => scorePrimaryCandidate(b) - scorePrimaryCandidate(a)),
    ];
    const clusterId = crypto
      .createHash('sha256')
      .update(orderedMembers.map((m) => m.id).sort().join(','))
      .digest('hex')
      .slice(0, 12);

    clusters.push({
      clusterId,
      matchReason,
      matchLabel: REASON_LABEL[matchReason],
      confidence: REASON_CONFIDENCE[matchReason],
      suggestedPrimaryId: primaryId,
      documents: orderedMembers,
      suggestedMerged,
    });
    totalDuplicateDocuments += members.length - 1;
  }

  clusters.sort((a, b) => {
    const confDiff = b.confidence - a.confidence;
    if (confDiff !== 0) return confDiff;
    return b.documents.length - a.documents.length;
  });

  const result: DuplicateScanResult = {
    fingerprint,
    clusters,
    totalDuplicateDocuments,
    scannedCount: n,
  };
  duplicateScanCache.set(cacheKey, result);
  return result;
}

export function clearLibraryDuplicateCache(): void {
  duplicateScanCache.clear();
}
