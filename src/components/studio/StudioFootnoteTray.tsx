import { memo, useEffect, useRef } from 'react';
import { CornerUpLeft, Plus, Trash2 } from 'lucide-react';
import type { ScholarlyFootnote } from '../../council/scholarlyNodes';

interface StudioFootnoteTrayProps {
  footnotes: ScholarlyFootnote[];
  activeFootnoteId: string | null;
  focusRequestId: number;
  readOnly?: boolean;
  hideInPrint?: boolean;
  onUpdateFootnote: (footnoteId: string, nextText: string) => void;
  onDeleteFootnote: (footnoteId: string) => void;
  onJumpToReference: (footnoteId: string) => void;
  onInsertNewFootnote?: () => void;
}

export const StudioFootnoteTray = memo(function StudioFootnoteTray({
  footnotes,
  activeFootnoteId,
  focusRequestId,
  readOnly = false,
  hideInPrint = false,
  onUpdateFootnote,
  onDeleteFootnote,
  onJumpToReference,
  onInsertNewFootnote,
}: StudioFootnoteTrayProps) {
  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());

  useEffect(() => {
    if (!activeFootnoteId || focusRequestId === 0) return;
    const el = inputRefs.current.get(activeFootnoteId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [activeFootnoteId, focusRequestId]);

  if (footnotes.length === 0) return null;

  return (
    <section
      aria-label="Footnotes"
      data-testid="studio-footnote-tray"
      data-print-endnotes-hidden={hideInPrint ? 'true' : undefined}
      className="mt-10 pt-5 border-t border-hairline"
    >
      <div className="flex items-center justify-between gap-3 mb-3.5">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
            Footnotes
          </h3>
          <span className="text-[11px] font-mono tabular-nums text-ink-faint">
            {footnotes.length}
          </span>
        </div>

        {!readOnly && onInsertNewFootnote && (
          <button
            type="button"
            onClick={onInsertNewFootnote}
            data-testid="footnote-tray-add-btn"
            className="print-hide inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
            Add footnote
          </button>
        )}
      </div>

      <ol className="space-y-2.5">
        {footnotes.map((fn) => {
          const isActive = activeFootnoteId === fn.id;
          return (
            <li
              key={fn.id}
              data-testid={`footnote-item-${fn.id}`}
              className={`group flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors border ${
                isActive
                  ? 'border-accent/40 bg-accent-tint/40'
                  : 'border-transparent hover:border-hairline hover:bg-desk/60'
              }`}
            >
              <button
                type="button"
                onClick={() => onJumpToReference(fn.id)}
                title="Jump to footnote marker in text"
                aria-label={`Jump to footnote ${fn.number} in text`}
                className="mt-1 shrink-0 w-6 h-5 inline-flex items-center justify-center rounded text-[11px] font-mono tabular-nums font-semibold text-accent hover:bg-accent-tint transition-colors"
              >
                {fn.number}.
              </button>

              <div className="flex-1 min-w-0">
                {readOnly ? (
                  <p className="text-[13.5px] leading-relaxed text-ink-secondary">
                    {fn.body || <span className="italic text-ink-faint">Empty footnote</span>}
                  </p>
                ) : (
                  <textarea
                    ref={(node) => {
                      if (node) inputRefs.current.set(fn.id, node);
                      else inputRefs.current.delete(fn.id);
                    }}
                    rows={Math.max(1, Math.min(4, Math.ceil((fn.body.length || 1) / 88)))}
                    value={fn.body}
                    onChange={(e) => onUpdateFootnote(fn.id, e.target.value)}
                    placeholder="Write footnote commentary, archival citation, or explanatory note…"
                    aria-label={`Footnote ${fn.number} text`}
                    data-testid={`footnote-input-${fn.id}`}
                    className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none"
                  />
                )}
                {fn.occurrenceCount === 0 && (
                  <p className="print-hide mt-0.5 text-[10.5px] text-signal-warn">
                    Definition only — marker [^{fn.id}] is not referenced in body text.
                  </p>
                )}
              </div>

              <div className="print-hide shrink-0 flex items-center gap-0.5 opacity-60 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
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
                    title="Delete footnote and inline marker"
                    aria-label={`Delete footnote ${fn.number}`}
                    data-testid={`footnote-delete-${fn.id}`}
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
    </section>
  );
});
