import assert from 'node:assert/strict';
import test from 'node:test';
import { nextCouncilTheme } from './theme';

test('nextCouncilTheme cycles light -> sepia -> dark -> light', () => {
  assert.equal(nextCouncilTheme('light'), 'sepia');
  assert.equal(nextCouncilTheme('sepia'), 'dark');
  assert.equal(nextCouncilTheme('dark'), 'light');
});
