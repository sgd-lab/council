import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  compact?: boolean;
  bordered?: boolean;
  className?: string;
  'data-testid'?: string;
}

/**
 * Actionable Empty State primitive: gives every empty view (Library, Sessions, Chat, Studio,
 * Matrix, Skills, Search results) calm editorial typography, a restrained icon vessel, and a clear next-step CTA.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  secondaryAction,
  compact = false,
  bordered = false,
  className,
  'data-testid': testId,
}: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      data-testid={testId}
      className={cn(
        'flex flex-col items-center justify-center text-center mx-auto',
        compact ? 'px-4 py-6 max-w-xs gap-2' : 'px-6 py-10 max-w-md gap-3',
        bordered && 'rounded-2xl border border-border bg-surface/75',
        className,
      )}
    >
      {icon && (
        <div
          aria-hidden="true"
          className={cn(
            'rounded-xl border border-border bg-desk/90 text-muted-foreground inline-flex items-center justify-center shadow-2xs',
            compact ? 'size-9' : 'size-11',
          )}
        >
          {icon}
        </div>
      )}

      <div className={cn('space-y-1', compact ? 'max-w-[240px]' : 'max-w-sm')}>
        <h2
          className={cn(
            'font-editorial font-medium text-foreground text-balance leading-snug',
            compact ? 'text-[14.5px]' : 'text-[18px]',
          )}
        >
          {title}
        </h2>
        {description && (
          <p
            className={cn(
              'text-muted-foreground leading-relaxed',
              compact ? 'text-[11.5px]' : 'text-[13px]',
            )}
          >
            {description}
          </p>
        )}
      </div>

      {(action || secondaryAction) && (
        <div className={cn('flex flex-wrap items-center justify-center gap-2', compact ? 'pt-1' : 'pt-1.5')}>
          {action}
          {secondaryAction}
        </div>
      )}
    </div>
  );
}
