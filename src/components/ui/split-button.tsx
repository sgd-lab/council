import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Spinner } from './spinner';

export type SplitButtonVariant = 'default' | 'outline' | 'secondary';
export type SplitButtonSize = 'xs' | 'sm' | 'md';

export interface SplitButtonProps {
  label: ReactNode;
  icon?: ReactNode;
  onPrimaryClick: () => void;
  onMenuToggle: () => void;
  menuOpen: boolean;
  primaryAriaLabel?: string;
  menuAriaLabel?: string;
  primaryTitle?: string;
  menuTitle?: string;
  variant?: SplitButtonVariant;
  size?: SplitButtonSize;
  loading?: boolean;
  disabled?: boolean;
  primaryTestId?: string;
  menuTestId?: string;
  className?: string;
  /** Optional responsive hide class for the primary label text on ultra-compact toolbars. */
  labelClassName?: string;
}

const HEIGHT_CLASS: Record<SplitButtonSize, { main: string; caret: string }> = {
  xs: { main: 'h-7 px-2.5 text-[11.5px] gap-1.5', caret: 'h-7 px-1.5' },
  sm: { main: 'h-8 px-3 text-xs gap-1.5', caret: 'h-8 px-2' },
  md: { main: 'h-9 px-3.5 text-[13px] gap-2', caret: 'h-9 px-2.5' },
};

const VARIANT_WRAPPER: Record<SplitButtonVariant, string> = {
  default:
    'border-primary bg-primary text-primary-foreground shadow-xs',
  outline:
    'surface-bevel border-border-strong bg-surface text-foreground shadow-xs',
  secondary:
    'border-border bg-recessed text-foreground',
};

const VARIANT_HOVER: Record<SplitButtonVariant, string> = {
  default: 'hover:bg-primary/90',
  outline: 'hover:bg-recessed',
  secondary: 'hover:bg-surface',
};

const VARIANT_DIVIDER: Record<SplitButtonVariant, string> = {
  default: 'bg-primary-foreground/25',
  outline: 'bg-border-strong/70',
  secondary: 'bg-border-strong/60',
};

/**
 * Tactile Split Button: primary half triggers the default or last-used action immediately;
 * adjacent chevron half opens the full options menu without double-click friction.
 */
export function SplitButton({
  label,
  icon,
  onPrimaryClick,
  onMenuToggle,
  menuOpen,
  primaryAriaLabel,
  menuAriaLabel = 'More options',
  primaryTitle,
  menuTitle,
  variant = 'outline',
  size = 'xs',
  loading = false,
  disabled = false,
  primaryTestId,
  menuTestId,
  className,
  labelClassName,
}: SplitButtonProps) {
  const sizing = HEIGHT_CLASS[size];

  return (
    <div
      data-slot="split-button"
      className={cn(
        'inline-flex items-stretch rounded-lg border overflow-hidden select-none shrink-0 transition-colors',
        VARIANT_WRAPPER[variant],
        disabled && 'opacity-50 pointer-events-none',
        className,
      )}
    >
      <button
        type="button"
        disabled={disabled || loading}
        onClick={onPrimaryClick}
        aria-label={primaryAriaLabel}
        title={primaryTitle}
        data-testid={primaryTestId}
        className={cn(
          'inline-flex items-center justify-center font-medium whitespace-nowrap transition-colors outline-none',
          'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
          sizing.main,
          VARIANT_HOVER[variant],
        )}
      >
        {loading ? (
          <Spinner size="xs" className="shrink-0" />
        ) : (
          icon && <span className="shrink-0 inline-flex items-center">{icon}</span>
        )}
        <span className={cn('truncate', labelClassName)}>{label}</span>
      </button>

      <span
        aria-hidden="true"
        className={cn('w-px shrink-0 my-1', VARIANT_DIVIDER[variant])}
      />

      <button
        type="button"
        disabled={disabled}
        onClick={onMenuToggle}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-label={menuAriaLabel}
        title={menuTitle}
        data-testid={menuTestId}
        className={cn(
          'inline-flex items-center justify-center transition-colors outline-none',
          'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
          sizing.caret,
          VARIANT_HOVER[variant],
          menuOpen &&
            (variant === 'default'
              ? 'bg-primary/80'
              : 'bg-recessed text-foreground'),
        )}
      >
        <ChevronDown
          className={cn(
            'size-3.5 opacity-80 transition-transform duration-150',
            menuOpen && 'rotate-180',
          )}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}
