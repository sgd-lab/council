import path from 'node:path';
import { createRequire } from 'node:module';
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

export interface TextLineSpan { text: string; charStart: number; charEnd: number; bbox: PdfBbox; }
export interface ParsedPageWithSpans extends LibraryPageRecord { lineSpans?: TextLineSpan[]; isLikelyScanned?: boolean; }
export type ScannedPageOcrStatus = 'complete' | 'partial' | 'failed' | 'not_needed';
export interface ScannedPageOcrResult {
  pages: Map<number, string>;
  status: Exclude<ScannedPageOcrStatus, 'not_needed'>;
  warnings: string[];
  processedPages: number[];
  failedPages: number[];
  skippedPages: number[];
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
  ocrStatus?: ScannedPageOcrStatus;
  ocrWarnings?: string[];
}
export interface ParseDocumentOptions {
  filename: string;
  mimeType?: string;
  docId: string;
  scannedPageOcrFallback?: (params: { buffer: Buffer; filename: string; mimeType: string; scannedPages: number[] }) => Promise<Map<number, string> | ScannedPageOcrResult | null>;
  imageOcrFallback?: (params: { buffer: Buffer; filename: string; mimeType: string }) => Promise<{ text: string; title?: string; summary?: string; engine: string } | null>;
}
export interface PositionedTextItem { str: string; x0: number; x1: number; yTop: number; yBottom: number; fontH: number; }

interface PdfJsTextItemLike { str?: string; width?: number; height?: number; transform?: number[]; hasEOL?: boolean; }
interface VisualLineSegment { items: PositionedTextItem[]; yMid: number; avgH: number; x0: number; x1: number; yTop: number; yBottom: number; text: string; }
interface DetectedColumnGutter { gutterX: number; gutterLeft: number; gutterRight: number; overlapTop: number; overlapBottom: number; }
interface OrderedLineBlock { region: 'full_top' | 'left_col' | 'right_col' | 'full_mid' | 'full_bottom' | 'single'; lines: VisualLineSegment[]; }
interface DoclingPagePayload { pageNumber?: number; page_no?: number; page?: number; heading?: string; md_content?: string; text_content?: string; text?: string; }
interface DoclingConvertResponse { document?: { md_content?: string; text_content?: string; name?: string; pages?: DoclingPagePayload[] }; md_content?: string; text_content?: string; pages?: DoclingPagePayload[]; }

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(1, Number(n.toFixed(4)))) : 0);
const decodeHtmlEntities = (s: string): string =>
  s.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"');

const makeParsedPage = (
  pageNumber: number,
  text: string,
  heading?: string,
  extra?: Partial<ParsedPageWithSpans>,
): ParsedPageWithSpans => {
  const firstLine = text.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l.length >= 4);
  return {
    pageNumber,
    heading: heading?.trim() || firstLine?.slice(0, 90) || `Page ${pageNumber}`,
    text,
    wordCount: countWords(text),
    hasTables: /\btable\s+\d+\b/i.test(text) || /\|.+\|/.test(text),
    hasFigures: /\b(fig\.|figure)\s+\d+\b/i.test(text),
    isLikelyScanned: false,
    ...extra,
  };
};

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export function inferLibraryDocumentKind(filename: string, mimeType = ''): { kind: LibraryDocumentKind; vaultKind: VaultDocumentKind; canonicalMime: string } {
  const ext = path.extname(filename).toLowerCase();
  const mime = mimeType.toLowerCase();
  if (ext === '.pdf' || mime === 'application/pdf') return { kind: 'pdf', vaultKind: 'pdf', canonicalMime: 'application/pdf' };
  if (ext === '.docx' || mime === DOCX_MIME) return { kind: 'docx', vaultKind: 'docx', canonicalMime: DOCX_MIME };
  if (ext === '.xlsx' || ext === '.xls' || mime === XLSX_MIME || mime === 'application/vnd.ms-excel') {
    return { kind: 'xlsx', vaultKind: 'xlsx', canonicalMime: ext === '.xls' ? 'application/vnd.ms-excel' : XLSX_MIME };
  }
  if (ext === '.pptx' || mime === PPTX_MIME) return { kind: 'pptx', vaultKind: 'pptx', canonicalMime: PPTX_MIME };
  if (ext === '.csv' || ext === '.tsv' || mime === 'text/csv' || mime === 'text/tab-separated-values') return { kind: 'csv', vaultKind: 'csv', canonicalMime: 'text/csv' };
  if (ext === '.md' || ext === '.markdown' || mime === 'text/markdown') return { kind: 'markdown', vaultKind: 'markdown', canonicalMime: 'text/markdown' };
  if (ext === '.html' || ext === '.htm' || mime === 'text/html') return { kind: 'html', vaultKind: 'text', canonicalMime: 'text/html' };
  if (ext === '.json' || mime === 'application/json') return { kind: 'text', vaultKind: 'json', canonicalMime: 'application/json' };
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || mime.startsWith('image/')) {
    return { kind: 'image', vaultKind: 'image', canonicalMime: ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : mime.startsWith('image/') ? mime : 'image/jpeg' };
  }
  return { kind: 'text', vaultKind: 'text', canonicalMime: mime || 'text/plain' };
}

function mergeLineBboxes(boxes: PdfBbox[], maxBoxes = 6): PdfBbox[] {
  if (!boxes.length) return [];
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: PdfBbox[] = [];
  for (const box of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.page === box.page && box.y - (last.y + last.h) <= Math.max(0.022, last.h * 1.4) && box.x <= last.x + last.w + 0.15 && last.x <= box.x + box.w + 0.15) {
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
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of groups) {
    if (g.x < x0) x0 = g.x;
    if (g.y < y0) y0 = g.y;
    if (g.x + g.w > x1) x1 = g.x + g.w;
    if (g.y + g.h > y1) y1 = g.y + g.h;
  }
  return [{ x: clamp01(x0), y: clamp01(y0), w: clamp01(x1 - x0), h: clamp01(y1 - y0), page: groups[0].page }];
}

function attachBboxesToChunks(chunks: LibraryChunkRecord[], pages: ParsedPageWithSpans[]): LibraryChunkRecord[] {
  const pageIndex = new Map<number, { spans: TextLineSpan[]; normLines: string[]; words?: string[][] }>();
  for (const p of pages) {
    if (p.lineSpans?.length) {
      pageIndex.set(p.pageNumber, { spans: p.lineSpans, normLines: p.lineSpans.map((s) => s.text.replace(/\s+/g, ' ').trim().toLowerCase()) });
    }
  }
  return chunks.map((chunk) => {
    const entry = pageIndex.get(chunk.pageNumber);
    if (!entry) return chunk;
    const { spans, normLines } = entry;
    const lowerChunk = chunk.text.replace(/\s+/g, ' ').trim().toLowerCase();
    const prefixKey = lowerChunk.length >= 12 ? lowerChunk.slice(0, 24) : '';
    const suffixKey = lowerChunk.length >= 12 ? lowerChunk.slice(-24) : '';

    let startIdx = -1, endIdx = -1;
    for (let i = 0; i < normLines.length; i += 1) {
      const lineText = normLines[i];
      if (lineText.length < 3) continue;
      if (lowerChunk.includes(lineText) || (prefixKey && lineText.includes(prefixKey))) {
        if (startIdx === -1) startIdx = i;
        endIdx = i;
      } else if (suffixKey && lineText.includes(suffixKey)) {
        endIdx = i;
      }
    }

    const matchedBoxes: PdfBbox[] = [];
    if (startIdx !== -1 && endIdx >= startIdx) {
      for (let i = startIdx; i <= endIdx; i += 1) matchedBoxes.push(spans[i].bbox);
    } else {
      const chunkWords = new Set(lowerChunk.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4));
      entry.words ??= normLines.map((l) => l.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4));
      for (let i = 0; i < spans.length; i += 1) {
        const spanWords = entry.words[i];
        let hits = 0;
        for (const w of spanWords) if (chunkWords.has(w)) hits += 1;
        if (hits >= Math.min(2, spanWords.length) && hits > 0) matchedBoxes.push(spans[i].bbox);
      }
    }

    const merged = matchedBoxes.length ? mergeLineBboxes(matchedBoxes, 6) : mergeLineBboxes(spans.slice(0, 12).map((s) => s.bbox), 1);
    return { ...chunk, bboxes: merged, bbox: merged[0] };
  });
}

function buildDoclingPagesFromResponse(data: DoclingConvertResponse, filename: string): ParsedPageWithSpans[] {
  const rawPages = Array.isArray(data.document?.pages) ? data.document.pages : Array.isArray(data.pages) ? data.pages : null;
  if (rawPages?.length) {
    const structured: ParsedPageWithSpans[] = [];
    for (const p of rawPages) {
      const text = String(p.md_content ?? p.text_content ?? p.text ?? '').trim();
      if (!text) continue;
      const rawNum = p.pageNumber ?? p.page_no ?? p.page;
      const pageNumber = Number.isFinite(rawNum) && (rawNum ?? 0) > 0 ? Math.floor(rawNum!) : structured.length + 1;
      structured.push(makeParsedPage(pageNumber, text, p.heading));
    }
    if (structured.length) return structured.sort((a, b) => a.pageNumber - b.pageNumber);
  }
  const md = data.document?.md_content || data.md_content || data.document?.text_content || data.text_content || '';
  if (!md.trim()) return [];
  const splitByBreak = md.split(/\f|<!--\s*page[\s_-]*break\s*-->/i).map((c) => c.trim()).filter(Boolean);
  if (splitByBreak.length > 1) return splitByBreak.map((pageText, idx) => makeParsedPage(idx + 1, pageText));
  return parsePlainDocumentIntoPages(md, 'markdown', deriveDocumentTitleFromFilename(filename)).pages.map((p) => ({ ...p, isLikelyScanned: false }));
}

async function tryParseWithDoclingSidecar(buffer: Buffer, filename: string, mimeType: string): Promise<{ pages: ParsedPageWithSpans[]; title?: string } | null> {
  const baseUrl = process.env.DOCLING_API_URL?.trim();
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/convert/file`, {
      method: 'POST',
      body: form,
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as DoclingConvertResponse;
    const pages = buildDoclingPagesFromResponse(data, filename);
    return pages.length ? { title: data.document?.name, pages } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function mergeDoclingPagesWithLocalSpans(doclingPages: ParsedPageWithSpans[], localPages?: ParsedPageWithSpans[]): ParsedPageWithSpans[] {
  if (!localPages?.length) return doclingPages;
  const localByPageNum = new Map<number, ParsedPageWithSpans>(localPages.map((lp) => [lp.pageNumber, lp]));
  return doclingPages.map((dp, idx) => {
    const matched = localByPageNum.get(dp.pageNumber) ?? (doclingPages.length === localPages.length ? localPages[idx] : undefined);
    return matched ? { ...dp, width: dp.width ?? matched.width, height: dp.height ?? matched.height, lineSpans: dp.lineSpans?.length ? dp.lineSpans : matched.lineSpans } : dp;
  });
}

function finalizeVisualSegment(items: PositionedTextItem[]): VisualLineSegment | null {
  if (!items.length) return null;
  items.sort((a, b) => a.x0 - b.x0);
  let lineText = '', prevX1 = -1, x0 = Infinity, x1 = -Infinity, yTop = Infinity, yBottom = -Infinity, fontSum = 0;
  for (const it of items) {
    if (prevX1 >= 0 && it.x0 - prevX1 > it.fontH * 0.2 && !lineText.endsWith(' ') && !it.str.startsWith(' ')) lineText += ' ';
    lineText += it.str;
    if (it.x1 > prevX1) prevX1 = it.x1;
    if (it.x0 < x0) x0 = it.x0;
    if (it.x1 > x1) x1 = it.x1;
    if (it.yTop < yTop) yTop = it.yTop;
    if (it.yBottom > yBottom) yBottom = it.yBottom;
    fontSum += it.fontH;
  }
  const cleaned = lineText.replace(/\s+/g, ' ').trim();
  return cleaned ? { items, yMid: (yTop + yBottom) / 2, avgH: fontSum / items.length, x0, x1, yTop, yBottom, text: cleaned } : null;
}

function buildVisualLineSegments(positioned: PositionedTextItem[], pageW: number): VisualLineSegment[] {
  if (!positioned.length) return [];
  const sortedItems = [...positioned].sort((a, b) => (a.yTop + a.yBottom) / 2 - (b.yTop + b.yBottom) / 2 || a.x0 - b.x0);
  const baselineRows: Array<{ items: PositionedTextItem[]; yMid: number; avgH: number }> = [];

  for (const item of sortedItems) {
    const itemMid = (item.yTop + item.yBottom) / 2;
    let bestRow: (typeof baselineRows)[number] | null = null, bestDist = Infinity;
    for (let i = baselineRows.length - 1; i >= Math.max(0, baselineRows.length - 12); i -= 1) {
      const candidate = baselineRows[i];
      const dist = Math.abs(candidate.yMid - itemMid);
      if (dist <= Math.max(candidate.avgH, item.fontH) * 0.55 && dist < bestDist) { bestRow = candidate; bestDist = dist; }
    }
    if (!bestRow) {
      baselineRows.push({ items: [item], yMid: itemMid, avgH: item.fontH });
    } else {
      bestRow.items.push(item);
      const count = bestRow.items.length;
      bestRow.avgH = (bestRow.avgH * (count - 1) + item.fontH) / count;
      bestRow.yMid = (bestRow.yMid * (count - 1) + itemMid) / count;
    }
  }

  const minPageGap = pageW * 0.018;
  const segments: VisualLineSegment[] = [];
  for (const row of baselineRows) {
    row.items.sort((a, b) => a.x0 - b.x0);
    let currentRun: PositionedTextItem[] = [row.items[0]];
    let runX1 = row.items[0].x1, runFontH = row.items[0].fontH;
    for (let i = 1; i < row.items.length; i += 1) {
      const next = row.items[i];
      if (next.x0 - runX1 > Math.max(Math.max(runFontH, next.fontH) * 1.35, minPageGap)) {
        const seg = finalizeVisualSegment(currentRun);
        if (seg) segments.push(seg);
        currentRun = [next];
        runX1 = next.x1;
        runFontH = next.fontH;
      } else {
        currentRun.push(next);
        if (next.x1 > runX1) runX1 = next.x1;
        if (next.fontH > runFontH) runFontH = next.fontH;
      }
    }
    const tail = finalizeVisualSegment(currentRun);
    if (tail) segments.push(tail);
  }
  return segments;
}

function detectTwoColumnGutter(segments: VisualLineSegment[], pageW: number): DetectedColumnGutter | null {
  if (segments.length < 4 || pageW <= 0) return null;
  const minCandidateX = pageW * 0.35, maxCandidateX = pageW * 0.65, steps = 120, minGutterWidth = Math.max(8, pageW * 0.015), halfW = pageW * 0.5;
  let best: (DetectedColumnGutter & { score: number }) | null = null;

  for (let i = 0; i <= steps; i += 1) {
    const x = minCandidateX + ((maxCandidateX - minCandidateX) * i) / steps;
    let leftCount = 0, rightCount = 0, leftTop = Infinity, leftBottom = -Infinity, rightTop = Infinity, rightBottom = -Infinity, avgHSum = 0;
    for (const seg of segments) {
      if (seg.x1 <= x) {
        leftCount += 1;
        if (seg.yTop < leftTop) leftTop = seg.yTop;
        if (seg.yBottom > leftBottom) leftBottom = seg.yBottom;
        avgHSum += seg.avgH;
      } else if (seg.x0 >= x) {
        rightCount += 1;
        if (seg.yTop < rightTop) rightTop = seg.yTop;
        if (seg.yBottom > rightBottom) rightBottom = seg.yBottom;
        avgHSum += seg.avgH;
      }
    }
    if (leftCount < 2 || rightCount < 2) continue;
    const overlapTop = Math.max(leftTop, rightTop), overlapBottom = Math.min(leftBottom, rightBottom);
    if (overlapBottom <= overlapTop) continue;

    const avgH = avgHSum / (leftCount + rightCount), tolTop = overlapTop - avgH, tolBottom = overlapBottom + avgH;
    let leftInOverlap = 0, rightInOverlap = 0, gutterLeft = -Infinity, gutterRight = Infinity, spanningInOverlap = 0;
    for (const seg of segments) {
      if (seg.x1 <= x) {
        if (seg.yBottom >= tolTop && seg.yTop <= tolBottom) { leftInOverlap += 1; if (seg.x1 > gutterLeft) gutterLeft = seg.x1; }
      } else if (seg.x0 >= x) {
        if (seg.yBottom >= tolTop && seg.yTop <= tolBottom) { rightInOverlap += 1; if (seg.x0 < gutterRight) gutterRight = seg.x0; }
      } else if (seg.yBottom > overlapTop && seg.yTop < overlapBottom) {
        spanningInOverlap += 1;
      }
    }
    if (leftInOverlap < 2 || rightInOverlap < 2) continue;
    const gutterWidth = gutterRight - gutterLeft;
    if (gutterWidth < minGutterWidth || spanningInOverlap > Math.floor((leftInOverlap + rightInOverlap) * 0.25)) continue;
    const score = (leftInOverlap + rightInOverlap) * 12 + gutterWidth * 1.5 - spanningInOverlap * 20 - Math.abs(x - halfW) * 0.08;
    if (!best || score > best.score) best = { gutterX: (gutterLeft + gutterRight) / 2, gutterLeft, gutterRight, overlapTop, overlapBottom, score };
  }
  return best ? { gutterX: best.gutterX, gutterLeft: best.gutterLeft, gutterRight: best.gutterRight, overlapTop: best.overlapTop, overlapBottom: best.overlapBottom } : null;
}

function orderVisualLineSegments(segments: VisualLineSegment[], pageW: number): OrderedLineBlock[] {
  if (!segments.length) return [];
  const sortTopToBottom = (list: VisualLineSegment[]) => [...list].sort((a, b) => a.yTop - b.yTop || a.x0 - b.x0);
  const gutter = detectTwoColumnGutter(segments, pageW);
  if (!gutter) return [{ region: 'single', lines: sortTopToBottom(segments) }];

  const avgH = segments.reduce((sum, s) => sum + s.avgH, 0) / segments.length;
  const isSpanning = (s: VisualLineSegment) => s.x0 < gutter.gutterX && s.x1 > gutter.gutterX;
  let topBoundaryY = -Infinity, bottomBoundaryY = Infinity;
  for (const s of segments) {
    if (!isSpanning(s)) continue;
    if (s.yBottom <= gutter.overlapTop + avgH && s.yBottom > topBoundaryY) topBoundaryY = s.yBottom;
    if (s.yTop >= gutter.overlapBottom - avgH && s.yTop < bottomBoundaryY) bottomBoundaryY = s.yTop;
  }

  const topFull: VisualLineSegment[] = [], bottomFull: VisualLineSegment[] = [], middle: VisualLineSegment[] = [];
  for (const seg of segments) {
    if (seg.yBottom <= topBoundaryY + avgH * 0.25) topFull.push(seg);
    else if (seg.yTop >= bottomBoundaryY - avgH * 0.25) bottomFull.push(seg);
    else middle.push(seg);
  }

  const blocks: OrderedLineBlock[] = [];
  if (topFull.length) blocks.push({ region: 'full_top', lines: sortTopToBottom(topFull) });
  let bandLeft: VisualLineSegment[] = [], bandRight: VisualLineSegment[] = [], bandSpan: VisualLineSegment[] = [];
  const flushColumns = () => {
    if (bandLeft.length) { blocks.push({ region: 'left_col', lines: sortTopToBottom(bandLeft) }); bandLeft = []; }
    if (bandRight.length) { blocks.push({ region: 'right_col', lines: sortTopToBottom(bandRight) }); bandRight = []; }
  };
  const flushSpan = () => {
    if (bandSpan.length) { blocks.push({ region: 'full_mid', lines: sortTopToBottom(bandSpan) }); bandSpan = []; }
  };
  for (const seg of sortTopToBottom(middle)) {
    if (isSpanning(seg)) { flushColumns(); bandSpan.push(seg); }
    else { flushSpan(); if (seg.x1 <= gutter.gutterX) bandLeft.push(seg); else bandRight.push(seg); }
  }
  flushColumns();
  flushSpan();
  if (bottomFull.length) blocks.push({ region: 'full_bottom', lines: sortTopToBottom(bottomFull) });
  return blocks;
}

export function layoutPageTextItems(positioned: PositionedTextItem[], pageW: number, pageH: number, pageNum: number): { text: string; lineSpans: TextLineSpan[] } {
  const orderedBlocks = orderVisualLineSegments(buildVisualLineSegments(positioned, pageW), pageW);
  const lineSpans: TextLineSpan[] = [];
  let assembled = '';
  for (const block of orderedBlocks) {
    let prevLineBottom = -1;
    for (let i = 0; i < block.lines.length; i += 1) {
      const line = block.lines[i];
      if (assembled.length > 0) {
        const gap = prevLineBottom >= 0 ? line.yTop - prevLineBottom : 0;
        assembled += i === 0 || gap > line.avgH * 0.85 ? '\n\n' : '\n';
      }
      const charStart = assembled.length;
      assembled += line.text;
      prevLineBottom = line.yBottom;
      lineSpans.push({
        text: line.text,
        charStart,
        charEnd: assembled.length,
        bbox: { x: clamp01(line.x0 / pageW), y: clamp01(line.yTop / pageH), w: clamp01((line.x1 - line.x0) / pageW), h: clamp01((line.yBottom - line.yTop) / pageH), page: pageNum },
      });
    }
  }
  return { text: assembled.trim(), lineSpans };
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null = null;
const getPdfJs = () => (pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs'));
const getStandardFontDataUrl = (): string | undefined => {
  try { return `${path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts').replace(/\\/g, '/')}/`; } catch { return undefined; }
};

export async function parsePdfBufferLocally(buffer: Buffer, filename: string): Promise<{ pages: ParsedPageWithSpans[]; title?: string; authors: string[]; year?: number; scannedPageNumbers: number[] }> {
  const pdfjs = await getPdfJs();
  const standardFontDataUrl = getStandardFontDataUrl();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).slice(),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
    ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
  });

  const pdfDoc = await loadingTask.promise;
  try {
    let metaTitle: string | undefined, metaAuthors: string[] = [], metaYear: number | undefined;
    try {
      const info = ((await pdfDoc.getMetadata())?.info ?? {}) as Record<string, unknown>;
      if (typeof info.Title === 'string' && info.Title.trim().length >= 3 && !/^microsoft word|^untitled|^document\d*$/i.test(info.Title.trim())) metaTitle = info.Title.trim();
      if (typeof info.Author === 'string' && info.Author.trim()) metaAuthors = info.Author.split(/[;,]|(?:\sand\s)/i).map((a) => a.trim()).filter((a) => a.length >= 2).slice(0, 12);
      const yrMatch = String(info.CreationDate ?? info.ModDate ?? '').match(/(?:D:)?(19|20)\d{2}/);
      if (yrMatch) { const y = Number(yrMatch[0].replace(/^D:/, '')); if (y >= 1900 && y <= 2100) metaYear = y; }
    } catch { metaTitle = undefined; }

    const pages: ParsedPageWithSpans[] = [], scannedPageNumbers: number[] = [];
    const maxPdfPages = Math.min(pdfDoc.numPages, 500);
    for (let pageNum = 1; pageNum <= maxPdfPages; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const pageW = Math.max(1, viewport.width), pageH = Math.max(1, viewport.height);
      const positioned: PositionedTextItem[] = [];
      for (const item of ((await page.getTextContent()).items ?? []) as PdfJsTextItemLike[]) {
        if (typeof item.str !== 'string' || !item.str.trim()) continue;
        const tf = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform : [10, 0, 0, 10, 0, 0];
        const tx = Number(tf[4]) || 0, ty = Number(tf[5]) || 0;
        const fontH = Math.max(4, Math.hypot(Number(tf[2]) || 0, Number(tf[3]) || 0) || Number(item.height) || 10);
        const itemW = Math.max(2, Number(item.width) || item.str.length * fontH * 0.45);
        positioned.push({ str: item.str, x0: Math.max(0, tx), x1: Math.min(pageW, tx + itemW), yTop: Math.max(0, pageH - (ty + fontH * 0.92)), yBottom: Math.min(pageH, pageH - (ty - fontH * 0.22)), fontH });
      }
      const { text: trimmedText, lineSpans } = layoutPageTextItems(positioned, pageW, pageH, pageNum);
      const isLikelyScanned = trimmedText.length < 30;
      if (isLikelyScanned) scannedPageNumbers.push(pageNum);
      const firstLine = lineSpans[0]?.text?.slice(0, 90);
      pages.push(
        makeParsedPage(
          pageNum,
          trimmedText || `[Page ${pageNum} of "${filename}" contains no selectable text layer — likely scanned image.]`,
          firstLine && firstLine.length >= 4 ? firstLine : `Page ${pageNum}`,
          { width: pageW, height: pageH, wordCount: countWords(trimmedText), hasTables: /\btable\s+\d+\b/i.test(trimmedText) || /\|.+\|/.test(trimmedText), hasFigures: /\b(fig\.|figure)\s+\d+\b/i.test(trimmedText), lineSpans, isLikelyScanned },
        ),
      );
      try { page.cleanup(); } catch {}
    }
    return { pages, title: metaTitle, authors: metaAuthors, year: metaYear, scannedPageNumbers };
  } finally {
    try { await loadingTask.destroy(); } catch {}
  }
}

function extractHtmlTables(html: string): VaultExtractedTable[] {
  const tables: VaultExtractedTable[] = [];
  let idx = 0;
  for (const tm of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rowMatches = Array.from(tm[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi));
    if (rowMatches.length < 2) continue;
    const matrix: string[][] = [];
    for (const rm of rowMatches) {
      const cells = Array.from(rm[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)).map((cm) =>
        decodeHtmlEntities(cm[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
      );
      if (cells.length) matrix.push(cells);
    }
    if (matrix.length < 2) continue;
    const headers = matrix[0];
    idx += 1;
    tables.push({ id: `tbl-${idx}`, title: `Table ${idx}`, pageNumber: 1, headers, rows: matrix.slice(1, 250).map((r) => headers.map((_, ci) => r[ci] ?? '')) });
  }
  return tables;
}

let mammothPromise: Promise<typeof import('mammoth')> | null = null;
const getMammoth = async (): Promise<typeof import('mammoth')> => {
  const mod = await (mammothPromise ??= import('mammoth'));
  return ((mod as unknown as { default?: typeof import('mammoth') }).default ?? mod);
};

let xlsxModule: typeof import('xlsx') | null = null;
const getXlsx = (): typeof import('xlsx') => {
  if (!xlsxModule) {
    xlsxModule = require('xlsx') as typeof import('xlsx');
  }
  return xlsxModule;
};

export async function parseDocxBufferLocally(buffer: Buffer, fallbackTitle: string): Promise<{ pages: ParsedPageWithSpans[]; tables: VaultExtractedTable[]; title?: string }> {
  const mammoth = await getMammoth();
  const [rawRes, htmlRes] = await Promise.all([mammoth.extractRawText({ buffer }), mammoth.convertToHtml({ buffer }).catch(() => ({ value: '' }))]);
  const rawText = (rawRes.value || '').replace(/\r\n/g, '\n').trim();
  const tables = htmlRes.value ? extractHtmlTables(htmlRes.value) : [];
  const h1Match = htmlRes.value.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const extractedTitle = h1Match ? h1Match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : undefined;
  if (!rawText) return { pages: [{ pageNumber: 1, heading: extractedTitle || fallbackTitle, text: '(Empty DOCX document)', wordCount: 0 }], tables, title: extractedTitle };
  const parsed = parsePlainDocumentIntoPages(rawText, 'text', extractedTitle || fallbackTitle);
  return { pages: parsed.pages.map((p, idx) => ({ ...p, hasTables: p.hasTables || (idx === 0 && tables.length > 0) })), tables, title: extractedTitle };
}

export function parseXlsxBufferLocally(buffer: Buffer, fallbackTitle: string): { pages: ParsedPageWithSpans[]; tables: VaultExtractedTable[] } {
  const XLSX = getXlsx();
  const workbook = XLSX.read(buffer, { type: 'buffer', sheetRows: 500 });
  const pages: ParsedPageWithSpans[] = [], tables: VaultExtractedTable[] = [];
  workbook.SheetNames.slice(0, 20).forEach((sheetName, idx) => {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) return;
    const nonEmptyRows = XLSX.utils
      .sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' })
      .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
      .filter((r) => r.some((cell) => cell.length > 0));
    if (!nonEmptyRows.length) return;
    const maxCols = Math.min(24, Math.max(...nonEmptyRows.slice(0, 100).map((r) => r.length), 1));
    const headers = Array.from({ length: maxCols }, (_, ci) => nonEmptyRows[0][ci] || `Column ${ci + 1}`);
    const dataRows = nonEmptyRows.slice(1, 400).map((r) => Array.from({ length: maxCols }, (_, ci) => r[ci] ?? ''));
    const pageNum = pages.length + 1;
    tables.push({ id: `tbl-${idx + 1}`, title: sheetName || `Sheet ${idx + 1}`, pageNumber: pageNum, headers, rows: dataRows.slice(0, 200) });
    const pageText = [`# ${fallbackTitle} — Sheet: ${sheetName}`, `Rows: ${dataRows.length} · Columns: ${headers.length} (${headers.join(', ')})`, '', formatTableAsMarkdown(headers, dataRows, 100)].join('\n');
    pages.push({ pageNumber: pageNum, heading: sheetName || `Sheet ${pageNum}`, text: pageText, wordCount: countWords(pageText), hasTables: true, hasFigures: false });
  });
  if (!pages.length) pages.push({ pageNumber: 1, heading: fallbackTitle, text: '(Empty spreadsheet workbook)', wordCount: 0, hasTables: false });
  return { pages, tables };
}

const stripHtmlToText = (html: string): string =>
  decodeHtmlEntities(
    html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<\/(p|h1|h2|h3|h4|li|tr|div|section|br)>/gi, '\n').replace(/<[^>]+>/g, ' '),
  ).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

export function extractScholarlyHintsFromText(fullText: string, fallbackTitle: string, kind: LibraryDocumentKind): {
  title: string; doi?: string; arxivId?: string; pmid?: string; year?: number;
  executiveSummary: string; keyPoints: string[]; entities: string[]; tags: string[]; metrics: VaultExtractedMetric[];
} {
  const head = fullText.slice(0, 6_000);
  const doi = head.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/)?.[1].replace(/[.,;)\]]+$/, '');
  const arxivId = head.match(/\barXiv\s*:\s*(\d{4}\.\d{4,5}(?:v\d+)?)\b/i)?.[1];
  const pmid = head.match(/\bPMID\s*[:#]?\s*(\d{6,9})\b/i)?.[1];
  const yearMatch = head.match(/\b(199\d|20[0-2]\d)\b/);
  const year = yearMatch ? Number(yearMatch[1]) : undefined;
  const title = head.match(/^#\s+(.{6,180})$/m)?.[1].trim() || fallbackTitle;

  const abstractMatch = head.match(/(?:^|\n)\s*abstract\b[:.\s]*\n?([\s\S]{80,1200}?)(?:\n\s*(?:1\.?\s+introduction|keywords|index terms|background)\b|\n\n)/i);
  const cleanCompact = fullText.replace(/\s+/g, ' ').trim();
  const sentences = cleanCompact.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 28 && s.length <= 360);
  const executiveSummary = abstractMatch ? abstractMatch[1].replace(/\s+/g, ' ').trim().slice(0, 600) : sentences.slice(0, 3).join(' ').slice(0, 520) || cleanCompact.slice(0, 320);
  const quantSentences = sentences.filter((s) => /\d+(?:\.\d+)?\s*(?:%|gw|mw|twh|usd|\$|million|billion|ms|nm|kg|mah|wh)/i.test(s));
  const keyPoints = (quantSentences.length >= 3 ? quantSentences : sentences).slice(0, 6).map((s) => s.slice(0, 240));

  const metrics: VaultExtractedMetric[] = [];
  const metricRe = /([A-Za-z][A-Za-z0-9\s/-]{3,36}?)\s*(?:of|was|were|reached|at|:|=)\s*(\$?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|GW|MW|TWh|kWh|MWh|USD|billion|million|ms|s|nm|Wh\/kg|mAh\/g|°C|K|x|×)\b/g;
  const seenLabels = new Set<string>();
  const metricSlice = fullText.slice(0, 25_000);
  let m: RegExpExecArray | null;
  while ((m = metricRe.exec(metricSlice)) !== null && metrics.length < 8) {
    const label = m[1].trim().replace(/^(the|a|an|with|and|or|in|for|by|to)\s+/i, '');
    const key = label.toLowerCase();
    if (label.length < 3 || seenLabels.has(key)) continue;
    seenLabels.add(key);
    metrics.push({ label, value: m[2], unit: m[3] });
  }

  const entityCounts = new Map<string, number>();
  const entityRe = /\b([A-Z]{2,6}|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/g;
  const stopEntities = new Set(['The', 'This', 'That', 'Table', 'Figure', 'Page', 'Section', 'Abstract', 'Introduction', 'Conclusion', 'References']);
  const entitySlice = fullText.slice(0, 20_000);
  let em: RegExpExecArray | null;
  while ((em = entityRe.exec(entitySlice)) !== null) {
    const candidate = em[1].trim();
    if (!stopEntities.has(candidate) && candidate.length >= 2) entityCounts.set(candidate, (entityCounts.get(candidate) ?? 0) + 1);
  }
  const entities = Array.from(entityCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([ent]) => ent);
  const tags = [kind, ...(doi ? ['doi'] : []), ...(arxivId ? ['arxiv'] : []), ...(pmid ? ['pubmed'] : [])];
  return { title, doi, arxivId, pmid, year, executiveSummary, keyPoints, entities, tags, metrics };
}

export async function parseDocumentBuffer(buffer: Buffer, options: ParseDocumentOptions): Promise<ParsedDocumentOutput> {
  const { kind, vaultKind, canonicalMime } = inferLibraryDocumentKind(options.filename, options.mimeType);
  const fallbackTitle = deriveDocumentTitleFromFilename(options.filename);
  let pages: ParsedPageWithSpans[] = [], tables: VaultExtractedTable[] = [], title: string | undefined, authors: string[] = [], year: number | undefined;
  let ocrEngine = 'local-parser', scannedPageNumbers: number[] = [], ocrStatus: ScannedPageOcrStatus = 'not_needed', ocrWarnings: string[] = [];

  if (kind === 'pdf') {
    const [doclingResult, localRes] = await Promise.all([
      tryParseWithDoclingSidecar(buffer, options.filename, canonicalMime),
      parsePdfBufferLocally(buffer, options.filename).then((ok) => ({ ok, err: null as unknown })).catch((err) => ({ ok: null, err })),
    ]);
    if (doclingResult?.pages.length) {
      authors = localRes.ok?.authors ?? [];
      year = localRes.ok?.year;
      title = doclingResult.title || localRes.ok?.title;
      pages = mergeDoclingPagesWithLocalSpans(doclingResult.pages, localRes.ok?.pages);
      ocrEngine = 'docling-sidecar';
    } else if (localRes.ok) {
      ({ authors, year, title, pages, scannedPageNumbers } = localRes.ok);
      ocrEngine = 'pdfjs-local';
    } else {
      throw localRes.err instanceof Error ? localRes.err : new Error(`Failed to parse PDF "${options.filename}".`);
    }

    if (scannedPageNumbers.length > 0 && options.scannedPageOcrFallback) {
      try {
        const ocrRaw = await options.scannedPageOcrFallback({ buffer, filename: options.filename, mimeType: canonicalMime, scannedPages: scannedPageNumbers });
        const isStructured = ocrRaw !== null && !(ocrRaw instanceof Map);
        const ocrMap = isStructured ? ocrRaw.pages : ocrRaw;
        if (isStructured) { ocrStatus = ocrRaw.status; ocrWarnings = [...ocrRaw.warnings]; }
        if (ocrMap?.size) {
          for (const page of pages) {
            const ocrText = ocrMap.get(page.pageNumber)?.trim();
            if (ocrText) { page.text = ocrText; page.wordCount = countWords(ocrText); page.isLikelyScanned = false; }
          }
          if (!isStructured) {
            const missingPages = scannedPageNumbers.filter((p) => !ocrMap.has(p));
            if (missingPages.length) { ocrStatus = 'partial'; ocrWarnings.push(`OCR did not return text for ${missingPages.length} scanned page(s): [${missingPages.join(', ')}].`); }
            else ocrStatus = 'complete';
          }
          ocrEngine = ocrStatus === 'partial' ? 'pdfjs-local+vision-ocr-partial' : 'pdfjs-local+vision-ocr';
        } else if (!isStructured) {
          ocrStatus = 'failed';
          ocrWarnings.push(`OCR produced no text for ${scannedPageNumbers.length} scanned page(s): [${scannedPageNumbers.join(', ')}].`);
        }
        if (isStructured && (ocrRaw.skippedPages.length || ocrRaw.failedPages.length)) {
          const skippedSet = new Set(ocrRaw.skippedPages), failedSet = new Set(ocrRaw.failedPages);
          for (const page of pages) {
            if (skippedSet.has(page.pageNumber)) { page.text = `[Page ${page.pageNumber} of "${options.filename}" was skipped due to OCR page safety limit.]`; page.wordCount = countWords(page.text); }
            else if (failedSet.has(page.pageNumber) && page.isLikelyScanned) { page.text = `[Page ${page.pageNumber} of "${options.filename}" failed OCR transcription.]`; page.wordCount = countWords(page.text); }
          }
        }
      } catch (err) {
        ocrStatus = 'failed';
        ocrWarnings.push(`Scanned-page OCR failed for "${options.filename}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } else if (kind === 'docx') {
    ({ pages, tables, title } = await parseDocxBufferLocally(buffer, fallbackTitle));
    ocrEngine = 'mammoth-local';
  } else if (kind === 'xlsx') {
    ({ pages, tables } = parseXlsxBufferLocally(buffer, fallbackTitle));
    ocrEngine = 'sheetjs-local';
  } else if (kind === 'html') {
    const rawHtml = buffer.toString('utf8');
    const titleMatch = rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch) title = titleMatch[1].replace(/\s+/g, ' ').trim();
    tables = extractHtmlTables(rawHtml);
    pages = parsePlainDocumentIntoPages(stripHtmlToText(rawHtml), 'text', title || fallbackTitle).pages.map((p) => ({ ...p }));
    ocrEngine = 'html-local';
  } else if (kind === 'image') {
    const ocr = options.imageOcrFallback ? await options.imageOcrFallback({ buffer, filename: options.filename, mimeType: canonicalMime }) : null;
    if (ocr?.text.trim()) {
      title = ocr.title || fallbackTitle;
      pages = [{ pageNumber: 1, heading: title, text: ocr.text.trim(), wordCount: countWords(ocr.text), hasFigures: true }];
      ocrEngine = ocr.engine;
    } else {
      pages = [{ pageNumber: 1, heading: fallbackTitle, text: `[Image file "${options.filename}" stored in Library. Configure a vision LLM key to run OCR transcription.]`, wordCount: 12, hasFigures: true }];
      ocrEngine = 'image-stored-no-ocr';
    }
  } else {
    const parsed = parsePlainDocumentIntoPages(buffer.toString('utf8'), vaultKind === 'csv' || vaultKind === 'markdown' || vaultKind === 'json' ? vaultKind : 'text', fallbackTitle);
    pages = parsed.pages.map((p) => ({ ...p }));
    tables = parsed.tables;
    ocrEngine = 'structured-text-local';
  }

  const hints = extractScholarlyHintsFromText(pages.map((p) => p.text).join('\n\n'), title || fallbackTitle, kind);
  const finalTitle = title || hints.title || fallbackTitle;
  const chunks = attachBboxesToChunks(chunkDocumentStructured(options.docId, finalTitle, pages, tables) as LibraryChunkRecord[], pages);
  return {
    title: finalTitle, authors, year: year ?? hints.year, doi: hints.doi, arxivId: hints.arxivId, pmid: hints.pmid, kind, mimeType: canonicalMime,
    executiveSummary: hints.executiveSummary, keyPoints: hints.keyPoints, entities: hints.entities, tags: hints.tags, metrics: hints.metrics,
    tables, pages, chunks, ocrEngine, scannedPageNumbers, ocrStatus, ocrWarnings,
  };
}

export async function extractPdfTextForResearch(buffer: Buffer, filename = 'paper.pdf', maxChars = 32_000): Promise<{ text: string; wordCount: number; pageCount: number; title?: string }> {
  const parsed = await parsePdfBufferLocally(buffer, filename);
  const joined = parsed.pages.filter((p) => !p.isLikelyScanned).map((p) => p.text).join('\n\n').replace(/\s+/g, ' ').trim();
  const words = joined ? joined.split(/\s+/).filter(Boolean) : [];
  return { text: joined.slice(0, maxChars).trim(), wordCount: words.length, pageCount: parsed.pages.length, title: parsed.title };
}
