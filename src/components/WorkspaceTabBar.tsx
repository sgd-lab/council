import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  FileSearch,
  FileText,
  Home,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  ShieldOff,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import { BooksMethodIcon, GearRefinedIcon } from './icons';
import { COUNCIL_THEMES, type CouncilTheme } from '../design/theme';
import { COUNCIL_MOTION } from '../design/motion';
import type { StreamHealthInfo } from '../council/longChatTypes';
import type { AirGapStatus, CouncilSummary } from '../council/types';
import { cn } from '../lib/utils';
import {
  ActionTooltipContent,
  Button,
  EdgeFadeRow,
  Input,
  Kbd,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  Tooltip,
} from './ui';

export type WorkspaceTabKind = 'home' | 'session' | 'library' | 'pdf' | 'settings';

export type SettingsSectionId =
  | 'preferences'
  | 'skills'
  | 'usage'
  | 'providers'
  | 'connectors'
  | 'privacy'
  | 'backups'
  | 'diagnostics';

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  councilId?: string;
  docId?: string;
  settingsSection?: SettingsSectionId;
  pinned?: boolean;
}

export type StudioPanelMode = 'document' | 'matrix' | 'review' | 'subagents';

export interface WorkspaceTabBarProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onRenameSession?: (councilId: string, title: string) => Promise<void>;
  onTogglePinTab?: (tabId: string) => void;
  onCloseOtherTabs?: (tabId: string) => void;
  onCloseTabsToRight?: (tabId: string) => void;
  onReopenClosedTab?: () => void;
  canReopenClosedTab?: boolean;
  railCollapsed: boolean;
  onToggleRail: () => void;
  isSessionTab: boolean;
  studioOpen: boolean;
  onToggleStudioOpen: () => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  studioPanelMode?: StudioPanelMode;
  onChangeStudioPanelMode?: (mode: StudioPanelMode) => void;
  sseStatus: 'connected' | 'reconnecting' | 'idle';
  streamHealth?: StreamHealthInfo;
  onResyncStream?: () => void;
  airGapStatus?: AirGapStatus | null;
  onOpenPrivacySettings?: () => void;
  onOpenCommandPalette?: () => void;
  theme: CouncilTheme;
  onChangeTheme: (theme: CouncilTheme) => void;
  dirtyCouncilIds?: ReadonlySet<string>;
  sessionSummaries?: ReadonlyArray<CouncilSummary>;
}

function TabIcon({ kind }: { kind: WorkspaceTabKind }) {
  switch (kind) {
    case 'home':
      return <Home className="size-3.5 shrink-0" aria-hidden="true" />;
    case 'library':
      return <BooksMethodIcon className="size-3.5 shrink-0" aria-hidden="true" />;
    case 'pdf':
      return <FileSearch className="size-3.5 shrink-0" aria-hidden="true" />;
    case 'settings':
      return <GearRefinedIcon className="size-3.5 shrink-0" aria-hidden="true" />;
    case 'session':
    default:
      return <FileText className="size-3.5 shrink-0" aria-hidden="true" />;
  }
}

export const WorkspaceTabBar = memo(function WorkspaceTabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onRenameSession,
  onTogglePinTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onReopenClosedTab,
  canReopenClosedTab = false,
  railCollapsed,
  onToggleRail,
  isSessionTab,
  studioOpen,
  onToggleStudioOpen,
  isMaximized = false,
  onToggleMaximize,
  sseStatus,
  streamHealth,
  onResyncStream,
  airGapStatus,
  onOpenPrivacySettings,
  onOpenCommandPalette,
  theme,
  onChangeTheme,
  dirtyCouncilIds,
  sessionSummaries = [],
}: WorkspaceTabBarProps) {
  const tabStripRef = useRef<HTMLDivElement>(null);
  const [hoveredPreview, setHoveredPreview] = useState<{
    tab: WorkspaceTab;
    summary?: CouncilSummary;
    x: number;
    y: number;
  } | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const summaryById = new Map(sessionSummaries.map((item) => [item.id, item]));

  const clearPreviewTimer = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
  };
  useEffect(() => () => clearPreviewTimer(), []);
  const [contextMenu, setContextMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameCanceledRef = useRef(false);

  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const contextTab = contextMenu ? tabs.find((t) => t.id === contextMenu.tabId) ?? null : null;
  const contextTabIdx = contextTab ? tabs.findIndex((t) => t.id === contextTab.id) : -1;
  const canCloseContextTab = Boolean(contextTab && contextTab.kind !== 'home' && !contextTab.pinned);
  const hasClosableOthers = Boolean(
    contextTab &&
      tabs.some((t) => t.id !== contextTab.id && t.kind !== 'home' && !t.pinned),
  );
  const hasClosableRight = Boolean(
    contextTab &&
      contextTabIdx >= 0 &&
      tabs.slice(contextTabIdx + 1).some((t) => t.kind !== 'home' && !t.pinned),
  );

  const commitTabRename = async (tab: WorkspaceTab) => {
    if (renameCanceledRef.current) {
      renameCanceledRef.current = false;
      setRenamingTabId(null);
      return;
    }
    const next = renameDraft.trim();
    setRenamingTabId(null);
    if (next && next !== tab.title && tab.councilId && onRenameSession) {
      await onRenameSession(tab.councilId, next);
    }
  };

  return (
    <header
      data-testid="workspace-tab-bar"
      className={cn(
        'floating-top-navbar print:hidden relative z-30 h-[46px] lg:h-[48px] shrink-0 flex items-center justify-between gap-2 px-2.5 lg:px-3 select-none safe-area-top',
        railCollapsed && 'lg:pl-11',
      )}
    >
      {/* Left: Mobile sidebar trigger + edge-faded tab strip */}
      <div className="flex items-center gap-1 min-w-0 flex-1 h-full">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onToggleRail}
          aria-label="Open navigation menu"
          data-testid="tabbar-toggle-rail"
          className="lg:hidden text-muted-foreground hover:text-foreground shrink-0"
        >
          <PanelLeftOpen className="size-4" aria-hidden="true" />
        </Button>

        <EdgeFadeRow
          onDoubleClick={(e) => {
            if (e.target === e.currentTarget) {
              onNewTab();
            }
          }}
          title="Double-click empty space to open a new tab"
          className="flex items-center gap-1 min-w-0 flex-1 h-full"
        >

        <div
          ref={tabStripRef}
          role="tablist"
          aria-label="Open workspace tabs"
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tabStripRef.current) {
              tabStripRef.current.scrollLeft += e.deltaY;
            }
          }}
          onDoubleClick={(e) => {
            if (e.target === e.currentTarget) {
              onNewTab();
            }
          }}
          className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar"
        >
          {tabs.map((tab, idx) => {
            const active = tab.id === activeTabId;
            const isPinned = Boolean(tab.pinned);
            const isDirtyTab = Boolean(tab.councilId && dirtyCouncilIds?.has(tab.councilId));
            const tabSummary = tab.councilId ? summaryById.get(tab.councilId) : undefined;
            const isRenaming = renamingTabId === tab.id;
            const shortcutHint = idx < 9 ? ` · Alt+${idx + 1}` : '';
            const canRenameInline = Boolean(
              tab.kind === 'session' && tab.councilId && onRenameSession,
            );
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                data-testid={`workspace-tab-${tab.id}`}
                data-pinned={isPinned ? 'true' : undefined}
                onClick={() => onSelectTab(tab.id)}
                onDoubleClick={(e) => {
                  if (canRenameInline) {
                    e.stopPropagation();
                    renameCanceledRef.current = false;
                    setRenamingTabId(tab.id);
                    setRenameDraft(tab.title);
                  }
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'mouse') return;
                  clearPreviewTimer();
                  const rect = e.currentTarget.getBoundingClientRect();
                  previewTimerRef.current = window.setTimeout(() => {
                    setHoveredPreview({
                      tab,
                      summary: tabSummary,
                      x: Math.max(12, Math.min(window.innerWidth - 268, rect.left)),
                      y: rect.bottom + 6,
                    });
                  }, 420);
                }}
                onPointerLeave={() => {
                  clearPreviewTimer();
                  setHoveredPreview(null);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const menuW = 224;
                  const menuH = 236;
                  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
                  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
                  setContextMenu({ tabId: tab.id, x, y });
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    if (!isPinned && tab.kind !== 'home') {
                      onCloseTab(tab.id);
                    }
                  }
                }}
                title={`${tab.title}${isPinned ? ' (Pinned)' : ''}${shortcutHint}${canRenameInline ? ' · Double-click to rename' : ''}`}
                className={cn(
                  'group relative h-8 max-w-[200px] min-w-[84px] px-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs cursor-pointer transition-colors shrink-0 border',
                  active
                    ? 'text-foreground border-transparent font-medium'
                    : 'bg-transparent text-muted-foreground border-transparent hover:bg-surface/65 hover:text-foreground',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="workspace-active-tab-pill"
                    transition={COUNCIL_MOTION.springSnappy}
                    aria-hidden="true"
                    className="absolute inset-0 rounded-lg bg-surface border border-border shadow-2xs pointer-events-none"
                  />
                )}
                <span className={cn('relative z-10', active ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground')}>
                  <TabIcon kind={tab.kind} />
                </span>
                {isRenaming ? (
                  <Input
                    size="sm"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void commitTabRename(tab);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        renameCanceledRef.current = true;
                        setRenamingTabId(null);
                      }
                    }}
                    onBlur={() => void commitTabRename(tab)}
                    autoFocus
                    aria-label={`Rename ${tab.title}`}
                    className="relative z-10 h-6 px-1.5 text-xs min-w-[80px] bg-surface border-accent"
                  />
                ) : (
                  <span className="relative z-10 truncate flex-1 text-left">{tab.title}</span>
                )}
                {isPinned ? (
                  <span
                    title="Pinned tab (right-click to unpin)"
                    aria-label="Pinned tab"
                    className="relative z-10 size-4 rounded inline-flex items-center justify-center text-accent shrink-0"
                  >
                    <Pin className="size-2.5" aria-hidden="true" />
                  </span>
                ) : tab.kind !== 'home' ? (
                  <button
                    type="button"
                    aria-label={`Close ${tab.title}`}
                    title={`Close ${tab.title} (Alt+W)`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    className={cn(
                      'relative z-10 size-4 rounded inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-recessed transition-opacity shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                      isDirtyTab
                        ? 'opacity-100'
                        : active
                          ? 'opacity-75 hover:opacity-100'
                          : 'opacity-0 group-hover:opacity-80 group-focus-within:opacity-100 touch-reveal',
                    )}
                  >
                    {isDirtyTab && (
                      <span
                        data-testid={`tab-dirty-dot-${tab.id}`}
                        className="size-1.5 rounded-full bg-signal-warn transition-opacity duration-140 group-hover:opacity-0"
                        aria-hidden="true"
                      />
                    )}
                    <X
                      className={cn(
                        'size-3 transition-opacity duration-140',
                        isDirtyTab ? 'absolute opacity-0 group-hover:opacity-100' : '',
                      )}
                      aria-hidden="true"
                    />
                  </button>
                ) : null}
              </div>
            );
          })}

          <Tooltip
            side="bottom"
            content={
              <ActionTooltipContent
                title="New Tab"
                description="Open a fresh Home Launchpad workspace"
                shortcut="Alt+N"
              />
            }
          >
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onNewTab}
              aria-label="Open new Home tab"
              data-testid="workspace-new-tab-btn"
              className="text-muted-foreground hover:text-foreground shrink-0"
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>
        </EdgeFadeRow>
      </div>

      {/* Tab Hover Micro-Preview Card (#7) */}
      <AnimatePresence>
        {hoveredPreview && !contextMenu && (
          <motion.div
            data-testid="tab-hover-preview"
            initial={{ opacity: 0, y: -3, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -3, scale: 0.98 }}
            transition={{ duration: 0.14 }}
            style={{ left: hoveredPreview.x, top: hoveredPreview.y }}
            className="pointer-events-none fixed z-[88] w-[256px] rounded-xl popover-surface border border-hairline-strong px-3 py-2 text-left shadow-[var(--shadow-popover)]"
          >
            <div className="text-[12px] font-semibold text-ink leading-snug line-clamp-2">
              {hoveredPreview.summary?.title || hoveredPreview.tab.title}
            </div>
            {hoveredPreview.summary && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] font-mono tabular-nums text-ink-muted">
                <span>{(hoveredPreview.summary.wordCount ?? 0).toLocaleString()} words</span>
                <span>
                  {hoveredPreview.summary.verifiedCitations ?? 0}/{hoveredPreview.summary.totalCitations ?? 0} verified
                </span>
                <span className="text-accent capitalize">{hoveredPreview.summary.orchestrationStage}</span>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Tab Right-Click Context Menu */}
      <AnimatePresence>
        {contextMenu && contextTab && (
          <motion.div
            ref={contextMenuRef}
            role="menu"
            aria-label={`Tab actions for ${contextTab.title}`}
            data-testid="tab-context-menu"
            initial={COUNCIL_MOTION.popoverSpring.initial}
            animate={COUNCIL_MOTION.popoverSpring.animate}
            exit={COUNCIL_MOTION.popoverSpring.exit}
            transition={COUNCIL_MOTION.popoverSpring.transition}
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className="fixed z-50 w-56 surface-glass-strong rounded-xl p-1 space-y-0.5"
          >
            {onTogglePinTab && (
              <button
                type="button"
                role="menuitem"
                data-testid="tab-ctx-pin"
                onClick={() => {
                  onTogglePinTab(contextTab.id);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-foreground hover:bg-recessed transition-colors text-left"
              >
                {contextTab.pinned ? (
                  <PinOff className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                ) : (
                  <Pin className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                )}
                <span>{contextTab.pinned ? 'Unpin Tab' : 'Pin Tab'}</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              data-testid="tab-ctx-new"
              onClick={() => {
                onNewTab();
                setContextMenu(null);
              }}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-foreground hover:bg-recessed transition-colors text-left"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                <span>New Tab</span>
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">Alt+N</span>
            </button>

            {onReopenClosedTab && canReopenClosedTab && (
              <button
                type="button"
                role="menuitem"
                data-testid="tab-ctx-reopen"
                onClick={() => {
                  onReopenClosedTab();
                  setContextMenu(null);
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-foreground hover:bg-recessed transition-colors text-left"
              >
                <span className="inline-flex items-center gap-2">
                  <RotateCcw className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                  <span>Reopen Closed Tab</span>
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">Alt+Shift+T</span>
              </button>
            )}

            <div className="my-1 border-t border-border" />

            <button
              type="button"
              role="menuitem"
              data-testid="tab-ctx-close"
              disabled={!canCloseContextTab}
              onClick={() => {
                if (canCloseContextTab) onCloseTab(contextTab.id);
                setContextMenu(null);
              }}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-foreground hover:bg-recessed transition-colors text-left disabled:opacity-40 disabled:pointer-events-none"
            >
              <span className="inline-flex items-center gap-2">
                <X className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                <span>Close Tab</span>
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">Alt+W</span>
            </button>

            {onCloseOtherTabs && (
              <button
                type="button"
                role="menuitem"
                data-testid="tab-ctx-close-others"
                disabled={!hasClosableOthers}
                onClick={() => {
                  onCloseOtherTabs(contextTab.id);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-foreground hover:bg-recessed transition-colors text-left disabled:opacity-40 disabled:pointer-events-none"
              >
                <span className="pl-5">Close Other Tabs</span>
              </button>
            )}

            {onCloseTabsToRight && (
              <button
                type="button"
                role="menuitem"
                data-testid="tab-ctx-close-right"
                disabled={!hasClosableRight}
                onClick={() => {
                  onCloseTabsToRight(contextTab.id);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-foreground hover:bg-recessed transition-colors text-left disabled:opacity-40 disabled:pointer-events-none"
              >
                <span className="pl-5">Close Tabs to the Right</span>
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Right: Command Palette search + panel toggles + Air-Gap + Theme SegmentedControl */}
      <div className="flex items-center gap-1.5 shrink-0">
        {onOpenCommandPalette && (
          <Tooltip
            side="bottom"
            content={
              <ActionTooltipContent
                title="Command Palette"
                description="Jump to sessions, library docs, themes & actions"
                shortcut="⌘K"
              />
            }
          >
            <button
              type="button"
              onClick={onOpenCommandPalette}
              aria-label="Open command palette (⌘K)"
              data-testid="tabbar-command-palette-btn"
              className="hidden md:inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-border bg-surface/75 hover:bg-surface text-xs text-muted-foreground hover:text-foreground transition-colors shadow-2xs outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <Search className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline text-[11.5px]">Search</span>
              <Kbd className="text-[10px] px-1 py-0 bg-recessed/80 border-border">⌘K</Kbd>
            </button>
          </Tooltip>
        )}

        {isSessionTab && (
          <div className="hidden lg:flex items-center gap-1">
            {onToggleMaximize && studioOpen && (
              <Tooltip
                side="bottom"
                content={
                  <ActionTooltipContent
                    title={isMaximized ? 'Restore Split View' : 'Focus Studio'}
                    description={
                      isMaximized
                        ? 'Return to side-by-side chat and manuscript view'
                        : 'Expand Publication Studio across the full viewport'
                    }
                  />
                }
              >
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={onToggleMaximize}
                  aria-label={isMaximized ? 'Restore split layout' : 'Maximize studio panel'}
                  data-testid="tabbar-maximize-toggle"
                >
                  {isMaximized ? (
                    <Minimize2 className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="size-3.5" aria-hidden="true" />
                  )}
                </Button>
              </Tooltip>
            )}

            <Tooltip
              side="bottom"
              content={
                <ActionTooltipContent
                  title={studioOpen ? 'Hide Studio Panel' : 'Open Studio Panel'}
                  description={
                    studioOpen
                      ? 'Collapse manuscript, matrix & draft audit pane'
                      : 'Show manuscript editor, matrix & draft audit beside chat'
                  }
                />
              }
            >
              <Button
                variant={studioOpen ? 'outline' : 'ghost'}
                size="xs"
                onClick={onToggleStudioOpen}
                aria-label={studioOpen ? 'Hide Studio panel' : 'Show Studio panel'}
                data-testid="studio-split-toggle"
                className="gap-1.5"
              >
                {studioOpen ? (
                  <PanelRightClose className="size-3.5" aria-hidden="true" />
                ) : (
                  <PanelRightOpen className="size-3.5" aria-hidden="true" />
                )}
                <span className="hidden xl:inline">{studioOpen ? 'Studio' : 'Open Studio'}</span>
              </Button>
            </Tooltip>
          </div>
        )}

        {/* Single canonical Offline / Air-Gap control */}
        {airGapStatus?.enabled && (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  variant="outline"
                  size="xs"
                  data-testid="air-gap-status-badge"
                  className="bg-surface text-foreground hover:bg-hover gap-1.5 font-medium"
                >
                  <ShieldOff className="size-3.5 text-signal-warn shrink-0" aria-hidden="true" />
                  <span>Air-Gap</span>
                </Button>
              }
            />
            <PopoverPopup align="end" sideOffset={6} className="w-80 p-3.5 space-y-3" data-testid="air-gap-popover">
              <div>
                <div className="text-xs font-semibold text-foreground">Air-Gap Mode active</div>
                <div className="font-mono text-[11px] text-muted-foreground tabular-nums mt-0.5">
                  {airGapStatus.source} · {airGapStatus.blockedCount} blocked
                </div>
              </div>
              <div className="space-y-1.5 pt-2 border-t border-border">
                <div className="text-[11px] font-medium text-muted-foreground">
                  Disabled features
                </div>
                <ul className="space-y-1">
                  {airGapStatus.disabledFeatures.map((feat) => (
                    <li key={feat.id} className="text-xs text-ink-secondary flex items-start gap-2">
                      <span className="text-muted-foreground select-none" aria-hidden="true">·</span>
                      <span>{feat.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
              {airGapStatus.allowedLocalEndpoints.length > 0 && (
                <div className="pt-2 border-t border-border space-y-1">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    Allowed local endpoints
                  </div>
                  <div className="space-y-0.5">
                    {airGapStatus.allowedLocalEndpoints.slice(0, 4).map((ep) => (
                      <div key={ep} className="font-mono text-[11px] text-ink-secondary truncate tabular-nums">
                        {ep}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => onOpenPrivacySettings?.()}
              >
                Privacy &amp; Air-Gap settings
              </Button>
            </PopoverPopup>
          </Popover>
        )}

        {/* Only surface stream indicator when reconnecting or degraded */}
        {(sseStatus === 'reconnecting' || streamHealth?.status === 'degraded') && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => onResyncStream?.()}
            data-testid="sse-reconnecting-pill"
            className="bg-surface hover:bg-hover gap-1.5 text-xs font-medium"
          >
            <WifiOff
              className={cn(
                'size-3.5 shrink-0',
                streamHealth?.status === 'degraded' ? 'text-signal-error' : 'text-signal-warn',
              )}
              aria-hidden="true"
            />
            <span
              className={cn(
                'hidden sm:inline',
                streamHealth?.status === 'degraded' ? 'text-signal-error' : 'text-signal-warn',
              )}
            >
              {streamHealth?.status === 'degraded' ? 'Resync' : 'Reconnecting'}
            </span>
          </Button>
        )}

        {/* Mobile quick theme cycle button (< sm) */}
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => {
            const idx = COUNCIL_THEMES.findIndex((t) => t.id === theme);
            const next = COUNCIL_THEMES[(idx + 1) % COUNCIL_THEMES.length]!;
            onChangeTheme(next.id);
          }}
          aria-label={`Switch paper theme (current: ${theme})`}
          title="Switch paper theme (Light / Sepia / Dark)"
          className="sm:hidden shrink-0"
        >
          {theme === 'light' ? (
            <Sun className="size-3.5" aria-hidden="true" />
          ) : theme === 'sepia' ? (
            <BooksMethodIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <Moon className="size-3.5" aria-hidden="true" />
          )}
        </Button>

        {/* Tactile Paper Theme Segmented Control */}
        <SegmentedControl<CouncilTheme>
          value={theme}
          onChange={onChangeTheme}
          ariaLabel="Paper theme"
          layoutId="tabbar-theme-thumb"
          size="xs"
          iconOnly
          data-testid="theme-switcher"
          className="hidden sm:inline-flex"
          options={COUNCIL_THEMES.map((t) => ({
            value: t.id,
            label: t.label,
            ariaLabel: `${t.label} theme (${t.folioName})`,
            tooltip: `${t.label} — ${t.folioName}`,
            testId: `theme-btn-${t.id}`,
            icon:
              t.id === 'light' ? (
                <Sun className="size-3" aria-hidden="true" />
              ) : t.id === 'sepia' ? (
                <BooksMethodIcon className="size-3" aria-hidden="true" />
              ) : (
                <Moon className="size-3" aria-hidden="true" />
              ),
          }))}
        />
      </div>
    </header>
  );
});
