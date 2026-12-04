import type { EvidenceRecord } from './types';

export type VaultDocumentKind =
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'image'
  | 'markdown'
  | 'csv'
  | 'json'
  | 'text';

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

export const MAX_VAULT_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per document
export const MAX_VAULT_BATCH_FILES = 5;

interface AllowedFormatSpec {
  ext: string;
  kind: VaultDocumentKind;
  canonicalMime: string;
  acceptedMimes: string[];
  needsMultimodalOcr: boolean;
}

const ALLOWED_FORMATS: AllowedFormatSpec[] = [
  {
    ext: '.pdf',
    kind: 'pdf',
    canonicalMime: 'application/pdf',
    acceptedMimes: ['application/pdf', 'application/x-pdf', 'application/octet-stream'],
    needsMultimodalOcr: true,
  },
  {
    ext: '.docx',
    kind: 'docx',
    canonicalMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    acceptedMimes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/msword',
      'application/octet-stream',
    ],
    needsMultimodalOcr: true,
  },
  {
    ext: '.xlsx',
    kind: 'xlsx',
    canonicalMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    acceptedMimes: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'application/octet-stream',
    ],
    needsMultimodalOcr: true,
  },
  {
    ext: '.pptx',
    kind: 'pptx',
    canonicalMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    acceptedMimes: [
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.ms-powerpoint',
      'application/octet-stream',
    ],
    needsMultimodalOcr: true,
  },
  {
    ext: '.png',
    kind: 'image',
    canonicalMime: 'image/png',
    acceptedMimes: ['image/png', 'application/octet-stream'],
    needsMultimodalOcr: true,
  },
  {
    ext: '.jpg',
    kind: 'image',
    canonicalMime: 'image/jpeg',
    acceptedMimes: ['image/jpeg', 'image/jpg', 'application/octet-stream'],
    needsMultimodalOcr: true,
  },
  {
    ext: '.jpeg',
    kind: 'image',
    canonicalMime: 'image/jpeg',
    acceptedMimes: ['image/jpeg', 'image/jpg', 'application/octet-stream'],
    needsMultimodalOcr: true,
  },
  {
    ext: '.webp',
    kind: 'image',
    canonicalMime: 'image/webp',
    acceptedMimes: ['image/webp', 'application/octet-stream'],
    needsMultimodalOcr: true,
  },
  {
    ext: '.md',
    kind: 'markdown',
    canonicalMime: 'text/markdown',
    acceptedMimes: ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream'],
    needsMultimodalOcr: false,
  },
  {
    ext: '.markdown',
    kind: 'markdown',
    canonicalMime: 'text/markdown',
    acceptedMimes: ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream'],
    needsMultimodalOcr: false,
  },
  {
    ext: '.csv',
    kind: 'csv',
    canonicalMime: 'text/csv',
    acceptedMimes: ['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain', 'application/octet-stream'],
    needsMultimodalOcr: false,
  },
  {
    ext: '.json',
    kind: 'json',
    canonicalMime: 'application/json',
    acceptedMimes: ['application/json', 'text/json', 'text/plain', 'application/octet-stream'],
    needsMultimodalOcr: false,
  },
  {
    ext: '.txt',
    kind: 'text',
    canonicalMime: 'text/plain',
    acceptedMimes: ['text/plain', 'application/octet-stream'],
    needsMultimodalOcr: false,
  },
];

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
  const base = raw
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return 'untitled-document.txt';
  return base.length > 140 ? base.slice(0, 140).trim() : base;
}

export function validateUploadedDocumentMeta(
  filename: string,
  mimeType: string | undefined,
  sizeBytes: number,
): ValidatedDocumentMeta | RejectedDocumentMeta {
  const safeFilename = sanitizeDisplayFilename(filename);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, error: `File "${safeFilename}" is empty.` };
  }
  if (sizeBytes > MAX_VAULT_FILE_BYTES) {
    return {
      ok: false,
      error: `File "${safeFilename}" exceeds the 25 MB upload limit.`,
    };
  }

  const lower = safeFilename.toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  const ext = lastDot >= 0 ? lower.slice(lastDot) : '';
  const spec = ALLOWED_FORMATS.find((f) => f.ext === ext);
  if (!spec) {
    return {
      ok: false,
      error: `Unsupported file type "${ext || 'unknown'}". Supported formats: PDF, DOCX, XLSX, PPTX, PNG/JPG/WEBP, Markdown, CSV, JSON, and TXT.`,
    };
  }

  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (cleanMime && !spec.acceptedMimes.includes(cleanMime)) {
    return {
      ok: false,
      error: `MIME type "${cleanMime}" does not match extension "${ext}" for "${safeFilename}".`,
    };
  }

  return {
    ok: true,
    safeFilename,
    extension: spec.ext,
    kind: spec.kind,
    canonicalMime: spec.canonicalMime,
    needsMultimodalOcr: spec.needsMultimodalOcr,
  };
}

export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

export function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

export function deriveDocumentTitleFromFilename(filename: string): string {
  const safe = sanitizeDisplayFilename(filename);
  const withoutExt = safe.replace(/\.[^.]+$/, '');
  const spaced = withoutExt.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spaced) return 'Research Document';
  return spaced.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/**
 * Parses CSV lines respecting quoted fields and escaped double-quotes.
 */
export function parseCsvRows(csvText: string, maxRows = 500): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  const normalized = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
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
    } else {
      cell += ch;
    }
  }
  if (rows.length < maxRows && (cell.length > 0 || row.length > 0)) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

export function formatTableAsMarkdown(headers: string[], rows: string[][], maxRows = 80): string {
  if (headers.length === 0) return '';
  const sanitizeCell = (v: string) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
  const cleanHeaders = headers.map(sanitizeCell);
  const divider = cleanHeaders.map(() => '---');
  const bodyLines = rows.slice(0, maxRows).map((r) => {
    const padded = cleanHeaders.map((_, idx) => sanitizeCell(r[idx] ?? ''));
    return `| ${padded.join(' | ')} |`;
  });
  return [`| ${cleanHeaders.join(' | ')} |`, `| ${divider.join(' | ')} |`, ...bodyLines].join('\n');
}

export function parsePlainDocumentIntoPages(
  rawText: string,
  kind: VaultDocumentKind,
  title: string,
): { pages: VaultOcrPage[]; tables: VaultExtractedTable[] } {
  const cleaned = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!cleaned) {
    return {
      pages: [{ pageNumber: 1, heading: title, text: '', wordCount: 0 }],
      tables: [],
    };
  }

  if (kind === 'csv') {
    const allRows = parseCsvRows(cleaned, 400);
    if (allRows.length === 0) {
      return {
        pages: [{ pageNumber: 1, heading: title, text: cleaned, wordCount: countWords(cleaned) }],
        tables: [],
      };
    }
    const headers = allRows[0];
    const dataRows = allRows.slice(1);
    const table: VaultExtractedTable = {
      id: 'tbl-1',
      title: `${title} (${dataRows.length} rows)`,
      pageNumber: 1,
      headers,
      rows: dataRows.slice(0, 120),
    };

    const pageSize = 40;
    const pages: VaultOcrPage[] = [];
    for (let start = 0; start < Math.max(1, dataRows.length); start += pageSize) {
      const slice = dataRows.slice(start, start + pageSize);
      const md = formatTableAsMarkdown(headers, slice, pageSize);
      const pageNum = pages.length + 1;
      const heading =
        dataRows.length > pageSize
          ? `${title} — Rows ${start + 1}–${start + slice.length}`
          : title;
      pages.push({
        pageNumber: pageNum,
        heading,
        text: `## ${heading}\n\n${md}`,
        wordCount: countWords(md),
        hasTables: true,
      });
    }
    return { pages, tables: [table] };
  }

  if (kind === 'json') {
    let formatted = cleaned;
    const tables: VaultExtractedTable[] = [];
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      formatted = JSON.stringify(parsed, null, 2);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
        const keySet = new Set<string>();
        for (const item of parsed.slice(0, 50)) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            for (const k of Object.keys(item as Record<string, unknown>)) keySet.add(k);
          }
        }
        const headers = Array.from(keySet).slice(0, 12);
        if (headers.length > 0) {
          const rows = parsed.slice(0, 100).map((item) => {
            const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
            return headers.map((h) => {
              const v = rec[h];
              return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
            });
          });
          tables.push({
            id: 'tbl-1',
            title: `${title} Structured Records`,
            pageNumber: 1,
            headers,
            rows,
          });
        }
      }
    } catch {
      // Keep raw text if malformed JSON
    }

    const lines = formatted.split('\n');
    const pages: VaultOcrPage[] = [];
    const linesPerPage = 120;
    for (let i = 0; i < lines.length; i += linesPerPage) {
      const text = lines.slice(i, i + linesPerPage).join('\n');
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

  // Markdown / Plain text: check for explicit form-feed or [Page N] markers first
  const explicitSplits = cleaned.split(/\f|(?=^\[Page\s+\d+\])/im).map((s) => s.trim()).filter(Boolean);
  const rawSegments: string[] = explicitSplits.length > 1 ? explicitSplits : [];

  if (rawSegments.length === 0) {
    // Split long text into ~600-word logical pages preserving paragraph / heading boundaries
    const blocks = cleaned.split(/\n{2,}/);
    let current = '';
    let currentWords = 0;
    for (const block of blocks) {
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
    const pageNum = idx + 1;
    const headingMatch = seg.match(/^#{1,3}\s+(.+)$/m);
    const heading = headingMatch ? headingMatch[1].trim() : idx === 0 ? title : `Section ${pageNum}`;
    const hasMdTable = /^\|.+\|\s*\n\|\s*[-:| ]+\|/m.test(seg);
    if (hasMdTable) {
      const extracted = extractMarkdownTablesFromText(seg, pageNum, tables.length);
      tables.push(...extracted);
    }
    return {
      pageNumber: pageNum,
      heading,
      text: seg,
      wordCount: countWords(seg),
      hasTables: hasMdTable,
    };
  });

  return { pages, tables };
}

export function extractMarkdownTablesFromText(
  text: string,
  pageNumber: number,
  existingCount = 0,
): VaultExtractedTable[] {
  const tables: VaultExtractedTable[] = [];
  const lines = text.split('\n');
  let i = 0;
  let lastHeading = `Table (Page ${pageNumber})`;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    const hMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (hMatch) {
      lastHeading = hMatch[1].trim();
      i += 1;
      continue;
    }

    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())
    ) {
      const parsePipeRow = (line: string) =>
        line
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parsePipeRow(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parsePipeRow(lines[i]));
        i += 1;
      }
      if (headers.length >= 2 && rows.length > 0) {
        tables.push({
          id: `tbl-${existingCount + tables.length + 1}`,
          title: lastHeading,
          pageNumber,
          headers,
          rows,
        });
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

/**
 * Structure-aware recursive semantic chunker that respects page boundaries,
 * section headings, and Markdown tables while maintaining sliding-window overlap.
 */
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

  const pushChunk = (
    pageNumber: number,
    sectionHeading: string,
    text: string,
    charStart: number,
    isTableChunk = false,
  ) => {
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
    const paragraphs = pageText.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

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

    for (const para of paragraphs) {
      const headingMatch = para.match(/^#{1,4}\s+(.+)$/);
      if (headingMatch) {
        if (buffer.trim().length >= minChunkChars) {
          flushBuffer(false);
        }
        currentHeading = headingMatch[1].trim();
        buffer = buffer ? `${buffer}\n\n${para}` : para;
        runningCharOffset += para.length + 2;
        continue;
      }

      // If single paragraph exceeds targetChars (e.g., dense OCR block), split by sentence boundaries
      if (para.length > targetChars * 1.25) {
        if (buffer.trim().length >= minChunkChars) {
          flushBuffer(true);
        }
        const sentences = para.split(/(?<=[.!?])\s+/);
        for (const sentence of sentences) {
          if (buffer.length + sentence.length + 1 > targetChars && buffer.trim().length >= minChunkChars) {
            flushBuffer(true);
          }
          buffer = buffer ? `${buffer} ${sentence}` : sentence;
        }
        runningCharOffset += para.length + 2;
        continue;
      }

      if (buffer.length + para.length + 2 > targetChars && buffer.trim().length >= minChunkChars) {
        flushBuffer(true);
      }

      buffer = buffer ? `${buffer}\n\n${para}` : para;
      runningCharOffset += para.length + 2;
    }

    if (buffer.trim()) {
      flushBuffer(false);
    }
  }

  // Add dedicated structured table chunks so quantitative lookups directly match table rows
  for (const tbl of tables) {
    if (tbl.headers.length === 0 || tbl.rows.length === 0) continue;
    const md = formatTableAsMarkdown(tbl.headers, tbl.rows, 60);
    const tableText = `Extracted Table: ${tbl.title} (Page ${tbl.pageNumber})\n\n${md}`;
    pushChunk(tbl.pageNumber, `Table · ${tbl.title}`, tableText, runningCharOffset, true);
    runningCharOffset += tableText.length + 2;
  }

  return chunks;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'are', 'was', 'were',
  'will', 'have', 'has', 'had', 'not', 'but', 'what', 'which', 'when', 'where',
  'who', 'how', 'why', 'into', 'onto', 'over', 'under', 'about', 'above', 'below',
  'between', 'through', 'during', 'before', 'after', 'than', 'then', 'there',
  'their', 'they', 'them', 'these', 'those', 'your', 'our', 'can', 'could',
  'should', 'would', 'may', 'might', 'must', 'also', 'such', 'more', 'most',
  'some', 'any', 'all', 'each', 'other', 'only', 'very', 'just', 'been', 'being',
]);

export function tokenizeForBm25(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9%$./+-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[./+-]+|[./+-]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return raw;
}

export function cosineSimilarity(a: number[] | undefined, b: number[] | undefined): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0 || !Number.isFinite(denom)) return 0;
  return dot / denom;
}

export function scoreBm25(
  query: string,
  chunks: VaultChunk[],
): Map<string, { score: number; matchedTerms: string[] }> {
  const results = new Map<string, { score: number; matchedTerms: string[] }>();
  const queryTerms = Array.from(new Set(tokenizeForBm25(query)));
  if (queryTerms.length === 0 || chunks.length === 0) return results;

  const tokenizedDocs = chunks.map((chunk) => {
    const bodyTokens = tokenizeForBm25(`${chunk.docTitle} ${chunk.sectionHeading} ${chunk.text}`);
    const freq = new Map<string, number>();
    for (const tok of bodyTokens) {
      freq.set(tok, (freq.get(tok) ?? 0) + 1);
    }
    return { chunk, len: bodyTokens.length, freq };
  });

  const N = tokenizedDocs.length;
  const avgDocLen =
    tokenizedDocs.reduce((sum, d) => sum + d.len, 0) / Math.max(1, N);

  const docFreq = new Map<string, number>();
  for (const term of queryTerms) {
    let df = 0;
    for (const doc of tokenizedDocs) {
      if (doc.freq.has(term)) df += 1;
    }
    docFreq.set(term, df);
  }

  const k1 = 1.5;
  const b = 0.75;

  for (const doc of tokenizedDocs) {
    let score = 0;
    const matched: string[] = [];
    const headingLower = `${doc.chunk.docTitle} ${doc.chunk.sectionHeading}`.toLowerCase();

    for (const term of queryTerms) {
      const tf = doc.freq.get(term) ?? 0;
      if (tf === 0) continue;
      matched.push(term);
      const df = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const tfNorm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.len) / Math.max(1, avgDocLen)));
      let termScore = idf * tfNorm;
      if (headingLower.includes(term)) {
        termScore *= 1.25;
      }
      score += termScore;
    }

    if (score > 0) {
      results.set(doc.chunk.id, { score, matchedTerms: matched });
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
    if (idx >= 0) {
      bestPos = Math.max(0, idx - Math.floor(maxChars * 0.28));
      break;
    }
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

/**
 * Hybrid Dense Vector + BM25 Lexical Retrieval using Reciprocal Rank Fusion (RRF).
 * Automatically handles partial or missing vector embeddings cleanly.
 */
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

  const scopeSet =
    options.scopedDocIds && options.scopedDocIds.length > 0
      ? new Set(options.scopedDocIds)
      : null;

  const docMap = new Map<string, VaultDocumentStored>();
  const pool: VaultChunk[] = [];
  for (const doc of documents) {
    if (doc.status !== 'ready') continue;
    if (scopeSet && !scopeSet.has(doc.id)) continue;
    docMap.set(doc.id, doc);
    for (const chunk of doc.chunks) {
      pool.push(chunk);
    }
  }

  if (pool.length === 0) return [];

  // 1. Lexical BM25 ranking
  const bm25Map = scoreBm25(query, pool);
  const bm25Ranked = Array.from(bm25Map.entries()).sort((a, b) => b[1].score - a[1].score);
  const bm25RankIndex = new Map<string, number>();
  bm25Ranked.forEach(([id], idx) => bm25RankIndex.set(id, idx + 1));
  const maxBm25 = bm25Ranked.length > 0 ? bm25Ranked[0][1].score : 1;

  // 2. Dense vector cosine ranking (if queryEmbedding & chunk embeddings exist)
  const hasQueryVector = Array.isArray(queryEmbedding) && queryEmbedding.length > 0;
  const vectorScores = new Map<string, number>();
  if (hasQueryVector) {
    for (const chunk of pool) {
      if (chunk.embedding && chunk.embedding.length === queryEmbedding.length) {
        const sim = cosineSimilarity(queryEmbedding, chunk.embedding);
        if (sim > 0.05) {
          vectorScores.set(chunk.id, sim);
        }
      }
    }
  }
  const vectorRanked = Array.from(vectorScores.entries()).sort((a, b) => b[1] - a[1]);
  const vectorRankIndex = new Map<string, number>();
  vectorRanked.forEach(([id], idx) => vectorRankIndex.set(id, idx + 1));

  const usingVectors = vectorRanked.length > 0;
  const effVecWeight = usingVectors ? vectorWeight : 0;
  const effLexWeight = usingVectors ? lexicalWeight : 1;

  // 3. Reciprocal Rank Fusion (RRF) + tie-breaking normalized similarity
  const scored: Array<{
    chunk: VaultChunk;
    rrfScore: number;
    vectorScore: number;
    lexicalNorm: number;
    matchedTerms: string[];
  }> = [];

  for (const chunk of pool) {
    const vRank = vectorRankIndex.get(chunk.id);
    const lRank = bm25RankIndex.get(chunk.id);
    if (vRank === undefined && lRank === undefined) continue;

    const vSim = vectorScores.get(chunk.id) ?? 0;
    const lexEntry = bm25Map.get(chunk.id);
    const lexNorm = lexEntry ? lexEntry.score / Math.max(0.0001, maxBm25) : 0;

    const vRrf = vRank !== undefined ? effVecWeight / (rrfK + vRank) : 0;
    const lRrf = lRank !== undefined ? effLexWeight / (rrfK + lRank) : 0;
    const rrfScore = vRrf + lRrf;

    // Normalize into intuitive 0..1 relevance scale combining RRF rank + direct signal
    const maxPossibleRrf = (effVecWeight + effLexWeight) / (rrfK + 1);
    const rrfNorm = Math.min(1, rrfScore / Math.max(0.0001, maxPossibleRrf));
    const blended = usingVectors
      ? 0.55 * rrfNorm + 0.30 * Math.max(0, vSim) + 0.15 * lexNorm
      : 0.6 * rrfNorm + 0.4 * lexNorm;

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

/**
 * Converts top retrieved Knowledge Vault passages into first-class EvidenceRecord entries
 * so Deep Research Scouts and Lead Authors cite user-uploaded documents as [ev-N].
 */
export function formatVaultEvidenceForCouncil(
  hits: VaultSearchHit[],
  query: string,
  startingOrdinal: number,
  retrievedAtIso: string,
): EvidenceRecord[] {
  return hits.map((hit, idx) => {
    const id = `ev-${startingOrdinal + idx}`;
    const facts = hit.text
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 24 && !s.startsWith('| ---'))
      .slice(0, 4);

    return {
      id,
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
