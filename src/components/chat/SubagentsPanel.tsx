/**
 * SubagentsPanel: calm, high-craft virtualized subagent list.
 *  - `@legendapp/list/react` `LegendList` (`estimatedItemSize={52}`)
 *  - Dedicated `h-8` search bar + stable status filter tabs (`All | Active | Waiting | Failed` — always mounted)
 *  - Nested subagents capped at depth 3 @ 12px indent with subtle `border-l` tree rails
 *  - `min-h-12` rows with smooth hover gradient fade that preserves status badges/timers
 *  - Inline `Respond` action pill on `Waiting` rows + parent/root breadcrumb indicator
 *  - Single-line footer: `3 running · 12 done · 15 subagents · $0.04`
 */

import { LegendList } from '@legendapp/list/react';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  ArrowUpLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleDashed,
  CircleX,
  HelpCircle,
  Search,
  Square,
  X,
} from 'lucide-react';
import {
  ProviderBrandIcon,
  SubagentCategoryMascot,
  SubagentMascotBadge,
  SwissMetroSplitIcon,
  TopologyStarIcon,
  resolveSubagentCategory,
} from '../icons';
import { cn } from '../../lib/utils';
import { Button, Input, Spinner, Tooltip, TooltipPopup, TooltipTrigger } from '../ui';
import {
  buildSubagentsVirtualRows,
  filterSubagentEntries,
  formatCompactCost,
  formatCompactTokens,
  formatSubagentElapsed,
  formatSubagentFooterSummary,
  getProviderBrandMeta,
  isSubagentActive,
  MAX_SUBAGENT_TREE_DEPTH,
  type SubagentEntry,
  type SubagentFilterTab,
  type SubagentsVirtualRow,
} from './SubagentsPanel.logic';

export interface SubagentsPanelProps {
  entries: ReadonlyArray<SubagentEntry>;
  selectedSubagentId?: string | null;
  /** Normal click opens in the Right Panel side thread pane. */
  onOpenInSidePane: (entry: SubagentEntry) => void;
  /** Cmd/Ctrl-click, middle-click, or clicking `↗` opens full-width in Main View. */
  onOpenInMainView: (entry: SubagentEntry) => void;
  /** Optional jump back to parent/root thread. */
  onOpenParent?: () => void;
  /** High-priority single-child abort. */
  onStopSubagent?: (entry: SubagentEntry) => Promise<void> | void;
  /** Cascading wave or all-subagents stop on the control lane. */
  onStopWave?: (wavePhase?: string) => Promise<void> | void;
  className?: string;
}

const FILTER_TABS: ReadonlyArray<{ readonly id: SubagentFilterTab; readonly label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'failed', label: 'Failed' },
];

function SubagentProviderStatusIcon({
  status,
  provider,
  role,
  wavePhase,
  title,
}: {
  status: SubagentEntry['status'];
  provider?: string | null;
  role?: string | null;
  wavePhase?: string | null;
  title?: string | null;
}) {
  const brand = getProviderBrandMeta(provider);
  const category = resolveSubagentCategory(role, wavePhase, title);
  const dot =
    status === 'running' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface ring-1 ring-hairline/70">
        <Spinner size="xs" className="size-2.5 text-signal-active" />
      </span>
    ) : status === 'waiting' ? (
      <span
        className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-signal-warn ring-2 ring-surface"
        aria-hidden="true"
      />
    ) : status === 'failed' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface ring-1 ring-error-border/70">
        <CircleX className="size-2.5 text-signal-error" aria-hidden="true" />
      </span>
    ) : status === 'completed' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface ring-1 ring-done-border/70">
        <Check className="size-2.5 text-signal-done stroke-[2.5]" aria-hidden="true" />
      </span>
    ) : status === 'cancelled' ? (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface ring-1 ring-hairline">
        <Square className="size-2 text-ink-faint" aria-hidden="true" />
      </span>
    ) : (
      <span className="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface ring-1 ring-hairline">
        <CircleDashed className="size-2.5 text-ink-faint" aria-hidden="true" />
      </span>
    );

  return (
    <SubagentMascotBadge
      category={category}
      size="md"
      statusIndicator={dot}
      tooltipTitle={`${wavePhase || category} · ${brand.label} · ${status}`}
    />
  );
}

/**
 * Isolated 1 Hz elapsed ticker leaf so SubagentsPanel & LegendList rows never
 * re-render every second on a parent timer tick.
 */
const SubagentElapsedLabel = memo(function SubagentElapsedLabel({
  status,
  startedAt,
  completedAt,
  className,
}: {
  status: SubagentEntry['status'];
  startedAt: string | null;
  completedAt: string | null;
  className?: string;
}) {
  const isLive = status === 'running' || status === 'waiting';
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isLive) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isLive, startedAt]);

  return (
    <span className={className}>
      {formatSubagentElapsed(
        { status, startedAt, completedAt },
        isLive ? nowMs : undefined,
      )}
    </span>
  );
});

export const SubagentsPanel = memo(function SubagentsPanel({
  entries,
  selectedSubagentId = null,
  onOpenInSidePane,
  onOpenInMainView,
  onOpenParent,
  onStopSubagent,
  onStopWave,
  className,
}: SubagentsPanelProps) {
  const [phaseManualExpanded, setPhaseManualExpanded] = useState<Record<string, boolean>>({});
  const [collapsedAgentIds, setCollapsedAgentIds] = useState<Set<string>>(() => new Set());
  const [filterTab, setFilterTab] = useState<SubagentFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [focusedAgentId, setFocusedAgentId] = useState<string | null>(null);
  const [stoppingIds, setStoppingIds] = useState<Set<string>>(() => new Set());
  const [stoppingWaveKey, setStoppingWaveKey] = useState<string | null>(null);
  const [armedStopKey, setArmedStopKey] = useState<string | null>(null);
  const armedStopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (armedStopTimerRef.current !== null) window.clearTimeout(armedStopTimerRef.current);
    };
  }, []);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const counts = useMemo(() => {
    let active = 0;
    let waiting = 0;
    let failed = 0;
    let totalCost = 0;
    for (const e of entries) {
      if (isSubagentActive(e.status)) active += 1;
      if (e.status === 'waiting') waiting += 1;
      if (e.status === 'failed') failed += 1;
      if (typeof e.costUsd === 'number' && Number.isFinite(e.costUsd)) totalCost += e.costUsd;
    }
    return { total: entries.length, active, waiting, failed, totalCost };
  }, [entries]);

  const filteredEntries = useMemo(
    () => filterSubagentEntries(entries, filterTab, searchQuery),
    [entries, filterTab, searchQuery],
  );

  const effectivePhaseManualExpanded = useMemo(() => {
    if (filterTab === 'all' && !searchQuery.trim()) return phaseManualExpanded;
    const forced: Record<string, boolean> = { ...phaseManualExpanded };
    for (const e of filteredEntries) {
      if (forced[e.wavePhase] === undefined) forced[e.wavePhase] = true;
    }
    return forced;
  }, [filterTab, searchQuery, phaseManualExpanded, filteredEntries]);

  const rows = useMemo(
    () =>
      buildSubagentsVirtualRows({
        entries: filteredEntries,
        phaseManualExpanded: effectivePhaseManualExpanded,
        collapsedAgentIds,
      }),
    [filteredEntries, effectivePhaseManualExpanded, collapsedAgentIds],
  );

  const agentRows = useMemo(
    () => rows.filter((r): r is Extract<SubagentsVirtualRow, { kind: 'agent' }> => r.kind === 'agent'),
    [rows],
  );

  const footerText = useMemo(() => formatSubagentFooterSummary(entries), [entries]);
  const totalCostLabel = useMemo(() => formatCompactCost(counts.totalCost), [counts.totalCost]);

  const togglePhase = useCallback((phase: string, currentExpanded: boolean) => {
    setPhaseManualExpanded((prev) => ({ ...prev, [phase]: !currentExpanded }));
  }, []);

  const toggleAgentChildren = useCallback((agentId: string) => {
    setCollapsedAgentIds((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  }, []);

  const handleStop = useCallback(
    async (entry: SubagentEntry) => {
      if (!onStopSubagent || stoppingIds.has(entry.id)) return;
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.add(entry.id);
        return next;
      });
      try {
        await onStopSubagent(entry);
      } finally {
        setStoppingIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
      }
    },
    [onStopSubagent, stoppingIds],
  );

  const handleStopWave = useCallback(
    async (wavePhase?: string) => {
      if (!onStopWave || stoppingWaveKey !== null) return;
      const key = wavePhase ?? '__all__';
      if (armedStopKey !== key) {
        setArmedStopKey(key);
        if (armedStopTimerRef.current !== null) window.clearTimeout(armedStopTimerRef.current);
        armedStopTimerRef.current = window.setTimeout(() => {
          armedStopTimerRef.current = null;
          setArmedStopKey((prev) => (prev === key ? null : prev));
        }, 3500);
        return;
      }
      if (armedStopTimerRef.current !== null) {
        window.clearTimeout(armedStopTimerRef.current);
        armedStopTimerRef.current = null;
      }
      setArmedStopKey(null);
      setStoppingWaveKey(key);
      try {
        await onStopWave(wavePhase);
      } finally {
        setStoppingWaveKey(null);
      }
    },
    [onStopWave, stoppingWaveKey, armedStopKey],
  );

  const handleRowClick = useCallback(
    (entry: SubagentEntry, event: MouseEvent<HTMLButtonElement>) => {
      setFocusedAgentId(entry.id);
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        onOpenInMainView(entry);
        return;
      }
      onOpenInSidePane(entry);
    },
    [onOpenInMainView, onOpenInSidePane],
  );

  const handlePanelKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const inInput = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
      if (e.key === '/' && !inInput) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (e.key === 'Escape' && !e.defaultPrevented && searchQuery) {
        e.preventDefault();
        e.stopPropagation();
        setSearchQuery('');
        return;
      }
      if (inInput || agentRows.length === 0) return;

      const curId = focusedAgentId ?? selectedSubagentId;
      const curIdx = curId ? agentRows.findIndex((r) => r.entry.id === curId) : -1;

      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        const next = agentRows[(curIdx + 1) % agentRows.length]!;
        setFocusedAgentId(next.entry.id);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        const next = agentRows[curIdx <= 0 ? agentRows.length - 1 : curIdx - 1]!;
        setFocusedAgentId(next.entry.id);
      } else if (e.key === 'Enter' && curIdx >= 0) {
        e.preventDefault();
        const entry = agentRows[curIdx]!.entry;
        if (e.metaKey || e.ctrlKey) onOpenInMainView(entry);
        else onOpenInSidePane(entry);
      }
    },
    [agentRows, focusedAgentId, selectedSubagentId, searchQuery, onOpenInMainView, onOpenInSidePane],
  );

  const renderItem = useCallback(
    ({ item }: { item: SubagentsVirtualRow }) => {
      if (item.kind === 'phase') {
        const waveStopping = stoppingWaveKey === item.phase;
        return (
          <div
            data-testid={`subagent-phase-${item.phase.toLowerCase()}`}
            className="group h-7 w-full px-2.5 flex items-center justify-between gap-2 bg-desk/75 border-b border-hairline/70 hover:bg-recessed/70 transition-colors"
          >
            <button
              type="button"
              onClick={() => togglePhase(item.phase, item.expanded)}
              aria-expanded={item.expanded}
              className="flex-1 min-w-0 h-full flex items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent rounded"
            >
              <ChevronRight
                className={cn(
                  'size-3 text-ink-faint shrink-0 transition-transform duration-150',
                  item.expanded && 'rotate-90',
                )}
                aria-hidden="true"
              />
              <SubagentCategoryMascot
                wavePhase={item.phase}
                className="size-3.5 text-ink-muted shrink-0"
                aria-hidden="true"
              />
              <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-secondary truncate">
                {item.phase}
              </span>
            </button>
            <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[10.5px] text-ink-faint">
              {item.waitingCount > 0 && (
                <span className="text-signal-warn">{item.waitingCount} waiting</span>
              )}
              {item.failedCount > 0 && (
                <span className="text-signal-error">{item.failedCount} failed</span>
              )}
              {item.activeCount > 0 && (
                <span className="text-signal-active">{item.activeCount} active</span>
              )}
              <span>{item.totalCount}</span>
              {item.activeCount > 0 && onStopWave && (
                <Button
                  type="button"
                  variant="ghost"
                  size="micro"
                  disabled={stoppingWaveKey !== null}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleStopWave(item.phase);
                  }}
                  title={`Stop ${item.phase} wave`}
                  aria-label={`Stop ${item.phase} wave`}
                  data-testid={`subagent-stop-wave-${item.phase.toLowerCase()}`}
                  className={cn(
                    '[@media(pointer:coarse)]:opacity-100 text-signal-error hover:bg-error-tint',
                    armedStopKey === item.phase
                      ? 'opacity-100 bg-error-tint border border-error-border font-semibold'
                      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
                  )}
                >
                  {waveStopping ? (
                    <Spinner size="xs" />
                  ) : (
                    <Square className="size-2.5 fill-current" aria-hidden="true" />
                  )}
                  <span>{armedStopKey === item.phase ? 'Confirm?' : 'Stop'}</span>
                </Button>
              )}
            </div>
          </div>
        );
      }

      const { entry, hasChildren, expanded } = item;
      const depth = Math.min(entry.depth, Math.min(MAX_SUBAGENT_TREE_DEPTH, 3));
      const isSelected = Boolean(selectedSubagentId && selectedSubagentId === entry.id);
      const isFocused = Boolean(focusedAgentId && focusedAgentId === entry.id && !isSelected);
      const isActive = isSubagentActive(entry.status);
      const isWaiting = entry.status === 'waiting';
      const isStopping = stoppingIds.has(entry.id);
      const tokLabel = formatCompactTokens((entry.inputTokens ?? 0) + (entry.outputTokens ?? 0));
      const costLabel = formatCompactCost(entry.costUsd);
      const statusTone =
        entry.status === 'running'
          ? 'text-signal-active'
          : entry.status === 'waiting'
            ? 'text-signal-warn'
            : entry.status === 'failed'
              ? 'text-signal-error'
              : entry.status === 'completed'
                ? 'text-ink-muted'
                : 'text-ink-faint';

      return (
        <div
          data-testid={`subagent-row-${entry.id}`}
          data-subagent-status={entry.status}
          data-subagent-depth={depth}
          className={cn(
            'group relative min-h-12 py-1.5 px-2.5 flex items-center border-b border-hairline/40 transition-colors',
            isSelected
              ? 'bg-accent-tint/70'
              : isFocused
                ? 'bg-recessed/70'
                : 'bg-surface hover:bg-desk/80',
            isWaiting && 'border-l-2 border-l-signal-warn',
          )}
        >
          {/* Cap tree indent at max 3 levels @ 12px */}
          {depth > 0 && (
            <div className="flex shrink-0 self-stretch" aria-hidden="true">
              {Array.from({ length: depth }).map((_, idx) => (
                <span key={idx} className="w-3 h-full border-l border-hairline/80" />
              ))}
            </div>
          )}

          {hasChildren && (
            <Button
              type="button"
              variant="ghost"
              size="icon-tiny"
              onClick={(e) => {
                e.stopPropagation();
                toggleAgentChildren(entry.id);
              }}
              aria-label={
                expanded
                  ? `Collapse children of ${entry.title}`
                  : `Expand children of ${entry.title}`
              }
              className="mr-1 shrink-0"
            >
              <ChevronRight
                className={cn('size-3 transition-transform duration-150', expanded && 'rotate-90')}
                aria-hidden="true"
              />
            </Button>
          )}

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={(e) => handleRowClick(entry, e)}
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      onOpenInMainView(entry);
                    }
                  }}
                  className="flex-1 min-w-0 flex items-center gap-2 text-left pr-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent rounded-md"
                />
              }
            >
              <SubagentProviderStatusIcon status={entry.status} provider={entry.provider} role={entry.role} wavePhase={entry.wavePhase} title={entry.title} />

              <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5">
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[12.5px] font-medium text-ink truncate">
                      {entry.title}
                    </span>
                    {entry.forkCount > 0 && (
                      <span
                        title={`${entry.forkCount} child subagent${entry.forkCount === 1 ? '' : 's'}`}
                        className="inline-flex items-center gap-0.5 rounded bg-recessed px-1 py-px font-mono tabular-nums text-[9.5px] text-ink-muted shrink-0"
                      >
                        <SwissMetroSplitIcon className="size-2.5" aria-hidden="true" />
                        {entry.forkCount}
                      </span>
                    )}
                    {isWaiting && (
                      <HelpCircle className="size-3 text-signal-warn shrink-0" aria-hidden="true" />
                    )}
                  </div>
                  {/* Status/elapsed badge remains visible even during hover */}
                  <SubagentElapsedLabel
                    status={entry.status}
                    startedAt={entry.startedAt}
                    completedAt={entry.completedAt}
                    className={cn(
                      'shrink-0 font-mono tabular-nums text-[10.5px]',
                      statusTone,
                    )}
                  />
                </div>

                <div className="flex items-center gap-1 text-[11px] text-ink-muted truncate font-mono">
                  <ProviderBrandIcon
                    provider={entry.provider}
                    modelId={entry.modelId}
                    className="size-3 shrink-0 opacity-85"
                    aria-hidden="true"
                  />
                  <span className="truncate">{entry.modelLabel}</span>
                  <span className="mx-0.5 text-ink-faint shrink-0">·</span>
                  <span className="font-sans truncate">{entry.currentActionPreview}</span>
                </div>
              </div>
            </TooltipTrigger>
            <TooltipPopup side="left" className="max-w-xs space-y-1.5 p-2.5 text-[11.5px]">
              <div className="font-medium text-ink break-words">{entry.title}</div>
              <div className="flex items-center justify-between gap-3 font-mono text-[10.5px]">
                <SubagentElapsedLabel
                  status={entry.status}
                  startedAt={entry.startedAt}
                  completedAt={entry.completedAt}
                  className={statusTone}
                />
                <span className="text-ink-muted truncate">{entry.modelLabel}</span>
              </div>
              {(tokLabel || costLabel || (entry.workCount ?? 0) > 0) && (
                <div className="flex items-center gap-2 font-mono text-[10px] text-ink-faint">
                  {entry.workCount ? <span>{entry.workCount} steps</span> : null}
                  {tokLabel ? <span>{tokLabel} tok</span> : null}
                  {costLabel ? <span>{costLabel}</span> : null}
                </div>
              )}
              <div className="text-ink-secondary leading-snug break-words">
                {entry.pendingQuestion || entry.pendingApprovalLabel || entry.currentActionPreview}
              </div>
            </TooltipPopup>
          </Tooltip>

          {/* Inline Respond pill on Waiting rows */}
          {isWaiting && (
            <Button
              type="button"
              variant="outline"
              size="micro"
              onClick={(e) => {
                e.stopPropagation();
                onOpenInSidePane(entry);
              }}
              data-testid={`subagent-respond-${entry.id}`}
              className="ml-1.5 shrink-0 border-warn-border bg-warn-tint text-signal-warn hover:opacity-90"
            >
              {entry.pendingApprovalLabel ? 'Approve' : 'Respond'}
            </Button>
          )}

          {/* Hover/focus-within actions with smooth fade mask that never hides the inline Waiting pill */}
          {!isWaiting && (
            <div
              className={cn(
                'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(pointer:coarse)]:pointer-events-auto [@media(pointer:coarse)]:opacity-100 transition-opacity ml-1 flex items-center gap-0.5 shrink-0 pl-2',
                isSelected
                  ? 'bg-gradient-to-l from-accent-tint/90 via-accent-tint/70 to-transparent'
                  : 'bg-gradient-to-l from-desk/95 via-desk/80 to-transparent',
              )}
            >
              {isActive && onStopSubagent && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={isStopping}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleStop(entry);
                  }}
                  aria-label={`Stop ${entry.title}`}
                  title="Stop subagent"
                  data-testid={`subagent-stop-${entry.id}`}
                  className="text-ink-secondary hover:text-signal-error hover:bg-error-tint"
                >
                  {isStopping ? (
                    <Spinner size="xs" />
                  ) : (
                    <Square className="size-3 fill-current" aria-hidden="true" />
                  )}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenInMainView(entry);
                }}
                aria-label={`Open ${entry.title} in main view`}
                title="Open in main view (Ctrl/Cmd+Click)"
                data-testid={`subagent-open-main-${entry.id}`}
              >
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
      );
    },
    [
      selectedSubagentId,
      focusedAgentId,
      stoppingIds,
      stoppingWaveKey,
      armedStopKey,
      togglePhase,
      toggleAgentChildren,
      handleRowClick,
      onOpenInSidePane,
      onOpenInMainView,
      onStopSubagent,
      onStopWave,
      handleStop,
      handleStopWave,
    ],
  );

  return (
    <div
      data-slot="subagents-panel"
      data-testid="subagents-panel"
      tabIndex={0}
      onKeyDown={handlePanelKeyDown}
      className={cn(
        'flex-1 min-h-0 flex flex-col bg-surface overflow-hidden focus:outline-none',
        className,
      )}
    >
      {/* Dedicated h-8 search bar + stable filter tablist */}
      {entries.length > 0 && (
        <div
          data-slot="subagents-toolbar"
          className="shrink-0 px-2.5 py-2 border-b border-hairline bg-surface space-y-1.5"
        >
          <div className="flex items-center gap-1.5">
            {onOpenParent && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={onOpenParent}
                aria-label="Back to root conversation"
                title="Back to root conversation"
                className="shrink-0"
              >
                <ArrowUpLeft className="size-3.5" aria-hidden="true" />
              </Button>
            )}
            <div className="relative flex-1 min-w-0">
              <Search
                className="size-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <Input
                ref={searchInputRef}
                type="text"
                size="sm"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter subagents (/)"
                aria-label="Filter subagents"
                data-testid="subagents-search-input"
                className="h-8 pl-8 pr-7 text-[12px]"
              />
              {searchQuery && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-tiny"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear filter"
                  className="absolute right-1 top-1/2 -translate-y-1/2"
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              )}
            </div>

            {counts.active > 0 && onStopWave && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={stoppingWaveKey !== null}
                onClick={() => void handleStopWave(undefined)}
                title="Stop all running subagents"
                data-testid="subagents-stop-all"
                className="shrink-0 h-8 border-error-border bg-error-tint/70 text-signal-error hover:bg-error-tint"
              >
                {stoppingWaveKey === '__all__' ? (
                  <Spinner size="xs" />
                ) : (
                  <Square className="size-3 fill-current" aria-hidden="true" />
                )}
                <span>{armedStopKey === '__all__' ? 'Confirm stop?' : 'Stop all'}</span>
              </Button>
            )}
          </div>

          <div
            className="flex items-center gap-0.5"
            role="tablist"
            aria-label="Filter subagents by status"
          >
            {FILTER_TABS.map((tab) => {
              const active = filterTab === tab.id;
              const countVal =
                tab.id === 'all'
                  ? counts.total
                  : tab.id === 'active'
                    ? counts.active
                    : tab.id === 'waiting'
                      ? counts.waiting
                      : counts.failed;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilterTab(tab.id)}
                  data-testid={`subagents-filter-${tab.id}`}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2 h-6 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                    active
                      ? 'bg-accent-tint text-accent'
                      : 'text-ink-muted hover:text-ink hover:bg-desk',
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      'font-mono tabular-nums text-[10px]',
                      countVal === 0
                        ? 'text-ink-faint/70'
                        : tab.id === 'waiting'
                          ? 'text-signal-warn'
                          : tab.id === 'failed'
                            ? 'text-signal-error'
                            : 'text-ink-muted',
                    )}
                  >
                    {countVal}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {entries.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
          <TopologyStarIcon className="size-7 text-ink-faint" aria-hidden="true" />
          <div className="text-[13px] font-medium text-ink">No subagents yet</div>
          <p className="text-[12px] text-ink-muted max-w-xs leading-relaxed">
            Delegated scouts, critics, and synthesis agents will appear here when a research run
            spawns them.
          </p>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
          <Search className="size-5 text-ink-faint" aria-hidden="true" />
          <div className="text-[12.5px] font-medium text-ink">No matching subagents</div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              setFilterTab('all');
              setSearchQuery('');
            }}
          >
            Reset filter
          </Button>
        </div>
      ) : (
        <LegendList<SubagentsVirtualRow>
          data={rows}
          renderItem={renderItem}
          keyExtractor={(item) => item.key}
          getItemType={(item) => item.kind}
          estimatedItemSize={52}
          drawDistance={280}
          recycleItems={false}
          data-testid="subagents-virtual-list"
          className="virtualized-scroller flex-1 min-h-0"
          style={{ overflowAnchor: 'none' }}
        />
      )}

      <footer
        data-slot="subagents-footer"
        data-testid="subagents-footer"
        className="shrink-0 h-8 px-3 border-t border-hairline bg-desk/80 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-ink-muted"
      >
        <span className="truncate">
          {footerText}
          {totalCostLabel ? ` · ${totalCostLabel}` : ''}
        </span>
        {counts.waiting > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="micro"
            onClick={() => setFilterTab('waiting')}
            className="text-signal-warn hover:underline shrink-0"
          >
            Needs input ({counts.waiting})
          </Button>
        )}
      </footer>
    </div>
  );
});
