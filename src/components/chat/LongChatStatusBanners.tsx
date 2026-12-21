import { memo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  DollarSign,
  HardDrive,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Square,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import type { RunCheckpointItem, StreamHealthInfo } from '../../council/longChatTypes';
import { COUNCIL_MOTION } from '../../design/motion';

export interface CompactingBannerProps {
  label?: string;
}

export const CompactingBanner = memo(function CompactingBanner({
  label = 'Compacting older turns while preserving pinned memory & citations…',
}: CompactingBannerProps) {
  return (
    <motion.div
      role="status"
      data-testid="compacting-banner"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className="mx-4 mt-2 rounded-xl border border-accent/25 bg-accent-tint px-3.5 py-2 flex items-center gap-2 text-[12px] text-ink"
    >
      <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" aria-hidden="true" />
      <Layers className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </motion.div>
  );
});

export interface InterruptedRunBannerProps {
  checkpoint: RunCheckpointItem;
  resuming?: boolean;
  onResume: (runId: string) => void;
  onDismiss: (runId: string) => void;
}

export const InterruptedRunBanner = memo(function InterruptedRunBanner({
  checkpoint,
  resuming = false,
  onResume,
  onDismiss,
}: InterruptedRunBannerProps) {
  const completedCount = checkpoint.completedStages?.length ?? 0;
  return (
    <motion.div
      role="status"
      data-testid="interrupted-run-banner"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className="mx-4 mt-2 rounded-xl border border-warn-border bg-warn-tint px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-[12px]"
    >
      <div className="flex items-start gap-2 min-w-0 flex-1">
        <AlertTriangle className="w-3.5 h-3.5 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 text-ink leading-snug">
          <span>
            Previous run was interrupted at{' '}
            <span className="font-medium capitalize">
              {checkpoint.currentStage.replace(/_/g, ' ')}
            </span>
          </span>
          {completedCount > 0 && (
            <span className="font-mono tabular-nums text-[11px] text-ink-secondary ml-1.5">
              ({completedCount} stage{completedCount === 1 ? '' : 's'} saved)
            </span>
          )}
          .
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => onDismiss(checkpoint.runId)}
          className="px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink"
        >
          Dismiss
        </button>
        <motion.button
          type="button"
          whileTap={COUNCIL_MOTION.tactileTap}
          disabled={resuming}
          onClick={() => onResume(checkpoint.runId)}
          data-testid="resume-run-btn"
          className="btn-ink inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium disabled:opacity-50"
        >
          {resuming ? (
            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
          ) : (
            <Play className="w-3 h-3" aria-hidden="true" />
          )}
          <span>{resuming ? 'Resuming…' : 'Resume Run'}</span>
        </motion.button>
      </div>
    </motion.div>
  );
});

export interface StreamHealthBannerProps {
  health: StreamHealthInfo;
  onResyncNow: () => void;
}

export const StreamHealthBanner = memo(function StreamHealthBanner({
  health,
  onResyncNow,
}: StreamHealthBannerProps) {
  if (health.status !== 'reconnecting' && health.status !== 'degraded') return null;
  const isDegraded = health.status === 'degraded';
  const lastTime = health.lastEventAt ? health.lastEventAt.slice(11, 19) : null;

  return (
    <motion.div
      role="alert"
      data-testid="stream-health-banner"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className={`mx-4 mt-2 rounded-xl border px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px] ${
        isDegraded
          ? 'border-error-border bg-error-tint text-signal-error'
          : 'border-warn-border bg-warn-tint text-signal-warn'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate text-ink">
          {isDegraded ? 'Stream degraded — updates may be stale.' : 'Reconnecting live stream…'}
        </span>
        {(health.lastSeq !== null || lastTime) && (
          <span className="font-mono tabular-nums text-[10.5px] text-ink-secondary shrink-0">
            {health.lastSeq !== null ? `seq #${health.lastSeq}` : ''}
            {health.lastSeq !== null && lastTime ? ' · ' : ''}
            {lastTime ? `${lastTime} UTC` : ''}
          </span>
        )}
      </div>
      <motion.button
        type="button"
        whileTap={COUNCIL_MOTION.tactileTap}
        onClick={onResyncNow}
        data-testid="stream-resync-btn"
        className="btn-ink inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium shrink-0"
      >
        <RefreshCw className="w-3 h-3" aria-hidden="true" />
        <span>Resync Now</span>
      </motion.button>
    </motion.div>
  );
});

export interface NoticeBannerProps {
  tone: 'accent' | 'warn' | 'error';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss: () => void;
  icon?: 'overflow' | 'storage';
}

export const LongChatNoticeBanner = memo(function LongChatNoticeBanner({
  tone,
  message,
  actionLabel,
  onAction,
  onDismiss,
  icon = 'overflow',
}: NoticeBannerProps) {
  const cls =
    tone === 'error'
      ? 'border-error-border bg-error-tint'
      : tone === 'warn'
        ? 'border-warn-border bg-warn-tint'
        : 'border-accent/25 bg-accent-tint';
  const iconCls =
    tone === 'error' ? 'text-signal-error' : tone === 'warn' ? 'text-signal-warn' : 'text-accent';

  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className={`mx-4 mt-2 rounded-xl border px-3.5 py-2 flex items-center justify-between gap-2 text-[12px] text-ink ${cls}`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {icon === 'storage' ? (
          <HardDrive className={`w-3.5 h-3.5 shrink-0 ${iconCls}`} aria-hidden="true" />
        ) : (
          <AlertTriangle className={`w-3.5 h-3.5 shrink-0 ${iconCls}`} aria-hidden="true" />
        )}
        <span className="truncate">{message}</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="btn-ink px-2.5 py-1 rounded-lg text-[11px] font-medium"
          >
            {actionLabel}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notice"
          className="p-0.5 text-ink-muted hover:text-ink"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </motion.div>
  );
});

export interface BudgetBurnDownBannerProps {
  totalCostUsd: number;
  budgetCapUsd: number;
  budgetRemainingUsd: number;
  utilizationPct: number;
  exceeded?: boolean;
  isOrchestrating?: boolean;
  alreadyFast?: boolean;
  busyAction?: 'downgrade_fast' | 'raise_cap' | 'stop' | null;
  onDowngradeFast: () => void;
  onRaiseCap: (newCapUsd?: number) => void;
  onStopRun: () => void;
  onDismiss?: () => void;
}

export const BudgetBurnDownBanner = memo(function BudgetBurnDownBanner({
  totalCostUsd,
  budgetCapUsd,
  budgetRemainingUsd,
  utilizationPct,
  exceeded = false,
  isOrchestrating = false,
  alreadyFast = false,
  busyAction = null,
  onDowngradeFast,
  onRaiseCap,
  onStopRun,
  onDismiss,
}: BudgetBurnDownBannerProps) {
  const [editingCap, setEditingCap] = useState(false);
  const suggestedCap = Math.max(
    Math.round((budgetCapUsd * 1.5) * 100) / 100,
    Math.round((budgetCapUsd + 0.5) * 100) / 100,
  );
  const [capDraft, setCapDraft] = useState(suggestedCap.toFixed(2));
  const clampedPct = Math.min(100, Math.max(0, Math.round(utilizationPct)));

  return (
    <motion.div
      role="alert"
      aria-live="polite"
      data-testid="budget-burndown-banner"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className={`mx-4 mt-2 rounded-xl border px-3.5 py-2.5 space-y-2 text-[12px] ${
        exceeded
          ? 'border-error-border bg-error-tint'
          : 'border-warn-border bg-warn-tint'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <DollarSign
            className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
              exceeded ? 'text-signal-error' : 'text-signal-warn'
            }`}
            aria-hidden="true"
          />
          <div className="min-w-0 text-ink leading-snug">
            <span className="font-semibold">
              {exceeded ? 'Budget cap reached' : 'Approaching budget cap'}
            </span>
            <span className="font-mono tabular-nums text-[11px] text-ink-secondary ml-1.5">
              ${totalCostUsd.toFixed(4)} / ${budgetCapUsd.toFixed(2)} ({clampedPct}%) · ${budgetRemainingUsd.toFixed(4)} left
            </span>
          </div>
        </div>
        {onDismiss && !exceeded && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss budget warning"
            className="p-0.5 text-ink-muted hover:text-ink"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="h-1.5 w-full rounded-full bg-paper/80 border border-hairline overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            exceeded ? 'bg-signal-error' : 'bg-signal-warn'
          }`}
          style={{ width: `${Math.max(4, clampedPct)}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {!alreadyFast && (
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            disabled={busyAction !== null}
            onClick={onDowngradeFast}
            data-testid="budget-action-downgrade-fast"
            className="btn-ink inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium disabled:opacity-50"
          >
            {busyAction === 'downgrade_fast' ? (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            ) : (
              <Zap className="w-3 h-3" aria-hidden="true" />
            )}
            <span>Downgrade to Fast</span>
          </motion.button>
        )}

        {isOrchestrating && (
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            disabled={busyAction !== null}
            onClick={onStopRun}
            data-testid="budget-action-stop"
            className="btn-subtle inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium text-signal-error disabled:opacity-50"
          >
            {busyAction === 'stop' ? (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            ) : (
              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
            )}
            <span>Stop Run</span>
          </motion.button>
        )}

        {editingCap ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number(capDraft);
              if (Number.isFinite(parsed) && parsed > 0) {
                onRaiseCap(parsed);
                setEditingCap(false);
              }
            }}
            className="inline-flex items-center gap-1"
          >
            <input
              type="number"
              step="0.10"
              min="0.05"
              value={capDraft}
              onChange={(e) => setCapDraft(e.target.value)}
              aria-label="New budget cap in USD"
              data-testid="budget-raise-cap-input"
              className="w-20 h-6.5 px-1.5 rounded border border-hairline bg-paper font-mono tabular-nums text-[11px] text-ink focus:outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={busyAction !== null}
              className="btn-ink px-2 py-1 rounded-lg text-[11px] font-medium disabled:opacity-50"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={() => setEditingCap(false)}
              className="px-1.5 py-1 text-[11px] text-ink-muted hover:text-ink"
            >
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => setEditingCap(true)}
            data-testid="budget-action-raise-cap"
            className="btn-subtle inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium disabled:opacity-50"
          >
            {busyAction === 'raise_cap' && (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            )}
            <span>Raise Cap</span>
          </button>
        )}
      </div>
    </motion.div>
  );
});
