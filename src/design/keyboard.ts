export type ViewShortcutTarget =
  | { view: 'report'; reportMode: 'document'; label: string; key: '1' }
  | { view: 'report'; reportMode: 'matrix'; label: string; key: '2' }
  | { view: 'pdf'; reportMode?: undefined; label: string; key: '3' }
  | { view: 'storm'; reportMode?: undefined; label: string; key: '4' }
  | { view: 'subagents'; reportMode?: undefined; label: string; key: '5' }
  | { view: 'report'; reportMode: 'review'; label: string; key: 'r' }
  | { view: 'vault'; reportMode?: undefined; label: string; key: '6' }
  | { view: 'sources'; reportMode?: undefined; label: string; key: '7' };

export const VIEW_SHORTCUTS: readonly ViewShortcutTarget[] = [
  { key: '1', view: 'report', reportMode: 'document', label: 'Report Studio' },
  { key: '2', view: 'report', reportMode: 'matrix', label: 'Extraction Matrix' },
  { key: '3', view: 'pdf', label: 'PDF Viewer' },
  { key: '4', view: 'storm', label: 'STORM Roundtable' },
  { key: '5', view: 'subagents', label: 'Subagents' },
  { key: 'r', view: 'report', reportMode: 'review', label: 'Claim Review' },
  { key: '6', view: 'vault', label: 'Knowledge Vault' },
  { key: '7', view: 'sources', label: 'Providers & Settings' },
] as const;

export type ShortcutCategory = 'navigation' | 'composer' | 'library' | 'studio';

export type ShortcutActionId =
  | 'command_palette'
  | 'new_tab'
  | 'close_tab'
  | 'reopen_tab'
  | 'switch_tab'
  | 'switch_pane'
  | 'focus_search'
  | 'open_shortcuts'
  | 'close_overlay';

export interface ShortcutDefinition {
  id: string;
  action?: ShortcutActionId;
  category: ShortcutCategory;
  keys: readonly string[];
  label: string;
  note?: string;
  showInSettings?: boolean;
}

export interface ShortcutGroup {
  id: ShortcutCategory;
  title: string;
  items: readonly ShortcutDefinition[];
}

export interface KeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type ResolvedTabShortcut =
  | { action: 'new_tab' }
  | { action: 'close_tab' }
  | { action: 'reopen_tab' }
  | { action: 'switch_tab'; tabIndex: number };

const VIEW_SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = VIEW_SHORTCUTS.map((target) => ({
  id: `view-${target.key}`,
  category: 'studio',
  keys: [target.key.toUpperCase()],
  label: target.label,
  showInSettings: true,
}));

export const KEYBOARD_SHORTCUTS: readonly ShortcutDefinition[] = [
  {
    id: 'command-palette',
    action: 'command_palette',
    category: 'navigation',
    keys: ['⌘K', 'Ctrl+K'],
    label: 'Global Search & Command Palette',
    showInSettings: true,
  },
  {
    id: 'switch-pane',
    action: 'switch_pane',
    category: 'navigation',
    keys: ['F6'],
    label: 'Switch Workspace Pane',
    showInSettings: true,
  },
  {
    id: 'new-tab',
    action: 'new_tab',
    category: 'navigation',
    keys: ['Alt+N'],
    label: 'Open New Home Tab',
    showInSettings: true,
  },
  {
    id: 'close-tab',
    action: 'close_tab',
    category: 'navigation',
    keys: ['Alt+W'],
    label: 'Close Active Tab',
    showInSettings: true,
  },
  {
    id: 'reopen-tab',
    action: 'reopen_tab',
    category: 'navigation',
    keys: ['Alt+Shift+T'],
    label: 'Reopen Closed Tab',
    showInSettings: true,
  },
  {
    id: 'switch-tab',
    action: 'switch_tab',
    category: 'navigation',
    keys: ['Alt+1–9'],
    label: 'Switch Open Tab',
    showInSettings: true,
  },
  {
    id: 'middle-click-tab',
    category: 'navigation',
    keys: ['Middle-Click Tab'],
    label: 'Close Tab',
  },
  {
    id: 'right-click-tab',
    category: 'navigation',
    keys: ['Right-Click Tab'],
    label: 'Pin / Close Others',
  },
  {
    id: 'double-click-tab-bar',
    category: 'navigation',
    keys: ['Double-Click Tab Bar'],
    label: 'New Tab',
  },
  {
    id: 'composer-skills',
    action: 'focus_search',
    category: 'composer',
    keys: ['/'],
    label: 'Research Skills / Focus Search',
    showInSettings: true,
  },
  {
    id: 'composer-mention',
    category: 'composer',
    keys: ['@'],
    label: 'Mention & Scope File/Folder',
  },
  {
    id: 'composer-recall',
    category: 'composer',
    keys: ['↑'],
    note: 'empty box',
    label: 'Recall Last Prompt',
  },
  {
    id: 'composer-send',
    category: 'composer',
    keys: ['Enter'],
    label: 'Send',
  },
  {
    id: 'composer-newline',
    category: 'composer',
    keys: ['Shift+Enter'],
    label: 'Newline',
  },
  {
    id: 'composer-drop',
    category: 'composer',
    keys: ['Drop Files'],
    label: 'Upload & Auto-Scope',
  },
  {
    id: 'library-drag-folder',
    category: 'library',
    keys: ['Drag Card → Folder'],
    label: 'File Document',
  },
  {
    id: 'reader-excerpt',
    category: 'library',
    keys: ['Select Text in Reader'],
    label: 'Ask Chat About Excerpt',
  },
  {
    id: 'reader-find',
    category: 'library',
    keys: ['Ctrl+F'],
    note: 'in Reader',
    label: 'Find in Document',
  },
  ...VIEW_SHORTCUT_DEFINITIONS,
  {
    id: 'open-shortcuts',
    action: 'open_shortcuts',
    category: 'studio',
    keys: ['?'],
    label: 'Open Shortcuts',
    showInSettings: true,
  },
  {
    id: 'close-overlay',
    action: 'close_overlay',
    category: 'studio',
    keys: ['Esc'],
    label: 'Close Popover, Modal, or Reading Mode',
    showInSettings: true,
  },
] as const;

const GROUP_TITLES: readonly { id: ShortcutCategory; title: string }[] = [
  { id: 'navigation', title: 'Navigation & Tabs' },
  { id: 'composer', title: 'Research Composer' },
  { id: 'library', title: 'Library & Reader' },
  { id: 'studio', title: 'Studio & Views' },
];

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = GROUP_TITLES.map((group) => ({
  id: group.id,
  title: group.title,
  items: KEYBOARD_SHORTCUTS.filter((item) => item.category === group.id),
}));

export const SETTINGS_SHORTCUTS: readonly ShortcutDefinition[] = KEYBOARD_SHORTCUTS.filter(
  (item) => item.showInSettings,
);

export function formatShortcutKeys(keys: readonly string[]): string {
  return keys.join(' / ');
}

export function isCommandPaletteShortcut(event: KeyboardEventLike): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k';
}

export function resolveTabShortcut(event: KeyboardEventLike): ResolvedTabShortcut | null {
  if (!event.altKey || event.metaKey || event.ctrlKey) {
    return null;
  }
  const lowerKey = event.key.toLowerCase();
  if (event.shiftKey) {
    if (lowerKey === 't') {
      return { action: 'reopen_tab' };
    }
    return null;
  }
  if (lowerKey === 'n') {
    return { action: 'new_tab' };
  }
  if (lowerKey === 'w') {
    return { action: 'close_tab' };
  }
  const digit = Number(event.key);
  if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
    return { action: 'switch_tab', tabIndex: digit - 1 };
  }
  return null;
}

export function resolveViewShortcut(key: string): ViewShortcutTarget | null {
  const normalized = key.toLowerCase();
  return VIEW_SHORTCUTS.find((s) => s.key === normalized) ?? null;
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
