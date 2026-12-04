import assert from 'node:assert/strict';
import test from 'node:test';
import { nextSeqIndex } from './keyboard';

test('nextSeqIndex clamps cleanly at list boundaries', () => {
  assert.equal(nextSeqIndex(-1, 5, 'next'), 0);
  assert.equal(nextSeqIndex(-1, 5, 'prev'), 4);
  assert.equal(nextSeqIndex(0, 5, 'prev'), 0);
  assert.equal(nextSeqIndex(4, 5, 'next'), 4);
  assert.equal(nextSeqIndex(2, 5, 'next'), 3);
  assert.equal(nextSeqIndex(0, 0, 'next'), -1);
});
