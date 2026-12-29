import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { StatusTone } from '../../design/statusAndOptimisticHelpers';
import { cn } from '../../lib/utils';

export interface StatusBannerProps {
  tone?: StatusTone;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** When provided, renders an explicit manual close button (`×`). Persistent banners never auto-dismiss. */
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
  'data-testid'?: string;
}

const TONE_META: Record<
  StatusTone,
  {
    wrapper: string;
    icon: typeof Info;
    iconClass: string;
    role: 'status' | 'alert';
  }
> = {
  info: {
    wrapper: 'border-accent/25 bg-accent-tint/55 text-foreground',
    icon: Info,
    iconClass: 'text-accent',
    role: 'status',
  },
  success: {
    wrapper: 'border-done-border bg-done-tint/70 text-foreground',
    icon: CheckCircle2,
    iconClass: 'text-signal-done',
    role: 'status',
  },
  warn: {
    wrapper: 'border-warn-border bg-warn-tint/75 text-foreground',
    icon: AlertTriangle,
    iconClass: 'text-signal-warn',
    role: 'status',
  },
  error: {
    wrapper: 'border-error-border bg-error-tint/80 text-foreground',
    icon: AlertCircle,
    iconClass: 'text-signal-error',
    role: 'alert',
  },
};

/**
 * Full-width persistent system banner for critical conditions (Air-Gap active, missing keys,
 * budget cap warning, or sync notices). Stays visible until explicitly dismissed via `×`.
 */
export function StatusBanner({
  tone = 'info',
  title,
  description,
  action,
  onDismiss,
  dismissLabel = 'Dismiss banner',
  className,
  'data-testid': testId,
}: StatusBannerProps) {
  const meta = TONE_META[tone];
  const Icon = meta.icon;

  return (
    <div
      role={meta.role}
      data-slot="status-banner"
      data-tone={tone}
      data-testid={testId}
      className={cn(
        'w-full rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs transition-colors',
        meta.wrapper,
        className,
      )}
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <Icon className={cn('size-4 shrink-0 mt-0.5', meta.iconClass)} aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <div className="font-semibold text-foreground leading-snug">{title}</div>
          {description && (
            <div className="text-[11.5px] text-ink-secondary leading-snug break-words">
              {description}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {action}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={dismissLabel}
            data-testid={testId ? `${testId}-dismiss` : 'status-banner-dismiss'}
            className="size-7 rounded-lg inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface/60 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
