import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  FileText,
  Folder,
  Hash,
  RotateCcw,
  Search,
  Wrench,
  X,
} from 'lucide-react';
import { BooksMethodIcon, BrainResearchIcon, KeyboardGridIcon, MessageAiIcon, PaletteStyleIcon, TelescopeIcon } from './icons';
import type { CouncilMember } from '../council/types';
import { cn } from '../lib/utils';
import { ChessPieceIcon, getStateMeta } from './ChessPieceIcon';
import { Badge, Button, Dialog, DialogPopup, Kbd, KbdGroup } from './ui';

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

const RECENT_COMMANDS_STORAGE_KEY = 'council.commandPalette.recentIds';
const MAX_RECENT_COMMANDS = 5;

function loadRecentCommandIds(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_COMMANDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT_COMMANDS) : [];
  } catch {
    return [];
  }
}

function recordRecentCommandId(id: string): string[] {
  const next = [id, ...loadRecentCommandIds().filter((x) => x !== id)].slice(0, MAX_RECENT_COMMANDS);
  try {
    window.localStorage.setItem(RECENT_COMMANDS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage failures
  }
  return next;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandPaletteAction[];
  /** Optional IDs of up to 3 contextual view-aware actions pinned at the top (#40). */
  contextualActionIds?: string[];
}

interface SubmenuFrame {
  id: string;
  title: string;
  filterGroup: CommandPaletteGroup;
}

type PaletteRow =
  | { kind: 'header'; key: string; title: string; count?: number }
  | { kind: 'submenu'; key: string; id: string; title: string; subtitle: string; filterGroup: CommandPaletteGroup; count: number; icon: 'theme' | 'skills'; selectableIndex: number }
  | { kind: 'action'; key: string; action: CommandPaletteAction; selectableIndex: number };

const GROUP_ORDER: CommandPaletteGroup[] = [
  'Navigation',
  'Views',
  'Actions',
  'Research Chats',
  'Library Files',
  'Folders',
  'Research Skills',
  'Theme',
  'Chess Roster',
  'Channels',
  'Layout',
];

const ACTION_ONLY_GROUPS = new Set<CommandPaletteGroup>([
  'Actions',
  'Navigation',
  'Views',
  'Theme',
  'Layout',
]);

const DYNAMIC_GROUPS = new Set<CommandPaletteGroup>([
  'Library Files',
  'Folders',
  'Research Chats',
  'Research Skills',
]);

/** Fast fuzzy scorer: exact > prefix > word-boundary > substring > subsequence. */
function scoreFuzzyMatch(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (t === q) return 100;
  if (t.startsWith(q)) return 85;
  const idx = t.indexOf(q);
  if (idx > 0) {
    const prevChar = t[idx - 1];
    if (prevChar === ' ' || prevChar === '/' || prevChar === '-' || prevChar === '_' || prevChar === '·') {
      return 72;
    }
    return 56;
  }
  // Subsequence fuzzy scoring
  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++;
      consecutive++;
      bonus += consecutive * 2;
    } else {
      consecutive = 0;
    }
  }
  if (qi === q.length) {
    return Math.min(48, 20 + bonus);
  }
  return 0;
}

function scoreAction(query: string, action: CommandPaletteAction): number {
  const labelScore = scoreFuzzyMatch(query, action.label);
  const groupScore = scoreFuzzyMatch(query, action.group) * 0.65;
  const hintScore = action.hint ? scoreFuzzyMatch(query, action.hint) * 0.55 : 0;
  const badgeScore = action.badge ? scoreFuzzyMatch(query, action.badge) * 0.5 : 0;
  return Math.max(labelScore, groupScore, hintScore, badgeScore);
}

function CommandActionIcon({ icon }: { icon?: CommandPaletteIconKind }) {
  switch (icon) {
    case 'file':
      return <FileText className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />;
    case 'scope':
      return <BooksMethodIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'folder':
      return <Folder className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'chat':
      return <MessageAiIcon className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />;
    case 'skill':
      return <BrainResearchIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'nav':
      return <TelescopeIcon className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />;
    case 'keyboard':
      return <KeyboardGridIcon className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />;
    case 'reopen':
      return <RotateCcw className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />;
    case 'action':
      return <Wrench className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />;
    default:
      return null;
  }
}

export const CommandPalette = memo(function CommandPalette({
  open,
  onClose,
  actions,
  contextualActionIds,
}: CommandPaletteProps) {
  const [recentIds, setRecentIds] = useState<string[]>(() =>
    typeof window !== 'undefined' ? loadRecentCommandIds() : [],
  );
  const listboxId = useId();
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [viewStack, setViewStack] = useState<SubmenuFrame[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeFrame = viewStack.at(-1) ?? null;
  const isActionsOnlyMode = !activeFrame && query.trimStart().startsWith('>');
  const effectiveQuery = isActionsOnlyMode
    ? query.trimStart().slice(1).trim()
    : query.trim();

  const { rows, selectableItems } = useMemo(() => {
    const outRows: PaletteRow[] = [];
    const selectables: Array<
      | { kind: 'action'; action: CommandPaletteAction; rowIndex: number }
      | { kind: 'submenu'; frame: SubmenuFrame; rowIndex: number }
    > = [];

    // Inside a submenu frame (e.g. Theme or Research Skills)
    if (activeFrame) {
      const scoped = actions.filter((a) => a.group === activeFrame.filterGroup);
      const scored = effectiveQuery
        ? scoped
            .map((a) => ({ a, score: scoreAction(effectiveQuery, a) }))
            .filter((x) => x.score > 0)
            .sort((x, y) => y.score - x.score)
            .map((x) => x.a)
        : scoped;

      for (const action of scored) {
        const selectableIndex = selectables.length;
        const rowIndex = outRows.length;
        selectables.push({ kind: 'action', action, rowIndex });
        outRows.push({ kind: 'action', key: action.id, action, selectableIndex });
      }
      return { rows: outRows, selectableItems: selectables };
    }

    const pool = isActionsOnlyMode
      ? actions.filter((a) => ACTION_ONLY_GROUPS.has(a.group))
      : actions;

    // #40: Contextual top-3 actions & persisted recent commands when query is empty
    if (!effectiveQuery && !isActionsOnlyMode) {
      const actionById = new Map(actions.map((a) => [a.id, a]));
      const contextualList = (contextualActionIds ?? [])
        .map((id) => actionById.get(id))
        .filter((a): a is CommandPaletteAction => Boolean(a))
        .slice(0, 3);
      if (contextualList.length > 0) {
        outRows.push({ kind: 'header', key: 'hdr-contextual', title: 'Suggested Here', count: contextualList.length });
        for (const action of contextualList) {
          const selectableIndex = selectables.length;
          const rowIndex = outRows.length;
          selectables.push({ kind: 'action', action, rowIndex });
          outRows.push({ kind: 'action', key: `ctx-${action.id}`, action, selectableIndex });
        }
      }
      const contextualSet = new Set(contextualList.map((a) => a.id));
      const recentList = recentIds
        .filter((id) => !contextualSet.has(id))
        .map((id) => actionById.get(id))
        .filter((a): a is CommandPaletteAction => Boolean(a))
        .slice(0, 4);
      if (recentList.length > 0) {
        outRows.push({ kind: 'header', key: 'hdr-recent', title: 'Recent Commands', count: recentList.length });
        for (const action of recentList) {
          const selectableIndex = selectables.length;
          const rowIndex = outRows.length;
          selectables.push({ kind: 'action', action, rowIndex });
          outRows.push({ kind: 'action', key: `recent-${action.id}`, action, selectableIndex });
        }
      }
    }

    // When query is empty and not in `>` mode, offer quick submenu entries for Theme & Research Skills
    if (!effectiveQuery && !isActionsOnlyMode) {
      const themeCount = actions.filter((a) => a.group === 'Theme').length;
      const skillCount = actions.filter((a) => a.group === 'Research Skills').length;
      if (themeCount > 0 || skillCount > 0) {
        outRows.push({ kind: 'header', key: 'hdr-quick', title: 'Quick Menus' });
        if (themeCount > 0) {
          const selectableIndex = selectables.length;
          const rowIndex = outRows.length;
          const frame: SubmenuFrame = { id: 'sub-theme', title: 'Switch Paper Theme', filterGroup: 'Theme' };
          selectables.push({ kind: 'submenu', frame, rowIndex });
          outRows.push({
            kind: 'submenu',
            key: 'submenu-theme',
            id: 'submenu-theme',
            title: 'Switch Paper Theme…',
            subtitle: 'Light, Sepia, or Dark',
            filterGroup: 'Theme',
            count: themeCount,
            icon: 'theme',
            selectableIndex,
          });
        }
        if (skillCount > 0) {
          const selectableIndex = selectables.length;
          const rowIndex = outRows.length;
          const frame: SubmenuFrame = { id: 'sub-skills', title: 'Research Skills', filterGroup: 'Research Skills' };
          selectables.push({ kind: 'submenu', frame, rowIndex });
          outRows.push({
            kind: 'submenu',
            key: 'submenu-skills',
            id: 'submenu-skills',
            title: 'Browse Research Skills…',
            subtitle: 'Structured prompt workflows',
            filterGroup: 'Research Skills',
            count: skillCount,
            icon: 'skills',
            selectableIndex,
          });
        }
      }
    }

    if (effectiveQuery) {
      // Ranked fuzzy results across all eligible groups
      const scored = pool
        .map((a) => ({ a, score: scoreAction(effectiveQuery, a) }))
        .filter((x) => x.score > 0)
        .sort((x, y) => y.score - x.score);

      const byGroup = new Map<CommandPaletteGroup, CommandPaletteAction[]>();
      for (const { a } of scored) {
        const list = byGroup.get(a.group);
        if (list) list.push(a);
        else byGroup.set(a.group, [a]);
      }

      for (const groupName of GROUP_ORDER) {
        const items = byGroup.get(groupName);
        if (!items || items.length === 0) continue;
        const cap = DYNAMIC_GROUPS.has(groupName) ? 12 : items.length;
        const sliced = items.slice(0, cap);
        outRows.push({ kind: 'header', key: `hdr-${groupName}`, title: groupName, count: items.length });
        for (const action of sliced) {
          const selectableIndex = selectables.length;
          const rowIndex = outRows.length;
          selectables.push({ kind: 'action', action, rowIndex });
          outRows.push({ kind: 'action', key: action.id, action, selectableIndex });
        }
      }
    } else {
      // Default grouped view (excluding Theme & Research Skills when represented as quick submenus above)
      for (const groupName of GROUP_ORDER) {
        if (!isActionsOnlyMode && (groupName === 'Theme' || groupName === 'Research Skills')) {
          continue;
        }
        const items = pool.filter((a) => a.group === groupName);
        if (items.length === 0) continue;
        const cap = DYNAMIC_GROUPS.has(groupName) ? 5 : items.length;
        const sliced = items.slice(0, cap);
        outRows.push({ kind: 'header', key: `hdr-${groupName}`, title: groupName, count: items.length });
        for (const action of sliced) {
          const selectableIndex = selectables.length;
          const rowIndex = outRows.length;
          selectables.push({ kind: 'action', action, rowIndex });
          outRows.push({ kind: 'action', key: action.id, action, selectableIndex });
        }
      }
    }

    return { rows: outRows, selectableItems: selectables };
  }, [actions, activeFrame, contextualActionIds, effectiveQuery, isActionsOnlyMode, recentIds]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setViewStack([]);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (activeIdx >= selectableItems.length && selectableItems.length > 0) {
      setActiveIdx(0);
    }
  }, [activeIdx, selectableItems.length]);

  const scrollActiveIntoView = useCallback(
    (nextSelectableIdx: number) => {
      try {
        document
          .getElementById(`${listboxId}-opt-${nextSelectableIdx}`)
          ?.scrollIntoView({ block: 'nearest' });
      } catch {
        // ignore if list is unmounted
      }
    },
    [listboxId],
  );

  const executeSelectable = useCallback(
    (idx: number) => {
      const target = selectableItems[idx];
      if (!target) return;
      if (target.kind === 'submenu') {
        setViewStack((prev) => [...prev, target.frame]);
        setQuery('');
        setActiveIdx(0);
        requestAnimationFrame(() => inputRef.current?.focus());
      } else {
        setRecentIds(recordRecentCommandId(target.action.id));
      target.action.onSelect();
        onClose();
      }
    },
    [selectableItems, onClose],
  );

  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (viewStack.length > 0) {
          setViewStack((prev) => prev.slice(0, -1));
          setQuery('');
          setActiveIdx(0);
        } else {
          onClose();
        }
        return;
      }
      if (e.key === 'Backspace' && !query && viewStack.length > 0) {
        e.preventDefault();
        setViewStack((prev) => prev.slice(0, -1));
        setActiveIdx(0);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (selectableItems.length === 0) return;
        const next = (activeIdx + 1) % selectableItems.length;
        setActiveIdx(next);
        scrollActiveIntoView(next);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (selectableItems.length === 0) return;
        const next = (activeIdx - 1 + selectableItems.length) % selectableItems.length;
        setActiveIdx(next);
        scrollActiveIntoView(next);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        executeSelectable(activeIdx);
      } else if ((e.key === 'ArrowRight' || e.key === 'Tab') && !e.shiftKey) {
        const target = selectableItems[activeIdx];
        if (target?.kind === 'submenu') {
          e.preventDefault();
          executeSelectable(activeIdx);
        }
      } else if (e.key === 'ArrowLeft' && viewStack.length > 0 && !query) {
        e.preventDefault();
        setViewStack((prev) => prev.slice(0, -1));
        setActiveIdx(0);
      }
    },
    [activeIdx, executeSelectable, onClose, query, scrollActiveIntoView, selectableItems.length, viewStack.length],
  );

  const activeOptionId =
    selectableItems[activeIdx] != null ? `${listboxId}-opt-${activeIdx}` : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          if (viewStack.length > 0) {
            setViewStack((prev) => prev.slice(0, -1));
            setQuery('');
            setActiveIdx(0);
          } else {
            onClose();
          }
        }
      }}
    >
      <DialogPopup
        showCloseButton={false}
        data-testid="command-palette"
        aria-label="Council Command Palette"
        className="max-w-xl p-0 overflow-hidden gap-0 -mt-[6vh] surface-glass-strong"
      >
        {/* Top search / combobox header */}
        <div className="flex items-center gap-2 px-3.5 h-12 border-b border-border/80 bg-surface/75">
          {activeFrame ? (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                setViewStack((prev) => prev.slice(0, -1));
                setQuery('');
                setActiveIdx(0);
                inputRef.current?.focus();
              }}
              aria-label="Back to command palette"
              className="shrink-0"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
            </Button>
          ) : (
            <Search className="size-4 text-muted-foreground shrink-0" aria-hidden="true" />
          )}

          {activeFrame && (
            <span className="text-xs font-medium text-muted-foreground bg-recessed px-2 py-0.5 rounded-md shrink-0">
              {activeFrame.title}
            </span>
          )}

          {isActionsOnlyMode && (
            <span className="text-xs font-mono font-medium text-accent bg-accent-tint px-1.5 py-0.5 rounded-md shrink-0">
              Actions
            </span>
          )}

          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-label="Search commands, sessions, documents, or type > for actions"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder={
              activeFrame
                ? `Filter ${activeFrame.title.toLowerCase()}…`
                : 'Search sessions, files, skills, or type > for actions…'
            }
            className="flex-1 min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />

          <Kbd className="hidden sm:inline-flex">Esc</Kbd>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close command palette"
            className="text-muted-foreground hover:text-foreground shrink-0"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>

        {/* Virtualized listbox */}
        <div
          id={listboxId}
          role="listbox"
          aria-label="Command palette results"
          className="h-[360px] bg-surface/65"
        >
          {rows.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-1">
              <p className="text-sm text-foreground font-medium">No matching commands</p>
              <p className="text-xs text-muted-foreground">
                No results for “{effectiveQuery || query}”. Try another term or type <Kbd>&gt;</Kbd> for actions.
              </p>
            </div>
          ) : (
            <div ref={listRef} className="h-full overflow-y-auto py-1.5">
              {rows.map((item) => {
                if (item.kind === 'header') {
                  return (
                    <div
                      key={item.key}
                      className="px-4 pt-2.5 pb-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-wider text-muted-foreground select-none"
                    >
                      <span>{item.title}</span>
                      {item.count !== undefined && (
                        <Badge variant="count">{item.count}</Badge>
                      )}
                    </div>
                  );
                }

                if (item.kind === 'submenu') {
                  const selected = item.selectableIndex === activeIdx;
                  return (
                    <div key={item.key} className="px-2 py-0.5">
                      <button
                        id={`${listboxId}-opt-${item.selectableIndex}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onMouseEnter={() => setActiveIdx(item.selectableIndex)}
                        onClick={() => executeSelectable(item.selectableIndex)}
                        className={cn(
                          'w-full h-9 flex items-center justify-between gap-3 px-2.5 rounded-lg text-left text-xs transition-colors',
                          selected
                            ? 'bg-sidebar-row-active text-foreground font-medium'
                            : 'text-ink-secondary hover:bg-recessed/70 hover:text-foreground',
                        )}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {item.icon === 'theme' ? (
                            <PaletteStyleIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                          ) : (
                            <BrainResearchIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate font-medium">{item.title}</span>
                          <span className="text-[11px] text-muted-foreground truncate hidden sm:inline">
                            {item.subtitle}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground shrink-0">
                          <span className="font-mono text-[10px] tabular-nums">{item.count}</span>
                          <ChevronRight className="size-3.5" aria-hidden="true" />
                        </span>
                      </button>
                    </div>
                  );
                }

                const { action, selectableIndex } = item;
                const selected = selectableIndex === activeIdx;
                const stateMeta = action.pieceState ? getStateMeta(action.pieceState) : null;

                return (
                  <div key={item.key} className="px-2 py-0.5">
                    <button
                      id={`${listboxId}-opt-${selectableIndex}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setActiveIdx(selectableIndex)}
                      onClick={() => executeSelectable(selectableIndex)}
                      className={cn(
                        'w-full h-9 flex items-center justify-between gap-3 px-2.5 rounded-lg text-left text-xs transition-colors',
                        selected
                          ? 'bg-sidebar-row-active text-foreground'
                          : 'text-ink-secondary hover:bg-recessed/70 hover:text-foreground',
                      )}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        {action.piece && (
                          <span className={cn('shrink-0', stateMeta ? stateMeta.textClass : 'text-foreground')}>
                            <ChessPieceIcon piece={action.piece} className="size-3.5" />
                          </span>
                        )}
                        {!action.piece && action.icon && <CommandActionIcon icon={action.icon} />}
                        {action.channel && (
                          <Hash className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                        )}
                        {action.swatchColor && (
                          <span
                            className="size-3.5 rounded-full border border-border-strong shrink-0"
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
                          <span className="px-1.5 py-0.5 rounded bg-recessed border border-border font-mono text-[10px] text-muted-foreground">
                            {action.badge}
                          </span>
                        )}
                        {action.hint && (
                          <span className="font-mono text-[11px] text-muted-foreground max-w-[160px] truncate hidden sm:inline">
                            {action.hint}
                          </span>
                        )}
                        {action.shortcut && (
                          <KbdGroup>
                            <Kbd>{action.shortcut}</Kbd>
                          </KbdGroup>
                        )}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Persistent keyboard legend footer */}
        <div className="px-3.5 h-9 border-t border-border/80 bg-background/70 flex items-center justify-between text-[11px] text-muted-foreground select-none">
          <div className="inline-flex items-center gap-2.5 flex-wrap">
            <span className="inline-flex items-center gap-1">
              <KbdGroup>
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
              </KbdGroup>
              <span>Navigate</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>↵</Kbd>
              <span>Select</span>
            </span>
            <span className="hidden sm:inline-flex items-center gap-1">
              <Kbd>&gt;</Kbd>
              <span>Actions</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Esc</Kbd>
              <span>{viewStack.length > 0 ? 'Back' : 'Close'}</span>
            </span>
          </div>
          <span className="font-mono text-[10px] tabular-nums opacity-75">
            {selectableItems.length} item{selectableItems.length === 1 ? '' : 's'}
          </span>
        </div>
      </DialogPopup>
    </Dialog>
  );
});
