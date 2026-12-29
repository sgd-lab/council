import type { KeyboardEvent, ReactNode } from 'react';
import { motion } from 'motion/react';
import { COUNCIL_MOTION } from '../../design/motion';
import { cn } from '../../lib/utils';
import { Tooltip } from './tooltip';

export interface SegmentedControlOption<T extends string> {
  value: T;
  label: string;
  ariaLabel?: string;
  tooltip?: ReactNode;
  icon?: ReactNode;
  badge?: string | number;
  disabled?: boolean;
  testId?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedControlOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** Accessible label for the radiogroup. */
  ariaLabel: string;
  /** Unique Framer Motion layoutId for the sliding thumb. */
  layoutId: string;
  size?: 'xs' | 'sm' | 'md';
  iconOnly?: boolean;
  fullWidth?: boolean;
  className?: string;
  'data-testid'?: string;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', { track: string; item: string; iconOnly: string }> = {
  xs: {
    track: 'p-0.5 rounded-lg',
    item: 'h-6 px-2 text-[11px] rounded-md',
    iconOnly: 'h-6 w-7 rounded-md',
  },
  sm: {
    track: 'p-0.5 rounded-lg',
    item: 'h-7 px-2.5 text-xs rounded-md',
    iconOnly: 'h-7 w-8 rounded-md',
  },
  md: {
    track: 'p-1 rounded-xl',
    item: 'h-8 px-3 text-xs rounded-lg',
    iconOnly: 'h-8 w-9 rounded-lg',
  },
};

/**
 * Tactile Segmented Control reserved strictly for switching view or representation
 * of the same data (2-4 mutually exclusive options) with a single sliding thumb.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  layoutId,
  size = 'sm',
  iconOnly = false,
  fullWidth = false,
  className,
  'data-testid': testId,
}: SegmentedControlProps<T>) {
  const sizing = SIZE_CLASSES[size];

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    if (options.length <= 1) return;
    const enabledIndices = options
      .map((opt, idx) => (opt.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (enabledIndices.length <= 1) return;

    const pos = enabledIndices.indexOf(currentIdx);
    let nextIdx: number | null = null;

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      nextIdx = enabledIndices[(pos + 1) % enabledIndices.length]!;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      nextIdx = enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length]!;
    } else if (e.key === 'Home') {
      e.preventDefault();
      nextIdx = enabledIndices[0]!;
    } else if (e.key === 'End') {
      e.preventDefault();
      nextIdx = enabledIndices[enabledIndices.length - 1]!;
    }

    if (nextIdx !== null) {
      const target = options[nextIdx];
      if (target) {
        onChange(target.value);
        const parent = e.currentTarget.closest('[role="radiogroup"]');
        const nextBtn = parent?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIdx];
        nextBtn?.focus();
      }
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-slot="segmented-control"
      data-testid={testId}
      className={cn(
        'inline-flex items-center gap-0.5 bg-recessed/80 border border-border select-none',
        sizing.track,
        fullWidth && 'w-full',
        className,
      )}
    >
      {options.map((opt, idx) => {
        const active = opt.value === value;
        const buttonEl = (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={opt.ariaLabel ?? opt.label}
            tabIndex={active ? 0 : -1}
            disabled={opt.disabled}
            data-testid={opt.testId}
            data-active={active ? 'true' : undefined}
            onClick={() => {
              if (!opt.disabled) onChange(opt.value);
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={cn(
              'relative inline-flex items-center justify-center gap-1.5 font-medium whitespace-nowrap transition-colors outline-none',
              'focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              'disabled:opacity-45 disabled:pointer-events-none',
              iconOnly ? sizing.iconOnly : sizing.item,
              fullWidth && 'flex-1',
              active
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={COUNCIL_MOTION.springSnappy}
                aria-hidden="true"
                className={cn(
                  'absolute inset-0 bg-surface border border-border-strong/55 shadow-2xs',
                  size === 'md' ? 'rounded-lg' : 'rounded-md',
                )}
              />
            )}
            <span className="relative z-10 inline-flex items-center justify-center gap-1.5 min-w-0">
              {opt.icon && <span className="shrink-0 inline-flex items-center">{opt.icon}</span>}
              {!iconOnly && <span className="truncate">{opt.label}</span>}
              {!iconOnly && opt.badge !== undefined && (
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                  {opt.badge}
                </span>
              )}
            </span>
          </button>
        );

        if (opt.tooltip) {
          return (
            <Tooltip key={opt.value} content={opt.tooltip}>
              {buttonEl}
            </Tooltip>
          );
        }

        return buttonEl;
      })}
    </div>
  );
}
