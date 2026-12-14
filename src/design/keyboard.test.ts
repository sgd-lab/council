import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMentionQuery,
  formatShortcutKeys,
  insertMention,
  isCommandPaletteShortcut,
  KEYBOARD_SHORTCUTS,
  nextSeqIndex,
  resolveTabShortcut,
  resolveViewShortcut,
  SETTINGS_SHORTCUTS,
  SHORTCUT_GROUPS,
  VIEW_SHORTCUTS,
} from './keyboard';

describe('keyboard single source of truth', () => {
  it('excludes browser-hijacking Ctrl+T and Ctrl+W bindings across all shortcut collections', () => {
    const allKeyTokens = [
      ...KEYBOARD_SHORTCUTS.flatMap((s) => s.keys),
      ...SHORTCUT_GROUPS.flatMap((g) => g.items.flatMap((i) => i.keys)),
      ...SETTINGS_SHORTCUTS.flatMap((s) => s.keys),
    ];

    for (const token of allKeyTokens) {
      assert.equal(/^(ctrl|cmd|⌘)\+[tw]$/i.test(token.trim()), false, `Forbidden shortcut found: ${token}`);
      assert.equal(token.toLowerCase().includes('ctrl+shift+t'), false, `Forbidden shortcut found: ${token}`);
    }

    assert.ok(SHORTCUT_GROUPS.length === 4);
    assert.ok(SETTINGS_SHORTCUTS.length >= VIEW_SHORTCUTS.length + 5);
    assert.equal(formatShortcutKeys(['⌘K', 'Ctrl+K']), '⌘K / Ctrl+K');
  });

  it('resolves safe Alt-based tab shortcuts and ignores Ctrl+T / Ctrl+W', () => {
    assert.deepEqual(
      resolveTabShortcut({ key: 'n', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }),
      { action: 'new_tab' },
    );
    assert.deepEqual(
      resolveTabShortcut({ key: 'w', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }),
      { action: 'close_tab' },
    );
    assert.deepEqual(
      resolveTabShortcut({ key: 'T', altKey: true, ctrlKey: false, metaKey: false, shiftKey: true }),
      { action: 'reopen_tab' },
    );
    assert.deepEqual(
      resolveTabShortcut({ key: '3', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }),
      { action: 'switch_tab', tabIndex: 2 },
    );

    assert.equal(
      resolveTabShortcut({ key: 't', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false }),
      null,
    );
    assert.equal(
      resolveTabShortcut({ key: 'w', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false }),
      null,
    );
    assert.equal(
      resolveTabShortcut({ key: 't', altKey: false, ctrlKey: false, metaKey: true, shiftKey: false }),
      null,
    );
    assert.equal(
      resolveTabShortcut({ key: 'w', altKey: false, ctrlKey: false, metaKey: true, shiftKey: false }),
      null,
    );
  });

  it('resolves command palette, view shortcuts, sequence navigation, and mentions', () => {
    assert.equal(
      isCommandPaletteShortcut({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }),
      true,
    );
    assert.equal(
      isCommandPaletteShortcut({ key: 'K', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }),
      true,
    );
    assert.equal(
      isCommandPaletteShortcut({ key: 'k', ctrlKey: true, metaKey: false, altKey: true, shiftKey: false }),
      false,
    );

    const view1 = resolveViewShortcut('1');
    assert.ok(view1 && view1.view === 'report' && view1.reportMode === 'document');
    assert.equal(resolveViewShortcut('9'), null);

    assert.equal(nextSeqIndex(-1, 5, 'next'), 0);
    assert.equal(nextSeqIndex(-1, 5, 'prev'), 4);
    assert.equal(nextSeqIndex(2, 5, 'next'), 3);

    const mention = extractMentionQuery('Ask @scout', 10);
    assert.ok(mention);
    assert.equal(mention.query, 'scout');
    const inserted = insertMention('Ask @scout', mention, 'scout-1');
    assert.equal(inserted.nextText, 'Ask @scout-1 ');
  });
});
