import * as XLSX from 'xlsx';
import {
  computeDraftAuditSummaryCounts,
  getDraftAuditVerdictLabel,
  getMetadataDiffFieldLabel,
  type DraftAuditDetail,
  type DraftAuditExportFormat,
  type DraftAuditItem,
  type DraftAuditRecord,
  type DraftAuditResolutionSource,
  type DraftAuditStreamEvent,
  type DraftAuditVerdict,
  type MetadataFieldDiff,
} from '../../src/council/draftAuditTypes';
import { extractPrimarySurname } from '../../src/council/termDriftScanner';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import {
  lookupCrossrefDoiMetadata,
  normalizeArxivId,
  runAcademicSearchProvider,
  type CrossrefDoiLookupResult,
} from '../academicSearch';
import { getCouncilSession } from '../councilEngine';
import { parseDocumentBuffer, type ParsedPageWithSpans } from '../documentParser';
import {
  checkpointDraftAuditItems,
  createDraftAudit,
  getDraftAuditById,
  getDraftAuditDetail,
  insertDraftAuditItems,
  listDraftAuditItems,
  updateDraftAuditProgress,
  upsertDraftAuditSources,
  type DraftAuditItemResultPatch,
  type InsertDraftAuditItemInput,
  type UpsertDraftAuditSourceInput,
} from '../draftAuditDb';
import { classifyEpistemicTier } from '../epistemicEngine';
import {
  computeSha256,
  findLibraryDocumentByDoi,
  getLibraryDocumentDetail,
  listLibraryDocuments,
  type LibraryDocumentDetailFull,
  type LibraryDocumentFull,
} from '../libraryDb';
import { computeContentSha256 } from '../projectsDb';
import { computeSentenceHash, splitIntoSentences } from '../verification/claimExtractor';
import { evaluateClaimLocally, runHybridClaimVerification } from '../verification/hybridVerifier';
import {
  createLibraryChunkLoader,
  retrieveEvidenceContextForClaim,
  tokenizeForRetrieval,
} from '../verification/passageRetriever';
import {
  formatRetractionWatchNote,
  getDefaultRetractionWatchIndex,
  type RetractionWatchIndex,
} from '../verification/retractionIndex';
import type { EvidenceChunkLoader, GranularVerdict } from '../verification/types';
import {
  computeStableHash,
  featureRuntime,
  isAbortError,
  mapWithConcurrency,
  type FeatureRuntime,
} from './featureRuntime';

export const DRAFT_AUDIT_CONCURRENCY = 4;
export const DRAFT_AUDIT_CHECKPOINT_SIZE = 10;
export const DRAFT_AUDIT_MAX_CITATIONS = 500;
export const DRAFT_AUDIT_MAX_SOURCES = 500;
const DRAFT_AUDIT_CACHE_VERSION = 'v1';

export interface ParsedBibliographyEntry {
  key: string;
  refNumber?: number;
  firstAuthorSurname?: string;
  authorsText: string;
  authors?: string[];
  year?: number;
  title: string;
  venue?: string;
  doi?: string;
  pmid?: string;
  arxivId?: string;
  url?: string;
  rawText: string;
}

export interface ExtractedDraftCitation {
  orderIndex: number;
  locationLabel: string;
  draftSentence: string;
  rawCitationText: string;
  citationKind: 'ev_id' | 'numbered' | 'author_year';
  evId?: string;
  refNumber?: number;
  citedSurname?: string;
  citedYear?: number;
  bibliographyEntry?: ParsedBibliographyEntry;
}

export interface ResolvedCitationTarget {
  docId: string | null;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  pmid?: string;
  url?: string;
  source: DraftAuditResolutionSource;
  confidence: number;
  evidenceRecord: EvidenceRecord;
  metadataDiffs: MetadataFieldDiff[];
  abstractOrSummary: string;
}

export interface SecondaryCitationDetection {
  isSecondary: boolean;
  reason: string;
  originalSourceHint: string | null;
}

export interface CachedVerificationOutcome {
  verdict: DraftAuditVerdict;
  sourcePassage: string;
  sourcePage: number | null;
  mismatchExplanation: string;
  originalSourceHint: string | null;
}

export type AcademicPaperHit = Awaited<ReturnType<typeof runAcademicSearchProvider>>[number];

export interface DraftAuditEngineDeps {
  getSession?: (sessionId: string) => CouncilSession | null | undefined;
  listLibraryDocs?: (councilId?: string) => LibraryDocumentFull[];
  getLibraryDocDetail?: (docId: string) => LibraryDocumentDetailFull | null;
  findLibraryDocByDoi?: (doi: string) => LibraryDocumentFull | null;
  lookupCrossrefDoi?: (
    doi: string,
    signal?: AbortSignal,
  ) => Promise<CrossrefDoiLookupResult | null>;
  searchAcademic?: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<AcademicPaperHit[]>;
  retractionIndex?: RetractionWatchIndex;
  chunkLoader?: EvidenceChunkLoader;
  runtime?: FeatureRuntime;
  checkpointSize?: number;
  concurrency?: number;
  verifyClaimOverride?: (params: {
    draftSentence: string;
    evidence: EvidenceRecord;
    chunkLoader: EvidenceChunkLoader;
    signal?: AbortSignal;
  }) => Promise<{
    granularVerdict: GranularVerdict;
    rationale: string;
    sourcePassage: string;
    sourcePage: number | null;
  }>;
  onBeforeItem?: (item: DraftAuditItem, index: number) => Promise<void> | void;
}

export interface PrepareDraftAuditInput {
  sessionId: string;
  filename: string;
  text?: string;
  fileBuffer?: Buffer;
  mimeType?: string;
}

export interface RunDraftAuditOptions {
  signal?: AbortSignal;
  offlineOnly?: boolean;
  modelId?: string;
  onEvent?: (event: DraftAuditStreamEvent) => void;
  deps?: DraftAuditEngineDeps;
}

// ── String Normalization & Similarity Helpers ────────────────────────────────

export function normalizeDoiClean(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .trim()
    .toLowerCase();
  if (!/^10\.\d{4,9}\/\S+$/.test(cleaned)) return undefined;
  return cleaned;
}

export function normalizeTitleForComparison(title: string): string {
  // Strip common Library display prefixes like "Chen et al. (2023) — Paper Title"
  const stripped = String(title || '').replace(
    /^[A-Z][A-Za-z'&\s.-]{1,42}\(\s*(?:19|20)\d{2}[a-z]?\s*\)\s*[—–:-]\s*/,
    '',
  );
  return stripped
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeAuthorNameForComparison(name: string): string {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\bet\s+al\.?\b/g, ' ')
    .replace(/[^a-z\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccard(a: string, b: string): number {
  const setA = new Set(tokenizeForRetrieval(a));
  const setB = new Set(tokenizeForRetrieval(b));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractSurnameListFromText(authorsText: string): string[] {
  const cleaned = authorsText
    .replace(/\bet\s+al\.?/gi, '')
    .replace(/\band\b|&/gi, ',')
    .trim();
  if (!cleaned) return [];

  // Handle "Smith, J. A., Jones, B. C." vs "John Smith, Jane Jones"
  const parts = cleaned
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean);
  const surnames: string[] = [];
  for (const part of parts) {
    // Skip pure initials like "J. A." or "A.B."
    if (/^(?:[A-Z]\.?\s*){1,4}$/.test(part)) continue;
    const words = part.split(/\s+/).filter((w) => !/^[A-Z]\.?$/.test(w));
    if (words.length === 0) continue;
    // If original text used "Surname, Initials" style, the first word is surname; else last word
    const candidate = part.includes('.') ? words[0] : words[words.length - 1];
    const norm = candidate.toLowerCase().replace(/[^a-z-]/g, '');
    if (norm.length >= 2) surnames.push(norm);
  }
  return Array.from(new Set(surnames));
}

function extractFirstAuthorSurnameFromList(authors: ReadonlyArray<string>): string | undefined {
  for (const raw of authors) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    if (trimmed.includes(',')) {
      const beforeComma = trimmed.split(',')[0].trim();
      const norm = beforeComma.toLowerCase().replace(/[^a-z-]/g, '');
      if (norm.length >= 2) return norm;
    }
    const words = trimmed
      .replace(/\bet\s+al\.?/gi, '')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !/^[A-Z]\.?$/.test(w));
    const last = words[words.length - 1];
    if (last) {
      const norm = last.toLowerCase().replace(/[^a-z-]/g, '');
      if (norm.length >= 2) return norm;
    }
  }
  return undefined;
}

// ── Manuscript Parsing: Bibliography & Inline Citation Extraction ────────────

const REFERENCES_HEADING_RE =
  /^(?:#{1,6}\s+)?(?:references|bibliography|works\s+cited|literature\s+cited)\s*:?\s*$/i;

export function splitManuscriptBodyAndReferences(fullText: string): {
  bodyText: string;
  referencesText: string;
} {
  const lines = fullText.split(/\r?\n/);
  let splitIdx = -1;
  // Search from bottom 65% first so we don't split on a table of contents line
  const minLine = Math.floor(lines.length * 0.25);
  for (let i = lines.length - 1; i >= minLine; i -= 1) {
    if (REFERENCES_HEADING_RE.test(lines[i].trim())) {
      splitIdx = i;
      break;
    }
  }
  if (splitIdx === -1) {
    for (let i = 0; i < lines.length; i += 1) {
      if (REFERENCES_HEADING_RE.test(lines[i].trim())) {
        splitIdx = i;
        break;
      }
    }
  }
  if (splitIdx === -1) {
    return { bodyText: fullText, referencesText: '' };
  }
  return {
    bodyText: lines.slice(0, splitIdx).join('\n'),
    referencesText: lines.slice(splitIdx + 1).join('\n'),
  };
}

const PAGE_NOISE_LINE_RE =
  /^(?:page\s+\d{1,4}(?:\s+of\s+\d{1,4})?|[-–—]?\s*\d{1,4}\s*[-–—]?)$/i;

const AUTHOR_START_LINE_RE =
  /^(?:[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’-]{1,28}(?:\s+(?:van|von|de|del|della|da|di|du|la|le|der|den|st\.?)\s+[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’-]{1,28})?,\s+[A-ZÀ-ÖØ-Þ](?:\.|[a-zÀ-ÖØ-öø-ÿ]+))/;

function joinBibliographyLines(lines: ReadonlyArray<string>): string {
  let out = '';
  for (const raw of lines) {
    const part = raw.trim();
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    // De-hyphenate PDF wrapped words like "trans-" + "former" -> "transformer"
    if (/[a-z]-$/.test(out) && /^[a-z]/.test(part)) {
      out = `${out.slice(0, -1)}${part}`;
    } else {
      out = `${out} ${part}`;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function parseAuthorsListFromText(authorsText: string): string[] {
  const cleaned = authorsText
    .replace(/\bet\s+al\.?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];

  // Style 1: "Chen, A. M., & Patel, D." or "Chen, Alice, and Patel, David"
  const surnameInitialMatches = Array.from(
    cleaned.matchAll(
      /([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’-]+(?:\s+[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’-]+)?,\s*(?:[A-Z]\.(?:\s*[A-Z]\.)*|[A-Z][a-zÀ-ÖØ-öø-ÿ]+))/g,
    ),
  )
    .map((m) => m[1].trim())
    .filter(Boolean);
  if (surnameInitialMatches.length >= 1) {
    return Array.from(new Set(surnameInitialMatches)).slice(0, 12);
  }

  // Style 2: "A. B. Chen, D. Patel, and S. Kim" or Vancouver "Chen AM, Patel D"
  const split = cleaned
    .replace(/\s+(?:and|&)\s+/gi, ', ')
    .split(/[;,]/)
    .map((p) => p.trim().replace(/^and\s+/i, '').trim())
    .filter((p) => p.length >= 2 && /[A-Za-zÀ-ÖØ-öø-ÿ]{2,}/.test(p));
  return Array.from(new Set(split)).slice(0, 12);
}

function extractArxivIdFromText(text: string): string | undefined {
  const urlMatch = text.match(
    /arxiv\.org\/(?:abs|pdf|html)\/([^\s?#;)\]]+?)(?:\.pdf)?(?=$|[?#;)\]\s])/i,
  );
  if (urlMatch?.[1]) {
    const cleaned = urlMatch[1].replace(/[.,]+$/, '');
    const id = normalizeArxivId(cleaned);
    if (id) return id;
  }
  const tagMatch = text.match(
    /\barxiv\s*[:#]?\s*([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)\b/i,
  );
  if (tagMatch?.[1]) {
    const id = normalizeArxivId(tagMatch[1]);
    if (id) return id;
  }
  return undefined;
}

function extractFirstUrlFromText(text: string): string | undefined {
  const m = text.match(/\b(https?:\/\/[^\s<>"')\]]+)/i);
  if (!m?.[1]) return undefined;
  return m[1].replace(/[.,;]+$/, '');
}

export function parseBibliographyEntries(referencesText: string): ParsedBibliographyEntry[] {
  const trimmed = referencesText.trim();
  if (!trimmed) return [];

  const rawLines = trimmed.split(/\r?\n/);
  const blocks: string[] = [];
  let current: string[] = [];

  const flush = () => {
    const joined = joinBibliographyLines(current);
    if (joined.length >= 12) blocks.push(joined);
    current = [];
  };

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    if (PAGE_NOISE_LINE_RE.test(line)) {
      continue;
    }
    // Skip repeated "References" running header on subsequent PDF pages
    if (REFERENCES_HEADING_RE.test(line)) {
      continue;
    }

    const startsNewNumbered =
      /^(?:\[\d{1,3}\]|\d{1,3}[.)])\s+(?!$)/.test(line) && !/^(?:19|20)\d{2}[.)]\s+/.test(line);
    const prevLine = current.length > 0 ? current[current.length - 1] : '';
    const prevEndedCleanly =
      /[.?!)]$/.test(prevLine) ||
      /10\.\d{4,9}\/\S+$/.test(prevLine) ||
      /https?:\/\/\S+$/.test(prevLine) ||
      /\d+[-–—]\d+\.?$/.test(prevLine);

    const hasAuthorLineStart = AUTHOR_START_LINE_RE.test(line);
    const lineHasYear = /\((?:19|20)\d{2}[a-z]?\)|\.\s*(?:19|20)\d{2}[a-z]?\./.test(line);
    const startsNewAuthorLine =
      current.length > 0 &&
      hasAuthorLineStart &&
      (lineHasYear || prevEndedCleanly) &&
      // Do not split if the line is clearly indented more than 2 spaces (hanging indent continuation)
      !/^\s{3,}/.test(rawLine);

    if ((startsNewNumbered || startsNewAuthorLine) && current.length > 0) {
      flush();
    }
    current.push(line);
  }
  flush();

  const entries: ParsedBibliographyEntry[] = [];
  const cappedBlocks = blocks.slice(0, DRAFT_AUDIT_MAX_SOURCES);
  for (let i = 0; i < cappedBlocks.length; i += 1) {
    const block = cappedBlocks[i];
    let rest = block;
    let refNumber: number | undefined;

    const numMatch = rest.match(/^(?:\[(\d{1,3})\]|(\d{1,3})[.)])\s+(.+)$/);
    if (numMatch) {
      refNumber = Number(numMatch[1] ?? numMatch[2]);
      rest = numMatch[3].trim();
    }

    const doiMatch = rest.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/);
    const doi = normalizeDoiClean(doiMatch?.[1]);
    const pmidMatch =
      rest.match(/\bPMID\s*[:#]?\s*(\d{6,9})\b/i) ??
      rest.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{6,9})\b/i);
    const pmid = pmidMatch?.[1];
    const arxivId = extractArxivIdFromText(rest);
    const url = extractFirstUrlFromText(rest);

    const yearMatch =
      rest.match(/\(((?:19|20)\d{2})[a-z]?\)/) ??
      rest.match(/\b((?:19|20)\d{2})[a-z]?(?:[;.,)]|\s*$)/) ??
      rest.match(/\b((?:19|20)\d{2})\b/);
    const year = yearMatch ? Number(yearMatch[1]) : undefined;

    let authorsText = '';
    let title = '';
    let venue: string | undefined;

    // Pattern 1: APA / Harvard — Authors (2023). Title. Venue.
    const parenYearMatch = rest.match(/^(.+?)\s*\(((?:19|20)\d{2})[a-z]?\)\.?\s*(.+)$/);
    // Pattern 2: Chicago Author-Date — Authors. 2023. "Title." Venue.
    const chicagoYearMatch = !parenYearMatch
      ? rest.match(/^(.+?)\.\s*((?:19|20)\d{2})[a-z]?\.\s*(.+)$/)
      : null;
    // Pattern 3: IEEE / Quoted title — A. B. Author and C. D. Author, "Title," Venue, 2023.
    const ieeeQuotedMatch =
      !parenYearMatch && !chicagoYearMatch
        ? rest.match(/^(.+?),\s*["“]([^"”]{6,320}?)[.,]?["”]\s*(.*)$/)
        : null;

    if (parenYearMatch) {
      authorsText = parenYearMatch[1].trim();
      const afterYear = parenYearMatch[3].trim();
      const quotedInAfter = afterYear.match(/^["“]([^"”]{6,320}?)[.,]?["”]\s*(.*)$/);
      if (quotedInAfter) {
        title = quotedInAfter[1].trim();
        venue = quotedInAfter[2]
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/\bdoi:\s*\S+/gi, '')
          .replace(/^[,.\s]+/, '')
          .trim()
          .slice(0, 140);
      } else {
        const titleParts = afterYear.split(/\.\s+/);
        title = (titleParts[0] ?? '').replace(/^["'“]|["'”]$/g, '').trim();
        if (titleParts.length > 1) {
          venue = titleParts
            .slice(1)
            .join('. ')
            .replace(/https?:\/\/\S+/gi, '')
            .replace(/\bdoi:\s*\S+/gi, '')
            .trim()
            .slice(0, 140);
        }
      }
    } else if (chicagoYearMatch) {
      authorsText = chicagoYearMatch[1].trim();
      const afterYear = chicagoYearMatch[3].trim();
      const quoted = afterYear.match(/^["“]([^"”]{6,320}?)[.,]?["”]\s*(.*)$/);
      if (quoted) {
        title = quoted[1].trim();
        venue = quoted[2]
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/\bdoi:\s*\S+/gi, '')
          .trim()
          .slice(0, 140);
      } else {
        const parts = afterYear.split(/\.\s+/);
        title = (parts[0] ?? '').replace(/^["'“]|["'”]$/g, '').trim();
        venue = parts
          .slice(1)
          .join('. ')
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/\bdoi:\s*\S+/gi, '')
          .trim()
          .slice(0, 140);
      }
    } else if (ieeeQuotedMatch) {
      authorsText = ieeeQuotedMatch[1].trim();
      title = ieeeQuotedMatch[2].trim();
      venue = ieeeQuotedMatch[3]
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/\bdoi:\s*\S+/gi, '')
        .replace(/^[,.\s]+/, '')
        .trim()
        .slice(0, 140);
    } else {
      // Pattern 4: Vancouver / Period-separated — Chen AM, Patel D. Title. Journal. 2023;...
      const segments = rest
        .split(/\.\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      authorsText = segments[0] ?? '';
      title = (segments[1] ?? segments[0] ?? '').replace(/^["'“]|["'”]$/g, '').trim();
      if (segments.length > 2) {
        venue = segments[2]
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/\bdoi:\s*\S+/gi, '')
          .trim()
          .slice(0, 140);
      }
    }

    const authors = parseAuthorsListFromText(authorsText);
    const parsedSurnames = extractSurnameListFromText(authorsText);
    const firstAuthorSurname =
      parsedSurnames[0] ||
      extractPrimarySurname(authorsText) ||
      undefined;

    entries.push({
      key: refNumber !== undefined ? `num:${refNumber}` : `bib:${i + 1}`,
      refNumber,
      firstAuthorSurname,
      authorsText: authorsText.slice(0, 240),
      authors,
      year,
      title: title.slice(0, 320),
      venue: venue || undefined,
      doi,
      pmid,
      arxivId,
      url,
      rawText: block.slice(0, 700),
    });
  }

  return entries;
}

export function extractInlineIdentifiersNotInBibliography(
  bodyText: string,
  bibliography: ReadonlyArray<ParsedBibliographyEntry>,
): ParsedBibliographyEntry[] {
  const existingDois = new Set(
    bibliography.map((b) => normalizeDoiClean(b.doi)).filter((v): v is string => Boolean(v)),
  );
  const existingArxiv = new Set(
    bibliography
      .map((b) => (b.arxivId ? normalizeArxivId(b.arxivId) : undefined))
      .filter((v): v is string => Boolean(v)),
  );
  const existingPmids = new Set(
    bibliography.map((b) => b.pmid?.trim()).filter((v): v is string => Boolean(v)),
  );

  const extras: ParsedBibliographyEntry[] = [];
  const seenDois = new Set<string>();
  const seenArxiv = new Set<string>();
  const seenPmids = new Set<string>();

  for (const m of bodyText.matchAll(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/g)) {
    const doi = normalizeDoiClean(m[1]);
    if (!doi || existingDois.has(doi) || seenDois.has(doi)) continue;
    seenDois.add(doi);
    extras.push({
      key: `inline:doi:${doi}`,
      authorsText: '',
      authors: [],
      title: `Inline DOI ${doi}`,
      doi,
      url: `https://doi.org/${doi}`,
      rawText: `Inline DOI in manuscript body: ${doi}`,
    });
  }

  for (const m of bodyText.matchAll(
    /(?:arxiv\.org\/(?:abs|pdf|html)\/|\barxiv\s*[:#]?\s*)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)/gi,
  )) {
    const arxivId = normalizeArxivId(m[1]);
    if (!arxivId || existingArxiv.has(arxivId) || seenArxiv.has(arxivId)) continue;
    seenArxiv.add(arxivId);
    extras.push({
      key: `inline:arxiv:${arxivId}`,
      authorsText: '',
      authors: [],
      title: `Inline arXiv:${arxivId}`,
      arxivId,
      url: `https://arxiv.org/abs/${arxivId}`,
      rawText: `Inline arXiv identifier in manuscript body: arXiv:${arxivId}`,
    });
  }

  for (const m of bodyText.matchAll(
    /(?:\bPMID\s*[:#]?\s*|pubmed\.ncbi\.nlm\.nih\.gov\/)(\d{6,9})\b/gi,
  )) {
    const pmid = m[1];
    if (!pmid || existingPmids.has(pmid) || seenPmids.has(pmid)) continue;
    seenPmids.add(pmid);
    extras.push({
      key: `inline:pmid:${pmid}`,
      authorsText: '',
      authors: [],
      title: `Inline PMID:${pmid}`,
      pmid,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      rawText: `Inline PubMed ID in manuscript body: PMID:${pmid}`,
    });
  }

  return extras;
}

function expandNumericCitationGroup(inner: string): number[] {
  const nums: number[] = [];
  for (const token of inner.split(/[,;]/)) {
    const trimmed = token.trim();
    const rangeMatch = trimmed.match(/^(\d{1,3})\s*[-–—]\s*(\d{1,3})$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (end >= start && end - start <= 10) {
        for (let n = start; n <= end; n += 1) nums.push(n);
      }
      continue;
    }
    if (/^\d{1,3}$/.test(trimmed)) {
      nums.push(Number(trimmed));
    }
  }
  return Array.from(new Set(nums));
}

const EV_BRACKET_RE = /\[(ev-\d+(?:\s*[,;]\s*ev-\d+)*)\]/gi;
const NUMERIC_BRACKET_RE = /\[(\d{1,3}(?:\s*[-–—]\s*\d{1,3})?(?:\s*[,;]\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?)*)\]/g;
const PAREN_AUTHOR_YEAR_RE =
  /\(([^()]{3,180}?\b(?:19|20)\d{2}[a-z]?[^()]{0,40})\)/g;
const SINGLE_AUTHOR_YEAR_FRAGMENT_RE =
  /(?:^|;\s*)(?:(?:see\s+also|see|e\.g\.|cf\.|compare)\s*,?\s*)?([A-Z][A-Za-z'-]{1,28})(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-z'-]{1,28}|and\s+[A-Z][A-Za-z'-]{1,28}))?\s*,?\s*((?:19|20)\d{2})[a-z]?/g;
const NARRATIVE_AUTHOR_YEAR_RE =
  /\b([A-Z][A-Za-z'-]{1,28})(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-z'-]{1,28}|and\s+[A-Z][A-Za-z'-]{1,28}))\s*\(((?:19|20)\d{2})[a-z]?\)/g;

const NON_AUTHOR_WORDS = new Set([
  'table',
  'figure',
  'fig',
  'section',
  'chapter',
  'appendix',
  'study',
  'trial',
  'data',
  'model',
  'version',
  'phase',
  'group',
  'cohort',
  'since',
  'between',
  'from',
  'until',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]);

function extractInlineCitationsFromSentence(
  sentence: string,
  bibByNumber: Map<number, ParsedBibliographyEntry>,
  bibList: ReadonlyArray<ParsedBibliographyEntry>,
): Array<Omit<ExtractedDraftCitation, 'orderIndex' | 'locationLabel' | 'draftSentence'>> {
  const results: Array<
    Omit<ExtractedDraftCitation, 'orderIndex' | 'locationLabel' | 'draftSentence'>
  > = [];
  const seenKey = new Set<string>();

  const findBibByAuthorYear = (surname: string, year: number): ParsedBibliographyEntry | undefined => {
    const low = surname.toLowerCase();
    // Exact surname + exact year first
    const exact = bibList.find(
      (b) => b.firstAuthorSurname === low && b.year === year,
    );
    if (exact) return exact;
    // Allow +/- 1 year (preprint vs published!)
    const nearYear = bibList.find(
      (b) => b.firstAuthorSurname === low && b.year !== undefined && Math.abs(b.year - year) <= 1,
    );
    if (nearYear) return nearYear;
    // Surname match alone
    return bibList.find((b) => b.firstAuthorSurname === low);
  };

  // 1. Council [ev-N] tags
  for (const m of sentence.matchAll(EV_BRACKET_RE)) {
    const parts = m[1].split(/[,;]/).map((p) => p.trim().toLowerCase());
    for (const evId of parts) {
      if (!/^ev-\d+$/.test(evId)) continue;
      const key = `ev:${evId}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      results.push({
        rawCitationText: `[${evId}]`,
        citationKind: 'ev_id',
        evId,
      });
    }
  }

  // 2. Numbered citations [1], [2, 3], [4-6]
  for (const m of sentence.matchAll(NUMERIC_BRACKET_RE)) {
    const nums = expandNumericCitationGroup(m[1]);
    for (const num of nums) {
      if (num <= 0 || num > 400) continue;
      const key = `num:${num}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      results.push({
        rawCitationText: `[${num}]`,
        citationKind: 'numbered',
        refNumber: num,
        bibliographyEntry: bibByNumber.get(num),
      });
    }
  }

  // 3. Parenthetical author-year citations (Smith et al., 2021; Doe & Lee, 2020)
  for (const m of sentence.matchAll(PAREN_AUTHOR_YEAR_RE)) {
    const inside = m[1];
    // Split multiple semicolon-separated citations inside one parenthetical
    const segments = inside.split(/\s*;\s*/);
    for (const seg of segments) {
      const segTrim = seg.trim();
      for (const fm of segTrim.matchAll(SINGLE_AUTHOR_YEAR_FRAGMENT_RE)) {
        const surname = fm[1];
        const year = Number(fm[2]);
        if (!surname || NON_AUTHOR_WORDS.has(surname.toLowerCase())) continue;
        if (year < 1900 || year > 2035) continue;
        const key = `ay:${surname.toLowerCase()}:${year}`;
        if (seenKey.has(key)) continue;
        seenKey.add(key);
        results.push({
          rawCitationText: `(${segTrim})`,
          citationKind: 'author_year',
          citedSurname: surname.toLowerCase(),
          citedYear: year,
          bibliographyEntry: findBibByAuthorYear(surname, year),
        });
      }
    }
  }

  // 4. Narrative author-year citations: Smith et al. (2021) / Smith and Jones (2020)
  for (const m of sentence.matchAll(NARRATIVE_AUTHOR_YEAR_RE)) {
    const surname = m[1];
    const year = Number(m[2]);
    if (!surname || NON_AUTHOR_WORDS.has(surname.toLowerCase())) continue;
    if (year < 1900 || year > 2035) continue;
    const key = `ay:${surname.toLowerCase()}:${year}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    results.push({
      rawCitationText: m[0].trim(),
      citationKind: 'author_year',
      citedSurname: surname.toLowerCase(),
      citedYear: year,
      bibliographyEntry: findBibByAuthorYear(surname, year),
    });
  }

  return results;
}

export function extractDraftCitations(
  fullText: string,
  pages?: ReadonlyArray<Pick<ParsedPageWithSpans, 'pageNumber' | 'heading' | 'text'>>,
): {
  citations: ExtractedDraftCitation[];
  bibliography: ParsedBibliographyEntry[];
} {
  const { bodyText, referencesText } = splitManuscriptBodyAndReferences(fullText);
  const bibliography = parseBibliographyEntries(referencesText);
  const bibByNumber = new Map<number, ParsedBibliographyEntry>();
  for (const entry of bibliography) {
    if (entry.refNumber !== undefined) {
      bibByNumber.set(entry.refNumber, entry);
    }
  }

  const sections: Array<{ labelPrefix: string; text: string }> = [];
  if (pages && pages.length > 1) {
    let hitRefs = false;
    for (const page of pages) {
      if (hitRefs) break;
      const lines = page.text.split(/\r?\n/);
      const kept: string[] = [];
      for (const line of lines) {
        if (REFERENCES_HEADING_RE.test(line.trim())) {
          hitRefs = true;
          break;
        }
        kept.push(line);
      }
      if (kept.length > 0) {
        sections.push({
          labelPrefix: `Page ${page.pageNumber}`,
          text: kept.join('\n'),
        });
      }
    }
  } else {
    sections.push({ labelPrefix: '', text: bodyText });
  }

  const citations: ExtractedDraftCitation[] = [];
  const seenGlobal = new Set<string>();

  for (const sec of sections) {
    let currentHeading = 'Introduction';
    let paragraphIdx = 0;
    let inFence = false;
    let paraLines: string[] = [];

    const flushParagraph = () => {
      const paragraph = paraLines.join(' ').replace(/\s+/g, ' ').trim();
      paraLines = [];
      if (!paragraph || paragraph.length < 16) return;
      paragraphIdx += 1;

      const sentences = splitIntoSentences(paragraph);
      for (const sentence of sentences) {
        if (citations.length >= DRAFT_AUDIT_MAX_CITATIONS) return;
        const cleanSentence = sentence.replace(/\s+/g, ' ').trim();
        if (cleanSentence.length < 16) continue;
        const found = extractInlineCitationsFromSentence(cleanSentence, bibByNumber, bibliography);
        if (found.length === 0) continue;

        const locationLabel = sec.labelPrefix
          ? `${sec.labelPrefix} · ${currentHeading} · ¶${paragraphIdx}`
          : `${currentHeading} · ¶${paragraphIdx}`;

        for (const item of found) {
          if (citations.length >= DRAFT_AUDIT_MAX_CITATIONS) break;
          const dedupeKey = `${computeSentenceHash(cleanSentence)}::${item.rawCitationText.toLowerCase()}`;
          if (seenGlobal.has(dedupeKey)) continue;
          seenGlobal.add(dedupeKey);
          citations.push({
            orderIndex: citations.length,
            locationLabel,
            draftSentence: cleanSentence.slice(0, 600),
            ...item,
          });
        }
      }
    };

    for (const rawLine of sec.text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (/^```/.test(trimmed)) {
        inFence = !inFence;
        flushParagraph();
        continue;
      }
      if (inFence) continue;

      const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
      if (headingMatch) {
        flushParagraph();
        currentHeading = headingMatch[1].trim().slice(0, 60);
        paragraphIdx = 0;
        continue;
      }

      if (!trimmed || /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flushParagraph();
        continue;
      }

      paraLines.push(trimmed.replace(/^>\s*/, '').replace(/^[-*+]\s+/, ''));
    }
    flushParagraph();
  }

  return { citations, bibliography };
}

// ── Anti-False-Positive Metadata Diff Calculator ─────────────────────────────

export function computeMetadataDiffs(params: {
  citedSurname?: string;
  citedYear?: number;
  bibliographyEntry?: ParsedBibliographyEntry;
  resolvedTitle?: string;
  resolvedAuthors?: string[];
  resolvedYear?: number;
  resolvedVenue?: string;
  resolvedDoi?: string;
  retractionNote?: string;
}): MetadataFieldDiff[] {
  const diffs: MetadataFieldDiff[] = [];
  const bib = params.bibliographyEntry;

  // 1. Retraction check (always critical, separated from claim entailment)
  if (params.retractionNote) {
    diffs.push({
      field: 'retraction',
      draftValue: 'Cited as active source',
      sourceValue: params.retractionNote,
      severity: 'critical',
      note: 'Source appears in Retraction Watch / retraction metadata.',
    });
  }

  // 2. Publication Year diff
  const draftYear = bib?.year ?? params.citedYear;
  if (draftYear !== undefined && params.resolvedYear !== undefined && draftYear !== params.resolvedYear) {
    const gap = Math.abs(draftYear - params.resolvedYear);
    diffs.push({
      field: 'year',
      draftValue: String(draftYear),
      sourceValue: String(params.resolvedYear),
      severity: gap === 1 ? 'minor' : 'notable',
      note:
        gap === 1
          ? '1-year difference (often preprint/online-first vs. final journal issue).'
          : `Year differs by ${gap} years.`,
    });
  }

  // 3. Title diff (ignore pure punctuation/case differences!)
  if (bib?.title && params.resolvedTitle) {
    const normDraft = normalizeTitleForComparison(bib.title);
    const normSource = normalizeTitleForComparison(params.resolvedTitle);
    if (normDraft && normSource && normDraft !== normSource) {
      const sim = tokenJaccard(normDraft, normSource);
      // Only emit a diff when actual words differ (not just punctuation/case)
      const isPrefixSubtitle =
        normSource.startsWith(normDraft) || normDraft.startsWith(normSource);
      diffs.push({
        field: 'title',
        draftValue: bib.title,
        sourceValue: params.resolvedTitle,
        severity: sim >= 0.72 || isPrefixSubtitle ? 'minor' : 'notable',
        note: isPrefixSubtitle
          ? 'Subtitle or preprint title wording differs slightly from published record.'
          : sim >= 0.72
            ? 'Minor wording variation between draft reference and canonical title.'
            : 'Significant title difference; confirm the intended paper was matched.',
      });
    }
  }

  // 4. Author surname diff (ignore middle initials/punctuation!)
  const draftFirstSurname = bib?.firstAuthorSurname ?? params.citedSurname;
  const resolvedFirstSurname = params.resolvedAuthors?.length
    ? extractFirstAuthorSurnameFromList(params.resolvedAuthors)
    : undefined;
  if (draftFirstSurname && resolvedFirstSurname && draftFirstSurname !== resolvedFirstSurname) {
    // Check if draftFirstSurname appears anywhere in resolved authors
    const allResolvedSurnames = (params.resolvedAuthors ?? []).map((a) =>
      normalizeAuthorNameForComparison(a),
    );
    const appearsLater = allResolvedSurnames.some((a) => a.includes(draftFirstSurname));
    diffs.push({
      field: 'authors',
      draftValue: bib?.authorsText || draftFirstSurname,
      sourceValue: (params.resolvedAuthors ?? []).slice(0, 4).join(', '),
      severity: appearsLater ? 'minor' : 'notable',
      note: appearsLater
        ? 'Cited author appears in author list but is not listed first.'
        : 'First author surname differs from matched reference.',
    });
  }

  // 5. DOI diff
  const draftDoi = normalizeDoiClean(bib?.doi);
  const resolvedDoi = normalizeDoiClean(params.resolvedDoi);
  if (draftDoi && resolvedDoi && draftDoi !== resolvedDoi) {
    diffs.push({
      field: 'doi',
      draftValue: draftDoi,
      sourceValue: resolvedDoi,
      severity: 'notable',
      note: 'Draft DOI differs from resolved canonical DOI.',
    });
  }

  return diffs;
}

// ── Secondary Citation ("Cites Review, Not Original") Detector ───────────────

const REVIEW_VENUE_OR_TITLE_RE =
  /\b(?:systematic\s+review|meta-?analysis|scoping\s+review|umbrella\s+review|narrative\s+review|literature\s+review|integrative\s+review|state[- ]of[- ]the[- ]art\s+review|annual\s+review\s+of|cochrane\s+database\s+of\s+systematic\s+reviews|handbook\s+of|textbook\s+of|review\s+of\s+the\s+literature|critical\s+review)\b/i;

const PASSAGE_PRIMARY_ATTRIBUTION_PATTERNS: RegExp[] = [
  /\b(?:as\s+(?:reported|shown|found|demonstrated|noted)\s+by|according\s+to|originally\s+(?:reported|shown|proposed)\s+by|consistent\s+with)\s+([A-Z][A-Za-z'-]{1,28}(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-z'-]{1,28}|and\s+[A-Z][A-Za-z'-]{1,28}))?\s*\((?:19|20)\d{2}[a-z]?\))/i,
  /\b([A-Z][A-Za-z'-]{1,28}(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-z'-]{1,28}|and\s+[A-Z][A-Za-z'-]{1,28}))\s*\((?:19|20)\d{2}[a-z]?\))\s+(?:reported|found|showed|demonstrated|observed|measured|conducted|evaluated)/i,
  /\(([A-Z][A-Za-z'-]{1,28}(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-z'-]{1,28}|and\s+[A-Z][A-Za-z'-]{1,28}))?,\s*(?:19|20)\d{2}[a-z]?)\)/,
];

export function detectSecondaryCitation(params: {
  draftSentence: string;
  resolvedTitle: string;
  resolvedVenue?: string;
  resolvedAuthors?: string[];
  resolvedYear?: number;
  sourcePassage: string;
  abstractOrSummary?: string;
}): SecondaryCitationDetection {
  const titleVenueText = `${params.resolvedTitle} ${params.resolvedVenue ?? ''}`;
  const isReviewByMetadata = REVIEW_VENUE_OR_TITLE_RE.test(titleVenueText);
  const isReviewByAbstract =
    !isReviewByMetadata &&
    /\b(?:we\s+conducted\s+a\s+systematic\s+review|this\s+(?:systematic\s+)?review\s+(?:synthesizes|summarizes|examines)|meta-analysis\s+of\s+\d+\s+(?:studies|trials))\b/i.test(
      params.abstractOrSummary ?? '',
    );

  // Check if the draft sentence explicitly intends to cite a review/meta-analysis (e.g. "A meta-analysis by...")
  const draftExplicitlyCitesReview =
    /\b(?:systematic\s+review|meta-?analysis|scoping\s+review|review\s+by|handbook|textbook)\b/i.test(
      params.draftSentence,
    );

  const resolvedFirstSurname = params.resolvedAuthors?.length
    ? extractFirstAuthorSurnameFromList(params.resolvedAuthors)
    : extractPrimarySurname(params.resolvedTitle);

  let referencedPrimaryStudy: string | null = null;
  for (const re of PASSAGE_PRIMARY_ATTRIBUTION_PATTERNS) {
    const m = params.sourcePassage.match(re);
    if (!m?.[1]) continue;
    const candidate = m[1].trim();
    const candSurnameMatch = candidate.match(/^([A-Z][A-Za-z'-]{1,28})/);
    const candYearMatch = candidate.match(/\b((?:19|20)\d{2})\b/);
    const candSurname = candSurnameMatch?.[1]?.toLowerCase();
    const candYear = candYearMatch ? Number(candYearMatch[1]) : undefined;

    if (candSurname && NON_AUTHOR_WORDS.has(candSurname)) continue;
    // Ignore self-citations to the exact same author+year
    if (
      candSurname &&
      resolvedFirstSurname &&
      candSurname === resolvedFirstSurname &&
      (!candYear || !params.resolvedYear || candYear === params.resolvedYear)
    ) {
      continue;
    }
    if (candYear && params.resolvedYear && candYear > params.resolvedYear) {
      continue;
    }
    referencedPrimaryStudy = candidate;
    break;
  }

  if (referencedPrimaryStudy && (isReviewByMetadata || isReviewByAbstract || !draftExplicitlyCitesReview)) {
    const sourceKind = isReviewByMetadata || isReviewByAbstract ? 'secondary review' : 'cited passage';
    return {
      isSecondary: true,
      reason: `The matched ${sourceKind} attributes this finding to an earlier primary source (${referencedPrimaryStudy}).`,
      originalSourceHint: `Trace and cite the primary study directly: ${referencedPrimaryStudy}`,
    };
  }

  if ((isReviewByMetadata || isReviewByAbstract) && !draftExplicitlyCitesReview) {
    return {
      isSecondary: true,
      reason: `Cited work ("${params.resolvedTitle}") is a review/meta-analysis rather than the original primary study.`,
      originalSourceHint: `Verify and cite the primary empirical study summarized inside "${params.resolvedTitle}".`,
    };
  }

  return { isSecondary: false, reason: '', originalSourceHint: null };
}

// ── 3-Tier Reference Resolution ──────────────────────────────────────────────

function libraryDocToEvidence(doc: LibraryDocumentFull, detail?: LibraryDocumentDetailFull | null): EvidenceRecord {
  const fullText = detail?.pages?.length
    ? detail.pages
        .map((p) => `[Page ${p.pageNumber}] ${p.text}`)
        .join('\n\n')
        .slice(0, 60_000)
    : detail?.chunks?.length
      ? detail.chunks
          .slice(0, 20)
          .map((c) => `[Page ${c.pageNumber}] ${c.text}`)
          .join('\n\n')
          .slice(0, 40_000)
      : doc.executiveSummary || '';

  return {
    id: doc.id,
    provider: 'vault_rag',
    query: '',
    title: doc.title,
    url: doc.doi ? `https://doi.org/${doc.doi}` : `vault://${doc.id}`,
    authors: doc.authors,
    publicationYear: doc.year,
    publishedDate: doc.year ? String(doc.year) : undefined,
    doi: doc.doi,
    arxivId: doc.arxivId,
    pmid: doc.pmid,
    venue: doc.venue || doc.tags.find((t) => t !== 'pdf' && t !== 'doi' && t !== 'markdown') || 'Library Vault',
    rawSnippet: doc.executiveSummary || doc.keyPoints[0] || doc.title,
    fullTextExcerpt: fullText || doc.executiveSummary,
    extractedFacts: doc.keyPoints ?? [],
    retrievedBy: 'draft-audit',
    retrievedAt: doc.updatedAt || doc.createdAt || new Date().toISOString(),
    vaultDocId: doc.id,
    vaultPageNumber: detail?.pages?.[0]?.pageNumber ?? 1,
    isRetracted: false,
  };
}

function academicPaperToEvidence(paper: AcademicPaperHit): EvidenceRecord {
  const snippet = paper.abstract || paper.title;
  return {
    id: paper.doi || paper.url || `ext-${computeContentSha256(paper.title).slice(0, 10)}`,
    provider: 'openalex',
    query: '',
    title: paper.title,
    url: paper.url || (paper.doi ? `https://doi.org/${paper.doi}` : ''),
    authors: paper.authors,
    publicationYear: paper.publicationYear,
    publishedDate: paper.publishedDate,
    doi: paper.doi,
    pmid: paper.pmid,
    arxivId: paper.arxivId,
    venue: paper.venue,
    rawSnippet: snippet,
    fullTextExcerpt: paper.abstract || snippet,
    extractedFacts: [],
    retrievedBy: 'draft-audit',
    retrievedAt: new Date().toISOString(),
    isRetracted: paper.isRetracted,
  };
}

function crossrefToEvidence(cr: CrossrefDoiLookupResult): EvidenceRecord {
  const title = cr.title || cr.doi;
  const snippet = cr.abstract || title;
  return {
    id: `doi:${cr.doi}`,
    provider: 'crossref',
    query: '',
    title,
    url: cr.url || `https://doi.org/${cr.doi}`,
    authors: cr.authors,
    publicationYear: cr.publicationYear,
    publishedDate: cr.publicationYear ? String(cr.publicationYear) : undefined,
    doi: cr.doi,
    venue: cr.venue,
    rawSnippet: snippet,
    fullTextExcerpt: cr.abstract || snippet,
    extractedFacts: [],
    retrievedBy: 'draft-audit',
    retrievedAt: new Date().toISOString(),
    isRetracted: Boolean(cr.isRetracted),
  };
}

function scoreCandidateMatch(
  citation: ExtractedDraftCitation,
  candidate: {
    title: string;
    authors?: string[];
    year?: number;
    doi?: string;
  },
): number {
  const bib = citation.bibliographyEntry;
  const draftDoi = normalizeDoiClean(bib?.doi);
  const candDoi = normalizeDoiClean(candidate.doi);
  if (draftDoi && candDoi && draftDoi === candDoi) {
    return 1.0;
  }

  let score = 0;
  const draftTitle = bib?.title ?? '';
  if (draftTitle && candidate.title) {
    const normA = normalizeTitleForComparison(draftTitle);
    const normB = normalizeTitleForComparison(candidate.title);
    if (normA && normB && normA === normB) {
      score += 0.68;
    } else if (
      normA &&
      normB &&
      normA.split(' ').length >= 3 &&
      (normB.includes(normA) || normA.includes(normB))
    ) {
      score += 0.62;
    } else {
      const jac = tokenJaccard(normA || draftTitle, normB || candidate.title);
      score += jac * 0.62;
    }
  }

  const draftSurname = bib?.firstAuthorSurname ?? citation.citedSurname;
  const candFirstSurname = candidate.authors?.length
    ? extractFirstAuthorSurnameFromList(candidate.authors)
    : extractPrimarySurname(candidate.title);
  const candAllAuthorsLower = (candidate.authors ?? []).join(' ').toLowerCase();
  const candTitleLower = candidate.title.toLowerCase();

  if (draftSurname) {
    if (candFirstSurname && candFirstSurname === draftSurname) {
      score += draftTitle ? 0.24 : 0.62;
    } else if (
      candAllAuthorsLower.includes(draftSurname) ||
      candTitleLower.startsWith(draftSurname)
    ) {
      score += draftTitle ? 0.16 : 0.45;
    }
  }

  const draftYear = bib?.year ?? citation.citedYear;
  if (draftYear !== undefined && candidate.year !== undefined) {
    const diff = Math.abs(draftYear - candidate.year);
    if (diff === 0) {
      score += draftTitle ? 0.12 : 0.28;
    } else if (diff === 1) {
      // Preprint vs published 1-year offset still resolves cleanly!
      score += draftTitle ? 0.08 : 0.2;
    }
  }

  return Math.min(0.98, Number(score.toFixed(3)));
}

interface IndexedLocalCandidate {
  order: number;
  kind: 'library' | 'session_evidence';
  doc?: LibraryDocumentFull;
  ev?: EvidenceRecord;
  normDoi: string | undefined;
  title: string;
  normTitle: string;
  titleTokenSet: ReadonlySet<string>;
  firstSurname: string | undefined;
  allAuthorsLower: string;
  titleLower: string;
  year: number | undefined;
}

export interface DraftAuditLocalIndex {
  candidates: IndexedLocalCandidate[];
  evidenceByIdLower: Map<string, EvidenceRecord>;
  byDoiFirstIdx: Map<string, number>;
  byNormTitle: Map<string, number[]>;
  byTitleToken: Map<string, number[]>;
  byFirstSurname: Map<string, number[]>;
  emptyTitleTokenCandidates: number[];
  docDetailCache: Map<string, LibraryDocumentDetailFull | null>;
  libraryEvidenceCache: Map<string, EvidenceRecord>;
  getCachedDocDetail: (docId: string) => LibraryDocumentDetailFull | null;
  getCachedLibraryEvidence: (doc: LibraryDocumentFull) => EvidenceRecord;
  /** Reusable scratch array for O(touched) Jaccard intersection counts (single-threaded JS). */
  interCounts: Int32Array;
  touchedFlags: Uint8Array;
}

export function createDraftAuditLocalIndex(
  session: CouncilSession | null,
  libraryDocs: ReadonlyArray<LibraryDocumentFull>,
  getLibraryDocDetailFn: (docId: string) => LibraryDocumentDetailFull | null,
): DraftAuditLocalIndex {
  const candidates: IndexedLocalCandidate[] = [];
  const evidenceByIdLower = new Map<string, EvidenceRecord>();
  const byDoiFirstIdx = new Map<string, number>();
  const byNormTitle = new Map<string, number[]>();
  const byTitleToken = new Map<string, number[]>();
  const byFirstSurname = new Map<string, number[]>();
  const emptyTitleTokenCandidates: number[] = [];

  const addToBucket = (map: Map<string, number[]>, key: string, idx: number) => {
    const existing = map.get(key);
    if (existing) existing.push(idx);
    else map.set(key, [idx]);
  };

  const indexCandidate = (
    kind: 'library' | 'session_evidence',
    raw: {
      title: string;
      authors?: string[];
      year?: number;
      doi?: string;
    },
    doc?: LibraryDocumentFull,
    ev?: EvidenceRecord,
  ) => {
    const order = candidates.length;
    const normDoi = normalizeDoiClean(raw.doi);
    const normTitle = normalizeTitleForComparison(raw.title);
    const titleTokenSet = new Set(tokenizeForRetrieval(normTitle || raw.title));
    const firstSurname = raw.authors?.length
      ? extractFirstAuthorSurnameFromList(raw.authors)
      : extractPrimarySurname(raw.title);
    const allAuthorsLower = (raw.authors ?? []).join(' ').toLowerCase();
    const titleLower = raw.title.toLowerCase();

    candidates.push({
      order,
      kind,
      doc,
      ev,
      normDoi,
      title: raw.title,
      normTitle,
      titleTokenSet,
      firstSurname,
      allAuthorsLower,
      titleLower,
      year: raw.year,
    });

    if (normDoi && !byDoiFirstIdx.has(normDoi)) {
      byDoiFirstIdx.set(normDoi, order);
    }
    if (normTitle) {
      addToBucket(byNormTitle, normTitle, order);
    }
    if (titleTokenSet.size === 0) {
      emptyTitleTokenCandidates.push(order);
    } else {
      for (const tok of titleTokenSet) {
        addToBucket(byTitleToken, tok, order);
      }
    }
    if (firstSurname) {
      addToBucket(byFirstSurname, firstSurname, order);
    }
  };

  for (let i = 0; i < libraryDocs.length; i += 1) {
    const doc = libraryDocs[i];
    indexCandidate(
      'library',
      {
        title: doc.title,
        authors: doc.authors,
        year: doc.year,
        doi: doc.doi,
      },
      doc,
      undefined,
    );
  }

  const sessionEvs = session?.evidence ?? [];
  for (let i = 0; i < sessionEvs.length; i += 1) {
    const ev = sessionEvs[i];
    const lowId = ev.id.toLowerCase();
    if (!evidenceByIdLower.has(lowId)) {
      evidenceByIdLower.set(lowId, ev);
    }
    indexCandidate(
      'session_evidence',
      {
        title: ev.title,
        authors: ev.authors,
        year: ev.publicationYear,
        doi: ev.doi,
      },
      undefined,
      ev,
    );
  }

  const docDetailCache = new Map<string, LibraryDocumentDetailFull | null>();
  const libraryEvidenceCache = new Map<string, EvidenceRecord>();

  const getCachedDocDetail = (docId: string): LibraryDocumentDetailFull | null => {
    if (docDetailCache.has(docId)) {
      return docDetailCache.get(docId) ?? null;
    }
    const detail = getLibraryDocDetailFn(docId);
    docDetailCache.set(docId, detail);
    return detail;
  };

  const getCachedLibraryEvidence = (doc: LibraryDocumentFull): EvidenceRecord => {
    const cached = libraryEvidenceCache.get(doc.id);
    if (cached) return cached;
    const detail = getCachedDocDetail(doc.id);
    const ev = libraryDocToEvidence(doc, detail);
    libraryEvidenceCache.set(doc.id, ev);
    return ev;
  };

  return {
    candidates,
    evidenceByIdLower,
    byDoiFirstIdx,
    byNormTitle,
    byTitleToken,
    byFirstSurname,
    emptyTitleTokenCandidates,
    docDetailCache,
    libraryEvidenceCache,
    getCachedDocDetail,
    getCachedLibraryEvidence,
    interCounts: new Int32Array(candidates.length),
    touchedFlags: new Uint8Array(candidates.length),
  };
}

function scoreIndexedCandidate(
  cand: IndexedLocalCandidate,
  draftDoi: string | undefined,
  draftTitle: string,
  normDraftTitle: string,
  draftTitleHas3Words: boolean,
  draftTitleTokenCount: number,
  interCount: number,
  draftSurname: string | undefined,
  draftYear: number | undefined,
): number {
  if (draftDoi && cand.normDoi && draftDoi === cand.normDoi) {
    return 1.0;
  }

  let score = 0;
  if (draftTitle && cand.title) {
    const normA = normDraftTitle;
    const normB = cand.normTitle;
    if (normA && normB && normA === normB) {
      score += 0.68;
    } else if (
      normA &&
      normB &&
      draftTitleHas3Words &&
      (normB.includes(normA) || normA.includes(normB))
    ) {
      score += 0.62;
    } else if (draftTitleTokenCount > 0 && cand.titleTokenSet.size > 0 && interCount > 0) {
      const union = draftTitleTokenCount + cand.titleTokenSet.size - interCount;
      const jac = union > 0 ? interCount / union : 0;
      score += jac * 0.62;
    }
  }

  if (draftSurname) {
    if (cand.firstSurname && cand.firstSurname === draftSurname) {
      score += draftTitle ? 0.24 : 0.62;
    } else if (
      cand.allAuthorsLower.includes(draftSurname) ||
      cand.titleLower.startsWith(draftSurname)
    ) {
      score += draftTitle ? 0.16 : 0.45;
    }
  }

  if (draftYear !== undefined && cand.year !== undefined) {
    const diff = Math.abs(draftYear - cand.year);
    if (diff === 0) {
      score += draftTitle ? 0.12 : 0.28;
    } else if (diff === 1) {
      score += draftTitle ? 0.08 : 0.2;
    }
  }

  return Math.min(0.98, Number(score.toFixed(3)));
}

function findBestLocalCandidateIndexed(
  citation: ExtractedDraftCitation,
  localIndex: DraftAuditLocalIndex,
): { score: number; cand: IndexedLocalCandidate } | null {
  const { candidates } = localIndex;
  if (candidates.length === 0) return null;

  const bib = citation.bibliographyEntry;
  const draftDoi = normalizeDoiClean(bib?.doi);
  if (draftDoi) {
    const doiIdx = localIndex.byDoiFirstIdx.get(draftDoi);
    if (doiIdx !== undefined) {
      return { score: 1.0, cand: candidates[doiIdx] };
    }
  }

  const draftTitle = bib?.title ?? '';
  const draftSurname = bib?.firstAuthorSurname ?? citation.citedSurname;
  const draftYear = bib?.year ?? citation.citedYear;

  let bestScore = -1;
  let bestIdx = -1;

  const consider = (idx: number, score: number) => {
    if (score >= 0.52 && (score > bestScore || (score === bestScore && idx < bestIdx))) {
      bestScore = score;
      bestIdx = idx;
    }
  };

  if (draftTitle) {
    const normDraftTitle = normalizeTitleForComparison(draftTitle);
    const draftTitleHas3Words = normDraftTitle.length > 0 && normDraftTitle.split(' ').length >= 3;
    const draftTitleTokens = Array.from(new Set(tokenizeForRetrieval(normDraftTitle || draftTitle)));
    const draftTitleTokenCount = draftTitleTokens.length;

    if (draftTitleTokenCount === 0) {
      // Rare fallback: title has no retrieval tokens (e.g. pure stopwords/symbols)
      for (let i = 0; i < candidates.length; i += 1) {
        const s = scoreIndexedCandidate(
          candidates[i],
          draftDoi,
          draftTitle,
          normDraftTitle,
          draftTitleHas3Words,
          0,
          0,
          draftSurname,
          draftYear,
        );
        consider(i, s);
      }
      return bestIdx >= 0 ? { score: bestScore, cand: candidates[bestIdx] } : null;
    }

    const { interCounts, touchedFlags } = localIndex;
    const touched: number[] = [];

    // Accumulate exact token intersection counts via inverted index
    for (let t = 0; t < draftTitleTokens.length; t += 1) {
      const bucket = localIndex.byTitleToken.get(draftTitleTokens[t]);
      if (!bucket) continue;
      for (let b = 0; b < bucket.length; b += 1) {
        const idx = bucket[b];
        if (touchedFlags[idx] === 0) {
          touchedFlags[idx] = 1;
          touched.push(idx);
        }
        interCounts[idx] += 1;
      }
    }

    // Ensure exact normalized title matches & empty-token candidates are always evaluated
    if (normDraftTitle) {
      const exactBucket = localIndex.byNormTitle.get(normDraftTitle);
      if (exactBucket) {
        for (let b = 0; b < exactBucket.length; b += 1) {
          const idx = exactBucket[b];
          if (touchedFlags[idx] === 0) {
            touchedFlags[idx] = 1;
            touched.push(idx);
          }
        }
      }
    }
    for (let e = 0; e < localIndex.emptyTitleTokenCandidates.length; e += 1) {
      const idx = localIndex.emptyTitleTokenCandidates[e];
      if (touchedFlags[idx] === 0) {
        touchedFlags[idx] = 1;
        touched.push(idx);
      }
    }

    for (let i = 0; i < touched.length; i += 1) {
      const idx = touched[i];
      const s = scoreIndexedCandidate(
        candidates[idx],
        draftDoi,
        draftTitle,
        normDraftTitle,
        draftTitleHas3Words,
        draftTitleTokenCount,
        interCounts[idx],
        draftSurname,
        draftYear,
      );
      consider(idx, s);
      // Clean scratch slots immediately for next citation
      interCounts[idx] = 0;
      touchedFlags[idx] = 0;
    }

    return bestIdx >= 0 ? { score: bestScore, cand: candidates[bestIdx] } : null;
  }

  // No bibliography title: surname match is mathematically required to reach >= 0.52
  // (year alone caps at 0.28).
  if (!draftSurname) return null;

  const firstSurnameBucket = localIndex.byFirstSurname.get(draftSurname);
  if (firstSurnameBucket) {
    for (let i = 0; i < firstSurnameBucket.length; i += 1) {
      const idx = firstSurnameBucket[i];
      const s = scoreIndexedCandidate(
        candidates[idx],
        draftDoi,
        '',
        '',
        false,
        0,
        0,
        draftSurname,
        draftYear,
      );
      consider(idx, s);
    }
  }

  // Non-firstSurname match caps at 0.45 + 0.28 = 0.73. If bestScore > 0.73 (or 0.73 at idx 0),
  // no non-firstSurname candidate can beat it.
  if (bestScore <= 0.73) {
    for (let i = 0; i < candidates.length; i += 1) {
      const cand = candidates[i];
      if (cand.firstSurname === draftSurname) continue;
      if (
        cand.allAuthorsLower.includes(draftSurname) ||
        cand.titleLower.startsWith(draftSurname)
      ) {
        const s = scoreIndexedCandidate(
          cand,
          draftDoi,
          '',
          '',
          false,
          0,
          0,
          draftSurname,
          draftYear,
        );
        consider(i, s);
      }
    }
  }

  return bestIdx >= 0 ? { score: bestScore, cand: candidates[bestIdx] } : null;
}

export async function resolveDraftCitation(
  citation: ExtractedDraftCitation,
  context: {
    session: CouncilSession | null;
    libraryDocs: ReadonlyArray<LibraryDocumentFull>;
    localIndex?: DraftAuditLocalIndex;
    offlineOnly: boolean;
    signal?: AbortSignal;
    deps: Required<
      Pick<
        DraftAuditEngineDeps,
        | 'getLibraryDocDetail'
        | 'findLibraryDocByDoi'
        | 'lookupCrossrefDoi'
        | 'searchAcademic'
        | 'retractionIndex'
      >
    >;
  },
): Promise<ResolvedCitationTarget | null> {
  const { session, libraryDocs, localIndex, offlineOnly, signal, deps } = context;
  const bib = citation.bibliographyEntry;
  const draftDoi = normalizeDoiClean(bib?.doi);

  const checkRetraction = (doi?: string, pmid?: string, existingNote?: string): string | undefined => {
    if (existingNote) return existingNote;
    const entry = deps.retractionIndex.lookup({ doi, pmid });
    return entry ? formatRetractionWatchNote(entry) : undefined;
  };

  // Tier 1a: Exact Council [ev-N] match in session.evidence
  if (citation.citationKind === 'ev_id' && citation.evId && session?.evidence?.length) {
    const evIdLower = citation.evId.toLowerCase();
    const matchedEv = localIndex
      ? localIndex.evidenceByIdLower.get(evIdLower)
      : session.evidence.find((ev) => ev.id.toLowerCase() === evIdLower);
    if (matchedEv) {
      const retractionNote = checkRetraction(
        matchedEv.doi,
        matchedEv.pmid,
        matchedEv.isRetracted ? matchedEv.retractionNote || 'Marked retracted' : undefined,
      );
      const metadataDiffs = computeMetadataDiffs({
        citedSurname: citation.citedSurname,
        citedYear: citation.citedYear,
        bibliographyEntry: bib,
        resolvedTitle: matchedEv.title,
        resolvedAuthors: matchedEv.authors,
        resolvedYear: matchedEv.publicationYear,
        resolvedVenue: matchedEv.venue,
        resolvedDoi: matchedEv.doi,
        retractionNote,
      });
      return {
        docId: matchedEv.vaultDocId ?? null,
        title: matchedEv.title,
        authors: matchedEv.authors ?? [],
        year: matchedEv.publicationYear,
        venue: matchedEv.venue,
        doi: matchedEv.doi,
        pmid: matchedEv.pmid,
        url: matchedEv.url,
        source: matchedEv.vaultDocId ? 'library' : 'session_evidence',
        confidence: 1.0,
        evidenceRecord: matchedEv,
        metadataDiffs,
        abstractOrSummary: matchedEv.rawSnippet || matchedEv.fullTextExcerpt || '',
      };
    }
  }

  // Tier 1b: Exact DOI / arXiv / PMID match in local library
  if (draftDoi) {
    const exactDoc = deps.findLibraryDocByDoi(draftDoi);
    if (exactDoc) {
      const ev = localIndex
        ? localIndex.getCachedLibraryEvidence(exactDoc)
        : libraryDocToEvidence(exactDoc, deps.getLibraryDocDetail(exactDoc.id));
      const retractionNote = checkRetraction(exactDoc.doi, exactDoc.pmid);
      const metadataDiffs = computeMetadataDiffs({
        citedSurname: citation.citedSurname,
        citedYear: citation.citedYear,
        bibliographyEntry: bib,
        resolvedTitle: exactDoc.title,
        resolvedAuthors: exactDoc.authors,
        resolvedYear: exactDoc.year,
        resolvedVenue: ev.venue,
        resolvedDoi: exactDoc.doi,
        retractionNote,
      });
      return {
        docId: exactDoc.id,
        title: exactDoc.title,
        authors: exactDoc.authors,
        year: exactDoc.year,
        venue: ev.venue,
        doi: exactDoc.doi,
        pmid: exactDoc.pmid,
        url: ev.url,
        source: 'library',
        confidence: 1.0,
        evidenceRecord: ev,
        metadataDiffs,
        abstractOrSummary: exactDoc.executiveSummary,
      };
    }
  }

  const draftArxiv = bib?.arxivId ? normalizeArxivId(bib.arxivId) : undefined;
  const draftPmid = bib?.pmid?.trim();
  if (draftArxiv || draftPmid) {
    const exactIdDoc = libraryDocs.find(
      (d) =>
        (draftArxiv && d.arxivId && normalizeArxivId(d.arxivId) === draftArxiv) ||
        (draftPmid && d.pmid && d.pmid.trim() === draftPmid),
    );
    if (exactIdDoc) {
      const ev = localIndex
        ? localIndex.getCachedLibraryEvidence(exactIdDoc)
        : libraryDocToEvidence(exactIdDoc, deps.getLibraryDocDetail(exactIdDoc.id));
      const retractionNote = checkRetraction(exactIdDoc.doi, exactIdDoc.pmid);
      const metadataDiffs = computeMetadataDiffs({
        citedSurname: citation.citedSurname,
        citedYear: citation.citedYear,
        bibliographyEntry: bib,
        resolvedTitle: exactIdDoc.title,
        resolvedAuthors: exactIdDoc.authors,
        resolvedYear: exactIdDoc.year,
        resolvedVenue: ev.venue,
        resolvedDoi: exactIdDoc.doi,
        retractionNote,
      });
      return {
        docId: exactIdDoc.id,
        title: exactIdDoc.title,
        authors: exactIdDoc.authors,
        year: exactIdDoc.year,
        venue: ev.venue,
        doi: exactIdDoc.doi,
        pmid: exactIdDoc.pmid,
        url: ev.url,
        source: 'library',
        confidence: 0.99,
        evidenceRecord: ev,
        metadataDiffs,
        abstractOrSummary: exactIdDoc.executiveSummary,
      };
    }
  }

  // Tier 1c: Best fuzzy match across local libraryDocs + session.evidence
  let bestLocal: {
    score: number;
    kind: 'library' | 'session_evidence';
    doc?: LibraryDocumentFull;
    ev?: EvidenceRecord;
  } | null = null;

  if (localIndex) {
    const hit = findBestLocalCandidateIndexed(citation, localIndex);
    if (hit) {
      bestLocal = {
        score: hit.score,
        kind: hit.cand.kind,
        doc: hit.cand.doc,
        ev: hit.cand.ev,
      };
    }
  } else {
    for (const doc of libraryDocs) {
      const score = scoreCandidateMatch(citation, {
        title: doc.title,
        authors: doc.authors,
        year: doc.year,
        doi: doc.doi,
      });
      if (score >= 0.52 && (!bestLocal || score > bestLocal.score)) {
        bestLocal = { score, kind: 'library', doc };
      }
    }

    for (const ev of session?.evidence ?? []) {
      const score = scoreCandidateMatch(citation, {
        title: ev.title,
        authors: ev.authors,
        year: ev.publicationYear,
        doi: ev.doi,
      });
      if (score >= 0.52 && (!bestLocal || score > bestLocal.score)) {
        bestLocal = { score, kind: 'session_evidence', ev };
      }
    }
  }

  if (bestLocal) {
    if (bestLocal.kind === 'library' && bestLocal.doc) {
      const doc = bestLocal.doc;
      const ev = localIndex
        ? localIndex.getCachedLibraryEvidence(doc)
        : libraryDocToEvidence(doc, deps.getLibraryDocDetail(doc.id));
      const retractionNote = checkRetraction(doc.doi, doc.pmid);
      const metadataDiffs = computeMetadataDiffs({
        citedSurname: citation.citedSurname,
        citedYear: citation.citedYear,
        bibliographyEntry: bib,
        resolvedTitle: doc.title,
        resolvedAuthors: doc.authors,
        resolvedYear: doc.year,
        resolvedVenue: ev.venue,
        resolvedDoi: doc.doi,
        retractionNote,
      });
      return {
        docId: doc.id,
        title: doc.title,
        authors: doc.authors,
        year: doc.year,
        venue: ev.venue,
        doi: doc.doi,
        pmid: doc.pmid,
        url: ev.url,
        source: 'library',
        confidence: bestLocal.score,
        evidenceRecord: ev,
        metadataDiffs,
        abstractOrSummary: doc.executiveSummary,
      };
    }
    if (bestLocal.ev) {
      const ev = bestLocal.ev;
      const retractionNote = checkRetraction(
        ev.doi,
        ev.pmid,
        ev.isRetracted ? ev.retractionNote || 'Marked retracted' : undefined,
      );
      const metadataDiffs = computeMetadataDiffs({
        citedSurname: citation.citedSurname,
        citedYear: citation.citedYear,
        bibliographyEntry: bib,
        resolvedTitle: ev.title,
        resolvedAuthors: ev.authors,
        resolvedYear: ev.publicationYear,
        resolvedVenue: ev.venue,
        resolvedDoi: ev.doi,
        retractionNote,
      });
      return {
        docId: ev.vaultDocId ?? null,
        title: ev.title,
        authors: ev.authors ?? [],
        year: ev.publicationYear,
        venue: ev.venue,
        doi: ev.doi,
        pmid: ev.pmid,
        url: ev.url,
        source: ev.vaultDocId ? 'library' : 'session_evidence',
        confidence: bestLocal.score,
        evidenceRecord: ev,
        metadataDiffs,
        abstractOrSummary: ev.rawSnippet || ev.fullTextExcerpt || '',
      };
    }
  }

  // Tier 2 & 3: External CrossRef / OpenAlex lookup (graceful offline fallback)
  if (offlineOnly || signal?.aborted) {
    return null;
  }

  if (draftDoi) {
    try {
      const cr = await deps.lookupCrossrefDoi(draftDoi, signal);
      if (cr?.found) {
        const ev = crossrefToEvidence(cr);
        const retractionNote = checkRetraction(
          cr.doi,
          undefined,
          cr.isRetracted ? 'CrossRef retraction update notice' : undefined,
        );
        const metadataDiffs = computeMetadataDiffs({
          citedSurname: citation.citedSurname,
          citedYear: citation.citedYear,
          bibliographyEntry: bib,
          resolvedTitle: cr.title,
          resolvedAuthors: cr.authors,
          resolvedYear: cr.publicationYear,
          resolvedVenue: cr.venue,
          resolvedDoi: cr.doi,
          retractionNote,
        });
        return {
          docId: null,
          title: cr.title || cr.doi,
          authors: cr.authors ?? [],
          year: cr.publicationYear,
          venue: cr.venue,
          doi: cr.doi,
          url: cr.url || `https://doi.org/${cr.doi}`,
          source: 'crossref',
          confidence: 1.0,
          evidenceRecord: ev,
          metadataDiffs,
          abstractOrSummary: cr.abstract ?? '',
        };
      }
    } catch {
      // Fall through to search query fallback
    }
  }

  const queryParts = [
    bib?.title || '',
    bib?.firstAuthorSurname || citation.citedSurname || '',
    bib?.year ?? citation.citedYear ?? '',
  ]
    .map((p) => String(p).trim())
    .filter(Boolean);

  if (queryParts.length > 0) {
    const query = queryParts.join(' ').slice(0, 220);
    try {
      const hits = await deps.searchAcademic(query, signal);
      let bestExt: { score: number; paper: AcademicPaperHit } | null = null;
      for (const paper of hits) {
        const score = scoreCandidateMatch(citation, {
          title: paper.title,
          authors: paper.authors,
          year: paper.publicationYear,
          doi: paper.doi,
        });
        if (score >= 0.55 && (!bestExt || score > bestExt.score)) {
          bestExt = { score, paper };
        }
      }
      if (bestExt) {
        const paper = bestExt.paper;
        const ev = academicPaperToEvidence(paper);
        const retractionNote = checkRetraction(
          paper.doi,
          paper.pmid,
          paper.isRetracted ? 'Source metadata indicates retraction' : undefined,
        );
        const metadataDiffs = computeMetadataDiffs({
          citedSurname: citation.citedSurname,
          citedYear: citation.citedYear,
          bibliographyEntry: bib,
          resolvedTitle: paper.title,
          resolvedAuthors: paper.authors,
          resolvedYear: paper.publicationYear,
          resolvedVenue: paper.venue,
          resolvedDoi: paper.doi,
          retractionNote,
        });
        return {
          docId: null,
          title: paper.title,
          authors: paper.authors,
          year: paper.publicationYear,
          venue: paper.venue,
          doi: paper.doi,
          pmid: paper.pmid,
          url: paper.url,
          source: 'openalex',
          confidence: bestExt.score,
          evidenceRecord: ev,
          metadataDiffs,
          abstractOrSummary: paper.abstract || '',
        };
      }
    } catch {
      // Offline/transient failure -> gracefully return null -> source_unavailable
    }
  }

  return null;
}

// ── Claim-Support Verdict Mapping ────────────────────────────────────────────

function mapGranularVerdictToAuditVerdict(
  granular: GranularVerdict,
  hasSourceText: boolean,
): DraftAuditVerdict {
  switch (granular) {
    case 'supported':
      return 'supported';
    case 'scope_overclaim':
      return 'stretched';
    case 'contradicted':
    case 'numeric_mismatch':
    case 'unsupported':
      return 'not_supported';
    case 'retracted':
      return 'not_supported';
    case 'unaudited':
    case 'uncited_claim':
      return hasSourceText ? 'stretched' : 'source_unavailable';
  }
}

function selectBestPassageFromContext(
  draftSentence: string,
  chunks: ReadonlyArray<{ text: string; pageNumber?: number }>,
  fallbackText: string,
): { passage: string; page: number | null } {
  if (chunks.length === 0) {
    return {
      passage: fallbackText.replace(/\s+/g, ' ').trim().slice(0, 700),
      page: null,
    };
  }
  const claimTokens = new Set(tokenizeForRetrieval(draftSentence));
  let best = chunks[0];
  let bestOverlap = -1;
  for (const chunk of chunks) {
    const chunkTokens = new Set(tokenizeForRetrieval(chunk.text));
    let overlap = 0;
    for (const tok of claimTokens) {
      if (chunkTokens.has(tok)) overlap += 1;
    }
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = chunk;
    }
  }
  return {
    passage: best.text.replace(/\s+/g, ' ').trim().slice(0, 700),
    page: typeof best.pageNumber === 'number' && best.pageNumber > 0 ? best.pageNumber : null,
  };
}

// ── Prepare & Execute Resumable Draft Audit ──────────────────────────────────

export function buildPreflightSourceInputsFromDraft(
  fullText: string,
  citations: ReadonlyArray<ExtractedDraftCitation>,
  bibliography: ReadonlyArray<ParsedBibliographyEntry>,
): UpsertDraftAuditSourceInput[] {
  const { bodyText } = splitManuscriptBodyAndReferences(fullText);
  const inlineExtras = extractInlineIdentifiersNotInBibliography(bodyText, bibliography);

  // Count how many times each bibliography entry is cited in the draft body
  const countByBibKey = new Map<string, number>();
  const orphanCiteByKey = new Map<
    string,
    { raw: string; surname?: string; year?: number; count: number }
  >();

  for (const cite of citations) {
    if (cite.bibliographyEntry) {
      countByBibKey.set(
        cite.bibliographyEntry.key,
        (countByBibKey.get(cite.bibliographyEntry.key) ?? 0) + 1,
      );
      continue;
    }
    if (cite.citationKind === 'author_year' && cite.citedSurname) {
      const key = `inline:ay:${cite.citedSurname}:${cite.citedYear ?? 'nd'}`;
      const existing = orphanCiteByKey.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        orphanCiteByKey.set(key, {
          raw: cite.rawCitationText,
          surname: cite.citedSurname,
          year: cite.citedYear,
          count: 1,
        });
      }
    }
  }

  const inputs: UpsertDraftAuditSourceInput[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < bibliography.length; i += 1) {
    const entry = bibliography[i];
    if (seenKeys.has(entry.key)) continue;
    seenKeys.add(entry.key);
    inputs.push({
      refIndex: entry.refNumber ?? i + 1,
      refKey: entry.key,
      rawReference: entry.rawText,
      parsedTitle: entry.title || null,
      parsedAuthors:
        entry.authors && entry.authors.length > 0
          ? entry.authors
          : entry.authorsText
            ? [entry.authorsText]
            : [],
      parsedYear: entry.year ?? null,
      parsedDoi: entry.doi ?? null,
      parsedPmid: entry.pmid ?? null,
      parsedArxivId: entry.arxivId ?? null,
      status: 'pending',
      existenceVerdict: 'pending',
      existenceReason: '',
      citationCountInDraft: countByBibKey.get(entry.key) ?? 0,
    });
  }

  for (const extra of inlineExtras) {
    if (seenKeys.has(extra.key) || inputs.length >= DRAFT_AUDIT_MAX_SOURCES) continue;
    seenKeys.add(extra.key);
    inputs.push({
      refIndex: 0,
      refKey: extra.key,
      rawReference: extra.rawText,
      parsedTitle: extra.title || null,
      parsedAuthors: extra.authors ?? [],
      parsedYear: extra.year ?? null,
      parsedDoi: extra.doi ?? null,
      parsedPmid: extra.pmid ?? null,
      parsedArxivId: extra.arxivId ?? null,
      status: 'pending',
      existenceVerdict: 'pending',
      existenceReason: '',
      citationCountInDraft: 1,
    });
  }

  // If the draft has inline author-year citations that had no matching bibliography entry,
  // include them so the user immediately sees unreferenced inline citations in Preflight too!
  for (const [key, orphan] of orphanCiteByKey) {
    if (seenKeys.has(key) || inputs.length >= DRAFT_AUDIT_MAX_SOURCES) continue;
    seenKeys.add(key);
    const displaySurname = orphan.surname
      ? orphan.surname.charAt(0).toUpperCase() + orphan.surname.slice(1)
      : 'Unknown';
    inputs.push({
      refIndex: 0,
      refKey: key,
      rawReference: `${orphan.raw} (inline citation without bibliography entry)`,
      parsedTitle: null,
      parsedAuthors: orphan.surname ? [displaySurname] : [],
      parsedYear: orphan.year ?? null,
      parsedDoi: null,
      parsedPmid: null,
      parsedArxivId: null,
      status: 'pending',
      existenceVerdict: 'pending',
      existenceReason: '',
      citationCountInDraft: orphan.count,
    });
  }

  return inputs.slice(0, DRAFT_AUDIT_MAX_SOURCES);
}

export async function prepareDraftAudit(
  input: PrepareDraftAuditInput,
): Promise<{
  audit: DraftAuditRecord;
  items: DraftAuditItem[];
  bibliography: ParsedBibliographyEntry[];
  sources: ReturnType<typeof upsertDraftAuditSources>;
}> {
  let fullText = input.text ?? '';
  let parsedPages: ParsedPageWithSpans[] | undefined;
  let contentHash = '';

  if (input.fileBuffer) {
    contentHash = computeSha256(input.fileBuffer);
    const parsed = await parseDocumentBuffer(input.fileBuffer, {
      docId: `draft-${contentHash.slice(0, 12)}`,
      filename: input.filename,
      mimeType: input.mimeType,
    });
    parsedPages = parsed.pages;
    fullText = parsed.pages.map((p) => p.text).join('\n\n');
  } else {
    contentHash = computeContentSha256(fullText);
  }

  const { citations, bibliography } = extractDraftCitations(fullText, parsedPages);
  const audit = createDraftAudit({
    sessionId: input.sessionId,
    filename: input.filename,
    contentHash,
    totalCitations: citations.length,
    status: citations.length === 0 ? 'completed' : 'pending',
  });

  const itemInputs: InsertDraftAuditItemInput[] = citations.map((c) => ({
    orderIndex: c.orderIndex,
    locationLabel: c.locationLabel,
    draftSentence: c.draftSentence,
    rawCitationText: c.rawCitationText,
    // Store serialized bibliography hint transiently in mismatchExplanation only before processing;
    // processed=false items get hydrated cleanly during execution.
    mismatchExplanation: c.bibliographyEntry ? `__bib__:${JSON.stringify(c.bibliographyEntry)}` : '',
    verdict: 'source_unavailable',
    processed: false,
  }));

  const items = insertDraftAuditItems(audit.id, itemInputs);
  const sourceInputs = buildPreflightSourceInputsFromDraft(fullText, citations, bibliography);
  const sources = upsertDraftAuditSources(audit.id, sourceInputs);
  return { audit, items, bibliography, sources };
}

function recoverExtractedCitationFromItem(item: DraftAuditItem): ExtractedDraftCitation {
  let bib: ParsedBibliographyEntry | undefined;
  if (item.mismatchExplanation.startsWith('__bib__:')) {
    try {
      bib = JSON.parse(item.mismatchExplanation.slice('__bib__:'.length)) as ParsedBibliographyEntry;
    } catch {
      bib = undefined;
    }
  }
  const raw = item.rawCitationText.trim();
  const evMatch = raw.match(/^\[(ev-\d+)\]$/i);
  if (evMatch) {
    return {
      orderIndex: item.orderIndex,
      locationLabel: item.locationLabel,
      draftSentence: item.draftSentence,
      rawCitationText: item.rawCitationText,
      citationKind: 'ev_id',
      evId: evMatch[1].toLowerCase(),
      bibliographyEntry: bib,
    };
  }
  const numMatch = raw.match(/^\[(\d{1,3})\]$/);
  if (numMatch) {
    return {
      orderIndex: item.orderIndex,
      locationLabel: item.locationLabel,
      draftSentence: item.draftSentence,
      rawCitationText: item.rawCitationText,
      citationKind: 'numbered',
      refNumber: Number(numMatch[1]),
      bibliographyEntry: bib,
    };
  }

  const ayMatch = raw.match(/([A-Z][A-Za-z'-]{1,28})(?:[^0-9]{0,40})((?:19|20)\d{2})/);
  return {
    orderIndex: item.orderIndex,
    locationLabel: item.locationLabel,
    draftSentence: item.draftSentence,
    rawCitationText: item.rawCitationText,
    citationKind: 'author_year',
    citedSurname: ayMatch?.[1]?.toLowerCase() ?? bib?.firstAuthorSurname,
    citedYear: ayMatch?.[2] ? Number(ayMatch[2]) : bib?.year,
    bibliographyEntry: bib,
  };
}

function resolveDefaultDeps(deps?: DraftAuditEngineDeps) {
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
    getLibraryDocDetail: deps?.getLibraryDocDetail ?? getLibraryDocumentDetail,
    findLibraryDocByDoi: deps?.findLibraryDocByDoi ?? findLibraryDocumentByDoi,
    lookupCrossrefDoi:
      deps?.lookupCrossrefDoi ??
      ((doi: string, signal?: AbortSignal) => lookupCrossrefDoiMetadata(doi, { signal })),
    searchAcademic:
      deps?.searchAcademic ??
      (async (query: string, signal?: AbortSignal) => {
        const oa = await runAcademicSearchProvider('openalex', query, 4, signal);
        if (oa.length > 0) return oa;
        return runAcademicSearchProvider('crossref', query, 4, signal);
      }),
    retractionIndex: deps?.retractionIndex ?? getDefaultRetractionWatchIndex(),
    chunkLoader: deps?.chunkLoader ?? createLibraryChunkLoader(),
    runtime: deps?.runtime ?? featureRuntime,
    checkpointSize: Math.max(1, deps?.checkpointSize ?? DRAFT_AUDIT_CHECKPOINT_SIZE),
    concurrency: Math.max(1, Math.min(8, deps?.concurrency ?? DRAFT_AUDIT_CONCURRENCY)),
    verifyClaimOverride: deps?.verifyClaimOverride,
    onBeforeItem: deps?.onBeforeItem,
  };
}

async function evaluateSingleDraftAuditItem(
  item: DraftAuditItem,
  context: {
    session: CouncilSession | null;
    libraryDocs: ReadonlyArray<LibraryDocumentFull>;
    localIndex: DraftAuditLocalIndex;
    offlineOnly: boolean;
    modelId: string;
    signal?: AbortSignal;
    deps: ReturnType<typeof resolveDefaultDeps>;
  },
): Promise<DraftAuditItemResultPatch> {
  const { session, libraryDocs, localIndex, offlineOnly, modelId, signal, deps } = context;
  const extracted = recoverExtractedCitationFromItem(item);

  const resolved = await resolveDraftCitation(extracted, {
    session,
    libraryDocs,
    localIndex,
    offlineOnly,
    signal,
    deps,
  });

  if (!resolved) {
    return {
      id: item.id,
      resolvedDocId: null,
      resolvedTitle: extracted.bibliographyEntry?.title || null,
      resolvedUrl: null,
      resolvedDoi: extracted.bibliographyEntry?.doi || null,
      resolutionSource: 'unresolved',
      resolutionConfidence: 0,
      metadataDiffs: [],
      verdict: 'source_unavailable',
      sourcePassage: '',
      sourcePage: null,
      mismatchExplanation:
        'Could not locate full text or metadata for this reference in your Library, session evidence, or academic indexes. Upload the PDF to Library and resume to verify.',
      originalSourceHint: null,
      processed: true,
    };
  }

  // Retrieve targeted passages from the resolved source
  const retrievedContext = await retrieveEvidenceContextForClaim(
    item.draftSentence,
    resolved.evidenceRecord,
    {
      chunkLoader: deps.chunkLoader,
      topKChunks: 5,
      maxTables: 3,
      maxContextChars: 5500,
    },
  );

  const fallbackText =
    resolved.evidenceRecord.fullTextExcerpt ||
    resolved.evidenceRecord.rawSnippet ||
    resolved.abstractOrSummary ||
    '';

  const bestPassage = selectBestPassageFromContext(
    item.draftSentence,
    retrievedContext.chunks,
    fallbackText,
  );

  const sentenceHash = computeSentenceHash(item.draftSentence);
  const sourcePassageHash = computeStableHash([
    resolved.title,
    bestPassage.passage || retrievedContext.formattedContext.slice(0, 1200),
  ]);

  // L1/L2 cached verification keyed by (sentenceHash, sourcePassageHash)
  const cachedOutcome = await deps.runtime.getOrCompute<CachedVerificationOutcome>(
    {
      feature: 'draft_audit_claim',
      contentHash: `${sentenceHash}:${sourcePassageHash}`,
      version: DRAFT_AUDIT_CACHE_VERSION,
      modelId,
      signal,
      timeoutMs: 15_000,
    },
    async () => {
      let granularVerdict: GranularVerdict = 'unaudited';
      let rationale = '';
      let sourcePassage = bestPassage.passage;
      let sourcePage = bestPassage.page;

      if (deps.verifyClaimOverride) {
        const overridden = await deps.verifyClaimOverride({
          draftSentence: item.draftSentence,
          evidence: resolved.evidenceRecord,
          chunkLoader: deps.chunkLoader,
          signal,
        });
        granularVerdict = overridden.granularVerdict;
        rationale = overridden.rationale;
        if (overridden.sourcePassage) sourcePassage = overridden.sourcePassage;
        if (overridden.sourcePage !== undefined) sourcePage = overridden.sourcePage;
      } else {
        const local = evaluateClaimLocally(item.draftSentence, retrievedContext);
        if (local.resolved && local.granularVerdict) {
          granularVerdict = local.granularVerdict;
          rationale = local.rationale;
        } else {
          // Run hybrid verifier in deterministic local-first mode (no rubber-stamping)
          const evidenceById = new Map<string, EvidenceRecord>([
            [resolved.evidenceRecord.id.toLowerCase(), resolved.evidenceRecord],
          ]);
          const hybrid = await runHybridClaimVerification({
            claims: [
              {
                claimId: item.id,
                sectionSlug: 'draft',
                sectionTitle: item.locationLabel,
                claimText: item.draftSentence,
                evidenceId: resolved.evidenceRecord.id,
                cited: true,
                isFactualAssertion: true,
                factualSignals: [],
                charOffset: 0,
              },
            ],
            evidenceById,
            model: modelId,
            auditorName: 'Council Draft Auditor',
            checkedAt: new Date().toISOString(),
            enableLocalFastPath: true,
            signal,
            classifyTier: (ev) => classifyEpistemicTier(ev).tier,
            chunkLoader: deps.chunkLoader,
            callModel: async () => ({
              text: JSON.stringify({ results: [] }),
              usedModel: modelId,
              durationMs: 0,
            }),
          });
          const check = hybrid.checks[0];
          if (check) {
            granularVerdict = check.granularVerdict;
            rationale = check.auditorNote || '';
          }
          // If hybrid fell back to unaudited even though we have a real source passage, perform a conservative lexical/overlap check so we never cry wolf nor silently fail
          if (granularVerdict === 'unaudited' && sourcePassage.length >= 24) {
            const claimToks = Array.from(new Set(tokenizeForRetrieval(item.draftSentence)));
            const passageTokSet = new Set(tokenizeForRetrieval(sourcePassage));
            const overlap = claimToks.filter((t) => passageTokSet.has(t)).length;
            const recall = claimToks.length > 0 ? overlap / claimToks.length : 0;
            if (recall >= 0.42) {
              granularVerdict = 'supported';
              rationale =
                'Source passage shares core terms and findings with the draft sentence. Review side-by-side to confirm exact nuance.';
            } else if (recall >= 0.22) {
              granularVerdict = 'scope_overclaim';
              rationale =
                'Source passage discusses related concepts, but key specifics in the draft sentence appear broader or unverified in the excerpt.';
            } else {
              granularVerdict = 'unsupported';
              rationale =
                'Retrieved passage from the cited source does not corroborate the specific claim made in the draft sentence.';
            }
          }
        }
      }

      const hasSourceText = sourcePassage.trim().length >= 20;
      let verdict = mapGranularVerdictToAuditVerdict(granularVerdict, hasSourceText);
      let originalSourceHint: string | null = null;
      let explanation = rationale;

      // Secondary-citation check ("cites_review_not_original") when claim isn't flatly unsupported/unavailable
      if (verdict === 'supported' || verdict === 'stretched') {
        const secondary = detectSecondaryCitation({
          draftSentence: item.draftSentence,
          resolvedTitle: resolved.title,
          resolvedVenue: resolved.venue,
          resolvedAuthors: resolved.authors,
          resolvedYear: resolved.year,
          sourcePassage,
          abstractOrSummary: resolved.abstractOrSummary,
        });
        if (secondary.isSecondary) {
          verdict = 'cites_review_not_original';
          originalSourceHint = secondary.originalSourceHint;
          explanation = `${secondary.reason}${rationale ? ` ${rationale}` : ''}`.trim();
        }
      }

      // Anti-false-positive note: never let minor metadata diffs flip a supported verdict!
      if (verdict === 'supported' && resolved.metadataDiffs.length > 0) {
        const diffFields = resolved.metadataDiffs
          .map((d) => getMetadataDiffFieldLabel(d.field))
          .join(', ');
        explanation = `${explanation || 'Claim is supported by the matched source passage.'} Note: minor bibliographic difference detected (${diffFields}) — shown separately so you can inspect without a false alarm.`.trim();
      }

      return {
        verdict,
        sourcePassage,
        sourcePage,
        mismatchExplanation: explanation,
        originalSourceHint,
      };
    },
  );

  return {
    id: item.id,
    resolvedDocId: resolved.docId,
    resolvedTitle: resolved.title,
    resolvedUrl: resolved.url ?? null,
    resolvedDoi: resolved.doi ?? null,
    resolutionSource: resolved.source,
    resolutionConfidence: resolved.confidence,
    metadataDiffs: resolved.metadataDiffs,
    verdict: cachedOutcome.value.verdict,
    sourcePassage: cachedOutcome.value.sourcePassage,
    sourcePage: cachedOutcome.value.sourcePage,
    mismatchExplanation: cachedOutcome.value.mismatchExplanation,
    originalSourceHint: cachedOutcome.value.originalSourceHint,
    processed: true,
  };
}

/**
 * Runs or resumes a persisted draft audit from its last SQLite checkpoint.
 * Processes unprocessed items in bounded concurrent batches of 4, checkpointing
 * every 10 items atomically to SQLite so an interrupted 300-citation audit
 * resumes cleanly with zero lost progress.
 */
export async function runOrResumeDraftAudit(
  auditId: string,
  options: RunDraftAuditOptions = {},
): Promise<DraftAuditDetail> {
  const deps = resolveDefaultDeps(options.deps);
  const existingAudit = getDraftAuditById(auditId);
  if (!existingAudit) {
    throw new Error(`Draft audit "${auditId}" not found.`);
  }

  const allItems = listDraftAuditItems(auditId);
  const pendingItems = allItems.filter((it) => !it.processed);

  const runningAudit =
    updateDraftAuditProgress(auditId, {
      status: pendingItems.length === 0 ? 'completed' : 'running',
      totalCitations: allItems.length,
      completedCitations: allItems.length - pendingItems.length,
    }) ?? existingAudit;

  const initialSummary = computeDraftAuditSummaryCounts(allItems, runningAudit);
  options.onEvent?.({
    type: 'init',
    audit: runningAudit,
    summary: initialSummary,
    items: allItems,
  });

  if (pendingItems.length === 0) {
    options.onEvent?.({
      type: 'complete',
      audit: runningAudit,
      summary: initialSummary,
    });
    return { audit: runningAudit, items: allItems, summary: initialSummary };
  }

  const session = deps.getSession(existingAudit.sessionId) ?? null;
  const libraryDocs = deps.listLibraryDocs(existingAudit.sessionId);
  const localIndex = createDraftAuditLocalIndex(session, libraryDocs, deps.getLibraryDocDetail);
  const offlineOnly = Boolean(options.offlineOnly);
  const modelId = options.modelId ?? 'local-draft-audit-nli';

  // Mutable working array for live summary counts as items stream out
  const itemsById = new Map<string, DraftAuditItem>(allItems.map((it) => [it.id, it]));
  let completedCount = allItems.length - pendingItems.length;

  try {
    for (let offset = 0; offset < pendingItems.length; offset += deps.checkpointSize) {
      if (options.signal?.aborted) {
        const pausedAudit =
          updateDraftAuditProgress(auditId, {
            status: 'paused',
            completedCitations: completedCount,
          }) ?? runningAudit;
        const currentItems = Array.from(itemsById.values()).sort(
          (a, b) => a.orderIndex - b.orderIndex,
        );
        const pausedSummary = computeDraftAuditSummaryCounts(currentItems, pausedAudit);
        options.onEvent?.({
          type: 'paused',
          audit: pausedAudit,
          summary: pausedSummary,
          reason: 'Audit paused before next batch checkpoint.',
        });
        return { audit: pausedAudit, items: currentItems, summary: pausedSummary };
      }

      const batch = pendingItems.slice(offset, offset + deps.checkpointSize);
      const completedInBatch: DraftAuditItemResultPatch[] = [];

      let batchAborted = false;
      try {
        await mapWithConcurrency(
          batch,
          deps.concurrency,
          options.signal,
          async (item, batchIdx, itemSignal) => {
            if (deps.onBeforeItem) {
              await deps.onBeforeItem(item, offset + batchIdx);
            }
            if (itemSignal.aborted) {
              throw new DOMException('Audit aborted', 'AbortError');
            }
            const patch = await evaluateSingleDraftAuditItem(item, {
              session,
              libraryDocs,
              localIndex,
              offlineOnly,
              modelId,
              signal: itemSignal,
              deps,
            });
            completedInBatch.push(patch);
            const updatedItem: DraftAuditItem = {
              ...item,
              ...patch,
            };
            itemsById.set(item.id, updatedItem);
            completedCount += 1;

            if (options.onEvent) {
              const currentItems = Array.from(itemsById.values()).sort(
                (a, b) => a.orderIndex - b.orderIndex,
              );
              options.onEvent({
                type: 'item',
                auditId,
                item: updatedItem,
                completedCitations: completedCount,
                totalCitations: allItems.length,
                summary: computeDraftAuditSummaryCounts(currentItems, {
                  totalCitations: allItems.length,
                  completedCitations: completedCount,
                }),
              });
            }
            return patch;
          },
        );
      } catch (err) {
        if (isAbortError(err) || options.signal?.aborted) {
          batchAborted = true;
        } else {
          throw err;
        }
      }

      const isFinalBatch = !batchAborted && offset + batch.length >= pendingItems.length;
      const nextStatus = batchAborted ? 'paused' : isFinalBatch ? 'completed' : 'running';

      const checkpointedAudit =
        checkpointDraftAuditItems(auditId, completedInBatch, nextStatus) ?? runningAudit;
      completedCount = checkpointedAudit.completedCitations;

      options.onEvent?.({
        type: 'checkpoint',
        auditId,
        completedCitations: checkpointedAudit.completedCitations,
        totalCitations: checkpointedAudit.totalCitations,
        persistedAt: checkpointedAudit.updatedAt,
      });

      if (batchAborted) {
        const detail = getDraftAuditDetail(auditId)!;
        options.onEvent?.({
          type: 'paused',
          audit: detail.audit,
          summary: detail.summary,
          reason: 'Audit interrupted; progress checkpointed to SQLite for resume.',
        });
        return detail;
      }
    }

    const finalAudit =
      updateDraftAuditProgress(auditId, {
        status: 'completed',
        completedCitations: allItems.length,
      }) ?? runningAudit;
    const finalItems = listDraftAuditItems(auditId);
    const finalSummary = computeDraftAuditSummaryCounts(finalItems, finalAudit);

    options.onEvent?.({
      type: 'complete',
      audit: finalAudit,
      summary: finalSummary,
    });

    return { audit: finalAudit, items: finalItems, summary: finalSummary };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Draft audit failed unexpectedly.';
    updateDraftAuditProgress(auditId, {
      status: 'failed',
      completedCitations: completedCount,
    });
    options.onEvent?.({
      type: 'error',
      auditId,
      message,
    });
    throw err;
  }
}

// ── Fact-Check Export Generator (XLSX / CSV / Markdown) ──────────────────────

/**
 * Neutralizes spreadsheet formula injection (CSV/XLSX cells beginning with =, +, -, @, tab, CR).
 */
export function sanitizeSpreadsheetCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.length === 0) return '';
  const firstChar = str[0];
  if (
    firstChar === '=' ||
    firstChar === '+' ||
    firstChar === '-' ||
    firstChar === '@' ||
    firstChar === '\t' ||
    firstChar === '\r'
  ) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvCell(raw: string): string {
  const sanitized = sanitizeSpreadsheetCell(raw);
  if (/[",\r\n]/.test(sanitized)) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

function formatDiffsSummary(diffs: ReadonlyArray<MetadataFieldDiff>): string {
  if (diffs.length === 0) return 'None';
  return diffs
    .map(
      (d) =>
        `${getMetadataDiffFieldLabel(d.field)}: "${d.draftValue}" vs "${d.sourceValue}" (${d.severity})`,
    )
    .join('; ');
}

function escapeMarkdownTableCell(raw: string): string {
  return raw.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export interface ExportedAuditSheet {
  format: DraftAuditExportFormat;
  filename: string;
  mimeType: string;
  content: Buffer | string;
}

export function exportAuditSheet(
  auditId: string,
  format: DraftAuditExportFormat,
): ExportedAuditSheet {
  const detail = getDraftAuditDetail(auditId);
  if (!detail) {
    throw new Error(`Draft audit "${auditId}" not found.`);
  }

  const baseName =
    detail.audit.filename
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'manuscript';

  const rows = detail.items.map((item, idx) => ({
    '#': idx + 1,
    Location: sanitizeSpreadsheetCell(item.locationLabel),
    'Citation Marker': sanitizeSpreadsheetCell(item.rawCitationText),
    Verdict: getDraftAuditVerdictLabel(item.verdict),
    'User Decision': item.userDecision,
    'Resolution Confidence': `${Math.round(item.resolutionConfidence * 100)}%`,
    'Resolved Title': sanitizeSpreadsheetCell(item.resolvedTitle ?? ''),
    'Resolved DOI': sanitizeSpreadsheetCell(item.resolvedDoi ?? ''),
    'Metadata Diffs': sanitizeSpreadsheetCell(formatDiffsSummary(item.metadataDiffs)),
    'Draft Sentence': sanitizeSpreadsheetCell(item.draftSentence),
    'Source Passage': sanitizeSpreadsheetCell(item.sourcePassage),
    'Source Page': item.sourcePage ?? '',
    Explanation: sanitizeSpreadsheetCell(item.mismatchExplanation),
    'Original Source Hint': sanitizeSpreadsheetCell(item.originalSourceHint ?? ''),
    'User Note': sanitizeSpreadsheetCell(item.userNote),
  }));

  if (format === 'xlsx') {
    const workbook = XLSX.utils.book_new();
    const summaryRows = [
      { Metric: 'Manuscript', Value: sanitizeSpreadsheetCell(detail.audit.filename) },
      { Metric: 'Status', Value: detail.audit.status },
      { Metric: 'Total Citations', Value: detail.summary.total },
      { Metric: 'Supported', Value: detail.summary.supported },
      { Metric: 'Stretched', Value: detail.summary.stretched },
      { Metric: 'Not Supported', Value: detail.summary.notSupported },
      { Metric: 'Cites Review (Not Original)', Value: detail.summary.citesReviewNotOriginal },
      { Metric: 'Source Unavailable', Value: detail.summary.sourceUnavailable },
      { Metric: 'Metadata Mismatches', Value: detail.summary.metadataMismatch },
      { Metric: 'Confirmed Issues', Value: detail.summary.confirmedIssue },
      { Metric: 'Dismissed (False Alarms)', Value: detail.summary.dismissed },
      { Metric: 'Marked Fixed', Value: detail.summary.fixed },
    ];
    const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
    summarySheet['!cols'] = [{ wch: 28 }, { wch: 44 }];
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

    const auditSheet = XLSX.utils.json_to_sheet(
      rows.length > 0
        ? rows
        : [
            {
              '#': 0,
              Location: '',
              'Citation Marker': '',
              Verdict: 'No citations extracted',
              'User Decision': '',
              'Resolution Confidence': '',
              'Resolved Title': '',
              'Resolved DOI': '',
              'Metadata Diffs': '',
              'Draft Sentence': '',
              'Source Passage': '',
              'Source Page': '',
              Explanation: '',
              'Original Source Hint': '',
              'User Note': '',
            },
          ],
    );
    auditSheet['!cols'] = [
      { wch: 5 },
      { wch: 22 },
      { wch: 18 },
      { wch: 16 },
      { wch: 15 },
      { wch: 12 },
      { wch: 32 },
      { wch: 22 },
      { wch: 28 },
      { wch: 46 },
      { wch: 46 },
      { wch: 10 },
      { wch: 36 },
      { wch: 32 },
      { wch: 24 },
    ];
    XLSX.utils.book_append_sheet(workbook, auditSheet, 'Citation Audit');

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return {
      format: 'xlsx',
      filename: `${baseName}-citation-audit.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      content: buffer,
    };
  }

  if (format === 'csv') {
    const headers = [
      '#',
      'Location',
      'Citation Marker',
      'Verdict',
      'User Decision',
      'Resolution Confidence',
      'Resolved Title',
      'Resolved DOI',
      'Metadata Diffs',
      'Draft Sentence',
      'Source Passage',
      'Source Page',
      'Explanation',
      'Original Source Hint',
      'User Note',
    ] as const;

    const lines = [headers.join(',')];
    for (const row of rows) {
      lines.push(
        headers
          .map((h) => escapeCsvCell(String(row[h] ?? '')))
          .join(','),
      );
    }
    return {
      format: 'csv',
      filename: `${baseName}-citation-audit.csv`,
      mimeType: 'text/csv; charset=utf-8',
      content: lines.join('\r\n') + '\r\n',
    };
  }

  // Markdown Fact-Check Report
  const mdLines: string[] = [
    `# Citation Fact-Check Audit: ${detail.audit.filename}`,
    '',
    `- **Audit ID**: \`${detail.audit.id}\``,
    `- **Status**: ${detail.audit.status} (${detail.summary.completed}/${detail.summary.total} citations checked)`,
    `- **Supported**: ${detail.summary.supported} | **Stretched**: ${detail.summary.stretched} | **Not Supported**: ${detail.summary.notSupported} | **Cites Review**: ${detail.summary.citesReviewNotOriginal} | **Unavailable**: ${detail.summary.sourceUnavailable} | **Metadata Diffs**: ${detail.summary.metadataMismatch}`,
    '',
    '| # | Location | Citation | Verdict | Confidence | Metadata Diffs | Decision |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  detail.items.forEach((item, idx) => {
    mdLines.push(
      `| ${idx + 1} | ${escapeMarkdownTableCell(item.locationLabel)} | ${escapeMarkdownTableCell(item.rawCitationText)} | ${getDraftAuditVerdictLabel(item.verdict)} | ${Math.round(item.resolutionConfidence * 100)}% | ${escapeMarkdownTableCell(formatDiffsSummary(item.metadataDiffs))} | ${item.userDecision} |`,
    );
  });

  mdLines.push('', '## Detailed Side-by-Side Comparison', '');
  detail.items.forEach((item, idx) => {
    mdLines.push(
      `### ${idx + 1}. ${item.rawCitationText} — ${getDraftAuditVerdictLabel(item.verdict)} (${item.locationLabel})`,
      '',
      `- **Draft Sentence**: ${item.draftSentence}`,
      `- **Matched Source**: ${item.resolvedTitle || 'Unresolved'}${item.sourcePage ? ` (p. ${item.sourcePage})` : ''} — Resolution Confidence: ${Math.round(item.resolutionConfidence * 100)}%`,
      `- **Source Passage**: ${item.sourcePassage || '_Unavailable_'}`,
      `- **Metadata Diffs**: ${formatDiffsSummary(item.metadataDiffs)}`,
      `- **Notes**: ${item.mismatchExplanation || 'None'}`,
    );
    if (item.originalSourceHint) {
      mdLines.push(`- **Original Source Hint**: ${item.originalSourceHint}`);
    }
    if (item.userNote) {
      mdLines.push(`- **Reviewer Note (${item.userDecision})**: ${item.userNote}`);
    }
    mdLines.push('');
  });

  return {
    format: 'md',
    filename: `${baseName}-citation-audit.md`,
    mimeType: 'text/markdown; charset=utf-8',
    content: mdLines.join('\n'),
  };
}
