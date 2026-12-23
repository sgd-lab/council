import { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { useSafeTimeout } from '../../hooks/useSafeTimeout';
import {
  Check,
  Download,
  FileDown,
  Highlighter,
  Pencil,
  Quote,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import {
  getHighlightColorMeta,
  HIGHLIGHT_COLORS,
  normalizeHighlightColor,
  sortAnnotationsSequentially,
  type CitedPdfQuotePayload,
  type HighlightColor,
  type PdfAnnotationRecord,
} from './annotations';
import { VoiceDictationControl } from '../chat/VoiceInputPill';

export interface AnnotationsSidebarProps {
  docId: string;
  docTitle: string;
  annotations: readonly PdfAnnotationRecord[];
  activeAnnotationId: string | null;
  loading?: boolean;
  onJumpToAnnotation: (annotation: PdfAnnotationRecord) => void;
  onUpdateAnnotation: (
    annotationId: string,
    patch: { note?: string; color?: HighlightColor },
  ) => Promise<void>;
  onDeleteAnnotation: (annotationId: string) => Promise<void>;
  onExport: (format: 'markdown' | 'zotero') => Promise<void>;
  onInsertCitedQuote?: (quote: CitedPdfQuotePayload) => void;
  onClose: () => void;
}

export function AnnotationsSidebar({
  docId,
  docTitle,
  annotations,
  activeAnnotationId,
  loading = false,
  onJumpToAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onExport,
  onInsertCitedQuote,
  onClose,
}: AnnotationsSidebarProps) {
  const [colorFilter, setColorFilter] = useState<HighlightColor | 'all'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const { setSafeTimeout } = useSafeTimeout();
  const [exportStatus, setExportStatus] = useState<'markdown' | 'zotero' | null>(null);

  const sorted = useMemo(() => {
    const seq = sortAnnotationsSequentially(annotations);
    if (colorFilter === 'all') return seq;
    return seq.filter((ann) => normalizeHighlightColor(ann.color) === colorFilter);
  }, [annotations, colorFilter]);

  const startEdit = (ann: PdfAnnotationRecord) => {
    setEditingId(ann.id);
    setDraftNote(ann.note);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraftNote('');
  };

  const commitEdit = async (annotationId: string) => {
    setSavingId(annotationId);
    try {
      await onUpdateAnnotation(annotationId, { note: draftNote.trim() });
      setEditingId(null);
      setDraftNote('');
    } finally {
      setSavingId(null);
    }
  };

  const handleExport = async (format: 'markdown' | 'zotero') => {
    await onExport(format);
    setExportStatus(format);
    setSafeTimeout(() => setExportStatus(null), 1600);
  };

  return (
    <aside
      data-testid="pdf-annotations-sidebar"
      className="w-[300px] sm:w-[320px] shrink-0 border-l border-hairline bg-paper flex flex-col min-h-0"
    >
      <div className="shrink-0 px-3 py-2.5 border-b border-hairline bg-elevated/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Highlighter className="w-3.5 h-3.5 text-accent shrink-0" />
          <span className="text-[12px] font-semibold text-ink truncate">
            Annotations
          </span>
          <span className="px-1.5 py-0.5 rounded-full bg-desk border border-hairline font-mono text-[10px] text-ink-muted tabular-nums">
            {annotations.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close annotations sidebar"
          className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-desk transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="shrink-0 px-3 py-2 border-b border-hairline bg-desk/50 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Filter annotations by color">
          <button
            type="button"
            onClick={() => setColorFilter('all')}
            className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors ${
              colorFilter === 'all'
                ? 'bg-ink text-paper border-ink'
                : 'bg-paper text-ink-secondary border-hairline hover:border-hairline-strong'
            }`}
          >
            All
          </button>
          {HIGHLIGHT_COLORS.map((color) => (
            <button
              key={color.id}
              type="button"
              onClick={() => setColorFilter(color.id)}
              title={`Filter ${color.label}`}
              aria-label={`Filter ${color.label}`}
              className={`w-4 h-4 rounded-full border transition-transform ${color.swatchClass} ${
                colorFilter === color.id
                  ? 'ring-2 ring-ink ring-offset-1 scale-110'
                  : 'opacity-75 hover:opacity-100'
              }`}
            />
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="annotations-export-md-btn"
            disabled={annotations.length === 0}
            onClick={() => void handleExport('markdown')}
            title="Export annotations as Markdown"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-mono text-ink-secondary hover:text-ink hover:bg-paper border border-hairline disabled:opacity-40 transition-colors"
          >
            {exportStatus === 'markdown' ? (
              <Check className="w-3 h-3 text-signal-done" />
            ) : (
              <FileDown className="w-3 h-3" />
            )}
            <span>MD</span>
          </button>
          <button
            type="button"
            data-testid="annotations-export-zotero-btn"
            disabled={annotations.length === 0}
            onClick={() => void handleExport('zotero')}
            title="Export annotations as Zotero JSON"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-mono text-ink-secondary hover:text-ink hover:bg-paper border border-hairline disabled:opacity-40 transition-colors"
          >
            {exportStatus === 'zotero' ? (
              <Check className="w-3 h-3 text-signal-done" />
            ) : (
              <Download className="w-3 h-3" />
            )}
            <span>Zotero</span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        {loading ? (
          <motion.div
            animate={{ opacity: [0.55, 1, 0.55] }}
            transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
            className="py-8 text-center font-mono text-[11px] text-ink-muted"
          >
            Loading annotations…
          </motion.div>
        ) : sorted.length === 0 ? (
          <div className="py-10 px-4 text-center space-y-2">
            <StickyNote className="w-6 h-6 mx-auto text-ink-muted/60" />
            <div className="text-[12px] font-medium text-ink-secondary">
              {annotations.length === 0 ? 'No highlights yet' : 'No highlights in this color'}
            </div>
            <p className="text-[11px] text-ink-muted leading-relaxed">
              Select text in the PDF to save a color highlight or attach a margin note.
            </p>
          </div>
        ) : (
          sorted.map((ann) => {
            const colorMeta = getHighlightColorMeta(ann.color);
            const isActive = activeAnnotationId === ann.id;
            const isEditing = editingId === ann.id;
            const isSaving = savingId === ann.id;

            return (
              <div
                key={ann.id}
                data-testid={`annotation-card-${ann.id}`}
                className={`rounded-lg border border-l-[3px] p-2.5 space-y-2 transition-colors ${colorMeta.borderAccentClass} ${
                  isActive
                    ? 'bg-elevated border-hairline-strong shadow-xs'
                    : 'bg-desk/50 border-hairline hover:bg-elevated/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onJumpToAnnotation(ann)}
                    className="inline-flex items-center gap-1.5 text-[10.5px] font-mono text-ink-secondary hover:text-accent transition-colors"
                    title={`Jump to page ${ann.page}`}
                  >
                    <span className={`px-1.5 py-0.5 rounded border ${colorMeta.badgeClass}`}>
                      p. {ann.page}
                    </span>
                    <span className="text-ink-muted">{colorMeta.label}</span>
                  </button>

                  <div className="flex items-center gap-0.5">
                    {HIGHLIGHT_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => void onUpdateAnnotation(ann.id, { color: c.id })}
                        title={`Change highlight to ${c.label}`}
                        aria-label={`Change highlight to ${c.label}`}
                        className={`w-2.5 h-2.5 rounded-full border ${c.swatchClass} ${
                          normalizeHighlightColor(ann.color) === c.id
                            ? 'ring-1 ring-ink'
                            : 'opacity-45 hover:opacity-100'
                        }`}
                      />
                    ))}
                    <button
                      type="button"
                      onClick={() => startEdit(ann)}
                      title="Edit margin note"
                      aria-label="Edit margin note"
                      className="p-1 rounded text-ink-muted hover:text-ink hover:bg-desk transition-colors ml-1"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteAnnotation(ann.id)}
                      title="Delete annotation"
                      aria-label="Delete annotation"
                      className="p-1 rounded text-ink-muted hover:text-signal-error hover:bg-desk transition-colors"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {ann.quote && (
                  <button
                    type="button"
                    onClick={() => onJumpToAnnotation(ann)}
                    className="block w-full text-left text-[11.5px] leading-relaxed text-ink font-editorial line-clamp-4 hover:text-accent transition-colors"
                  >
                    “{ann.quote}”
                  </button>
                )}

                {isEditing ? (
                  <div className="space-y-1.5 pt-1">
                    <textarea
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                      rows={3}
                      placeholder="Write a margin note…"
                      aria-label="Margin note"
                      className="w-full rounded-md bg-paper border border-hairline-strong px-2 py-1.5 text-[11.5px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent resize-y"
                    />
                    <VoiceDictationControl
                      ownerKey={`pdf-annotation:${docId}:${ann.id}`}
                      getText={() => draftNote}
                      setDraftText={(next) => setDraftNote(next)}
                      testId="pdf-annotation-voice-dictate-btn"
                      label="Dictate margin note"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="px-2 py-0.5 rounded text-[10.5px] text-ink-muted hover:text-ink hover:bg-desk"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void commitEdit(ann.id)}
                        className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2 py-0.5 rounded text-[10.5px] font-medium disabled:opacity-50"
                      >
                        {isSaving ? 'Saving…' : 'Save'}
                      </button>
                    </div>
                  </div>
                ) : ann.note ? (
                  <div className="rounded-md bg-paper border border-hairline px-2 py-1.5 text-[11.5px] text-ink-secondary leading-snug whitespace-pre-wrap">
                    {ann.note}
                  </div>
                ) : null}

                {onInsertCitedQuote && ann.quote && (
                  <div className="pt-0.5 flex items-center justify-end">
                    <button
                      type="button"
                      data-testid={`annotation-insert-quote-${ann.id}`}
                      onClick={() =>
                        onInsertCitedQuote({
                          docId,
                          title: docTitle,
                          page: ann.page,
                          quote: ann.quote,
                          note: ann.note || undefined,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium text-accent bg-accent-tint border border-hairline hover:bg-ink hover:text-paper hover:border-ink transition-colors"
                    >
                      <Quote className="w-3 h-3" />
                      <span>Insert Cited Quote</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
