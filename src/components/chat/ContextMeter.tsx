import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, Layers, Loader2 } from 'lucide-react';
import type { ContextBudgetResponse } from '../../council/longChatTypes';
import { COUNCIL_MOTION } from '../../design/motion';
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
  onCompactNow?: () => Promise<void> | void;
  onChangeThreshold?: (ratio: number) => Promise<void> | void;
}

const SOURCE_LABELS: Record<'live_api' | 'models_dev' | 'fallback', string> = {
  live_api: 'live API',
  models_dev: 'models.dev',
  fallback: 'provider fallback',
};

export const ContextMeter = memo(function ContextMeter({
  budgetData,
  fallbackUsedTokens = 0,
  fallbackLimit = 128_000,
  loading = false,
  compacting = false,
  isRunActive = false,
  onCompactNow,
  onChangeThreshold,
}: ContextMeterProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ bottom: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const budget = budgetData?.budget ?? null;
  const used = budget?.usedInputTokens ?? fallbackUsedTokens;
  const limit = budget?.inputTokenLimit ?? fallbackLimit;
  const ratio = limit > 0 ? Math.min(1.2, used / limit) : 0;
  const pct = Math.min(100, Math.round(ratio * 100));
  const tone = getContextMeterTone(ratio);
  const thresholdRatio = budget?.tokenBudgetRatio ?? 0.7;
  const uncompactedTurns = budgetData?.counts.uncompactedTurns ?? 0;
  const compactDisabled = compacting || isRunActive || uncompactedTurns < 8;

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

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setCoords({
        bottom: Math.max(12, window.innerHeight - rect.top + 8),
        right: Math.max(12, window.innerWidth - rect.right),
      });
    };
    updatePosition();
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Context window usage: ${formatTokenCount(used)} of ${formatTokenCount(limit)} tokens (${pct}%)`}
        data-testid="context-meter-trigger"
        title="Inspect 4-layer context window budget and compaction controls"
        className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded-md hover:bg-recessed transition-colors shrink-0"
      >
        <span className="w-11 h-[3px] rounded-full bg-recessed overflow-hidden shrink-0">
          <span
            className={`block h-full rounded-full transition-all duration-200 ${barFillClass}`}
            style={{ width: `${Math.max(used > 0 ? 4 : 0, Math.min(100, pct))}%` }}
          />
        </span>
        <span className={`font-mono tabular-nums text-[10.5px] whitespace-nowrap ${labelToneClass}`}>
          {formatTokenCount(used)} / {formatTokenCount(limit)}
        </span>
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && coords && (
              <motion.div
                ref={popoverRef}
                role="dialog"
                aria-label="Context window breakdown"
                data-testid="context-meter-popover"
                initial={COUNCIL_MOTION.popoverSpring.initial}
                animate={COUNCIL_MOTION.popoverSpring.animate}
                exit={COUNCIL_MOTION.popoverSpring.exit}
                transition={COUNCIL_MOTION.popoverSpring.transition}
                style={{
                  position: 'fixed',
                  bottom: `${coords.bottom}px`,
                  right: `${coords.right}px`,
                  zIndex: 70,
                }}
                className="w-[310px] max-w-[92vw] popover-surface rounded-xl overflow-hidden border border-hairline-strong"
              >
                <div className="px-3.5 py-2.5 border-b border-hairline bg-desk flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Layers className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                    <span className="text-[12px] font-semibold text-ink truncate">
                      Context Budget
                    </span>
                  </div>
                  <span className={`font-mono tabular-nums text-[11px] font-medium ${labelToneClass}`}>
                    {pct}% used
                  </span>
                </div>

                <div className="p-3.5 space-y-3 bg-paper">
                  <div className="space-y-1.5">
                    <div className="h-[4px] w-full rounded-full bg-recessed overflow-hidden">
                      <motion.div
                        className={`h-full rounded-full ${barFillClass}`}
                        initial={false}
                        animate={{ width: `${Math.min(100, pct)}%` }}
                        transition={COUNCIL_MOTION.springTactile}
                      />
                    </div>
                    <div className="flex items-center justify-between font-mono tabular-nums text-[10.5px] text-ink-muted">
                      <span>{formatTokenCount(used)} input</span>
                      <span>
                        {formatTokenCount(limit)} max
                        {budget ? ` · ${SOURCE_LABELS[budget.contextWindowSource]}` : ''}
                      </span>
                    </div>
                  </div>

                  {loading && !budget ? (
                    <div className="py-2 text-[11.5px] text-ink-muted font-mono">
                      Measuring context layers…
                    </div>
                  ) : (
                    <dl className="space-y-1.5 text-[11.5px] border-t border-hairline pt-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-ink-secondary">L1 · System &amp; Tools</dt>
                        <dd className="font-mono tabular-nums text-ink">
                          {formatTokenCount(budget?.layers.systemTokens ?? 0)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-ink-secondary">
                          L2 · Pinned Memory ({budgetData?.counts.pinnedItems ?? 0})
                        </dt>
                        <dd className="font-mono tabular-nums text-ink">
                          {formatTokenCount(budget?.layers.pinnedTokens ?? 0)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-ink-secondary">
                          L3 · Rolling Summaries ({budgetData?.counts.summaryBlocks ?? 0})
                        </dt>
                        <dd className="font-mono tabular-nums text-ink">
                          {formatTokenCount(budget?.layers.summaryTokens ?? 0)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-ink-secondary">
                          L4 · Recent ({uncompactedTurns}) &amp; Recall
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
                        <dt>Reserved · Output + 5% safety</dt>
                        <dd className="font-mono tabular-nums">
                          {formatTokenCount(
                            (budget?.outputReserve ?? 0) + (budget?.safetyReserve ?? 0),
                          )}
                        </dd>
                      </div>
                    </dl>
                  )}

                  {onChangeThreshold && (
                    <div className="space-y-1.5 pt-2 border-t border-hairline">
                      <div className="flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                        <span>Auto-compact trigger</span>
                        <span className="tabular-nums text-ink">
                          {Math.round(thresholdRatio * 100)}%
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-desk border border-hairline">
                        {THRESHOLD_PRESETS.map((preset) => {
                          const active = Math.abs(thresholdRatio - preset) < 0.03;
                          return (
                            <button
                              key={preset}
                              type="button"
                              data-testid={`context-threshold-${Math.round(preset * 100)}`}
                              onClick={() => void onChangeThreshold(preset)}
                              className={`py-1 rounded-md font-mono tabular-nums text-[11px] transition-colors ${
                                active
                                  ? 'bg-elevated text-ink font-semibold border border-hairline-strong'
                                  : 'text-ink-muted hover:text-ink'
                              }`}
                            >
                              {Math.round(preset * 100)}%
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {onCompactNow && (
                    <div className="pt-1 flex items-center justify-between gap-2">
                      <span className="text-[10.5px] text-ink-muted leading-tight">
                        {isRunActive
                          ? 'Wait for active run'
                          : uncompactedTurns < 8
                            ? 'Needs ≥8 raw turns'
                            : 'Raw history stays intact'}
                      </span>
                      <motion.button
                        type="button"
                        whileTap={COUNCIL_MOTION.tactileTap}
                        disabled={compactDisabled}
                        onClick={() => {
                          void onCompactNow();
                          setOpen(false);
                        }}
                        data-testid="context-compact-now-btn"
                        className="btn-ink inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        {compacting && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
                        <span>{compacting ? 'Compacting…' : 'Compact now'}</span>
                      </motion.button>
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
});

export interface ModelSwitchWarningStripProps {
  warning: ModelSwitchWarning;
  targetModelLabel: string;
  compacting?: boolean;
  onCompactAndSwitch: () => void;
  onSwitchAnyway: () => void;
  onDismiss: () => void;
}

export const ModelSwitchWarningStrip = memo(function ModelSwitchWarningStrip({
  warning,
  targetModelLabel,
  compacting = false,
  onCompactAndSwitch,
  onSwitchAnyway,
  onDismiss,
}: ModelSwitchWarningStripProps) {
  return (
    <motion.div
      role="status"
      data-testid="model-switch-warning-strip"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      className="mx-4 mt-2 rounded-xl border border-warn-border bg-warn-tint px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-[12px]"
    >
      <div className="flex items-start gap-2 min-w-0 flex-1">
        <AlertTriangle className="w-3.5 h-3.5 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
        <p className="text-ink leading-snug">
          Active prompt (<span className="font-mono tabular-nums">{formatTokenCount(warning.currentPromptTokens)}</span> tok){' '}
          {warning.overHardLimit ? 'exceeds' : 'is near'}{' '}
          <span className="font-medium">{targetModelLabel}</span>’s{' '}
          <span className="font-mono tabular-nums">{formatTokenCount(warning.nextLimit)}</span> window.
        </p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onSwitchAnyway}
          className="px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink transition-colors"
        >
          Switch anyway
        </button>
        <motion.button
          type="button"
          whileTap={COUNCIL_MOTION.tactileTap}
          disabled={compacting}
          onClick={onCompactAndSwitch}
          data-testid="compact-and-switch-btn"
          className="btn-ink inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium disabled:opacity-50"
        >
          {compacting && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
          <span>Compact &amp; Switch</span>
        </motion.button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss warning"
          className="px-1.5 py-1 text-[11px] text-ink-muted hover:text-ink"
        >
          Dismiss
        </button>
      </div>
    </motion.div>
  );
});
