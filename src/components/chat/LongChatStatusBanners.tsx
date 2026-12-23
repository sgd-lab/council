import { memo, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ChevronDown,
  Layers,
  Play,
  RefreshCw,
  Square,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { HardDrivesIcon, ReceiptLedgerIcon } from '../icons';
import type { RunCheckpointItem, StreamHealthInfo } from '../../council/longChatTypes';
import { COUNCIL_MOTION } from '../../design/motion';
import { cn, formatUsd } from '../../lib/utils';
import { Button, Input, Popover, PopoverPopup, PopoverTrigger, Spinner } from '../ui';

export interface ComposerBannerItem {
  id: string;
  priority: number;
  tone: 'error' | 'warn' | 'accent';
  label: string;
  content: ReactNode;
}

export interface ComposerBannerProps {
  items: ComposerBannerItem[];
  className?: string;
}

/**
 * Single priority-ranked banner slot attached seamlessly above the ChatComposer.
 * Shows only the highest-priority banner inline and folds any additional active
 * notices into a compact `+N more` Base UI Popover.
 */
export const ComposerBanner = memo(function ComposerBanner({
  items,
  className,
}: ComposerBannerProps) {
  if (items.length === 0) return null;

  const sorted = [...items].sort((a, b) => a.priority - b.priority);
  const primary = sorted[0];
  const overflow = sorted.slice(1);

  const toneSurface =
    primary.tone === 'error'
      ? 'border-error-border bg-error-tint'
      : primary.tone === 'warn'
        ? 'border-warn-border bg-warn-tint'
        : 'border-accent/25 bg-accent-tint';

  return (
    <div
      data-slot="composer-banner"
      data-testid="composer-banner"
      className={cn(
        'mx-3 -mb-3 pb-4 rounded-t-xl border border-b-0 px-3 pt-2 text-[12px] text-ink transition-colors',
        toneSurface,
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">{primary.content}</div>
        {overflow.length > 0 && (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="micro"
                  data-testid="composer-banner-overflow-btn"
                  className="shrink-0 font-mono tabular-nums text-[10.5px] text-ink-secondary hover:text-ink"
                />
              }
            >
              <span>+{overflow.length} more</span>
              <ChevronDown className="size-3" aria-hidden="true" />
            </PopoverTrigger>
            <PopoverPopup
              side="top"
              align="end"
              sideOffset={8}
              className="w-[380px] max-w-[92vw] p-2 space-y-2"
            >
              <div className="px-1.5 py-0.5 text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                Additional notices ({overflow.length})
              </div>
              <div className="space-y-1.5 max-h-[50vh] overflow-y-auto">
                {overflow.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      'rounded-lg border px-2.5 py-2 text-[12px]',
                      item.tone === 'error'
                        ? 'border-error-border bg-error-tint'
                        : item.tone === 'warn'
                          ? 'border-warn-border bg-warn-tint'
                          : 'border-accent/25 bg-accent-tint',
                    )}
                  >
                    {item.content}
                  </div>
                ))}
              </div>
            </PopoverPopup>
          </Popover>
        )}
      </div>
    </div>
  );
});

export interface CompactingBannerProps {
  label?: string;
  inline?: boolean;
}

export const CompactingBanner = memo(function CompactingBanner({
  label = 'Compacting older turns while preserving pinned notes and citations…',
  inline = false,
}: CompactingBannerProps) {
  if (inline) {
    return (
      <div role="status" data-testid="compacting-banner" className="flex items-center gap-2 text-[12px] text-ink">
        <Spinner size="xs" className="text-accent shrink-0" />
        <Layers className="size-3.5 text-accent shrink-0" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </div>
    );
  }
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
      <Spinner size="xs" className="text-accent shrink-0" />
      <Layers className="size-3.5 text-accent shrink-0" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </motion.div>
  );
});

export interface InterruptedRunBannerProps {
  checkpoint: RunCheckpointItem;
  resuming?: boolean;
  onResume: (runId: string) => void;
  onDismiss: (runId: string) => void;
  inline?: boolean;
}

export const InterruptedRunBanner = memo(function InterruptedRunBanner({
  checkpoint,
  resuming = false,
  onResume,
  onDismiss,
  inline = false,
}: InterruptedRunBannerProps) {
  const completedCount = checkpoint.completedStages?.length ?? 0;
  const inner = (
    <div
      role="status"
      data-testid="interrupted-run-banner"
      className="flex flex-wrap items-center justify-between gap-2 text-[12px]"
    >
      <div className="flex items-start gap-2 min-w-0 flex-1">
        <AlertTriangle className="size-3.5 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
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
        <Button type="button" variant="ghost" size="xs" onClick={() => onDismiss(checkpoint.runId)}>
          Dismiss
        </Button>
        <Button
          type="button"
          variant="primary"
          size="xs"
          disabled={resuming}
          onClick={() => onResume(checkpoint.runId)}
          data-testid="resume-run-btn"
        >
          {resuming ? <Spinner size="xs" /> : <Play className="size-3" aria-hidden="true" />}
          <span>{resuming ? 'Resuming…' : 'Resume Run'}</span>
        </Button>
      </div>
    </div>
  );

  if (inline) return inner;
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className="mx-4 mt-2 rounded-xl border border-warn-border bg-warn-tint px-3.5 py-2.5"
    >
      {inner}
    </motion.div>
  );
});

export interface StreamHealthBannerProps {
  health: StreamHealthInfo;
  onResyncNow: () => void;
  inline?: boolean;
}

export const StreamHealthBanner = memo(function StreamHealthBanner({
  health,
  onResyncNow,
  inline = false,
}: StreamHealthBannerProps) {
  if (health.status !== 'reconnecting' && health.status !== 'degraded') return null;
  const isDegraded = health.status === 'degraded';

  const inner = (
    <div
      role="alert"
      data-testid="stream-health-banner"
      className="flex flex-wrap items-center justify-between gap-2 text-[12px]"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <WifiOff
          className={cn('size-3.5 shrink-0', isDegraded ? 'text-signal-error' : 'text-signal-warn')}
          aria-hidden="true"
        />
        <span className="truncate text-ink">
          {isDegraded ? 'Live connection degraded — updates may be delayed.' : 'Reconnecting live updates…'}
        </span>
      </div>
      <Button
        type="button"
        variant="primary"
        size="xs"
        onClick={onResyncNow}
        data-testid="stream-resync-btn"
      >
        <RefreshCw className="size-3" aria-hidden="true" />
        <span>Resync</span>
      </Button>
    </div>
  );

  if (inline) return inner;
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className={cn(
        'mx-4 mt-2 rounded-xl border px-3.5 py-2',
        isDegraded
          ? 'border-error-border bg-error-tint text-signal-error'
          : 'border-warn-border bg-warn-tint text-signal-warn',
      )}
    >
      {inner}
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
  inline?: boolean;
}

export const LongChatNoticeBanner = memo(function LongChatNoticeBanner({
  tone,
  message,
  actionLabel,
  onAction,
  onDismiss,
  icon = 'overflow',
  inline = false,
}: NoticeBannerProps) {
  const cls =
    tone === 'error'
      ? 'border-error-border bg-error-tint'
      : tone === 'warn'
        ? 'border-warn-border bg-warn-tint'
        : 'border-accent/25 bg-accent-tint';
  const iconCls =
    tone === 'error' ? 'text-signal-error' : tone === 'warn' ? 'text-signal-warn' : 'text-accent';

  const inner = (
    <div role="status" className="flex items-center justify-between gap-2 text-[12px] text-ink">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {icon === 'storage' ? (
          <HardDrivesIcon className={cn('size-3.5 shrink-0', iconCls)} aria-hidden="true" />
        ) : (
          <AlertTriangle className={cn('size-3.5 shrink-0', iconCls)} aria-hidden="true" />
        )}
        <span className="truncate">{message}</span>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {actionLabel && onAction && (
          <Button type="button" variant="primary" size="xs" onClick={onAction}>
            {actionLabel}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onDismiss}
          aria-label="Dismiss notice"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );

  if (inline) return inner;
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className={cn('mx-4 mt-2 rounded-xl border px-3.5 py-2', cls)}
    >
      {inner}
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
  inline?: boolean;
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
  inline = false,
}: BudgetBurnDownBannerProps) {
  const [editingCap, setEditingCap] = useState(false);
  const suggestedCap = Math.max(
    Math.round(budgetCapUsd * 1.5 * 100) / 100,
    Math.round((budgetCapUsd + 0.5) * 100) / 100,
  );
  const [capDraft, setCapDraft] = useState(suggestedCap.toFixed(2));
  const clampedPct = Math.min(100, Math.max(0, Math.round(utilizationPct)));

  const inner = (
    <div
      role="alert"
      aria-live="polite"
      data-testid="budget-burndown-banner"
      className="space-y-2 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <ReceiptLedgerIcon
            className={cn(
              'size-3.5 shrink-0 mt-0.5',
              exceeded ? 'text-signal-error' : 'text-signal-warn',
            )}
            aria-hidden="true"
          />
          <div className="min-w-0 text-ink leading-snug">
            <span className="font-semibold">
              {exceeded ? 'Budget cap reached' : 'Approaching budget cap'}
            </span>
            <span className="font-mono tabular-nums text-[11px] text-ink-secondary ml-1.5">
              {formatUsd(totalCostUsd)} / {formatUsd(budgetCapUsd)} ({clampedPct}%) ·{' '}
              {formatUsd(budgetRemainingUsd)} left
            </span>
          </div>
        </div>
        {onDismiss && !exceeded && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onDismiss}
            aria-label="Dismiss budget warning"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>

      <div className="h-1 w-full rounded-full bg-paper/80 border border-hairline overflow-hidden">
        <div
          className={cn(
            'h-full rounded-full transition-all duration-300',
            exceeded ? 'bg-signal-error' : 'bg-signal-warn',
          )}
          style={{ width: `${Math.max(4, clampedPct)}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {!alreadyFast && (
          <Button
            type="button"
            variant="primary"
            size="xs"
            disabled={busyAction !== null}
            onClick={onDowngradeFast}
            data-testid="budget-action-downgrade-fast"
          >
            {busyAction === 'downgrade_fast' ? (
              <Spinner size="xs" />
            ) : (
              <Zap className="size-3" aria-hidden="true" />
            )}
            <span>Switch to Fast</span>
          </Button>
        )}

        {isOrchestrating && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busyAction !== null}
            onClick={onStopRun}
            data-testid="budget-action-stop"
            className="text-signal-error"
          >
            {busyAction === 'stop' ? (
              <Spinner size="xs" />
            ) : (
              <Square className="size-3 fill-current" aria-hidden="true" />
            )}
            <span>Stop Run</span>
          </Button>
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
            <Input
              type="number"
              step="0.10"
              min="0.05"
              size="sm"
              value={capDraft}
              onChange={(e) => setCapDraft(e.target.value)}
              aria-label="New budget cap in USD"
              data-testid="budget-raise-cap-input"
              className="w-20 h-6 font-mono tabular-nums text-[11px]"
            />
            <Button type="submit" variant="primary" size="xs" disabled={busyAction !== null}>
              Apply
            </Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => setEditingCap(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busyAction !== null}
            onClick={() => setEditingCap(true)}
            data-testid="budget-action-raise-cap"
          >
            {busyAction === 'raise_cap' && <Spinner size="xs" />}
            <span>Raise Cap</span>
          </Button>
        )}
      </div>
    </div>
  );

  if (inline) return inner;
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className={cn(
        'mx-4 mt-2 rounded-xl border px-3.5 py-2.5',
        exceeded ? 'border-error-border bg-error-tint' : 'border-warn-border bg-warn-tint',
      )}
    >
      {inner}
    </motion.div>
  );
});
