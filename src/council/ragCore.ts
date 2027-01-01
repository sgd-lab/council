import type { EvidenceRecord } from './types.ts';

export type VaultDocumentKind = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image' | 'markdown' | 'csv' | 'json' | 'text';
export type VaultProcessingStatus = 'ready' | 'processing' | 'error';

export interface VaultOcrPage {
  pageNumber: number;
  heading?: string;
  text: string;
  wordCount: number;
  hasTables?: boolean;
  hasFigures?: boolean;
}

export interface VaultExtractedMetric {
  label: string;
  value: string;
  unit?: string;
  pageNumber?: number;
  context?: string;
}

export interface VaultExtractedTable {
  id: string;
  title: string;
  pageNumber: number;
  headers: string[];
  rows: string[][];
}

export interface VaultChunk {
  id: string;
  docId: string;
  docTitle: string;
  pageNumber: number;
  sectionHeading: string;
  chunkIndex: number;
  text: string;
  tokenEstimate: number;
  charStart: number;
  charEnd: number;
  isTableChunk?: boolean;
  embedding?: number[];
  embeddingModel?: string;
}

export interface VaultChunkPublic extends Omit<VaultChunk, 'embedding'> {
  hasEmbedding: boolean;
  embeddingDim: number;
}

export interface VaultDocumentSummary {
  id: string;
  councilId: string;
  filename: string;
  title: string;
  kind: VaultDocumentKind;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  status: VaultProcessingStatus;
  ocrEngine: string;
  embeddingModel: string;
  pageCount: number;
  wordCount: number;
  chunkCount: number;
  embeddedChunkCount: number;
  tableCount: number;
  metricCount: number;
  executiveSummary: string;
  keyPoints: string[];
  entities: string[];
  tags: string[];
  errorMessage?: string;
}

export interface VaultDocumentDetail extends VaultDocumentSummary {
  pages: VaultOcrPage[];
  tables: VaultExtractedTable[];
  metrics: VaultExtractedMetric[];
  chunks: VaultChunkPublic[];
}

export interface VaultDocumentStored extends VaultDocumentSummary {
  pages: VaultOcrPage[];
  tables: VaultExtractedTable[];
  metrics: VaultExtractedMetric[];
  chunks: VaultChunk[];
}

export interface VaultSearchHit {
  chunkId: string;
  docId: string;
  docTitle: string;
  filename: string;
  kind: VaultDocumentKind;
  pageNumber: number;
  sectionHeading: string;
  text: string;
  snippet: string;
  hybridScore: number;
  vectorScore: number;
  lexicalScore: number;
  rrfRank: number;
  matchedTerms: string[];
  tokenEstimate: number;
  isTableChunk?: boolean;
}

export interface VaultCitation {
  citationKey: string;
  docId: string;
  docTitle: string;
  chunkId: string;
  pageNumber: number;
  sectionHeading: string;
  quote: string;
  hybridScore: number;
}

export interface VaultAskMessage {
  id: string;
  question: string;
  answer: string;
  citations: VaultCitation[];
  retrievedHits: VaultSearchHit[];
  model: string;
  scopedDocIds: string[];
  latencyMs: number;
  createdAt: string;
  groundingSummary: string;
}

export interface VaultWorkspaceState {
  councilId: string;
  documents: VaultDocumentSummary[];
  totalChunks: number;
  totalEmbeddedChunks: number;
  totalPages: number;
  totalTables: number;
  recentQueries: VaultAskMessage[];
}

export const MAX_VAULT_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_VAULT_BATCH_FILES = 5;

const OCTET = 'application/octet-stream';
const ALLOWED_FORMATS: Array<{ ext: string; kind: VaultDocumentKind; canonicalMime: string; acceptedMimes: string[]; needsMultimodalOcr: boolean }> = [
  ['.pdf', 'pdf', 'application/pdf', ['application/pdf', 'application/x-pdf'], true],
  ['.docx', 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword'], true],
  ['.xlsx', 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'], true],
  ['.pptx', 'pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.ms-powerpoint'], true],
  ['.png', 'image', 'image/png', ['image/png'], true],
  ['.jpg', 'image', 'image/jpeg', ['image/jpeg', 'image/jpg'], true],
  ['.jpeg', 'image', 'image/jpeg', ['image/jpeg', 'image/jpg'], true],
  ['.webp', 'image', 'image/webp', ['image/webp'], true],
  ['.md', 'markdown', 'text/markdown', ['text/markdown', 'text/x-markdown', 'text/plain'], false],
  ['.markdown', 'markdown', 'text/markdown', ['text/markdown', 'text/x-markdown', 'text/plain'], false],
  ['.csv', 'csv', 'text/csv', ['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain'], false],
  ['.json', 'json', 'application/json', ['application/json', 'text/json', 'text/plain'], false],
  ['.txt', 'text', 'text/plain', ['text/plain'], false],
].map(([ext, kind, canonicalMime, mimes, needsMultimodalOcr]) => ({
  ext: ext as string,
  kind: kind as VaultDocumentKind,
  canonicalMime: canonicalMime as string,
  acceptedMimes: [...(mimes as string[]), OCTET],
  needsMultimodalOcr: needsMultimodalOcr as boolean,
}));

export const VAULT_ACCEPT_ATTRIBUTE = ALLOWED_FORMATS.map((f) => f.ext).join(',');

export interface ValidatedDocumentMeta {
  ok: true;
  safeFilename: string;
  extension: string;
  kind: VaultDocumentKind;
  canonicalMime: string;
  needsMultimodalOcr: boolean;
}

export interface RejectedDocumentMeta {
  ok: false;
  error: string;
}

export function sanitizeDisplayFilename(raw: string): string {
  const base = raw.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!base) return 'untitled-document.txt';
  return base.length > 140 ? base.slice(0, 140).trim() : base;
}

export function validateUploadedDocumentMeta(
  filename: string,
  mimeType: string | undefined,
  sizeBytes: number,
): ValidatedDocumentMeta | RejectedDocumentMeta {
  const safeFilename = sanitizeDisplayFilename(filename);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return { ok: false, error: `File "${safeFilename}" is empty.` };
  if (sizeBytes > MAX_VAULT_FILE_BYTES) return { ok: false, error: `File "${safeFilename}" exceeds the 25 MB upload limit.` };
  const lower = safeFilename.toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  const ext = lastDot >= 0 ? lower.slice(lastDot) : '';
  const spec = ALLOWED_FORMATS.find((f) => f.ext === ext);
  if (!spec) {
    return { ok: false, error: `Unsupported file type "${ext || 'unknown'}". Supported formats: PDF, DOCX, XLSX, PPTX, PNG/JPG/WEBP, Markdown, CSV, JSON, and TXT.` };
  }
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (cleanMime && !spec.acceptedMimes.includes(cleanMime)) {
    return { ok: false, error: `MIME type "${cleanMime}" does not match extension "${ext}" for "${safeFilename}".` };
  }
  return { ok: true, safeFilename, extension: spec.ext, kind: spec.kind, canonicalMime: spec.canonicalMime, needsMultimodalOcr: spec.needsMultimodalOcr };
}

export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  return trimmed ? Math.max(1, Math.ceil(trimmed.length / 4)) : 0;
}

export function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

export function deriveDocumentTitleFromFilename(filename: string): string {
  const spaced = sanitizeDisplayFilename(filename).replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return spaced ? spaced.replace(/\b[a-z]/g, (ch) => ch.toUpperCase()) : 'Research Document';
}

export function parseCsvRows(csvText: string, maxRows = 500): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const normalized = csvText.replace(/\r\n?/g, '\n');
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') { cell += '"'; i += 1; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
        if (rows.length >= maxRows) break;
      }
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (rows.length < maxRows && (cell.length > 0 || row.length > 0)) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

export function formatTableAsMarkdown(headers: string[], rows: string[][], maxRows = 80): string {
  if (headers.length === 0) return '';
  const clean = (v: string) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
  const cleanHeaders = headers.map(clean);
  const body = rows.slice(0, maxRows).map((r) => `| ${cleanHeaders.map((_, idx) => clean(r[idx] ?? '')).join(' | ')} |`);
  return [`| ${cleanHeaders.join(' | ')} |`, `| ${cleanHeaders.map(() => '---').join(' | ')} |`, ...body].join('\n');
}

export function parsePlainDocumentIntoPages(
  rawText: string,
  kind: VaultDocumentKind,
  title: string,
): { pages: VaultOcrPage[]; tables: VaultExtractedTable[] } {
  const cleaned = rawText.replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return { pages: [{ pageNumber: 1, heading: title, text: '', wordCount: 0 }], tables: [] };

  if (kind === 'csv') {
    const allRows = parseCsvRows(cleaned, 400);
    if (allRows.length === 0) return { pages: [{ pageNumber: 1, heading: title, text: cleaned, wordCount: countWords(cleaned) }], tables: [] };
    const [headers, ...dataRows] = allRows;
    const table: VaultExtractedTable = { id: 'tbl-1', title: `${title} (${dataRows.length} rows)`, pageNumber: 1, headers, rows: dataRows.slice(0, 120) };
    const pageSize = 40;
    const pages: VaultOcrPage[] = [];
    for (let start = 0; start < Math.max(1, dataRows.length); start += pageSize) {
      const slice = dataRows.slice(start, start + pageSize);
      const md = formatTableAsMarkdown(headers, slice, pageSize);
      const heading = dataRows.length > pageSize ? `${title} — Rows ${start + 1}–${start + slice.length}` : title;
      pages.push({ pageNumber: pages.length + 1, heading, text: `## ${heading}\n\n${md}`, wordCount: countWords(md), hasTables: true });
    }
    return { pages, tables: [table] };
  }

  if (kind === 'json') {
    let formatted = cleaned;
    const tables: VaultExtractedTable[] = [];
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      formatted = cleaned.length <= 2 * 1024 * 1024 ? JSON.stringify(parsed, null, 2) : cleaned;
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
        const keySet = new Set<string>();
        for (const item of parsed.slice(0, 50)) {
          if (item && typeof item === 'object' && !Array.isArray(item)) Object.keys(item as Record<string, unknown>).forEach((k) => keySet.add(k));
        }
        const headers = Array.from(keySet).slice(0, 12);
        if (headers.length > 0) {
          const rows = parsed.slice(0, 100).map((item) => {
            const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
            return headers.map((h) => (rec[h] == null ? '' : typeof rec[h] === 'object' ? JSON.stringify(rec[h]) : String(rec[h])));
          });
          tables.push({ id: 'tbl-1', title: `${title} Structured Records`, pageNumber: 1, headers, rows });
        }
      }
    } catch {}
    const lines = formatted.split('\n');
    const pages: VaultOcrPage[] = [];
    const MAX_JSON_PAGES = 500;
    for (let i = 0; i < lines.length && pages.length < MAX_JSON_PAGES; i += 120) {
      const text = lines.slice(i, i + 120).join('\n');
      pages.push({
        pageNumber: pages.length + 1,
        heading: pages.length === 0 ? title : `${title} (Part ${pages.length + 1})`,
        text,
        wordCount: countWords(text),
        hasTables: tables.length > 0 && pages.length === 0,
      });
    }
    return { pages, tables };
  }

  const explicitSplits = cleaned.split(/\f|(?=^\[Page\s+\d+\])/im).map((s) => s.trim()).filter(Boolean);
  const rawSegments: string[] = explicitSplits.length > 1 ? explicitSplits : [];
  if (rawSegments.length === 0) {
    let current = '';
    let currentWords = 0;
    for (const block of cleaned.split(/\n{2,}/)) {
      const w = countWords(block);
      const isMajorHeading = /^#{1,2}\s+/.test(block.trim());
      if (current && (currentWords + w > 650 || (isMajorHeading && currentWords > 240))) {
        rawSegments.push(current.trim());
        current = block;
        currentWords = w;
      } else {
        current = current ? `${current}\n\n${block}` : block;
        currentWords += w;
      }
    }
    if (current.trim()) rawSegments.push(current.trim());
  }

  const tables: VaultExtractedTable[] = [];
  const pages: VaultOcrPage[] = rawSegments.map((seg, idx) => {
    const pageNumber = idx + 1;
    const headingMatch = seg.match(/^#{1,3}\s+(.+)$/m);
    const hasTables = /^\|.+\|\s*\n\|\s*[-:| ]+\|/m.test(seg);
    if (hasTables) tables.push(...extractMarkdownTablesFromText(seg, pageNumber, tables.length));
    return {
      pageNumber,
      heading: headingMatch ? headingMatch[1].trim() : idx === 0 ? title : `Section ${pageNumber}`,
      text: seg,
      wordCount: countWords(seg),
      hasTables,
    };
  });
  return { pages, tables };
}

export function extractMarkdownTablesFromText(text: string, pageNumber: number, existingCount = 0): VaultExtractedTable[] {
  const tables: VaultExtractedTable[] = [];
  const lines = text.split('\n');
  const parsePipeRow = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  let lastHeading = `Table (Page ${pageNumber})`;
  for (let i = 0; i < lines.length; ) {
    const trimmed = lines[i].trim();
    const hMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (hMatch) { lastHeading = hMatch[1].trim(); i += 1; continue; }
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      const headers = parsePipeRow(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(parsePipeRow(lines[i])); i += 1; }
      if (headers.length >= 2 && rows.length > 0) {
        tables.push({ id: `tbl-${existingCount + tables.length + 1}`, title: lastHeading, pageNumber, headers, rows });
      }
      continue;
    }
    i += 1;
  }
  return tables;
}

export interface ChunkingOptions {
  targetChars?: number;
  overlapChars?: number;
  minChunkChars?: number;
}

export function chunkDocumentStructured(
  docId: string,
  docTitle: string,
  pages: VaultOcrPage[],
  tables: VaultExtractedTable[] = [],
  options: ChunkingOptions = {},
): VaultChunk[] {
  const targetChars = Math.max(400, options.targetChars ?? 1350);
  const overlapChars = Math.min(Math.floor(targetChars / 3), Math.max(0, options.overlapChars ?? 220));
  const minChunkChars = Math.max(80, options.minChunkChars ?? 160);
  const chunks: VaultChunk[] = [];
  let runningCharOffset = 0;
  let chunkCounter = 0;

  const pushChunk = (pageNumber: number, sectionHeading: string, text: string, charStart: number, isTableChunk = false) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    chunkCounter += 1;
    chunks.push({
      id: `${docId}#c${String(chunkCounter).padStart(2, '0')}`,
      docId,
      docTitle,
      pageNumber,
      sectionHeading: sectionHeading || docTitle,
      chunkIndex: chunkCounter - 1,
      text: cleaned,
      tokenEstimate: estimateTokens(cleaned),
      charStart,
      charEnd: charStart + cleaned.length,
      isTableChunk,
    });
  };

  for (const page of pages) {
    const pageText = (page.text || '').trim();
    if (!pageText) continue;
    let currentHeading = page.heading || docTitle;
    let buffer = '';
    let bufferStart = runningCharOffset;

    const flushBuffer = (keepOverlap: boolean) => {
      if (!buffer.trim()) return;
      pushChunk(page.pageNumber, currentHeading, buffer, bufferStart, false);
      if (keepOverlap && overlapChars > 0 && buffer.length > overlapChars) {
        const tail = buffer.slice(buffer.length - overlapChars);
        const firstBoundary = tail.search(/\s+/);
        const cleanOverlap = firstBoundary >= 0 ? tail.slice(firstBoundary + 1).trim() : tail.trim();
        bufferStart = bufferStart + buffer.length - cleanOverlap.length;
        buffer = cleanOverlap;
      } else {
        bufferStart = runningCharOffset;
        buffer = '';
      }
    };

    for (const para of pageText.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) {
      const headingMatch = para.match(/^#{1,4}\s+(.+)$/);
      if (headingMatch) {
        if (buffer.trim().length >= minChunkChars) flushBuffer(false);
        currentHeading = headingMatch[1].trim();
        buffer = buffer ? `${buffer}\n\n${para}` : para;
        runningCharOffset += para.length + 2;
        continue;
      }
      if (para.length > targetChars * 1.25) {
        if (buffer.trim().length >= minChunkChars) flushBuffer(true);
        for (const sentence of para.split(/(?<=[.!?])\s+/)) {
          if (sentence.length > targetChars * 1.25) {
            for (let offset = 0; offset < sentence.length; offset += targetChars) {
              const slice = sentence.slice(offset, offset + targetChars);
              if (buffer.length + slice.length + 1 > targetChars && buffer.trim().length >= minChunkChars) flushBuffer(true);
              buffer = buffer ? `${buffer} ${slice}` : slice;
            }
            continue;
          }
          if (buffer.length + sentence.length + 1 > targetChars && buffer.trim().length >= minChunkChars) flushBuffer(true);
          buffer = buffer ? `${buffer} ${sentence}` : sentence;
        }
        runningCharOffset += para.length + 2;
        continue;
      }
      if (buffer.length + para.length + 2 > targetChars && buffer.trim().length >= minChunkChars) flushBuffer(true);
      buffer = buffer ? `${buffer}\n\n${para}` : para;
      runningCharOffset += para.length + 2;
    }
    if (buffer.trim()) flushBuffer(false);
  }

  for (const tbl of tables) {
    if (tbl.headers.length === 0 || tbl.rows.length === 0) continue;
    const tableText = `Extracted Table: ${tbl.title} (Page ${tbl.pageNumber})\n\n${formatTableAsMarkdown(tbl.headers, tbl.rows, 60)}`;
    pushChunk(tbl.pageNumber, `Table · ${tbl.title}`, tableText, runningCharOffset, true);
    runningCharOffset += tableText.length + 2;
  }
  return chunks;
}

const STOPWORDS = new Set(
  'the and for that with this from are was were will have has had not but what which when where who how why into onto over under about above below between through during before after than then there their they them these those your our can could should would may might must also such more most some any all each other only very just been being'.split(' '),
);

export function tokenizeForBm25(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9%$./+-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[./+-]+|[./+-]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

export function cosineSimilarity(a: number[] | undefined, b: number[] | undefined): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 || !Number.isFinite(denom) ? 0 : dot / denom;
}

interface CachedChunkTokens {
  id: string;
  docTitle: string;
  sectionHeading: string;
  text: string;
  len: number;
  headingLower: string;
  freq: Map<string, number>;
}

interface Bm25InvertedIndex {
  length: number;
  firstRef: VaultChunk;
  midRef: VaultChunk;
  lastRef: VaultChunk;
  firstId: string;
  firstText: string;
  lastId: string;
  lastText: string;
  avgDocLen: number;
  chunkIds: string[];
  docLens: Int32Array;
  headingLowers: string[];
  /** Interleaved [docIdx, tf, docIdx, tf, ...] per indexed token. */
  postings: Map<string, number[]>;
}

interface HybridPoolCacheEntry {
  length: number;
  docSnapshots: Array<{
    doc: VaultDocumentStored;
    status: VaultProcessingStatus;
    chunksRef: VaultChunk[];
    chunkLen: number;
  }>;
  docMap: Map<string, VaultDocumentStored>;
  pool: VaultChunk[];
}

const chunkTokenCache = new WeakMap<VaultChunk, CachedChunkTokens>();
const bm25IndexCache = new WeakMap<VaultChunk[], Bm25InvertedIndex>();
const hybridPoolCache = new WeakMap<VaultDocumentStored[], HybridPoolCacheEntry>();

function getChunkTokens(chunk: VaultChunk): CachedChunkTokens {
  const cached = chunkTokenCache.get(chunk);
  if (
    cached &&
    cached.id === chunk.id &&
    cached.docTitle === chunk.docTitle &&
    cached.sectionHeading === chunk.sectionHeading &&
    cached.text === chunk.text
  ) {
    return cached;
  }
  const heading = `${chunk.docTitle} ${chunk.sectionHeading}`;
  const bodyTokens = tokenizeForBm25(`${heading} ${chunk.text}`);
  const freq = new Map<string, number>();
  for (let i = 0; i < bodyTokens.length; i += 1) {
    const tok = bodyTokens[i];
    freq.set(tok, (freq.get(tok) ?? 0) + 1);
  }
  const entry: CachedChunkTokens = {
    id: chunk.id,
    docTitle: chunk.docTitle,
    sectionHeading: chunk.sectionHeading,
    text: chunk.text,
    len: bodyTokens.length,
    headingLower: heading.toLowerCase(),
    freq,
  };
  chunkTokenCache.set(chunk, entry);
  return entry;
}

function getOrBuildBm25Index(chunks: VaultChunk[]): Bm25InvertedIndex {
  const n = chunks.length;
  const first = chunks[0];
  const mid = chunks[n >>> 1];
  const last = chunks[n - 1];

  const cached = bm25IndexCache.get(chunks);
  if (
    cached &&
    cached.length === n &&
    cached.firstRef === first &&
    cached.midRef === mid &&
    cached.lastRef === last &&
    cached.firstId === first.id &&
    cached.firstText === first.text &&
    cached.lastId === last.id &&
    cached.lastText === last.text
  ) {
    return cached;
  }

  const chunkIds = new Array<string>(n);
  const docLens = new Int32Array(n);
  const headingLowers = new Array<string>(n);
  const postings = new Map<string, number[]>();
  let totalLen = 0;

  for (let docIdx = 0; docIdx < n; docIdx += 1) {
    const meta = getChunkTokens(chunks[docIdx]);
    chunkIds[docIdx] = meta.id;
    docLens[docIdx] = meta.len;
    headingLowers[docIdx] = meta.headingLower;
    totalLen += meta.len;

    for (const [term, tf] of meta.freq) {
      let list = postings.get(term);
      if (list === undefined) {
        list = [docIdx, tf];
        postings.set(term, list);
      } else {
        list.push(docIdx, tf);
      }
    }
  }

  const index: Bm25InvertedIndex = {
    length: n,
    firstRef: first,
    midRef: mid,
    lastRef: last,
    firstId: first.id,
    firstText: first.text,
    lastId: last.id,
    lastText: last.text,
    avgDocLen: totalLen / Math.max(1, n),
    chunkIds,
    docLens,
    headingLowers,
    postings,
  };
  bm25IndexCache.set(chunks, index);
  return index;
}

export function scoreBm25(query: string, chunks: VaultChunk[]): Map<string, { score: number; matchedTerms: string[] }> {
  const results = new Map<string, { score: number; matchedTerms: string[] }>();
  const queryTerms = Array.from(new Set(tokenizeForBm25(query)));
  if (queryTerms.length === 0 || chunks.length === 0) return results;

  const index = getOrBuildBm25Index(chunks);
  const N = index.length;
  const denomAvg = Math.max(1, index.avgDocLen);
  const { docLens, headingLowers, postings, chunkIds } = index;

  // Use flat typed score array + sparse matched-term array for O(Q * df) with zero Map churn
  const scores = new Float64Array(N);
  const matchedByDoc = new Array<string[] | undefined>(N);
  const touchedDocs: number[] = [];

  for (let t = 0; t < queryTerms.length; t += 1) {
    const term = queryTerms[t];
    const posting = postings.get(term);
    if (posting === undefined) continue;

    const df = posting.length >>> 1;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));

    for (let p = 0; p < posting.length; p += 2) {
      const docIdx = posting[p];
      const tf = posting[p + 1];
      const tfNorm = (tf * 2.5) / (tf + 1.5 * (0.25 + (0.75 * docLens[docIdx]) / denomAvg));
      const contrib = idf * tfNorm * (headingLowers[docIdx].includes(term) ? 1.25 : 1);

      let terms = matchedByDoc[docIdx];
      if (terms === undefined) {
        terms = [term];
        matchedByDoc[docIdx] = terms;
        scores[docIdx] = contrib;
        touchedDocs.push(docIdx);
      } else {
        scores[docIdx] += contrib;
        terms.push(term);
      }
    }
  }

  // Preserve exact chunk-array insertion order for deterministic tie-breaking
  if (touchedDocs.length > 1) {
    touchedDocs.sort((a, b) => a - b);
  }
  for (let i = 0; i < touchedDocs.length; i += 1) {
    const docIdx = touchedDocs[i];
    const score = scores[docIdx];
    if (score > 0) {
      results.set(chunkIds[docIdx], { score, matchedTerms: matchedByDoc[docIdx]! });
    }
  }
  return results;
}

export function buildHighlightedSnippet(text: string, matchedTerms: string[], maxChars = 280): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const lower = clean.toLowerCase();
  let bestPos = 0;
  for (const term of matchedTerms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx >= 0) { bestPos = Math.max(0, idx - Math.floor(maxChars * 0.28)); break; }
  }
  const start = bestPos > 0 ? clean.indexOf(' ', bestPos) + 1 || bestPos : 0;
  const slice = clean.slice(start, start + maxChars).trim();
  return `${start > 0 ? '…' : ''}${slice}${start + maxChars < clean.length ? '…' : ''}`;
}

export interface HybridRetrieveOptions {
  topK?: number;
  scopedDocIds?: string[];
  rrfK?: number;
  vectorWeight?: number;
  lexicalWeight?: number;
  minScore?: number;
}

function getHybridDocumentPool(
  documents: VaultDocumentStored[],
  scopeSet: Set<string> | null,
): { docMap: Map<string, VaultDocumentStored>; pool: VaultChunk[] } {
  if (!scopeSet && documents.length > 0) {
    const cached = hybridPoolCache.get(documents);
    if (cached && cached.length === documents.length) {
      let valid = true;
      for (let i = 0; i < documents.length; i += 1) {
        const doc = documents[i];
        const snap = cached.docSnapshots[i];
        if (
          doc !== snap.doc ||
          doc.status !== snap.status ||
          doc.chunks !== snap.chunksRef ||
          doc.chunks.length !== snap.chunkLen
        ) {
          valid = false;
          break;
        }
      }
      if (valid) {
        return { docMap: cached.docMap, pool: cached.pool };
      }
    }
  }

  const docMap = new Map<string, VaultDocumentStored>();
  const pool: VaultChunk[] = [];
  const docSnapshots: HybridPoolCacheEntry['docSnapshots'] = !scopeSet ? new Array(documents.length) : [];

  for (let i = 0; i < documents.length; i += 1) {
    const doc = documents[i];
    if (!scopeSet) {
      docSnapshots[i] = {
        doc,
        status: doc.status,
        chunksRef: doc.chunks,
        chunkLen: doc.chunks.length,
      };
    }
    if (doc.status !== 'ready' || (scopeSet && !scopeSet.has(doc.id))) continue;
    docMap.set(doc.id, doc);
    for (let c = 0; c < doc.chunks.length; c += 1) {
      pool.push(doc.chunks[c]);
    }
  }

  if (!scopeSet && documents.length > 0) {
    hybridPoolCache.set(documents, {
      length: documents.length,
      docSnapshots,
      docMap,
      pool,
    });
  }

  return { docMap, pool };
}

export function hybridRetrieveChunks(
  query: string,
  documents: VaultDocumentStored[],
  queryEmbedding?: number[],
  options: HybridRetrieveOptions = {},
): VaultSearchHit[] {
  const topK = Math.max(1, Math.min(30, options.topK ?? 8));
  const rrfK = options.rrfK ?? 60;
  const vectorWeight = options.vectorWeight ?? 0.62;
  const lexicalWeight = options.lexicalWeight ?? 0.38;
  const scopeSet = options.scopedDocIds?.length ? new Set(options.scopedDocIds) : null;

  const { docMap, pool } = getHybridDocumentPool(documents, scopeSet);
  if (pool.length === 0) return [];

  const bm25Map = scoreBm25(query, pool);
  const bm25Ranked = Array.from(bm25Map.entries()).sort((a, b) => b[1].score - a[1].score);
  const bm25RankIndex = new Map<string, number>(bm25Ranked.map(([id], idx) => [id, idx + 1]));
  const maxBm25 = bm25Ranked[0]?.[1].score ?? 1;

  const vectorScores = new Map<string, number>();
  if (Array.isArray(queryEmbedding) && queryEmbedding.length > 0) {
    const qLen = queryEmbedding.length;
    let qNormSq = 0;
    for (let i = 0; i < qLen; i += 1) qNormSq += queryEmbedding[i] * queryEmbedding[i];
    const qNorm = Math.sqrt(qNormSq);
    if (qNorm > 0 && Number.isFinite(qNorm)) {
      for (let c = 0; c < pool.length; c += 1) {
        const chunk = pool[c];
        const emb = chunk.embedding;
        if (emb && emb.length === qLen) {
          let dot = 0;
          let bNormSq = 0;
          for (let i = 0; i < qLen; i += 1) {
            const qv = queryEmbedding[i];
            const bv = emb[i];
            dot += qv * bv;
            bNormSq += bv * bv;
          }
          const denom = qNorm * Math.sqrt(bNormSq);
          const sim = denom === 0 || !Number.isFinite(denom) ? 0 : dot / denom;
          if (sim > 0.05) vectorScores.set(chunk.id, sim);
        }
      }
    }
  }
  const vectorRanked = Array.from(vectorScores.entries()).sort((a, b) => b[1] - a[1]);
  const vectorRankIndex = new Map<string, number>(vectorRanked.map(([id], idx) => [id, idx + 1]));

  const usingVectors = vectorRanked.length > 0;
  const effVecWeight = usingVectors ? vectorWeight : 0;
  const effLexWeight = usingVectors ? lexicalWeight : 1;
  const maxPossibleRrf = (effVecWeight + effLexWeight) / (rrfK + 1);

  const scored: Array<{ chunk: VaultChunk; rrfScore: number; vectorScore: number; lexicalNorm: number; matchedTerms: string[] }> = [];
  for (const chunk of pool) {
    const vRank = vectorRankIndex.get(chunk.id);
    const lRank = bm25RankIndex.get(chunk.id);
    if (vRank === undefined && lRank === undefined) continue;
    const vSim = vectorScores.get(chunk.id) ?? 0;
    const lexEntry = bm25Map.get(chunk.id);
    const lexNorm = lexEntry ? lexEntry.score / Math.max(0.0001, maxBm25) : 0;
    const rrfScore = (vRank !== undefined ? effVecWeight / (rrfK + vRank) : 0) + (lRank !== undefined ? effLexWeight / (rrfK + lRank) : 0);
    const rrfNorm = Math.min(1, rrfScore / Math.max(0.0001, maxPossibleRrf));
    const blended = usingVectors ? 0.55 * rrfNorm + 0.3 * Math.max(0, vSim) + 0.15 * lexNorm : 0.6 * rrfNorm + 0.4 * lexNorm;
    if (options.minScore && blended < options.minScore) continue;
    scored.push({
      chunk,
      rrfScore: blended,
      vectorScore: Number(vSim.toFixed(4)),
      lexicalNorm: Number(lexNorm.toFixed(4)),
      matchedTerms: lexEntry?.matchedTerms ?? [],
    });
  }

  scored.sort((a, b) => b.rrfScore - a.rrfScore);
  return scored.slice(0, topK).map((entry, idx) => {
    const doc = docMap.get(entry.chunk.docId)!;
    return {
      chunkId: entry.chunk.id,
      docId: entry.chunk.docId,
      docTitle: doc.title,
      filename: doc.filename,
      kind: doc.kind,
      pageNumber: entry.chunk.pageNumber,
      sectionHeading: entry.chunk.sectionHeading,
      text: entry.chunk.text,
      snippet: buildHighlightedSnippet(entry.chunk.text, entry.matchedTerms),
      hybridScore: Number(Math.min(0.999, entry.rrfScore).toFixed(3)),
      vectorScore: entry.vectorScore,
      lexicalScore: entry.lexicalNorm,
      rrfRank: idx + 1,
      matchedTerms: entry.matchedTerms,
      tokenEstimate: entry.chunk.tokenEstimate,
      isTableChunk: entry.chunk.isTableChunk,
    };
  });
}

export function toPublicDocumentSummary(doc: VaultDocumentStored): VaultDocumentSummary {
  const { pages: _p, tables: _t, metrics: _m, chunks: _c, ...summary } = doc;
  return summary;
}

export function toPublicDocumentDetail(doc: VaultDocumentStored): VaultDocumentDetail {
  return {
    ...toPublicDocumentSummary(doc),
    pages: doc.pages,
    tables: doc.tables,
    metrics: doc.metrics,
    chunks: doc.chunks.map(({ embedding, ...rest }) => ({
      ...rest,
      hasEmbedding: Array.isArray(embedding) && embedding.length > 0,
      embeddingDim: Array.isArray(embedding) ? embedding.length : 0,
    })),
  };
}

export function formatVaultEvidenceForCouncil(
  hits: VaultSearchHit[],
  query: string,
  startingOrdinal: number,
  retrievedAtIso: string,
): EvidenceRecord[] {
  return hits.map((hit, idx) => {
    const facts = hit.text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length >= 24 && !s.startsWith('| ---')).slice(0, 4);
    return {
      id: `ev-${startingOrdinal + idx}`,
      provider: 'vault_rag',
      query,
      url: `vault://${hit.docId}#p${hit.pageNumber}`,
      title: `${hit.docTitle} — ${hit.sectionHeading} (p. ${hit.pageNumber})`,
      rawSnippet: hit.snippet,
      fullTextExcerpt: hit.text,
      pageWordCount: countWords(hit.text),
      extractedFacts: facts.length > 0 ? facts : [hit.snippet],
      retrievedBy: 'vault-rag-retriever',
      retrievedAt: retrievedAtIso,
      vaultDocId: hit.docId,
      vaultPageNumber: hit.pageNumber,
      vaultChunkId: hit.chunkId,
    };
  });
}
