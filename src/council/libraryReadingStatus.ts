import type { LibraryReadingStatus } from './types';

export interface ReadingStatusOption {
  readonly id: LibraryReadingStatus;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly priority: number;
  /** Subtle semantic indicator dot color token (avoiding static pill boxes). */
  readonly dotClassName: string;
  /** Subtle semantic text color token for active/emphasis states. */
  readonly textClassName: string;
}

export const LIBRARY_READING_STATUSES: ReadonlyArray<ReadingStatusOption> = [
  {
    id: 'to_read',
    label: 'To read',
    shortLabel: 'To read',
    description: 'Queued in your reading list.',
    priority: 1,
    dotClassName: 'bg-ink-muted/60',
    textClassName: 'text-ink-muted',
  },
  {
    id: 'reading',
    label: 'Reading',
    shortLabel: 'Reading',
    description: 'Currently annotating or reviewing.',
    priority: 2,
    dotClassName: 'bg-accent',
    textClassName: 'text-accent',
  },
  {
    id: 'read',
    label: 'Read',
    shortLabel: 'Read',
    description: 'Finished reading and reviewed.',
    priority: 3,
    dotClassName: 'bg-signal-done',
    textClassName: 'text-signal-done',
  },
  {
    id: 'key_paper',
    label: 'Key paper',
    shortLabel: 'Key paper',
    description: 'Core anchor reference for your manuscript.',
    priority: 4,
    dotClassName: 'bg-signal-warn',
    textClassName: 'text-signal-warn',
  },
];

const STATUS_SET = new Set<string>(LIBRARY_READING_STATUSES.map((s) => s.id));
const STATUS_MAP = new Map<LibraryReadingStatus, ReadingStatusOption>(
  LIBRARY_READING_STATUSES.map((s) => [s.id, s]),
);

export function normalizeReadingStatus(raw: unknown): LibraryReadingStatus {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (STATUS_SET.has(cleaned)) {
      return cleaned as LibraryReadingStatus;
    }
  }
  return 'to_read';
}

export function getReadingStatusMeta(status?: LibraryReadingStatus | string | null): ReadingStatusOption {
  const normalized = normalizeReadingStatus(status);
  return STATUS_MAP.get(normalized) ?? LIBRARY_READING_STATUSES[0]!;
}

export function compareReadingStatusPriority(
  a?: LibraryReadingStatus | string | null,
  b?: LibraryReadingStatus | string | null,
): number {
  return getReadingStatusMeta(a).priority - getReadingStatusMeta(b).priority;
}

export function pickHighestReadingStatus(
  statuses: ReadonlyArray<LibraryReadingStatus | string | null | undefined>,
): LibraryReadingStatus {
  let best: LibraryReadingStatus = 'to_read';
  let bestRank = 0;
  for (const raw of statuses) {
    const norm = normalizeReadingStatus(raw);
    const rank = getReadingStatusMeta(norm).priority;
    if (rank > bestRank) {
      bestRank = rank;
      best = norm;
    }
  }
  return best;
}

/**
 * Parse a comma-, semicolon-, or newline-separated author string into trimmed author names.
 * Supports "Last, First" when separated by semicolons or newlines, and standard comma lists otherwise.
 */
export function parseAuthorsInput(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const delimiter = /[\n;]/.test(trimmed) ? /[\n;]+/ : /,+/;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of trimmed.split(delimiter)) {
    const clean = part.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean.slice(0, 120));
    if (out.length >= 40) break;
  }
  return out;
}

export function formatAuthorsForInput(authors?: string[] | string | null): string {
  if (!authors) return '';
  if (typeof authors === 'string') return authors.trim();
  const clean = authors.map((a) => String(a).trim()).filter(Boolean);
  if (clean.length === 0) return '';
  const hasCommaInside = clean.some((a) => a.includes(','));
  return clean.join(hasCommaInside ? '; ' : ', ');
}

export function normalizeDoiInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
}

export function validateOptionalHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Source URL must begin with http:// or https://.';
    }
    return null;
  } catch {
    return 'Enter a valid URL starting with https:// or http://.';
  }
}

export interface LibraryDetailsFormErrors {
  title: string | null;
  year: string | null;
  doi: string | null;
  sourceUrl: string | null;
}

export function validateLibraryDetailsForm(fields: {
  title: string;
  yearText: string;
  doi: string;
  sourceUrl: string;
}): LibraryDetailsFormErrors {
  const titleClean = fields.title.trim();
  const title =
    titleClean.length === 0
      ? 'Title is required so bibliographies stay valid.'
      : titleClean.length > 320
        ? 'Title must be 320 characters or fewer.'
        : null;

  let year: string | null = null;
  const yearTrimmed = fields.yearText.trim();
  if (yearTrimmed.length > 0) {
    if (!/^\d{4}$/.test(yearTrimmed)) {
      year = 'Enter a 4-digit publication year (e.g. 2024).';
    } else {
      const n = Number(yearTrimmed);
      if (n < 1400 || n > 2100) {
        year = 'Publication year must be between 1400 and 2100.';
      }
    }
  }

  let doi: string | null = null;
  const normDoi = normalizeDoiInput(fields.doi);
  if (normDoi.length > 0 && !/^10\.\d{4,9}\/\S+$/.test(normDoi)) {
    doi = 'DOIs normally start with 10.xxxx/… (e.g. 10.1038/s41586-024-00001-x).';
  }

  const sourceUrl = validateOptionalHttpUrl(fields.sourceUrl);

  return { title, year, doi, sourceUrl };
}

/**
 * Formats a concise APA-style preview line for the Edit Details drawer so authors can
 * verify how their edits will appear in generated bibliographies.
 */
export function formatQuickBibliographyPreview(fields: {
  title: string;
  authors: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
}): string {
  const authorText =
    fields.authors.length === 0
      ? 'Unknown author'
      : fields.authors.length === 1
        ? fields.authors[0]!
        : fields.authors.length === 2
          ? `${fields.authors[0]} & ${fields.authors[1]}`
          : `${fields.authors[0]} et al.`;
  const yearText = fields.year ? `(${fields.year}).` : '(n.d.).';
  const titleText = fields.title.trim() || 'Untitled source';
  const cleanTitle = /[.?!]$/.test(titleText) ? titleText : `${titleText}.`;
  const parts = [authorText, yearText, cleanTitle];
  const venue = fields.venue?.trim();
  if (venue) {
    parts.push(/[.?!]$/.test(venue) ? venue : `${venue}.`);
  }
  const doi = fields.doi ? normalizeDoiInput(fields.doi) : '';
  if (doi) {
    parts.push(`https://doi.org/${doi}`);
  }
  return parts.join(' ');
}
