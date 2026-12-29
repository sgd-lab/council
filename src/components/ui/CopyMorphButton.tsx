import { Check, Copy } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';

export interface CopyMorphButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  /** Text or getter returning text to copy. */
  text: string | (() => string);
  /** Accessible label for the copy action & polite aria-live announcement. */
  label?: string;
  /** Label shown at rest (omit for icon-only button). */
  idleText?: string;
  /** Label shown during copied morph state. */
  copiedText?: string;
  /** Icon size class (default `size-3.5`). */
  iconClassName?: string;
  /** Optional callback fired after a successful copy. */
  onCopied?: () => void;
}

/**
 * Universal `Copy -> ✓ Copied` morphing button (1600ms auto-reset + polite aria-live).
 */
export function CopyMorphButton({
  text,
  label = 'Copy',
  idleText,
  copiedText = 'Copied',
  iconClassName = 'size-3.5',
  onCopied,
  className,
  title,
  ...props
}: CopyMorphButtonProps) {
  const { copied, liveMessage, copy } = useCopyFeedback();

  return (
    <>
      <button
        type="button"
        data-copied={copied ? 'true' : 'false'}
        aria-label={copied ? `${label} copied` : label}
        title={title ?? (copied ? copiedText : label)}
        onClick={async (e) => {
          e.stopPropagation();
          const value = typeof text === 'function' ? text() : text;
          const ok = await copy(value, label);
          if (ok) onCopied?.();
        }}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-md transition-colors duration-150',
          copied ? 'text-signal-done' : 'text-ink-muted hover:text-ink',
          className,
        )}
        {...props}
      >
        <span className="relative inline-flex items-center justify-center">
          <Copy
            className={cn(
              iconClassName,
              'transition-all duration-150',
              copied ? 'opacity-0 scale-75' : 'opacity-100 scale-100',
            )}
            aria-hidden="true"
          />
          <Check
            className={cn(
              iconClassName,
              'absolute inset-0 transition-all duration-150',
              copied ? 'opacity-100 scale-100' : 'opacity-0 scale-75',
            )}
            aria-hidden="true"
          />
        </span>
        {(idleText || copiedText) && idleText !== undefined && (
          <span className="text-[11.5px] font-medium leading-none">
            {copied ? copiedText : idleText}
          </span>
        )}
      </button>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </span>
    </>
  );
}
