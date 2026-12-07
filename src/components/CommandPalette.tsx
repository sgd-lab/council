import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Compass,
  FileText,
  Folder,
  Hash,
  Keyboard,
  MessageSquare,
  RotateCcw,
  Search,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { CouncilMember } from '../council/types';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon, getStateMeta } from './ChessPieceIcon';

export type CommandPaletteGroup =
  | 'Navigation'
  | 'Library Files'
  | 'Folders'
  | 'Research Chats'
  | 'Research Skills'
  | 'Actions'
  | 'Theme'
  | 'Views'
  | 'Chess Roster'
  | 'Channels'
  | 'Layout';

export type CommandPaletteIconKind =
  | 'file'
  | 'scope'
  | 'folder'
  | 'chat'
  | 'skill'
  | 'nav'
  | 'action'
  | 'keyboard'
  | 'reopen';

export interface CommandPaletteAction {
  id: string;
  group: CommandPaletteGroup;
  label: string;
  hint?: string;
  badge?: string;
  shortcut?: string;
  icon?: CommandPaletteIconKind;
  piece?: CouncilMember['chessPiece'];
  pieceState?: CouncilMember['state'];
  channel?: boolean;
  swatchColor?: string;
  active?: boolean;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandPaletteAction[];
}

const GROUP_ORDER: CommandPaletteGroup[] = [
  'Navigation',
  'Views',
  'Library Files',
  'Folders',
  'Research Chats',
  'Research Skills',
  'Actions',
  'Theme',
  'Chess Roster',
  'Channels',
  'Layout',
];

const DYNAMIC_GROUPS = new Set<CommandPaletteGroup>([
  'Library Files',
  'Folders',
  'Research Chats',
  'Research Skills',
]);

function CommandActionIcon({ icon }: { icon?: CommandPaletteIconKind }) {
  switch (icon) {
    case 'file':
      return <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'scope':
      return <BookOpen className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'folder':
      return <Folder className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'chat':
      return <MessageSquare className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'skill':
      return <Sparkles className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'nav':
      return <Compass className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'keyboard':
      return <Keyboard className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'reopen':
      return <RotateCcw className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'action':
      return <Wrench className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    default:
      return null;
  }
}

export const CommandPalette = memo(function CommandPalette({
  open,
  onClose,
  actions,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const { flatFiltered, grouped } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = !q
      ? actions
      : actions.filter(
          (a) =>
            a.label.toLowerCase().includes(q) ||
            a.group.toLowerCase().includes(q) ||
            (a.hint && a.hint.toLowerCase().includes(q)) ||
            (a.badge && a.badge.toLowerCase().includes(q)) ||
            (a.shortcut && a.shortcut.toLowerCase().includes(q)),
        );

    const byGroup = new Map<
      CommandPaletteGroup,
      {
        entries: Array<{ action: CommandPaletteAction; flatIndex: number }>;
        totalInGroup: number;
      }
    >();
    const orderedFlat: CommandPaletteAction[] = [];

    for (const groupName of GROUP_ORDER) {
      const groupItems = matched.filter((a) => a.group === groupName);
      if (groupItems.length === 0) continue;
      const cap = DYNAMIC_GROUPS.has(groupName) ? (q ? 10 : 5) : groupItems.length;
      const sliced = groupItems.slice(0, cap);
      const entries = sliced.map((action) => {
        const flatIndex = orderedFlat.length;
        orderedFlat.push(action);
        return { action, flatIndex };
      });
      byGroup.set(groupName, { entries, totalInGroup: groupItems.length });
    }

    return {
      flatFiltered: orderedFlat,
      grouped: Array.from(byGroup.entries()),
    };
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    const el = itemRefs.current.get(activeIdx);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (flatFiltered.length ? (i + 1) % flatFiltered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) =>
          flatFiltered.length ? (i - 1 + flatFiltered.length) % flatFiltered.length : 0,
        );
      } else if (e.key === 'Enter' && flatFiltered[activeIdx]) {
        e.preventDefault();
        flatFiltered[activeIdx].onSelect();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, flatFiltered, activeIdx, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: COUNCIL_MOTION.durations.exit }}
          className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-[var(--c-backdrop)] backdrop-blur-[2px]"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Council Command Palette"
          data-testid="command-palette"
        >
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={COUNCIL_MOTION.springSnappy}
            className="w-full max-w-[560px] popover-surface rounded-2xl overflow-hidden border border-hairline-strong"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-hairline bg-paper">
              <Search className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                placeholder="Search library files, folders, chats, skills, or commands…"
                aria-label="Search council commands"
                className="flex-1 bg-transparent text-[13.5px] text-ink placeholder:text-ink-faint focus:outline-none"
              />
              <kbd className="kbd-keycap hidden sm:inline-flex">Esc</kbd>
              <button
                type="button"
                onClick={onClose}
                className="text-ink-muted hover:text-ink p-1 rounded-md hover:bg-recessed transition-colors"
                aria-label="Close command palette"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="max-h-[420px] overflow-y-auto py-1.5 bg-paper">
              {grouped.length === 0 ? (
                <div className="px-4 py-10 text-[13px] text-ink-muted text-center">
                  No matching results for “{query}”.
                </div>
              ) : (
                grouped.map(([groupName, { entries, totalInGroup }]) => (
                  <div key={groupName} className="pb-1.5 last:pb-0">
                    <div className="px-4 pt-2 pb-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.07em] text-ink-faint">
                      <span>{groupName}</span>
                      {totalInGroup > entries.length && (
                        <span>
                          Showing {entries.length} of {totalInGroup}
                        </span>
                      )}
                    </div>
                    <div className="px-1.5 space-y-0.5">
                      {entries.map(({ action, flatIndex }) => {
                        const selected = flatIndex === activeIdx;
                        const stateMeta = action.pieceState ? getStateMeta(action.pieceState) : null;
                        return (
                          <button
                            key={action.id}
                            ref={(el) => {
                              if (el) itemRefs.current.set(flatIndex, el);
                              else itemRefs.current.delete(flatIndex);
                            }}
                            type="button"
                            onMouseEnter={() => setActiveIdx(flatIndex)}
                            onClick={() => {
                              action.onSelect();
                              onClose();
                            }}
                            className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left text-[13px] transition-colors ${
                              selected
                                ? 'bg-recessed text-ink'
                                : 'text-ink-secondary hover:bg-desk'
                            }`}
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              {action.piece && (
                                <span className={`shrink-0 ${stateMeta ? stateMeta.textClass : 'text-ink'}`}>
                                  <ChessPieceIcon piece={action.piece} className="w-3.5 h-3.5" />
                                </span>
                              )}
                              {!action.piece && action.icon && (
                                <CommandActionIcon icon={action.icon} />
                              )}
                              {action.channel && (
                                <Hash className="w-3.5 h-3.5 text-ink-faint shrink-0" aria-hidden="true" />
                              )}
                              {action.swatchColor && (
                                <span
                                  className="w-3.5 h-3.5 rounded-full border border-hairline-strong shrink-0"
                                  style={{ backgroundColor: action.swatchColor }}
                                  aria-hidden="true"
                                />
                              )}
                              <span className="truncate font-medium">{action.label}</span>
                              {action.active && (
                                <span className="font-mono text-[10px] text-accent shrink-0">active</span>
                              )}
                            </span>

                            <span className="flex items-center gap-2 shrink-0">
                              {action.badge && (
                                <span className="px-1.5 py-0.5 rounded bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
                                  {action.badge}
                                </span>
                              )}
                              {action.hint && (
                                <span className="font-mono text-[11px] text-ink-muted max-w-[170px] truncate">
                                  {action.hint}
                                </span>
                              )}
                              {action.shortcut && (
                                <kbd className="kbd-keycap">{action.shortcut}</kbd>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="px-4 py-2 border-t border-hairline bg-desk flex items-center justify-between font-mono text-[11px] text-ink-muted">
              <span className="inline-flex items-center gap-2">
                <span className="inline-flex items-center gap-1">
                  <kbd className="kbd-keycap">↑</kbd>
                  <kbd className="kbd-keycap">↓</kbd>
                  <span>move</span>
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="kbd-keycap">↵</kbd>
                  <span>select</span>
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="kbd-keycap">1</kbd>–<kbd className="kbd-keycap">7</kbd>
                  <span>views</span>
                </span>
              </span>
              <span className="text-ink-faint">/council</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
});
