import type { CslStyleId, EvidenceRecord } from './types';

export type { CslStyleId };

export interface CslStyleMeta {
  id: CslStyleId;
  label: string;
  shortLabel: string;
  citationMode: 'author-date' | 'numeric' | 'superscript' | 'author-page';
  description: string;
}

export const CSL_STYLES: readonly CslStyleMeta[] = [
  {
    id: 'apa',
    label: 'APA 7th Edition',
    shortLabel: 'APA 7',
    citationMode: 'author-date',
    description: 'Author-date (Smith & Lee, 2026) with alphabetical reference list',
  },
  {
    id: 'ieee',
    label: 'IEEE',
    shortLabel: 'IEEE',
    citationMode: 'numeric',
    description: 'Bracketed sequential numbers [1] ordered by first citation',
  },
  {
    id: 'nature',
    label: 'Nature',
    shortLabel: 'Nature',
    citationMode: 'superscript',
    description: 'Superscript sequential numbers ^1 ordered by first citation',
  },
  {
    id: 'chicago',
    label: 'Chicago 17th (Author-Date)',
    shortLabel: 'Chicago',
    citationMode: 'author-date',
    description: 'Author-date (Smith 2026) with full author names in bibliography',
  },
  {
    id: 'mla',
    label: 'MLA 9th Edition',
    shortLabel: 'MLA 9',
    citationMode: 'author-page',
    description: 'Author-page (Smith) with Works Cited alphabetical list',
  },
  {
    id: 'vancouver',
    label: 'Vancouver (ICMJE)',
    shortLabel: 'Vancouver',
    citationMode: 'numeric',
    description: 'Parenthetical sequential numbers (1) for biomedical manuscripts',
  },
  {
    id: 'harvard',
    label: 'Harvard',
    shortLabel: 'Harvard',
    citationMode: 'author-date',
    description: 'Author-date (Smith and Lee, 2026) with single-quoted titles',
  },
] as const;

const CSL_STYLE_SET = new Set<string>(CSL_STYLES.map((s) => s.id));

export function isCslStyleId(value: unknown): value is CslStyleId {
  return typeof value === 'string' && CSL_STYLE_SET.has(value.trim().toLowerCase());
}

export function normalizeCslStyle(value: unknown, fallback: CslStyleId = 'apa'): CslStyleId {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase();
    if (CSL_STYLE_SET.has(clean)) return clean as CslStyleId;
  }
  return fallback;
}

export interface ParsedAuthorName {
  family: string;
  given: string;
  initials: string;
  initialsNoDots: string;
  isCorporate: boolean;
}

export type ScholarlyEntryType =
  | 'article'
  | 'inproceedings'
  | 'book'
  | 'techreport'
  | 'misc';

export function classifyScholarlyEntryType(ev: EvidenceRecord): ScholarlyEntryType {
  const venue = (ev.venue || '').toLowerCase();
  const title = (ev.title || '').toLowerCase();
  const url = (ev.url || '').toLowerCase();

  if (
    /\b(proceedings|conference|symposium|workshop|neurips|icml|iclr|cvpr|acl|emnlp|aaai|chi\b|sigcomm|sigmod|sosp|osdi|kdd|www\b|icse|ieee\s+symp)\b/i.test(
      venue,
    )
  ) {
    return 'inproceedings';
  }
  if (
    /\b(press|publishers?|springer\s+book|cambridge\s+university\s+press|oxford\s+university\s+press|mit\s+press|o'reilly|wiley\s+book|monograph|handbook|textbook)\b/i.test(
      venue,
    ) ||
    /\bisbn\b/i.test(venue)
  ) {
    return 'book';
  }
  if (
    /\b(technical\s+report|working\s+paper|white\s*paper|policy\s+brief|research\s+report|staff\s+report|nber|iea|ferc|nrc|doe|epa|who|imf|world\s+bank|oecd|rand|nist|gao|congressional)\b/i.test(
      `${venue} ${title} ${url}`,
    ) ||
    ev.arxivId
  ) {
    return 'techreport';
  }
  if (
    ev.venue &&
    (ev.doi ||
      ev.provider === 'openalex' ||
      ev.provider === 'pubmed' ||
      ev.provider === 'crossref')
  ) {
    return 'article';
  }
  return 'misc';
}

export function extractDomainLabel(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    const parts = host.split('.');
    const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    return core ? core.charAt(0).toUpperCase() + core.slice(1) : 'Source';
  } catch {
    return 'Source';
  }
}

export function extractYear(ev: EvidenceRecord): string {
  if (ev.publicationYear && ev.publicationYear >= 1900 && ev.publicationYear <= 2100) {
    return String(ev.publicationYear);
  }
  const dateMatch = ev.publishedDate?.match(/\b(19|20)\d{2}\b/);
  if (dateMatch) return dateMatch[0];
  const retrievedMatch = ev.retrievedAt?.match(/\b(19|20)\d{2}\b/);
  return retrievedMatch ? retrievedMatch[0] : 'n.d.';
}

export function parseAuthorName(raw: string): ParsedAuthorName {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return { family: 'Unknown', given: '', initials: '', initialsNoDots: '', isCorporate: true };
  }

  // Corporate / institutional author heuristic
  if (
    /\b(agency|institute|organization|commission|department|ministry|university|laboratory|council|bank|foundation|association|committee|inc\.|corp\.|llc|ltd)\b/i.test(
      cleaned,
    ) &&
    !cleaned.includes(',')
  ) {
    return { family: cleaned, given: '', initials: '', initialsNoDots: '', isCorporate: true };
  }

  let family = '';
  let given = '';

  if (cleaned.includes(',')) {
    const [lastPart, ...rest] = cleaned.split(',');
    family = lastPart.trim();
    given = rest.join(' ').trim();
  } else {
    const tokens = cleaned.split(/\s+/);
    if (tokens.length === 1) {
      return { family: tokens[0], given: '', initials: '', initialsNoDots: '', isCorporate: true };
    }
    family = tokens[tokens.length - 1];
    given = tokens.slice(0, -1).join(' ');
  }

  const givenTokens = given
    .split(/[\s.-]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const initials = givenTokens.map((t) => `${t[0].toUpperCase()}.`).join(' ');
  const initialsNoDots = givenTokens.map((t) => t[0].toUpperCase()).join('');

  return {
    family: family || cleaned,
    given,
    initials,
    initialsNoDots,
    isCorporate: false,
  };
}

function getParsedAuthors(ev: EvidenceRecord): ParsedAuthorName[] {
  if (ev.authors && ev.authors.length > 0) {
    return ev.authors
      .map((a) => a.trim())
      .filter(Boolean)
      .map(parseAuthorName);
  }
  const fallback = extractDomainLabel(ev.url);
  return [{ family: fallback, given: '', initials: '', initialsNoDots: '', isCorporate: true }];
}

export function formatSingleInlineCitation(
  ev: EvidenceRecord,
  style: CslStyleId,
  refNum: number,
): string {
  const authors = getParsedAuthors(ev);
  const year = extractYear(ev);
  const first = authors[0].family;
  const second = authors[1]?.family;

  switch (style) {
    case 'ieee':
      return String(refNum);
    case 'vancouver':
      return String(refNum);
    case 'nature':
      return String(refNum);
    case 'apa': {
      const auth =
        authors.length === 1
          ? first
          : authors.length === 2
            ? `${first} & ${second}`
            : `${first} et al.`;
      return `${auth}, ${year}`;
    }
    case 'harvard': {
      const auth =
        authors.length === 1
          ? first
          : authors.length === 2
            ? `${first} and ${second}`
            : `${first} et al.`;
      return `${auth}, ${year}`;
    }
    case 'chicago': {
      const auth =
        authors.length === 1
          ? first
          : authors.length === 2
            ? `${first} and ${second}`
            : `${first} et al.`;
      return `${auth} ${year}`;
    }
    case 'mla': {
      const auth =
        authors.length === 1
          ? first
          : authors.length === 2
            ? `${first} and ${second}`
            : `${first} et al.`;
      return ev.vaultPageNumber ? `${auth} ${ev.vaultPageNumber}` : auth;
    }
  }
}

export function formatCitationGroup(
  evList: Array<{ ev: EvidenceRecord; refNum: number }>,
  style: CslStyleId,
): string {
  if (evList.length === 0) return '';
  if (style === 'ieee') {
    const nums = evList.map((item) => item.refNum);
    return `[${nums.join(', ')}]`;
  }
  if (style === 'vancouver') {
    const nums = evList.map((item) => item.refNum);
    return `(${nums.join(', ')})`;
  }
  if (style === 'nature') {
    const nums = evList.map((item) => item.refNum);
    return `^${nums.join(',')}`;
  }
  const parts = evList.map((item) => formatSingleInlineCitation(item.ev, style, item.refNum));
  return `(${parts.join('; ')})`;
}

export interface FormattedMarkdownCitationsResult {
  markdown: string;
  citedOrder: string[];
  referenceNumbers: Record<string, number>;
}

/**
 * Replaces `[ev-N]` and `[ev-N, ev-M]` inline citations in Markdown with
 * style-compliant inline citations for the selected CSL style.
 * Skips fenced code blocks so visual specs and code snippets are untouched.
 */
export function formatInlineCitationsInMarkdown(
  markdown: string,
  evidence: EvidenceRecord[],
  style: CslStyleId,
): FormattedMarkdownCitationsResult {
  const activeEvidence = evidence.filter((e) => !e.isRetracted);
  const evMap = new Map(activeEvidence.map((e) => [e.id, e]));
  const citedOrder: string[] = [];
  const referenceNumbers: Record<string, number> = {};

  const assignNumber = (evId: string): number => {
    if (referenceNumbers[evId] === undefined) {
      citedOrder.push(evId);
      referenceNumbers[evId] = citedOrder.length;
    }
    return referenceNumbers[evId];
  };

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  const outLines = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;

    return line.replace(/\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]/g, (full, group: string) => {
      const ids = group
        .split(/\s*,\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      const resolved: Array<{ ev: EvidenceRecord; refNum: number }> = [];
      for (const id of ids) {
        const ev = evMap.get(id);
        if (!ev) continue;
        resolved.push({ ev, refNum: assignNumber(id) });
      }
      if (resolved.length === 0) return full;
      return formatCitationGroup(resolved, style);
    });
  });

  // Assign numbers for any uncited active evidence so full bibliography is numbered cleanly
  for (const ev of activeEvidence) {
    if (referenceNumbers[ev.id] === undefined) {
      referenceNumbers[ev.id] = Object.keys(referenceNumbers).length + 1;
    }
  }

  return {
    markdown: outLines.join('\n'),
    citedOrder,
    referenceNumbers,
  };
}

function formatAuthorsApa(authors: ParsedAuthorName[]): string {
  const fmt = (a: ParsedAuthorName) =>
    a.isCorporate || !a.initials ? a.family : `${a.family}, ${a.initials}`;
  if (authors.length === 1) return fmt(authors[0]);
  if (authors.length <= 20) {
    return `${authors.slice(0, -1).map(fmt).join(', ')}, & ${fmt(authors[authors.length - 1])}`;
  }
  return `${authors.slice(0, 19).map(fmt).join(', ')}, ... ${fmt(authors[authors.length - 1])}`;
}

function formatAuthorsIeee(authors: ParsedAuthorName[]): string {
  const fmt = (a: ParsedAuthorName) =>
    a.isCorporate || !a.initials ? a.family : `${a.initials} ${a.family}`;
  if (authors.length === 1) return fmt(authors[0]);
  if (authors.length === 2) return `${fmt(authors[0])} and ${fmt(authors[1])}`;
  if (authors.length <= 6) {
    return `${authors.slice(0, -1).map(fmt).join(', ')}, and ${fmt(authors[authors.length - 1])}`;
  }
  return `${fmt(authors[0])} et al.`;
}

function formatAuthorsNature(authors: ParsedAuthorName[]): string {
  const fmt = (a: ParsedAuthorName) =>
    a.isCorporate || !a.initials ? a.family : `${a.family}, ${a.initials}`;
  if (authors.length === 1) return fmt(authors[0]);
  if (authors.length <= 5) {
    return `${authors.slice(0, -1).map(fmt).join(', ')} & ${fmt(authors[authors.length - 1])}`;
  }
  return `${fmt(authors[0])} et al.`;
}

function formatAuthorsChicago(authors: ParsedAuthorName[]): string {
  const fmtFirst = (a: ParsedAuthorName) =>
    a.isCorporate || !a.given ? a.family : `${a.family}, ${a.given}`;
  const fmtRest = (a: ParsedAuthorName) =>
    a.isCorporate || !a.given ? a.family : `${a.given} ${a.family}`;
  if (authors.length === 1) return fmtFirst(authors[0]);
  if (authors.length === 2) return `${fmtFirst(authors[0])}, and ${fmtRest(authors[1])}`;
  if (authors.length <= 10) {
    return `${fmtFirst(authors[0])}, ${authors.slice(1, -1).map(fmtRest).join(', ')}, and ${fmtRest(authors[authors.length - 1])}`;
  }
  return `${fmtFirst(authors[0])}, ${authors.slice(1, 7).map(fmtRest).join(', ')}, et al.`;
}

function formatAuthorsMla(authors: ParsedAuthorName[]): string {
  const fmtFirst = (a: ParsedAuthorName) =>
    a.isCorporate || !a.given ? a.family : `${a.family}, ${a.given}`;
  const fmtRest = (a: ParsedAuthorName) =>
    a.isCorporate || !a.given ? a.family : `${a.given} ${a.family}`;
  if (authors.length === 1) return fmtFirst(authors[0]);
  if (authors.length === 2) return `${fmtFirst(authors[0])}, and ${fmtRest(authors[1])}`;
  return `${fmtFirst(authors[0])}, et al.`;
}

function formatAuthorsVancouver(authors: ParsedAuthorName[]): string {
  const fmt = (a: ParsedAuthorName) =>
    a.isCorporate || !a.initialsNoDots ? a.family : `${a.family} ${a.initialsNoDots}`;
  if (authors.length <= 6) {
    return authors.map(fmt).join(', ');
  }
  return `${authors.slice(0, 6).map(fmt).join(', ')}, et al.`;
}

function formatAuthorsHarvard(authors: ParsedAuthorName[]): string {
  const fmt = (a: ParsedAuthorName) =>
    a.isCorporate || !a.initials ? a.family : `${a.family}, ${a.initials}`;
  if (authors.length === 1) return fmt(authors[0]);
  if (authors.length === 2) return `${fmt(authors[0])} and ${fmt(authors[1])}`;
  return `${authors.slice(0, -1).map(fmt).join(', ')} and ${fmt(authors[authors.length - 1])}`;
}

function formatLocatorUrl(ev: EvidenceRecord): string {
  if (ev.doi) return `https://doi.org/${ev.doi.trim()}`;
  if (ev.url && /^https?:\/\//i.test(ev.url)) return ev.url.trim();
  return '';
}

export function formatReferenceEntry(
  ev: EvidenceRecord,
  style: CslStyleId,
  index = 1,
): string {
  const authors = getParsedAuthors(ev);
  const year = extractYear(ev);
  const title = ev.title.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const venue = ev.venue?.trim();
  const locator = formatLocatorUrl(ev);

  switch (style) {
    case 'apa': {
      const auth = formatAuthorsApa(authors);
      const venuePart = venue ? ` *${venue}*.` : '';
      const locPart = locator ? ` ${locator}` : '';
      return `${auth} (${year}). ${title}.${venuePart}${locPart}`.trim();
    }
    case 'ieee': {
      const auth = formatAuthorsIeee(authors);
      const venuePart = venue ? ` *${venue}*,` : '';
      const doiPart = ev.doi
        ? `, doi: ${ev.doi.trim()}.`
        : locator
          ? `. [Online]. Available: ${locator}`
          : '.';
      return `[${index}] ${auth}, "${title},"${venuePart} ${year}${doiPart}`.replace(/\s+/g, ' ').trim();
    }
    case 'nature': {
      const auth = formatAuthorsNature(authors);
      const venuePart = venue ? ` *${venue}*` : '';
      const locPart = locator ? ` ${locator}` : '';
      return `${index}. ${auth} ${title}.${venuePart} (${year}).${locPart}`.replace(/\s+/g, ' ').trim();
    }
    case 'chicago': {
      const auth = formatAuthorsChicago(authors);
      const venuePart = venue ? ` *${venue}*.` : '';
      const locPart = locator ? ` ${locator}.` : '';
      return `${auth}. ${year}. "${title}."${venuePart}${locPart}`.replace(/\s+/g, ' ').trim();
    }
    case 'mla': {
      const auth = formatAuthorsMla(authors);
      const venuePart = venue ? ` *${venue}*,` : '';
      const locPart = locator ? `, ${locator}.` : '.';
      return `${auth}. "${title}."${venuePart} ${year}${locPart}`.replace(/\s+/g, ' ').trim();
    }
    case 'vancouver': {
      const auth = formatAuthorsVancouver(authors);
      const venuePart = venue ? ` ${venue}.` : '';
      const doiPart = ev.doi ? ` doi:${ev.doi.trim()}.` : locator ? ` Available from: ${locator}` : '';
      return `${index}. ${auth}. ${title}.${venuePart} ${year}.${doiPart}`.replace(/\s+/g, ' ').trim();
    }
    case 'harvard': {
      const auth = formatAuthorsHarvard(authors);
      const venuePart = venue ? `, *${venue}*` : '';
      const locPart = ev.doi
        ? `. doi:${ev.doi.trim()}.`
        : locator
          ? `. Available at: ${locator}.`
          : '.';
      return `${auth} (${year}) '${title}'${venuePart}${locPart}`.replace(/\s+/g, ' ').trim();
    }
  }
}

export interface FormattedBibliographyItem {
  evidenceId: string;
  index: number;
  formatted: string;
  sortKey: string;
}

export function formatBibliography(
  evidence: EvidenceRecord[],
  style: CslStyleId,
  citedOrder?: string[],
): FormattedBibliographyItem[] {
  const active = evidence.filter((e) => !e.isRetracted);
  const isNumericOrder = style === 'ieee' || style === 'nature' || style === 'vancouver';

  let ordered: EvidenceRecord[];
  if (isNumericOrder) {
    const orderMap = new Map<string, number>();
    (citedOrder ?? []).forEach((id, idx) => orderMap.set(id, idx));
    ordered = [...active].sort((a, b) => {
      const ia = orderMap.has(a.id) ? orderMap.get(a.id)! : Number.MAX_SAFE_INTEGER;
      const ib = orderMap.has(b.id) ? orderMap.get(b.id)! : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return 0;
    });
  } else {
    ordered = [...active].sort((a, b) => {
      const authA = getParsedAuthors(a)[0].family.toLowerCase();
      const authB = getParsedAuthors(b)[0].family.toLowerCase();
      if (authA !== authB) return authA.localeCompare(authB);
      const yrA = extractYear(a);
      const yrB = extractYear(b);
      if (yrA !== yrB) return yrA.localeCompare(yrB);
      return a.title.toLowerCase().localeCompare(b.title.toLowerCase());
    });
  }

  return ordered.map((ev, idx) => ({
    evidenceId: ev.id,
    index: idx + 1,
    formatted: formatReferenceEntry(ev, style, idx + 1),
    sortKey: `${getParsedAuthors(ev)[0].family.toLowerCase()}_${extractYear(ev)}_${ev.title.toLowerCase()}`,
  }));
}

/**
 * Formats an entire Markdown report with CSL inline citations and appends a
 * sorted Reference section (replacing any existing Grounded Reference Ledger).
 */
export function formatReportMarkdownWithCsl(
  markdown: string,
  evidence: EvidenceRecord[],
  style: CslStyleId,
): { markdown: string; bibliography: FormattedBibliographyItem[]; citedOrder: string[] } {
  // Strip trailing Grounded Reference Ledger if present so we don't duplicate references
  const stripped = markdown.replace(/\n##\s+Grounded Reference Ledger[\s\S]*$/i, '').trimEnd();
  const { markdown: withInline, citedOrder } = formatInlineCitationsInMarkdown(
    stripped,
    evidence,
    style,
  );
  const bibliography = formatBibliography(evidence, style, citedOrder);
  const heading = style === 'mla' ? 'Works Cited' : 'References';
  const refLines = bibliography.map((item) =>
    style === 'ieee' || style === 'nature' || style === 'vancouver'
      ? item.formatted
      : `- ${item.formatted}`,
  );

  const combined =
    refLines.length > 0
      ? `${withInline}\n\n## ${heading}\n\n${refLines.join('\n')}\n`
      : `${withInline}\n`;

  return { markdown: combined, bibliography, citedOrder };
}

function mapEntryTypeToRis(entryType: ScholarlyEntryType): string {
  switch (entryType) {
    case 'article':
      return 'JOUR';
    case 'inproceedings':
      return 'CONF';
    case 'book':
      return 'BOOK';
    case 'techreport':
      return 'RPRT';
    case 'misc':
      return 'ELEC';
  }
}

/**
 * Standard RIS exporter compatible with Zotero, EndNote, and Mendeley.
 */
export function exportEvidenceToRIS(evidence: EvidenceRecord[]): string {
  const records: string[] = [];

  for (const ev of evidence) {
    if (ev.isRetracted) continue;
    const entryType = classifyScholarlyEntryType(ev);
    const lines: string[] = [];
    lines.push(`TY  - ${mapEntryTypeToRis(entryType)}`);
    lines.push(`ID  - ${ev.id}`);
    lines.push(`TI  - ${ev.title.replace(/\r?\n/g, ' ').trim()}`);

    const authors = getParsedAuthors(ev);
    for (const auth of authors) {
      const risAuthor =
        auth.isCorporate || !auth.given ? auth.family : `${auth.family}, ${auth.given}`;
      lines.push(`AU  - ${risAuthor}`);
    }

    const year = extractYear(ev);
    if (/^\d{4}$/.test(year)) {
      lines.push(`PY  - ${year}`);
    }
    if (ev.venue) {
      lines.push(`${entryType === 'article' ? 'JO' : 'T2'}  - ${ev.venue.replace(/\r?\n/g, ' ').trim()}`);
    }
    if (ev.doi) {
      lines.push(`DO  - ${ev.doi.trim()}`);
    }
    if (ev.url && /^https?:\/\//i.test(ev.url)) {
      lines.push(`UR  - ${ev.url.trim()}`);
    }
    if (ev.rawSnippet) {
      lines.push(`AB  - ${ev.rawSnippet.replace(/\r?\n/g, ' ').trim().slice(0, 800)}`);
    }
    const notes: string[] = [];
    if (ev.arxivId) notes.push(`arXiv:${ev.arxivId.trim()}`);
    if (ev.pmid) notes.push(`PMID:${ev.pmid.trim()}`);
    if (notes.length > 0) {
      lines.push(`N1  - ${notes.join('; ')}`);
    }
    lines.push('ER  - ');
    records.push(lines.join('\r\n'));
  }

  return records.length > 0 ? `${records.join('\r\n\r\n')}\r\n` : '';
}

export interface CslJsonAuthor {
  family?: string;
  given?: string;
  literal?: string;
}

export interface CslJsonItem {
  id: string;
  type: 'article-journal' | 'paper-conference' | 'book' | 'report' | 'webpage';
  title: string;
  author?: CslJsonAuthor[];
  issued?: { 'date-parts': [[number]] };
  'container-title'?: string;
  DOI?: string;
  URL?: string;
  abstract?: string;
  PMID?: string;
  note?: string;
}

function mapEntryTypeToCslJson(entryType: ScholarlyEntryType): CslJsonItem['type'] {
  switch (entryType) {
    case 'article':
      return 'article-journal';
    case 'inproceedings':
      return 'paper-conference';
    case 'book':
      return 'book';
    case 'techreport':
      return 'report';
    case 'misc':
      return 'webpage';
  }
}

/**
 * Standard CSL-JSON v1.0 exporter compatible with Pandoc, Typst, Zotero, and Citeproc.
 */
export function exportEvidenceToCslJson(evidence: EvidenceRecord[]): CslJsonItem[] {
  const items: CslJsonItem[] = [];

  for (const ev of evidence) {
    if (ev.isRetracted) continue;
    const entryType = classifyScholarlyEntryType(ev);
    const authors = getParsedAuthors(ev).map<CslJsonAuthor>((a) =>
      a.isCorporate || !a.given ? { literal: a.family } : { family: a.family, given: a.given },
    );
    const yearStr = extractYear(ev);
    const yearNum = /^\d{4}$/.test(yearStr) ? Number(yearStr) : null;

    const item: CslJsonItem = {
      id: ev.id,
      type: mapEntryTypeToCslJson(entryType),
      title: ev.title.replace(/\s+/g, ' ').trim(),
      author: authors,
    };

    if (yearNum !== null) {
      item.issued = { 'date-parts': [[yearNum]] };
    }
    if (ev.venue) {
      item['container-title'] = ev.venue.trim();
    }
    if (ev.doi) {
      item.DOI = ev.doi.trim();
    }
    if (ev.url && /^https?:\/\//i.test(ev.url)) {
      item.URL = ev.url.trim();
    }
    if (ev.rawSnippet) {
      item.abstract = ev.rawSnippet.replace(/\s+/g, ' ').trim().slice(0, 800);
    }
    if (ev.pmid) {
      item.PMID = ev.pmid.trim();
    }
    if (ev.arxivId) {
      item.note = `arXiv:${ev.arxivId.trim()}`;
    }

    items.push(item);
  }

  return items;
}

export function serializeEvidenceToCslJson(evidence: EvidenceRecord[]): string {
  return `${JSON.stringify(exportEvidenceToCslJson(evidence), null, 2)}\n`;
}
