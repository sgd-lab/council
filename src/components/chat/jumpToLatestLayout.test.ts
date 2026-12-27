import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveActiveComposerOverlaySide,
  resolveJumpToLatestLayout,
} from './jumpToLatestLayout';
import { studioFeatureRegistry } from '../studio/featurePanelRegistry';

test('resolveJumpToLatestLayout renders compact centered pill when idle on standard pane', () => {
  const layout = resolveJumpToLatestLayout({ overlaySide: 'none', compactPane: false });
  assert.equal(layout.mode, 'pill');
  assert.equal(layout.align, 'center');
  assert.ok(layout.positionClass.includes('left-1/2'));
});

test('resolveJumpToLatestLayout shrinks and shifts right when slash/mention menu is open', () => {
  const layout = resolveJumpToLatestLayout({ overlaySide: 'center', compactPane: false });
  assert.equal(layout.mode, 'icon');
  assert.equal(layout.align, 'right');
  assert.equal(layout.positionClass, 'bottom-3 right-3');
});

test('resolveJumpToLatestLayout shrinks and shifts right when left composer menu is open', () => {
  const layout = resolveJumpToLatestLayout({ overlaySide: 'left', compactPane: false });
  assert.equal(layout.mode, 'icon');
  assert.equal(layout.align, 'right');
  assert.equal(layout.positionClass, 'bottom-3 right-3');
});

test('resolveJumpToLatestLayout shrinks and shifts left when right popover (context meter) is open', () => {
  const layout = resolveJumpToLatestLayout({ overlaySide: 'right', compactPane: false });
  assert.equal(layout.mode, 'icon');
  assert.equal(layout.align, 'left');
  assert.equal(layout.positionClass, 'bottom-3 left-3');
});

test('resolveJumpToLatestLayout uses compact icon dock on narrow/compact subagent pane', () => {
  const layout = resolveJumpToLatestLayout({ overlaySide: 'none', compactPane: true });
  assert.equal(layout.mode, 'icon');
  assert.equal(layout.align, 'right');
});

test('resolveActiveComposerOverlaySide prioritizes center slash menu over left and right menus', () => {
  assert.equal(
    resolveActiveComposerOverlaySide({
      slashOrMentionOpen: true,
      plusMenuOpen: true,
      modeMenuOpen: false,
      modelPickerOpen: false,
      presetPickerOpen: false,
      rightOverlayOpen: true,
    }),
    'center',
  );

  assert.equal(
    resolveActiveComposerOverlaySide({
      slashOrMentionOpen: false,
      plusMenuOpen: false,
      modeMenuOpen: false,
      modelPickerOpen: false,
      presetPickerOpen: true,
      rightOverlayOpen: true,
    }),
    'left',
  );

  assert.equal(
    resolveActiveComposerOverlaySide({
      slashOrMentionOpen: false,
      plusMenuOpen: false,
      modeMenuOpen: false,
      modelPickerOpen: false,
      presetPickerOpen: false,
      rightOverlayOpen: true,
    }),
    'right',
  );

  assert.equal(
    resolveActiveComposerOverlaySide({
      slashOrMentionOpen: false,
      plusMenuOpen: false,
      modeMenuOpen: false,
      modelPickerOpen: false,
      presetPickerOpen: false,
      rightOverlayOpen: false,
    }),
    'none',
  );
});

test('studioFeatureRegistry descriptions are concise, direct, and tooltip-ready', () => {
  const features = studioFeatureRegistry.getSnapshot();
  assert.ok(features.length >= 10, 'expected all built-in studio features to be registered');
  for (const feat of features) {
    assert.ok(feat.description.trim().length >= 16, `${feat.id} description is too short`);
    assert.ok(
      feat.description.length <= 56,
      `${feat.id} description should be concise (<= 56 chars), got ${feat.description.length}: "${feat.description}"`,
    );
    const wordCount = feat.description.trim().split(/\s+/).length;
    assert.ok(
      wordCount <= 9,
      `${feat.id} description should be <= 9 words, got ${wordCount}: "${feat.description}"`,
    );
  }
});
