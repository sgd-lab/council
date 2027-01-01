import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Zap,
} from 'lucide-react';
import { ModelStackIcon } from '../icons';
import { Button, InlineButton, OptionSelect, Spinner } from '../ui';
import type {
  RerunnableStage,
  RunStepTraceRecord,
  RunSummaryRecord,
  RunTimelineResponse,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import { formatUsd } from '../../lib/utils';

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
      return 'bg-accent-tint text-accent border-border-strong';
    case 'paused':
    case 'interrupted':
    case 'cancelled':
      return 'bg-warn-tint text-signal-warn border-warn-border';
    case 'failed':
      return 'bg-error-tint text-signal-error border-error-border';
    default:
      return 'bg-recessed text-muted-foreground border-border';
  }
}

function stepStatusBadge(status: RunStepTraceRecord['status']): string {
  switch (status) {
    case 'ok':
      return 'bg-done-tint text-signal-done border-done-border';
    case 'cached':
      return 'bg-accent-tint text-accent border-border-strong';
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
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [rerunStage, setRerunStage] = useState<RerunnableStage>('scout');
  const [showReplayPreview, setShowReplayPreview] = useState(false);
  const runsReqIdRef = useRef(0);
  const timelineReqIdRef = useRef(0);
  const activeCouncilIdRef = useRef(councilId);
  activeCouncilIdRef.current = councilId;
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const copyPayload = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      setBanner({ kind: 'err', text: 'Clipboard copy failed.' });
    }
  }, []);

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

  const handleAction = async (action: 'resume' | 'cancel' | 'replay' | 'rerun') => {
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
        role="status"
        aria-busy="true"
        aria-label="Loading research runs"
        data-testid="run-timeline-loading"
        className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2.5 bg-surface text-muted-foreground p-6"
      >
        <Spinner size="md" />
        <span className="text-xs">Loading run history…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div
        data-testid="run-timeline-error"
        className="flex-1 min-h-0 flex items-center justify-center bg-surface p-6"
      >
        <div className="max-w-md w-full rounded-xl border border-error-border bg-error-tint p-5 space-y-3">
          <div className="flex items-start gap-2.5 text-signal-error">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <div className="text-sm font-semibold">Unable to load run timeline</div>
              <p className="text-xs text-foreground">{error}</p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadRuns()} className="gap-1.5">
            <RefreshCw className="size-3.5" aria-hidden="true" />
            <span>Retry</span>
          </Button>
        </div>
      </div>
    );
  }

  if (runs.length === 0) {
    return (
      <div
        data-testid="run-timeline-empty"
        className="flex-1 min-h-0 flex items-center justify-center bg-surface p-6"
      >
        <div className="max-w-md w-full text-center space-y-3">
          <History className="size-7 text-muted-foreground mx-auto" aria-hidden="true" />
          <div className="text-sm font-semibold text-foreground">No recorded research runs yet</div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Run a deep research pipeline or STORM peer-review roundtable to inspect stage checkpoints, redacted LLM step traces, token spend, retries, and replay controls.
          </p>
          <Button variant="outline" size="sm" onClick={() => void loadRuns()} className="gap-1.5">
            <RefreshCw className="size-3.5" aria-hidden="true" />
            <span>Refresh Runs</span>
          </Button>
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
      className="flex-1 min-h-0 flex flex-col bg-surface overflow-hidden"
    >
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
            className={`shrink-0 px-4 py-2 border-b text-xs flex items-center justify-between gap-2 ${
              banner.kind === 'ok'
                ? 'bg-done-tint border-done-border text-signal-done'
                : 'bg-error-tint border-error-border text-signal-error'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {banner.kind === 'ok' ? (
                <Check className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate font-medium">{banner.text}</span>
            </div>
            <InlineButton variant="muted" onClick={() => setBanner(null)}>
              Dismiss
            </InlineButton>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[260px_1fr] overflow-hidden">
        {/* Run selector rail */}
        <aside className="min-h-0 border-b lg:border-b-0 lg:border-r border-border bg-surface flex flex-col overflow-hidden">
          <div className="shrink-0 h-10 px-3 border-b border-border flex items-center justify-between">
            <div className="text-2xs font-mono uppercase tracking-[0.06em] text-muted-foreground">
              Runs ({runs.length})
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => void loadRuns(selectedRunId ?? undefined)}
              disabled={loadingRuns}
              aria-label="Refresh runs list"
            >
              {loadingRuns ? (
                <Spinner size="xs" />
              ) : (
                <RefreshCw className="size-3.5" aria-hidden="true" />
              )}
            </Button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-border">
            {runs.map((run) => {
              const active = run.runId === selectedRunId;
              return (
                <button
                  key={run.runId}
                  type="button"
                  onClick={() => setSelectedRunId(run.runId)}
                  data-testid={`timeline-run-${run.runId}`}
                  className={`w-full text-left px-3 py-2.5 transition-colors space-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                    active
                      ? 'bg-accent-tint/50 text-foreground'
                      : 'hover:bg-recessed/70 text-muted-foreground'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-2xs font-medium text-foreground truncate">
                      {run.runId}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-3xs font-mono uppercase shrink-0 ${runStatusBadge(run.status)}`}
                    >
                      {run.status}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-2xs font-mono text-muted-foreground">
                    <span className="truncate">{run.kind.replace(/_/g, ' ')}</span>
                    <span className="tabular-nums shrink-0">{formatUsd(run.totalCostUsd)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-3xs font-mono text-muted-foreground tabular-nums">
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
                  <div className="text-3xs font-mono text-muted-foreground/80 tabular-nums">
                    {formatTime(run.heartbeatAt)}
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Selected run detail & dense tabular step timeline */}
        <section className="min-h-0 flex flex-col overflow-y-auto divide-y divide-border">
          {cp && (
            <div className="p-4 space-y-3 bg-surface">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-foreground">
                      {cp.runId}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-3xs font-mono uppercase ${runStatusBadge(cp.status)}`}
                    >
                      {cp.status}
                    </span>
                    <span className="px-1.5 py-0.5 rounded border border-border bg-recessed text-3xs font-mono text-muted-foreground">
                      {cp.kind}
                    </span>
                    <span className="text-2xs font-mono text-muted-foreground tabular-nums">
                      attempt #{cp.attempts}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs font-mono text-muted-foreground tabular-nums">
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

                <div className="flex flex-wrap items-center gap-1.5">
                  {canResume && (
                    <Button
                      variant="default"
                      size="xs"
                      onClick={() => void handleAction('resume')}
                      disabled={busyAction !== null}
                      data-testid="timeline-btn-resume"
                      className="gap-1.5"
                    >
                      {busyAction === 'resume' ? (
                        <Spinner size="xs" />
                      ) : (
                        <Play className="size-3" aria-hidden="true" />
                      )}
                      <span>Resume</span>
                    </Button>
                  )}
                  {canCancel && (
                    <Button
                      variant="destructive-outline"
                      size="xs"
                      onClick={() => void handleAction('cancel')}
                      disabled={busyAction !== null}
                      data-testid="timeline-btn-cancel"
                      className="gap-1.5"
                    >
                      {busyAction === 'cancel' ? (
                        <Spinner size="xs" />
                      ) : (
                        <Square className="size-3" aria-hidden="true" />
                      )}
                      <span>Cancel</span>
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => void handleAction('replay')}
                    disabled={busyAction !== null}
                    data-testid="timeline-btn-replay"
                    className="gap-1.5"
                  >
                    {busyAction === 'replay' ? (
                      <Spinner size="xs" />
                    ) : (
                      <RotateCcw className="size-3" aria-hidden="true" />
                    )}
                    <span>Replay</span>
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {cp.kind === 'storm' ? (
                  <span
                    className={`px-2 py-0.5 rounded border text-2xs font-mono ${
                      completedSet.has('storm')
                        ? 'bg-done-tint border-done-border text-signal-done'
                        : 'bg-recessed border-border text-muted-foreground'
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
                        className={`px-2 py-0.5 rounded border text-2xs font-mono inline-flex items-center gap-1 ${
                          done
                            ? 'bg-done-tint border-done-border text-signal-done'
                            : current
                              ? 'bg-accent-tint border-border-strong text-accent'
                              : 'bg-recessed border-border text-muted-foreground'
                        }`}
                      >
                        {done && <Check className="size-3" aria-hidden="true" />}
                        <span>{st.label}</span>
                      </span>
                    );
                  })
                )}
              </div>

              <div className="pt-2.5 border-t border-border flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs font-mono text-muted-foreground tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <ModelStackIcon className="size-3" aria-hidden="true" />
                    {timeline?.summary.stepCount ?? selectedRun?.stepCount ?? 0} steps
                  </span>
                  <span>
                    {formatTokens(
                      (timeline?.summary.totalPromptTokens ?? 0) +
                        (timeline?.summary.totalCompletionTokens ?? 0),
                    )}{' '}
                    tok
                  </span>
                  <span className="text-foreground font-medium">
                    {formatUsd(timeline?.summary.totalCostUsd ?? selectedRun?.totalCostUsd ?? 0)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="size-3" aria-hidden="true" />
                    {formatMs(timeline?.summary.totalLatencyMs ?? selectedRun?.totalLatencyMs ?? 0)}
                  </span>
                  {(timeline?.summary.totalRetries ?? 0) > 0 && (
                    <span className="text-signal-warn">
                      {timeline?.summary.totalRetries} retries
                    </span>
                  )}
                  {(timeline?.summary.cacheHitCount ?? 0) > 0 && (
                    <span className="inline-flex items-center gap-1 text-accent">
                      <Zap className="size-3" aria-hidden="true" />
                      {timeline?.summary.cacheHitCount} cached
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <label htmlFor="rerun-stage-select" className="text-2xs font-mono text-muted-foreground">
                    Re-run from:
                  </label>
                  <OptionSelect<RerunnableStage>
                    id="rerun-stage-select"
                    ariaLabel="Re-run from stage"
                    value={rerunStage}
                    onChange={setRerunStage}
                    size="sm"
                    minMenuWidth="w-48"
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
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => void handleAction('rerun')}
                    disabled={busyAction !== null}
                    data-testid="timeline-btn-rerun-from"
                    className="gap-1"
                  >
                    {busyAction === 'rerun' ? (
                      <Spinner size="xs" />
                    ) : (
                      <Play className="size-3" aria-hidden="true" />
                    )}
                    <span>Go</span>
                  </Button>
                </div>
              </div>

              {cp.errorMessage && (
                <div className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-xs text-signal-error font-mono">
                  {cp.errorMessage}
                </div>
              )}
            </div>
          )}

          <div className="p-4 space-y-2.5 flex-1">
            {loadingTimeline ? (
              <div
                role="status"
                aria-busy="true"
                className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground"
              >
                <Spinner size="sm" />
                <span>Loading step traces…</span>
              </div>
            ) : timelineError ? (
              <div className="rounded-lg border border-error-border bg-error-tint p-3.5 space-y-2">
                <div className="text-xs font-medium text-signal-error">{timelineError}</div>
                {selectedRunId && (
                  <Button variant="outline" size="xs" onClick={() => void loadTimeline(selectedRunId)}>
                    Retry
                  </Button>
                )}
              </div>
            ) : (timeline?.steps ?? []).length === 0 ? (
              <div className="py-10 text-center space-y-1.5">
                <div className="text-sm font-medium text-foreground">
                  No LLM step traces recorded for this run
                </div>
                <p className="text-xs text-muted-foreground">
                  Step traces are recorded automatically during live model calls, retries, cache hits, and STORM nodes.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-2xs font-mono uppercase tracking-[0.06em] text-muted-foreground">
                    Step Traces ({timeline?.steps.length ?? 0})
                  </h3>
                  <InlineButton
                    variant="picker"
                    onClick={() => setShowReplayPreview((v) => !v)}
                  >
                    {showReplayPreview ? 'Hide replay JSON' : 'Show replay JSON'}
                  </InlineButton>
                </div>

                {showReplayPreview && timeline?.replayPreview && (
                  <div className="relative rounded-lg border border-border bg-recessed/70 p-3">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() =>
                        void copyPayload(
                          'replay-preview',
                          JSON.stringify(timeline.replayPreview, null, 2),
                        )
                      }
                      aria-label="Copy replay JSON"
                      className="absolute right-2 top-2"
                    >
                      {copiedKey === 'replay-preview' ? (
                        <Check className="size-3.5 text-signal-done" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </Button>
                    <pre className="text-2xs font-mono text-foreground overflow-x-auto max-h-60 pr-8">
                      {JSON.stringify(timeline.replayPreview, null, 2)}
                    </pre>
                  </div>
                )}

                <div className="rounded-lg border border-border overflow-hidden divide-y divide-border bg-surface">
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
                    const stepJson = JSON.stringify(
                      {
                        stage: step.stage,
                        agentName: step.agentName,
                        provider: step.provider,
                        model: step.model,
                        status: step.status,
                        promptTokens: step.promptTokens,
                        completionTokens: step.completionTokens,
                        cachedTokens: step.cachedTokens,
                        costUsd: step.costUsd,
                        latencyMs: step.latencyMs,
                        promptRedacted: step.promptRedacted,
                        responseRedacted: step.responseRedacted,
                        metadata: step.metadata,
                      },
                      null,
                      2,
                    );
                    return (
                      <div key={step.id}>
                        <button
                          type="button"
                          onClick={() => toggleStep(step.id)}
                          aria-expanded={isOpen}
                          className="w-full px-3 py-2 text-left flex flex-wrap items-center justify-between gap-2 hover:bg-recessed/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                        >
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            {isOpen ? (
                              <ChevronDown className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                            )}
                            <span className="px-1.5 py-0.5 rounded bg-recessed border border-border text-3xs font-mono text-muted-foreground">
                              {step.stage}
                            </span>
                            <span className="text-xs font-medium text-foreground">
                              {step.agentName}
                            </span>
                            <span className="font-mono text-2xs text-muted-foreground truncate">
                              {step.provider}/{step.model}
                            </span>
                            {fallbackFrom && (
                              <span className="px-1.5 py-0.5 rounded border border-warn-border bg-warn-tint text-signal-warn text-3xs font-mono">
                                fallback from {fallbackFrom}
                              </span>
                            )}
                            {step.retries > 0 && (
                              <span className="px-1.5 py-0.5 rounded border border-warn-border bg-warn-tint text-signal-warn text-3xs font-mono tabular-nums">
                                {step.retries} {step.retries === 1 ? 'retry' : 'retries'}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5 text-2xs font-mono text-muted-foreground tabular-nums shrink-0">
                            <span>{formatTokens(step.promptTokens + step.completionTokens)} tok</span>
                            <span>{formatUsd(step.costUsd)}</span>
                            <span>{formatMs(step.latencyMs)}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded border text-3xs uppercase ${stepStatusBadge(step.status)}`}
                            >
                              {step.status}
                            </span>
                          </div>
                        </button>

                        {isOpen && (
                          <div className="border-t border-border bg-recessed/40 p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-2xs font-mono text-muted-foreground tabular-nums">
                                <span>Prompt: {step.promptTokens}</span>
                                <span>Completion: {step.completionTokens}</span>
                                <span>Cached: {step.cachedTokens}</span>
                                {circuitState && <span>Circuit: {circuitState}</span>}
                                <span>Started: {formatTime(step.startedAt)}</span>
                              </div>
                              <Button
                                variant="ghost"
                                size="micro"
                                onClick={() => void copyPayload(`step-${step.id}`, stepJson)}
                                className="gap-1"
                              >
                                {copiedKey === `step-${step.id}` ? (
                                  <Check className="size-3 text-signal-done" aria-hidden="true" />
                                ) : (
                                  <Copy className="size-3" aria-hidden="true" />
                                )}
                                <span>{copiedKey === `step-${step.id}` ? 'Copied' : 'Copy JSON'}</span>
                              </Button>
                            </div>

                            {step.errorMessage && (
                              <div className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-2xs font-mono text-signal-error">
                                {step.errorCode ? `[${step.errorCode}] ` : ''}
                                {step.errorMessage}
                              </div>
                            )}

                            <div className="grid grid-cols-1 xl:grid-cols-2 gap-2.5">
                              <div className="space-y-1">
                                <div className="text-3xs font-mono uppercase tracking-[0.06em] text-muted-foreground">
                                  Redacted Prompt Preview
                                </div>
                                <pre className="rounded-lg border border-border bg-surface p-2.5 text-2xs font-mono text-foreground whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
                                  {step.promptRedacted || '(empty)'}
                                </pre>
                              </div>
                              <div className="space-y-1">
                                <div className="text-3xs font-mono uppercase tracking-[0.06em] text-muted-foreground">
                                  Redacted Response Preview
                                </div>
                                <pre className="rounded-lg border border-border bg-surface p-2.5 text-2xs font-mono text-foreground whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
                                  {step.responseRedacted || '(empty)'}
                                </pre>
                              </div>
                            </div>

                            {Object.keys(step.metadata ?? {}).length > 0 && (
                              <div className="space-y-1">
                                <div className="text-3xs font-mono uppercase tracking-[0.06em] text-muted-foreground">
                                  Metadata
                                </div>
                                <pre className="rounded-lg border border-border bg-surface p-2.5 text-2xs font-mono text-muted-foreground overflow-x-auto max-h-40">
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
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
});

export default RunTimelineView;
