import type { ScholarlyFootnote } from '../council/scholarlyNodes';

/**
 * Printable content height of an A4 page (297mm minus 18mm top + 20mm bottom margins)
 * at 96 CSS pixels per inch (~978px), conservatively set to 960px so per-page footnotes
 * sit cleanly above the bottom margin without spilling onto the next page.
 */
export const A4_PRINTABLE_PAGE_HEIGHT_PX = 960;

export interface FootnoteMarkerPosition {
  footnoteId: string;
  offsetTop: number;
}

export interface PageFootnoteGroup {
  pageNumber: number;
  footnotes: ScholarlyFootnote[];
}

export interface PaginationSummary {
  totalPages: number;
  pageHeightPx: number;
  groups: PageFootnoteGroup[];
}

/**
 * Assigns each footnote to the 1-based page where its first inline marker appears.
 * Unreferenced definition-only footnotes are placed on the final page.
 */
export function assignFootnotesToPages(
  markers: FootnoteMarkerPosition[],
  footnotes: ScholarlyFootnote[],
  contentHeightPx: number,
  pageHeightPx: number = A4_PRINTABLE_PAGE_HEIGHT_PX,
): PaginationSummary {
  const safePageHeight = Math.max(320, pageHeightPx);
  const totalPages = Math.max(1, Math.ceil(Math.max(1, contentHeightPx) / safePageHeight));
  if (footnotes.length === 0) {
    return { totalPages, pageHeightPx: safePageHeight, groups: [] };
  }

  const firstOffsetById = new Map<string, number>();
  for (const m of markers) {
    if (!m.footnoteId) continue;
    const prev = firstOffsetById.get(m.footnoteId);
    const clampedTop = Math.max(0, m.offsetTop);
    if (prev === undefined || clampedTop < prev) {
      firstOffsetById.set(m.footnoteId, clampedTop);
    }
  }

  const byPage = new Map<number, ScholarlyFootnote[]>();
  for (const fn of footnotes) {
    const top = firstOffsetById.get(fn.id);
    const pageNumber =
      top === undefined
        ? totalPages
        : Math.min(totalPages, Math.max(1, Math.floor(top / safePageHeight) + 1));
    const bucket = byPage.get(pageNumber);
    if (bucket) {
      bucket.push(fn);
    } else {
      byPage.set(pageNumber, [fn]);
    }
  }

  const groups: PageFootnoteGroup[] = Array.from(byPage.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([pageNumber, pageFootnotes]) => ({
      pageNumber,
      footnotes: pageFootnotes.sort((a, b) => a.number - b.number),
    }));

  return { totalPages, pageHeightPx: safePageHeight, groups };
}

/**
 * Measures footnote reference anchor positions inside a mounted editor root element.
 */
export function measureFootnoteMarkers(editorRoot: HTMLElement): {
  contentHeightPx: number;
  markers: FootnoteMarkerPosition[];
} {
  const proseMirror =
    (editorRoot.querySelector('.ProseMirror') as HTMLElement | null) ?? editorRoot;
  const rootRect = proseMirror.getBoundingClientRect();
  const contentHeightPx = Math.max(proseMirror.scrollHeight, rootRect.height, 1);

  const anchorEls = proseMirror.querySelectorAll<HTMLElement>('[data-footnote-ref-anchor]');
  const markers: FootnoteMarkerPosition[] = [];
  anchorEls.forEach((el) => {
    const footnoteId = el.getAttribute('data-footnote-ref-anchor') ?? '';
    if (!footnoteId) return;
    const rect = el.getBoundingClientRect();
    markers.push({
      footnoteId,
      offsetTop: Math.max(0, rect.top - rootRect.top),
    });
  });

  return { contentHeightPx, markers };
}

const PRINT_FOOTNOTE_ATTR = 'data-council-print-footnote-block';

/**
 * Removes any temporary print-only per-page footnote blocks previously injected into the DOM.
 */
export function cleanupPrintPageFootnotes(editorRoot: HTMLElement | null): void {
  if (!editorRoot) return;
  editorRoot
    .querySelectorAll(`[${PRINT_FOOTNOTE_ATTR}="true"]`)
    .forEach((node) => node.remove());
}

/**
 * Injects print-only per-page footnote blocks directly after the last top-level block of each
 * page that contains footnote markers, so footnotes print at the bottom of the page where they
 * are referenced instead of being dumped at the end of the PDF.
 *
 * Returns `true` if at least one per-page footnote block was inserted.
 */
export function distributePrintPageFootnotes(
  editorRoot: HTMLElement | null,
  footnotes: ScholarlyFootnote[],
  pageHeightPx: number = A4_PRINTABLE_PAGE_HEIGHT_PX,
): boolean {
  if (!editorRoot || footnotes.length === 0) return false;
  cleanupPrintPageFootnotes(editorRoot);

  const proseMirror =
    (editorRoot.querySelector('.ProseMirror') as HTMLElement | null) ?? editorRoot;
  const { contentHeightPx, markers } = measureFootnoteMarkers(editorRoot);
  if (markers.length === 0) return false;

  const summary = assignFootnotesToPages(markers, footnotes, contentHeightPx, pageHeightPx);
  if (summary.groups.length === 0) return false;

  const rootRect = proseMirror.getBoundingClientRect();
  const topBlocks = Array.from(proseMirror.children).filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement && !el.hasAttribute(PRINT_FOOTNOTE_ATTR),
  );
  if (topBlocks.length === 0) return false;

  const blockRanges = topBlocks.map((el) => {
    const rect = el.getBoundingClientRect();
    return {
      el,
      top: Math.max(0, rect.top - rootRect.top),
      bottom: Math.max(0, rect.bottom - rootRect.top),
    };
  });

  let insertedCount = 0;
  for (const group of summary.groups) {
    const pageEnd = group.pageNumber * summary.pageHeightPx;
    const pageStart = (group.pageNumber - 1) * summary.pageHeightPx;

    // Pick the last top-level block that starts before the end of this page
    let anchorBlock = blockRanges[blockRanges.length - 1]!.el;
    for (let i = blockRanges.length - 1; i >= 0; i -= 1) {
      const b = blockRanges[i]!;
      if (b.top < pageEnd && b.bottom >= pageStart) {
        anchorBlock = b.el;
        break;
      }
    }

    const aside = document.createElement('aside');
    aside.setAttribute(PRINT_FOOTNOTE_ATTR, 'true');
    aside.setAttribute('data-print-footnote-page', String(group.pageNumber));
    aside.className = 'hidden print:block print-page-footnotes';
    aside.setAttribute('aria-label', `Page ${group.pageNumber} footnotes`);

    const list = document.createElement('ol');
    for (const fn of group.footnotes) {
      const li = document.createElement('li');
      const num = document.createElement('span');
      num.className = 'print-fn-num';
      num.textContent = `${fn.number}.`;
      const body = document.createElement('span');
      body.textContent = fn.body || 'Empty footnote';
      li.appendChild(num);
      li.appendChild(body);
      list.appendChild(li);
    }
    aside.appendChild(list);

    anchorBlock.insertAdjacentElement('afterend', aside);
    insertedCount += 1;
  }

  return insertedCount > 0;
}
