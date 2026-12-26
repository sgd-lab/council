export type NormalizedBox = [number, number, number, number];

export interface PdfTextItem {
  str: string;
  transform: readonly number[];
  width: number;
  height: number;
}

export interface PdfViewportLike {
  width: number;
  height: number;
  transform?: readonly number[];
}

export interface PdfPageTextContent {
  items: readonly unknown[];
}

export interface PdfPageLike {
  getTextContent: () => Promise<PdfPageTextContent>;
  getViewport: (params: { scale: number }) => PdfViewportLike;
}

export interface NormalizedTextSpan {
  start: number;
  end: number;
  item: PdfTextItem;
}

export interface PdfPageTextEntry {
  pageNumber: number;
  text: string;
  items?: readonly PdfTextItem[];
  viewport?: PdfViewportLike;
}

export interface PdfSearchMatch {
  id: string;
  pageNumber: number;
  start: number;
  end: number;
  matchIndexInPage: number;
  snippet: string;
  boxes: NormalizedBox[];
}

export interface NormalizedPageTextResult {
  text: string;
  spans: NormalizedTextSpan[];
}

export interface FindPdfTextMatchesOptions {
  /** Skip eager bounding-box projection and compute boxes lazily per visible/active page via `computePdfMatchBoxes`. */
  deferBoxes?: boolean;
  /** Optional 1-based page numbers for which highlight boxes should be computed immediately. */
  boxPages?: ReadonlySet<number>;
  /** Whether to slice text snippets per match. Defaults to `true` when `deferBoxes` is false, `false` when `deferBoxes` is true. */
  includeSnippets?: boolean;
}

const EMPTY_BOXES: NormalizedBox[] = [];
const sortedSpansSet = new WeakSet<readonly NormalizedTextSpan[]>();
const normalizedItemsCache = new WeakMap<
  readonly PdfTextItem[],
  { length: number; firstStr: string; lastStr: string; result: NormalizedPageTextResult }
>();
const normalizedTextEntryCache = new WeakMap<
  PdfPageTextEntry,
  { rawText: string; normalized: string }
>();

export function normalizeSearchText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

function isPdfTextItem(candidate: unknown): candidate is PdfTextItem {
  if (!candidate || typeof candidate !== 'object') return false;
  const record = candidate as Record<string, unknown>;
  return (
    typeof record.str === 'string' &&
    Array.isArray(record.transform) &&
    record.transform.length >= 6 &&
    typeof record.width === 'number'
  );
}

export function extractPdfTextItems(content: PdfPageTextContent): PdfTextItem[] {
  const result: PdfTextItem[] = [];
  for (const raw of content.items) {
    if (!isPdfTextItem(raw)) continue;
    const rawHeight = (raw as { height?: unknown }).height;
    const height = typeof rawHeight === 'number' && rawHeight > 0
      ? rawHeight
      : Math.abs(raw.transform[3] ?? 0);
    result.push({
      str: raw.str,
      transform: raw.transform,
      width: raw.width,
      height,
    });
  }
  return result;
}

export function buildNormalizedPageText(items: readonly PdfTextItem[]): NormalizedPageTextResult {
  const parts: string[] = [];
  const spans: NormalizedTextSpan[] = [];
  let cursor = 0;
  for (const item of items) {
    const cleaned = item.str.replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    if (cursor > 0) {
      cursor += 1;
    }
    const lower = cleaned.toLowerCase();
    const start = cursor;
    cursor += lower.length;
    parts.push(lower);
    spans.push({ start, end: cursor, item });
  }
  sortedSpansSet.add(spans);
  const result: NormalizedPageTextResult = { text: parts.join(' '), spans };
  const len = items.length;
  normalizedItemsCache.set(items, {
    length: len,
    firstStr: len > 0 ? items[0].str : '',
    lastStr: len > 0 ? items[len - 1].str : '',
    result,
  });
  return result;
}

export function getCachedNormalizedPageText(
  items: readonly PdfTextItem[],
): NormalizedPageTextResult {
  const len = items.length;
  const firstStr = len > 0 ? items[0].str : '';
  const lastStr = len > 0 ? items[len - 1].str : '';
  const cached = normalizedItemsCache.get(items);
  if (
    cached &&
    cached.length === len &&
    cached.firstStr === firstStr &&
    cached.lastStr === lastStr
  ) {
    return cached.result;
  }
  const result = buildNormalizedPageText(items);
  normalizedItemsCache.set(items, { length: len, firstStr, lastStr, result });
  return result;
}

function projectPoint(
  x: number,
  y: number,
  viewport: PdfViewportLike,
): [number, number] {
  const m = viewport.transform;
  if (m && m.length >= 6) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }
  return [x, viewport.height - y];
}

function computeItemViewportRect(
  item: PdfTextItem,
  viewport: PdfViewportLike,
  fracStart = 0,
  fracEnd = 1,
): { x0: number; y0: number; x1: number; y1: number } | null {
  const tx = item.transform[4];
  const ty = item.transform[5];
  const w = item.width;
  const h = item.height > 0 ? item.height : Math.abs(item.transform[3] ?? 0);
  if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return null;
  }

  const startX = tx + w * fracStart;
  const endX = tx + w * fracEnd;
  const descender = h * 0.25;
  const corners: [number, number][] = [
    projectPoint(startX, ty - descender, viewport),
    projectPoint(endX, ty - descender, viewport),
    projectPoint(startX, ty + h, viewport),
    projectPoint(endX, ty + h, viewport),
  ];

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [cx, cy] of corners) {
    if (cx < x0) x0 = cx;
    if (cx > x1) x1 = cx;
    if (cy < y0) y0 = cy;
    if (cy > y1) y1 = cy;
  }
  return { x0, y0, x1, y1 };
}

function normalizeRectToBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  viewport: PdfViewportLike,
  pad: number,
): NormalizedBox | null {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return null;
  }
  const nx = Math.max(0, Math.min(1, (x0 - pad) / viewport.width));
  const ny = Math.max(0, Math.min(1, (y0 - pad) / viewport.height));
  const nw = Math.max(0, Math.min(1 - nx, (x1 - x0 + pad * 2) / viewport.width));
  const nh = Math.max(0, Math.min(1 - ny, (y1 - y0 + pad * 2) / viewport.height));
  if (nw <= 0 || nh <= 0) return null;
  return [nx, ny, nw, nh];
}

export function computeTextBboxFromItems(
  items: readonly PdfTextItem[],
  viewport: PdfViewportLike,
  text: string,
): NormalizedBox | null {
  const needle = normalizeSearchText(text).slice(0, 40);
  if (!needle || viewport.width <= 0 || viewport.height <= 0) return null;

  const { text: normalized, spans } = getCachedNormalizedPageText(items);
  if (!normalized || spans.length === 0) return null;

  let matched: NormalizedTextSpan[] = [];
  const exactIdx = normalized.indexOf(needle);
  if (exactIdx >= 0) {
    const end = exactIdx + needle.length;
    matched = spans.filter((s) => s.end > exactIdx && s.start < end);
  } else {
    const head = needle.slice(0, 20);
    const headIdx = normalized.indexOf(head);
    if (headIdx >= 0) {
      const end = headIdx + head.length;
      matched = spans.filter((s) => s.end > headIdx && s.start < end);
    } else {
      const headTokens = head.split(' ').filter((w) => w.length > 3);
      matched = spans
        .filter((s) => {
          const token = normalizeSearchText(s.item.str);
          if (token.length <= 3) return false;
          if (head.includes(token)) return true;
          return headTokens.some((word) => token.includes(word));
        })
        .slice(0, 1);
    }
  }

  if (matched.length === 0) return null;

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { item } of matched) {
    const rect = computeItemViewportRect(item, viewport);
    if (!rect) continue;
    x0 = Math.min(x0, rect.x0);
    y0 = Math.min(y0, rect.y0);
    x1 = Math.max(x1, rect.x1);
    y1 = Math.max(y1, rect.y1);
  }

  return normalizeRectToBox(x0, y0, x1, y1, viewport, 2);
}

export async function findTextBbox(
  pdfPage: PdfPageLike,
  text: string,
): Promise<NormalizedBox | null> {
  if (!normalizeSearchText(text)) return null;
  const content = await pdfPage.getTextContent();
  const viewport = pdfPage.getViewport({ scale: 1 });
  const items = extractPdfTextItems(content);
  return computeTextBboxFromItems(items, viewport, text);
}

export function computeSpanRangeBoxes(
  spans: readonly NormalizedTextSpan[],
  viewport: PdfViewportLike,
  rangeStart: number,
  rangeEnd: number,
): NormalizedBox[] {
  if (
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    rangeEnd <= rangeStart ||
    spans.length === 0
  ) {
    return [];
  }
  const boxes: NormalizedBox[] = [];
  const isSorted = sortedSpansSet.has(spans);
  let startIndex = 0;

  if (isSorted && spans.length > 8) {
    // Binary search for the first span with span.end > rangeStart: O(log S + k)
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (spans[mid].end <= rangeStart) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    startIndex = lo;
  }

  for (let i = startIndex; i < spans.length; i += 1) {
    const span = spans[i];
    if (isSorted && span.start >= rangeEnd) break;
    if (span.end <= rangeStart || span.start >= rangeEnd) continue;
    const spanLen = Math.max(1, span.end - span.start);
    const localStart = Math.max(0, rangeStart - span.start);
    const localEnd = Math.min(spanLen, rangeEnd - span.start);
    const fracStart = localStart / spanLen;
    const fracEnd = localEnd / spanLen;
    const rect = computeItemViewportRect(span.item, viewport, fracStart, fracEnd);
    if (!rect) continue;
    const box = normalizeRectToBox(rect.x0, rect.y0, rect.x1, rect.y1, viewport, 1);
    if (box) boxes.push(box);
  }
  return boxes;
}

export function computePdfMatchBoxes(
  page: PdfPageTextEntry,
  match: Pick<PdfSearchMatch, 'start' | 'end'>,
): NormalizedBox[] {
  if (!page.viewport || !page.items || page.items.length === 0) {
    return [];
  }
  const { spans } = getCachedNormalizedPageText(page.items);
  if (spans.length === 0) return [];
  return computeSpanRangeBoxes(spans, page.viewport, match.start, match.end);
}

export function findPdfTextMatches(
  pages: readonly PdfPageTextEntry[],
  query: string,
  options?: FindPdfTextMatchesOptions,
): PdfSearchMatch[] {
  const needle = normalizeSearchText(query);
  if (!needle) return [];

  let alreadySorted = true;
  for (let i = 1; i < pages.length; i += 1) {
    if (pages[i - 1].pageNumber > pages[i].pageNumber) {
      alreadySorted = false;
      break;
    }
  }
  const orderedPages = alreadySorted
    ? pages
    : [...pages].sort((a, b) => a.pageNumber - b.pageNumber);

  const deferBoxes = Boolean(options?.deferBoxes);
  const boxPages = options?.boxPages;
  const includeSnippets = options?.includeSnippets ?? !deferBoxes;
  const matches: PdfSearchMatch[] = [];

  for (const page of orderedPages) {
    let pageText: string;
    let spans: readonly NormalizedTextSpan[] = [];
    if (page.items && page.items.length > 0) {
      const built = getCachedNormalizedPageText(page.items);
      pageText = built.text;
      spans = built.spans;
    } else {
      const cachedEntry = normalizedTextEntryCache.get(page);
      if (cachedEntry && cachedEntry.rawText === page.text) {
        pageText = cachedEntry.normalized;
      } else {
        pageText = normalizeSearchText(page.text);
        normalizedTextEntryCache.set(page, { rawText: page.text, normalized: pageText });
      }
    }

    if (!pageText) continue;

    const shouldComputeBoxes =
      !deferBoxes &&
      Boolean(page.viewport) &&
      spans.length > 0 &&
      (!boxPages || boxPages.has(page.pageNumber));

    let searchFrom = 0;
    let matchIndexInPage = 0;
    const maxStart = pageText.length - needle.length;
    const step = Math.max(1, needle.length);
    const pageNum = page.pageNumber;
    const pagePrefix = `${pageNum}:`;
    while (searchFrom <= maxStart) {
      const idx = pageText.indexOf(needle, searchFrom);
      if (idx < 0) break;
      const end = idx + needle.length;
      let snippet = '';
      if (includeSnippets) {
        const snippetStart = Math.max(0, idx - 24);
        const snippetEnd = Math.min(pageText.length, end + 24);
        snippet = pageText.slice(snippetStart, snippetEnd);
      }
      const boxes = shouldComputeBoxes
        ? computeSpanRangeBoxes(spans, page.viewport!, idx, end)
        : EMPTY_BOXES;

      matches.push({
        id: `${pagePrefix}${matchIndexInPage}:${idx}`,
        pageNumber: pageNum,
        start: idx,
        end,
        matchIndexInPage,
        snippet,
        boxes,
      });

      matchIndexInPage += 1;
      searchFrom = idx + step;
    }
  }

  return matches;
}

export function stepFindIndex(
  currentIndex: number,
  delta: number,
  totalMatches: number,
): number {
  if (totalMatches <= 0) return 0;
  return (((currentIndex + delta) % totalMatches) + totalMatches) % totalMatches;
}
