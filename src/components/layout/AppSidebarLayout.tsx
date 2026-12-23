/**
 * AppSidebarLayout: collapsible thread sidebar host + virtualized nested subagent tree
 * with live status indicators (running, streaming, queued, completed, failed, rate-limited,
 * cancelled, interrupted). Smoothly renders 100+ nested child subagents via row virtualization.
 */

import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Minimize2,
  Maximize2,
  Radio,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import { flattenSubagentTree } from '../../stores/threadStreamReducer';
import type { SubagentDisplayStatus, SubagentTreeNode } from '../../stores/orchestrationTypes';
import { useVirtualRows } from '../matrix/useVirtualRows';
import { Badge, Button, Collapsible, CollapsiblePanel, CollapsibleTrigger } from '../ui';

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
    dotClass: 'bg-accent animate-pulse',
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

function SubagentStatusIcon({ status }: { status: SubagentDisplayStatus }) {
  switch (status) {
    case 'running':
      return <Loader2 className="size-3 text-signal-active animate-spin shrink-0" aria-hidden="true" />;
    case 'streaming':
      return <Radio className="size-3 text-accent animate-pulse shrink-0" aria-hidden="true" />;
    case 'waiting':
      return <Clock className="size-3 text-signal-warn shrink-0" aria-hidden="true" />;
    case 'queued':
      return <Clock className="size-3 text-ink-faint shrink-0" aria-hidden="true" />;
    case 'completed':
      return <CheckCircle2 className="size-3 text-signal-done shrink-0" aria-hidden="true" />;
    case 'failed':
      return <AlertTriangle className="size-3 text-signal-error shrink-0" aria-hidden="true" />;
    case 'rate-limited':
      return <ShieldAlert className="size-3 text-signal-warn shrink-0" aria-hidden="true" />;
    case 'cancelled':
    case 'interrupted':
      return <XCircle className="size-3 text-ink-faint shrink-0" aria-hidden="true" />;
  }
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
    defaultViewportHeight: 280,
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
      <div className="px-3 py-2 text-[11.5px] text-ink-faint italic">
        No delegated subagents active.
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
      <div className="flex items-center justify-between gap-1 px-2.5 py-1 border-b border-hairline/70 text-[10.5px] text-ink-muted">
        <span className="font-mono tabular-nums">
          {totalCount} agent{totalCount === 1 ? '' : 's'}
        </span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={expandAll}
            title="Expand all subagents"
            aria-label="Expand all subagents"
            data-testid="subagent-expand-all"
          >
            <Maximize2 className="size-3" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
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
        className="virtualized-scroller overflow-y-auto max-h-64 min-h-0 px-1 py-1"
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
              style={{ paddingLeft: `${Math.min(node.depth, 8) * 12 + 4}px` }}
              className={cn(
                'h-[30px] flex items-center gap-1 pr-1.5 rounded-md text-[11.5px] transition-colors',
                isSelected
                  ? 'bg-accent-tint text-ink font-medium'
                  : 'text-ink-secondary hover:bg-recessed/80 hover:text-ink',
              )}
            >
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() => toggleExpanded(node.id)}
                  aria-label={expanded ? `Collapse ${node.label}` : `Expand ${node.label}`}
                  className="size-4 rounded inline-flex items-center justify-center text-ink-faint hover:text-ink shrink-0"
                >
                  {expanded ? (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3" aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="w-4 shrink-0" aria-hidden="true" />
              )}

              <button
                type="button"
                onClick={() => onSelectNode?.(node)}
                className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
                title={`${node.label} · ${meta.label}${node.model ? ` · ${node.model}` : ''}`}
              >
                <SubagentStatusIcon status={node.status} />
                <span className="truncate flex-1">{node.label}</span>
                {node.activeDescendants > 0 && (
                  <span className="font-mono tabular-nums text-[9.5px] px-1 rounded bg-accent-tint text-accent shrink-0">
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
 * Top-level shell combining the collapsible navigation sidebar, live nested subagent tree,
 * and workspace main region with `data-workspace-area` / `data-workspace-order` markers for F6 cycling.
 */
export const AppSidebarLayout = memo(function AppSidebarLayout({
  collapsed,
  sidebarContent,
  subagentTree,
  subagentPanelOpen = true,
  onToggleSubagentPanel,
  activeSubagentThreadId,
  onSelectSubagent,
  children,
  className,
}: AppSidebarLayoutProps) {
  const [localTreeOpen, setLocalTreeOpen] = useState(subagentPanelOpen);
  const treeOpen = onToggleSubagentPanel ? subagentPanelOpen : localTreeOpen;
  const setTreeOpen = onToggleSubagentPanel ?? setLocalTreeOpen;

  const activeSubagentCount = useMemo(() => {
    let count = 0;
    const walk = (list: ReadonlyArray<SubagentTreeNode>) => {
      for (const n of list) {
        if (
          n.status === 'running' ||
          n.status === 'streaming' ||
          n.status === 'waiting' ||
          n.status === 'queued' ||
          n.status === 'rate-limited'
        ) {
          count += 1;
        }
        walk(n.children);
      }
    };
    walk(subagentTree);
    return count;
  }, [subagentTree]);

  return (
    <div
      data-slot="app-sidebar-layout"
      className={cn('min-h-dvh h-dvh flex bg-desk text-ink overflow-hidden', className)}
    >
      <div
        data-slot="sidebar"
        data-state={collapsed ? 'collapsed' : 'expanded'}
        {...workspaceAreaProps('sidebar', 1, 'Sidebar navigation')}
        className="flex shrink-0 min-h-0 h-full focus:outline-none"
      >
        <div data-slot="sidebar-inner" className="flex flex-col min-h-0 h-full">
          <div className="flex-1 min-h-0 flex">{sidebarContent}</div>

          {!collapsed && subagentTree.length > 0 && (
            <div
              {...workspaceAreaProps('subagents', 2, 'Active subagent tree')}
              className="hidden lg:block print:hidden border-t border-hairline bg-desk shrink-0 w-[264px] focus:outline-none"
              data-testid="sidebar-subagent-drawer"
            >
              <Collapsible open={treeOpen} onOpenChange={setTreeOpen}>
                <CollapsibleTrigger className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px] font-medium text-ink hover:bg-recessed/70 transition-colors">
                  <span className="flex items-center gap-1.5">
                    {treeOpen ? (
                      <ChevronDown className="size-3.5 text-ink-muted" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3.5 text-ink-muted" aria-hidden="true" />
                    )}
                    <Bot className="size-3.5 text-accent" aria-hidden="true" />
                    <span>Subagents</span>
                  </span>
                  <div className="flex items-center gap-1">
                    {activeSubagentCount > 0 && (
                      <Badge variant="accent" className="font-mono tabular-nums px-1.5 py-0 text-[10px]">
                        {activeSubagentCount} live
                      </Badge>
                    )}
                  </div>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <NestedSubagentTree
                    nodes={subagentTree}
                    activeThreadId={activeSubagentThreadId}
                    onSelectNode={onSelectSubagent}
                  />
                </CollapsiblePanel>
              </Collapsible>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">{children}</div>
    </div>
  );
});
