import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap transition-colors',
  {
    defaultVariants: {
      variant: 'default',
    },
    variants: {
      variant: {
        default: 'border-hairline bg-recessed text-ink-secondary',
        accent: 'border-accent/30 bg-accent-tint text-accent',
        done: 'border-done-border bg-done-tint text-signal-done',
        warn: 'border-warn-border bg-warn-tint text-signal-warn',
        error: 'border-error-border bg-error-tint text-signal-error',
        outline: 'border-hairline-strong bg-transparent text-ink-secondary',
        ink: 'border-ink bg-ink text-paper',
      },
    },
  },
);

export type BadgeProps = HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>;

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { badgeVariants };
