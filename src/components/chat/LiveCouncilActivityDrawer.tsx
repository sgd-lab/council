import { memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  Brain,
  ChevronDown,
  GitBranch,
  Globe,
  Loader2,
  Search,
} from 'lucide-react';
import type { CouncilMember } from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import { ChessPieceIcon } from '../ChessPieceIcon';
import { formatModelBadge } from './chatHelpers';
import { ElapsedTicker } from './ElapsedTicker';
import type {
  LiveActivityLike,
  MultiPartProgressInfo,
  WaveProgressInfo,
} from './types';

export const MAX_VISIBLE_ROSTER_CHIPS = 12;

export interface SwarmProgressSummary {
  totalAgents: number;
  activeAgents: number;
  completedAgents: number;
  visibleRoster: CouncilMember[];
  hiddenRosterCount: number;
  partProgress: MultiPartProgressInfo | null;
  waveProgress: WaveProgressInfo | null;
  compactLabel: string | null;
  completionPct: number;
}

const PART_PROGRESS_RE = /\bpart\s+(\d+)\s*(?:\/|of)\s*(\d+)\b/i;
const WAVE_PROGRESS_RE = /\bwave\s+(\d+)\s*(?:\/|of)\s*(\d+)\b/i;

function parseRatioFromActivities(
  activities: ReadonlyArray<LiveActivityLike>,
  pattern: RegExp,
): { current: number; total: number } | null {
  for (let i = activities.length - 1; i >= 0; i -= 1) {
    const ev = activities[i];
    const haystack = `${ev.title ?? ''} ${ev.detail ?? ''}`;
    const match = pattern.exec(haystack);
    if (match) {
      const current = Number.parseInt(match[1], 10);
      const total = Number.parseInt(match[2], 10);
      if (Number.isFinite(current) && Number.isFinite(total) && total > 0 && current >= 0) {
        return { current: Math.min(current, total), total };
      }
    }
  }
  return null;
}

export function summarizeSwarmProgress(params: {
  members: ReadonlyArray<CouncilMember>;
  activities: ReadonlyArray<LiveActivityLike>;
  partProgress?: MultiPartProgressInfo | null;
  waveProgress?: WaveProgressInfo | null;
  maxVisibleRoster?: number;
}): SwarmProgressSummary {
  const maxVisible = Math.max(1, params.maxVisibleRoster ?? MAX_VISIBLE_ROSTER_CHIPS);
  const liveRoster = params.members.filter(
    (m) => m.state !== 'killed' && m.role !== 'narrator' && m.role !== 'monitor',
  );
  const totalAgents = liveRoster.length;
  let activeAgents = 0;
  let completedAgents = 0;
  for (const m of liveRoster) {
    if (m.state === 'working') {
      activeAgents += 1;
    } else if (
      m.handoffStatus === 'submitted' ||
      m.handoffStatus === 'integrated' ||
      m.turnCount > 0
    ) {
      completedAgents += 1;
    }
  }

  const prioritized = [...liveRoster].sort((a, b) => {
    const rank = (m: CouncilMember) => {
      if (m.state === 'working') return 0;
      if (m.handoffStatus === 'submitted' || m.handoffStatus === 'integrated') return 1;
      if (m.turnCount > 0) return 2;
      return 3;
    };
    return rank(a) - rank(b);
  });

  const visibleRoster = prioritized.slice(0, maxVisible);
  const hiddenRosterCount = Math.max(0, totalAgents - visibleRoster.length);

  const partProgress =
    params.partProgress && params.partProgress.total > 0
      ? params.partProgress
      : parseRatioFromActivities(params.activities, PART_PROGRESS_RE);

  const parsedWave =
    params.waveProgress && params.waveProgress.total > 0
      ? params.waveProgress
      : parseRatioFromActivities(params.activities, WAVE_PROGRESS_RE);

  const waveProgress =
    parsedWave ??
    (totalAgents > MAX_VISIBLE_ROSTER_CHIPS
      ? {
          total: Math.ceil(totalAgents / 6),
          current: Math.min(
            Math.ceil(totalAgents / 6),
            Math.max(1, Math.ceil((completedAgents + activeAgents) / 6)),
          ),
        }
      : null);

  const segments: string[] = [];
  if (partProgress) {
    segments.push(`Part ${partProgress.current}/${partProgress.total}`);
  }
  if (totalAgents > 0) {
    segments.push(`${totalAgents} ${totalAgents === 1 ? 'agent' : 'agents'}`);
  }
  if (waveProgress) {
    segments.push(`Wave ${waveProgress.current}/${waveProgress.total}`);
  }

  const completionPct =
    totalAgents > 0
      ? Math.min(100, Math.round((completedAgents / totalAgents) * 100))
      : partProgress && partProgress.total > 0
        ? Math.min(100, Math.round((partProgress.current / partProgress.total) * 100))
        : 0;

  return {
    totalAgents,
    activeAgents,
    completedAgents,
    visibleRoster,
    hiddenRosterCount,
    partProgress,
    waveProgress,
    compactLabel: segments.length > 0 ? segments.join(' · ') : null,
    completionPct,
  };
}

export interface LiveCouncilActivityDrawerProps {
  activities: LiveActivityLike[];
  members: CouncilMember[];
  isRunning: boolean;
  elapsedSec?: number;
  activeStartedAt?: string | null;
  sourceCount?: number;
  partProgress?: MultiPartProgressInfo | null;
  waveProgress?: WaveProgressInfo | null;
  onOpenOverview?: () => void;
  onOpenSubAgentChat?: (agentName: string) => void;
}

export const LiveCouncilActivityDrawer = memo(function LiveCouncilActivityDrawer({
  activities,
  members,
  isRunning,
  elapsedSec,
  activeStartedAt,
  sourceCount,
  partProgress,
  waveProgress,
  onOpenOverview,
  onOpenSubAgentChat,
}: LiveCouncilActivityDrawerProps) {
  const [expanded, setExpanded] = useState(isRunning);
  const [expandedThoughtIds, setExpandedThoughtIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (isRunning) setExpanded(true);
  }, [isRunning]);

  const summary = useMemo(
    () =>
      summarizeSwarmProgress({
        members,
        activities,
        partProgress,
        waveProgress,
      }),
    [members, activities, partProgress, waveProgress],
  );

  const activityMetrics = useMemo(() => {
    let runningCount = 0;
    let searchCount = 0;
    let totalDurationMs = 0;
    for (const a of activities) {
      if (a.status === 'running') runningCount += 1;
      if (a.kind === 'search') searchCount += 1;
      totalDurationMs += a.durationMs ?? 0;
    }
    return {
      recent: activities.slice(-12),
      runningCount,
      searchCount,
      totalDurationMs,
    };
  }, [activities]);

  if (activities.length === 0 && summary.totalAgents === 0) return null;

  const { recent, runningCount, searchCount, totalDurationMs } = activityMetrics;
  const workedLabel =
    elapsedSec && elapsedSec > 0
      ? `Worked for ${elapsedSec}s`
      : totalDurationMs > 0
        ? `Worked for ${Math.max(1, Math.round(totalDurationMs / 1000))}s`
        : null;

  return (
    <div data-testid="chat-live-activity-drawer" className="mt-2">
      <div className="flex items-center justify-between gap-2 py-1">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="group inline-flex items-center gap-2 min-w-0 text-left text-[12.5px] text-ink-muted hover:text-ink transition-colors"
        >
          {isRunning || runningCount > 0 ? (
            <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Brain className="w-3.5 h-3.5 text-ink-muted group-hover:text-accent shrink-0 transition-colors" aria-hidden="true" />
          )}
          <span className="font-medium text-ink-secondary group-hover:text-ink truncate">
            {isRunning || runningCount > 0
              ? 'Thinking and looking up sources…'
              : 'Thought and looked up sources'}
          </span>
          {(summary.compactLabel || workedLabel || isRunning || activeStartedAt || (sourceCount && sourceCount > 0) || searchCount > 0) && (
            <span className="font-mono tabular-nums text-[11px] text-ink-faint shrink-0 truncate max-w-[260px]">
              {summary.compactLabel ? summary.compactLabel : ''}
              {summary.compactLabel && (isRunning && activeStartedAt || workedLabel || (sourceCount && sourceCount > 0) || searchCount > 0) ? ' · ' : ''}
              {isRunning && activeStartedAt ? (
                <ElapsedTicker startTime={activeStartedAt} className="font-mono tabular-nums" />
              ) : (
                workedLabel ?? ''
              )}
              {((isRunning && activeStartedAt) || workedLabel) && ((sourceCount && sourceCount > 0) || searchCount > 0) ? ' · ' : ''}
              {sourceCount && sourceCount > 0
                ? `${sourceCount} src`
                : searchCount > 0
                  ? `${searchCount} search`
                  : ''}
            </span>
          )}
          <ChevronDown
            className={`w-3.5 h-3.5 text-ink-faint shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
        </button>

        {onOpenOverview && (
          <button
            type="button"
            onClick={onOpenOverview}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-ink-muted hover:text-accent transition-colors shrink-0"
          >
            <span>Trace</span>
            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springDrawer}
            className="overflow-hidden"
          >
            <div className="ml-1.5 pl-4 py-2 border-l border-hairline space-y-3">
              {(summary.partProgress || summary.waveProgress || summary.totalAgents > MAX_VISIBLE_ROSTER_CHIPS) && (
                <div
                  data-testid="chat-multipart-wave-progress"
                  className="rounded-xl border border-hairline bg-desk/70 px-3 py-2 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                    <div className="flex flex-wrap items-center gap-1.5 text-ink">
                      {summary.partProgress && (
                        <span className="px-1.5 py-0.5 rounded bg-paper border border-hairline text-accent font-medium">
                          Part {summary.partProgress.current}/{summary.partProgress.total}
                        </span>
                      )}
                      {summary.totalAgents > 0 && (
                        <span className="text-ink-secondary">
                          {summary.totalAgents} {summary.totalAgents === 1 ? 'agent' : 'agents'}
                        </span>
                      )}
                      {summary.waveProgress && (
                        <span className="text-ink-muted">
                          · Wave {summary.waveProgress.current}/{summary.waveProgress.total}
                        </span>
                      )}
                    </div>
                    <span className="text-ink-muted">
                      {summary.activeAgents > 0 ? `${summary.activeAgents} active · ` : ''}
                      {summary.completedAgents}/{summary.totalAgents} done
                    </span>
                  </div>
                  <div className="h-1 w-full rounded-full bg-paper overflow-hidden">
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-300"
                      style={{ width: `${Math.max(isRunning ? 8 : 0, summary.completionPct)}%` }}
                    />
                  </div>
                </div>
              )}

              {summary.visibleRoster.length > 0 && (
                <div
                  data-testid="chat-subagent-roster-strip"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {summary.visibleRoster.map((m) => {
                    const isWorking = m.state === 'working';
                    const dotClass = isWorking
                      ? 'bg-signal-active'
                      : m.handoffStatus === 'submitted' ||
                          m.handoffStatus === 'integrated' ||
                          m.turnCount > 0
                        ? 'bg-signal-done'
                        : 'bg-ink-faint';
                    return (
                      <button
                        key={m.name}
                        type="button"
                        onClick={() => onOpenSubAgentChat?.(m.name)}
                        data-testid={`chat-subagent-chip-${m.name}`}
                        title={`Open ${m.name} chat (${m.model})`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-desk/70 hover:bg-desk hover:border-hairline-strong px-2.5 py-0.5 text-[11px] transition-colors max-w-full"
                      >
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
                        <ChessPieceIcon piece={m.chessPiece} className="w-3 h-3 text-ink-secondary shrink-0" />
                        <span className="font-mono font-medium text-ink shrink-0">{m.name}</span>
                        <span className="font-mono text-[10px] text-ink-muted truncate max-w-[125px]">
                          {formatModelBadge(m.model)}
                        </span>
                      </button>
                    );
                  })}
                  {summary.hiddenRosterCount > 0 && (
                    <button
                      type="button"
                      onClick={onOpenOverview}
                      data-testid="chat-subagent-roster-overflow"
                      title={`View all ${summary.totalAgents} scheduled sub-agents in Trace`}
                      className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper hover:bg-desk px-2.5 py-0.5 font-mono text-[10.5px] text-ink-secondary hover:text-accent transition-colors"
                    >
                      <span>+{summary.hiddenRosterCount} more</span>
                      {onOpenOverview && <ArrowUpRight className="w-3 h-3" aria-hidden="true" />}
                    </button>
                  )}
                </div>
              )}

              {recent.length > 0 && (
                <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                  {recent.map((ev) => {
                    const isThoughtOpen = Boolean(expandedThoughtIds[ev.id]);
                    const durSec =
                      typeof ev.durationMs === 'number' && ev.durationMs > 0
                        ? `${(ev.durationMs / 1000).toFixed(1)}s`
                        : null;

                    return (
                      <div key={ev.id} className="space-y-1 text-[12px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {ev.status === 'running' ? (
                              <Loader2
                                className="w-3 h-3 animate-spin text-signal-active shrink-0"
                                aria-hidden="true"
                              />
                            ) : ev.kind === 'search' ? (
                              <Search className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
                            ) : ev.kind === 'thinking' ? (
                              <Brain className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
                            ) : (
                              <GitBranch className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenSubAgentChat?.(ev.agentName)}
                              className="font-mono text-[11px] font-medium text-ink hover:text-accent hover:underline truncate"
                            >
                              {ev.agentName}
                            </button>
                            {ev.targetAgent && (
                              <button
                                type="button"
                                onClick={() => onOpenSubAgentChat?.(ev.targetAgent!)}
                                className="font-mono text-[11px] text-ink-muted hover:text-accent hover:underline truncate"
                              >
                                → {ev.targetAgent}
                              </button>
                            )}
                            <span className="text-ink-secondary truncate">{ev.title}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {ev.model && (
                              <span
                                data-testid="activity-model-badge"
                                title={ev.model}
                                className="font-mono text-[10px] text-ink-faint max-w-[140px] truncate"
                              >
                                {formatModelBadge(ev.model)}
                              </span>
                            )}
                            <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0">
                              {ev.status === 'running' ? 'live' : durSec ?? ev.kind.replace('_', ' ')}
                            </span>
                          </div>
                        </div>

                        {ev.searchQuery && (
                          <div className="flex flex-wrap items-center gap-1.5 pl-4">
                            <span className="inline-flex items-center gap-1 rounded-full bg-desk px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary">
                              <Search className="w-2.5 h-2.5 text-ink-faint" aria-hidden="true" />
                              {ev.searchQuery}
                            </span>
                            {ev.provider && (
                              <span className="font-mono text-[10px] text-ink-faint">
                                via {ev.provider}
                              </span>
                            )}
                          </div>
                        )}

                        {ev.sources && ev.sources.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pl-4">
                            {ev.sources.slice(0, 4).map((src, idx) => (
                              <a
                                key={`${ev.id}-src-${idx}`}
                                href={src.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-full bg-desk px-2 py-0.5 font-mono text-[10px] text-ink-secondary hover:text-accent transition-colors max-w-[175px] truncate"
                              >
                                <Globe className="w-2.5 h-2.5 shrink-0 text-ink-faint" aria-hidden="true" />
                                <span className="truncate">{src.domain}</span>
                              </a>
                            ))}
                          </div>
                        )}

                        {ev.thoughtText && (
                          <div className="pl-4">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedThoughtIds((prev) => ({
                                  ...prev,
                                  [ev.id]: !prev[ev.id],
                                }))
                              }
                              className="font-mono text-[10.5px] text-accent hover:underline"
                            >
                              {isThoughtOpen
                                ? 'Hide reasoning'
                                : durSec
                                  ? `Reasoning (${durSec})`
                                  : 'Show reasoning'}
                            </button>
                            {isThoughtOpen && (
                              <p className="mt-1 pl-2.5 border-l-2 border-hairline text-[11.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                                {ev.thoughtText}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
