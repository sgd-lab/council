import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNgramHashes,
  computeNgramOverlap,
  createInlineWorker,
  diffTextLines,
  fnv1a64Hex,
  scanRegexMatches,
  TextMatchWorkerClient,
} from './textMatchWorker';

test('diffTextLines accurately computes unchanged, added, and removed lines', () => {
  const diff = diffTextLines(
    'Line 1\nLine 2\nLine 3\nLine 4',
    'Line 1\nLine 2 edited\nLine 3\nLine 4\nLine 5',
  );

  assert.equal(diff.unchangedCount, 3);
  assert.equal(diff.removedCount, 1);
  assert.equal(diff.addedCount, 2);
  assert.ok(diff.lines.some((line) => line.type === 'remove' && line.text === 'Line 2'));
  assert.ok(diff.lines.some((line) => line.type === 'add' && line.text === 'Line 2 edited'));
  assert.ok(diff.lines.some((line) => line.type === 'add' && line.text === 'Line 5'));
});

test('computeNgramHashes and computeNgramOverlap compute deterministic hashes and similarity', () => {
  assert.equal(fnv1a64Hex('scholarly citation'), fnv1a64Hex('scholarly citation'));
  assert.notEqual(fnv1a64Hex('alpha'), fnv1a64Hex('beta'));

  const hashes = computeNgramHashes('The quick brown fox jumps over the lazy dog', 3);
  assert.equal(hashes.totalShingles, 7);
  assert.equal(hashes.uniqueHashes.length, 7);

  const identical = computeNgramOverlap(
    'Randomized controlled trials reduce selection bias in clinical medicine.',
    'Randomized controlled trials reduce selection bias in clinical medicine.',
    3,
  );
  assert.equal(identical.jaccardSimilarity, 1);
  assert.equal(identical.containmentAInB, 1);

  const partial = computeNgramOverlap(
    'Randomized controlled trials reduce selection bias in clinical medicine.',
    'Randomized controlled trials evaluate treatment efficacy in oncology.',
    3,
  );
  assert.ok(partial.sharedHashCount >= 1);
  assert.ok(partial.jaccardSimilarity > 0 && partial.jaccardSimilarity < 1);
});

test('scanRegexMatches captures matches, respects maxMatches, and protects against zero-width loops', () => {
  const res = scanRegexMatches(
    'See [ev-12] and [ev-4] for details, plus [ev-99].',
    '\\[ev-(\\d+)\\]',
    'g',
    2,
  );
  assert.equal(res.matches.length, 2);
  assert.equal(res.truncated, true);
  assert.equal(res.matches[0].match, '[ev-12]');
  assert.deepEqual(res.matches[0].groups, ['12']);
  assert.equal(res.matches[1].match, '[ev-4]');

  // Zero-width regex must not hang
  const zeroWidth = scanRegexMatches('abc', 'a*', 'g', 20);
  assert.ok(zeroWidth.matches.length > 0 && zeroWidth.matches.length <= 20);
});

test('createInlineWorker and TextMatchWorkerClient fall back gracefully in Node and support AbortSignal', async () => {
  const handle = createInlineWorker<string, string>(
    '(function(x) { return x.toUpperCase(); })',
    (x) => x.toUpperCase(),
  );
  assert.equal(handle.mode, 'fallback');
  assert.equal(await handle.execute('council'), 'COUNCIL');
  handle.dispose();

  const client = new TextMatchWorkerClient();
  try {
    assert.equal(client.mode, 'fallback');
    const diffRes = await client.diffText('alpha\nbeta', 'alpha\ngamma');
    assert.equal(diffRes.unchangedCount, 1);
    assert.equal(diffRes.addedCount, 1);
    assert.equal(diffRes.removedCount, 1);

    const scanRes = await client.scanRegex('DOI 10.1000/xyz123', '10\\.\\d{4,9}/\\S+', {
      flags: 'gi',
    });
    assert.equal(scanRes.matches.length, 1);
    assert.equal(scanRes.matches[0].match, '10.1000/xyz123');

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => client.hashNgrams('abort me quickly', 2, { signal: ac.signal }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
  } finally {
    client.dispose();
  }
});
