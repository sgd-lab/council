import { memo, useState } from 'react';
import { AlertTriangle, Layers } from 'lucide-react';
import type { ContextBudgetResponse } from '../../council/longChatTypes';
import { cn, formatUsd } from '../../lib/utils';
import { Button, Popover, PopoverPopup, PopoverTrigger, Spinner } from '../ui';
import {
  formatTokenCount,
  getContextMeterTone,
  type ModelSwitchWarning,
} from './longChatHelpers';

const THRESHOLD_PRESETS = [0.55, 0.7, 0.85] as const;

export interface ContextMeterProps {
  budgetData: ContextBudgetResponse | null;
  fallbackUsedTokens?: number;
  fallbackLimit?: number;
  loading?: boolean;
  compacting?: boolean;
  isRunActive?: boolean;
  estimatedCostUsd?: number | null;
  sessionCostUsd?: number | null;
  budgetCapUsd?: number | null;
  onCompactNow?: () => Promise<void> | void;
  onChangeThreshold?: (ratio: number) => Promise<void> | void;
  onOpenChange?: (open: boolean) => void;
}

export const ContextMeter = memo(function ContextMeter({
  budgetData,
  fallbackUsedTokens = 0,
  fallbackLimit = 128_000,
  loading = false,
  compacting = false,
  isRunActive = false,
  estimatedCostUsd,
  sessionCostUsd,
  budgetCapUsd,
  onCompactNow,
  onChangeThreshold,
  onOpenChange,
}: ContextMeterProps) {
  const [open, setOpen] = useState(false);

  const budget = budgetData?.budget ?? null;
  const used = budget?.usedInputTokens ?? fallbackUsedTokens;
  const limit = budget?.usableInputBudget ?? budget?.inputTokenLimit ?? fallbackLimit;
  const ratio = limit > 0 ? Math.min(1.2, used / limit) : 0;
  const pct = Math.min(100, Math.round(ratio * 100));
  const tone = getContextMeterTone(ratio);
  const thresholdRatio = budget?.tokenBudgetRatio ?? 0.7;
  const uncompactedTurns = budgetData?.counts.uncompactedTurns ?? 0;
  const compactDisabled = compacting || isRunActive || uncompactedTurns < 7;

  const barFillClass =
    tone === 'error'
      ? 'bg-signal-error'
      : tone === 'warn'
        ? 'bg-signal-warn'
        : 'bg-accent';

  const labelToneClass =
    tone === 'error'
      ? 'text-signal-error'
      : tone === 'warn'
        ? 'text-signal-warn'
        : 'text-ink-muted';

  const showCostSection =
    (typeof estimatedCostUsd === 'number' && estimatedCostUsd > 0) ||
    (typeof sessionCostUsd === 'number' && sessionCostUsd > 0);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Context window usage: ${formatTokenCount(used)} of ${formatTokenCount(limit)} tokens (${pct}%)`}
            data-testid="context-meter-trigger"
            title="Context window & estimated cost"
            className="inline-flex items-center gap-1.5 h-7 px-2 rounded-md hover:bg-recessed transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
        }
      >
        <span className="w-9 h-[3px] rounded-full bg-recessed overflow-hidden shrink-0">
          <span
            className={cn('block h-full rounded-full transition-[width] duration-200', barFillClass)}
            style={{ width: `${Math.max(used > 0 ? 4 : 0, Math.min(100, pct))}%` }}
          />
        </span>
        <span className={cn('font-mono tabular-nums text-[11px] whitespace-nowrap', labelToneClass)}>
          {pct}%
        </span>
      </PopoverTrigger>

      <PopoverPopup
        side="top"
        align="end"
        sideOffset={8}
        data-testid="context-meter-popover"
        className="w-[300px] max-w-[92vw] p-0 overflow-hidden"
      >
        <div className="px-3.5 py-2.5 border-b border-hairline bg-desk flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Layers className="size-3.5 text-accent shrink-0" aria-hidden="true" />
            <span className="text-[12px] font-semibold text-ink truncate">
              Context &amp; Cost
            </span>
          </div>
          <span className={cn('font-mono tabular-nums text-[11px] font-medium', labelToneClass)}>
            {pct}% used
          </span>
        </div>

        <div className="p-3.5 space-y-3 bg-surface">
          <div className="space-y-1.5">
            <div className="h-[4px] w-full rounded-full bg-recessed overflow-hidden">
              <div
                className={cn('h-full rounded-full transition-[width] duration-200', barFillClass)}
                style={{ width: `${Math.min(100, pct)}%` }}
              />
            </div>
            <div className="flex items-center justify-between font-mono tabular-nums text-[11px] text-ink-muted">
              <span>{formatTokenCount(used)} used</span>
              <span>{formatTokenCount(limit)} limit</span>
            </div>
          </div>

          {loading && !budget ? (
            <div className="py-1.5 text-[11.5px] text-ink-muted flex items-center gap-2">
              <Spinner size="xs" />
              <span>Calculating context…</span>
            </div>
          ) : (
            <dl className="space-y-1.5 text-[11.5px] border-t border-hairline pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-secondary">System &amp; Tools</dt>
                <dd className="font-mono tabular-nums text-ink">
                  {formatTokenCount(budget?.layers.systemTokens ?? 0)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-secondary">
                  Pinned Notes ({budgetData?.counts.pinnedItems ?? 0})
                </dt>
                <dd className="font-mono tabular-nums text-ink">
                  {formatTokenCount(budget?.layers.pinnedTokens ?? 0)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-secondary">
                  Conversation Summaries ({budgetData?.counts.summaryBlocks ?? 0})
                </dt>
                <dd className="font-mono tabular-nums text-ink">
                  {formatTokenCount(budget?.layers.summaryTokens ?? 0)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-secondary">
                  Recent Messages ({uncompactedTurns})
                </dt>
                <dd className="font-mono tabular-nums text-ink">
                  {formatTokenCount(
                    (budget?.layers.recentTokens ?? 0) +
                      (budget?.layers.recalledTokens ?? 0) +
                      (budget?.layers.artifactTokens ?? 0),
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-hairline text-ink-muted">
                <dt>Output Reserve</dt>
                <dd className="font-mono tabular-nums">
                  {formatTokenCount(
                    (budget?.outputReserve ?? 0) + (budget?.safetyReserve ?? 0),
                  )}
                </dd>
              </div>
            </dl>
          )}

          {showCostSection && (
            <dl className="space-y-1 text-[11.5px] border-t border-hairline pt-2.5">
              {typeof estimatedCostUsd === 'number' && estimatedCostUsd > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-ink-secondary">Estimated next run</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    ~{formatUsd(estimatedCostUsd)}
                  </dd>
                </div>
              )}
              {typeof sessionCostUsd === 'number' && sessionCostUsd > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-ink-secondary">Session spend</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {formatUsd(sessionCostUsd)}
                    {typeof budgetCapUsd === 'number' && budgetCapUsd > 0
                      ? ` / ${formatUsd(budgetCapUsd)}`
                      : ''}
                  </dd>
                </div>
              )}
            </dl>
          )}

          {onChangeThreshold && (
            <div className="space-y-1.5 pt-2 border-t border-hairline">
              <div className="flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                <span>Auto-compact at</span>
                <span className="tabular-nums text-ink">{Math.round(thresholdRatio * 100)}%</span>
              </div>
              <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-desk border border-hairline">
                {THRESHOLD_PRESETS.map((preset) => {
                  const active = Math.abs(thresholdRatio - preset) < 0.03;
                  return (
                    <Button
                      key={preset}
                      type="button"
                      variant={active ? 'secondary' : 'ghost'}
                      size="xs"
                      data-testid={`context-threshold-${Math.round(preset * 100)}`}
                      onClick={() => void onChangeThreshold(preset)}
                      className="font-mono tabular-nums"
                    >
                      {Math.round(preset * 100)}%
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          {onCompactNow && (
            <div className="pt-1 flex items-center justify-between gap-2">
              <span className="text-[11px] text-ink-muted leading-tight">
                {isRunActive
                  ? 'Wait for active run'
                  : uncompactedTurns < 8
                    ? 'Needs ≥8 turns'
                    : 'Full history stays saved'}
              </span>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={compactDisabled}
                onClick={() => {
                  void onCompactNow();
                  setOpen(false);
                }}
                data-testid="context-compact-now-btn"
              >
                {compacting && <Spinner size="xs" />}
                <span>{compacting ? 'Compacting…' : 'Compact now'}</span>
              </Button>
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
});

export interface ModelSwitchWarningStripProps {
  warning: ModelSwitchWarning;
  targetModelLabel: string;
  compacting?: boolean;
  onCompactAndSwitch: () => void;
  onSwitchAnyway: () => void;
  onDismiss: () => void;
  inline?: boolean;
}

export const ModelSwitchWarningStrip = memo(function ModelSwitchWarningStrip({
  warning,
  targetModelLabel,
  compacting = false,
  onCompactAndSwitch,
  onSwitchAnyway,
  onDismiss,
  inline = false,
}: ModelSwitchWarningStripProps) {
  const inner = (
    <div
      role="status"
      data-testid="model-switch-warning-strip"
      className="flex flex-wrap items-center justify-between gap-2 text-[12px]"
    >
      <div className="flex items-start gap-2 min-w-0 flex-1">
        <AlertTriangle className="size-3.5 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
        <p className="text-ink leading-snug">
          Current context (
          <span className="font-mono tabular-nums">
            {formatTokenCount(warning.currentPromptTokens)}
          </span>
          ) {warning.overHardLimit ? 'exceeds' : 'is near'}{' '}
          <span className="font-medium">{targetModelLabel}</span>’s{' '}
          <span className="font-mono tabular-nums">{formatTokenCount(warning.nextLimit)}</span>{' '}
          limit.
        </p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <Button type="button" variant="ghost" size="xs" onClick={onSwitchAnyway}>
          Switch anyway
        </Button>
        <Button
          type="button"
          variant="primary"
          size="xs"
          disabled={compacting}
          onClick={onCompactAndSwitch}
          data-testid="compact-and-switch-btn"
        >
          {compacting && <Spinner size="xs" />}
          <span>Compact &amp; Switch</span>
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onDismiss} aria-label="Dismiss warning">
          Dismiss
        </Button>
      </div>
    </div>
  );

  if (inline) return inner;
  return (
    <div className="mx-4 mt-2 rounded-xl border border-warn-border bg-warn-tint px-3.5 py-2.5">
      {inner}
    </div>
  );
});
