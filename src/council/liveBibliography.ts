import type { CslStyleId, EvidenceRecord } from './types';
import type { LibraryDocument } from './client';
import {
  CSL_STYLES,
  formatBibliography,
  formatSingleInlineCitation,
  normalizeCslStyle,
} from './cslFormatter';
import { scanManuscriptCitationOrder } from './liveCitationMap';

export interface AtCiteTriggerMatch {
  query: string;
  tokenLength: number;
}

export interface CiteCandidate {
  key: string;
  sourceKind: 'session' | 'library';
  evidenceId?: string;
  docId?: string;
  title: string;
  authors: string[];
  year?: number | string;
  venue?: string;
  doi?: string;
  inlinePreview: string;
}

export interface LiveBibliographyEntry {
  evidenceId: string;
  index: number;
  formattedText: string;
}

export interface LiveBibliographyResult {
  style: CslStyleId;
  styleLabel: string;
  headingTitle: string;
  citedCount: number;
  entries: LiveBibliographyEntry[];
  plainText: string;
  markdownSection: string;
}

/**
 * Detects an active `@query` inline citation trigger directly preceding the caret.
 * Ignores email addresses (requires start-of-block, whitespace, or opening punctuation before `@`).
 */
export function detectAtCiteTrigger(textBeforeCaret: string): AtCiteTriggerMatch | null {
  if (!textBeforeCaret) return null;
  const match = textBeforeCaret.match(/(?:^|[\s([{"'“])(@[^\s@]{0,48})$/);
  if (!match) return null;
  const token = match[1];
  if (!token || !token.startsWith('@')) return null;
  return {
    query: token.slice(1),
    tokenLength: token.length,
  };
}

function normalizeAuthorsList(raw: string[] | string | undefined | null): string[] {
  if (Array.isArray(raw)) {
    return raw.map((a) => String(a).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/;|,\s+(?=[A-Z])/)
      .map((a) => a.trim())
      .filter(Boolean);
  }
  return [];
}

function extractNumericYear(raw: number | string | undefined | null): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.trunc(raw);
  }
  if (typeof raw === 'string') {
    const match = raw.match(/\b(19|20)\d{2}\b/);
    if (match) return Number(match[0]);
  }
  return undefined;
}

function buildInlinePreview(
  title: string,
  authors: string[],
  year: number | undefined,
  style: CslStyleId,
  ordinalFallback: number,
): string {
  const syntheticEv: EvidenceRecord = {
    id: `ev-${ordinalFallback}`,
    title,
    url: '',
    provider: 'vault_rag',
    query: '',
    rawSnippet: '',
    extractedFacts: [],
    retrievedBy: 'library',
    retrievedAt: '',
    authors: authors.length > 0 ? authors : undefined,
    publishedDate: year ? String(year) : undefined,
  };
  if (style === 'ieee') return `[${ordinalFallback}]`;
  if (style === 'vancouver') return `(${ordinalFallback})`;
  if (style === 'nature') return `^${ordinalFallback}`;
  return `(${formatSingleInlineCitation(syntheticEv, style, ordinalFallback)})`;
}

function scoreCandidate(
  queryLower: string,
  title: string,
  authors: string[],
  year: number | undefined,
  venue: string | undefined,
  doi: string | undefined,
  isSession: boolean,
): number {
  if (!queryLower) {
    return isSession ? 100 : 50;
  }
  const titleLower = title.toLowerCase();
  const authorBlob = authors.join(' ').toLowerCase();
  const venueLower = (venue ?? '').toLowerCase();
  const doiLower = (doi ?? '').toLowerCase();
  const yearStr = year ? String(year) : '';

  const tokens = queryLower.split(/\s+/).filter(Boolean);
  let score = 0;

  for (const token of tokens) {
    let tokenScore = 0;
    if (authorBlob.startsWith(token) || authors.some((a) => a.toLowerCase().includes(token))) {
      tokenScore = Math.max(tokenScore, 42);
    }
    if (titleLower.startsWith(token)) {
      tokenScore = Math.max(tokenScore, 38);
    } else if (titleLower.includes(token)) {
      tokenScore = Math.max(tokenScore, 26);
    }
    if (yearStr && yearStr.includes(token)) {
      tokenScore = Math.max(tokenScore, 24);
    }
    if (doiLower && doiLower.includes(token)) {
      tokenScore = Math.max(tokenScore, 35);
    }
    if (venueLower && venueLower.includes(token)) {
      tokenScore = Math.max(tokenScore, 14);
    }
    if (tokenScore === 0) {
      return 0;
    }
    score += tokenScore;
  }

  return score + (isSession ? 10 : 0);
}

/**
 * Ranks session evidence and Library documents for the `@` citation picker and toolbar Cite menu.
 * Automatically deduplicates Library papers that are already linked to the current session.
 */
export function rankCiteCandidates(
  query: string,
  evidence: EvidenceRecord[],
  libraryDocuments: LibraryDocument[],
  cslStyle: CslStyleId = 'apa',
  limit = 16,
): CiteCandidate[] {
  const style = normalizeCslStyle(cslStyle, 'apa');
  const queryLower = query.trim().toLowerCase();

  const linkedVaultIds = new Set<string>();
  const linkedDois = new Set<string>();
  const scored: Array<{ candidate: CiteCandidate; score: number }> = [];

  for (let i = 0; i < evidence.length; i += 1) {
    const ev = evidence[i]!;
    if (ev.isRetracted) continue;
    if (ev.vaultDocId) linkedVaultIds.add(ev.vaultDocId);
    if (ev.doi) linkedDois.add(ev.doi.trim().toLowerCase());

    const authors = normalizeAuthorsList(ev.authors);
    const year = extractNumericYear(ev.publishedDate);
    const score = scoreCandidate(queryLower, ev.title, authors, year, ev.venue, ev.doi, true);
    if (queryLower && score <= 0) continue;

    scored.push({
      score,
      candidate: {
        key: `session:${ev.id}`,
        sourceKind: 'session',
        evidenceId: ev.id,
        docId: ev.vaultDocId,
        title: ev.title,
        authors,
        year,
        venue: ev.venue,
        doi: ev.doi,
        inlinePreview: buildInlinePreview(ev.title, authors, year, style, i + 1),
      },
    });
  }

  let libraryOrdinal = evidence.length + 1;
  for (const doc of libraryDocuments) {
    if (linkedVaultIds.has(doc.id)) continue;
    if (doc.doi && linkedDois.has(doc.doi.trim().toLowerCase())) continue;

    const authors = normalizeAuthorsList(doc.authors);
    const year = extractNumericYear(doc.year);
    const score = scoreCandidate(queryLower, doc.title, authors, year, doc.venue, doc.doi, false);
    if (queryLower && score <= 0) continue;

    scored.push({
      score,
      candidate: {
        key: `library:${doc.id}`,
        sourceKind: 'library',
        docId: doc.id,
        title: doc.title,
        authors,
        year,
        venue: doc.venue,
        doi: doc.doi,
        inlinePreview: buildInlinePreview(doc.title, authors, year, style, libraryOrdinal++),
      },
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.candidate.title.localeCompare(b.candidate.title);
  });

  return scored.slice(0, Math.max(1, limit)).map((item) => item.candidate);
}

function headingForCslStyle(style: CslStyleId): string {
  if (style === 'mla') return 'Works Cited';
  if (style === 'chicago') return 'Bibliography';
  return 'References';
}

/**
 * Builds a live formatted bibliography strictly from citations actually referenced in the draft.
 */
export function buildLiveBibliography(
  draftMarkdown: string,
  allEvidence: EvidenceRecord[],
  cslStyle: CslStyleId = 'apa',
): LiveBibliographyResult {
  const style = normalizeCslStyle(cslStyle, 'apa');
  const styleMeta = CSL_STYLES.find((s) => s.id === style) ?? CSL_STYLES[0]!;
  const headingTitle = headingForCslStyle(style);

  const citedIds = scanManuscriptCitationOrder(draftMarkdown || '');
  const evById = new Map(allEvidence.map((ev) => [ev.id, ev]));
  const citedEvidence: EvidenceRecord[] = [];
  for (const id of citedIds) {
    const ev = evById.get(id);
    if (ev && !ev.isRetracted) {
      citedEvidence.push(ev);
    }
  }

  const formatted = formatBibliography(citedEvidence, style, citedIds);
  const entries: LiveBibliographyEntry[] = formatted.map((item) => ({
    evidenceId: item.evidenceId,
    index: item.index,
    formattedText: item.formatted,
  }));

  const plainText = entries
    .map((entry) => entry.formattedText.replace(/\*([^*]+)\*/g, '$1'))
    .join('\n\n');

  const markdownSection =
    entries.length === 0
      ? ''
      : [
          `## ${headingTitle}`,
          '',
          ...entries.map((entry) => `- ${entry.formattedText}`),
        ].join('\n');

  return {
    style,
    styleLabel: styleMeta.label,
    headingTitle,
    citedCount: entries.length,
    entries,
    plainText,
    markdownSection,
  };
}

const BIBLIOGRAPHY_SECTION_RE =
  /\n{0,2}^##\s+(?:References|Works Cited|Bibliography)\s*$(?:[\s\S]*?)(?=\n^##\s+|\s*$)/im;

/**
 * Inserts or updates the bibliography section in the manuscript markdown without duplicating it.
 */
export function upsertBibliographySectionInMarkdown(
  markdown: string,
  liveBib: LiveBibliographyResult,
): string {
  if (!liveBib.markdownSection) return markdown;
  const normalized = markdown.replace(/\r\n/g, '\n').trimEnd();
  if (BIBLIOGRAPHY_SECTION_RE.test(normalized)) {
    return `${normalized.replace(BIBLIOGRAPHY_SECTION_RE, `\n\n${liveBib.markdownSection}`).trimEnd()}\n`;
  }
  if (!normalized) {
    return `${liveBib.markdownSection}\n`;
  }
  return `${normalized}\n\n${liveBib.markdownSection}\n`;
}
