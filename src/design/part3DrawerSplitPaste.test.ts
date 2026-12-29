import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAWER_DESKTOP_BREAKPOINT_PX,
  SHEET_DISMISS_OFFSET_PX,
  SHEET_DISMISS_VELOCITY_PX,
  classifyWorkspaceSkeletonKind,
  formatPasteByteSize,
  isPreviewableImageMime,
  resolveDrawerPresentation,
  sanitizePasteFilename,
  shouldDismissBottomSheetDrag,
} from './drawerAndPasteHelpers';

test('resolveDrawerPresentation switches cleanly between mobile sheet and desktop drawer at 1024px', () => {
  assert.equal(resolveDrawerPresentation(320), 'sheet');
  assert.equal(resolveDrawerPresentation(390), 'sheet');
  assert.equal(resolveDrawerPresentation(768), 'sheet');
  assert.equal(resolveDrawerPresentation(DRAWER_DESKTOP_BREAKPOINT_PX - 1), 'sheet');
  assert.equal(resolveDrawerPresentation(DRAWER_DESKTOP_BREAKPOINT_PX), 'drawer');
  assert.equal(resolveDrawerPresentation(1440), 'drawer');
  assert.equal(resolveDrawerPresentation(Number.NaN), 'sheet');
});

test('shouldDismissBottomSheetDrag handles offset thresholds, downward flicks, and upward drags', () => {
  // Small downward tug should snap back
  assert.equal(shouldDismissBottomSheetDrag(20, 120), false);
  assert.equal(shouldDismissBottomSheetDrag(SHEET_DISMISS_OFFSET_PX - 1, 0), false);

  // Dragging past offset threshold dismisses even at zero velocity
  assert.equal(shouldDismissBottomSheetDrag(SHEET_DISMISS_OFFSET_PX, 0), true);
  assert.equal(shouldDismissBottomSheetDrag(160, 40), true);

  // Fast downward flick past minimum offset dismisses
  assert.equal(shouldDismissBottomSheetDrag(40, SHEET_DISMISS_VELOCITY_PX), true);
  // Fast downward velocity with negligible offset does not misfire
  assert.equal(shouldDismissBottomSheetDrag(10, 900), false);

  // Upward drag never dismisses
  assert.equal(shouldDismissBottomSheetDrag(-120, -600), false);
  assert.equal(shouldDismissBottomSheetDrag(Number.NaN, 500), false);
});

test('formatPasteByteSize formats bytes, kilobytes, and megabytes cleanly', () => {
  assert.equal(formatPasteByteSize(0), '0 B');
  assert.equal(formatPasteByteSize(512), '512 B');
  assert.equal(formatPasteByteSize(1536), '1.5 KB');
  assert.equal(formatPasteByteSize(2.5 * 1024 * 1024), '2.50 MB');
  assert.equal(formatPasteByteSize(-10), '0 B');
  assert.equal(formatPasteByteSize(Number.NaN), '0 B');
});

test('sanitizePasteFilename strips illegal characters and preserves or appends extensions', () => {
  assert.equal(sanitizePasteFilename('figure-1.png'), 'figure-1.png');
  assert.equal(sanitizePasteFilename('  experiment/results:2026?.png  '), 'experiment-results-2026.png');
  assert.equal(sanitizePasteFilename('table snapshot', '.png'), 'table snapshot.png');
  assert.equal(sanitizePasteFilename('notes', 'md'), 'notes.md');
  assert.equal(sanitizePasteFilename('   ', '.jpg'), 'pasted-media.jpg');
});

test('isPreviewableImageMime accurately distinguishes raster images from documents', () => {
  assert.equal(isPreviewableImageMime('image/png'), true);
  assert.equal(isPreviewableImageMime('image/jpeg'), true);
  assert.equal(isPreviewableImageMime('image/webp'), true);
  assert.equal(isPreviewableImageMime('image/gif'), true);
  assert.equal(isPreviewableImageMime('', 'chart-capture.PNG'), true);
  assert.equal(isPreviewableImageMime('application/pdf', 'paper.pdf'), false);
  assert.equal(isPreviewableImageMime('text/markdown', 'draft.md'), false);
});

test('classifyWorkspaceSkeletonKind maps every major Council workspace screen to a layout-matched skeleton', () => {
  assert.equal(classifyWorkspaceSkeletonKind('Home Launchpad'), 'home');
  assert.equal(classifyWorkspaceSkeletonKind('Research Chat'), 'chat');
  assert.equal(classifyWorkspaceSkeletonKind('Subagent Activity'), 'chat');
  assert.equal(classifyWorkspaceSkeletonKind('Publication Studio'), 'studio');
  assert.equal(classifyWorkspaceSkeletonKind('Draft Audit'), 'studio');
  assert.equal(classifyWorkspaceSkeletonKind('STORM Roundtable'), 'studio');
  assert.equal(classifyWorkspaceSkeletonKind('Knowledge Library'), 'library');
  assert.equal(classifyWorkspaceSkeletonKind('Citation Graph'), 'library');
  assert.equal(classifyWorkspaceSkeletonKind('Research Alerts'), 'library');
  assert.equal(classifyWorkspaceSkeletonKind('Evidence Matrix'), 'matrix');
  assert.equal(classifyWorkspaceSkeletonKind('PDF Passage Viewer'), 'pdf');
  assert.equal(classifyWorkspaceSkeletonKind('Settings'), 'settings');
  assert.equal(classifyWorkspaceSkeletonKind('Privacy & Air-Gap'), 'settings');
  assert.equal(classifyWorkspaceSkeletonKind('Unknown Surface'), 'default');
  assert.equal(classifyWorkspaceSkeletonKind(''), 'default');
});
