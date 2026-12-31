import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTEXT_METER_VISIBILITY_THRESHOLD_PCT,
  CORE_STUDIO_TABS,
  OUTLINE_DOCKED_MIN_WIDTH_PX,
  computeFloatingBubblePosition,
  computeSetupProgress,
  estimateWordCount,
  formatCompactResearchModeLabel,
  formatEditorialRelativeTime,
  getSecondarySurfaceMeta,
  isCoreStudioTab,
  resolveOutlineDisplayMode,
  selectRecentWorkItems,
  shouldShowContextMeter,
} from './editorialLayoutHelpers.ts';

test('resolveOutlineDisplayMode docks at >= 760px and switches to overlay below threshold or in reading mode', () => {
  assert.equal(resolveOutlineDisplayMode(OUTLINE_DOCKED_MIN_WIDTH_PX), 'docked');
  assert.equal(resolveOutlineDisplayMode(920), 'docked');
  assert.equal(resolveOutlineDisplayMode(OUTLINE_DOCKED_MIN_WIDTH_PX - 1), 'overlay');
  assert.equal(resolveOutlineDisplayMode(520), 'overlay');
  assert.equal(resolveOutlineDisplayMode(1100, true), 'overlay');
  assert.equal(resolveOutlineDisplayMode(0), 'docked');
  assert.equal(resolveOutlineDisplayMode(Number.NaN), 'docked');
});

test('Core Studio tabs and plain-language secondary surface labels map accurately', () => {
  assert.deepEqual([...CORE_STUDIO_TABS], ['report', 'matrix', 'pdf']);
  assert.equal(isCoreStudioTab('report'), true);
  assert.equal(isCoreStudioTab('matrix'), true);
  assert.equal(isCoreStudioTab('pdf'), true);
  assert.equal(isCoreStudioTab('storm'), false);
  assert.equal(isCoreStudioTab('review'), false);
  assert.equal(isCoreStudioTab('subagents'), false);

  assert.equal(getSecondarySurfaceMeta('report'), null);
  assert.equal(getSecondarySurfaceMeta('storm')?.label, 'Adversarial Review');
  assert.equal(getSecondarySurfaceMeta('review')?.label, 'Claim Provenance');
  assert.equal(getSecondarySurfaceMeta('subagents')?.label, 'Research Agents');
  assert.equal(getSecondarySurfaceMeta('side-thread')?.label, 'Side Thread');
});

test('shouldShowContextMeter hides ambient meter below 25% and surfaces at >= 25%', () => {
  assert.equal(shouldShowContextMeter(0), false);
  assert.equal(shouldShowContextMeter(12.5), false);
  assert.equal(shouldShowContextMeter(CONTEXT_METER_VISIBILITY_THRESHOLD_PCT - 0.1), false);
  assert.equal(shouldShowContextMeter(CONTEXT_METER_VISIBILITY_THRESHOLD_PCT), true);
  assert.equal(shouldShowContextMeter(78), true);
  assert.equal(shouldShowContextMeter(null), false);
  assert.equal(shouldShowContextMeter(undefined), false);
  assert.equal(shouldShowContextMeter(Number.NaN), false);
});

test('formatCompactResearchModeLabel keeps composer mode pill concise', () => {
  assert.equal(formatCompactResearchModeLabel('auto', 'balanced', false), 'Balanced');
  assert.equal(formatCompactResearchModeLabel('auto', 'deep', true), 'Max rigor · Mesh');
  assert.equal(formatCompactResearchModeLabel('chat', 'fast', false), 'Chat');
  assert.equal(formatCompactResearchModeLabel('edit', 'balanced', false), 'Edit');
  assert.equal(formatCompactResearchModeLabel('research', 'deep', false), 'Research · Max rigor');
  assert.equal(formatCompactResearchModeLabel('research', 'fast', true), 'Research · Fast · Mesh');
});

test('selectRecentWorkItems filters archived items, sorts newest first, and computes word counts', () => {
  const items = selectRecentWorkItems(
    [
      {
        id: 'old',
        title: 'Older Memo',
        updatedAt: 1_000,
        reportMarkdown: '# Title\nOne two three four.',
      },
      {
        id: 'archived',
        title: 'Archived Study',
        updatedAt: 9_999,
        isArchived: true,
        wordCount: 800,
      },
      {
        id: 'newest',
        title: '   ',
        updatedAt: 5_000,
        wordCount: 1420,
        sourceCount: 12,
      },
      {
        id: 'iso-date',
        title: 'ISO Dated Draft',
        updatedAt: '2026-12-28T10:00:00Z',
        reportMarkdown: 'Alpha beta gamma',
      },
    ],
    2,
  );

  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'iso-date');
  assert.equal(items[0].wordCount, 3);
  assert.equal(items[0].hasManuscript, true);
  assert.equal(items[1].id, 'newest');
  assert.equal(items[1].title, 'Untitled investigation');
  assert.equal(items[1].wordCount, 1420);
  assert.equal(items[1].sourceCount, 12);
});

test('estimateWordCount ignores fenced code blocks and markdown syntax', () => {
  const md = '# Heading\n\nParagraph with **bold** and `code`.\n\n```ts\nconst hidden = 1;\n```\n\nEnd.';
  assert.equal(estimateWordCount(md), 6);
  assert.equal(estimateWordCount('   '), 0);
  assert.equal(estimateWordCount(null), 0);
});

test('formatEditorialRelativeTime formats human readable durations', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  assert.equal(formatEditorialRelativeTime(now - 20_000, now), 'Just now');
  assert.equal(formatEditorialRelativeTime(now - 15 * 60_000, now), '15m ago');
  assert.equal(formatEditorialRelativeTime(now - 4 * 3600_000, now), '4h ago');
  assert.equal(formatEditorialRelativeTime(now - 3 * 86400_000, now), '3d ago');
  assert.equal(formatEditorialRelativeTime(now - 14 * 86400_000, now), 'Dec 16');
  assert.equal(formatEditorialRelativeTime(0, now), '');
});

test('computeSetupProgress produces concise single-row status', () => {
  const partial = computeSetupProgress([
    { done: true },
    { done: true },
    { done: false },
    { done: false },
  ]);
  assert.equal(partial.completed, 2);
  assert.equal(partial.total, 4);
  assert.equal(partial.isComplete, false);
  assert.equal(partial.label, 'Finish workspace setup · 2 of 4');

  const done = computeSetupProgress([{ done: true }, { done: true }]);
  assert.equal(done.isComplete, true);
  assert.equal(done.label, 'Workspace ready');
});

test('computeFloatingBubblePosition centers above selection and flips/clamps near container edges', () => {
  const centered = computeFloatingBubblePosition({
    selectionLeft: 400,
    selectionRight: 520,
    selectionTop: 300,
    selectionBottom: 320,
    bubbleWidth: 240,
    bubbleHeight: 38,
    containerLeft: 0,
    containerRight: 1000,
    containerTop: 0,
    containerBottom: 800,
  });
  assert.equal(centered.placement, 'above');
  assert.equal(centered.left, 340);
  assert.equal(centered.top, 252);

  // Near top-left corner: should clamp left to edgePadding and flip below selection
  const topLeft = computeFloatingBubblePosition({
    selectionLeft: 20,
    selectionRight: 60,
    selectionTop: 20,
    selectionBottom: 40,
    bubbleWidth: 240,
    bubbleHeight: 38,
    containerLeft: 0,
    containerRight: 1000,
    containerTop: 0,
    containerBottom: 800,
  });
  assert.equal(topLeft.placement, 'below');
  assert.equal(topLeft.left, 12);
  assert.equal(topLeft.top, 50);

  // Near right edge: should clamp right without overflowing container
  const rightEdge = computeFloatingBubblePosition({
    selectionLeft: 940,
    selectionRight: 990,
    selectionTop: 200,
    selectionBottom: 220,
    bubbleWidth: 240,
    bubbleHeight: 38,
    containerLeft: 0,
    containerRight: 1000,
    containerTop: 0,
    containerBottom: 800,
  });
  assert.equal(rightEdge.placement, 'above');
  assert.equal(rightEdge.left, 748);
});
