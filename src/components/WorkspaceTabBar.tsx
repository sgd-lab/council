import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  FileSearch,
  FileText,
  Home,
  Moon,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Settings,
  ShieldOff,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import { COUNCIL_THEMES, type CouncilTheme } from '../design/theme';
import { COUNCIL_MOTION } from '../design/motion';
import type { StreamHealthInfo } from '../council/longChatTypes';
import type { AirGapStatus } from '../council/types';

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
  onTogglePinTab?: (tabId: string) => void;
  onCloseOtherTabs?: (tabId: string) => void;
  onCloseTabsToRight?: (tabId: string) => void;
  onReopenClosedTab?: () => void;
  canReopenClosedTab?: boolean;
  railCollapsed: boolean;
  onToggleRail: () => void;
  // Right-side Studio panel controls (shown on session tabs)
  isSessionTab: boolean;
  studioOpen: boolean;
  onToggleStudioOpen: () => void;
  studioPanelMode: StudioPanelMode;
  onChangeStudioPanelMode: (mode: StudioPanelMode) => void;
  // Status & theme
  sseStatus: 'connected' | 'reconnecting' | 'idle';
  streamHealth?: StreamHealthInfo;
  onResyncStream?: () => void;
  airGapStatus?: AirGapStatus | null;
  onOpenPrivacySettings?: () => void;
  theme: CouncilTheme;
  onChangeTheme: (theme: CouncilTheme) => void;
}

const STUDIO_PANEL_ITEMS: Array<{ id: StudioPanelMode; label: string; shortcut: string }> = [
  { id: 'document', label: 'Report', shortcut: '1' },
  { id: 'matrix', label: 'Matrix', shortcut: '2' },
  { id: 'review', label: 'Review', shortcut: '3' },
  { id: 'subagents', label: 'Subagents', shortcut: '5' },
];

function TabIcon({ kind }: { kind: WorkspaceTabKind }) {
  switch (kind) {
    case 'home':
      return <Home className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case 'library':
      return <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case 'pdf':
      return <FileSearch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case 'settings':
      return <Settings className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case 'session':
    default:
      return <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  }
}

export const WorkspaceTabBar = memo(function WorkspaceTabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewTab,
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
  studioPanelMode,
  onChangeStudioPanelMode,
  sseStatus,
  streamHealth,
  onResyncStream,
  airGapStatus,
  onOpenPrivacySettings,
  theme,
  onChangeTheme,
}: WorkspaceTabBarProps) {
  const [contextMenu, setContextMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [airGapPopoverOpen, setAirGapPopoverOpen] = useState(false);
  const airGapPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!airGapPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (airGapPopoverRef.current && !airGapPopoverRef.current.contains(e.target as Node)) {
        setAirGapPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAirGapPopoverOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [airGapPopoverOpen]);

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

  return (
    <header
      data-testid="workspace-tab-bar"
      className="print:hidden min-h-11 sm:min-h-10 sm:h-10 shrink-0 bg-recessed/70 border-b border-hairline flex items-center justify-between gap-1.5 sm:gap-2 px-2 select-none safe-area-top"
    >
      {/* Left: Mobile/collapsed rail button + browser-style tab strip */}
      <div
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget) {
            onNewTab();
          }
        }}
        title="Double-click empty space to open a new tab"
        className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto no-scrollbar h-full"
      >
        <button
          type="button"
          onClick={onToggleRail}
          aria-label={railCollapsed ? 'Expand navigation sidebar' : 'Toggle navigation sidebar'}
          title={railCollapsed ? 'Expand sidebar' : 'Toggle sidebar'}
          data-testid="tabbar-toggle-rail"
          className={`inline-flex items-center justify-center w-7 h-7 rounded-md text-ink-muted hover:text-ink hover:bg-paper/70 transition-colors shrink-0 ${
            railCollapsed ? 'flex' : 'lg:hidden flex'
          }`}
        >
          <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
        </button>

        <div
          role="tablist"
          aria-label="Open workspace tabs"
          className="flex items-center gap-1 min-w-0"
        >
          {tabs.map((tab, idx) => {
            const active = tab.id === activeTabId;
            const isPinned = Boolean(tab.pinned);
            const shortcutHint = idx < 9 ? ` · Alt+${idx + 1}` : '';
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                data-testid={`workspace-tab-${tab.id}`}
                data-pinned={isPinned ? 'true' : undefined}
                onClick={() => onSelectTab(tab.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const menuW = 224;
                  const menuH = 236;
                  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
                  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
                  setContextMenu({ tabId: tab.id, x, y });
                }}
                onMouseDown={(e) => {
                  // Prevent Windows middle-click auto-scroll cursor
                  if (e.button === 1) {
                    e.preventDefault();
                  }
                }}
                onAuxClick={(e) => {
                  // Middle-click closes unpinned tab like Chrome/Brave
                  if (e.button === 1) {
                    e.preventDefault();
                    if (!isPinned && tab.kind !== 'home') {
                      onCloseTab(tab.id);
                    }
                  }
                }}
                title={`${tab.title}${isPinned ? ' (Pinned)' : ''}${shortcutHint} · Right-click for options`}
                className={`group relative h-8 sm:h-7 max-w-[148px] sm:max-w-[200px] min-w-[82px] sm:min-w-[92px] px-2 sm:px-2.5 rounded-lg inline-flex items-center gap-1.5 text-[12px] cursor-pointer transition-colors shrink-0 border ${
                  active
                    ? 'bg-paper text-ink border-hairline shadow-2xs font-medium'
                    : 'bg-transparent text-ink-muted border-transparent hover:bg-paper/55 hover:text-ink'
                }`}
              >
                <span className={active ? 'text-accent' : 'text-ink-muted group-hover:text-ink'}>
                  <TabIcon kind={tab.kind} />
                </span>
                <span className="truncate flex-1 text-left">{tab.title}</span>
                {isPinned ? (
                  <span
                    title="Pinned tab (right-click to unpin)"
                    aria-label="Pinned tab"
                    className="w-4 h-4 rounded inline-flex items-center justify-center text-accent shrink-0"
                  >
                    <Pin className="w-2.5 h-2.5" aria-hidden="true" />
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Close ${tab.title}`}
                    title={`Close ${tab.title} (Ctrl+W)`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    className={`w-5 h-5 sm:w-4 sm:h-4 rounded inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed transition-opacity shrink-0 ${
                      active ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover:opacity-80 touch-reveal'
                    }`}
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={onNewTab}
            aria-label="Open new Home tab"
            title="New Tab (Ctrl+T or double-click tab bar)"
            data-testid="workspace-new-tab-btn"
            className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-paper/70 transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Browser-grade Tab Right-Click Context Menu */}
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
            className="fixed z-50 w-56 popover-surface rounded-xl p-1.5 space-y-0.5 border border-hairline-strong"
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
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
              >
                {contextTab.pinned ? (
                  <PinOff className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                ) : (
                  <Pin className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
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
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                <span>New Tab</span>
              </span>
              <span className="font-mono text-[10px] text-ink-faint">Ctrl+T</span>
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
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
              >
                <span className="inline-flex items-center gap-2">
                  <RotateCcw className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                  <span>Reopen Closed Tab</span>
                </span>
                <span className="font-mono text-[10px] text-ink-faint">Ctrl+Shift+T</span>
              </button>
            )}

            <div className="my-1 border-t border-hairline" />

            <button
              type="button"
              role="menuitem"
              data-testid="tab-ctx-close"
              disabled={!canCloseContextTab}
              onClick={() => {
                if (canCloseContextTab) onCloseTab(contextTab.id);
                setContextMenu(null);
              }}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left disabled:opacity-40 disabled:pointer-events-none"
            >
              <span className="inline-flex items-center gap-2">
                <X className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                <span>Close Tab</span>
              </span>
              <span className="font-mono text-[10px] text-ink-faint">Ctrl+W</span>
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
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left disabled:opacity-40 disabled:pointer-events-none"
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
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left disabled:opacity-40 disabled:pointer-events-none"
              >
                <span className="pl-5">Close Tabs to the Right</span>
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Right: Studio panel switcher + collapse toggle + SSE dot + Theme switcher */}
      <div className="flex items-center gap-1.5 shrink-0">
        {isSessionTab && (
          <div className="flex items-center gap-1">
            <div
              role="group"
              aria-label="Studio panel view"
              className="hidden md:inline-flex items-center p-0.5 rounded-lg bg-desk/90 border border-hairline"
            >
              {STUDIO_PANEL_ITEMS.map((item) => {
                const active = studioOpen && studioPanelMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChangeStudioPanelMode(item.id)}
                    data-testid={`studio-toggle-${item.id}`}
                    title={`${item.label} (${item.shortcut})`}
                    className={`relative px-2 py-1 rounded-md text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                      active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="studio-panel-pill"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-md bg-paper border border-hairline shadow-2xs"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{item.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onToggleStudioOpen}
              aria-label={studioOpen ? 'Hide Studio panel' : 'Show Studio panel'}
              title={studioOpen ? 'Collapse Studio split pane' : 'Open Studio split pane'}
              data-testid="studio-split-toggle"
              className={`h-7 px-2 rounded-lg border inline-flex items-center gap-1.5 text-[11.5px] font-medium transition-colors ${
                studioOpen
                  ? 'bg-paper border-hairline text-ink hover:border-hairline-strong'
                  : 'bg-transparent border-transparent text-ink-muted hover:text-ink hover:bg-paper/70'
              }`}
            >
              {studioOpen ? (
                <PanelRightClose className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <PanelRightOpen className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden xl:inline">{studioOpen ? 'Studio' : 'Open Studio'}</span>
            </button>
          </div>
        )}

        {/* Persistent Offline / Air-Gap badge (WS7) */}
        {airGapStatus?.enabled && (
          <div ref={airGapPopoverRef} className="relative">
            <button
              type="button"
              onClick={() => setAirGapPopoverOpen((open) => !open)}
              aria-expanded={airGapPopoverOpen}
              aria-haspopup="dialog"
              data-testid="air-gap-status-badge"
              title="Air-Gap Mode is active — click to inspect disabled features"
              className="inline-flex items-center gap-1 px-2 h-6 rounded-md border border-warn-border bg-warn-tint text-signal-warn font-mono text-[10.5px] font-medium tabular-nums hover:opacity-90 transition-opacity whitespace-nowrap"
            >
              <ShieldOff className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Offline / Air-Gap</span>
            </button>
            <AnimatePresence>
              {airGapPopoverOpen && (
                <motion.div
                  role="dialog"
                  aria-label="Air-Gap Mode Status"
                  data-testid="air-gap-popover"
                  initial={{ opacity: 0, y: 4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.98 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  className="absolute right-0 mt-1.5 w-80 max-w-[90vw] z-50 rounded-xl border border-hairline-strong bg-elevated shadow-[var(--shadow-float)] p-3.5 space-y-2.5 text-left"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[12.5px] font-semibold text-ink">Offline / Air-Gap Active</div>
                      <div className="font-mono text-[10.5px] text-ink-muted tabular-nums">
                        source: {airGapStatus.source} · {airGapStatus.blockedCount} blocked
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAirGapPopoverOpen(false)}
                      aria-label="Close Air-Gap popover"
                      className="w-5 h-5 rounded inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                      Disabled Features
                    </div>
                    <ul className="space-y-1">
                      {airGapStatus.disabledFeatures.map((feat) => (
                        <li key={feat.id} className="text-[11.5px] text-ink-secondary flex items-start gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-signal-warn shrink-0 mt-1.5" aria-hidden="true" />
                          <span>{feat.label}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {airGapStatus.allowedLocalEndpoints.length > 0 && (
                    <div className="pt-1 border-t border-hairline space-y-1">
                      <div className="text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                        Allowed Local Endpoints
                      </div>
                      <div className="space-y-0.5">
                        {airGapStatus.allowedLocalEndpoints.slice(0, 4).map((ep) => (
                          <div key={ep} className="font-mono text-[10.5px] text-ink-secondary truncate tabular-nums">
                            {ep}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setAirGapPopoverOpen(false);
                      onOpenPrivacySettings?.();
                    }}
                    className="btn-ink w-full h-7.5 rounded-lg text-[11.5px] font-medium"
                  >
                    Open Privacy &amp; Air-Gap Settings
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {/* Subtle SSE Health Indicator (A-10) */}
        {sseStatus === 'reconnecting' || streamHealth?.status === 'degraded' ? (
          <button
            type="button"
            onClick={() => onResyncStream?.()}
            data-testid="sse-reconnecting-pill"
            title={`${streamHealth?.status === 'degraded' ? 'Stream degraded' : 'Live stream reconnecting'}${streamHealth?.lastSeq !== null && streamHealth?.lastSeq !== undefined ? ` · seq #${streamHealth.lastSeq}` : ''}${streamHealth?.lastEventAt ? ` · ${streamHealth.lastEventAt.slice(11, 19)} UTC` : ''} — click to resync`}
            className={`inline-flex items-center gap-1 px-2 h-6 rounded-md border text-[10.5px] font-mono transition-colors ${
              streamHealth?.status === 'degraded'
                ? 'bg-error-tint border-error-border text-signal-error hover:opacity-90'
                : 'bg-warn-tint border-warn-border text-signal-warn hover:opacity-90'
            }`}
          >
            <WifiOff className="w-3 h-3" aria-hidden="true" />
            <span className="hidden sm:inline">
              {streamHealth?.status === 'degraded' ? 'Degraded · Resync' : 'Reconnecting'}
            </span>
          </button>
        ) : (
          <span
            data-testid="sse-health-dot"
            title={
              sseStatus === 'connected'
                ? `Live council stream connected${streamHealth?.lastSeq !== null && streamHealth?.lastSeq !== undefined ? ` · seq #${streamHealth.lastSeq}` : ''}${streamHealth?.lastEventAt ? ` · ${streamHealth.lastEventAt.slice(11, 19)} UTC` : ''}`
                : 'Stream idle'
            }
            className="inline-flex items-center justify-center w-5 h-5"
          >
            <span
              className={`w-2 h-2 rounded-full transition-colors ${
                sseStatus === 'connected' ? 'bg-signal-done' : 'bg-ink-faint/60'
              }`}
            />
          </span>
        )}

        {/* Mobile quick theme cycle button (< sm) */}
        <button
          type="button"
          onClick={() => {
            const idx = COUNCIL_THEMES.findIndex((t) => t.id === theme);
            const next = COUNCIL_THEMES[(idx + 1) % COUNCIL_THEMES.length]!;
            onChangeTheme(next.id);
          }}
          aria-label={`Switch paper theme (current: ${theme})`}
          title="Switch paper theme (Light / Sepia / Dark)"
          className="sm:hidden w-8 h-8 rounded-lg border border-hairline bg-desk/90 text-ink-secondary hover:text-ink inline-flex items-center justify-center shrink-0"
        >
          {theme === 'light' ? (
            <Sun className="w-3.5 h-3.5" aria-hidden="true" />
          ) : theme === 'sepia' ? (
            <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <Moon className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>

        {/* Compact Theme Switcher */}
        <div
          role="group"
          aria-label="Paper theme"
          data-testid="theme-switcher"
          className="hidden sm:inline-flex items-center p-0.5 rounded-lg bg-desk/90 border border-hairline"
        >
          {COUNCIL_THEMES.map((t) => {
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onChangeTheme(t.id)}
                aria-pressed={active}
                aria-label={`${t.label} theme (${t.folioName})`}
                title={`${t.label} — ${t.folioName}`}
                data-testid={`theme-btn-${t.id}`}
                className={`relative w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors ${
                  active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="theme-active-pill"
                    transition={COUNCIL_MOTION.springSnappy}
                    className="absolute inset-0 rounded-md bg-paper border border-hairline shadow-2xs"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10 flex items-center justify-center">
                  {t.id === 'light' ? (
                    <Sun className="w-3 h-3" aria-hidden="true" />
                  ) : t.id === 'sepia' ? (
                    <BookOpen className="w-3 h-3" aria-hidden="true" />
                  ) : (
                    <Moon className="w-3 h-3" aria-hidden="true" />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
});
