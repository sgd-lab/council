import { useId, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface FormFieldProps {
  label: ReactNode;
  htmlFor?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string | null;
  className?: string;
  children: (binding: {
    id: string;
    'aria-invalid'?: true;
    'aria-describedby'?: string;
  }) => ReactNode;
}

/**
 * Accessible form field wrapper pairing label, helper hint, and inline on-blur validation
 * message directly beneath the control via `aria-invalid` and `aria-describedby`.
 */
export function FormField({
  label,
  htmlFor,
  required = false,
  hint,
  error,
  className,
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const fieldId = htmlFor ?? generatedId;
  const errorId = `${fieldId}-error`;
  const hintId = `${fieldId}-hint`;

  const describedBy = error ? errorId : hint ? hintId : undefined;

  return (
    <div data-slot="form-field" className={cn('space-y-1.5', className)}>
      <label
        htmlFor={fieldId}
        className="flex items-center gap-1 text-xs font-medium text-muted-foreground"
      >
        <span>{label}</span>
        {required && (
          <span aria-hidden="true" className="text-signal-error">
            *
          </span>
        )}
      </label>

      {children({
        id: fieldId,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': describedBy,
      })}

      {error ? (
        <p
          id={errorId}
          role="alert"
          data-testid={`${fieldId}-error`}
          className="flex items-start gap-1.5 text-[11.5px] text-signal-error leading-snug"
        >
          <AlertCircle className="size-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={hintId} className="text-[11.5px] text-muted-foreground leading-snug">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
