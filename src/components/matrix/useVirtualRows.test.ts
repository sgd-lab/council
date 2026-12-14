import test from 'node:test';
import assert from 'node:assert/strict';
import { computeScrollToRowOffset, computeVirtualWindow } from './useVirtualRows';

test('computeVirtualWindow renders O(visible) slice for 1,000 rows', () => {
  const win = computeVirtualWindow({
    totalCount: 1000,
    scrollTop: 0,
    viewportHeight: 600,
    estimatedRowHeight: 60,
    overscan: 5,
  });

  assert.equal(win.startIndex, 0);
  assert.equal(win.endIndex, 14);
  assert.equal(win.visibleCount, 15);
  assert.ok(win.visibleCount <= 25);
  assert.equal(win.totalHeight, 60000);
  assert.equal(win.topSpacerHeight, 0);
  assert.equal(win.bottomSpacerHeight, 60000 - 15 * 60);
});

test('computeVirtualWindow tracks scrolled mid-table slice accurately on 5,000 rows', () => {
  const win = computeVirtualWindow({
    totalCount: 5000,
    scrollTop: 120000,
    viewportHeight: 600,
    estimatedRowHeight: 60,
    overscan: 4,
  });

  assert.equal(win.startIndex, 1996);
  assert.equal(win.endIndex, 2013);
  assert.equal(win.visibleCount, 18);
  assert.equal(win.topSpacerHeight, 1996 * 60);
  assert.equal(win.topSpacerHeight + win.visibleCount * 60 + win.bottomSpacerHeight, win.totalHeight);
  assert.equal(win.rowOffsets[0], 1996 * 60);
  assert.equal(win.rowOffsets[win.rowOffsets.length - 1], 2013 * 60);
});

test('computeVirtualWindow supports variable measured row heights', () => {
  const measured = new Map<number, number>([
    [0, 100],
    [1, 140],
    [2, 80],
  ]);

  const win = computeVirtualWindow({
    totalCount: 100,
    scrollTop: 220,
    viewportHeight: 300,
    estimatedRowHeight: 60,
    overscan: 2,
    measuredHeights: measured,
  });

  assert.equal(win.startIndex, 0);
  assert.ok(win.visibleCount < 20);
  assert.equal(win.totalHeight, 100 + 140 + 80 + 97 * 60);
  assert.equal(win.rowOffsets[0], 0);
  assert.equal(win.rowOffsets[1], 100);
  assert.equal(win.rowOffsets[2], 240);
  assert.equal(win.rowOffsets[3], 320);
});

test('computeVirtualWindow handles empty dataset', () => {
  const win = computeVirtualWindow({
    totalCount: 0,
    scrollTop: 200,
    viewportHeight: 500,
    estimatedRowHeight: 60,
  });

  assert.equal(win.startIndex, 0);
  assert.equal(win.endIndex, -1);
  assert.equal(win.visibleCount, 0);
  assert.equal(win.totalHeight, 0);
  assert.equal(win.topSpacerHeight, 0);
  assert.equal(win.bottomSpacerHeight, 0);
});

test('computeScrollToRowOffset aligns rows for auto, start, center, and end', () => {
  const autoBelow = computeScrollToRowOffset({
    index: 20,
    totalCount: 1000,
    scrollTop: 0,
    viewportHeight: 600,
    estimatedRowHeight: 60,
    align: 'auto',
  });
  assert.equal(autoBelow, 21 * 60 - 600);

  const autoVisible = computeScrollToRowOffset({
    index: 5,
    totalCount: 1000,
    scrollTop: 0,
    viewportHeight: 600,
    estimatedRowHeight: 60,
    align: 'auto',
  });
  assert.equal(autoVisible, 0);

  const centerOffset = computeScrollToRowOffset({
    index: 500,
    totalCount: 1000,
    scrollTop: 0,
    viewportHeight: 600,
    estimatedRowHeight: 60,
    align: 'center',
  });
  assert.equal(centerOffset, 500 * 60 - 270);

  const clampedEnd = computeScrollToRowOffset({
    index: 999,
    totalCount: 1000,
    scrollTop: 0,
    viewportHeight: 600,
    estimatedRowHeight: 60,
    align: 'start',
  });
  assert.equal(clampedEnd, 1000 * 60 - 600);
});
