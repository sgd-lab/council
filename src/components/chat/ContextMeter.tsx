import { memo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { ContextBudgetResponse } from '../../council/longChatTypes';
import { cn, formatUsd } from '../../lib/utils';
import { Button, Popover, PopoverPopup, PopoverTrigger, Spinner } from '../ui';
import { shouldShowContextMeter } from '../../design/editorialLayoutHelpers';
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

function CircularProgressRing({
  pct,
  size,
  strokeWidth,
  strokeClass,
}: {
  pct: number;
  size: number;
  strokeWidth: number;
  strokeClass: string;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clampedPct = Math.max(0, Math.min(100, pct));
  const visualPct = clampedPct > 0 ? Math.max(4, clampedPct) : 0;
  const offset = circumference - (visualPct / 100) * circumference;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="shrink-0 -rotate-90"
      aria-hidden="true"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className="text-border-strong/70"
      />
      {visualPct > 0 && (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className={cn('transition-[stroke-dashoffset] duration-200', strokeClass)}
        />
      )}
    </svg>
  );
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
  const compactDisabled = compacting || isRunActive || uncompactedTurns < 8;

  const strokeToneClass =
    tone === 'error'
      ? 'text-signal-error'
      : tone === 'warn'
        ? 'text-signal-warn'
        : 'text-accent';

  const labelToneClass =
    tone === 'error'
      ? 'text-signal-error'
      : tone === 'warn'
        ? 'text-signal-warn'
        : 'text-ink-muted';

  const showCostSection =
    (typeof estimatedCostUsd === 'number' && estimatedCostUsd > 0) ||
    (typeof sessionCostUsd === 'number' && sessionCostUsd > 0);

  if (!open && !compacting && !shouldShowContextMeter(pct)) {
    return null;
  }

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
            title={`Context window: ${pct}% (${formatTokenCount(used)} / ${formatTokenCount(limit)})`}
            className="inline-flex items-center gap-1.5 h-7 px-1.5 rounded-md hover:bg-recessed transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
        }
      >
        <CircularProgressRing
          pct={pct}
          size={17}
          strokeWidth={2}
          strokeClass={strokeToneClass}
        />
        <span className={cn('font-mono tabular-nums text-[11px] leading-none whitespace-nowrap', labelToneClass)}>
          {pct}%
        </span>
      </PopoverTrigger>

      <PopoverPopup
        side="top"
        align="end"
        sideOffset={8}
        data-testid="context-meter-popover"
        className="w-[288px] max-w-[92vw] p-0 overflow-hidden border border-border-strong bg-surface shadow-lg"
      >
        {/* Clean circular gauge summary header */}
        <div className="px-3.5 py-3 border-b border-border flex items-center gap-3 bg-desk/50">
          <div className="relative inline-flex items-center justify-center shrink-0">
            <CircularProgressRing
              pct={pct}
              size={36}
              strokeWidth={3}
              strokeClass={strokeToneClass}
            />
            <span
              className={cn(
                'absolute font-mono tabular-nums text-[9.5px] font-semibold',
                tone === 'error'
                  ? 'text-signal-error'
                  : tone === 'warn'
                    ? 'text-signal-warn'
                    : 'text-foreground',
              )}
            >
              {pct}%
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold text-foreground leading-tight">
              Context Window
            </div>
            <div className="mt-0.5 font-mono tabular-nums text-[11px] text-muted-foreground truncate">
              {formatTokenCount(used)} / {formatTokenCount(limit)} tokens
            </div>
          </div>
        </div>

        {/* Hairline-divided token breakdown */}
        <div className="px-3.5 py-2.5 space-y-2.5">
          {loading && !budget ? (
            <div className="py-2 text-[11.5px] text-muted-foreground flex items-center gap-2">
              <Spinner size="xs" />
              <span>Calculating context…</span>
            </div>
          ) : (
            <dl className="divide-y divide-border/60 text-[11.5px]">
              <div className="py-1.5 first:pt-0 flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">System &amp; Tools</dt>
                <dd className="font-mono tabular-nums text-foreground">
                  {formatTokenCount(budget?.layers.systemTokens ?? 0)}
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">
                  Pinned Notes <span className="font-mono text-[10.5px] opacity-75">({budgetData?.counts.pinnedItems ?? 0})</span>
                </dt>
                <dd className="font-mono tabular-nums text-foreground">
                  {formatTokenCount(budget?.layers.pinnedTokens ?? 0)}
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">
                  Summaries <span className="font-mono text-[10.5px] opacity-75">({budgetData?.counts.summaryBlocks ?? 0})</span>
                </dt>
                <dd className="font-mono tabular-nums text-foreground">
                  {formatTokenCount(budget?.layers.summaryTokens ?? 0)}
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">
                  Recent Turns <span className="font-mono text-[10.5px] opacity-75">({uncompactedTurns})</span>
                </dt>
                <dd className="font-mono tabular-nums text-foreground">
                  {formatTokenCount(
                    (budget?.layers.recentTokens ?? 0) +
                      (budget?.layers.recalledTokens ?? 0) +
                      (budget?.layers.artifactTokens ?? 0),
                  )}
                </dd>
              </div>
              <div className="py-1.5 last:pb-0 flex items-center justify-between gap-2 text-muted-foreground">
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
            <dl className="space-y-1 text-[11.5px] border-t border-border pt-2">
              {typeof estimatedCostUsd === 'number' && estimatedCostUsd > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">Est. next run</dt>
                  <dd className="font-mono tabular-nums text-foreground">
                    ~{formatUsd(estimatedCostUsd)}
                  </dd>
                </div>
              )}
              {typeof sessionCostUsd === 'number' && sessionCostUsd > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">Session spend</dt>
                  <dd className="font-mono tabular-nums text-foreground">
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
            <div className="pt-2 border-t border-border flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                Auto-compact
              </span>
              <div className="inline-flex items-center p-0.5 rounded-md bg-recessed border border-border">
                {THRESHOLD_PRESETS.map((preset) => {
                  const active = Math.abs(thresholdRatio - preset) < 0.03;
                  return (
                    <button
                      key={preset}
                      type="button"
                      data-testid={`context-threshold-${Math.round(preset * 100)}`}
                      onClick={() => void onChangeThreshold(preset)}
                      className={cn(
                        'px-2 py-0.5 rounded text-[10.5px] font-mono tabular-nums transition-colors',
                        active
                          ? 'bg-surface text-foreground shadow-xs font-medium'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {Math.round(preset * 100)}%
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {onCompactNow && (
          <div className="px-3.5 py-2.5 border-t border-border bg-desk/40 flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground leading-tight">
              {isRunActive
                ? 'Wait for active run'
                : uncompactedTurns < 8
                  ? 'Needs ≥8 turns'
                  : 'Full history stays saved'}
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={compactDisabled}
              onClick={() => {
                void onCompactNow();
                setOpen(false);
              }}
              data-testid="context-compact-now-btn"
            >
              {compacting && <Spinner size="xs" />}
              <span>{compacting ? 'Compacting…' : 'Compact'}</span>
            </Button>
          </div>
        )}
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
