import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, BookOpen, EyeOff, Plus, X } from 'lucide-react';
import {
  TERM_COMPATIBILITY_META,
  type TermDriftWarning,
} from '../../council/termDriftTypes';
import { Button } from '../ui';

export interface TermDriftPopoverProps {
  warning: TermDriftWarning;
  anchorRect: DOMRect;
  onInsertQualifier: (warning: TermDriftWarning) => void;
  onIgnoreSentence: (warning: TermDriftWarning) => void;
  onOpenSourcePdf: (warning: TermDriftWarning) => void;
  onClose: () => void;
  onPointerEnterPopover?: () => void;
  onPointerLeavePopover?: () => void;
}

const COMPAT_BADGE_CLASSES: Record<
  TermDriftWarning['compatibility'],
  { bg: string; text: string; border: string }
> = {
  incompatible: {
    bg: 'bg-error-tint',
    text: 'text-signal-error',
    border: 'border-error-border',
  },
  narrower: {
    bg: 'bg-warn-tint',
    text: 'text-signal-warn',
    border: 'border-warn-border',
  },
  broader: {
    bg: 'bg-warn-tint',
    text: 'text-signal-warn',
    border: 'border-warn-border',
  },
};

export function TermDriftPopover({
  warning,
  anchorRect,
  onInsertQualifier,
  onIgnoreSentence,
  onOpenSourcePdf,
  onClose,
  onPointerEnterPopover,
  onPointerLeavePopover,
}: TermDriftPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if ((target as HTMLElement)?.closest?.('[data-term-drift-id]')) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose]);

  const width = Math.min(410, typeof window !== 'undefined' ? window.innerWidth - 24 : 410);
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const spaceBelow = vh - anchorRect.bottom;
  const flipAbove = spaceBelow < 320 && anchorRect.top > spaceBelow;
  const left = Math.max(12, Math.min(vw - width - 12, anchorRect.left));
  const top = flipAbove ? Math.max(12, anchorRect.top - 8) : Math.min(vh - 20, anchorRect.bottom + 8);

  const meta = TERM_COMPATIBILITY_META[warning.compatibility];
  const badgeStyle = COMPAT_BADGE_CLASSES[warning.compatibility];

  const content = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`Construct drift warning for ${warning.term}`}
      data-testid="term-drift-popover"
      data-term-drift-popover="true"
      onMouseEnter={onPointerEnterPopover}
      onMouseLeave={onPointerLeavePopover}
      style={{
        position: 'fixed',
        left,
        top,
        width,
        maxHeight: Math.max(180, Math.min(480, flipAbove ? anchorRect.top - 20 : vh - anchorRect.bottom - 20)),
        transform: flipAbove ? 'translateY(-100%)' : undefined,
      }}
      className="z-[60] overflow-y-auto overscroll-contain popover-surface rounded-xl border border-hairline-strong p-3.5 space-y-3 text-xs text-ink"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-hairline">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium ${badgeStyle.bg} ${badgeStyle.text} ${badgeStyle.border}`}
            >
              <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
              <span>{meta.label} Construct</span>
            </span>
            <span className="font-mono text-[11px] text-ink-muted truncate">
              &ldquo;{warning.term}&rdquo;
            </span>
          </div>
          <p className="text-[11px] text-ink-muted">
            Cited source: <span className="text-ink font-medium">{warning.citationLabel}</span>
            {warning.sourcePage ? (
              <span className="font-mono tabular-nums"> · p. {warning.sourcePage}</span>
            ) : null}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close construct drift popover"
          className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Side-by-side comparison */}
      <div className="space-y-2.5">
        <div className="rounded-lg border border-hairline bg-desk p-2.5 space-y-1">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-ink">Your Definition</span>
            {warning.canonicalMeasure && (
              <span className="font-mono text-[10.5px] text-ink-muted truncate">
                {warning.canonicalMeasure}
              </span>
            )}
          </div>
          <p className="text-xs text-ink-secondary leading-relaxed">
            {warning.canonicalDefinition || 'No canonical definition locked yet.'}
          </p>
        </div>

        <div className="rounded-lg border border-hairline bg-surface p-2.5 space-y-1">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-ink">Cited Source&apos;s Definition &amp; Measure</span>
            {warning.sourceMeasure && (
              <span className="font-mono text-[10.5px] text-signal-warn truncate">
                {warning.sourceMeasure}
              </span>
            )}
          </div>
          <p className="text-xs text-ink-secondary leading-relaxed">
            {warning.sourceDefinition || 'Source uses a divergent construct scope without an explicit definition.'}
          </p>
          {warning.sourceQuote && (
            <p className="text-[11px] text-ink-muted italic line-clamp-2 pt-1 border-t border-hairline">
              &ldquo;{warning.sourceQuote}&rdquo;
            </p>
          )}
        </div>
      </div>

      {/* Quick Actions */}
      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-hairline">
        <Button
          type="button"
          variant="default"
          size="xs"
          data-testid="term-drift-insert-qualifier-btn"
          onClick={() => onInsertQualifier(warning)}
          className="gap-1 whitespace-nowrap"
          title={warning.suggestedClarifyingPhrase.trim()}
        >
          <Plus className="size-3" aria-hidden="true" />
          <span>Insert Qualifier</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="term-drift-ignore-sentence-btn"
          onClick={() => onIgnoreSentence(warning)}
          className="gap-1 whitespace-nowrap"
        >
          <EyeOff className="size-3" aria-hidden="true" />
          <span>Ignore for This Sentence</span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="term-drift-open-pdf-btn"
          onClick={() => onOpenSourcePdf(warning)}
          className="gap-1 whitespace-nowrap ml-auto"
        >
          <BookOpen className="size-3" aria-hidden="true" />
          <span>Open Source PDF</span>
        </Button>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(content, document.body);
}
