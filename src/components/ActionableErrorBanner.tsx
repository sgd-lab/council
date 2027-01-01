import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, X } from 'lucide-react';
import {
  mapActionableError,
  type ActionableErrorDescriptor,
  type ActionableFixKind,
} from '../council/actionableErrors';
import { Button, Spinner } from './ui';

export interface ActionableErrorBannerProps {
  error: unknown;
  fallbackMessage?: string;
  handlers?: Partial<Record<ActionableFixKind, () => void>>;
  onDismiss?: () => void;
  retrying?: boolean;
  className?: string;
  testId?: string;
}

export function ActionableErrorBanner({
  error,
  fallbackMessage,
  handlers,
  onDismiss,
  retrying = false,
  className = '',
  testId = 'actionable-error-banner',
}: ActionableErrorBannerProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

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
      className={`rounded-xl border border-border bg-surface px-3.5 py-2.5 text-xs text-foreground flex flex-wrap items-start justify-between gap-3 ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <AlertTriangle
          className={`w-4 h-4 shrink-0 mt-0.5 ${isWarn ? 'text-signal-warn' : 'text-signal-error'}`}
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-foreground">{descriptor.title}</span>
            {descriptor.code !== 'unknown' && (
              <span
                className={`font-mono tabular-nums text-[10.5px] ${
                  isWarn ? 'text-signal-warn' : 'text-signal-error'
                }`}
              >
                {descriptor.code}
              </span>
            )}
          </div>
          <p className="text-muted-foreground leading-snug break-words">{descriptor.message}</p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {primaryHandler && descriptor.fixLabel && (
          <Button
            type="button"
            variant="primary"
            size="xs"
            disabled={retrying}
            onClick={primaryHandler}
            data-testid={`${testId}-primary-action`}
            className="gap-1.5"
          >
            {retrying && <Spinner size="xs" />}
            {descriptor.fixLabel}
          </Button>
        )}
        {secondaryHandler && descriptor.secondaryFixLabel && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={secondaryHandler}
            data-testid={`${testId}-secondary-action`}
          >
            {descriptor.secondaryFixLabel}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => {
            const payload = `[${descriptor.code}] ${descriptor.title}: ${descriptor.message}`;
            void navigator.clipboard?.writeText(payload).then(() => {
              setCopied(true);
              if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
              copyTimerRef.current = window.setTimeout(() => {
                setCopied(false);
                copyTimerRef.current = null;
              }, 1500);
            }).catch(() => {});
          }}
          aria-label={copied ? 'Copied error details' : 'Copy error details'}
          title={copied ? 'Copied' : 'Copy error details'}
          className="text-muted-foreground hover:text-foreground"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
        </Button>
        {onDismiss && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}
