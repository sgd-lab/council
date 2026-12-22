import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_KEYBINDINGS,
  evaluateKeybindingWhen,
  extractKeybindingOverrides,
  mergeWithDefaultKeybindings,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from './keybindings';
import { computeNextWorkspaceAreaOrder, workspaceAreaProps } from './workspaceFocus';

test('when-context expression parser & evaluator handles precedence, parens, negation, and depth limit', () => {
  const ast = parseKeybindingWhenExpression(
    'runActive && !modalOpen && (!editableFocus || (composerFocus && composerEmpty))',
  );
  assert.ok(ast);
  assert.equal(
    evaluateKeybindingWhen(ast, { runActive: true, modalOpen: false, editableFocus: false }),
    true,
  );
  assert.equal(
    evaluateKeybindingWhen(ast, {
      runActive: true,
      modalOpen: false,
      editableFocus: true,
      composerFocus: true,
      composerEmpty: true,
    }),
    true,
  );
  assert.equal(
    evaluateKeybindingWhen(ast, {
      runActive: true,
      modalOpen: false,
      editableFocus: true,
      composerFocus: true,
      composerEmpty: false,
    }),
    false,
  );
  assert.equal(
    evaluateKeybindingWhen(ast, { runActive: true, modalOpen: true, editableFocus: false }),
    false,
  );

  // Too deep nesting returns null cleanly
  const deep = `${'('.repeat(20)}a${')'.repeat(20)}`;
  assert.equal(parseKeybindingWhenExpression(deep), null);
});

test('shortcut matching resolves F6/Shift+F6, mod+k across Windows and macOS, and overrides', () => {
  const config = compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);

  assert.equal(
    resolveShortcutCommand(
      { key: 'F6', code: 'F6', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
      config,
      {},
      { platform: 'Win32' },
    ),
    'workspace.focusNext',
  );
  assert.equal(
    resolveShortcutCommand(
      { key: 'F6', code: 'F6', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false },
      config,
      {},
      { platform: 'Win32' },
    ),
    'workspace.focusPrevious',
  );
  assert.equal(
    resolveShortcutCommand(
      { key: 'k', code: 'KeyK', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
      config,
      {},
      { platform: 'MacIntel' },
    ),
    'commandPalette.toggle',
  );
  assert.equal(shortcutLabelForCommand(config, 'commandPalette.toggle', 'MacIntel'), '⌘K');
  assert.equal(shortcutLabelForCommand(config, 'commandPalette.toggle', 'Win32'), 'Ctrl+K');

  const merged = mergeWithDefaultKeybindings([
    { key: 'mod+shift+k', command: 'commandPalette.toggle' },
  ]);
  const overrides = extractKeybindingOverrides(merged);
  assert.equal(overrides.length, 1);
  assert.equal(overrides[0]?.key, 'mod+shift+k');
  assert.deepEqual(parseKeybindingShortcut('mod+shift+='), {
    key: '=',
    metaKey: false,
    ctrlKey: false,
    shiftKey: true,
    altKey: false,
    modKey: true,
  });
});

test('workspaceFocus cycles areas forward (F6) and backward (Shift+F6) skipping hidden panes', () => {
  const props = workspaceAreaProps('panel', 4, 'Research studio panel');
  assert.equal(props['data-workspace-area'], 'panel');
  assert.equal(props['data-workspace-order'], 4);
  assert.equal(props['aria-label'], 'Research studio panel');
  assert.equal(props.tabIndex, -1);

  const areas = [
    { name: 'sidebar', order: 1, visible: true },
    { name: 'subagents', order: 2, visible: false },
    { name: 'conversation', order: 3, visible: true },
    { name: 'panel', order: 4, visible: true },
  ];
  assert.equal(computeNextWorkspaceAreaOrder(areas, 'sidebar', 1), 'conversation');
  assert.equal(computeNextWorkspaceAreaOrder(areas, 'panel', 1), 'sidebar');
  assert.equal(computeNextWorkspaceAreaOrder(areas, 'sidebar', -1), 'panel');
  assert.equal(computeNextWorkspaceAreaOrder(areas, undefined, 1), 'sidebar');
});
