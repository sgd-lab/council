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
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  Radio,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  SubagentMascotBadge,
  TopologyStarIcon,
} from '../icons';
import { cn } from '../../lib/utils';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import { flattenSubagentTree } from '../../stores/threadStreamReducer';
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
    { readonly label: string; readonly dotClass: string; readonly textClass: string }
  >
> = {
  running: {
    label: 'Running',
    dotClass: 'bg-signal-active',
    textClass: 'text-signal-active',
  },
  streaming: {
    label: 'Streaming',
    dotClass: 'bg-accent',
    textClass: 'text-accent',
  },
  waiting: {
    label: 'Waiting',
    dotClass: 'bg-signal-warn',
    textClass: 'text-signal-warn',
  },
  queued: {
    label: 'Queued',
    dotClass: 'bg-ink-faint',
    textClass: 'text-ink-muted',
  },
  completed: {
    label: 'Completed',
    dotClass: 'bg-signal-done',
    textClass: 'text-signal-done',
  },
  failed: {
    label: 'Failed',
    dotClass: 'bg-signal-error',
    textClass: 'text-signal-error',
  },
  'rate-limited': {
    label: 'Rate-limited',
    dotClass: 'bg-signal-warn',
    textClass: 'text-signal-warn',
  },
  cancelled: {
    label: 'Cancelled',
    dotClass: 'bg-hairline-strong',
    textClass: 'text-ink-faint',
  },
  interrupted: {
    label: 'Interrupted',
    dotClass: 'bg-signal-warn',
    textClass: 'text-signal-warn',
  },
};

function SubagentStatusIcon({
  status,
  role,
  label,
}: {
  status: SubagentDisplayStatus;
  role?: string | null;
  label?: string | null;
}) {
  const overlay =
    status === 'running' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface">
        <Spinner size="xs" className="size-2 text-signal-active" />
      </span>
    ) : status === 'streaming' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface">
        <Radio className="size-2 text-accent" aria-hidden="true" />
      </span>
    ) : status === 'waiting' ? (
      <span className="absolute -bottom-0.5 -right-0.5 size-2 rounded-full bg-signal-warn ring-1 ring-surface" aria-hidden="true" />
    ) : status === 'queued' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface">
        <Clock className="size-2 text-ink-faint" aria-hidden="true" />
      </span>
    ) : status === 'completed' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface ring-1 ring-done-border/70">
        <Check className="size-2 text-signal-done stroke-[2.5]" aria-hidden="true" />
      </span>
    ) : status === 'failed' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface">
        <AlertTriangle className="size-2 text-signal-error" aria-hidden="true" />
      </span>
    ) : status === 'rate-limited' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface">
        <ShieldAlert className="size-2 text-signal-warn" aria-hidden="true" />
      </span>
    ) : (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-surface">
        <XCircle className="size-2 text-ink-faint" aria-hidden="true" />
      </span>
    );

  return (
    <SubagentMascotBadge
      role={role}
      title={label}
      size="sm"
      statusIndicator={overlay}
      tooltipTitle={`${label ?? role ?? 'Subagent'} · ${status}`}
    />
  );
}

export interface SubagentTreeProps {
  nodes: ReadonlyArray<SubagentTreeNode>;
  activeThreadId?: string | null;
  onSelectNode?: (node: SubagentTreeNode) => void;
  defaultExpandAll?: boolean;
  className?: string;
}

/** Virtualized nested subagent tree rendering 100+ deeply nested child subagents cleanly. */
export const NestedSubagentTree = memo(function NestedSubagentTree({
  nodes,
  activeThreadId,
  onSelectNode,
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

  const flatRows = useMemo(
    () => flattenSubagentTree(nodes, expandedIds, true),
    [nodes, expandedIds],
  );

  const virtual = useVirtualRows({
    totalCount: flatRows.length,
    estimatedRowHeight: 30,
    overscan: 10,
    defaultViewportHeight: 240,
  });

  const visibleRows =
    flatRows.length > 0 && virtual.endIndex >= virtual.startIndex
      ? flatRows.slice(virtual.startIndex, virtual.endIndex + 1)
      : [];

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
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
    setExpandedIds(new Set());
  }, []);

  const totalCount = useMemo(() => {
    let count = 0;
    const walk = (list: ReadonlyArray<SubagentTreeNode>) => {
      for (const n of list) {
        count += 1;
        walk(n.children);
      }
    };
    walk(nodes);
    return count;
  }, [nodes]);

  if (nodes.length === 0) {
    return (
      <div className="px-3 py-6 flex flex-col items-center text-center gap-1.5 text-[11px] text-muted-foreground">
        <TopologyStarIcon className="size-5 text-ink-faint" aria-hidden="true" />
        <span>No delegated subagents active.</span>
      </div>
    );
  }

  return (
    <div
      data-slot="subagent-tree"
      data-total-nodes={totalCount}
      data-visible-rows={visibleRows.length}
      className={cn('flex flex-col min-h-0', className)}
    >
      <div className="flex items-center justify-between gap-1 px-2.5 py-1 border-b border-sidebar-border/70 text-[11px] text-muted-foreground">
        <span className="font-mono tabular-nums">
          {totalCount} subagent{totalCount === 1 ? '' : 's'}
        </span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-tiny"
            onClick={expandAll}
            title="Expand all subagents"
            aria-label="Expand all subagents"
            data-testid="subagent-expand-all"
          >
            <Maximize2 className="size-3" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-tiny"
            onClick={collapseAll}
            title="Collapse all subagents"
            aria-label="Collapse all subagents"
            data-testid="subagent-collapse-all"
          >
            <Minimize2 className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div
        ref={virtual.containerRef}
        onScroll={virtual.onScroll}
        role="tree"
        aria-label="Nested subagent tree"
        data-testid="subagent-tree-scroller"
        className="virtualized-scroller flex-1 overflow-y-auto min-h-0 px-0.5 py-1"
      >
        {virtual.topSpacerHeight > 0 && (
          <div style={{ height: virtual.topSpacerHeight }} aria-hidden="true" />
        )}
        {visibleRows.map(({ node, hasChildren, expanded }) => {
          const meta = STATUS_META[node.status];
          const isSelected = Boolean(activeThreadId && node.threadId === activeThreadId);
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
              style={{ paddingLeft: `${Math.min(node.depth, 3) * 12 + 4}px` }}
              className={cn(
                'h-[30px] flex items-center gap-1 pr-1.5 rounded-md text-xs transition-colors',
                isSelected
                  ? 'bg-sidebar-row-active text-foreground font-medium light:ring-1 light:ring-inset light:ring-sidebar-border/70'
                  : 'text-ink-secondary hover:bg-sidebar-row-active/60 hover:text-foreground',
              )}
            >
              {hasChildren ? (
                <Button
                  variant="ghost"
                  size="icon-tiny"
                  onClick={() => toggleExpanded(node.id)}
                  aria-label={expanded ? `Collapse ${node.label}` : `Expand ${node.label}`}
                  className="size-4 p-0 text-muted-foreground hover:text-foreground shrink-0"
                >
                  {expanded ? (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3" aria-hidden="true" />
                  )}
                </Button>
              ) : (
                <span className="w-4 shrink-0" aria-hidden="true" />
              )}

              <button
                type="button"
                onClick={() => onSelectNode?.(node)}
                className="flex-1 min-w-0 flex items-center gap-1.5 text-left rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                title={`${node.label} · ${meta.label}${node.model ? ` · ${node.model}` : ''}`}
              >
                <SubagentStatusIcon status={node.status} role={node.role} label={node.label} />
                <span className="truncate flex-1">{node.label}</span>
                {node.activeDescendants > 0 && (
                  <span className="font-mono tabular-nums text-[10px] px-1 rounded bg-accent-tint text-accent shrink-0">
                    {node.activeDescendants}
                  </span>
                )}
              </button>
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
  const [hoverPeekOpen, setHoverPeekOpen] = useState(false);
  const peekOpenTimerRef = useRef<number | null>(null);
  const peekCloseTimerRef = useRef<number | null>(null);

  const clearPeekTimers = useCallback(() => {
    if (peekOpenTimerRef.current !== null) {
      window.clearTimeout(peekOpenTimerRef.current);
      peekOpenTimerRef.current = null;
    }
    if (peekCloseTimerRef.current !== null) {
      window.clearTimeout(peekCloseTimerRef.current);
      peekCloseTimerRef.current = null;
    }
  }, []);

  const schedulePeekOpen = useCallback(() => {
    if (!collapsed) return;
    clearPeekTimers();
    peekOpenTimerRef.current = window.setTimeout(() => {
      peekOpenTimerRef.current = null;
      setHoverPeekOpen(true);
    }, 160);
  }, [collapsed, clearPeekTimers]);

  const schedulePeekClose = useCallback(() => {
    clearPeekTimers();
    peekCloseTimerRef.current = window.setTimeout(() => {
      peekCloseTimerRef.current = null;
      setHoverPeekOpen(false);
    }, 200);
  }, [clearPeekTimers]);

  useEffect(() => {
    if (!collapsed) {
      clearPeekTimers();
      setHoverPeekOpen(false);
    }
    return clearPeekTimers;
  }, [collapsed, clearPeekTimers]);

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

      {/* Left-edge hover-peek sensor + floating sidebar overlay when desktop sidebar is collapsed */}
      {collapsed && (
        <>
          <div
            aria-hidden="true"
            data-testid="sidebar-hover-peek-sensor"
            onMouseEnter={schedulePeekOpen}
            onMouseLeave={schedulePeekClose}
            className="print:hidden hidden lg:block fixed left-0 top-[52px] bottom-0 w-2.5 z-30"
          />
          {hoverPeekOpen && (
            <div
              data-testid="sidebar-hover-peek-overlay"
              onMouseEnter={clearPeekTimers}
              onMouseLeave={schedulePeekClose}
              style={{ width: `${sidebarWidth}px` }}
              className="print:hidden hidden lg:flex fixed left-2 top-[52px] bottom-2 z-40 rounded-xl border border-border-strong bg-surface shadow-xl overflow-hidden"
            >
              <div className="flex-1 min-h-0 flex w-full overflow-hidden">{sidebarContent}</div>
            </div>
          )}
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
        </>
      )}

      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-surface">
        {children}
      </div>
    </div>
  );
});
