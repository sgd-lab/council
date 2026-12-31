/**
 * SubagentsPanel: calm, high-craft virtualized specialist directory.
 *  - Clean editorial header with honest live/completed summary, search (`/`), and quiet status filter strip
 *  - Natural title-case phase section dividers (`Scouts`, `Critique`, `Synthesis`) with hairline rules
 *  - Unobstructed `SubagentMascotBadge` icons (zero dots/checkmarks stamped over icon art)
 *  - Normalized model names (`GPT-6.1 Sol`, `Gemini 4 Hydrogen`) + truthful live activity / outcome previews
 *  - Nested subagents capped at depth 3 @ 12px indent with subtle tree rails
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
  FileSearch,
  Globe,
  HelpCircle,
  PenLine,
  Search,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import {
  ProviderBrandIcon,
  ReasoningHeadCircuitIcon,
  SubagentMascotBadge,
  SwissMetroSplitIcon,
  TopologyStarIcon,
  resolveSubagentCategory,
} from '../icons';
import { cn } from '../../lib/utils';
import { Button, Input, Spinner, Tooltip, TooltipPopup, TooltipTrigger } from '../ui';
import {
  buildSubagentsVirtualRows,
  cleanSubagentActionPreview,
  filterSubagentEntries,
  formatCompactCost,
  formatCompactTokens,
  formatDisplayModelName,
  formatSubagentElapsed,
  getProviderBrandMeta,
  inferSubagentActivityKind,
  isSubagentActive,
  MAX_SUBAGENT_TREE_DEPTH,
  type SubagentActivityKind,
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

function formatPhaseDisplayLabel(phase: string): string {
  const low = phase.trim().toLowerCase();
  if (low === 'scout') return 'Scouts';
  if (low === 'critique') return 'Critique';
  if (low === 'synthesis') return 'Synthesis';
  return phase.charAt(0).toUpperCase() + phase.slice(1);
}

function LiveActivityCueIcon({ kind }: { kind: SubagentActivityKind }) {
  switch (kind) {
    case 'thinking':
      return <ReasoningHeadCircuitIcon className="size-3 text-signal-active shrink-0" aria-hidden="true" />;
    case 'reading':
      return <FileSearch className="size-3 text-signal-active shrink-0" aria-hidden="true" />;
    case 'searching':
      return <Globe className="size-3 text-signal-active shrink-0" aria-hidden="true" />;
    case 'writing':
      return <PenLine className="size-3 text-signal-active shrink-0" aria-hidden="true" />;
    case 'tool':
      return <Wrench className="size-3 text-signal-active shrink-0" aria-hidden="true" />;
    case 'waiting':
      return <HelpCircle className="size-3 text-signal-warn shrink-0" aria-hidden="true" />;
    default:
      return null;
  }
}

/**
 * Isolated 1 Hz elapsed ticker leaf so SubagentsPanel & LegendList rows never
 * re-render every second on a parent timer tick.
 */
const SubagentElapsedLabel = memo(function SubagentElapsedLabel({
  status,
  startedAt,
  completedAt,
  compact = false,
  className,
}: {
  status: SubagentEntry['status'];
  startedAt: string | null;
  completedAt: string | null;
  compact?: boolean;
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

  const raw = formatSubagentElapsed(
    { status, startedAt, completedAt },
    isLive ? nowMs : undefined,
  );
  // In compact row right-edge status, strip redundant "Working · " when a Spinner is already beside it
  const text = compact && status === 'running' ? raw.replace(/^Working\s*·\s*/i, '') : raw;

  return <span className={className}>{text}</span>;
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
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const counts = useMemo(() => {
    let active = 0;
    let done = 0;
    let waiting = 0;
    let failed = 0;
    let totalCost = 0;
    for (const e of entries) {
      if (isSubagentActive(e.status)) active += 1;
      if (e.status === 'completed') done += 1;
      if (e.status === 'waiting') waiting += 1;
      if (e.status === 'failed') failed += 1;
      if (typeof e.costUsd === 'number' && Number.isFinite(e.costUsd)) totalCost += e.costUsd;
    }
    return { total: entries.length, active, done, waiting, failed, totalCost };
  }, [entries]);

  const filteredEntries = useMemo(
    () => filterSubagentEntries(entries, filterTab, searchQuery),
    [entries, filterTab, searchQuery],
  );

  // When nothing is active and user hasn't manually toggled a phase, open phases cleanly so the list is immediately inspectable
  const effectivePhaseManualExpanded = useMemo(() => {
    const forced: Record<string, boolean> = { ...phaseManualExpanded };
    const shouldForceExpand =
      filterTab !== 'all' || Boolean(searchQuery.trim()) || counts.active === 0;
    if (shouldForceExpand) {
      for (const e of filteredEntries) {
        if (forced[e.wavePhase] === undefined) forced[e.wavePhase] = true;
      }
    }
    return forced;
  }, [filterTab, searchQuery, counts.active, phaseManualExpanded, filteredEntries]);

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

  const totalCostLabel = useMemo(() => formatCompactCost(counts.totalCost), [counts.totalCost]);

  const headerSummaryText = useMemo(() => {
    if (counts.total === 0) return 'No specialists';
    if (counts.active > 0) {
      return `${counts.active} working · ${counts.done} done`;
    }
    if (counts.failed > 0) {
      return `${counts.done} completed · ${counts.failed} failed`;
    }
    if (counts.done === counts.total) {
      return `${counts.total} completed`;
    }
    return `${counts.total} specialist${counts.total === 1 ? '' : 's'}`;
  }, [counts]);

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
      setStoppingWaveKey(key);
      try {
        await onStopWave(wavePhase);
      } finally {
        setStoppingWaveKey(null);
      }
    },
    [onStopWave, stoppingWaveKey],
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
        const phaseLabel = formatPhaseDisplayLabel(item.phase);
        return (
          <div
            data-testid={`subagent-phase-${item.phase.toLowerCase()}`}
            className="group pt-3 pb-1.5 px-3.5 flex items-center gap-2 select-none"
          >
            <button
              type="button"
              onClick={() => togglePhase(item.phase, item.expanded)}
              aria-expanded={item.expanded}
              className="inline-flex items-center gap-1.5 text-left rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronRight
                className={cn(
                  'size-3 text-ink-faint shrink-0 transition-transform duration-150',
                  item.expanded && 'rotate-90',
                )}
                aria-hidden="true"
              />
              <span className="text-[11.5px] font-semibold tracking-[-0.01em] text-ink-secondary group-hover:text-ink transition-colors">
                {phaseLabel}
              </span>
            </button>

            <span className="h-px flex-1 bg-hairline/65" aria-hidden="true" />

            <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[10.5px] text-ink-faint">
              {item.waitingCount > 0 && (
                <span className="text-signal-warn font-medium">{item.waitingCount} waiting</span>
              )}
              {item.failedCount > 0 && (
                <span className="text-signal-error font-medium">{item.failedCount} failed</span>
              )}
              {item.activeCount > 0 && (
                <span className="inline-flex items-center gap-1 text-signal-active font-medium">
                  <Spinner size="xs" className="size-2.5 text-signal-active" />
                  <span>{item.activeCount} live</span>
                </span>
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
                  title={`Stop ${phaseLabel}`}
                  aria-label={`Stop ${phaseLabel}`}
                  data-testid={`subagent-stop-wave-${item.phase.toLowerCase()}`}
                  className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100 text-signal-error hover:bg-error-tint"
                >
                  {waveStopping ? (
                    <Spinner size="xs" />
                  ) : (
                    <Square className="size-2.5 fill-current" aria-hidden="true" />
                  )}
                  <span>Stop</span>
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
      const isRunning = entry.status === 'running';
      const isWaiting = entry.status === 'waiting';
      const isFailed = entry.status === 'failed';
      const isCompleted = entry.status === 'completed';
      const isStopping = stoppingIds.has(entry.id);

      const category = resolveSubagentCategory(entry.role, entry.wavePhase, entry.title);
      const brand = getProviderBrandMeta(entry.provider, entry.modelId);
      const displayModel = formatDisplayModelName(entry.modelId, entry.modelLabel);
      const cleanedPreview = cleanSubagentActionPreview(entry.currentActionPreview, entry.status);
      const activityKind =
        entry.activityKind ?? inferSubagentActivityKind(entry.currentActionPreview, entry.status);
      const tokLabel = formatCompactTokens((entry.inputTokens ?? 0) + (entry.outputTokens ?? 0));
      const costLabel = formatCompactCost(entry.costUsd);

      return (
        <div
          data-testid={`subagent-row-${entry.id}`}
          data-subagent-status={entry.status}
          data-subagent-depth={depth}
          className="px-2 py-0.5"
        >
          <div
            className={cn(
              'group relative flex items-center rounded-xl px-2.5 py-2 transition-colors',
              isSelected
                ? 'bg-accent-tint/70 ring-1 ring-accent/25'
                : isWaiting
                  ? 'bg-warn-tint/45 ring-1 ring-warn-border/65 hover:bg-warn-tint/65'
                  : isFocused
                    ? 'bg-recessed/75'
                    : 'hover:bg-desk/85',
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
                    className="flex-1 min-w-0 flex items-center gap-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
                  />
                }
              >
                {/* Clean, unobstructed 28px geometric specialist emblem */}
                <SubagentMascotBadge
                  category={category}
                  size="md"
                  tooltipTitle={`${formatPhaseDisplayLabel(entry.wavePhase)} · ${brand.label}`}
                />

                <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={cn(
                          'text-[13px] font-medium leading-snug truncate',
                          isSelected ? 'text-ink' : 'text-ink group-hover:text-ink',
                        )}
                      >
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
                    </div>

                    {/* Right-aligned truthful status & elapsed timer */}
                    {!isWaiting && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isRunning ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-signal-active font-medium">
                            <Spinner size="xs" className="size-3 text-signal-active" />
                            <SubagentElapsedLabel
                              status={entry.status}
                              startedAt={entry.startedAt}
                              completedAt={entry.completedAt}
                              compact
                            />
                          </span>
                        ) : isFailed ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-signal-error">
                            <CircleX className="size-3 shrink-0" aria-hidden="true" />
                            <span>Failed</span>
                          </span>
                        ) : isCompleted ? (
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[11px] text-ink-faint">
                            <SubagentElapsedLabel
                              status={entry.status}
                              startedAt={entry.startedAt}
                              completedAt={entry.completedAt}
                            />
                            <Check className="size-3 text-signal-done/80 shrink-0" aria-hidden="true" />
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[11px] text-ink-faint">
                            <CircleDashed className="size-3 shrink-0" aria-hidden="true" />
                            <SubagentElapsedLabel
                              status={entry.status}
                              startedAt={entry.startedAt}
                              completedAt={entry.completedAt}
                            />
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Line 2: Clean normalized model + truthful live action or crisp outcome */}
                  <div className="flex items-center gap-1.5 text-[11.5px] text-ink-muted min-w-0">
                    <span className="inline-flex items-center gap-1 shrink-0 text-ink-secondary/90">
                      <ProviderBrandIcon
                        provider={entry.provider}
                        modelId={entry.modelId}
                        className="size-3 shrink-0 opacity-85"
                        aria-hidden="true"
                      />
                      <span className="truncate max-w-[140px]">{displayModel}</span>
                    </span>

                    {cleanedPreview && (
                      <>
                        <span className="text-ink-faint/70 shrink-0" aria-hidden="true">
                          ·
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 min-w-0 truncate',
                            isRunning
                              ? 'text-signal-active font-medium'
                              : isWaiting
                                ? 'text-signal-warn font-medium'
                                : isFailed
                                  ? 'text-signal-error'
                                  : 'text-ink-muted',
                          )}
                        >
                          {isRunning && <LiveActivityCueIcon kind={activityKind} />}
                          <span className="truncate">{cleanedPreview}</span>
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </TooltipTrigger>

              <TooltipPopup side="left" className="max-w-xs space-y-1.5 p-2.5 text-[11.5px]">
                <div className="font-medium text-ink break-words">{entry.title}</div>
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="text-ink-secondary">{displayModel}</span>
                  <SubagentElapsedLabel
                    status={entry.status}
                    startedAt={entry.startedAt}
                    completedAt={entry.completedAt}
                    className={cn(
                      'font-mono tabular-nums',
                      isRunning
                        ? 'text-signal-active'
                        : isWaiting
                          ? 'text-signal-warn'
                          : isFailed
                            ? 'text-signal-error'
                            : 'text-ink-muted',
                    )}
                  />
                </div>
                {(tokLabel || costLabel || (entry.workCount ?? 0) > 0) && (
                  <div className="flex items-center gap-2 font-mono text-[10.5px] text-ink-faint">
                    {entry.workCount ? <span>{entry.workCount} steps</span> : null}
                    {tokLabel ? <span>{tokLabel} tok</span> : null}
                    {costLabel ? <span>{costLabel}</span> : null}
                  </div>
                )}
                {(entry.pendingQuestion || entry.pendingApprovalLabel || cleanedPreview) && (
                  <div className="text-ink-secondary leading-snug break-words">
                    {entry.pendingQuestion || entry.pendingApprovalLabel || cleanedPreview}
                  </div>
                )}
              </TooltipPopup>
            </Tooltip>

            {/* Inline Respond action on Waiting rows */}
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
                className="ml-2 shrink-0 border-warn-border bg-warn-tint text-signal-warn hover:opacity-90"
              >
                {entry.pendingApprovalLabel ? 'Approve' : 'Respond'}
              </Button>
            )}

            {/* Hover/focus quick actions (open full-width or stop) */}
            {!isWaiting && (
              <div className="opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:pointer-events-auto transition-opacity ml-1 flex items-center gap-0.5 shrink-0">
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
                  title="Open full-width (Ctrl/Cmd+Click)"
                  data-testid={`subagent-open-main-${entry.id}`}
                >
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
        </div>
      );
    },
    [
      selectedSubagentId,
      focusedAgentId,
      stoppingIds,
      stoppingWaveKey,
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
      {/* Clean editorial header + search + quiet status filters */}
      {entries.length > 0 && (
        <div
          data-slot="subagents-toolbar"
          className="shrink-0 px-3.5 pt-3 pb-2.5 border-b border-hairline/80 bg-surface space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {onOpenParent && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={onOpenParent}
                  aria-label="Back to root conversation"
                  title="Back to root conversation"
                  className="shrink-0 -ml-1"
                >
                  <ArrowUpLeft className="size-3.5" aria-hidden="true" />
                </Button>
              )}
              <h2 className="text-[13.5px] font-semibold tracking-[-0.015em] text-ink truncate">
                Subagents
              </h2>
              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-muted truncate">
                {counts.active > 0 && (
                  <Spinner size="xs" className="size-3 text-signal-active shrink-0" />
                )}
                <span>{headerSummaryText}</span>
                {totalCostLabel && (
                  <span className="font-mono tabular-nums text-[11px] text-ink-faint">
                    · {totalCostLabel}
                  </span>
                )}
              </span>
            </div>

            {counts.active > 0 && onStopWave && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={stoppingWaveKey !== null}
                onClick={() => void handleStopWave(undefined)}
                title="Stop all running subagents"
                data-testid="subagents-stop-all"
                className="shrink-0 border-error-border bg-error-tint/70 text-signal-error hover:bg-error-tint"
              >
                {stoppingWaveKey === '__all__' ? (
                  <Spinner size="xs" />
                ) : (
                  <Square className="size-2.5 fill-current" aria-hidden="true" />
                )}
                <span>Stop all</span>
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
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
                placeholder="Filter specialists…"
                aria-label="Filter subagents"
                data-testid="subagents-search-input"
                className="h-8 pl-8 pr-7 text-[12px] bg-desk/55 border-hairline/80 rounded-lg"
              />
              {searchQuery ? (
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
              ) : (
                <kbd
                  aria-hidden="true"
                  className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-mono text-[10px] text-ink-faint/70"
                >
                  /
                </kbd>
              )}
            </div>
          </div>

          <div
            className="flex items-center gap-1"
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
              const showCount = tab.id === 'all' || countVal > 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilterTab(tab.id)}
                  data-testid={`subagents-filter-${tab.id}`}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-2 h-6 text-[11.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    active
                      ? 'bg-recessed text-ink font-medium'
                      : countVal === 0 && tab.id !== 'all'
                        ? 'text-ink-faint hover:text-ink-muted hover:bg-desk/60'
                        : 'text-ink-muted hover:text-ink hover:bg-desk/70',
                  )}
                >
                  <span>{tab.label}</span>
                  {showCount && (
                    <span
                      className={cn(
                        'font-mono tabular-nums text-[10.5px]',
                        tab.id === 'waiting'
                          ? 'text-signal-warn'
                          : tab.id === 'failed'
                            ? 'text-signal-error'
                            : tab.id === 'active'
                              ? 'text-signal-active'
                              : active
                                ? 'text-ink-secondary'
                                : 'text-ink-faint',
                      )}
                    >
                      {countVal}
                    </span>
                  )}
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
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2.5">
          <Search className="size-5 text-ink-faint" aria-hidden="true" />
          <div className="text-[12.5px] font-medium text-ink">No matching specialists</div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              setFilterTab('all');
              setSearchQuery('');
            }}
          >
            Show all
          </Button>
        </div>
      ) : (
        <LegendList<SubagentsVirtualRow>
          data={rows}
          renderItem={renderItem}
          keyExtractor={(item) => item.key}
          getItemType={(item) => item.kind}
          estimatedItemSize={64}
          drawDistance={320}
          recycleItems={false}
          data-testid="subagents-virtual-list"
          className="virtualized-scroller flex-1 min-h-0 py-1"
          style={{ overflowAnchor: 'none' }}
        />
      )}

      {counts.waiting > 0 && (
        <footer
          data-slot="subagents-footer"
          data-testid="subagents-footer"
          className="shrink-0 h-9 px-3.5 border-t border-warn-border/60 bg-warn-tint/50 flex items-center justify-between gap-2 text-[11.5px]"
        >
          <span className="inline-flex items-center gap-1.5 text-signal-warn font-medium truncate">
            <HelpCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {counts.waiting} specialist{counts.waiting === 1 ? '' : 's'} waiting for your response
            </span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="micro"
            onClick={() => setFilterTab('waiting')}
            className="border-warn-border bg-surface text-signal-warn hover:opacity-90 shrink-0"
          >
            Review
          </Button>
        </footer>
      )}
    </div>
  );
});
