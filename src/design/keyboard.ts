/**
 * Keyboard navigation & mention autocomplete utilities for /council:
 * - Global 1-7 view switching, / search focus, Cmd/Ctrl+K Command Palette, Esc close
 * - BoardView J/K #seq traversal and @piece mention autocomplete extraction
 */

export type ViewShortcutTarget =
  | { view: 'report'; reportMode: 'document'; label: string; key: '1' }
  | { view: 'report'; reportMode: 'matrix'; label: string; key: '2' }
  | { view: 'report'; reportMode: 'review'; label: string; key: '3' }
  | { view: 'vault'; reportMode?: undefined; label: string; key: '4' }
  | { view: 'overview'; reportMode?: undefined; label: string; key: '5' }
  | { view: 'board'; reportMode?: undefined; label: string; key: '6' }
  | { view: 'sources'; reportMode?: undefined; label: string; key: '7' };

export const VIEW_SHORTCUTS: readonly ViewShortcutTarget[] = [
  { key: '1', view: 'report', reportMode: 'document', label: 'Report Studio' },
  { key: '2', view: 'report', reportMode: 'matrix', label: 'Extraction Matrix' },
  { key: '3', view: 'report', reportMode: 'review', label: 'Peer Review' },
  { key: '4', view: 'vault', label: 'Knowledge Vault' },
  { key: '5', view: 'overview', label: 'Overview & Sub-Agents' },
  { key: '6', view: 'board', label: 'Council Board' },
  { key: '7', view: 'sources', label: 'Sources & Models' },
] as const;

export function resolveViewShortcut(key: string): ViewShortcutTarget | null {
  return VIEW_SHORTCUTS.find((s) => s.key === key) ?? null;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
    return true;
  }
  return Boolean(target.closest('[contenteditable="true"], .ProseMirror'));
}

export function nextSeqIndex(
  currentIndex: number,
  total: number,
  direction: 'next' | 'prev',
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0) return direction === 'next' ? 0 : total - 1;
  return direction === 'next'
    ? Math.min(total - 1, currentIndex + 1)
    : Math.max(0, currentIndex - 1);
}

export interface MentionMatch {
  query: string;
  startIndex: number;
  endIndex: number;
}

/**
 * Extracts an active `@piece` token immediately preceding `cursorPos`.
 * Matches only when `@` is at index 0 or preceded by whitespace / opening punctuation.
 */
export function extractMentionQuery(text: string, cursorPos: number): MentionMatch | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeCursor);
  const match = before.match(/(?:^|[\s([{"'])@([a-zA-Z0-9_-]*)$/);
  if (!match) return null;
  const query = match[1] ?? '';
  const atIndex = before.length - query.length - 1;
  if (atIndex < 0 || before[atIndex] !== '@') return null;
  return {
    query,
    startIndex: atIndex,
    endIndex: safeCursor,
  };
}

/**
 * Replaces the active `@query` span with `@pieceName ` and returns the new text & caret offset.
 */
export function insertMention(
  text: string,
  match: MentionMatch,
  pieceName: string,
): { nextText: string; nextCursor: number } {
  const insertion = `@${pieceName} `;
  const before = text.slice(0, match.startIndex);
  const after = text.slice(match.endIndex);
  const nextText = `${before}${insertion}${after}`;
  return {
    nextText,
    nextCursor: before.length + insertion.length,
  };
}
