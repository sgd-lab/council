import { memo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import type { ExtractionJobStatus } from './matrixTypes';

interface ExtractionQueueBarProps {
  job: ExtractionJobStatus | null;
  failedCellCount: number;
  busyAction: 'start' | 'pause' | 'resume' | 'cancel' | 'retry' | null;
  onStartQueue: () => void;
  onPauseQueue: () => void;
  onResumeQueue: () => void;
  onCancelQueue: () => void;
  onRetryAllFailed: () => void;
}

const JOB_STATUS_STYLE: Record<
  ExtractionJobStatus['status'],
  { label: string; className: string }
> = {
  queued: {
    label: 'Queued',
    className: 'bg-desk border-hairline text-ink-secondary',
  },
  running: {
    label: 'Running',
    className: 'bg-accent-tint border-accent/30 text-accent',
  },
  paused: {
    label: 'Paused',
    className: 'bg-warn-tint border-warn-border text-signal-warn',
  },
  completed: {
    label: 'Completed',
    className: 'bg-done-tint border-done-border text-signal-done',
  },
  failed: {
    label: 'Failed',
    className: 'bg-error-tint border-error-border text-signal-error',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-desk border-hairline text-ink-muted',
  },
};

export const ExtractionQueueBar = memo(function ExtractionQueueBar({
  job,
  failedCellCount,
  busyAction,
  onStartQueue,
  onPauseQueue,
  onResumeQueue,
  onCancelQueue,
  onRetryAllFailed,
}: ExtractionQueueBarProps) {
  const effectiveFailedCount = Math.max(failedCellCount, job?.failedCells ?? 0);

  if (!job && effectiveFailedCount === 0) {
    return null;
  }

  const statusMeta = job ? JOB_STATUS_STYLE[job.status] : null;
  const pct = job
    ? Math.max(0, Math.min(100, Math.round(job.progressPct)))
    : 0;
  const isRunning = job?.status === 'running' || job?.status === 'queued';
  const isPaused = job?.status === 'paused';

  return (
    <div
      data-testid="extraction-queue-bar"
      className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5 space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          {statusMeta && (
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-mono text-[10.5px] font-medium ${statusMeta.className}`}
            >
              {isRunning && <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />}
              {job?.status === 'completed' && (
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
              )}
              {job?.status === 'failed' && (
                <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              )}
              {statusMeta.label}
            </span>
          )}

          {job && (
            <span className="font-mono text-ink-secondary tabular-nums">
              {job.completedCells}/{job.totalCells} cells ({pct}%)
            </span>
          )}

          {job && job.verifiedCells > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-signal-done tabular-nums">
              <Lock className="w-3 h-3" aria-hidden="true" />
              {job.verifiedCells} locked
            </span>
          )}

          {effectiveFailedCount > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-signal-error tabular-nums">
              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              {effectiveFailedCount} failed
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isRunning && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onPauseQueue}
              data-testid="queue-pause-btn"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
            >
              {busyAction === 'pause' ? (
                <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
              ) : (
                <Pause className="w-3 h-3" aria-hidden="true" />
              )}
              Pause
            </button>
          )}

          {isPaused && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onResumeQueue}
              data-testid="queue-resume-btn"
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
            >
              {busyAction === 'resume' ? (
                <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
              ) : (
                <Play className="w-3 h-3" aria-hidden="true" />
              )}
              Resume
            </button>
          )}

          {(isRunning || isPaused) && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onCancelQueue}
              data-testid="queue-cancel-btn"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-medium rounded-lg text-ink-muted hover:text-signal-error disabled:opacity-50"
            >
              <Square className="w-3 h-3" aria-hidden="true" />
              Cancel
            </button>
          )}

          {effectiveFailedCount > 0 && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onRetryAllFailed}
              data-testid="queue-retry-failed-btn"
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg border bg-error-tint border-error-border text-signal-error hover:opacity-90 disabled:opacity-50"
            >
              {busyAction === 'retry' ? (
                <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
              ) : (
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
              )}
              Retry Failed ({effectiveFailedCount})
            </button>
          )}

          {!isRunning && !isPaused && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onStartQueue}
              data-testid="queue-start-btn"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
            >
              {busyAction === 'start' ? (
                <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
              ) : (
                <Play className="w-3 h-3" aria-hidden="true" />
              )}
              New Queue Run
            </button>
          )}
        </div>
      </div>

      {job && (
        <div className="h-1.5 w-full rounded-full bg-recessed overflow-hidden">
          <div
            className={`h-full transition-[width] duration-200 ${
              job.status === 'failed'
                ? 'bg-signal-error'
                : job.status === 'completed'
                  ? 'bg-signal-done'
                  : job.status === 'paused'
                    ? 'bg-signal-warn'
                    : 'bg-accent'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {job?.error && (
        <p className="text-[11px] text-signal-error">{job.error}</p>
      )}
    </div>
  );
});
