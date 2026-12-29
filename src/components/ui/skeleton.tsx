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

export interface HairlineProgressProps extends HTMLAttributes<HTMLDivElement> {
  /** Progress percentage 0..100; omit for calm indeterminate hairline sweep. */
  percent?: number;
}

/**
 * Calm 2px editorial hairline progress indicator (replaces jarring spinners/pulse blobs).
 */
export function HairlineProgress({
  percent,
  className,
  ...props
}: HairlineProgressProps) {
  const clamped =
    typeof percent === 'number' && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, percent))
      : null;

  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped !== null ? Math.round(clamped) : undefined}
      data-slot="hairline-progress"
      className={cn('relative h-[2px] w-full overflow-hidden bg-hairline/40', className)}
      {...props}
    >
      {clamped !== null ? (
        <div
          className="h-full bg-accent transition-[width] duration-150 ease-out"
          style={{ width: `${clamped}%` }}
        />
      ) : (
        <div className="h-full w-1/3 bg-accent/80 skeleton-shimmer" />
      )}
    </div>
  );
}
