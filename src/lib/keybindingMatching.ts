/**
 * Cross-platform keyboard shortcut matching with physical `event.code` fallbacks,
 * shifted bracket normalization, and macOS Option-glyph mapping.
 */

export interface KeybindingShortcut {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly modKey: boolean;
}

export interface ShortcutEventLike {
  getModifierState?: (key: 'AltGraph') => boolean;
  type?: string;
  code?: string;
  key: string;
  repeat?: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface ShortcutModifierStateLike {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export const EVENT_CODE_SHORTCUT_KEYS: Readonly<Record<string, string>> = {
  Backquote: '`',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Digit0: '0',
  Digit1: '1',
  Digit2: '2',
  Digit3: '3',
  Digit4: '4',
  Digit5: '5',
  Digit6: '6',
  Digit7: '7',
  Digit8: '8',
  Digit9: '9',
  Equal: '=',
  Minus: '-',
  Period: '.',
  Quote: "'",
  Semicolon: ';',
  Slash: '/',
};

const US_MAC_OPTION_GLYPH_LETTERS: ReadonlyMap<string, string> = new Map([
  ['å', 'a'],
  ['´', 'e'],
  ['ˆ', 'i'],
  ['˜', 'n'],
  ['¨', 'u'],
  ['∫', 'b'],
  ['ç', 'c'],
  ['∂', 'd'],
  ['ƒ', 'f'],
  ['©', 'g'],
  ['˙', 'h'],
  ['∆', 'j'],
  ['˚', 'k'],
  ['¬', 'l'],
  ['µ', 'm'],
  ['ø', 'o'],
  ['π', 'p'],
  ['œ', 'q'],
  ['®', 'r'],
  ['ß', 's'],
  ['†', 't'],
  ['√', 'v'],
  ['∑', 'w'],
  ['≈', 'x'],
  ['¥', 'y'],
  ['Ω', 'z'],
  ['Å', 'a'],
  ['ı', 'b'],
  ['Ç', 'c'],
  ['Î', 'd'],
  ['Ï', 'f'],
  ['˝', 'g'],
  ['Ó', 'h'],
  ['Ô', 'j'],
  ['\uf8ff', 'k'],
  ['Ò', 'l'],
  ['Â', 'm'],
  ['Ø', 'o'],
  ['∏', 'p'],
  ['Œ', 'q'],
  ['‰', 'r'],
  ['Í', 's'],
  ['ˇ', 't'],
  ['◊', 'v'],
  ['„', 'w'],
  ['˛', 'x'],
  ['Á', 'y'],
  ['¸', 'z'],
]);

export function isMacPlatform(platform: string): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function normalizeEventKey(key: string): string {
  const normalized = key.toLowerCase();
  if (normalized === 'esc') return 'escape';
  return normalized;
}

export type ShortcutKeyboardLayoutMap = Pick<ReadonlyMap<string, string>, 'get'>;

export function shortcutKeyFromEvent(
  event: Pick<ShortcutEventLike, 'key' | 'code' | 'shiftKey' | 'altKey'>,
  keyboardLayoutMap?: ShortcutKeyboardLayoutMap,
): string {
  const layoutKey = normalizeEventKey(event.key);
  if (/^[a-z]$/.test(layoutKey)) return layoutKey;
  const mappedKey = event.code ? keyboardLayoutMap?.get(event.code)?.toLowerCase() : undefined;
  if (mappedKey && /^[a-z]$/.test(mappedKey)) return mappedKey;
  const usOptionLetter = event.altKey ? US_MAC_OPTION_GLYPH_LETTERS.get(event.key) : undefined;
  if (usOptionLetter && event.code === `Key${usOptionLetter.toUpperCase()}`) return usOptionLetter;
  const isZoomPlus = layoutKey === '+' && !event.shiftKey && !event.altKey;
  if (isZoomPlus && !event.code?.startsWith('Digit')) return layoutKey;
  const numpadDigit =
    event.key === 'Unidentified' ? event.code?.match(/^Numpad([0-9])$/)?.[1] : undefined;
  if (numpadDigit) return numpadDigit;
  const physicalKey = event.code ? EVENT_CODE_SHORTCUT_KEYS[event.code] : undefined;
  return physicalKey ?? layoutKey;
}

const SYMBOL_EVENT_CODES: ReadonlyMap<string, string> = new Map(
  Object.entries(EVENT_CODE_SHORTCUT_KEYS).map(([code, key]) => [key, code]),
);

export function duplicateSymbolLetterKey(
  event: Pick<ShortcutEventLike, 'key' | 'code'>,
  keyboardLayoutMap: ShortcutKeyboardLayoutMap | undefined,
): string | undefined {
  const symbol = normalizeEventKey(event.key);
  const symbolCode = SYMBOL_EVENT_CODES.get(symbol);
  if (!symbolCode || keyboardLayoutMap?.get(symbolCode)?.toLowerCase() !== symbol) {
    return undefined;
  }
  return event.code?.match(/^Key([A-Z])$/)?.[1]?.toLowerCase();
}

export function shiftedBracketKey(event: Pick<ShortcutEventLike, 'key' | 'shiftKey' | 'altKey'>) {
  if (!event.shiftKey || event.altKey) return undefined;
  return event.key === '{' ? '[' : event.key === '}' ? ']' : undefined;
}

export function ctrlShiftPunctuationKey(event: ShortcutEventLike) {
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return undefined;
  if (event.code === 'Comma' && event.key === '.') return ',';
  if (!event.code?.startsWith('Key')) return undefined;
  return event.key === '<' ? ',' : event.key === '>' ? '.' : undefined;
}

const LATIN_LAYOUT_LETTER_KEY_SYMBOLS: ReadonlyMap<string, string> = new Map([
  ['KeyQ', "'"],
  ['KeyW', ','],
  ['KeyE', '.'],
  ['KeyZ', ';'],
  ['KeyM', ','],
]);

export function resolveEventKeys(
  event: ShortcutEventLike,
  keyboardLayoutMap?: ShortcutKeyboardLayoutMap,
  allowDottedIFallback = false,
): Set<string> {
  const punctuation = ctrlShiftPunctuationKey(event);
  if (punctuation) {
    return new Set(event.key === '.' ? [punctuation] : [punctuation, event.key]);
  }
  const layoutKey = normalizeEventKey(event.key);
  const keys = new Set([layoutKey]);
  if (allowDottedIFallback && layoutKey === 'i\u0307') keys.add('i');
  const bracketKey = shiftedBracketKey(event);
  if (bracketKey) keys.add(bracketKey);
  const typesCharacter =
    (event.key.length === 1 &&
      LATIN_LAYOUT_LETTER_KEY_SYMBOLS.get(event.code ?? '') !== layoutKey) ||
    event.key === 'Dead';
  const letterCode = typesCharacter ? event.code?.match(/^Key([A-Z])$/)?.[1] : undefined;
  const shortcutKey = shortcutKeyFromEvent(event, keyboardLayoutMap);
  if (letterCode && !/^[a-z]$/.test(shortcutKey)) {
    keys.add(letterCode.toLowerCase());
  }
  keys.add(shortcutKey);
  keys.add(shortcutKeyFromEvent(event));
  return keys;
}

export function matchesKeybindingShortcutModifiers(
  event: ShortcutModifierStateLike,
  shortcut: KeybindingShortcut,
  platform: string,
): boolean {
  const useMetaForMod = isMacPlatform(platform);
  const expectedMeta = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const expectedCtrl = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  return (
    event.metaKey === expectedMeta &&
    event.ctrlKey === expectedCtrl &&
    event.shiftKey === shortcut.shiftKey &&
    event.altKey === shortcut.altKey
  );
}

export interface KeybindingShortcutMatcher {
  readonly keys: ReadonlySet<string>;
  readonly matches: (shortcut: KeybindingShortcut) => boolean;
}

export function createKeybindingShortcutMatcher(
  event: ShortcutEventLike,
  platform: string,
  keyboardLayoutMap?: ShortcutKeyboardLayoutMap,
  allowDottedIFallback = true,
): KeybindingShortcutMatcher {
  const isMac = isMacPlatform(platform);
  const letterKey = duplicateSymbolLetterKey(event, keyboardLayoutMap);
  const keys =
    !isMac &&
    event.getModifierState?.('AltGraph') &&
    ((!event.ctrlKey && !event.altKey) || !/^[a-z0-9]$/i.test(event.key))
      ? new Set<string>()
      : letterKey
        ? new Set([letterKey])
        : resolveEventKeys(
            event,
            isMac && event.altKey ? keyboardLayoutMap : undefined,
            allowDottedIFallback,
          );
  return {
    keys,
    matches: (shortcut) =>
      keys.has(shortcut.key) &&
      event.metaKey === (shortcut.metaKey || (shortcut.modKey && isMac)) &&
      event.ctrlKey === (shortcut.ctrlKey || (shortcut.modKey && !isMac)) &&
      event.shiftKey === shortcut.shiftKey &&
      event.altKey === shortcut.altKey,
  };
}

export function matchesKeybindingShortcut(
  event: ShortcutEventLike,
  shortcut: KeybindingShortcut,
  platform: string,
  keyboardLayoutMap?: ShortcutKeyboardLayoutMap,
  allowDottedIFallback = true,
): boolean {
  return createKeybindingShortcutMatcher(
    event,
    platform,
    keyboardLayoutMap,
    allowDottedIFallback,
  ).matches(shortcut);
}
