import { memo, useEffect } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface IssueStepperBarProps {
  total: number;
  currentIndex: number;
  label?: string;
  onStep: (nextIndex: number) => void;
  className?: string;
}

/**
 * Unified sticky `Issue 2 of 11 ◀ ▶` stepper with `Alt+]` / `Alt+[` shortcuts (#38)
 * shared across Draft Audit, Quote Guard, and Term Drift panels.
 */
export const IssueStepperBar = memo(function IssueStepperBar({
  total,
  currentIndex,
  label = 'Issue',
  onStep,
  className = '',
}: IssueStepperBarProps) {
  useEffect(() => {
    if (total <= 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === ']') {
        e.preventDefault();
        onStep((currentIndex + 1) % total);
      } else if (e.key === '[') {
        e.preventDefault();
        onStep((currentIndex - 1 + total) % total);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentIndex, onStep, total]);

  if (total <= 0) return null;
  const clamped = Math.max(0, Math.min(total - 1, currentIndex));

  return (
    <div
      data-testid="issue-stepper-bar"
      className={`sticky top-0 z-10 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-hairline bg-desk/90 backdrop-blur-xs text-[11.5px] ${className}`}
    >
      <span className="font-mono tabular-nums text-ink-secondary">
        {label} <strong className="text-ink">{clamped + 1}</strong> of {total}
      </span>
      <div className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => onStep((clamped - 1 + total) % total)}
          aria-label={`Previous ${label.toLowerCase()} (Alt+[)`}
          title="Previous issue (Alt+[)"
          className="p-1 rounded-md border border-hairline bg-paper text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onStep((clamped + 1) % total)}
          aria-label={`Next ${label.toLowerCase()} (Alt+])`}
          title="Next issue (Alt+])"
          className="p-1 rounded-md border border-hairline bg-paper text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});
