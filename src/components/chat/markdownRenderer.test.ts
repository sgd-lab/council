import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearMarkdownCache,
  createMarkdownRenderer,
  defaultMarkdownUrlTransform,
  ensureKatexLoaded,
  ENTRY_OVERHEAD_CHARS,
  getMarkdownCacheStats,
  hasMathDelimiters,
  isKatexLoaded,
  MAX_CACHEABLE_ENTRY_CHARS,
  MAX_CACHED_CHARS,
  preserveCouncilCitationLinks,
  splitStableMarkdownBlocks,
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

test('markdownRenderer parses GFM tables, lazy KaTeX math, preserves [E1] citations, and blocks javascript: URLs', async () => {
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

  // Sync fast-path before KaTeX is loaded: non-math never triggers pending, math marks mathPending and skips cache.
  const plainEntry = renderer.parse('Plain prose without math [E1]');
  assert.equal(plainEntry.mathPending, false);
  if (!isKatexLoaded()) {
    const preEntry = renderer.parse(sample);
    assert.equal(preEntry.mathPending, true);
    assert.equal(renderer.remember(preEntry), false);
  }

  const loaded = await ensureKatexLoaded();
  assert.equal(loaded, true);
  assert.equal(isKatexLoaded(), true);

  const entry = renderer.parse(sample);
  assert.equal(entry.mathPending, false);
  const json = JSON.stringify(entry.tree);
  assert.match(json, /"tagName":"table"/);
  assert.match(json, /katex/);
  assert.match(json, /#citation-E12/);
  assert.equal(/javascript:/i.test(json), false);

  assert.equal(defaultMarkdownUrlTransform('javascript:alert(1)'), '');
  assert.equal(defaultMarkdownUrlTransform('https://example.org/paper'), 'https://example.org/paper');
  assert.equal(defaultMarkdownUrlTransform('#citation-E4'), '#citation-E4');
});

test('hasMathDelimiters detects math syntax and skips plain prose', () => {
  assert.equal(hasMathDelimiters('Plain prose with [E1] citations and **bold**.'), false);
  assert.equal(hasMathDelimiters('Inline $E = mc^2$ formula'), true);
  assert.equal(hasMathDelimiters('Paren math \\(x + y\\)'), true);
  assert.equal(hasMathDelimiters('Bracket math \\[\\sum x_i\\]'), true);
});

test('splitStableMarkdownBlocks respects fences, display math, lists, and reference definitions', () => {
  // Basic multi-block split
  const basic = splitStableMarkdownBlocks('## Heading\n\nParagraph 1.\n\nParagraph 2 tail');
  assert.deepEqual(basic.stableBlocks, ['## Heading', 'Paragraph 1.']);
  assert.equal(basic.activeTail, 'Paragraph 2 tail');

  // Unclosed fenced code block with internal blank lines must stay together in activeTail
  const openFence = splitStableMarkdownBlocks('Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;');
  assert.deepEqual(openFence.stableBlocks, ['Intro']);
  assert.equal(openFence.activeTail, '```ts\nconst a = 1;\n\nconst b = 2;');

  // Closed display math with internal blank line stays intact
  const displayMath = splitStableMarkdownBlocks('$$\na = 1\n\nb = 2\n$$\n\nNext paragraph');
  assert.deepEqual(displayMath.stableBlocks, ['$$\na = 1\n\nb = 2\n$$']);
  assert.equal(displayMath.activeTail, 'Next paragraph');

  // Ordered list items separated by blank lines merge to preserve numbering
  const ordered = splitStableMarkdownBlocks('1. First\n\n2. Second\n\nTrailing');
  assert.deepEqual(ordered.stableBlocks, ['1. First\n\n2. Second']);
  assert.equal(ordered.activeTail, 'Trailing');

  // Reference-style link definitions fall back to single activeTail for correctness
  const refDef = splitStableMarkdownBlocks('See [ref][1].\n\n[1]: https://example.org');
  assert.deepEqual(refDef.stableBlocks, []);
  assert.equal(refDef.activeTail, 'See [ref][1].\n\n[1]: https://example.org');
});

test('parseStreaming reuses cached completed blocks without evicting main 500k LRU cache', () => {
  clearMarkdownCache();
  const renderer = createMarkdownRenderer();

  // Seed main 500k LRU cache with 4 prior 100k messages (400k chars)
  const prior = ['p0', 'p1', 'p2', 'p3'].map((id) => `${id} ${'z'.repeat(100_000)}`);
  for (const msg of prior) {
    const e = renderer.parse(msg);
    renderer.remember(e);
  }
  assert.equal(getMarkdownCacheStats().entries, 4);

  // Stream a multi-block message across growing prefixes
  const prefix1 = '## Section 1\n\nCompleted paragraph one.\n\nStreaming tail a';
  const prefix2 = '## Section 1\n\nCompleted paragraph one.\n\nStreaming tail abcd';

  const s1 = renderer.parseStreaming(prefix1);
  renderer.elementStreaming(s1);
  const s2 = renderer.parseStreaming(prefix2);
  renderer.elementStreaming(s2);

  assert.equal(s1.stableEntries.length, 2);
  assert.equal(s2.stableEntries.length, 2);
  // Exact same cached entry & ReactElement reference reused for completed blocks
  assert.equal(s1.stableEntries[0], s2.stableEntries[0]);
  assert.equal(s1.stableEntries[1], s2.stableEntries[1]);
  assert.ok(s2.stableEntries[0]?.element);

  // Main 500k LRU cache must be completely untouched — all 4 prior messages survive!
  assert.equal(getMarkdownCacheStats().entries, 4);
  for (const msg of prior) {
    assert.equal(renderer.parse(msg).fromCache, true);
  }
});
