import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatAnnotationsAsMarkdown,
  formatAnnotationsAsZoteroJson,
  formatCitedQuoteMarkdown,
  getHighlightColorMeta,
  HIGHLIGHT_COLORS,
  mergeAdjacentLineRects,
  normalizeHighlightColor,
  normalizeSelectionRects,
  sortAnnotationsSequentially,
  type PdfAnnotationRecord,
} from './annotations';

const SAMPLE_ANNOTATIONS: PdfAnnotationRecord[] = [
  {
    id: 'ann-2',
    docId: 'doc-1',
    page: 3,
    rects: [{ x: 0.1, y: 0.4, w: 0.5, h: 0.03, page: 3 }],
    quote: 'Solid-state electrolytes suppress dendrite propagation.',
    note: 'Key mechanistic claim for Section 2.',
    color: 'sage',
    tags: ['mechanism', 'battery'],
    linkedClaimIds: ['claim-1'],
    createdAt: '2026-12-13T10:02:00Z',
    updatedAt: '2026-12-13T10:02:00Z',
  },
  {
    id: 'ann-1',
    docId: 'doc-1',
    page: 1,
    rects: [{ x: 0.15, y: 0.25, w: 0.6, h: 0.025, page: 1 }],
    quote: 'Ionic conductivity reached 12 mS/cm at room temperature.',
    note: '',
    color: 'amber',
    tags: [],
    linkedClaimIds: [],
    createdAt: '2026-12-13T10:01:00Z',
    updatedAt: '2026-12-13T10:01:00Z',
  },
  {
    id: 'ann-3',
    docId: 'doc-1',
    page: 1,
    rects: [{ x: 0.12, y: 0.12, w: 0.4, h: 0.025, page: 1 }],
    quote: 'Abstract summary finding.',
    note: 'Check replication details.',
    color: 'rose',
    tags: ['followup'],
    linkedClaimIds: [],
    createdAt: '2026-12-13T10:05:00Z',
    updatedAt: '2026-12-13T10:05:00Z',
  },
];

describe('PDF annotations helpers and export formatting', () => {
  it('exposes the 4 primary highlight colors and normalizes legacy aliases safely', () => {
    assert.deepEqual(
      HIGHLIGHT_COLORS.map((c) => c.id),
      ['amber', 'sage', 'sky', 'rose'],
    );
    assert.equal(normalizeHighlightColor('amber'), 'amber');
    assert.equal(normalizeHighlightColor('yellow'), 'amber');
    assert.equal(normalizeHighlightColor('green'), 'sage');
    assert.equal(normalizeHighlightColor('blue'), 'sky');
    assert.equal(normalizeHighlightColor('pink'), 'rose');
    assert.equal(normalizeHighlightColor('unknown'), 'amber');
    assert.equal(getHighlightColorMeta('sky').label, 'Sky');
  });

  it('normalizes client rects into clamped 0..1 coordinates and merges adjacent same-line spans', () => {
    const container = { left: 100, top: 200, width: 500, height: 1000 };
    const rects = normalizeSelectionRects(
      [
        { left: 150, top: 300, width: 100, height: 20 },
        { left: 252, top: 301, width: 120, height: 19 },
        { left: 150, top: 340, width: 200, height: 20 },
        { left: 150, top: 300, width: 0.5, height: 20 },
      ],
      container,
      2,
    );
    assert.equal(rects.length, 2);
    assert.equal(rects[0].page, 2);
    assert.ok(rects[0].x >= 0 && rects[0].x <= 1);
    assert.ok(rects[0].w > 0.43 && rects[0].w < 0.46);
    assert.equal(rects[1].y, 0.14);

    const unmerged = mergeAdjacentLineRects([
      { x: 0.1, y: 0.1, w: 0.2, h: 0.02, page: 1 },
      { x: 0.6, y: 0.1, w: 0.2, h: 0.02, page: 1 },
    ]);
    assert.equal(unmerged.length, 2);
  });

  it('sorts annotations sequentially by page, vertical y position, and horizontal x position', () => {
    const sorted = sortAnnotationsSequentially(SAMPLE_ANNOTATIONS);
    assert.deepEqual(
      sorted.map((a) => a.id),
      ['ann-3', 'ann-1', 'ann-2'],
    );
  });

  it('exports annotations to structured Markdown grouped by page', () => {
    const md = formatAnnotationsAsMarkdown(SAMPLE_ANNOTATIONS, 'Sulfide Electrolytes');
    assert.ok(md.includes('# Annotations: Sulfide Electrolytes'));
    assert.ok(md.includes('## Page 1'));
    assert.ok(md.includes('## Page 3'));
    assert.ok(md.indexOf('Abstract summary finding.') < md.indexOf('Ionic conductivity reached 12 mS/cm'));
    assert.ok(md.includes('**Note:** Key mechanistic claim for Section 2.'));
    assert.ok(md.includes('#mechanism #battery'));

    const emptyMd = formatAnnotationsAsMarkdown([], 'Empty Doc');
    assert.ok(emptyMd.includes('_No annotations recorded._'));
  });

  it('exports annotations to Zotero-compatible JSON payload with 0-based pageIndex and [x1,y1,x2,y2] rects', () => {
    const payload = formatAnnotationsAsZoteroJson(SAMPLE_ANNOTATIONS, 'doc-1', 'Sulfide Electrolytes');
    assert.equal(payload.format, 'zotero');
    assert.equal(payload.docId, 'doc-1');
    assert.equal(payload.items.length, 3);
    assert.equal(payload.items[0].key, 'ann-3');
    assert.equal(payload.items[0].annotationType, 'highlight');
    assert.equal(payload.items[0].annotationPosition.pageIndex, 0);
    assert.equal(payload.items[2].annotationPosition.pageIndex, 2);
    assert.deepEqual(payload.items[2].annotationPosition.rects[0], [0.1, 0.4, 0.6, 0.43]);
    assert.deepEqual(payload.items[2].tags, [{ tag: 'mechanism' }, { tag: 'battery' }]);
  });

  it('formats cited PDF quotes cleanly with optional margin note', () => {
    const withoutNote = formatCitedQuoteMarkdown({
      docId: 'doc-1',
      title: 'Battery Review',
      page: 4,
      quote: 'Conductivity reached 12 mS/cm.',
    });
    assert.equal(withoutNote, '> "Conductivity reached 12 mS/cm." — *Battery Review*, p. 4');

    const withNote = formatCitedQuoteMarkdown({
      docId: 'doc-1',
      title: 'Battery Review',
      page: 4,
      quote: 'Conductivity reached 12 mS/cm.',
      note: 'Compare with oxide baseline.',
    });
    assert.equal(
      withNote,
      '> "Conductivity reached 12 mS/cm." — *Battery Review*, p. 4\n\nCompare with oxide baseline.',
    );
  });
});
