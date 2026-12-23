import { AlertTriangle, X } from 'lucide-react';
import {
  mapActionableError,
  type ActionableErrorDescriptor,
  type ActionableFixKind,
} from '../council/actionableErrors';

export interface ActionableErrorBannerProps {
  error: unknown;
  fallbackMessage?: string;
  handlers?: Partial<Record<ActionableFixKind, () => void>>;
  onDismiss?: () => void;
  className?: string;
  testId?: string;
}

export function ActionableErrorBanner({
  error,
  fallbackMessage,
  handlers,
  onDismiss,
  className = '',
  testId = 'actionable-error-banner',
}: ActionableErrorBannerProps) {
  if (!error) return null;

  const descriptor: ActionableErrorDescriptor = mapActionableError(error, fallbackMessage);
  const isWarn = descriptor.severity === 'warn';
  const primaryHandler = descriptor.fixAction ? handlers?.[descriptor.fixAction] : undefined;
  const secondaryHandler = descriptor.secondaryFixAction
    ? handlers?.[descriptor.secondaryFixAction]
    : undefined;

  return (
    <div
      role="alert"
      data-testid={testId}
      data-error-code={descriptor.code}
      className={`rounded-xl border px-3.5 py-2.5 text-[12px] flex flex-wrap items-start justify-between gap-3 ${
        isWarn
          ? 'bg-warn-tint border-warn-border text-ink'
          : 'bg-error-tint border-error-border text-ink'
      } ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <AlertTriangle
          className={`w-4 h-4 shrink-0 mt-0.5 ${isWarn ? 'text-signal-warn' : 'text-signal-error'}`}
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-ink">{descriptor.title}</span>
            {descriptor.code !== 'unknown' && (
              <span
                className={`font-mono tabular-nums text-[10px] px-1.5 py-0.5 rounded border ${
                  isWarn
                    ? 'border-warn-border bg-paper text-signal-warn'
                    : 'border-error-border bg-paper text-signal-error'
                }`}
              >
                {descriptor.code}
              </span>
            )}
          </div>
          <p className="text-ink-secondary leading-snug break-words">{descriptor.message}</p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {primaryHandler && descriptor.fixLabel && (
          <button
            type="button"
            onClick={primaryHandler}
            data-testid={`${testId}-primary-action`}
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap"
          >
            {descriptor.fixLabel}
          </button>
        )}
        {secondaryHandler && descriptor.secondaryFixLabel && (
          <button
            type="button"
            onClick={secondaryHandler}
            data-testid={`${testId}-secondary-action`}
            className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap"
          >
            {descriptor.secondaryFixLabel}
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-paper/60 transition-colors"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
