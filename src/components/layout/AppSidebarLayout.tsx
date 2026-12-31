/**
 * AppSidebarLayout: unified resizable 256px sidebar shell (min 208px, max viewport - 640px,
 * drag-to-collapse, double-click reset, fixed left-[8px] SidebarRestoreHandle) +
 * virtualized nested subagent tree with zero width overhang.
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  ShieldAlert,
} from 'lucide-react';
import {
  SubagentMascotBadge,
  TopologyStarIcon,
} from '../icons';
import {
  buildAgentTreeVisualRows,
  formatAgentDisplayName,
  formatCompactAgentModel,
  getAgentRoleSubtitle,
  isAgentLiveStatus,
  summarizeAgentSwarm,
} from '../../design/agentSidebarHelpers';
import { cn } from '../../lib/utils';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  useUiLayoutStore,
} from '../../stores/uiLayoutStore';
import type { SubagentDisplayStatus, SubagentTreeNode } from '../../stores/orchestrationTypes';
import { useVirtualRows } from '../matrix/useVirtualRows';
import {
  Button,
  Spinner,
  Tooltip,
} from '../ui';

const STATUS_META: Readonly<
  Record<
    SubagentDisplayStatus,
    { readonly label: string; readonly textClass: string }
  >
> = {
  idle: {
    label: 'Standby',
    textClass: 'text-muted-foreground',
  },
  running: {
    label: 'Working',
    textClass: 'text-signal-active',
  },
  streaming: {
    label: 'Streaming',
    textClass: 'text-signal-active',
  },
  waiting: {
    label: 'Needs input',
    textClass: 'text-signal-warn',
  },
  queued: {
    label: 'Queued',
    textClass: 'text-muted-foreground',
  },
  completed: {
    label: 'Done',
    textClass: 'text-signal-done',
  },
  failed: {
    label: 'Failed',
    textClass: 'text-signal-error',
  },
  'rate-limited': {
    label: 'Rate-limited',
    textClass: 'text-signal-warn',
  },
  cancelled: {
    label: 'Cancelled',
    textClass: 'text-ink-faint',
  },
  interrupted: {
    label: 'Interrupted',
    textClass: 'text-signal-warn',
  },
};

function AgentRowStatusIndicator({ status }: { status: SubagentDisplayStatus }) {
  if (status === 'running' || status === 'streaming') {
    return (
      <span
        className="inline-flex items-center justify-center shrink-0"
        aria-label={STATUS_META[status].label}
      >
        <Spinner size="xs" className="text-signal-active" />
      </span>
    );
  }
  if (status === 'waiting') {
    return (
      <span className="text-[10.5px] font-medium text-signal-warn shrink-0">
        Input
      </span>
    );
  }
  if (status === 'rate-limited') {
    return (
      <ShieldAlert
        className="size-3.5 text-signal-warn shrink-0"
        aria-label="Rate-limited"
      />
    );
  }
  if (status === 'completed') {
    return (
      <Check
        className="size-3.5 text-signal-done shrink-0 stroke-[2.25]"
        aria-label="Completed"
      />
    );
  }
  if (status === 'failed') {
    return (
      <AlertTriangle
        className="size-3.5 text-signal-error shrink-0"
        aria-label="Failed"
      />
    );
  }
  if (status === 'queued') {
    return (
      <Clock
        className="size-3 text-ink-faint shrink-0"
        aria-label="Queued"
      />
    );
  }
  // Idle / standby / cancelled: zero status dots — reveal a quiet chevron on hover/focus.
  return (
    <ChevronRight
      className="size-3.5 text-muted-foreground opacity-0 group-hover/agent:opacity-100 group-focus-within/agent:opacity-100 transition-opacity duration-150 shrink-0"
      aria-hidden="true"
    />
  );
}

export interface SubagentTreeProps {
  nodes: ReadonlyArray<SubagentTreeNode>;
  activeThreadId?: string | null;
  onSelectNode?: (node: SubagentTreeNode) => void;
  onOpenFullAgentsView?: () => void;
  defaultExpandAll?: boolean;
  className?: string;
}

/**
 * Virtualized Research Council Agents tree inspired by T3 Code & Linear Agents:
 * clear focal status header, unobstructed 28px geometric specialist icons,
 * 1px architectural tree guide rails, honest idle vs. live states, and keyboard navigation.
 */
export const NestedSubagentTree = memo(function NestedSubagentTree({
  nodes,
  activeThreadId,
  onSelectNode,
  onOpenFullAgentsView,
  defaultExpandAll = false,
  className,
}: SubagentTreeProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    const seed = (list: ReadonlyArray<SubagentTreeNode>) => {
      for (const n of list) {
        if (defaultExpandAll || n.depth <= 1) {
          initial.add(n.id);
        }
        if (n.children.length > 0) seed(n.children);
      }
    };
    seed(nodes);
    return initial;
  });
  const [filterMode, setFilterMode] = useState<'all' | 'active'>('all');
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  const rowRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const summary = useMemo(() => summarizeAgentSwarm(nodes), [nodes]);

  // Reset active-only filter automatically once a live run returns to standby
  useEffect(() => {
    if (!summary.isLive && filterMode === 'active') {
      setFilterMode('all');
    }
  }, [summary.isLive, filterMode]);

  const visualRows = useMemo(
    () =>
      buildAgentTreeVisualRows(nodes, expandedIds, {
        activeOnly: filterMode === 'active' && summary.isLive,
        autoExpandRoot: true,
      }),
    [nodes, expandedIds, filterMode, summary.isLive],
  );

  const virtual = useVirtualRows({
    totalCount: visualRows.length,
    estimatedRowHeight: 48,
    overscan: 10,
    defaultViewportHeight: 320,
  });

  const visibleRows =
    visualRows.length > 0 && virtual.endIndex >= virtual.startIndex
      ? visualRows.slice(virtual.startIndex, virtual.endIndex + 1)
      : [];

  const toggleExpanded = useCallback((id: string, currentlyExpanded: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (currentlyExpanded) {
        next.delete(id);
        next.add(`__collapsed:${id}`);
      } else {
        next.delete(`__collapsed:${id}`);
        next.add(id);
      }
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    const all = new Set<string>();
    const walk = (list: ReadonlyArray<SubagentTreeNode>) => {
      for (const n of list) {
        if (n.children.length > 0) {
          all.add(n.id);
          walk(n.children);
        }
      }
    };
    walk(nodes);
    setExpandedIds(all);
  }, [nodes]);

  const collapseAll = useCallback(() => {
    const collapsed = new Set<string>();
    for (const root of nodes) {
      collapsed.add(`__collapsed:${root.id}`);
    }
    setExpandedIds(collapsed);
  }, [nodes]);

  const handleTreeKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (visualRows.length === 0) return;
      const current = focusedIndex >= 0 ? focusedIndex : 0;
      const row = visualRows[current];

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = Math.min(visualRows.length - 1, current + 1);
        setFocusedIndex(nextIdx);
        rowRefs.current.get(nextIdx)?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = Math.max(0, current - 1);
        setFocusedIndex(prevIdx);
        rowRefs.current.get(prevIdx)?.focus();
      } else if (e.key === 'ArrowRight' && row && row.hasChildren && !row.expanded) {
        e.preventDefault();
        toggleExpanded(row.node.id, false);
      } else if (e.key === 'ArrowLeft' && row && row.hasChildren && row.expanded) {
        e.preventDefault();
        toggleExpanded(row.node.id, true);
      }
    },
    [focusedIndex, toggleExpanded, visualRows],
  );

  if (nodes.length === 0) {
    return (
      <div className="px-3 py-8 flex flex-col items-center text-center gap-2 text-muted-foreground">
        <span className="size-8 rounded-lg border border-sidebar-border bg-surface/60 inline-flex items-center justify-center">
          <TopologyStarIcon className="size-4 text-ink-faint" aria-hidden="true" />
        </span>
        <div className="space-y-0.5">
          <p className="text-[12px] font-medium text-foreground">No agents in this session</p>
          <p className="text-[11px] text-muted-foreground">
            Open a research session to inspect its specialists.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-slot="subagent-tree"
      data-total-nodes={summary.total}
      data-active-nodes={summary.active}
      data-live={summary.isLive ? 'true' : 'false'}
      data-visible-rows={visibleRows.length}
      className={cn('flex flex-col min-h-0', className)}
    >
      {/* Focal Status Header — clear reading anchor & honest Standby vs Working state */}
      <div className="px-1.5 pb-2 mb-1 border-b border-sidebar-border/80 shrink-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {summary.isLive && (
                <Spinner size="xs" className="text-signal-active shrink-0" />
              )}
              <span
                data-testid="agents-swarm-headline"
                className="text-[12.5px] font-semibold tracking-[-0.01em] text-foreground truncate"
              >
                {summary.headline}
              </span>
            </div>
            <p
              data-testid="agents-swarm-subline"
              className="text-[11px] text-muted-foreground tabular-nums mt-0.5 truncate"
            >
              {summary.subline}
            </p>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {summary.hasNestedChildren && (
              <>
                <Button
                  variant="ghost"
                  size="icon-tiny"
                  onClick={expandAll}
                  title="Expand all specialists"
                  aria-label="Expand all specialists"
                  data-testid="subagent-expand-all"
                >
                  <Maximize2 className="size-3" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-tiny"
                  onClick={collapseAll}
                  title="Collapse all specialists"
                  aria-label="Collapse all specialists"
                  data-testid="subagent-collapse-all"
                >
                  <Minimize2 className="size-3" aria-hidden="true" />
                </Button>
              </>
            )}
            {onOpenFullAgentsView && (
              <button
                type="button"
                onClick={onOpenFullAgentsView}
                title="Open full Agents workbench"
                aria-label="Open full Agents workbench"
                data-testid="agents-open-full-view"
                className="size-6 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-sidebar-row-active transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Working vs All filter — only appears during active multi-agent runs */}
        {summary.isLive && summary.total > 3 && (
          <div
            role="group"
            aria-label="Filter agents"
            className="mt-2 inline-flex items-center gap-1 rounded-md bg-sidebar-row-active/60 p-0.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={cn(
                'px-2 py-0.5 rounded-[5px] font-medium transition-colors',
                filterMode === 'all'
                  ? 'bg-surface text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              All <span className="font-mono tabular-nums opacity-70">{summary.total}</span>
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('active')}
              className={cn(
                'px-2 py-0.5 rounded-[5px] font-medium transition-colors',
                filterMode === 'active'
                  ? 'bg-surface text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              Active{' '}
              <span className="font-mono tabular-nums text-signal-active">{summary.active}</span>
            </button>
          </div>
        )}
      </div>

      {/* Virtualized Architectural Specialist Tree */}
      <div
        ref={virtual.containerRef}
        onScroll={virtual.onScroll}
        onKeyDown={handleTreeKeyDown}
        role="tree"
        aria-label="Research council specialists"
        data-testid="subagent-tree-scroller"
        className="virtualized-scroller flex-1 overflow-y-auto min-h-0 py-1"
      >
        {virtual.topSpacerHeight > 0 && (
          <div style={{ height: virtual.topSpacerHeight }} aria-hidden="true" />
        )}
        {visibleRows.map((row, localIdx) => {
          const { node, hasChildren, expanded, isLastSibling, ancestorGuides } = row;
          const rowIndex = virtual.startIndex + localIdx;
          const meta = STATUS_META[node.status];
          const isSelected = Boolean(
            activeThreadId && (node.id === activeThreadId || node.threadId === activeThreadId),
          );
          const isLive = isAgentLiveStatus(node.status);
          const displayName = formatAgentDisplayName(node.label, node.role, node.displayName);
          const compactModel = formatCompactAgentModel(node.model);
          const roleSubtitle = getAgentRoleSubtitle(node.role, node.label, node.subtitle);
          const secondaryLine =
            (node.status === 'running' || node.status === 'streaming') && node.currentAction
              ? node.currentAction
              : node.status === 'failed' && node.lastError
                ? node.lastError
                : roleSubtitle;
          const secondaryToneClass =
            node.status === 'failed' && node.lastError
              ? 'text-signal-error'
              : (node.status === 'running' || node.status === 'streaming') && node.currentAction
                ? 'text-ink-secondary'
                : 'text-muted-foreground';

          // Depth 0 (Coordinator) anchors flush at left: 6px so its 28px icon centers at x=20px.
          // Child rows keep their highlight surface strictly to the right of the 1px architectural spine.
          const clampedDepth = Math.min(node.depth, 3);
          const rowMarginLeftPx = clampedDepth === 0 ? 0 : 28 + (clampedDepth - 1) * 20;
          const guideStepPx = 20;
          const rootSpineX = 20;

          const tooltipParts = [
            displayName,
            meta.label,
            compactModel || null,
            node.currentAction || roleSubtitle,
          ].filter(Boolean);

          return (
            <div
              key={node.id}
              role="treeitem"
              aria-level={node.depth + 1}
              aria-expanded={hasChildren ? expanded : undefined}
              aria-selected={isSelected}
              data-subagent-id={node.id}
              data-subagent-status={node.status}
              data-subagent-depth={node.depth}
              className="relative group/agent"
            >
              {/* Architectural 1px tree guides for nested specialists */}
              {clampedDepth >= 1 && (
                <>
                  {ancestorGuides.map((continues, levelIdx) =>
                    continues ? (
                      <span
                        key={levelIdx}
                        aria-hidden="true"
                        style={{ left: `${rootSpineX + levelIdx * guideStepPx}px` }}
                        className="pointer-events-none absolute top-0 bottom-0 w-px bg-hairline-strong/80"
                      />
                    ) : null,
                  )}
                  {/* Vertical connector to current row + crisp rounded L-elbow */}
                  <span
                    aria-hidden="true"
                    style={{
                      left: `${rootSpineX + (clampedDepth - 1) * guideStepPx}px`,
                      height: isLastSibling ? '19px' : '100%',
                    }}
                    className="pointer-events-none absolute top-0 w-px bg-hairline-strong/80"
                  />
                  <span
                    aria-hidden="true"
                    style={{
                      left: `${rootSpineX + (clampedDepth - 1) * guideStepPx}px`,
                      top: '18px',
                      width: '8px',
                      height: '6px',
                    }}
                    className="pointer-events-none absolute border-l border-b border-hairline-strong/80 rounded-bl-[5px]"
                  />
                </>
              )}

              <div
                style={{ marginLeft: `${rowMarginLeftPx}px` }}
                className={cn(
                  'relative min-h-[46px] flex items-center gap-2.5 pl-1.5 pr-1.5 py-1.5 rounded-lg transition-colors duration-150',
                  isSelected
                    ? 'bg-sidebar-row-active text-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70'
                    : isLive
                      ? 'bg-signal-active/[0.06] hover:bg-signal-active/[0.11] text-foreground'
                      : 'hover:bg-sidebar-row-active/65 text-foreground',
                )}
              >
                <button
                  ref={(el) => {
                    if (el) rowRefs.current.set(rowIndex, el);
                    else rowRefs.current.delete(rowIndex);
                  }}
                  type="button"
                  onFocus={() => setFocusedIndex(rowIndex)}
                  onClick={() => onSelectNode?.(node)}
                  title={tooltipParts.join(' · ')}
                  className="flex-1 min-w-0 flex items-center gap-2.5 text-left rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <SubagentMascotBadge
                    role={node.role}
                    title={node.label}
                    size="md"
                    tooltipTitle={displayName}
                    className={cn(
                      isLive && 'ring-1 ring-signal-active/35',
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={cn(
                          'text-[12.5px] leading-[1.25] truncate',
                          clampedDepth === 0 || isSelected || isLive
                            ? 'font-medium text-foreground'
                            : 'font-medium text-foreground/90',
                        )}
                      >
                        {displayName}
                      </span>
                      {!expanded && node.activeDescendants > 0 && (
                        <span className="font-mono tabular-nums text-[10.5px] text-signal-active shrink-0">
                          {node.activeDescendants}
                        </span>
                      )}
                    </div>
                    <p
                      className={cn(
                        'text-[11px] leading-[1.3] truncate mt-0.5',
                        secondaryToneClass,
                      )}
                    >
                      {secondaryLine}
                    </p>
                  </div>
                </button>

                <div className="flex items-center gap-0.5 shrink-0">
                  <AgentRowStatusIndicator status={node.status} />
                  {hasChildren && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleExpanded(node.id, expanded);
                      }}
                      aria-label={expanded ? `Collapse ${displayName}` : `Expand ${displayName}`}
                      className="size-5 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-sidebar-row-active transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      {expanded ? (
                        <ChevronDown className="size-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {virtual.bottomSpacerHeight > 0 && (
          <div style={{ height: virtual.bottomSpacerHeight }} aria-hidden="true" />
        )}
      </div>
    </div>
  );
});

export interface AppSidebarLayoutProps {
  collapsed: boolean;
  onExpandSidebar?: () => void;
  sidebarContent: ReactNode;
  subagentTree: ReadonlyArray<SubagentTreeNode>;
  subagentPanelOpen?: boolean;
  onToggleSubagentPanel?: (open: boolean) => void;
  activeSubagentThreadId?: string | null;
  onSelectSubagent?: (node: SubagentTreeNode) => void;
  children: ReactNode;
  className?: string;
}

/**
 * Top-level shell combining the single resizable 256px sidebar, aligned subagent drawer,
 * fixed left-[8px] SidebarRestoreHandle when collapsed, and main workspace region.
 */
export const AppSidebarLayout = memo(function AppSidebarLayout({
  collapsed,
  onExpandSidebar,
  sidebarContent,
  subagentTree: _subagentTree,
  subagentPanelOpen: _subagentPanelOpen = false,
  onToggleSubagentPanel: _onToggleSubagentPanel,
  activeSubagentThreadId: _activeSubagentThreadId,
  onSelectSubagent: _onSelectSubagent,
  children,
  className,
}: AppSidebarLayoutProps) {
  const sidebarWidth = useUiLayoutStore((s) => s.sidebarWidth);
  const setSidebarWidth = useUiLayoutStore((s) => s.setSidebarWidth);
  const resetSidebarWidth = useUiLayoutStore((s) => s.resetSidebarWidth);
  const setRailCollapsed = useUiLayoutStore((s) => s.setRailCollapsed);

  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const draggingRef = useRef(false);

  const handleRestoreSidebar = useCallback(() => {
    if (onExpandSidebar) {
      onExpandSidebar();
    } else {
      setRailCollapsed(false);
    }
  }, [onExpandSidebar, setRailCollapsed]);

  useEffect(() => {
    if (!isResizingSidebar) return;
    draggingRef.current = true;
    const onPointerMove = (e: PointerEvent) => {
      if (!draggingRef.current) return;
      if (e.clientX < 148) {
        setRailCollapsed(true);
        draggingRef.current = false;
        setIsResizingSidebar(false);
        return;
      }
      setSidebarWidth(e.clientX);
    };
    const onPointerUp = () => {
      draggingRef.current = false;
      setIsResizingSidebar(false);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [isResizingSidebar, setRailCollapsed, setSidebarWidth]);



  return (
    <div
      data-slot="app-sidebar-layout"
      className={cn(
        'min-h-dvh h-dvh flex bg-background text-foreground overflow-hidden relative',
        isResizingSidebar && 'select-none cursor-col-resize',
        className,
      )}
    >
      {/* Desktop unified resizable sidebar (zero width overhang) */}
      <div
        data-slot="sidebar"
        data-state={collapsed ? 'collapsed' : 'expanded'}
        {...workspaceAreaProps('sidebar', 1, 'Sidebar navigation')}
        style={collapsed ? undefined : { width: `${sidebarWidth}px` }}
        className={cn(
          'print:hidden hidden lg:flex shrink-0 min-h-0 h-full focus:outline-none bg-sidebar border-r border-sidebar-border relative',
          collapsed ? 'w-0 overflow-hidden border-r-0' : '',
        )}
        inert={collapsed || undefined}
      >
        <div data-slot="sidebar-inner" className="flex flex-col min-h-0 h-full w-full overflow-hidden">
          <div className="flex-1 min-h-0 flex w-full overflow-hidden">{sidebarContent}</div>


        </div>

        {/* T3 Code 1px drag rail on right edge of sidebar (double-click resets to 256px) */}
        {!collapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize navigation sidebar (double-click to reset)"
            aria-valuenow={sidebarWidth}
            aria-valuemin={MIN_SIDEBAR_WIDTH}
            aria-valuemax={typeof window !== 'undefined' ? Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - 640) : 420}
            tabIndex={0}
            data-testid="sidebar-resize-handle"
            onPointerDown={(e) => {
              e.preventDefault();
              setIsResizingSidebar(true);
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              resetSidebarWidth();
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                setSidebarWidth((w) => w - 16);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                setSidebarWidth((w) => w + 16);
              } else if (e.key === 'Home') {
                e.preventDefault();
                resetSidebarWidth();
              }
            }}
            title={`Drag to resize · Double-click to reset (${DEFAULT_SIDEBAR_WIDTH}px)`}
            className="absolute right-0 top-0 bottom-0 w-1 pointer-coarse:w-2 translate-x-1/2 z-30 cursor-col-resize flex items-center justify-center group focus:outline-none"
          >
            <span
              className={cn(
                'w-px h-full transition-colors',
                isResizingSidebar
                  ? 'bg-accent'
                  : 'bg-transparent group-hover:bg-accent/70 group-focus-visible:bg-accent',
              )}
            />
          </div>
        )}
      </div>

      {/* Mobile sidebar host (drawer rendered inside LeftNavigationRail) */}
      <div className="lg:hidden">{sidebarContent}</div>

      {/* Fixed left-[8px] SidebarRestoreHandle when desktop sidebar is collapsed */}
      {collapsed && (
        <div className="print:hidden hidden lg:flex fixed left-[8px] top-[10px] z-40">
          <Tooltip content="Expand sidebar">
            <Button
              variant="outline"
              size="icon-sm"
              onClick={handleRestoreSidebar}
              aria-label="Expand navigation sidebar"
              data-testid="sidebar-restore-handle"
              className="shadow-sm bg-surface/95 backdrop-blur-xs"
            >
              <PanelLeftOpen className="size-3.5" aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>
      )}

      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-surface">
        {children}
      </div>
    </div>
  );
});
