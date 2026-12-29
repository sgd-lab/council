import type { CslStyleId, EvidenceRecord } from './types';
import {
  DEFAULT_CUSTOM_CSL_RULES,
  isCustomCslStyleId,
  type CustomCslParsedRules,
  type CustomCslStyleRecord,
} from './cslCustomRules';

export type { CslStyleId, CustomCslStyleRecord };

export interface CslStyleMeta {
  id: CslStyleId;
  label: string;
  shortLabel: string;
  citationMode: 'author-date' | 'numeric' | 'superscript' | 'author-page';
  description: string;
  isCustom?: boolean;
  category?: string;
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
const customStyleRegistry = new Map<string, CustomCslStyleRecord>();

export function registerCustomCslStyle(record: CustomCslStyleRecord): void {
  if (!record?.id) return;
  customStyleRegistry.set(record.id.trim().toLowerCase(), record);
}

export function registerCustomCslStyles(records: readonly CustomCslStyleRecord[]): void {
  customStyleRegistry.clear();
  for (const record of records) {
    registerCustomCslStyle(record);
  }
}

export function unregisterCustomCslStyle(id: string): void {
  customStyleRegistry.delete(id.trim().toLowerCase());
}

export function clearCustomCslStyles(): void {
  customStyleRegistry.clear();
}

export function getCustomCslStyle(id: string): CustomCslStyleRecord | undefined {
  return customStyleRegistry.get(id.trim().toLowerCase());
}

export function getAllCslStyles(): CslStyleMeta[] {
  const customMetas: CslStyleMeta[] = Array.from(customStyleRegistry.values()).map((rec) => ({
    id: rec.id as CslStyleId,
    label: rec.title,
    shortLabel: rec.shortTitle,
    citationMode: rec.citationMode,
    description: `Custom .csl (${rec.citationMode}, ${rec.rules.sortBibliography === 'alpha' ? 'alphabetical' : 'citation order'})`,
    isCustom: true,
    category: rec.category,
  }));
  return [...CSL_STYLES, ...customMetas];
}

export function getCslStyleMeta(styleId: CslStyleId): CslStyleMeta | undefined {
  const clean = styleId.trim().toLowerCase();
  const builtin = CSL_STYLES.find((s) => s.id === clean);
  if (builtin) return builtin;
  const custom = customStyleRegistry.get(clean);
  if (!custom) return undefined;
  return {
    id: custom.id as CslStyleId,
    label: custom.title,
    shortLabel: custom.shortTitle,
    citationMode: custom.citationMode,
    description: `Custom .csl (${custom.citationMode})`,
    isCustom: true,
    category: custom.category,
  };
}

function resolveCustomRules(style: CslStyleId): CustomCslParsedRules | null {
  if (!isCustomCslStyleId(style)) return null;
  return customStyleRegistry.get(style.trim().toLowerCase())?.rules ?? DEFAULT_CUSTOM_CSL_RULES;
}

export function isCslStyleId(value: unknown): value is CslStyleId {
  if (typeof value !== 'string') return false;
  const clean = value.trim().toLowerCase();
  return CSL_STYLE_SET.has(clean) || isCustomCslStyleId(clean);
}

export function normalizeCslStyle(value: unknown, fallback: CslStyleId = 'apa'): CslStyleId {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase();
    if (CSL_STYLE_SET.has(clean)) return clean as CslStyleId;
    if (isCustomCslStyleId(clean)) return clean as CslStyleId;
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
    default: {
      const rules = resolveCustomRules(style);
      if (rules) {
        if (rules.citationMode === 'numeric' || rules.citationMode === 'superscript') {
          return String(refNum);
        }
        const auth =
          authors.length === 1
            ? first
            : authors.length === 2 && rules.etAlMin > 2
              ? `${first} ${rules.andText} ${second}`
              : authors.length >= rules.etAlMin
                ? `${authors.slice(0, Math.max(1, rules.etAlUseFirst)).map((a) => a.family).join(', ')} et al.`
                : `${authors.slice(0, -1).map((a) => a.family).join(', ')} ${rules.andText} ${authors[authors.length - 1]!.family}`;
        if (rules.citationMode === 'author-page') {
          return ev.vaultPageNumber ? `${auth} ${ev.vaultPageNumber}` : auth;
        }
        return `${auth}${rules.authorYearDelimiter}${year}`;
      }
      const auth =
        authors.length === 1
          ? first
          : authors.length === 2
            ? `${first} & ${second}`
            : `${first} et al.`;
      return `${auth}, ${year}`;
    }
  }
}

export function formatCitationGroup(
  evList: Array<{ ev: EvidenceRecord; refNum: number }>,
  style: CslStyleId,
): string {
  if (evList.length === 0) return '';
  const customRules = resolveCustomRules(style);
  if (customRules) {
    if (customRules.citationMode === 'superscript') {
      const nums = evList.map((item) => item.refNum);
      return `^${nums.join(',')}`;
    }
    const parts = evList.map((item) => formatSingleInlineCitation(item.ev, style, item.refNum));
    return `${customRules.inlinePrefix}${parts.join(customRules.inlineDelimiter)}${customRules.inlineSuffix}`;
  }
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

const INLINE_EV_GROUP_RE = /\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]/g;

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
  const evMap = new Map<string, EvidenceRecord>();
  for (let i = 0; i < activeEvidence.length; i += 1) {
    evMap.set(activeEvidence[i].id, activeEvidence[i]);
  }
  const citedOrder: string[] = [];
  const referenceNumbers: Record<string, number> = {};
  let nextRefNum = 1;

  const assignNumber = (evId: string): number => {
    let num = referenceNumbers[evId];
    if (num === undefined) {
      citedOrder.push(evId);
      num = nextRefNum;
      nextRefNum += 1;
      referenceNumbers[evId] = num;
    }
    return num;
  };

  // Memoize author-date / author-page inline labels per ev.id so repeated citations
  // across large manuscripts avoid re-parsing author names and corporate regexes.
  const customRules = resolveCustomRules(style);
  const isNumericStyle =
    style === 'ieee' ||
    style === 'vancouver' ||
    style === 'nature' ||
    customRules?.citationMode === 'numeric' ||
    customRules?.citationMode === 'superscript';
  const inlineLabelCache = isNumericStyle ? null : new Map<string, string>();
  const singleWrappedCache = isNumericStyle ? null : new Map<string, string>();

  const wrapNumericList = (nums: number[]): string => {
    if (customRules) {
      if (customRules.citationMode === 'superscript') return `^${nums.join(',')}`;
      return `${customRules.inlinePrefix}${nums.join(customRules.inlineDelimiter)}${customRules.inlineSuffix}`;
    }
    if (style === 'ieee') return `[${nums.join(', ')}]`;
    if (style === 'vancouver') return `(${nums.join(', ')})`;
    return `^${nums.join(',')}`;
  };

  const wrapAuthorParts = (parts: string[]): string => {
    if (customRules) {
      return `${customRules.inlinePrefix}${parts.join(customRules.inlineDelimiter)}${customRules.inlineSuffix}`;
    }
    return `(${parts.join('; ')})`;
  };

  const replaceCitations = (segment: string): string => {
    if (segment.indexOf('[ev-') === -1) return segment;
    INLINE_EV_GROUP_RE.lastIndex = 0;
    return segment.replace(INLINE_EV_GROUP_RE, (full, group: string) => {
      // Single-citation fast path: no comma splitting or array allocations
      if (group.indexOf(',') === -1) {
        const id = group;
        const ev = evMap.get(id);
        if (!ev) return full;
        const refNum = assignNumber(id);
        if (isNumericStyle) {
          return wrapNumericList([refNum]);
        }
        let wrapped = singleWrappedCache!.get(id);
        if (wrapped === undefined) {
          let label = inlineLabelCache!.get(id);
          if (label === undefined) {
            label = formatSingleInlineCitation(ev, style, refNum);
            inlineLabelCache!.set(id, label);
          }
          wrapped = wrapAuthorParts([label]);
          singleWrappedCache!.set(id, wrapped);
        }
        return wrapped;
      }

      const ids = group.split(',');
      if (isNumericStyle) {
        const nums: number[] = [];
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i].trim();
          if (!id || !evMap.has(id)) continue;
          nums.push(assignNumber(id));
        }
        if (nums.length === 0) return full;
        return wrapNumericList(nums);
      }

      const parts: string[] = [];
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i].trim();
        if (!id) continue;
        const ev = evMap.get(id);
        if (!ev) continue;
        const refNum = assignNumber(id);
        let label = inlineLabelCache!.get(id);
        if (label === undefined) {
          label = formatSingleInlineCitation(ev, style, refNum);
          inlineLabelCache!.set(id, label);
        }
        parts.push(label);
      }
      if (parts.length === 0) return full;
      return wrapAuthorParts(parts);
    });
  };

  const normalizedMd = markdown.indexOf('\r') !== -1 ? markdown.replace(/\r\n/g, '\n') : markdown;
  let formattedMarkdown: string;

  // Fast path: when there are no fenced code blocks, replace in one pass without splitting all lines
  if (normalizedMd.indexOf('```') === -1) {
    formattedMarkdown = replaceCitations(normalizedMd);
  } else {
    const lines = normalizedMd.split('\n');
    let inFence = false;
    const outLines = new Array<string>(lines.length);

    for (let li = 0; li < lines.length; li += 1) {
      const line = lines[li];
      const trimmed = line.trim();
      if (trimmed.startsWith('```')) {
        inFence = !inFence;
        outLines[li] = line;
        continue;
      }
      outLines[li] = inFence ? line : replaceCitations(line);
    }
    formattedMarkdown = outLines.join('\n');
  }

  // Assign numbers for any uncited active evidence in O(1) per entry
  for (let i = 0; i < activeEvidence.length; i += 1) {
    const id = activeEvidence[i].id;
    if (referenceNumbers[id] === undefined) {
      referenceNumbers[id] = nextRefNum;
      nextRefNum += 1;
    }
  }

  return {
    markdown: formattedMarkdown,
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

function formatReferenceEntryWithParsed(
  ev: EvidenceRecord,
  style: CslStyleId,
  index: number,
  authors: ParsedAuthorName[],
  year: string,
): string {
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
    default: {
      const rules = resolveCustomRules(style) ?? DEFAULT_CUSTOM_CSL_RULES;
      const auth =
        rules.andText === '&' ? formatAuthorsApa(authors) : formatAuthorsHarvard(authors);
      const formattedTitle =
        rules.titleQuotes === 'double'
          ? `"${title}."`
          : rules.titleQuotes === 'single'
            ? `'${title}'.`
            : `${title}.`;
      const venuePart = venue ? (rules.journalItalic ? ` *${venue}*.` : ` ${venue}.`) : '';
      const locPart = locator ? ` ${locator}` : '';
      const prefix =
        rules.citationMode === 'numeric'
          ? `${rules.inlinePrefix}${index}${rules.inlineSuffix} `
          : rules.citationMode === 'superscript'
            ? `${index}. `
            : '';
      if (rules.yearPosition === 'end') {
        return `${prefix}${auth}. ${formattedTitle}${venuePart} (${year}).${locPart}`.replace(/\s+/g, ' ').trim();
      }
      return `${prefix}${auth} (${year}). ${formattedTitle}${venuePart}${locPart}`.replace(/\s+/g, ' ').trim();
    }
  }
}

export function formatReferenceEntry(
  ev: EvidenceRecord,
  style: CslStyleId,
  index = 1,
): string {
  return formatReferenceEntryWithParsed(ev, style, index, getParsedAuthors(ev), extractYear(ev));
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
  const customRules = resolveCustomRules(style);
  const isNumericOrder = customRules
    ? customRules.sortBibliography === 'citation-order'
    : style === 'ieee' || style === 'nature' || style === 'vancouver';

  // Precompute parsed authors, year, and sort fields ONCE per item (avoids O(E log E) re-parsing)
  const decorated = active.map((ev) => {
    const authors = getParsedAuthors(ev);
    const year = extractYear(ev);
    const familyLower = authors[0].family.toLowerCase();
    const titleLower = ev.title.toLowerCase();
    return { ev, authors, year, familyLower, titleLower };
  });

  if (isNumericOrder) {
    const orderMap = new Map<string, number>();
    (citedOrder ?? []).forEach((id, idx) => orderMap.set(id, idx));
    decorated.sort((a, b) => {
      const ia = orderMap.has(a.ev.id) ? orderMap.get(a.ev.id)! : Number.MAX_SAFE_INTEGER;
      const ib = orderMap.has(b.ev.id) ? orderMap.get(b.ev.id)! : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return 0;
    });
  } else {
    decorated.sort((a, b) => {
      if (a.familyLower !== b.familyLower) return a.familyLower.localeCompare(b.familyLower);
      if (a.year !== b.year) return a.year.localeCompare(b.year);
      return a.titleLower.localeCompare(b.titleLower);
    });
  }

  return decorated.map((item, idx) => ({
    evidenceId: item.ev.id,
    index: idx + 1,
    formatted: formatReferenceEntryWithParsed(item.ev, style, idx + 1, item.authors, item.year),
    sortKey: `${item.familyLower}_${item.year}_${item.titleLower}`,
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
  const customRules = resolveCustomRules(style);
  const heading =
    customRules?.bibliographyHeading ?? (style === 'mla' ? 'Works Cited' : 'References');
  const isNumberedList = customRules
    ? customRules.citationMode === 'numeric' || customRules.citationMode === 'superscript'
    : style === 'ieee' || style === 'nature' || style === 'vancouver';
  const refLines = bibliography.map((item) => (isNumberedList ? item.formatted : `- ${item.formatted}`));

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
