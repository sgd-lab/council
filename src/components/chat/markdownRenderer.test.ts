import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearMarkdownCache,
  createMarkdownRenderer,
  defaultMarkdownUrlTransform,
  ENTRY_OVERHEAD_CHARS,
  getMarkdownCacheStats,
  MAX_CACHEABLE_ENTRY_CHARS,
  MAX_CACHED_CHARS,
  preserveCouncilCitationLinks,
} from './markdownRenderer';

test('markdownRenderer exposes exact 500k LRU cache budget constants', () => {
  assert.equal(MAX_CACHED_CHARS, 500_000);
  assert.equal(ENTRY_OVERHEAD_CHARS, 200);
  assert.equal(MAX_CACHEABLE_ENTRY_CHARS, 125_000);
});

test('markdownRenderer enforces 500k LRU cap and skips entries > 125k', () => {
  clearMarkdownCache();
  const renderer = createMarkdownRenderer();

  // Entry larger than MAX_CACHED_CHARS / 4 (125,000) must NOT be cached
  const huge = 'a'.repeat(130_000);
  const hugeEntry = renderer.parse(huge);
  assert.equal(renderer.remember(hugeEntry), false);
  assert.equal(getMarkdownCacheStats().entries, 0);

  // Fill cache with six 90,000-char entries (total ~541k > 500k) -> oldest must evict
  const keys = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5'].map((tag) => `${tag} ${'b'.repeat(90_000)}`);
  for (const text of keys) {
    const entry = renderer.parse(text);
    assert.equal(renderer.remember(entry), true);
  }
  const statsAfter = getMarkdownCacheStats();
  assert.ok(statsAfter.cachedChars <= MAX_CACHED_CHARS, `cachedChars=${statsAfter.cachedChars}`);
  assert.equal(statsAfter.entries, 5);

  // k0 should have been evicted; k5 should be a cache hit
  const hitCheck = renderer.parse(keys[5]!);
  assert.equal(hitCheck.fromCache, true);
  const missCheck = renderer.parse(keys[0]!);
  assert.equal(missCheck.fromCache, false);
});

test('markdownRenderer parses GFM tables, KaTeX math, preserves [E1] citations, and blocks javascript: URLs', () => {
  clearMarkdownCache();
  const renderer = createMarkdownRenderer();
  const sample = [
    '| Metric | Value |',
    '| --- | --- |',
    '| Power | $E = mc^2$ [E12] |',
    '',
    'Bad link: [click](javascript:alert(1)) and inline `[E99]` stay untouched.',
  ].join('\n');

  const preserved = preserveCouncilCitationLinks(sample);
  assert.match(preserved, /\[E12\]\(#citation-E12\)/);
  assert.match(preserved, /`\[E99\]`/);

  const entry = renderer.parse(sample);
  const json = JSON.stringify(entry.tree);
  assert.match(json, /"tagName":"table"/);
  assert.match(json, /katex/);
  assert.match(json, /#citation-E12/);
  assert.equal(/javascript:/i.test(json), false);

  assert.equal(defaultMarkdownUrlTransform('javascript:alert(1)'), '');
  assert.equal(defaultMarkdownUrlTransform('https://example.org/paper'), 'https://example.org/paper');
  assert.equal(defaultMarkdownUrlTransform('#citation-E4'), '#citation-E4');
});
