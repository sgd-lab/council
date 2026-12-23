import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/utils';

export type SpinnerSize = 'xs' | 'sm' | 'md';

export interface SpinnerProps {
  size?: SpinnerSize;
  className?: string;
  label?: string;
}

const SIZE_CLASS: Record<SpinnerSize, string> = {
  xs: 'size-3',
  sm: 'size-3.5',
  md: 'size-4',
};

/**
 * Canonical stepped duty-cycled spinner primitive.
 * Automatically pauses when document is hidden/off-screen via `--visible-animation-state`.
 */
export function Spinner({ size = 'sm', className, label }: SpinnerProps) {
  return (
    <Loader2
      data-slot="spinner"
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn('shrink-0 council-spinner-step', SIZE_CLASS[size], className)}
    />
  );
}
