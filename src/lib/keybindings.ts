/**
 * `when`-context keybindings parser, evaluator, compiler, defaults, and override merging
 * for Council Research Studio.
 */

import {
  createKeybindingShortcutMatcher,
  isMacPlatform,
  type KeybindingShortcut,
  type ShortcutEventLike,
  type ShortcutKeyboardLayoutMap,
} from './keybindingMatching';

export {
  createKeybindingShortcutMatcher,
  ctrlShiftPunctuationKey,
  duplicateSymbolLetterKey,
  EVENT_CODE_SHORTCUT_KEYS,
  isMacPlatform,
  matchesKeybindingShortcut,
  matchesKeybindingShortcutModifiers,
  normalizeEventKey,
  resolveEventKeys,
  shiftedBracketKey,
  shortcutKeyFromEvent,
  type KeybindingShortcut,
  type ShortcutEventLike,
  type ShortcutKeyboardLayoutMap,
  type ShortcutModifierStateLike,
} from './keybindingMatching';

export const MAX_KEYBINDINGS_COUNT = 256;
export const MAX_WHEN_EXPRESSION_DEPTH = 16;
export const KEYBINDINGS_STORAGE_KEY = 'council:keybindings:v1';

export type KeybindingWhenNode =
  | { readonly type: 'identifier'; readonly name: string }
  | { readonly type: 'not'; readonly node: KeybindingWhenNode }
  | { readonly type: 'and'; readonly left: KeybindingWhenNode; readonly right: KeybindingWhenNode }
  | { readonly type: 'or'; readonly left: KeybindingWhenNode; readonly right: KeybindingWhenNode };

export interface KeybindingRule {
  readonly key: string;
  readonly command: string;
  readonly when?: string;
}

export interface ResolvedKeybindingRule {
  readonly command: string;
  readonly key: string;
  readonly shortcut: KeybindingShortcut;
  readonly when?: string;
  readonly whenAst?: KeybindingWhenNode;
}

export type ResolvedKeybindingsConfig = ReadonlyArray<ResolvedKeybindingRule>;
export type ShortcutMatchContext = Readonly<Record<string, boolean | undefined>>;

export const US_SHIFTED_TO_UNSHIFTED_KEYS: ReadonlyMap<string, string> = new Map([
  ['!', '1'],
  ['@', '2'],
  ['#', '3'],
  ['$', '4'],
  ['%', '5'],
  ['^', '6'],
  ['&', '7'],
  ['*', '8'],
  ['(', '9'],
  [')', '0'],
  ['~', '`'],
  ['_', '-'],
  ['+', '='],
  ['{', '['],
  ['}', ']'],
  ['|', '\\'],
  [':', ';'],
  ['"', "'"],
  ['<', ','],
  ['>', '.'],
  ['?', '/'],
]);

export const DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: 'f6', command: 'workspace.focusNext' },
  { key: 'shift+f6', command: 'workspace.focusPrevious' },
  { key: 'mod+f6', command: 'workspace.focusNext' },
  { key: 'mod+shift+f6', command: 'workspace.focusPrevious' },
  { key: 'mod+b', command: 'sidebar.toggle' },
  { key: 'mod+alt+b', command: 'rightPanel.toggle' },
  { key: 'mod+alt+e', command: 'rightPanel.toggleMaximized' },
  { key: 'mod+k', command: 'commandPalette.toggle' },
  { key: 'mod+shift+m', command: 'modelPicker.toggle', when: '!modalOpen' },
  { key: 'mod+shift+t', command: 'view.reopenClosed', when: '!editableFocus' },
  { key: 'mod+shift+f', command: 'studio.search', when: '!modalOpen' },
  { key: 'mod+1', command: 'rightPanel.tab.report', when: '!modalOpen' },
  { key: 'mod+2', command: 'rightPanel.tab.matrix', when: '!modalOpen' },
  { key: 'mod+3', command: 'rightPanel.tab.pdf', when: '!modalOpen' },
  { key: 'mod+4', command: 'rightPanel.tab.storm', when: '!modalOpen' },
  { key: 'mod+5', command: 'rightPanel.tab.trace', when: '!modalOpen' },
  {
    key: 'escape',
    command: 'run.stop',
    when: 'runActive && !modalOpen && (!editableFocus || (composerFocus && composerEmpty))',
  },
  { key: 'mod+enter', command: 'composer.submit', when: 'composerFocus' },
  { key: 'mod+shift+o', command: 'chat.new', when: '!modalOpen' },
  { key: 'mod+alt+shift+a', command: 'theme.cycle', when: '!modalOpen' },
  { key: 'mod+alt+shift+t', command: 'themeEditor.toggle', when: '!modalOpen' },
];

type WhenToken =
  | { readonly type: 'identifier'; readonly value: string }
  | { readonly type: 'not' }
  | { readonly type: 'and' }
  | { readonly type: 'or' }
  | { readonly type: 'lparen' }
  | { readonly type: 'rparen' };

function normalizeKeyToken(token: string): string {
  if (token === 'space') return ' ';
  if (token === 'esc') return 'escape';
  return token;
}

export function parseKeybindingShortcut(value: string): KeybindingShortcut | null {
  const rawTokens = value
    .toLowerCase()
    .split('+')
    .map((token) => token.trim());
  const tokens = [...rawTokens];
  let trailingEmptyCount = 0;
  while (tokens[tokens.length - 1] === '') {
    trailingEmptyCount += 1;
    tokens.pop();
  }
  if (trailingEmptyCount === 2) {
    tokens.push('+');
  } else if (trailingEmptyCount !== 0) {
    return null;
  }
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) {
    return null;
  }

  let key: string | null = null;
  let metaKey = false;
  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;
  let modKey = false;

  for (const token of tokens) {
    switch (token) {
      case 'cmd':
      case 'meta':
        metaKey = true;
        break;
      case 'ctrl':
      case 'control':
        ctrlKey = true;
        break;
      case 'shift':
        shiftKey = true;
        break;
      case 'alt':
      case 'option':
        altKey = true;
        break;
      case 'mod':
        modKey = true;
        break;
      default: {
        if (key !== null || /\s/.test(token)) return null;
        key = normalizeKeyToken(token);
      }
    }
  }

  if (key === null) return null;
  return { key, metaKey, ctrlKey, shiftKey, altKey, modKey };
}

function tokenizeWhenExpression(expression: string): WhenToken[] | null {
  const tokens: WhenToken[] = [];
  let index = 0;

  while (index < expression.length) {
    const current = expression[index];
    if (!current) break;

    if (/\s/.test(current)) {
      index += 1;
      continue;
    }
    if (expression.startsWith('&&', index)) {
      tokens.push({ type: 'and' });
      index += 2;
      continue;
    }
    if (expression.startsWith('||', index)) {
      tokens.push({ type: 'or' });
      index += 2;
      continue;
    }
    if (current === '!') {
      tokens.push({ type: 'not' });
      index += 1;
      continue;
    }
    if (current === '(') {
      tokens.push({ type: 'lparen' });
      index += 1;
      continue;
    }
    if (current === ')') {
      tokens.push({ type: 'rparen' });
      index += 1;
      continue;
    }

    const identifier = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(expression.slice(index));
    if (!identifier) {
      return null;
    }
    tokens.push({ type: 'identifier', value: identifier[0] });
    index += identifier[0].length;
  }

  return tokens;
}

export function parseKeybindingWhenExpression(expression: string): KeybindingWhenNode | null {
  const tokens = tokenizeWhenExpression(expression);
  if (!tokens || tokens.length === 0) return null;
  let index = 0;

  const parsePrimary = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH) return null;
    const token = tokens[index];
    if (!token) return null;

    if (token.type === 'identifier') {
      index += 1;
      return { type: 'identifier', name: token.value };
    }
    if (token.type === 'lparen') {
      index += 1;
      const node = parseOr(depth + 1);
      const closeToken = tokens[index];
      if (!node || !closeToken || closeToken.type !== 'rparen') {
        return null;
      }
      index += 1;
      return node;
    }
    return null;
  };

  const parseUnary = (depth: number): KeybindingWhenNode | null => {
    let notCount = 0;
    while (tokens[index]?.type === 'not') {
      index += 1;
      notCount += 1;
      if (notCount > MAX_WHEN_EXPRESSION_DEPTH) return null;
    }
    let node = parsePrimary(depth);
    if (!node) return null;
    while (notCount > 0) {
      node = { type: 'not', node };
      notCount -= 1;
    }
    return node;
  };

  const parseAnd = (depth: number): KeybindingWhenNode | null => {
    let left = parseUnary(depth);
    if (!left) return null;
    while (tokens[index]?.type === 'and') {
      index += 1;
      const right = parseUnary(depth);
      if (!right) return null;
      left = { type: 'and', left, right };
    }
    return left;
  };

  const parseOr = (depth: number): KeybindingWhenNode | null => {
    let left = parseAnd(depth);
    if (!left) return null;
    while (tokens[index]?.type === 'or') {
      index += 1;
      const right = parseAnd(depth);
      if (!right) return null;
      left = { type: 'or', left, right };
    }
    return left;
  };

  const ast = parseOr(0);
  if (!ast || index !== tokens.length) return null;
  return ast;
}

export function evaluateKeybindingWhen(
  node: KeybindingWhenNode | undefined,
  context: ShortcutMatchContext,
): boolean {
  if (!node) return true;
  switch (node.type) {
    case 'identifier':
      return Object.prototype.hasOwnProperty.call(context, node.name) && Boolean(context[node.name]);
    case 'not':
      return !evaluateKeybindingWhen(node.node, context);
    case 'and':
      return (
        evaluateKeybindingWhen(node.left, context) &&
        evaluateKeybindingWhen(node.right, context)
      );
    case 'or':
      return (
        evaluateKeybindingWhen(node.left, context) ||
        evaluateKeybindingWhen(node.right, context)
      );
  }
}

export function compileResolvedKeybindingRule(rule: KeybindingRule): ResolvedKeybindingRule | null {
  const shortcut = parseKeybindingShortcut(rule.key);
  if (!shortcut) return null;
  if (rule.when !== undefined && rule.when.trim().length > 0) {
    const whenAst = parseKeybindingWhenExpression(rule.when);
    if (!whenAst) return null;
    return {
      command: rule.command,
      key: rule.key,
      shortcut,
      when: rule.when,
      whenAst,
    };
  }
  return {
    command: rule.command,
    key: rule.key,
    shortcut,
  };
}

export function compileResolvedKeybindingsConfig(
  rules: ReadonlyArray<KeybindingRule>,
): ResolvedKeybindingsConfig {
  const compiled: ResolvedKeybindingRule[] = [];
  const limit = Math.min(rules.length, MAX_KEYBINDINGS_COUNT);
  for (let i = 0; i < limit; i += 1) {
    const rule = rules[i];
    if (!rule) continue;
    const resolved = compileResolvedKeybindingRule(rule);
    if (resolved) compiled.push(resolved);
  }
  return compiled;
}

function ruleIdentity(rule: Pick<KeybindingRule, 'command' | 'when'>): string {
  return `${rule.command}\u0000${(rule.when ?? '').trim()}`;
}

export function mergeWithDefaultKeybindings(
  overrides: ReadonlyArray<KeybindingRule>,
  defaults: ReadonlyArray<KeybindingRule> = DEFAULT_KEYBINDINGS,
): KeybindingRule[] {
  const byId = new Map<string, KeybindingRule>();
  for (const rule of defaults) {
    byId.set(ruleIdentity(rule), rule);
  }
  for (const override of overrides) {
    byId.set(ruleIdentity(override), override);
  }
  return Array.from(byId.values()).slice(0, MAX_KEYBINDINGS_COUNT);
}

export function extractKeybindingOverrides(
  rules: ReadonlyArray<KeybindingRule>,
  defaults: ReadonlyArray<KeybindingRule> = DEFAULT_KEYBINDINGS,
): KeybindingRule[] {
  const defaultById = new Map<string, KeybindingRule>();
  for (const rule of defaults) {
    defaultById.set(ruleIdentity(rule), rule);
  }
  return rules.filter((rule) => {
    const baseline = defaultById.get(ruleIdentity(rule));
    return !baseline || baseline.key.toLowerCase() !== rule.key.toLowerCase();
  });
}

export function resolveShortcutCommand(
  event: ShortcutEventLike,
  config: ResolvedKeybindingsConfig,
  context: ShortcutMatchContext,
  options?: {
    readonly platform?: string;
    readonly keyboardLayoutMap?: ShortcutKeyboardLayoutMap;
  },
): string | null {
  const platform =
    options?.platform ?? (typeof navigator !== 'undefined' ? navigator.platform : 'Win32');
  const matcher = createKeybindingShortcutMatcher(event, platform, options?.keyboardLayoutMap);
  // Last matching rule wins so user overrides take precedence over defaults.
  for (let i = config.length - 1; i >= 0; i -= 1) {
    const rule = config[i];
    if (!rule) continue;
    if (!matcher.matches(rule.shortcut)) continue;
    if (!evaluateKeybindingWhen(rule.whenAst, context)) continue;
    return rule.command;
  }
  return null;
}

export function shortcutLabelForCommand(
  config: ResolvedKeybindingsConfig,
  command: string,
  platform?: string,
): string | null {
  const match = [...config].reverse().find((rule) => rule.command === command);
  if (!match) return null;
  const isMac = isMacPlatform(
    platform ?? (typeof navigator !== 'undefined' ? navigator.platform : 'Win32'),
  );
  const parts: string[] = [];
  if (match.shortcut.modKey) parts.push(isMac ? '⌘' : 'Ctrl');
  if (match.shortcut.metaKey) parts.push(isMac ? '⌘' : 'Meta');
  if (match.shortcut.ctrlKey) parts.push(isMac ? '⌃' : 'Ctrl');
  if (match.shortcut.altKey) parts.push(isMac ? '⌥' : 'Alt');
  if (match.shortcut.shiftKey) parts.push(isMac ? '⇧' : 'Shift');
  const SPECIAL_KEY_LABELS: Record<string, string> = {
    ' ': 'Space',
    escape: 'Esc',
    enter: '↵',
    arrowup: '↑',
    arrowdown: '↓',
    arrowleft: '←',
    arrowright: '→',
    backspace: '⌫',
    delete: 'Del',
    tab: 'Tab',
  };
  const lowerKey = match.shortcut.key.toLowerCase();
  const keyLabel =
    SPECIAL_KEY_LABELS[lowerKey] ??
    (match.shortcut.key.length === 1
      ? match.shortcut.key.toUpperCase()
      : match.shortcut.key.charAt(0).toUpperCase() + match.shortcut.key.slice(1));
  parts.push(keyLabel);
  return isMac ? parts.join('') : parts.join('+');
}

export function loadSavedKeybindingsConfig(): ResolvedKeybindingsConfig {
  if (typeof window === 'undefined') {
    return compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);
  }
  try {
    const raw = window.localStorage.getItem(KEYBINDINGS_STORAGE_KEY);
    if (!raw) return compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);
    const valid = parsed.filter(
      (item): item is KeybindingRule =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.key === 'string' &&
        typeof item.command === 'string' &&
        (item.when === undefined || typeof item.when === 'string'),
    );
    return compileResolvedKeybindingsConfig(mergeWithDefaultKeybindings(valid));
  } catch {
    return compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);
  }
}

export function saveKeybindingOverrides(overrides: ReadonlyArray<KeybindingRule>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore quota errors cleanly.
  }
}
