import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-md border px-1.5 py-[3px] text-[11px] font-medium leading-none tracking-[0.005em] whitespace-nowrap select-none tabular-nums transition-colors',
  {
    defaultVariants: {
      variant: 'default',
    },
    variants: {
      variant: {
        default: 'border-border bg-recessed/85 text-muted-foreground',
        accent: 'border-accent/25 bg-accent-tint text-accent',
        done: 'border-done-border bg-done-tint text-signal-done',
        warn: 'border-warn-border bg-warn-tint text-signal-warn',
        error: 'border-error-border bg-error-tint text-signal-error',
        new: 'border-accent/30 bg-accent-tint text-accent font-semibold',
        count:
          'min-w-[1.25rem] justify-center rounded-full border-border bg-recessed px-1.5 font-mono text-[10.5px] text-ink-secondary',
        outline: 'border-border-strong bg-transparent text-muted-foreground',
        ink: 'border-foreground bg-foreground text-surface',
      },
    },
  },
);

const DOT_TONE_CLASS: Record<NonNullable<VariantProps<typeof badgeVariants>['variant']>, string> = {
  default: 'bg-muted-foreground',
  accent: 'bg-accent',
  done: 'bg-signal-done',
  warn: 'bg-signal-warn',
  error: 'bg-signal-error',
  new: 'bg-accent',
  count: 'bg-ink-secondary',
  outline: 'bg-muted-foreground',
  ink: 'bg-surface',
};

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  /** Renders a crisp status indicator dot inside the non-interactive badge. */
  dot?: boolean;
}

/**
 * Non-interactive modern status and count badge.
 * Reserved strictly for live statuses, counts, and meaningful badges (not clickable buttons).
 */
export function Badge({ className, variant = 'default', dot = false, children, ...props }: BadgeProps) {
  const resolvedVariant = variant ?? 'default';
  return (
    <span
      data-slot="badge"
      data-variant={resolvedVariant}
      className={cn(badgeVariants({ variant: resolvedVariant }), className)}
      {...props}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn('size-1.5 rounded-full shrink-0', DOT_TONE_CLASS[resolvedVariant])}
        />
      )}
      {children}
    </span>
  );
}

export { badgeVariants };
