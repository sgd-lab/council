import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, EyeOff, Quote, RotateCcw, Type, X } from 'lucide-react';
import type {
  AlteredQuoteHit,
  BorrowedWordingHit,
  MyersDiffSegment,
} from '../../council/quoteGuardTypes';
import { SealCheckIcon } from '../icons';
import { Button } from '../ui';

export type QuoteGuardPopoverTarget =
  | { kind: 'altered'; hit: AlteredQuoteHit; anchorRect: DOMRect }
  | { kind: 'borrowed'; hit: BorrowedWordingHit; anchorRect: DOMRect };

export interface QuoteGuardPopoverProps {
  target: QuoteGuardPopoverTarget;
  onRestoreExactQuote: (hit: AlteredQuoteHit) => void;
  onConvertToParaphrase: (hit: AlteredQuoteHit) => void;
  onWrapInQuotesAndCite: (hit: BorrowedWordingHit) => void;
  onDismiss: (kind: 'altered' | 'borrowed', docId: string, excerpt: string) => void;
  onOpenSourcePdf: (docId: string, page: number | null, quoteText: string, title: string) => void;
  onClose: () => void;
}

/**
 * Renders character-level Myers diff segments safely via React JSX (zero raw HTML injection).
 * - `delete`: omitted from source verbatim (shown in red strike-through)
 * - `insert`: inserted in draft quote (shown in emerald highlight)
 */
export function MyersCharDiffView({
  segments,
  className = '',
}: {
  segments: ReadonlyArray<MyersDiffSegment>;
  className?: string;
}) {
  return (
    <span className={`font-serif text-[12.5px] leading-relaxed break-words ${className}`}>
      {segments.map((seg, idx) => {
        if (seg.op === 'equal') {
          return <span key={idx}>{seg.text}</span>;
        }
        if (seg.op === 'delete') {
          return (
            <del
              key={idx}
              className="bg-error-tint text-signal-error line-through decoration-signal-error/80 px-0.5 rounded-[2px]"
              title="Present in source verbatim, omitted in draft"
            >
              {seg.text}
            </del>
          );
        }
        return (
          <ins
            key={idx}
            className="bg-done-tint text-signal-done no-underline font-medium px-0.5 rounded-[2px]"
            title="Inserted in draft quote, absent from source"
          >
            {seg.text}
          </ins>
        );
      })}
    </span>
  );
}

export function QuoteGuardPopover({
  target,
  onRestoreExactQuote,
  onConvertToParaphrase,
  onWrapInQuotesAndCite,
  onDismiss,
  onOpenSourcePdf,
  onClose,
}: QuoteGuardPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const node = e.target as Node | null;
      if (!node) return;
      if (popoverRef.current?.contains(node)) return;
      if ((node as HTMLElement)?.closest?.('[data-quote-guard-id]')) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose]);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const width = Math.min(440, vw - 24);
  const spaceBelow = vh - target.anchorRect.bottom;
  const flipAbove = spaceBelow < 340 && target.anchorRect.top > spaceBelow;
  const left = Math.max(12, Math.min(vw - width - 12, target.anchorRect.left));
  const top = flipAbove
    ? Math.max(12, target.anchorRect.top - 8)
    : Math.min(vh - 20, target.anchorRect.bottom + 8);

  const isAltered = target.kind === 'altered';

  const content = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={isAltered ? 'Altered direct quote diff' : 'Unquoted borrowed wording alert'}
      data-testid="quote-guard-popover"
      data-quote-guard-popover-kind={target.kind}
      style={{
        position: 'fixed',
        left,
        top,
        width,
        maxHeight: Math.max(180, Math.min(480, flipAbove ? target.anchorRect.top - 20 : vh - target.anchorRect.bottom - 20)),
        transform: flipAbove ? 'translateY(-100%)' : undefined,
      }}
      className="z-[60] overflow-y-auto overscroll-contain popover-surface rounded-xl border border-hairline-strong p-3.5 space-y-3 text-xs text-ink"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-hairline">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            {isAltered ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium bg-error-tint text-signal-error border-error-border">
                <SealCheckIcon className="size-3 shrink-0" aria-hidden="true" />
                <span>Altered Direct Quote</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium bg-warn-tint text-signal-warn border-warn-border">
                <Quote className="size-3 shrink-0" aria-hidden="true" />
                <span>Unquoted Borrowed Wording</span>
              </span>
            )}
            <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">
              {isAltered
                ? `${Math.round(target.hit.similarity * 100)}% match`
                : `${target.hit.sharedWordCount} words · ${target.hit.overlapPct}% overlap`}
            </span>
          </div>
          <p className="text-[11px] text-ink-muted truncate">
            Source:{' '}
            <span className="text-ink font-medium">{target.hit.citationLabel}</span>
            {target.hit.page ? (
              <span className="font-mono tabular-nums"> · p. {target.hit.page}</span>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close quote guard popover"
          className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Body */}
      {isAltered ? (
        <div className="space-y-2.5">
          <div className="rounded-lg border border-hairline bg-desk p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-ink">Character-by-Character Diff</span>
              <span className="text-[10.5px] text-signal-error truncate">
                {target.hit.changeSummary}
              </span>
            </div>
            <div data-testid="quote-guard-popover-diff">
              <MyersCharDiffView segments={target.hit.diffSegments} />
            </div>
            <div className="flex items-center gap-3 pt-1 text-[10px] text-ink-muted border-t border-hairline">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-sm bg-error-tint border border-error-border" />
                <span>Omitted from source</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-sm bg-done-tint border border-done-border" />
                <span>Added in draft</span>
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-surface p-2.5 space-y-1">
            <span className="text-[11px] font-medium text-ink block">Exact Source Verbatim</span>
            <p className="font-serif text-[12px] text-ink-secondary leading-relaxed">
              &ldquo;{target.hit.sourceVerbatim}&rdquo;
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="rounded-lg border border-hairline bg-desk p-2.5 space-y-1">
            <span className="text-[11px] font-medium text-ink block">Matched Library Passage</span>
            <p className="font-serif text-[12px] text-ink-secondary leading-relaxed">
              &ldquo;{target.hit.sourceSnippet}&rdquo;
            </p>
          </div>
          <p className="text-[11px] text-ink-muted leading-snug">
            This unquoted phrase closely mirrors wording from{' '}
            <span className="text-ink font-medium">{target.hit.docTitle}</span>. Wrap it in
            quotation marks with an inline citation or rewrite it in your own words.
          </p>
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-hairline">
        {isAltered ? (
          <>
            <Button
              type="button"
              variant="default"
              size="xs"
              data-testid="quote-guard-restore-btn"
              onClick={() => onRestoreExactQuote(target.hit)}
              className="gap-1 whitespace-nowrap"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>Restore Exact Quote</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="quote-guard-paraphrase-btn"
              onClick={() => onConvertToParaphrase(target.hit)}
              className="gap-1 whitespace-nowrap"
            >
              <Type className="size-3" aria-hidden="true" />
              <span>Convert to Paraphrase</span>
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="default"
            size="xs"
            data-testid="quote-guard-wrap-cite-btn"
            onClick={() => onWrapInQuotesAndCite(target.hit)}
            className="gap-1 whitespace-nowrap"
          >
            <Quote className="size-3" aria-hidden="true" />
            <span>Wrap in Quotes + Cite</span>
          </Button>
        )}

        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="quote-guard-dismiss-btn"
          onClick={() =>
            onDismiss(
              target.kind,
              target.hit.docId,
              isAltered ? target.hit.draftQuote : target.hit.draftExcerpt,
            )
          }
          className="gap-1 whitespace-nowrap"
        >
          <EyeOff className="size-3" aria-hidden="true" />
          <span>Dismiss</span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="quote-guard-open-pdf-btn"
          onClick={() =>
            onOpenSourcePdf(
              target.hit.docId,
              target.hit.page,
              isAltered ? target.hit.sourceVerbatim : target.hit.sourceSnippet,
              target.hit.docTitle,
            )
          }
          className="gap-1 whitespace-nowrap ml-auto"
        >
          <BookOpen className="size-3" aria-hidden="true" />
          <span>Source PDF</span>
        </Button>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(content, document.body);
}
