import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap transition-colors',
  {
    defaultVariants: {
      variant: 'default',
    },
    variants: {
      variant: {
        default: 'border-border bg-recessed text-muted-foreground',
        accent: 'border-border bg-recessed text-accent',
        done: 'border-border bg-recessed text-signal-done',
        warn: 'border-border bg-recessed text-signal-warn',
        error: 'border-border bg-recessed text-signal-error',
        outline: 'border-border-strong bg-transparent text-muted-foreground',
        ink: 'border-foreground bg-foreground text-surface',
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
