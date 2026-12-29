import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  /** Render a static muted block with no shimmer sweep. */
  staticBlock?: boolean;
}

/**
 * Editorial layout-matched loading skeleton primitive.
 * Uses a restrained directional shimmer sweep that degrades to a calm
 * static placeholder when `prefers-reduced-motion: reduce` is active.
 */
export function Skeleton({
  className,
  staticBlock = false,
  ...props
}: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      data-slot="skeleton"
      className={cn(
        'rounded-lg bg-recessed/85 border border-border/45',
        !staticBlock && 'skeleton-shimmer',
        className,
      )}
      {...props}
    />
  );
}
