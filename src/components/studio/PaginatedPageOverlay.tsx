import { memo, useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { CornerUpLeft, FileText, Plus, Trash2 } from 'lucide-react';
import type { ScholarlyFootnote } from '../../council/scholarlyNodes';
import {
  A4_PRINTABLE_PAGE_HEIGHT_PX,
  assignFootnotesToPages,
  measureFootnoteMarkers,
  type PaginationSummary,
} from '../../lib/pageFootnotes';

interface PaginatedPageOverlayProps {
  enabled: boolean;
  editorContainerRef: RefObject<HTMLDivElement | null>;
  footnotes: ScholarlyFootnote[];
  activeFootnoteId: string | null;
  focusRequestId: number;
  readOnly?: boolean;
  onUpdateFootnote: (footnoteId: string, nextText: string) => void;
  onDeleteFootnote: (footnoteId: string) => void;
  onJumpToReference: (footnoteId: string) => void;
  onInsertNewFootnote?: () => void;
}

/**
 * Renders live A4 page-break indicators over the manuscript and groups footnotes
 * by the exact page where they appear so writers can see page breaks and edit
 * page-level footnotes while writing.
 */
export const PaginatedPageOverlay = memo(function PaginatedPageOverlay({
  enabled,
  editorContainerRef,
  footnotes,
  activeFootnoteId,
  focusRequestId,
  readOnly = false,
  onUpdateFootnote,
  onDeleteFootnote,
  onJumpToReference,
  onInsertNewFootnote,
}: PaginatedPageOverlayProps) {
  const [summary, setSummary] = useState<PaginationSummary>({
    totalPages: 1,
    pageHeightPx: A4_PRINTABLE_PAGE_HEIGHT_PX,
    groups: [],
  });
  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());

  const recompute = useCallback(() => {
    const root = editorContainerRef.current;
    if (!root) return;
    const { contentHeightPx, markers } = measureFootnoteMarkers(root);
    setSummary(
      assignFootnotesToPages(markers, footnotes, contentHeightPx, A4_PRINTABLE_PAGE_HEIGHT_PX),
    );
  }, [editorContainerRef, footnotes]);

  useEffect(() => {
    if (!enabled) return;
    let rafId = 0;
    const schedule = () => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(recompute);
    };

    schedule();
    const root = editorContainerRef.current;
    if (!root) return () => window.cancelAnimationFrame(rafId);

    const ro = new ResizeObserver(schedule);
    ro.observe(root);
    const proseMirror = root.querySelector('.ProseMirror');
    if (proseMirror) ro.observe(proseMirror);

    const mo = new MutationObserver((records) => {
      const onlyPrintFootnotes = records.every((rec) => {
        const nodes = [...Array.from(rec.addedNodes), ...Array.from(rec.removedNodes)];
        return (
          nodes.length > 0 &&
          nodes.every(
            (n) =>
              n instanceof HTMLElement &&
              n.getAttribute('data-council-print-footnote-block') === 'true',
          )
        );
      });
      if (!onlyPrintFootnotes) schedule();
    });
    mo.observe(proseMirror ?? root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-footnote-ref-anchor'],
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
    };
  }, [enabled, editorContainerRef, recompute]);

  useEffect(() => {
    if (!enabled || !activeFootnoteId || focusRequestId === 0) return;
    const el = inputRefs.current.get(activeFootnoteId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [enabled, activeFootnoteId, focusRequestId]);

  if (!enabled) return null;

  return (
    <>
      {/* Non-blocking A4 page boundary guide lines */}
      <div
        aria-hidden="true"
        data-testid="a4-page-break-guides"
        className="print-hide pointer-events-none absolute inset-x-0 top-0 bottom-0 z-10 overflow-hidden"
      >
        {Array.from({ length: Math.max(0, summary.totalPages - 1) }, (_, idx) => {
          const pageEnd = idx + 1;
          const topPx = pageEnd * summary.pageHeightPx;
          return (
            <div
              key={pageEnd}
              style={{ top: `${topPx}px` }}
              className="absolute inset-x-0 flex items-center gap-3"
            >
              <div className="flex-1 border-t border-dashed border-hairline-strong/80" />
              <span className="shrink-0 rounded-full border border-hairline bg-desk px-2.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-muted shadow-2xs">
                End of Page {pageEnd} · Page {pageEnd + 1} of {summary.totalPages}
              </span>
              <div className="flex-1 border-t border-dashed border-hairline-strong/80" />
            </div>
          );
        })}
      </div>

      {/* Per-page footnote editor grouped by A4 page number */}
      <section
        aria-label="Per-page footnotes"
        data-testid="paginated-page-footnotes"
        className="print-hide mt-8 pt-5 border-t border-hairline space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
              A4 Page Footnotes
            </h3>
            <span className="font-mono text-[11px] tabular-nums text-ink-faint">
              {summary.totalPages} {summary.totalPages === 1 ? 'page' : 'pages'} · {footnotes.length}{' '}
              {footnotes.length === 1 ? 'footnote' : 'footnotes'}
            </span>
          </div>
          {!readOnly && onInsertNewFootnote && (
            <button
              type="button"
              onClick={onInsertNewFootnote}
              data-testid="paginated-add-footnote-btn"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              Add footnote at cursor
            </button>
          )}
        </div>

        {summary.groups.length === 0 ? (
          <p className="text-[12px] text-ink-muted m-0">
            No footnotes yet. Insert a footnote marker (<code className="font-mono text-[11px]">/footnote</code>) on any page and it will appear under that page both here and in your exported PDF.
          </p>
        ) : (
          <div className="space-y-3">
            {summary.groups.map((group) => (
              <div
                key={group.pageNumber}
                data-testid={`page-footnote-group-${group.pageNumber}`}
                className="rounded-xl border border-hairline bg-desk/50 p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 border-b border-hairline/80 pb-1.5">
                  <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-accent tabular-nums">
                    Page {group.pageNumber} of {summary.totalPages}
                  </span>
                  <span className="font-mono text-[10.5px] text-ink-faint tabular-nums">
                    {group.footnotes.length} {group.footnotes.length === 1 ? 'note' : 'notes'}
                  </span>
                </div>

                <ol className="space-y-2">
                  {group.footnotes.map((fn) => {
                    const isActive = activeFootnoteId === fn.id;
                    return (
                      <li
                        key={fn.id}
                        className={`group flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors border ${
                          isActive
                            ? 'border-accent/40 bg-accent-tint/40'
                            : 'border-transparent hover:border-hairline hover:bg-paper/70'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onJumpToReference(fn.id)}
                          title={`Jump to footnote ${fn.number} on Page ${group.pageNumber}`}
                          aria-label={`Jump to footnote ${fn.number} on Page ${group.pageNumber}`}
                          className="mt-0.5 shrink-0 w-6 h-5 inline-flex items-center justify-center rounded text-[11px] font-mono tabular-nums font-semibold text-accent hover:bg-accent-tint transition-colors"
                        >
                          {fn.number}.
                        </button>

                        <div className="flex-1 min-w-0">
                          {readOnly ? (
                            <p className="text-[13px] leading-relaxed text-ink-secondary m-0">
                              {fn.body || <span className="italic text-ink-faint">Empty footnote</span>}
                            </p>
                          ) : (
                            <textarea
                              ref={(node) => {
                                if (node) inputRefs.current.set(fn.id, node);
                                else inputRefs.current.delete(fn.id);
                              }}
                              rows={Math.max(1, Math.min(4, Math.ceil((fn.body.length || 1) / 84)))}
                              value={fn.body}
                              onChange={(e) => onUpdateFootnote(fn.id, e.target.value)}
                              placeholder={`Footnote ${fn.number} for Page ${group.pageNumber}…`}
                              aria-label={`Page ${group.pageNumber} footnote ${fn.number} text`}
                              className="w-full resize-none bg-transparent text-[13px] leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none"
                            />
                          )}
                        </div>

                        <div className="shrink-0 flex items-center gap-0.5 opacity-60 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => onJumpToReference(fn.id)}
                            title="Jump to marker"
                            aria-label={`Jump to footnote ${fn.number} marker`}
                            className="p-1 rounded text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
                          >
                            <CornerUpLeft className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          {!readOnly && (
                            <button
                              type="button"
                              onClick={() => onDeleteFootnote(fn.id)}
                              title="Delete footnote"
                              aria-label={`Delete footnote ${fn.number}`}
                              className="p-1 rounded text-ink-muted hover:text-signal-error hover:bg-signal-error/10 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
});
