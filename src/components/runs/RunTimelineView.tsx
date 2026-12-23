import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  History,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Zap,
} from 'lucide-react';
import { CustomSelect } from '../CustomSelect';
import type {
  RerunnableStage,
  RunStepTraceRecord,
  RunSummaryRecord,
  RunTimelineResponse,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';

export interface RunTimelineViewProps {
  councilId: string;
  onSessionUpdated?: () => Promise<void> | void;
}

const PIPELINE_STAGE_ORDER: ReadonlyArray<{ id: RerunnableStage; label: string }> = [
  { id: 'planning', label: 'Planning' },
  { id: 'scout', label: 'Scout' },
  { id: 'critique_matrix', label: 'Critique & Matrix' },
  { id: 'synthesis', label: 'Synthesis' },
  { id: 'audit', label: 'Audit' },
];

const STAGE_LABEL_BY_ID: Record<string, string> = {
  planning: 'Planning',
  scout: 'Scout',
  critique_matrix: 'Critique & Matrix',
  synthesis: 'Synthesis',
  audit: 'Audit',
  storm: 'STORM',
};

function formatUsd(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms >= 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms >= 1_000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function runStatusBadge(status: string): string {
  switch (status) {
    case 'completed':
      return 'bg-done-tint text-signal-done border-done-border';
    case 'running':
    case 'queued':
      return 'bg-accent-tint text-accent border-hairline-strong';
    case 'paused':
    case 'interrupted':
    case 'cancelled':
      return 'bg-warn-tint text-signal-warn border-warn-border';
    case 'failed':
      return 'bg-error-tint text-signal-error border-error-border';
    default:
      return 'bg-recessed text-ink-muted border-hairline';
  }
}

function stepStatusBadge(status: RunStepTraceRecord['status']): string {
  switch (status) {
    case 'ok':
      return 'bg-done-tint text-signal-done border-done-border';
    case 'cached':
      return 'bg-accent-tint text-accent border-hairline-strong';
    case 'aborted':
      return 'bg-warn-tint text-signal-warn border-warn-border';
    case 'error':
    default:
      return 'bg-error-tint text-signal-error border-error-border';
  }
}

export const RunTimelineView = memo(function RunTimelineView({
  councilId,
  onSessionUpdated,
}: RunTimelineViewProps) {
  const [runs, setRuns] = useState<RunSummaryRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<RunTimelineResponse | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'resume' | 'cancel' | 'replay' | 'rerun' | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Set<string>>(() => new Set());
  const [rerunStage, setRerunStage] = useState<RerunnableStage>('scout');
  const [showReplayPreview, setShowReplayPreview] = useState(false);
  const runsReqIdRef = useRef(0);
  const timelineReqIdRef = useRef(0);
  const activeCouncilIdRef = useRef(councilId);
  activeCouncilIdRef.current = councilId;

  const loadRuns = useCallback(
    async (preferRunId?: string) => {
      const reqId = ++runsReqIdRef.current;
      const targetCouncilId = councilId;
      setLoadingRuns(true);
      setError(null);
      try {
        const res = await councilClient.listCouncilRuns(targetCouncilId, { limit: 60 });
        if (runsReqIdRef.current !== reqId || activeCouncilIdRef.current !== targetCouncilId) return;
        setRuns(res.runs);
        setSelectedRunId((prev) => {
          if (preferRunId && res.runs.some((r) => r.runId === preferRunId)) return preferRunId;
          if (prev && res.runs.some((r) => r.runId === prev)) return prev;
          return res.runs[0]?.runId ?? null;
        });
      } catch (err) {
        if (runsReqIdRef.current !== reqId || activeCouncilIdRef.current !== targetCouncilId) return;
        setError(err instanceof Error ? err.message : 'Unable to load research runs.');
      } finally {
        if (runsReqIdRef.current === reqId) {
          setLoadingRuns(false);
        }
      }
    },
    [councilId],
  );

  const loadTimeline = useCallback(
    async (runId: string) => {
      const reqId = ++timelineReqIdRef.current;
      const targetCouncilId = councilId;
      setLoadingTimeline(true);
      setTimelineError(null);
      try {
        const res = await councilClient.getCouncilRunTimeline(targetCouncilId, runId);
        if (timelineReqIdRef.current !== reqId || activeCouncilIdRef.current !== targetCouncilId) return;
        setTimeline(res);
        setRerunStage((prev) => {
          const valid = res.replayableStages ?? [];
          if (valid.includes(prev)) return prev;
          return (valid[0] as RerunnableStage) || 'planning';
        });
      } catch (err) {
        if (timelineReqIdRef.current !== reqId || activeCouncilIdRef.current !== targetCouncilId) return;
        setTimelineError(err instanceof Error ? err.message : 'Unable to load run timeline.');
        setTimeline(null);
      } finally {
        if (timelineReqIdRef.current === reqId) {
          setLoadingTimeline(false);
        }
      }
    },
    [councilId],
  );

  useEffect(() => {
    setSelectedRunId(null);
    setTimeline(null);
    setExpandedSteps(new Set());
    void loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    if (!selectedRunId) {
      setTimeline(null);
      return;
    }
    void loadTimeline(selectedRunId);
  }, [selectedRunId, loadTimeline]);

  const selectedRun = useMemo(
    () => runs.find((r) => r.runId === selectedRunId) ?? null,
    [runs, selectedRunId],
  );

  const toggleStep = (stepId: string) => {
    setExpandedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  };

  const handleAction = async (
    action: 'resume' | 'cancel' | 'replay' | 'rerun',
  ) => {
    if (!selectedRunId) return;
    const targetCouncilId = councilId;
    setBusyAction(action);
    setBanner(null);
    try {
      if (action === 'resume') {
        const res = await councilClient.resumeRun(targetCouncilId, selectedRunId);
        if (activeCouncilIdRef.current !== targetCouncilId) return;
        setBanner({ kind: 'ok', text: `Resumed run ${res.runId}.` });
        await loadRuns(res.runId);
        await loadTimeline(res.runId);
      } else if (action === 'cancel') {
        const res = await councilClient.cancelCouncilRun(targetCouncilId, selectedRunId);
        if (activeCouncilIdRef.current !== targetCouncilId) return;
        setBanner({ kind: 'ok', text: `Run ${res.runId} marked ${res.status}.` });
        await loadRuns(res.runId);
        await loadTimeline(res.runId);
      } else if (action === 'replay') {
        const res = await councilClient.replayCouncilRun(targetCouncilId, selectedRunId);
        if (activeCouncilIdRef.current !== targetCouncilId) return;
        setBanner({
          kind: 'ok',
          text: `Started replay run ${res.runId} (from ${res.replayedFromRunId}).`,
        });
        await loadRuns(res.runId);
        if (activeCouncilIdRef.current === targetCouncilId) setSelectedRunId(res.runId);
      } else {
        const res = await councilClient.rerunCouncilRunFromStage(
          targetCouncilId,
          selectedRunId,
          rerunStage,
        );
        if (activeCouncilIdRef.current !== targetCouncilId) return;
        setBanner({
          kind: 'ok',
          text: `Forked run ${res.runId} from stage "${STAGE_LABEL_BY_ID[res.stage] ?? res.stage}".`,
        });
        await loadRuns(res.runId);
        if (activeCouncilIdRef.current === targetCouncilId) setSelectedRunId(res.runId);
      }
      if (activeCouncilIdRef.current === targetCouncilId) {
        await onSessionUpdated?.();
      }
    } catch (err) {
      if (activeCouncilIdRef.current !== targetCouncilId) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : `Action "${action}" failed.`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  if (loadingRuns && runs.length === 0) {
    return (
      <div
        data-testid="run-timeline-loading"
        className="flex-1 min-h-0 overflow-y-auto bg-desk p-5 space-y-4"
      >
        <div className="h-10 rounded-xl border border-hairline bg-recessed/70" />
        <div className="grid grid-cols-1 lg:grid-cols-[290px_1fr] gap-4">
          <div className="h-64 rounded-2xl border border-hairline bg-recessed/60" />
          <div className="space-y-3">
            <div className="h-24 rounded-2xl border border-hairline bg-recessed/60" />
            <div className="h-16 rounded-xl border border-hairline bg-recessed/50" />
            <div className="h-16 rounded-xl border border-hairline bg-recessed/50" />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        data-testid="run-timeline-error"
        className="flex-1 min-h-0 flex items-center justify-center bg-desk p-6"
      >
        <div className="max-w-md w-full rounded-2xl border border-error-border bg-error-tint p-5 space-y-3">
          <div className="flex items-start gap-2.5 text-signal-error">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <div className="text-[13.5px] font-semibold">Unable to load run timeline</div>
              <p className="text-[12.5px] text-ink-secondary">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadRuns()}
            className="btn-subtle h-8 px-3 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    );
  }

  if (runs.length === 0) {
    return (
      <div
        data-testid="run-timeline-empty"
        className="flex-1 min-h-0 flex items-center justify-center bg-desk p-6"
      >
        <div className="max-w-md w-full rounded-2xl border border-hairline bg-paper p-6 text-center space-y-3 shadow-[var(--shadow-paper)]">
          <History className="w-7 h-7 text-ink-muted mx-auto" aria-hidden="true" />
          <div className="text-[14px] font-semibold text-ink">No recorded research runs yet</div>
          <p className="text-[12.5px] text-ink-muted leading-relaxed">
            Run a deep research pipeline or STORM peer-review roundtable to inspect stage checkpoints, redacted LLM step traces, token spend, retries, and replay controls.
          </p>
          <button
            type="button"
            onClick={() => void loadRuns()}
            className="btn-subtle h-8 px-3 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh Runs</span>
          </button>
        </div>
      </div>
    );
  }

  const cp = timeline?.checkpoint ?? selectedRun;
  const completedSet = new Set(cp?.completedStages ?? []);
  const canResume = Boolean(
    cp &&
      !timeline?.isActive &&
      (cp.status === 'interrupted' ||
        cp.status === 'paused' ||
        cp.status === 'failed' ||
        cp.status === 'cancelled'),
  );
  const canCancel = Boolean(
    cp && (timeline?.isActive || cp.status === 'running' || cp.status === 'queued'),
  );
  const parentReplayId =
    typeof cp?.checkpoint?.replayedFromRunId === 'string'
      ? cp.checkpoint.replayedFromRunId
      : null;
  const parentRerunId =
    typeof cp?.checkpoint?.rerunFromRunId === 'string'
      ? cp.checkpoint.rerunFromRunId
      : null;
  const parentRerunStage =
    typeof cp?.checkpoint?.rerunFromStage === 'string'
      ? cp.checkpoint.rerunFromStage
      : null;

  return (
    <div
      data-testid="run-timeline-view"
      className="flex-1 min-h-0 flex flex-col bg-desk overflow-hidden"
    >
      {/* Inline mutation notice */}
      <AnimatePresence initial={false}>
        {banner && (
          <motion.div
            key="timeline-banner"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={COUNCIL_MOTION.springSnappy}
            role="status"
            aria-live="polite"
            className={`shrink-0 px-4 py-2 border-b text-[12px] flex items-center justify-between gap-2 ${
              banner.kind === 'ok'
                ? 'bg-done-tint border-done-border text-signal-done'
                : 'bg-error-tint border-error-border text-signal-error'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {banner.kind === 'ok' ? (
                <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate font-medium">{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-[11px] font-mono underline shrink-0"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[290px_1fr] overflow-hidden">
        {/* Run selector rail */}
        <aside className="min-h-0 border-b lg:border-b-0 lg:border-r border-hairline bg-paper flex flex-col overflow-hidden">
          <div className="shrink-0 px-3.5 py-2.5 border-b border-hairline flex items-center justify-between">
            <div className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Runs ({runs.length})
            </div>
            <button
              type="button"
              onClick={() => void loadRuns(selectedRunId ?? undefined)}
              disabled={loadingRuns}
              aria-label="Refresh runs list"
              className="btn-subtle h-7 w-7 rounded-md inline-flex items-center justify-center disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingRuns ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
            {runs.map((run) => {
              const active = run.runId === selectedRunId;
              return (
                <button
                  key={run.runId}
                  type="button"
                  onClick={() => setSelectedRunId(run.runId)}
                  data-testid={`timeline-run-${run.runId}`}
                  className={`w-full text-left p-2.5 rounded-xl border transition-colors space-y-1.5 ${
                    active
                      ? 'bg-accent-tint/50 border-hairline-strong text-ink'
                      : 'bg-desk/50 border-hairline hover:border-hairline-strong text-ink-secondary'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-medium text-ink truncate">
                      {run.runId}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full border text-[10px] font-mono uppercase shrink-0 ${runStatusBadge(run.status)}`}
                    >
                      {run.status}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-ink-muted">
                    <span className="truncate">{run.kind.replace(/_/g, ' ')}</span>
                    <span className="tabular-nums shrink-0">{formatUsd(run.totalCostUsd)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] font-mono text-ink-muted tabular-nums">
                    <span>{run.stepCount} steps</span>
                    <span>{formatTokens(run.totalPromptTokens + run.totalCompletionTokens)} tok</span>
                    <span>{formatMs(run.totalLatencyMs)}</span>
                    {run.totalRetries > 0 && (
                      <span className="text-signal-warn">{run.totalRetries} retry</span>
                    )}
                    {run.errorCount > 0 && (
                      <span className="text-signal-error">{run.errorCount} err</span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-ink-faint tabular-nums">
                    {formatTime(run.heartbeatAt)}
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Selected run detail & step timeline */}
        <section className="min-h-0 flex flex-col overflow-y-auto p-4 sm:p-5 space-y-4">
          {cp && (
            <div className="rounded-2xl border border-hairline bg-paper p-4 space-y-3.5 shadow-[var(--shadow-paper)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[13px] font-semibold text-ink">
                      {cp.runId}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10.5px] font-mono uppercase ${runStatusBadge(cp.status)}`}
                    >
                      {cp.status}
                    </span>
                    <span className="px-2 py-0.5 rounded-full border border-hairline bg-desk text-[10.5px] font-mono text-ink-muted">
                      {cp.kind}
                    </span>
                    <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                      attempt #{cp.attempts}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-mono text-ink-muted tabular-nums">
                    <span>Stage: {cp.currentStage}</span>
                    <span>Model: {cp.model}</span>
                    <span>Started: {formatTime(cp.startedAt)}</span>
                    {parentReplayId && <span>Replayed from: {parentReplayId}</span>}
                    {parentRerunId && (
                      <span>
                        Forked from: {parentRerunId}
                        {parentRerunStage ? ` @ ${parentRerunStage}` : ''}
                      </span>
                    )}
                  </div>
                </div>

                {/* Action controls */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {canResume && (
                    <button
                      type="button"
                      onClick={() => void handleAction('resume')}
                      disabled={busyAction !== null}
                      data-testid="timeline-btn-resume"
                      className="btn-ink h-8 px-3 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {busyAction === 'resume' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Play className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>Resume</span>
                    </button>
                  )}
                  {canCancel && (
                    <button
                      type="button"
                      onClick={() => void handleAction('cancel')}
                      disabled={busyAction !== null}
                      data-testid="timeline-btn-cancel"
                      className="btn-subtle h-8 px-3 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 text-signal-error disabled:opacity-50"
                    >
                      {busyAction === 'cancel' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Square className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>Cancel</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleAction('replay')}
                    disabled={busyAction !== null}
                    data-testid="timeline-btn-replay"
                    className="btn-subtle h-8 px-3 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {busyAction === 'replay' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>Replay</span>
                  </button>
                </div>
              </div>

              {/* Stage progress pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {cp.kind === 'storm' ? (
                  <span
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono ${
                      completedSet.has('storm')
                        ? 'bg-done-tint border-done-border text-signal-done'
                        : 'bg-desk border-hairline text-ink-muted'
                    }`}
                  >
                    STORM ({cp.completedStages.filter((s) => s !== 'storm').length} nodes done)
                  </span>
                ) : (
                  PIPELINE_STAGE_ORDER.map((st) => {
                    const done = completedSet.has(st.id);
                    const current = cp.currentStage === st.id || cp.currentStage.startsWith(`${st.id}_`);
                    return (
                      <span
                        key={st.id}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono inline-flex items-center gap-1 ${
                          done
                            ? 'bg-done-tint border-done-border text-signal-done'
                            : current
                              ? 'bg-accent-tint border-hairline-strong text-accent'
                              : 'bg-desk border-hairline text-ink-muted'
                        }`}
                      >
                        {done && <Check className="w-3 h-3" aria-hidden="true" />}
                        <span>{st.label}</span>
                      </span>
                    );
                  })
                )}
              </div>

              {/* Aggregate stats + Re-run from Stage X */}
              <div className="pt-2.5 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] font-mono text-ink-muted tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
                    {timeline?.summary.stepCount ?? selectedRun?.stepCount ?? 0} steps
                  </span>
                  <span>
                    {formatTokens(
                      (timeline?.summary.totalPromptTokens ?? 0) +
                        (timeline?.summary.totalCompletionTokens ?? 0),
                    )}{' '}
                    tok
                  </span>
                  <span className="text-ink font-medium">
                    {formatUsd(timeline?.summary.totalCostUsd ?? selectedRun?.totalCostUsd ?? 0)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    {formatMs(timeline?.summary.totalLatencyMs ?? selectedRun?.totalLatencyMs ?? 0)}
                  </span>
                  {(timeline?.summary.totalRetries ?? 0) > 0 && (
                    <span className="text-signal-warn">
                      {timeline?.summary.totalRetries} retries
                    </span>
                  )}
                  {(timeline?.summary.cacheHitCount ?? 0) > 0 && (
                    <span className="inline-flex items-center gap-1 text-accent">
                      <Zap className="w-3 h-3" aria-hidden="true" />
                      {timeline?.summary.cacheHitCount} cached
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <label htmlFor="rerun-stage-select" className="text-[11px] font-mono text-ink-muted">
                    Re-run from:
                  </label>
                  <CustomSelect<RerunnableStage>
                    id="rerun-stage-select"
                    ariaLabel="Re-run from stage"
                    value={rerunStage}
                    onChange={setRerunStage}
                    size="sm"
                    minMenuWidth="w-52"
                    options={(
                      timeline?.replayableStages ?? [
                        'planning',
                        'scout',
                        'critique_matrix',
                        'synthesis',
                        'audit',
                        'storm',
                      ]
                    ).map((st) => ({
                      value: st,
                      label: STAGE_LABEL_BY_ID[st] ?? st,
                    }))}
                  />
                  <button
                    type="button"
                    onClick={() => void handleAction('rerun')}
                    disabled={busyAction !== null}
                    data-testid="timeline-btn-rerun-from"
                    className="btn-subtle h-8 px-3 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {busyAction === 'rerun' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Play className="w-3 h-3" aria-hidden="true" />
                    )}
                    <span>Go</span>
                  </button>
                </div>
              </div>

              {cp.errorMessage && (
                <div className="rounded-xl border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error font-mono">
                  {cp.errorMessage}
                </div>
              )}
            </div>
          )}

          {/* Step traces list */}
          {loadingTimeline ? (
            <div className="space-y-2">
              <div className="h-12 rounded-xl border border-hairline bg-recessed/60" />
              <div className="h-12 rounded-xl border border-hairline bg-recessed/50" />
              <div className="h-12 rounded-xl border border-hairline bg-recessed/40" />
            </div>
          ) : timelineError ? (
            <div className="rounded-2xl border border-error-border bg-error-tint p-4 space-y-2">
              <div className="text-[12.5px] font-medium text-signal-error">{timelineError}</div>
              {selectedRunId && (
                <button
                  type="button"
                  onClick={() => void loadTimeline(selectedRunId)}
                  className="btn-subtle h-7.5 px-3 rounded-lg text-[11.5px]"
                >
                  Retry
                </button>
              )}
            </div>
          ) : (timeline?.steps ?? []).length === 0 ? (
            <div className="rounded-2xl border border-hairline bg-paper p-6 text-center space-y-1.5">
              <div className="text-[13px] font-medium text-ink">No LLM step traces recorded for this run</div>
              <p className="text-[12px] text-ink-muted">
                Step traces are recorded automatically during live model calls, retries, cache hits, and STORM nodes.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                  Step Traces ({timeline?.steps.length ?? 0})
                </h3>
                <button
                  type="button"
                  onClick={() => setShowReplayPreview((v) => !v)}
                  className="text-[11px] font-mono text-accent hover:underline"
                >
                  {showReplayPreview ? 'Hide offline replay JSON' : 'Show offline replay JSON'}
                </button>
              </div>

              {showReplayPreview && timeline?.replayPreview && (
                <pre className="rounded-xl border border-hairline bg-recessed/70 p-3 text-[11px] font-mono text-ink-secondary overflow-x-auto max-h-60">
                  {JSON.stringify(timeline.replayPreview, null, 2)}
                </pre>
              )}

              {(timeline?.steps ?? []).map((step) => {
                const isOpen = expandedSteps.has(step.id);
                const fallbackFrom =
                  typeof step.metadata?.fallbackFromModel === 'string'
                    ? step.metadata.fallbackFromModel
                    : null;
                const circuitState =
                  typeof step.metadata?.circuitState === 'string'
                    ? step.metadata.circuitState
                    : null;
                return (
                  <div
                    key={step.id}
                    className="rounded-xl border border-hairline bg-paper overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => toggleStep(step.id)}
                      aria-expanded={isOpen}
                      className="w-full px-3.5 py-2.5 text-left flex flex-wrap items-center justify-between gap-2 hover:bg-desk/60 transition-colors"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        {isOpen ? (
                          <ChevronDown className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-desk border border-hairline text-[10.5px] font-mono text-ink-muted">
                          {step.stage}
                        </span>
                        <span className="text-[12.5px] font-medium text-ink">
                          {step.agentName}
                        </span>
                        <span className="font-mono text-[11.5px] text-ink-secondary truncate">
                          {step.provider}/{step.model}
                        </span>
                        {fallbackFrom && (
                          <span className="px-1.5 py-0.5 rounded-full border border-warn-border bg-warn-tint text-signal-warn text-[10px] font-mono">
                            fallback from {fallbackFrom}
                          </span>
                        )}
                        {step.retries > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full border border-warn-border bg-warn-tint text-signal-warn text-[10px] font-mono tabular-nums">
                            {step.retries} {step.retries === 1 ? 'retry' : 'retries'}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-mono text-ink-muted tabular-nums shrink-0">
                        <span>{formatTokens(step.promptTokens + step.completionTokens)} tok</span>
                        <span>{formatUsd(step.costUsd)}</span>
                        <span>{formatMs(step.latencyMs)}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-full border text-[10px] uppercase ${stepStatusBadge(step.status)}`}
                        >
                          {step.status}
                        </span>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="border-t border-hairline bg-desk/50 p-3.5 space-y-3">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-ink-muted tabular-nums">
                          <span>Prompt tok: {step.promptTokens}</span>
                          <span>Completion tok: {step.completionTokens}</span>
                          <span>Cached tok: {step.cachedTokens}</span>
                          {circuitState && <span>Circuit: {circuitState}</span>}
                          <span>Started: {formatTime(step.startedAt)}</span>
                        </div>

                        {step.errorMessage && (
                          <div className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[11.5px] font-mono text-signal-error">
                            {step.errorCode ? `[${step.errorCode}] ` : ''}
                            {step.errorMessage}
                          </div>
                        )}

                        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                              Redacted Prompt Preview
                            </div>
                            <pre className="rounded-lg border border-hairline bg-paper p-2.5 text-[11px] font-mono text-ink-secondary whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
                              {step.promptRedacted || '(empty)'}
                            </pre>
                          </div>
                          <div className="space-y-1">
                            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                              Redacted Response Preview
                            </div>
                            <pre className="rounded-lg border border-hairline bg-paper p-2.5 text-[11px] font-mono text-ink-secondary whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
                              {step.responseRedacted || '(empty)'}
                            </pre>
                          </div>
                        </div>

                        {Object.keys(step.metadata ?? {}).length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                              Metadata
                            </div>
                            <pre className="rounded-lg border border-hairline bg-paper p-2.5 text-[11px] font-mono text-ink-muted overflow-x-auto max-h-40">
                              {JSON.stringify(step.metadata, null, 2)}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
});

export default RunTimelineView;
