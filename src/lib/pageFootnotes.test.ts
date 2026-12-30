import test from 'node:test';
import assert from 'node:assert/strict';
import {
  A4_PRINTABLE_PAGE_HEIGHT_PX,
  assignFootnotesToPages,
} from './pageFootnotes';
import type { ScholarlyFootnote } from '../council/scholarlyNodes';

function makeFootnote(id: string, number: number, body: string): ScholarlyFootnote {
  return {
    id,
    number,
    body,
    occurrenceCount: 1,
    hasDefinition: true,
  };
}

test('assignFootnotesToPages groups footnotes onto the page where their first marker appears', () => {
  const footnotes = [
    makeFootnote('fn-1', 1, 'First page archival citation.'),
    makeFootnote('fn-2', 2, 'Second note on page 1.'),
    makeFootnote('fn-3', 3, 'Page 2 methodological note.'),
    makeFootnote('fn-4', 4, 'Page 3 appendix commentary.'),
  ];
  const markers = [
    { footnoteId: 'fn-1', offsetTop: 180 },
    { footnoteId: 'fn-2', offsetTop: 720 },
    { footnoteId: 'fn-3', offsetTop: 1120 },
    // Repeated marker for fn-1 on page 2 should keep fn-1 on page 1
    { footnoteId: 'fn-1', offsetTop: 1250 },
    { footnoteId: 'fn-4', offsetTop: 2150 },
  ];

  const summary = assignFootnotesToPages(markers, footnotes, 2600, A4_PRINTABLE_PAGE_HEIGHT_PX);
  assert.equal(summary.totalPages, 3);
  assert.equal(summary.groups.length, 3);
  assert.deepEqual(
    summary.groups.map((g) => ({
      page: g.pageNumber,
      ids: g.footnotes.map((f) => f.id),
    })),
    [
      { page: 1, ids: ['fn-1', 'fn-2'] },
      { page: 2, ids: ['fn-3'] },
      { page: 3, ids: ['fn-4'] },
    ],
  );
});

test('assignFootnotesToPages places unreferenced footnotes on the last page', () => {
  const footnotes = [
    makeFootnote('fn-1', 1, 'Referenced on page 1.'),
    makeFootnote('fn-orphan', 2, 'Unreferenced definition.'),
  ];
  const markers = [{ footnoteId: 'fn-1', offsetTop: 200 }];

  const summary = assignFootnotesToPages(markers, footnotes, 1900, 960);
  assert.equal(summary.totalPages, 2);
  assert.deepEqual(
    summary.groups.map((g) => ({
      page: g.pageNumber,
      ids: g.footnotes.map((f) => f.id),
    })),
    [
      { page: 1, ids: ['fn-1'] },
      { page: 2, ids: ['fn-orphan'] },
    ],
  );
});

test('assignFootnotesToPages returns page count with empty groups when no footnotes exist', () => {
  const summary = assignFootnotesToPages([], [], 2100, 960);
  assert.equal(summary.totalPages, 3);
  assert.deepEqual(summary.groups, []);
});
