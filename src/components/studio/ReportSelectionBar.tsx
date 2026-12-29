import { memo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { BookMarked, CheckCircle2, MessageSquarePlus, Sparkles, Scissors } from 'lucide-react';

export type SelectionActionKind = 'explain' | 'verify' | 'cite' | 'tighten' | 'comment';

export interface ReportSelectionBarProps {
  rect: { left: number; top: number; bottom: number; width: number } | null;
  selectedText: string;
  onAction: (action: SelectionActionKind, selectedText: string) => void;
  onDismiss: () => void;
}

const SELECTION_ACTIONS: ReadonlyArray<{
  id: SelectionActionKind;
  label: string;
  mnemonic?: string;
  icon: typeof Sparkles;
}> = [
  { id: 'explain', label: 'Explain', icon: Sparkles },
  { id: 'verify', label: 'Verify', mnemonic: 'V', icon: CheckCircle2 },
  { id: 'cite', label: 'Cite', mnemonic: 'C', icon: BookMarked },
  { id: 'tighten', label: 'Tighten', mnemonic: 'T', icon: Scissors },
  { id: 'comment', label: 'Comment', icon: MessageSquarePlus },
];

/**
 * Viewport-aware floating selection bar (#13) with single-key mnemonics (V, C, T)
 * that automatically flips below the selection when near the top of the viewport.
 */
export const ReportSelectionBar = memo(function ReportSelectionBar({
  rect,
  selectedText,
  onAction,
  onDismiss,
}: ReportSelectionBarProps) {
  useEffect(() => {
    if (!rect || !selectedText) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Escape') {
        onDismiss();
        return;
      }
      const lower = e.key.toLowerCase();
      if (lower === 'v') {
        e.preventDefault();
        onAction('verify', selectedText);
      } else if (lower === 'c') {
        e.preventDefault();
        onAction('cite', selectedText);
      } else if (lower === 't') {
        e.preventDefault();
        onAction('tighten', selectedText);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onAction, onDismiss, rect, selectedText]);

  if (!rect || !selectedText.trim()) return null;

  const flipBelow = rect.top < 110;
  const top = flipBelow ? rect.bottom + 8 : Math.max(8, rect.top - 42);
  const centerX = rect.left + rect.width / 2;
  const left =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(window.innerWidth - 340, centerX - 165))
      : centerX;

  const bar = (
    <div
      role="toolbar"
      aria-label="Text selection actions"
      data-testid="report-selection-bar"
      data-side={flipBelow ? 'bottom' : 'top'}
      style={{ top, left }}
      className="print-hide fixed z-[86] inline-flex items-center gap-0.5 rounded-xl border border-hairline-strong popover-surface px-1.5 py-1 shadow-[var(--shadow-popover)]"
      onMouseDown={(e) => e.preventDefault()}
    >
      {SELECTION_ACTIONS.map(({ id, label, mnemonic, icon: Icon }) => (
        <button
          key={id}
          type="button"
          data-testid={`selection-action-${id}`}
          onClick={() => onAction(id, selectedText)}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink-secondary hover:bg-recessed hover:text-ink transition-colors"
        >
          <Icon className="size-3 text-accent shrink-0" aria-hidden="true" />
          <span>{label}</span>
          {mnemonic && (
            <kbd className="ml-0.5 rounded border border-hairline bg-desk px-1 font-mono text-[9px] text-ink-faint">
              {mnemonic}
            </kbd>
          )}
        </button>
      ))}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(bar, document.body) : bar;
});
