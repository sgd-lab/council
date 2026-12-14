import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildNormalizedPageText,
  computeSpanRangeBoxes,
  computeTextBboxFromItems,
  extractPdfTextItems,
  findPdfTextMatches,
  findTextBbox,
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
});
