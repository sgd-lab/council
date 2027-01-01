import fs from 'node:fs';
import { normalizeDoi } from '../../src/council/academicGraph';
import { getPoliteUserAgent } from '../academicSearch';
import type { PubMedRetractionCheckResult, RetractionWatchEntry } from './types';

export function normalizePmid(raw?: string | number | null): string | null {
  if (raw === null || raw === undefined) return null;
  const digits = String(raw)
    .trim()
    .replace(/^pmid\s*[:#-]?\s*/i, '')
    .replace(/\D+/g, '');
  if (!digits || digits === '0') return null;
  return digits;
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (ch === '"') {
      if (inQuotes && csvText[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      row.push(cell.trim());
      cell = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && csvText[i + 1] === '\n') {
        i += 1;
      }
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

export class RetractionWatchIndex {
  private readonly byDoi = new Map<string, RetractionWatchEntry>();
  private readonly byPmid = new Map<string, RetractionWatchEntry>();

  constructor(entries: RetractionWatchEntry[] = []) {
    for (const entry of entries) {
      this.add(entry);
    }
  }

  add(entry: RetractionWatchEntry): void {
    const doi = entry.doi ? normalizeDoi(entry.doi)?.toLowerCase() : null;
    const pmid = normalizePmid(entry.pmid);
    const normalized: RetractionWatchEntry = {
      ...entry,
      doi: doi ?? entry.doi,
      pmid: pmid ?? entry.pmid,
    };
    if (doi) {
      this.byDoi.set(doi, normalized);
    }
    if (pmid) {
      this.byPmid.set(pmid, normalized);
    }
  }

  lookup(query: { doi?: string | null; pmid?: string | number | null }): RetractionWatchEntry | null {
    const doi = query.doi ? normalizeDoi(query.doi)?.toLowerCase() : null;
    if (doi) {
      const hit = this.byDoi.get(doi);
      if (hit) return hit;
    }
    const pmid = normalizePmid(query.pmid);
    if (pmid) {
      const hit = this.byPmid.get(pmid);
      if (hit) return hit;
    }
    return null;
  }

  size(): number {
    return Math.max(this.byDoi.size, this.byPmid.size);
  }
}

export function createRetractionWatchIndex(entries: RetractionWatchEntry[] = []): RetractionWatchIndex {
  return new RetractionWatchIndex(entries);
}

export function loadRetractionWatchFromCsv(csvText: string): RetractionWatchIndex {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return new RetractionWatchIndex();

  const headers = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const colIndex = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const recordIdIdx = colIndex(['recordid', 'id']);
  const titleIdx = colIndex(['title', 'articletitle']);
  const doiIdx = colIndex(['originalpaperdoi', 'doi', 'paperdoi']);
  const retractionDoiIdx = colIndex(['retractiondoi', 'noticedoi']);
  const pmidIdx = colIndex(['originalpaperpubmedid', 'pmid', 'pubmedid']);
  const retractionPmidIdx = colIndex(['retractionpubmedid']);
  const reasonIdx = colIndex(['reason', 'retractionreason']);
  const dateIdx = colIndex(['retractiondate', 'date']);
  const natureIdx = colIndex(['retractionnature', 'nature', 'type']);

  const entries: RetractionWatchEntry[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const read = (idx: number) => (idx >= 0 && idx < r.length ? r[idx]?.trim() || undefined : undefined);
    const doi = read(doiIdx);
    const pmid = read(pmidIdx);
    if (!doi && !pmid) continue;
    entries.push({
      recordId: read(recordIdIdx),
      title: read(titleIdx),
      doi,
      retractionDoi: read(retractionDoiIdx),
      pmid,
      retractionPmid: read(retractionPmidIdx),
      reason: read(reasonIdx),
      retractionDate: read(dateIdx),
      retractionNature: read(natureIdx),
    });
  }

  return new RetractionWatchIndex(entries);
}

export function loadRetractionWatchFromJson(jsonText: string): RetractionWatchIndex {
  const parsed = JSON.parse(jsonText) as unknown;
  const entries: RetractionWatchEntry[] = [];

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      entries.push({
        recordId: typeof obj.recordId === 'string' ? obj.recordId : typeof obj.RecordID === 'string' ? obj.RecordID : undefined,
        title: typeof obj.title === 'string' ? obj.title : typeof obj.Title === 'string' ? obj.Title : undefined,
        doi:
          typeof obj.doi === 'string'
            ? obj.doi
            : typeof obj.OriginalPaperDOI === 'string'
              ? obj.OriginalPaperDOI
              : undefined,
        retractionDoi:
          typeof obj.retractionDoi === 'string'
            ? obj.retractionDoi
            : typeof obj.RetractionDOI === 'string'
              ? obj.RetractionDOI
              : undefined,
        pmid:
          obj.pmid !== undefined
            ? String(obj.pmid)
            : obj.OriginalPaperPubMedID !== undefined
              ? String(obj.OriginalPaperPubMedID)
              : undefined,
        retractionPmid:
          obj.retractionPmid !== undefined
            ? String(obj.retractionPmid)
            : obj.RetractionPubMedID !== undefined
              ? String(obj.RetractionPubMedID)
              : undefined,
        reason: typeof obj.reason === 'string' ? obj.reason : typeof obj.Reason === 'string' ? obj.Reason : undefined,
        retractionDate:
          typeof obj.retractionDate === 'string'
            ? obj.retractionDate
            : typeof obj.RetractionDate === 'string'
              ? obj.RetractionDate
              : undefined,
        retractionNature:
          typeof obj.retractionNature === 'string'
            ? obj.retractionNature
            : typeof obj.RetractionNature === 'string'
              ? obj.RetractionNature
              : undefined,
      });
    }
  } else if (parsed && typeof parsed === 'object') {
    const recordObj = parsed as Record<string, unknown>;
    for (const [key, val] of Object.entries(recordObj)) {
      if (!val || typeof val !== 'object') continue;
      const obj = val as Record<string, unknown>;
      const isDoiKey = key.includes('/');
      entries.push({
        doi: typeof obj.doi === 'string' ? obj.doi : isDoiKey ? key : undefined,
        pmid: obj.pmid !== undefined ? String(obj.pmid) : !isDoiKey ? key : undefined,
        title: typeof obj.title === 'string' ? obj.title : undefined,
        reason: typeof obj.reason === 'string' ? obj.reason : undefined,
        retractionDate: typeof obj.retractionDate === 'string' ? obj.retractionDate : undefined,
        retractionNature: typeof obj.retractionNature === 'string' ? obj.retractionNature : undefined,
        retractionDoi: typeof obj.retractionDoi === 'string' ? obj.retractionDoi : undefined,
      });
    }
  }

  return new RetractionWatchIndex(entries);
}

export function loadRetractionWatchFromFile(filePath: string): RetractionWatchIndex {
  if (!filePath || !fs.existsSync(filePath)) {
    return new RetractionWatchIndex();
  }
  const content = fs.readFileSync(filePath, 'utf8');
  if (filePath.toLowerCase().endsWith('.json')) {
    return loadRetractionWatchFromJson(content);
  }
  return loadRetractionWatchFromCsv(content);
}

let cachedDefaultIndex: RetractionWatchIndex | null = null;
let cachedDefaultPath: string | undefined;

export function getDefaultRetractionWatchIndex(): RetractionWatchIndex {
  const configuredPath = process.env.RETRACTION_WATCH_CACHE_PATH;
  if (cachedDefaultIndex && cachedDefaultPath === configuredPath) {
    return cachedDefaultIndex;
  }
  cachedDefaultPath = configuredPath;
  cachedDefaultIndex = configuredPath
    ? loadRetractionWatchFromFile(configuredPath)
    : new RetractionWatchIndex();
  return cachedDefaultIndex;
}

export function formatRetractionWatchNote(entry: RetractionWatchEntry): string {
  const parts = ['Retraction Watch'];
  if (entry.retractionNature) parts.push(entry.retractionNature);
  if (entry.reason) parts.push(`Reason: ${entry.reason}`);
  if (entry.retractionDate) parts.push(`Date: ${entry.retractionDate}`);
  if (entry.retractionDoi) parts.push(`Notice DOI: ${entry.retractionDoi}`);
  return parts.join(' — ');
}

function decodeXmlEntities(text: string): string {
  if (!text || !text.includes('&')) return text;
  return text.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (full, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            if (
              Number.isFinite(code) &&
              code > 0 &&
              code <= 0x10ffff &&
              !(code >= 0xd800 && code <= 0xdfff)
            ) {
              return String.fromCodePoint(code);
            }
            return full;
          }
          if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            if (
              Number.isFinite(code) &&
              code > 0 &&
              code <= 0x10ffff &&
              !(code >= 0xd800 && code <= 0xdfff)
            ) {
              return String.fromCodePoint(code);
            }
            return full;
          }
          return full;
        }
      }
    },
  );
}

export function parsePubMedRetractionXml(xml: string, pmid: string): PubMedRetractionCheckResult {
  const pubTypes = new Set<string>();

  for (const match of xml.matchAll(/<PublicationType\b[^>]*>([\s\S]*?)<\/PublicationType>/gi)) {
    const value = decodeXmlEntities(match[1].trim());
    if (value) pubTypes.add(value);
  }

  for (const match of xml.matchAll(/<Item\b[^>]*\bName\s*=\s*(?:"PubType"|'PubType')[^>]*>([\s\S]*?)<\/Item>/gi)) {
    const value = decodeXmlEntities(match[1].trim());
    if (value) pubTypes.add(value);
  }

  const refTypes = new Set<string>();
  for (const match of xml.matchAll(
    /<CommentsCorrections\b[^>]*\bRefType\s*=\s*(?:"([^"]+)"|'([^']+)')/gi,
  )) {
    const rawRefType = match[1] ?? match[2] ?? '';
    const decoded = decodeXmlEntities(rawRefType).trim();
    if (decoded) refTypes.add(decoded);
  }

  const publicationTypes = Array.from(pubTypes);
  const notes: string[] = [];
  let isRetracted = false;
  let hasErratum = false;

  for (const pt of publicationTypes) {
    const lower = pt.toLowerCase();
    if (lower === 'retracted publication' || lower === 'retraction of publication') {
      isRetracted = true;
      notes.push(`PubMed PublicationType: ${pt}`);
    } else if (lower.includes('expression of concern')) {
      isRetracted = true;
      notes.push(`PubMed PublicationType: ${pt}`);
    } else if (lower === 'published erratum' || lower.includes('erratum')) {
      hasErratum = true;
      notes.push(`PubMed PublicationType: ${pt}`);
    }
  }

  for (const rt of refTypes) {
    const lower = rt.toLowerCase();
    if (lower === 'retractionin' || lower === 'retractionof' || lower === 'expressionofconcernin') {
      isRetracted = true;
      notes.push(`PubMed CommentsCorrections: ${rt}`);
    } else if (lower === 'erratumin' || lower === 'erratumfor') {
      hasErratum = true;
      notes.push(`PubMed CommentsCorrections: ${rt}`);
    }
  }

  return {
    pmid,
    checked: true,
    isRetracted,
    hasErratum,
    publicationTypes,
    note: notes.length > 0 ? Array.from(new Set(notes)).join('; ') : undefined,
  };
}

export async function verifyPubMedRetractionAndErratum(
  rawPmid: string | number,
  options?: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
    endpoint?: 'efetch' | 'esummary';
  },
): Promise<PubMedRetractionCheckResult> {
  const pmid = normalizePmid(rawPmid);
  if (!pmid) {
    return {
      pmid: String(rawPmid ?? ''),
      checked: false,
      isRetracted: false,
      hasErratum: false,
      publicationTypes: [],
    };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 6000;
  const endpoint = options?.endpoint ?? 'efetch';
  const url =
    endpoint === 'esummary'
      ? `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${encodeURIComponent(pmid)}&retmode=xml`
      : `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${encodeURIComponent(pmid)}&retmode=xml`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options?.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': getPoliteUserAgent(),
        Accept: 'application/xml, text/xml',
      },
    });
    if (!res.ok) {
      return {
        pmid,
        checked: false,
        isRetracted: false,
        hasErratum: false,
        publicationTypes: [],
      };
    }
    const xml = await res.text();
    if (!xml.trim()) {
      return {
        pmid,
        checked: false,
        isRetracted: false,
        hasErratum: false,
        publicationTypes: [],
      };
    }
    return parsePubMedRetractionXml(xml, pmid);
  } catch {
    return {
      pmid,
      checked: false,
      isRetracted: false,
      hasErratum: false,
      publicationTypes: [],
    };
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', onAbort);
  }
}
