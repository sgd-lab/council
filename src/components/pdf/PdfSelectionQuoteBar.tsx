import { memo } from 'react';
import { createPortal } from 'react-dom';
import { Highlighter, MessageSquare, NotebookPen, Quote } from 'lucide-react';

export type PdfSelectionAction = 'quote' | 'paraphrase' | 'ask' | 'highlight';

export interface PdfSelectionQuoteBarProps {
  rect: { left: number; top: number; bottom: number; width: number } | null;
  selectedText: string;
  pageNumber: number;
  onAction: (action: PdfSelectionAction, text: string, pageNumber: number) => void;
}

/**
 * Floating PDF text-selection toolbar (#18):
 * `Quote with Citation`, `Paraphrase Note`, `Ask Council`, `Highlight`.
 */
export const PdfSelectionQuoteBar = memo(function PdfSelectionQuoteBar({
  rect,
  selectedText,
  pageNumber,
  onAction,
}: PdfSelectionQuoteBarProps) {
  if (!rect || !selectedText.trim()) return null;

  const flipBelow = rect.top < 96;
  const top = flipBelow ? rect.bottom + 8 : Math.max(8, rect.top - 42);
  const left =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(window.innerWidth - 390, rect.left + rect.width / 2 - 190))
      : rect.left;

  const bar = (
    <div
      role="toolbar"
      aria-label="PDF selection actions"
      data-testid="pdf-selection-quote-bar"
      style={{ top, left }}
      onMouseDown={(e) => e.preventDefault()}
      className="print-hide fixed z-[88] inline-flex items-center gap-0.5 rounded-xl border border-hairline-strong popover-surface px-1.5 py-1 shadow-[var(--shadow-popover)]"
    >
      <button
        type="button"
        data-testid="pdf-quote-into-draft-btn"
        onClick={() => onAction('quote', selectedText, pageNumber)}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink hover:bg-accent-tint hover:text-accent transition-colors"
      >
        <Quote className="size-3 text-accent shrink-0" aria-hidden="true" />
        <span>Quote with Citation</span>
      </button>
      <button
        type="button"
        onClick={() => onAction('paraphrase', selectedText, pageNumber)}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink-secondary hover:bg-recessed hover:text-ink transition-colors"
      >
        <NotebookPen className="size-3 shrink-0" aria-hidden="true" />
        <span>Paraphrase</span>
      </button>
      <button
        type="button"
        onClick={() => onAction('ask', selectedText, pageNumber)}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink-secondary hover:bg-recessed hover:text-ink transition-colors"
      >
        <MessageSquare className="size-3 shrink-0" aria-hidden="true" />
        <span>Ask Council</span>
      </button>
      <button
        type="button"
        onClick={() => onAction('highlight', selectedText, pageNumber)}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink-secondary hover:bg-recessed hover:text-ink transition-colors"
      >
        <Highlighter className="size-3 text-signal-warn shrink-0" aria-hidden="true" />
        <span>Highlight</span>
      </button>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(bar, document.body) : bar;
});
