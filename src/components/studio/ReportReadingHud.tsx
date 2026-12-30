import { memo, useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { COUNCIL_MOTION } from '../../design/motion';

export interface BreadcrumbHeadingItem {
  id: string;
  text: string;
  level: number;
}

/**
 * Formats quiet dynamic read-time pill text (`4 min left · 2,840 words`).
 */
export function computeReadTimeLabel(wordCount: number, readProgressPct: number): string {
  const safeWords = Math.max(0, Math.round(wordCount));
  const remainingFraction = Math.max(0, Math.min(1, 1 - readProgressPct / 100));
  const totalMinutes = Math.max(1, Math.ceil(safeWords / 230));
  const remainingMinutes = Math.max(1, Math.ceil(totalMinutes * remainingFraction));
  return `${remainingMinutes} min left · ${safeWords.toLocaleString()} words`;
}

export interface StickySectionBreadcrumbProps {
  trail: ReadonlyArray<BreadcrumbHeadingItem>;
  visible: boolean;
  onJumpToHeading: (headingId: string) => void;
}

/**
 * Single-line sticky section breadcrumb (`2. Methods › 2.3 Inclusion Criteria`) (#9).
 */
export const StickySectionBreadcrumb = memo(function StickySectionBreadcrumb({
  trail,
  visible,
  onJumpToHeading,
}: StickySectionBreadcrumbProps) {
  if (!visible || trail.length === 0) return null;

  return (
    <nav
      aria-label="Current manuscript section"
      data-testid="sticky-section-breadcrumb"
      className="print-hide sticky top-0 z-20 flex items-center gap-1 px-4 py-1.5 border-b border-hairline/70 bg-paper/92 backdrop-blur-xs text-[11.5px] text-ink-muted overflow-x-auto no-scrollbar"
    >
      {trail.map((item, idx) => {
        const isLast = idx === trail.length - 1;
        return (
          <span key={item.id} className="inline-flex items-center gap-1 shrink-0 max-w-[240px]">
            {idx > 0 && <ChevronRight className="size-3 text-ink-faint shrink-0" aria-hidden="true" />}
            <button
              type="button"
              onClick={() => onJumpToHeading(item.id)}
              className={`truncate rounded px-1 py-0.5 transition-colors hover:bg-recessed hover:text-ink ${
                isLast ? 'font-medium text-ink' : 'text-ink-muted'
              }`}
              title={`Jump to ${item.text}`}
            >
              {item.text}
            </button>
          </span>
        );
      })}
    </nav>
  );
});

export interface ReturnToParagraphPillProps {
  visible: boolean;
  onReturn: () => void;
  onDismiss: () => void;
}

/**
 * Discreet bottom-right `← Back to reading position (Alt+←)` pill shown for 6s
 * after citation or TOC jumps spanning > 1 viewport height (#16).
 */
export const ReturnToParagraphPill = memo(function ReturnToParagraphPill({
  visible,
  onReturn,
  onDismiss,
}: ReturnToParagraphPillProps) {
  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(onDismiss, 6000);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        onReturn();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [visible, onDismiss, onReturn]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          type="button"
          data-testid="return-to-paragraph-pill"
          initial={{ opacity: 0, y: 8, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.96 }}
          transition={COUNCIL_MOTION.springSnappy}
          onClick={onReturn}
          className="print-hide fixed bottom-16 right-5 z-[75] inline-flex items-center gap-1.5 rounded-full border border-hairline-strong bg-ink text-paper px-3 py-1.5 text-[11.5px] font-medium shadow-[var(--shadow-popover)] hover:opacity-95 transition-opacity"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          <span>Back to reading position</span>
          <kbd className="rounded bg-paper/15 px-1 py-0.5 font-mono text-[9.5px] text-paper/85">
            Alt+←
          </kbd>
        </motion.button>
      )}
    </AnimatePresence>
  );
});
