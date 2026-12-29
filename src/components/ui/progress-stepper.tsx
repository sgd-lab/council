import { memo } from 'react';
import { motion } from 'motion/react';
import { AlertCircle, Check } from 'lucide-react';
import type { ProgressStepperStage, StepperStageStatus } from '../../design/progressStepperHelpers';
import { COUNCIL_MOTION } from '../../design/motion';
import { cn } from '../../lib/utils';

export interface ProgressStepperProps {
  stages: ReadonlyArray<ProgressStepperStage>;
  /** Visual density: 'horizontal' for rich panel headers, 'compact' for telemetry strips & drawers. */
  variant?: 'horizontal' | 'compact';
  /** Optional accessible label for the stepper list. */
  ariaLabel?: string;
  /** Optional elapsed time string displayed cleanly at the trailing edge (tabular-nums). */
  elapsedLabel?: string;
  /** Optional callback when a clickable stage is activated. */
  onSelectStage?: (stageId: string) => void;
  /** Optional id of the currently viewed stage (distinct from running stage, e.g., switching Draft Audit tabs). */
  viewedStageId?: string;
  className?: string;
  'data-testid'?: string;
}

function StageGlyph({
  status,
  index,
  compact,
}: {
  status: StepperStageStatus;
  index: number;
  compact: boolean;
}) {
  const sizeClass = compact ? 'size-4 text-[10px]' : 'size-5 text-[11px]';

  if (status === 'completed') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          sizeClass,
          'rounded-full inline-flex items-center justify-center shrink-0 bg-accent/15 text-accent border border-accent/35',
        )}
      >
        <Check className={compact ? 'size-2.5' : 'size-3'} strokeWidth={2.4} />
      </span>
    );
  }

  if (status === 'error') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          sizeClass,
          'rounded-full inline-flex items-center justify-center shrink-0 bg-signal-error/15 text-signal-error border border-signal-error/40',
        )}
      >
        <AlertCircle className={compact ? 'size-2.5' : 'size-3'} strokeWidth={2.2} />
      </span>
    );
  }

  if (status === 'active') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          sizeClass,
          'relative rounded-full inline-flex items-center justify-center shrink-0 bg-accent text-accent-foreground border border-accent shadow-2xs',
        )}
      >
        <span className="absolute -inset-0.5 rounded-full border border-accent/40 motion-safe:animate-ping opacity-45" />
        <span className="relative size-1.5 rounded-full bg-current" />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        sizeClass,
        'rounded-full inline-flex items-center justify-center shrink-0 bg-recessed text-muted-foreground border border-border font-mono tabular-nums',
      )}
    >
      {index + 1}
    </span>
  );
}

/**
 * Multi-stage workflow Progress Stepper for live agent plans, STORM runs, and Draft Audits.
 * Deliberately distinct from a numeric +/- stepper: tracks ordered execution phases with
 * completed, active, pending, and error states.
 */
export const ProgressStepper = memo(function ProgressStepper({
  stages,
  variant = 'horizontal',
  ariaLabel = 'Workflow progress',
  elapsedLabel,
  onSelectStage,
  viewedStageId,
  className,
  'data-testid': testId,
}: ProgressStepperProps) {
  if (stages.length === 0) return null;
  const compact = variant === 'compact';

  return (
    <div
      data-testid={testId ?? 'progress-stepper'}
      data-variant={variant}
      className={cn(
        'w-full flex items-center justify-between gap-2 min-w-0',
        compact ? 'py-1' : 'py-2',
        className,
      )}
    >
      <ol
        role="list"
        aria-label={ariaLabel}
        className={cn(
          'flex items-center min-w-0 flex-1 overflow-x-auto no-scrollbar',
          compact ? 'gap-1' : 'gap-1.5',
        )}
      >
        {stages.map((stage, idx) => {
          const isLast = idx === stages.length - 1;
          const isInteractive = Boolean(onSelectStage && stage.clickable !== false);
          const isViewed = Boolean(viewedStageId && viewedStageId === stage.id);
          const connectorComplete =
            stage.status === 'completed' ||
            (stage.status === 'active' && idx < stages.length - 1 && stages[idx + 1]?.status === 'completed');

          const labelContent = (
            <>
              <StageGlyph status={stage.status} index={idx} compact={compact} />
              <span className="min-w-0 inline-flex items-center gap-1">
                <span
                  className={cn(
                    'truncate leading-none',
                    compact ? 'text-[11px]' : 'text-xs',
                    stage.status === 'active' || isViewed
                      ? 'font-semibold text-foreground'
                      : stage.status === 'completed'
                        ? 'font-medium text-foreground/85'
                        : stage.status === 'error'
                          ? 'font-medium text-signal-error'
                          : 'font-normal text-muted-foreground',
                  )}
                >
                  <span className="hidden sm:inline">{stage.label}</span>
                  <span className="sm:hidden">{stage.shortLabel ?? stage.label}</span>
                </span>
                {stage.meta && (
                  <span
                    className={cn(
                      'font-mono tabular-nums rounded px-1 py-px text-[10px] leading-tight shrink-0',
                      stage.status === 'active' || isViewed
                        ? 'bg-accent/12 text-accent'
                        : 'bg-recessed text-muted-foreground',
                    )}
                  >
                    {stage.meta}
                  </span>
                )}
              </span>
            </>
          );

          return (
            <li
              key={stage.id}
              data-testid={`stepper-stage-${stage.id}`}
              data-status={stage.status}
              aria-current={stage.status === 'active' ? 'step' : undefined}
              className={cn(
                'flex items-center min-w-0',
                !isLast && 'flex-1',
              )}
            >
              {isInteractive ? (
                <button
                  type="button"
                  onClick={() => onSelectStage?.(stage.id)}
                  title={stage.detail ? `${stage.label} — ${stage.detail}` : stage.label}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 transition-colors shrink-0 outline-none',
                    'hover:bg-recessed/80 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                    isViewed && 'bg-surface border border-border shadow-2xs',
                  )}
                >
                  {labelContent}
                </button>
              ) : (
                <div
                  title={stage.detail ? `${stage.label} — ${stage.detail}` : stage.label}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-1 py-0.5 shrink-0',
                    isViewed && 'bg-surface border border-border shadow-2xs px-1.5',
                  )}
                >
                  {labelContent}
                </div>
              )}

              {!isLast && (
                <div
                  aria-hidden="true"
                  className={cn(
                    'relative h-px flex-1 min-w-[12px] mx-1 rounded-full bg-border overflow-hidden',
                    compact ? 'max-w-[36px]' : 'max-w-[56px]',
                  )}
                >
                  <motion.div
                    initial={false}
                    animate={{
                      scaleX: connectorComplete ? 1 : stage.status === 'active' ? 0.5 : 0,
                    }}
                    transition={COUNCIL_MOTION.springSnappy}
                    style={{ transformOrigin: 'left center' }}
                    className={cn(
                      'absolute inset-0 rounded-full',
                      stage.status === 'error' ? 'bg-signal-error/70' : 'bg-accent/70',
                    )}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {elapsedLabel && (
        <span
          data-testid="progress-stepper-elapsed"
          className="font-mono text-[11px] text-muted-foreground tabular-nums shrink-0 pl-1"
        >
          {elapsedLabel}
        </span>
      )}
    </div>
  );
});
