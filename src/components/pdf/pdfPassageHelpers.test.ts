import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildNormalizedPageText,
  computePdfMatchBoxes,
  computeSpanRangeBoxes,
  computeTextBboxFromItems,
  extractPdfTextItems,
  findPdfTextMatches,
  findTextBbox,
  getCachedNormalizedPageText,
  normalizeSearchText,
  stepFindIndex,
  type PdfPageLike,
  type PdfTextItem,
  type PdfViewportLike,
} from './pdfPassageHelpers';

function makeItem(str: string, x: number, y: number, width: number, height = 12): PdfTextItem {
  return {
    str,
    transform: [height, 0, 0, height, x, y],
    width,
    height,
  };
}

describe('pdfPassageHelpers', () => {
  const viewport: PdfViewportLike = { width: 600, height: 800 };

  it('normalizes search text by collapsing whitespace and lowercasing', () => {
    assert.equal(normalizeSearchText('  Hello   World\n\tPDF  '), 'hello world pdf');
    assert.equal(normalizeSearchText('   '), '');
  });

  it('extracts valid text items and ignores non-text entries', () => {
    const items = extractPdfTextItems({
      items: [
        makeItem('Valid', 10, 700, 40, 12),
        { type: 'beginMarkedContent' },
        null,
        { str: 'FallbackHeight', transform: [14, 0, 0, 14, 20, 680], width: 80 },
      ],
    });
    assert.equal(items.length, 2);
    assert.equal(items[0].str, 'Valid');
    assert.equal(items[1].height, 14);
  });

  it('findTextBbox matches whitespace-normalized text across multiple spans (regression for inverted if/else)', async () => {
    const page: PdfPageLike = {
      getTextContent: async () => ({
        items: [
          makeItem('Climate   change', 50, 700, 120, 12),
          makeItem('   accelerates  ', 175, 700, 95, 12),
          makeItem('glacier   melt globally.', 275, 700, 160, 12),
        ],
      }),
      getViewport: () => viewport,
    };

    const box = await findTextBbox(page, 'Climate change accelerates glacier melt');
    assert.ok(box !== null);
    assert.equal(box.length, 4);
    assert.ok(box[0] >= 0 && box[0] < 0.15);
    assert.ok(box[1] >= 0.08 && box[1] < 0.2);
    assert.ok(box[2] > 0.5 && box[2] <= 1);
    assert.ok(box[3] > 0 && box[3] < 0.1);
  });

  it('computeTextBboxFromItems falls back to 20-char prefix and token match when full needle differs', () => {
    const items: PdfTextItem[] = [
      makeItem('Transformer architectures rely on self-attention mechanisms', 60, 650, 320, 12),
    ];

    const prefixBox = computeTextBboxFromItems(
      items,
      viewport,
      'Transformer architectures rely on completely different suffix text',
    );
    assert.ok(prefixBox !== null);

    const tokenBox = computeTextBboxFromItems(
      items,
      viewport,
      'Self-attention is mentioned here',
    );
    assert.ok(tokenBox !== null);
  });

  it('computeTextBboxFromItems returns null on empty query, missing match, or invalid viewport', () => {
    const items: PdfTextItem[] = [makeItem('Neural networks', 50, 600, 100, 12)];
    assert.equal(computeTextBboxFromItems(items, viewport, '   '), null);
    assert.equal(computeTextBboxFromItems(items, viewport, 'quantum computing'), null);
    assert.equal(computeTextBboxFromItems(items, { width: 0, height: 800 }, 'Neural'), null);
  });

  it('computeTextBboxFromItems supports explicit viewport transform matrices', () => {
    const rotatedViewport: PdfViewportLike = {
      width: 800,
      height: 600,
      transform: [0, 1, 1, 0, 0, 0],
    };
    const items: PdfTextItem[] = [makeItem('Rotated Heading', 100, 200, 120, 14)];
    const box = computeTextBboxFromItems(items, rotatedViewport, 'Rotated Heading');
    assert.ok(box !== null);
    assert.ok(box[0] >= 0 && box[0] <= 1);
    assert.ok(box[1] >= 0 && box[1] <= 1);
    assert.ok(box[2] > 0 && box[3] > 0);
  });

  it('findPdfTextMatches locates all case-insensitive matches across pages in page order with boxes', () => {
    const page1Items = [
      makeItem('Energy storage systems enable grid stability.', 50, 720, 260, 12),
      makeItem('Grid stability improves with battery storage.', 50, 700, 260, 12),
    ];
    const page2Items = [
      makeItem('Modern GRID   STABILITY requires forecasting.', 50, 720, 260, 12),
    ];

    const matches = findPdfTextMatches(
      [
        {
          pageNumber: 2,
          text: buildNormalizedPageText(page2Items).text,
          items: page2Items,
          viewport,
        },
        {
          pageNumber: 1,
          text: buildNormalizedPageText(page1Items).text,
          items: page1Items,
          viewport,
        },
      ],
      'grid stability',
    );

    assert.equal(matches.length, 3);
    assert.equal(matches[0].pageNumber, 1);
    assert.equal(matches[0].matchIndexInPage, 0);
    assert.equal(matches[1].pageNumber, 1);
    assert.equal(matches[1].matchIndexInPage, 1);
    assert.equal(matches[2].pageNumber, 2);
    assert.equal(matches[2].matchIndexInPage, 0);
    assert.ok(matches[0].boxes.length >= 1);
    assert.ok(matches[2].boxes.length >= 1);
    assert.ok(matches[0].boxes[0][2] < 260 / viewport.width);
  });

  it('findPdfTextMatches works on plain text fallback entries and empty queries', () => {
    const matches = findPdfTextMatches(
      [
        { pageNumber: 1, text: 'Alpha Beta Gamma' },
        { pageNumber: 2, text: 'beta delta beta' },
      ],
      'beta',
    );
    assert.equal(matches.length, 3);
    assert.deepEqual(matches[0].boxes, []);
    assert.deepEqual(findPdfTextMatches([{ pageNumber: 1, text: 'Alpha' }], '   '), []);
  });

  it('computeSpanRangeBoxes produces sub-span boxes across multiple spans', () => {
    const items = [makeItem('Hello', 40, 700, 50, 12), makeItem('World', 100, 700, 50, 12)];
    const { spans } = buildNormalizedPageText(items);
    const boxes = computeSpanRangeBoxes(spans, viewport, 2, 9);
    assert.equal(boxes.length, 2);
    assert.ok(boxes[0][0] < boxes[1][0]);
  });

  it('stepFindIndex wraps around cleanly in both directions', () => {
    assert.equal(stepFindIndex(0, 1, 3), 1);
    assert.equal(stepFindIndex(2, 1, 3), 0);
    assert.equal(stepFindIndex(0, -1, 3), 2);
    assert.equal(stepFindIndex(0, 1, 0), 0);
  });

  it('caches normalized page text and produces identical lazy boxes via deferBoxes + computePdfMatchBoxes', () => {
    const page1Items = Array.from({ length: 20 }, (_, i) =>
      makeItem(i % 4 === 0 ? `Methodology block ${i}` : `Background text ${i}`, 40 + (i % 4) * 120, 740 - i * 24, 110, 12),
    );
    const page2Items = Array.from({ length: 16 }, (_, i) =>
      makeItem(i % 3 === 0 ? `Methodology section ${i}` : `Discussion line ${i}`, 40 + (i % 4) * 120, 740 - i * 24, 110, 12),
    );

    const cached1 = getCachedNormalizedPageText(page1Items);
    const cached2 = getCachedNormalizedPageText(page1Items);
    assert.strictEqual(cached1, cached2, 'Expected WeakMap cache hit for unchanged items array');

    const pages = [
      { pageNumber: 1, text: cached1.text, items: page1Items, viewport },
      { pageNumber: 2, text: getCachedNormalizedPageText(page2Items).text, items: page2Items, viewport },
    ];
    const pageByNum = new Map(pages.map((p) => [p.pageNumber, p]));

    const eager = findPdfTextMatches(pages, 'methodology');
    const deferred = findPdfTextMatches(pages, 'methodology', { deferBoxes: true });
    assert.equal(deferred.length, eager.length);
    assert.ok(eager.length >= 10);

    for (let i = 0; i < eager.length; i += 1) {
      assert.equal(deferred[i].id, eager[i].id);
      assert.equal(deferred[i].start, eager[i].start);
      assert.equal(deferred[i].end, eager[i].end);
      assert.deepEqual(deferred[i].boxes, []);
      const lazyBoxes = computePdfMatchBoxes(pageByNum.get(deferred[i].pageNumber)!, deferred[i]);
      assert.deepEqual(lazyBoxes, eager[i].boxes);
    }

    const page2Only = findPdfTextMatches(pages, 'methodology', { boxPages: new Set([2]) });
    assert.ok(page2Only.filter((m) => m.pageNumber === 1).every((m) => m.boxes.length === 0));
    assert.ok(page2Only.filter((m) => m.pageNumber === 2).every((m) => m.boxes.length >= 1));
  });
});
