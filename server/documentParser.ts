import path from 'node:path';
import { createRequire } from 'node:module';
import * as mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type { LibraryDocumentKind, PdfBbox } from '../src/council/types';
import {
  chunkDocumentStructured,
  countWords,
  deriveDocumentTitleFromFilename,
  formatTableAsMarkdown,
  parsePlainDocumentIntoPages,
  type VaultDocumentKind,
  type VaultExtractedMetric,
  type VaultExtractedTable,
} from '../src/council/ragCore';
import type { LibraryChunkRecord, LibraryPageRecord } from './libraryDb';

const require = createRequire(import.meta.url);

export interface TextLineSpan {
  text: string;
  charStart: number;
  charEnd: number;
  bbox: PdfBbox;
}

export interface ParsedPageWithSpans extends LibraryPageRecord {
  lineSpans?: TextLineSpan[];
  isLikelyScanned?: boolean;
}

export interface ParsedDocumentOutput {
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  kind: LibraryDocumentKind;
  mimeType: string;
  executiveSummary: string;
  keyPoints: string[];
  entities: string[];
  tags: string[];
  metrics: VaultExtractedMetric[];
  tables: VaultExtractedTable[];
  pages: ParsedPageWithSpans[];
  chunks: LibraryChunkRecord[];
  ocrEngine: string;
  scannedPageNumbers: number[];
}

export interface ParseDocumentOptions {
  filename: string;
  mimeType?: string;
  docId: string;
  /** Optional per-page scanned OCR callback (only called when a PDF page has <30 chars of text). */
  scannedPageOcrFallback?: (params: {
    buffer: Buffer;
    filename: string;
    mimeType: string;
    scannedPages: number[];
  }) => Promise<Map<number, string> | null>;
  /** Optional image OCR callback when parsing raw image files. */
  imageOcrFallback?: (params: {
    buffer: Buffer;
    filename: string;
    mimeType: string;
  }) => Promise<{ text: string; title?: string; summary?: string; engine: string } | null>;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Number(n.toFixed(4))));
}

export function inferLibraryDocumentKind(filename: string, mimeType = ''): {
  kind: LibraryDocumentKind;
  vaultKind: VaultDocumentKind;
  canonicalMime: string;
} {
  const ext = path.extname(filename).toLowerCase();
  const mime = mimeType.toLowerCase();

  if (ext === '.pdf' || mime === 'application/pdf') {
    return { kind: 'pdf', vaultKind: 'pdf', canonicalMime: 'application/pdf' };
  }
  if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return {
      kind: 'docx',
      vaultKind: 'docx',
      canonicalMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  if (
    ext === '.xlsx' ||
    ext === '.xls' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mime === 'application/vnd.ms-excel'
  ) {
    return {
      kind: 'xlsx',
      vaultKind: 'xlsx',
      canonicalMime:
        ext === '.xls'
          ? 'application/vnd.ms-excel'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }
  if (
    ext === '.pptx' ||
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) {
    return {
      kind: 'pptx',
      vaultKind: 'pptx',
      canonicalMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    };
  }
  if (ext === '.csv' || ext === '.tsv' || mime === 'text/csv' || mime === 'text/tab-separated-values') {
    return { kind: 'csv', vaultKind: 'csv', canonicalMime: 'text/csv' };
  }
  if (ext === '.md' || ext === '.markdown' || mime === 'text/markdown') {
    return { kind: 'markdown', vaultKind: 'markdown', canonicalMime: 'text/markdown' };
  }
  if (ext === '.html' || ext === '.htm' || mime === 'text/html') {
    return { kind: 'html', vaultKind: 'text', canonicalMime: 'text/html' };
  }
  if (ext === '.json' || mime === 'application/json') {
    return { kind: 'text', vaultKind: 'json', canonicalMime: 'application/json' };
  }
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || mime.startsWith('image/')) {
    const imgMime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : mime.startsWith('image/')
            ? mime
            : 'image/jpeg';
    return { kind: 'image', vaultKind: 'image', canonicalMime: imgMime };
  }
  return { kind: 'text', vaultKind: 'text', canonicalMime: mime || 'text/plain' };
}

function mergeLineBboxes(boxes: PdfBbox[], maxBoxes = 6): PdfBbox[] {
  if (boxes.length === 0) return [];
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: PdfBbox[] = [];

  for (const box of sorted) {
    const last = groups[groups.length - 1];
    // Merge adjacent lines into paragraph blocks if vertically close and overlapping horizontally
    if (
      last &&
      last.page === box.page &&
      box.y - (last.y + last.h) <= Math.max(0.022, last.h * 1.4) &&
      box.x <= last.x + last.w + 0.15 &&
      last.x <= box.x + box.w + 0.15
    ) {
      const x0 = Math.min(last.x, box.x);
      const y0 = Math.min(last.y, box.y);
      const x1 = Math.max(last.x + last.w, box.x + box.w);
      const y1 = Math.max(last.y + last.h, box.y + box.h);
      last.x = clamp01(x0);
      last.y = clamp01(y0);
      last.w = clamp01(x1 - x0);
      last.h = clamp01(y1 - y0);
    } else {
      groups.push({ ...box });
    }
  }

  if (groups.length <= maxBoxes) return groups;
  // Collapse into a single enclosing box if too fragmented
  const page = groups[0].page;
  const x0 = Math.min(...groups.map((g) => g.x));
  const y0 = Math.min(...groups.map((g) => g.y));
  const x1 = Math.max(...groups.map((g) => g.x + g.w));
  const y1 = Math.max(...groups.map((g) => g.y + g.h));
  return [{ x: clamp01(x0), y: clamp01(y0), w: clamp01(x1 - x0), h: clamp01(y1 - y0), page }];
}

function attachBboxesToChunks(
  chunks: LibraryChunkRecord[],
  pages: ParsedPageWithSpans[],
): LibraryChunkRecord[] {
  const pageByNum = new Map<number, ParsedPageWithSpans>();
  for (const p of pages) pageByNum.set(p.pageNumber, p);

  return chunks.map((chunk) => {
    const page = pageByNum.get(chunk.pageNumber);
    if (!page || !page.lineSpans || page.lineSpans.length === 0) {
      return chunk;
    }

    const matchedBoxes: PdfBbox[] = [];
    const chunkNorm = chunk.text.replace(/\s+/g, ' ').trim();
    const probePrefix = chunkNorm.slice(0, 72).toLowerCase();
    const probeSuffix = chunkNorm.slice(-72).toLowerCase();

    // First try substring matching of lines that belong to this chunk
    let startIdx = -1;
    let endIdx = -1;
    const lowerChunk = chunkNorm.toLowerCase();

    for (let i = 0; i < page.lineSpans.length; i += 1) {
      const lineText = page.lineSpans[i].text.replace(/\s+/g, ' ').trim().toLowerCase();
      if (lineText.length < 3) continue;
      if (lowerChunk.includes(lineText) || (probePrefix.length >= 12 && lineText.includes(probePrefix.slice(0, 24)))) {
        if (startIdx === -1) startIdx = i;
        endIdx = i;
      } else if (probeSuffix.length >= 12 && lineText.includes(probeSuffix.slice(-24))) {
        endIdx = i;
      }
    }

    if (startIdx !== -1 && endIdx >= startIdx) {
      for (let i = startIdx; i <= endIdx; i += 1) {
        matchedBoxes.push(page.lineSpans[i].bbox);
      }
    } else {
      // Fallback: pick spans whose words overlap with the chunk
      const chunkWords = new Set(
        lowerChunk
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 4),
      );
      for (const span of page.lineSpans) {
        const spanWords = span.text
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 4);
        const hits = spanWords.filter((w) => chunkWords.has(w)).length;
        if (hits >= Math.min(2, spanWords.length) && hits > 0) {
          matchedBoxes.push(span.bbox);
        }
      }
    }

    if (matchedBoxes.length === 0) {
      // Last-resort: union of all line spans on that page
      const fallback = mergeLineBboxes(
        page.lineSpans.slice(0, 12).map((s) => s.bbox),
        1,
      );
      return { ...chunk, bboxes: fallback, bbox: fallback[0] };
    }

    const merged = mergeLineBboxes(matchedBoxes, 6);
    return {
      ...chunk,
      bboxes: merged,
      bbox: merged[0],
    };
  });
}

// ── Optional Docling Sidecar ──────────────────────────────────────────────────

async function tryParseWithDoclingSidecar(
  buffer: Buffer,
  filename: string,
  mimeType: string,
): Promise<{ pages: ParsedPageWithSpans[]; title?: string } | null> {
  const baseUrl = process.env.DOCLING_API_URL?.trim();
  if (!baseUrl) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
    const endpoint = `${baseUrl.replace(/\/+$/, '')}/v1/convert/file`;
    const res = await fetch(endpoint, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      document?: { md_content?: string; text_content?: string; name?: string };
      md_content?: string;
    };
    const md = data.document?.md_content || data.md_content || data.document?.text_content || '';
    if (!md.trim()) return null;
    const parsed = parsePlainDocumentIntoPages(md, 'markdown', deriveDocumentTitleFromFilename(filename));
    return {
      title: data.document?.name,
      pages: parsed.pages.map((p) => ({ ...p })),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── Local PDF Parsing via pdfjs-dist (legacy Node build) ──────────────────────

interface PdfJsTextItemLike {
  str?: string;
  width?: number;
  height?: number;
  transform?: number[];
  hasEOL?: boolean;
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null = null;

async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsPromise;
}

function getStandardFontDataUrl(): string | undefined {
  try {
    const pkgPath = require.resolve('pdfjs-dist/package.json');
    const dir = path.join(path.dirname(pkgPath), 'standard_fonts');
    return `${dir.replace(/\\/g, '/')}/`;
  } catch {
    return undefined;
  }
}

export async function parsePdfBufferLocally(
  buffer: Buffer,
  filename: string,
): Promise<{
  pages: ParsedPageWithSpans[];
  title?: string;
  authors: string[];
  year?: number;
  scannedPageNumbers: number[];
}> {
  const pdfjs = await getPdfJs();
  const standardFontDataUrl = getStandardFontDataUrl();
  const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
    ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
  });

  const pdfDoc = await loadingTask.promise;
  try {
    let metaTitle: string | undefined;
    let metaAuthors: string[] = [];
    let metaYear: number | undefined;

    try {
      const meta = await pdfDoc.getMetadata();
      const info = (meta?.info ?? {}) as Record<string, unknown>;
      if (typeof info.Title === 'string' && info.Title.trim().length >= 3) {
        const cleaned = info.Title.trim();
        if (!/^microsoft word|^untitled|^document\d*$/i.test(cleaned)) {
          metaTitle = cleaned;
        }
      }
      if (typeof info.Author === 'string' && info.Author.trim()) {
        metaAuthors = info.Author.split(/[;,]|(?:\sand\s)/i)
          .map((a) => a.trim())
          .filter((a) => a.length >= 2)
          .slice(0, 12);
      }
      const dateStr = String(info.CreationDate ?? info.ModDate ?? '');
      const yrMatch = dateStr.match(/(?:D:)?(19|20)\d{2}/);
      if (yrMatch) {
        const y = Number(yrMatch[0].replace(/^D:/, ''));
        if (y >= 1900 && y <= 2100) metaYear = y;
      }
    } catch {
      // metadata optional
    }

    const pages: ParsedPageWithSpans[] = [];
    const scannedPageNumbers: number[] = [];

    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const pageW = Math.max(1, viewport.width);
      const pageH = Math.max(1, viewport.height);

      const textContent = await page.getTextContent();
      const rawItems = (textContent.items ?? []) as PdfJsTextItemLike[];

      interface PositionedItem {
        str: string;
        x0: number;
        x1: number;
        yTop: number;
        yBottom: number;
        fontH: number;
      }

      const positioned: PositionedItem[] = [];
      for (const item of rawItems) {
        if (typeof item.str !== 'string') continue;
        const text = item.str;
        if (!text.trim()) continue;
        const tf = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform : [10, 0, 0, 10, 0, 0];
        const tx = Number(tf[4]) || 0;
        const ty = Number(tf[5]) || 0;
        const fontH = Math.max(4, Math.hypot(Number(tf[2]) || 0, Number(tf[3]) || 0) || Number(item.height) || 10);
        const itemW = Math.max(2, Number(item.width) || text.length * fontH * 0.45);

        const yTop = pageH - (ty + fontH * 0.92);
        const yBottom = pageH - (ty - fontH * 0.22);

        positioned.push({
          str: text,
          x0: Math.max(0, tx),
          x1: Math.min(pageW, tx + itemW),
          yTop: Math.max(0, yTop),
          yBottom: Math.min(pageH, yBottom),
          fontH,
        });
      }

      // Group items into visual lines by vertical proximity
      const lines: Array<{
        items: PositionedItem[];
        yMid: number;
        avgH: number;
        x0: number;
        x1: number;
        yTop: number;
        yBottom: number;
      }> = [];

      for (const p of positioned) {
        const yMid = (p.yTop + p.yBottom) / 2;
        let targetLine: (typeof lines)[number] | null = null;
        for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i -= 1) {
          const candidate = lines[i];
          if (Math.abs(candidate.yMid - yMid) <= Math.max(candidate.avgH, p.fontH) * 0.55) {
            targetLine = candidate;
            break;
          }
        }
        if (!targetLine) {
          lines.push({
            items: [p],
            yMid,
            avgH: p.fontH,
            x0: p.x0,
            x1: p.x1,
            yTop: p.yTop,
            yBottom: p.yBottom,
          });
        } else {
          targetLine.items.push(p);
          targetLine.x0 = Math.min(targetLine.x0, p.x0);
          targetLine.x1 = Math.max(targetLine.x1, p.x1);
          targetLine.yTop = Math.min(targetLine.yTop, p.yTop);
          targetLine.yBottom = Math.max(targetLine.yBottom, p.yBottom);
          targetLine.avgH =
            targetLine.items.reduce((s, it) => s + it.fontH, 0) / targetLine.items.length;
        }
      }

      lines.sort((a, b) => a.yTop - b.yTop || a.x0 - b.x0);

      const lineSpans: TextLineSpan[] = [];
      let assembled = '';
      let prevLineBottom = -1;

      for (const line of lines) {
        line.items.sort((a, b) => a.x0 - b.x0);
        let lineText = '';
        let prevX1 = -1;
        for (const it of line.items) {
          if (prevX1 >= 0 && it.x0 - prevX1 > it.fontH * 0.2 && !lineText.endsWith(' ') && !it.str.startsWith(' ')) {
            lineText += ' ';
          }
          lineText += it.str;
          prevX1 = Math.max(prevX1, it.x1);
        }
        const cleanedLine = lineText.replace(/\s+/g, ' ').trim();
        if (!cleanedLine) continue;

        if (assembled.length > 0) {
          const gap = prevLineBottom >= 0 ? line.yTop - prevLineBottom : 0;
          assembled += gap > line.avgH * 0.85 ? '\n\n' : '\n';
        }
        const charStart = assembled.length;
        assembled += cleanedLine;
        const charEnd = assembled.length;
        prevLineBottom = line.yBottom;

        lineSpans.push({
          text: cleanedLine,
          charStart,
          charEnd,
          bbox: {
            x: clamp01(line.x0 / pageW),
            y: clamp01(line.yTop / pageH),
            w: clamp01((line.x1 - line.x0) / pageW),
            h: clamp01((line.yBottom - line.yTop) / pageH),
            page: pageNum,
          },
        });
      }

      const trimmedText = assembled.trim();
      const isLikelyScanned = trimmedText.length < 30;
      if (isLikelyScanned) {
        scannedPageNumbers.push(pageNum);
      }

      const firstNonEmptyLine = lineSpans[0]?.text?.slice(0, 90);
      const heading =
        firstNonEmptyLine && firstNonEmptyLine.length >= 4
          ? firstNonEmptyLine
          : `Page ${pageNum}`;

      const hasTables = /\btable\s+\d+\b/i.test(trimmedText) || /\|.+\|/.test(trimmedText);
      const hasFigures = /\b(fig\.|figure)\s+\d+\b/i.test(trimmedText);

      pages.push({
        pageNumber: pageNum,
        heading,
        text:
          trimmedText ||
          `[Page ${pageNum} of "${filename}" contains no selectable text layer — likely scanned image.]`,
        width: pageW,
        height: pageH,
        wordCount: countWords(trimmedText),
        hasTables,
        hasFigures,
        lineSpans,
        isLikelyScanned,
      });

      try {
        page.cleanup();
      } catch {
        // ignore
      }
    }

    return {
      pages,
      title: metaTitle,
      authors: metaAuthors,
      year: metaYear,
      scannedPageNumbers,
    };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
  }
}

// ── Local DOCX Parsing via mammoth ────────────────────────────────────────────

function extractHtmlTables(html: string): VaultExtractedTable[] {
  const tables: VaultExtractedTable[] = [];
  const tableMatches = html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi);
  let idx = 0;

  for (const tm of tableMatches) {
    const inner = tm[1];
    const rowMatches = Array.from(inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi));
    if (rowMatches.length < 2) continue;

    const matrix: string[][] = [];
    for (const rm of rowMatches) {
      const cells = Array.from(rm[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)).map((cm) =>
        cm[1]
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&amp;/gi, '&')
          .replace(/&lt;/gi, '<')
          .replace(/&gt;/gi, '>')
          .replace(/\s+/g, ' ')
          .trim(),
      );
      if (cells.length > 0) matrix.push(cells);
    }

    if (matrix.length < 2) continue;
    const headers = matrix[0];
    const rows = matrix.slice(1, 250).map((r) => headers.map((_, ci) => r[ci] ?? ''));
    idx += 1;
    tables.push({
      id: `tbl-${idx}`,
      title: `Table ${idx}`,
      pageNumber: 1,
      headers,
      rows,
    });
  }
  return tables;
}

export async function parseDocxBufferLocally(
  buffer: Buffer,
  fallbackTitle: string,
): Promise<{ pages: ParsedPageWithSpans[]; tables: VaultExtractedTable[]; title?: string }> {
  const [rawRes, htmlRes] = await Promise.all([
    mammoth.extractRawText({ buffer }),
    mammoth.convertToHtml({ buffer }).catch(() => ({ value: '' })),
  ]);

  const rawText = (rawRes.value || '').replace(/\r\n/g, '\n').trim();
  const tables = htmlRes.value ? extractHtmlTables(htmlRes.value) : [];

  const h1Match = htmlRes.value.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const extractedTitle = h1Match
    ? h1Match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    : undefined;

  if (!rawText) {
    return {
      pages: [
        {
          pageNumber: 1,
          heading: extractedTitle || fallbackTitle,
          text: '(Empty DOCX document)',
          wordCount: 0,
        },
      ],
      tables,
      title: extractedTitle,
    };
  }

  const parsed = parsePlainDocumentIntoPages(rawText, 'text', extractedTitle || fallbackTitle);
  return {
    pages: parsed.pages.map((p, idx) => ({
      ...p,
      hasTables: p.hasTables || (idx === 0 && tables.length > 0),
    })),
    tables,
    title: extractedTitle,
  };
}

// ── Local XLSX / XLS Parsing via xlsx (SheetJS) ───────────────────────────────

export function parseXlsxBufferLocally(
  buffer: Buffer,
  fallbackTitle: string,
): { pages: ParsedPageWithSpans[]; tables: VaultExtractedTable[] } {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const pages: ParsedPageWithSpans[] = [];
  const tables: VaultExtractedTable[] = [];

  workbook.SheetNames.forEach((sheetName, idx) => {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) return;
    const rowsRaw = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: false,
      defval: '',
    });

    const nonEmptyRows = rowsRaw
      .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
      .filter((r) => r.some((cell) => cell.length > 0));

    if (nonEmptyRows.length === 0) return;

    const maxCols = Math.min(
      24,
      Math.max(...nonEmptyRows.slice(0, 100).map((r) => r.length), 1),
    );
    const headers = Array.from({ length: maxCols }, (_, ci) => nonEmptyRows[0][ci] || `Column ${ci + 1}`);
    const dataRows = nonEmptyRows.slice(1, 400).map((r) =>
      Array.from({ length: maxCols }, (_, ci) => r[ci] ?? ''),
    );

    const pageNum = pages.length + 1;
    tables.push({
      id: `tbl-${idx + 1}`,
      title: sheetName || `Sheet ${idx + 1}`,
      pageNumber: pageNum,
      headers,
      rows: dataRows.slice(0, 200),
    });

    const mdTable = formatTableAsMarkdown(headers, dataRows, 100);
    const pageText = [
      `# ${fallbackTitle} — Sheet: ${sheetName}`,
      `Rows: ${dataRows.length} · Columns: ${headers.length} (${headers.join(', ')})`,
      '',
      mdTable,
    ].join('\n');

    pages.push({
      pageNumber: pageNum,
      heading: sheetName || `Sheet ${pageNum}`,
      text: pageText,
      wordCount: countWords(pageText),
      hasTables: true,
      hasFigures: false,
    });
  });

  if (pages.length === 0) {
    pages.push({
      pageNumber: 1,
      heading: fallbackTitle,
      text: '(Empty spreadsheet workbook)',
      wordCount: 0,
      hasTables: false,
    });
  }

  return { pages, tables };
}

// ── Deterministic Scholarly Metadata & Heuristic Intelligence Extraction ──────

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|h1|h2|h3|h4|li|tr|div|section|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractScholarlyHintsFromText(
  fullText: string,
  fallbackTitle: string,
  kind: LibraryDocumentKind,
): {
  title: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  year?: number;
  executiveSummary: string;
  keyPoints: string[];
  entities: string[];
  tags: string[];
  metrics: VaultExtractedMetric[];
} {
  const head = fullText.slice(0, 6_000);
  const doiMatch = head.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/);
  const doi = doiMatch ? doiMatch[1].replace(/[.,;)\]]+$/, '') : undefined;

  const arxivMatch = head.match(/\barXiv\s*:\s*(\d{4}\.\d{4,5}(?:v\d+)?)\b/i);
  const arxivId = arxivMatch ? arxivMatch[1] : undefined;

  const pmidMatch = head.match(/\bPMID\s*[:#]?\s*(\d{6,9})\b/i);
  const pmid = pmidMatch ? pmidMatch[1] : undefined;

  const yearMatch = head.match(/\b(199\d|20[0-2]\d)\b/);
  const year = yearMatch ? Number(yearMatch[1]) : undefined;

  // Attempt to derive a clean title from first markdown heading or first prominent line
  let title = fallbackTitle;
  const mdH1 = head.match(/^#\s+(.{6,180})$/m);
  if (mdH1) {
    title = mdH1[1].trim();
  }

  // Extract abstract / summary
  const abstractMatch = head.match(/(?:^|\n)\s*abstract\b[:.\s]*\n?([\s\S]{80,1200}?)(?:\n\s*(?:1\.?\s+introduction|keywords|index terms|background)\b|\n\n)/i);
  const cleanCompact = fullText.replace(/\s+/g, ' ').trim();
  const sentences = cleanCompact
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 28 && s.length <= 360);

  const executiveSummary = abstractMatch
    ? abstractMatch[1].replace(/\s+/g, ' ').trim().slice(0, 600)
    : sentences.slice(0, 3).join(' ').slice(0, 520) || cleanCompact.slice(0, 320);

  // Quantitative sentences make strong deterministic key points
  const quantSentences = sentences.filter((s) => /\d+(?:\.\d+)?\s*(?:%|gw|mw|twh|usd|\$|million|billion|ms|nm|kg|mah|wh)/i.test(s));
  const keyPoints = (quantSentences.length >= 3 ? quantSentences : sentences)
    .slice(0, 6)
    .map((s) => s.slice(0, 240));

  // Extract up to 8 headline quantitative metrics
  const metrics: VaultExtractedMetric[] = [];
  const metricRe = /([A-Za-z][A-Za-z0-9\s/-]{3,36}?)\s*(?:of|was|were|reached|at|:|=)\s*(\$?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|GW|MW|TWh|kWh|MWh|USD|billion|million|ms|s|nm|Wh\/kg|mAh\/g|°C|K|x|×)\b/g;
  const seenLabels = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = metricRe.exec(fullText.slice(0, 25_000))) !== null && metrics.length < 8) {
    const label = m[1].trim().replace(/^(the|a|an|with|and|or|in|for|by|to)\s+/i, '');
    if (label.length < 3) continue;
    const key = label.toLowerCase();
    if (seenLabels.has(key)) continue;
    seenLabels.add(key);
    metrics.push({
      label,
      value: m[2],
      unit: m[3],
    });
  }

  // Extract capitalized multi-word entities (organizations / acronyms)
  const entityCounts = new Map<string, number>();
  const entityRe = /\b([A-Z]{2,6}|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/g;
  const stopEntities = new Set(['The', 'This', 'That', 'Table', 'Figure', 'Page', 'Section', 'Abstract', 'Introduction', 'Conclusion', 'References']);
  let em: RegExpExecArray | null;
  while ((em = entityRe.exec(fullText.slice(0, 20_000))) !== null) {
    const candidate = em[1].trim();
    if (stopEntities.has(candidate) || candidate.length < 2) continue;
    entityCounts.set(candidate, (entityCounts.get(candidate) ?? 0) + 1);
  }
  const entities = Array.from(entityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([ent]) => ent);

  const tags = new Set<string>([kind]);
  if (doi) tags.add('doi');
  if (arxivId) tags.add('arxiv');
  if (pmid) tags.add('pubmed');

  return {
    title,
    doi,
    arxivId,
    pmid,
    year,
    executiveSummary,
    keyPoints,
    entities,
    tags: Array.from(tags),
    metrics,
  };
}

// ── Main Unified Document Parsing Pipeline (Zero Required API Keys!) ──────────

export async function parseDocumentBuffer(
  buffer: Buffer,
  options: ParseDocumentOptions,
): Promise<ParsedDocumentOutput> {
  const { kind, vaultKind, canonicalMime } = inferLibraryDocumentKind(
    options.filename,
    options.mimeType,
  );
  const fallbackTitle = deriveDocumentTitleFromFilename(options.filename);

  let pages: ParsedPageWithSpans[] = [];
  let tables: VaultExtractedTable[] = [];
  let title: string | undefined;
  let authors: string[] = [];
  let year: number | undefined;
  let ocrEngine = 'local-parser';
  let scannedPageNumbers: number[] = [];

  if (kind === 'pdf') {
    const doclingResult = await tryParseWithDoclingSidecar(buffer, options.filename, canonicalMime);
    const localPdf = await parsePdfBufferLocally(buffer, options.filename);
    authors = localPdf.authors;
    year = localPdf.year;
    title = localPdf.title || doclingResult?.title;
    scannedPageNumbers = localPdf.scannedPageNumbers;

    if (doclingResult && doclingResult.pages.length > 0 && localPdf.scannedPageNumbers.length === localPdf.pages.length) {
      pages = doclingResult.pages;
      ocrEngine = 'docling-sidecar';
    } else {
      pages = localPdf.pages;
      ocrEngine = 'pdfjs-local';
    }

    // Per-page vision OCR fallback ONLY for scanned pages (<30 chars text layer), ONLY when callback is supplied
    if (scannedPageNumbers.length > 0 && options.scannedPageOcrFallback) {
      try {
        const ocrMap = await options.scannedPageOcrFallback({
          buffer,
          filename: options.filename,
          mimeType: canonicalMime,
          scannedPages: scannedPageNumbers,
        });
        if (ocrMap && ocrMap.size > 0) {
          for (const page of pages) {
            const ocrText = ocrMap.get(page.pageNumber);
            if (ocrText && ocrText.trim().length > 0) {
              page.text = ocrText.trim();
              page.wordCount = countWords(page.text);
              page.isLikelyScanned = false;
            }
          }
          ocrEngine = 'pdfjs-local+vision-ocr';
        }
      } catch {
        // Non-fatal: keep digital pages & placeholder notice for scanned pages
      }
    }
  } else if (kind === 'docx') {
    const docx = await parseDocxBufferLocally(buffer, fallbackTitle);
    pages = docx.pages;
    tables = docx.tables;
    title = docx.title;
    ocrEngine = 'mammoth-local';
  } else if (kind === 'xlsx') {
    const xlsxRes = parseXlsxBufferLocally(buffer, fallbackTitle);
    pages = xlsxRes.pages;
    tables = xlsxRes.tables;
    ocrEngine = 'sheetjs-local';
  } else if (kind === 'html') {
    const rawHtml = buffer.toString('utf8');
    const titleMatch = rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch) title = titleMatch[1].replace(/\s+/g, ' ').trim();
    tables = extractHtmlTables(rawHtml);
    const plain = stripHtmlToText(rawHtml);
    const parsed = parsePlainDocumentIntoPages(plain, 'text', title || fallbackTitle);
    pages = parsed.pages.map((p) => ({ ...p }));
    ocrEngine = 'html-local';
  } else if (kind === 'image') {
    if (options.imageOcrFallback) {
      const ocr = await options.imageOcrFallback({
        buffer,
        filename: options.filename,
        mimeType: canonicalMime,
      });
      if (ocr && ocr.text.trim()) {
        title = ocr.title || fallbackTitle;
        pages = [
          {
            pageNumber: 1,
            heading: title,
            text: ocr.text.trim(),
            wordCount: countWords(ocr.text),
            hasFigures: true,
          },
        ];
        ocrEngine = ocr.engine;
      }
    }
    if (pages.length === 0) {
      pages = [
        {
          pageNumber: 1,
          heading: fallbackTitle,
          text: `[Image file "${options.filename}" stored in Library. Configure a vision LLM key to run OCR transcription.]`,
          wordCount: 12,
          hasFigures: true,
        },
      ];
      ocrEngine = 'image-stored-no-ocr';
    }
  } else {
    // Markdown, CSV, JSON, plain text, or fallback
    const rawText = buffer.toString('utf8');
    const parsed = parsePlainDocumentIntoPages(
      rawText,
      vaultKind === 'csv' || vaultKind === 'markdown' || vaultKind === 'json' ? vaultKind : 'text',
      fallbackTitle,
    );
    pages = parsed.pages.map((p) => ({ ...p }));
    tables = parsed.tables;
    ocrEngine = 'structured-text-local';
  }

  const combinedText = pages.map((p) => p.text).join('\n\n');
  const hints = extractScholarlyHintsFromText(combinedText, title || fallbackTitle, kind);
  const finalTitle = title || hints.title || fallbackTitle;

  const baseChunks = chunkDocumentStructured(options.docId, finalTitle, pages, tables);
  const chunks = attachBboxesToChunks(baseChunks as LibraryChunkRecord[], pages);

  return {
    title: finalTitle,
    authors,
    year: year ?? hints.year,
    doi: hints.doi,
    arxivId: hints.arxivId,
    pmid: hints.pmid,
    kind,
    mimeType: canonicalMime,
    executiveSummary: hints.executiveSummary,
    keyPoints: hints.keyPoints,
    entities: hints.entities,
    tags: hints.tags,
    metrics: hints.metrics,
    tables,
    pages,
    chunks,
    ocrEngine,
    scannedPageNumbers,
  };
}

/**
 * Fast PDF text extractor used by server/researchMesh.ts when deep-reading PDF URLs
 * discovered during web/academic research runs.
 */
export async function extractPdfTextForResearch(
  buffer: Buffer,
  filename = 'paper.pdf',
  maxChars = 4_000,
): Promise<{ text: string; wordCount: number; pageCount: number; title?: string }> {
  const parsed = await parsePdfBufferLocally(buffer, filename);
  const joined = parsed.pages
    .filter((p) => !p.isLikelyScanned)
    .map((p) => p.text)
    .join('\n\n')
    .replace(/\s+/g, ' ')
    .trim();
  const words = joined ? joined.split(/\s+/).filter(Boolean) : [];
  return {
    text: joined.slice(0, maxChars).trim(),
    wordCount: words.length,
    pageCount: parsed.pages.length,
    title: parsed.title,
  };
}
