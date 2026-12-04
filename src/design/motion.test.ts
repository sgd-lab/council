import assert from 'node:assert/strict';
import test from 'node:test';
import { COUNCIL_MOTION } from './motion';

test('COUNCIL_MOTION enforces bounded staggerDelay and valid bezier tuples', () => {
  assert.equal(COUNCIL_MOTION.curves.arrive.length, 4);
  assert.equal(COUNCIL_MOTION.curves.exit.length, 4);
  assert.equal(COUNCIL_MOTION.curves.snap.length, 4);
  assert.equal(COUNCIL_MOTION.staggerDelay(0), 0);
  assert.ok(COUNCIL_MOTION.staggerDelay(20) <= 0.13);
});
