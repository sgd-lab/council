export interface MetaTagEntry {
  name?: string;
  property?: string;
  content: string;
}

export interface PageExtractionInput {
  url: string;
  documentTitle?: string;
  metaTags: MetaTagEntry[];
  selectedText?: string;
  articleMarkdown?: string;
  articleHtml?: string;
  canonicalUrl?: string;
}

export type MetadataSourceType =
  | 'highwire'
  | 'dublin_core'
  | 'opengraph'
  | 'arxiv'
  | 'pubmed'
  | 'web';

export interface ExtractedPageMetadata {
  title: string;
  authors: string[];
  doi?: string;
  arxivId?: string;
  pmid?: string;
  pdfUrl?: string;
  year?: number;
  publicationDate?: string;
  venue?: string;
  abstract?: string;
  url: string;
  sourceType: MetadataSourceType;
}

export type ClipperMode = 'article' | 'pdf' | 'highlight';

export interface ClipperHighlightPayload {
  quote: string;
  note?: string;
  color?: string;
  page?: number;
  tags?: string[];
}

export interface ClipperPdfBlobPayload {
  filename: string;
  mimeType: 'application/pdf';
  base64: string;
  byteLength: number;
}

export interface ClipperIngestPayload {
  mode: ClipperMode;
  url: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  tags?: string[];
  collectionId?: string;
  councilId?: string;
  articleMarkdown?: string;
  articleHtml?: string;
  pdfBlob?: ClipperPdfBlobPayload;
  highlight?: ClipperHighlightPayload;
}

export interface ClipperConnectionConfig {
  endpoint: string;
  token?: string;
}

export interface ClipperIngestRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

export interface ClipperHealthRequest {
  url: string;
  method: 'GET';
  headers: Record<string, string>;
}

export interface ClipperIngestResponse {
  docId: string;
  title: string;
  deduplicated: boolean;
  annotationId: string | null;
}

export interface ClipperHealthResponse {
  ok: boolean;
  service: string;
  version: string;
  timestamp: string;
}

export const DEFAULT_COUNCIL_ENDPOINT = 'http://127.0.0.1:3000';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackEndpoint(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  const normalizedHost = parsed.hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(normalizedHost);
}

export function normalizeEndpointBase(rawUrl: string): string {
  if (!isLoopbackEndpoint(rawUrl)) {
    throw new Error('Council Web Clipper only permits loopback endpoints (127.0.0.1, localhost, or ::1).');
  }
  const parsed = new URL(rawUrl.trim());
  return `${parsed.protocol}//${parsed.host}`;
}

export function normalizeDoi(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .trim();
  const match = cleaned.match(/(10\.\d{4,9}\/[^\s"<>]+)/i);
  return match ? match[1] : undefined;
}

export function extractArxivIdFromUrl(rawUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'arxiv.org' && !host.endsWith('.arxiv.org')) {
    return undefined;
  }
  const modernMatch = parsed.pathname.match(/^\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?\/?$/i);
  if (modernMatch) {
    return modernMatch[1];
  }
  const legacyMatch = parsed.pathname.match(
    /^\/(?:abs|pdf|html)\/([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)(?:\.pdf)?\/?$/i,
  );
  return legacyMatch ? legacyMatch[1] : undefined;
}

export function deriveArxivPdfUrl(arxivId: string): string {
  const clean = arxivId.trim().replace(/^arxiv:/i, '').replace(/\.pdf$/i, '');
  return `https://arxiv.org/pdf/${clean}.pdf`;
}

export function extractPmidFromUrl(rawUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'pubmed.ncbi.nlm.nih.gov') {
    const m = parsed.pathname.match(/^\/(\d{4,10})(?:\/|$)/);
    return m ? m[1] : undefined;
  }
  if (host === 'www.ncbi.nlm.nih.gov' || host === 'ncbi.nlm.nih.gov') {
    const m = parsed.pathname.match(/^\/pubmed\/(\d{4,10})(?:\/|$)/i);
    return m ? m[1] : undefined;
  }
  return undefined;
}

export function parseYearFromDate(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const match = raw.match(/\b(18\d{2}|19\d{2}|20\d{2}|2100)\b/);
  if (!match) return undefined;
  const year = Number(match[1]);
  return Number.isInteger(year) && year >= 1800 && year <= 2100 ? year : undefined;
}

export function resolveRelativeUrl(candidate: string | undefined, baseUrl: string): string | undefined {
  if (!candidate || !candidate.trim()) return undefined;
  try {
    const resolved = new URL(candidate.trim(), baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return undefined;
    }
    return resolved.toString();
  } catch {
    return undefined;
  }
}

function collectMetaValues(metaTags: MetaTagEntry[], keys: string[]): string[] {
  const wanted = new Set(keys.map((k) => k.toLowerCase()));
  const out: string[] = [];
  for (const tag of metaTags) {
    const key = (tag.name || tag.property || '').trim().toLowerCase();
    const content = tag.content.trim();
    if (!key || !content) continue;
    if (wanted.has(key)) {
      out.push(content);
    }
  }
  return out;
}

function firstMetaValue(metaTags: MetaTagEntry[], keys: string[]): string | undefined {
  for (const key of keys) {
    const vals = collectMetaValues(metaTags, [key]);
    if (vals.length > 0) return vals[0];
  }
  return undefined;
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function extractPageMetadata(input: PageExtractionInput): ExtractedPageMetadata {
  const metaTags = input.metaTags ?? [];
  const effectiveUrl = input.canonicalUrl?.trim() || input.url.trim();

  const hwTitle = firstMetaValue(metaTags, ['citation_title']);
  const hwAuthors = collectMetaValues(metaTags, ['citation_author']);
  const hwDoi = normalizeDoi(firstMetaValue(metaTags, ['citation_doi']));
  const hwPdfUrl = resolveRelativeUrl(firstMetaValue(metaTags, ['citation_pdf_url']), effectiveUrl);
  const hwDate = firstMetaValue(metaTags, [
    'citation_publication_date',
    'citation_date',
    'citation_online_date',
  ]);
  const hwVenue = firstMetaValue(metaTags, [
    'citation_journal_title',
    'citation_conference_title',
    'citation_book_title',
    'citation_inbook_title',
  ]);
  const hwArxiv = firstMetaValue(metaTags, ['citation_arxiv_id'])?.replace(/^arxiv:/i, '').trim();
  const hwPmid = firstMetaValue(metaTags, ['citation_pmid'])?.match(/\d{4,10}/)?.[0];
  const hwAbstract = firstMetaValue(metaTags, ['citation_abstract']);

  const dcTitle = firstMetaValue(metaTags, ['dc.title', 'dcterms.title']);
  const dcAuthors = collectMetaValues(metaTags, ['dc.creator', 'dcterms.creator', 'dc.contributor']);
  const dcIdentifiers = collectMetaValues(metaTags, ['dc.identifier', 'dcterms.identifier']);
  const dcDoi = dcIdentifiers.map((v) => normalizeDoi(v)).find(Boolean);
  const dcDate = firstMetaValue(metaTags, ['dc.date', 'dcterms.date', 'dc.date.issued']);
  const dcVenue = firstMetaValue(metaTags, ['dc.source', 'dcterms.ispartof', 'dc.publisher']);
  const dcAbstract = firstMetaValue(metaTags, ['dc.description', 'dcterms.abstract']);

  const ogTitle = firstMetaValue(metaTags, ['og:title', 'twitter:title']);
  const ogAuthors = collectMetaValues(metaTags, ['article:author', 'author']);
  const ogDate = firstMetaValue(metaTags, ['article:published_time', 'og:updated_time']);
  const ogVenue = firstMetaValue(metaTags, ['og:site_name']);
  const ogAbstract = firstMetaValue(metaTags, ['og:description', 'description']);

  const urlArxiv = extractArxivIdFromUrl(input.url) || extractArxivIdFromUrl(effectiveUrl);
  const urlPmid = extractPmidFromUrl(input.url) || extractPmidFromUrl(effectiveUrl);

  const arxivId = hwArxiv || urlArxiv;
  const pmid = hwPmid || urlPmid;
  const doi = hwDoi || dcDoi;

  const pdfUrl = hwPdfUrl || (arxivId ? deriveArxivPdfUrl(arxivId) : undefined);
  const publicationDate = hwDate || dcDate || ogDate;
  const year = parseYearFromDate(publicationDate);
  const venue = hwVenue || dcVenue || ogVenue;
  const abstract = hwAbstract || dcAbstract || ogAbstract;

  const title = (
    hwTitle ||
    dcTitle ||
    ogTitle ||
    input.documentTitle?.trim() ||
    effectiveUrl
  )
    .replace(/\s+/g, ' ')
    .trim();

  const rawAuthors = hwAuthors.length > 0 ? hwAuthors : dcAuthors.length > 0 ? dcAuthors : ogAuthors;
  const authors = dedupeStrings(rawAuthors);

  let sourceType: MetadataSourceType = 'web';
  if (hwTitle || hwDoi || hwPdfUrl || hwAuthors.length > 0) {
    sourceType = 'highwire';
  } else if (urlArxiv) {
    sourceType = 'arxiv';
  } else if (urlPmid) {
    sourceType = 'pubmed';
  } else if (dcTitle || dcDoi || dcAuthors.length > 0) {
    sourceType = 'dublin_core';
  } else if (ogTitle || ogVenue) {
    sourceType = 'opengraph';
  }

  return {
    title,
    authors,
    doi,
    arxivId,
    pmid,
    pdfUrl,
    year,
    publicationDate,
    venue,
    abstract,
    url: effectiveUrl,
    sourceType,
  };
}

export function buildClipperIngestPayload(params: {
  metadata: ExtractedPageMetadata;
  mode?: ClipperMode;
  selectedText?: string;
  note?: string;
  highlightColor?: string;
  articleMarkdown?: string;
  articleHtml?: string;
  pdfBlob?: ClipperPdfBlobPayload;
  tags?: string[];
  collectionId?: string;
  councilId?: string;
}): ClipperIngestPayload {
  const trimmedQuote = params.selectedText?.trim() || '';
  const mode: ClipperMode =
    params.mode ?? (params.pdfBlob ? 'pdf' : trimmedQuote ? 'highlight' : 'article');

  const payload: ClipperIngestPayload = {
    mode,
    url: params.metadata.url,
    title: params.metadata.title,
    authors: params.metadata.authors,
  };

  if (params.metadata.year !== undefined) payload.year = params.metadata.year;
  if (params.metadata.venue) payload.venue = params.metadata.venue;
  if (params.metadata.doi) payload.doi = params.metadata.doi;
  if (params.metadata.arxivId) payload.arxivId = params.metadata.arxivId;
  if (params.metadata.pmid) payload.pmid = params.metadata.pmid;

  const cleanTags = dedupeStrings(params.tags ?? []);
  if (cleanTags.length > 0) payload.tags = cleanTags;
  if (params.collectionId?.trim()) payload.collectionId = params.collectionId.trim();
  if (params.councilId?.trim()) payload.councilId = params.councilId.trim();

  if (params.pdfBlob) {
    payload.pdfBlob = params.pdfBlob;
  } else if (params.articleMarkdown?.trim()) {
    payload.articleMarkdown = params.articleMarkdown.trim();
  } else if (params.articleHtml?.trim()) {
    payload.articleHtml = params.articleHtml.trim();
  }

  if (trimmedQuote) {
    payload.highlight = {
      quote: trimmedQuote,
      note: params.note?.trim() || undefined,
      color: params.highlightColor?.trim() || 'yellow',
      page: 1,
      tags: cleanTags.length > 0 ? cleanTags : undefined,
    };
  }

  return payload;
}

export function buildClipperIngestRequest(
  payload: ClipperIngestPayload,
  config: ClipperConnectionConfig,
): ClipperIngestRequest {
  const base = normalizeEndpointBase(config.endpoint);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const token = config.token?.trim();
  if (token) {
    headers['X-Council-Token'] = token;
  }
  return {
    url: `${base}/api/clipper/ingest`,
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  };
}

export function buildClipperHealthRequest(config: ClipperConnectionConfig): ClipperHealthRequest {
  const base = normalizeEndpointBase(config.endpoint);
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const token = config.token?.trim();
  if (token) {
    headers['X-Council-Token'] = token;
  }
  return {
    url: `${base}/api/clipper/health`,
    method: 'GET',
    headers,
  };
}

export function arrayBufferToBase64(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export function sanitizeClipFilename(title: string, ext: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;
  return `${slug || 'clipped-document'}${normalizedExt}`;
}
