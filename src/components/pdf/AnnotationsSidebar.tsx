import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  Filter,
  Highlighter,
  MessageSquare,
  Quote,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  HIGHLIGHT_COLORS,
  getHighlightColorMeta,
  normalizeHighlightColor,
  sortAnnotationsSequentially,
  type AnnotationColor,
  type CitedPdfQuotePayload,
  type HighlightColor,
  type PdfAnnotationRecord,
} from './annotations';
import {
  LIBRARY_NOTE_TAG_META,
  LIBRARY_NOTE_TAGS,
  type LibraryNoteTag,
} from '../../council/quoteGuardTypes';
import { councilClient } from '../../council/client';
import { SealCheckIcon } from '../icons';
import { Button, Input } from '../ui';

const PROVENANCE_TAG_PREFIX = 'provenance:';

const PROVENANCE_STYLES: Record<LibraryNoteTag, string> = {
  quote: 'bg-done-tint text-signal-done border-done-border',
  paraphrase: 'bg-warn-tint text-signal-warn border-warn-border',
  my_thought: 'bg-desk text-ink border-hairline-strong',
};

function readProvenanceTag(ann: PdfAnnotationRecord): LibraryNoteTag {
  for (const tag of ann.tags ?? []) {
    if (tag.startsWith(PROVENANCE_TAG_PREFIX)) {
      const candidate = tag.slice(PROVENANCE_TAG_PREFIX.length);
      if (candidate === 'quote' || candidate === 'paraphrase' || candidate === 'my_thought') {
        return candidate;
      }
    }
  }
  return ann.quote?.trim() ? 'quote' : 'my_thought';
}

function replaceProvenanceTag(existingTags: string[] | undefined, next: LibraryNoteTag): string[] {
  const cleaned = (existingTags ?? []).filter((t) => !t.startsWith(PROVENANCE_TAG_PREFIX));
  return [...cleaned, `${PROVENANCE_TAG_PREFIX}${next}`];
}

export interface AnnotationsSidebarProps {
  docId: string;
  docTitle: string;
  sessionId?: string;
  annotations: PdfAnnotationRecord[];
  activeAnnotationId?: string | null;
  loading?: boolean;
  onJumpToAnnotation: (ann: PdfAnnotationRecord) => void;
  onUpdateAnnotation: (
    annotationId: string,
    patch: { color?: HighlightColor; note?: string; tags?: string[] },
  ) => Promise<void> | void;
  onDeleteAnnotation: (annotationId: string) => Promise<void> | void;
  onExport: (format: 'markdown' | 'zotero') => Promise<void> | void;
  onInsertCitedQuote?: (payload: CitedPdfQuotePayload) => void;
  onClose: () => void;
}

export function AnnotationsSidebar({
  docId,
  docTitle,
  sessionId,
  annotations,
  activeAnnotationId,
  loading,
  onJumpToAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onExport,
  onInsertCitedQuote,
  onClose,
}: AnnotationsSidebarProps) {
  const [colorFilter, setColorFilter] = useState<HighlightColor | 'all'>('all');
  const [provenanceFilter, setProvenanceFilter] = useState<LibraryNoteTag | 'all'>('all');
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedNoteIds, setSavedNoteIds] = useState<Record<string, boolean>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'markdown' | 'zotero' | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setEditingId(null);
    setEditingNote('');
    setSavedNoteIds({});
    setSaveError(null);
    setCopiedId(null);
  }, [docId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const sorted = useMemo(() => sortAnnotationsSequentially(annotations), [annotations]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sorted.filter((ann) => {
      if (colorFilter !== 'all' && normalizeHighlightColor(ann.color) !== colorFilter) return false;
      const prov = readProvenanceTag(ann);
      if (provenanceFilter !== 'all' && prov !== provenanceFilter) return false;
      if (!q) return true;
      return (
        (ann.quote ?? '').toLowerCase().includes(q) ||
        (ann.note ?? '').toLowerCase().includes(q) ||
        (ann.tags ?? []).some((t: string) => t.toLowerCase().includes(q)) ||
        `p. ${ann.page}`.includes(q)
      );
    });
  }, [sorted, colorFilter, provenanceFilter, search]);

  const countsByColor = useMemo(() => {
    const counts: Record<HighlightColor, number> = {
      amber: 0,
      sage: 0,
      sky: 0,
      rose: 0,
    };
    for (const ann of annotations) {
      const normalized = normalizeHighlightColor(ann.color);
      counts[normalized] = (counts[normalized] ?? 0) + 1;
    }
    return counts;
  }, [annotations]);

  const countsByProvenance = useMemo(() => {
    const counts: Record<LibraryNoteTag, number> = {
      quote: 0,
      paraphrase: 0,
      my_thought: 0,
    };
    for (const ann of annotations) {
      const p = readProvenanceTag(ann);
      counts[p] += 1;
    }
    return counts;
  }, [annotations]);

  const beginEdit = (ann: PdfAnnotationRecord) => {
    setEditingId(ann.id);
    setEditingNote(ann.note);
  };

  const commitEdit = async (ann: PdfAnnotationRecord) => {
    setSavingId(ann.id);
    setSaveError(null);
    try {
      await onUpdateAnnotation(ann.id, { note: editingNote.trim() });
      setEditingId(null);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save note edit.');
    } finally {
      setSavingId(null);
    }
  };

  const handleProvenanceChange = async (ann: PdfAnnotationRecord, nextTag: LibraryNoteTag) => {
    setSavingId(ann.id);
    setSaveError(null);
    try {
      const nextTags = replaceProvenanceTag(ann.tags ?? [], nextTag);
      await onUpdateAnnotation(ann.id, { tags: nextTags });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to update provenance tag.');
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveToProvenanceNotes = async (ann: PdfAnnotationRecord) => {
    const tag = readProvenanceTag(ann);
    const noteText =
      tag === 'quote'
        ? ann.quote || ann.note || 'Excerpt from source'
        : ann.note?.trim() || ann.quote || 'Research note';
    setSavingId(ann.id);
    setSaveError(null);
    try {
      await councilClient.createLibraryNote({
        sessionId: sessionId || 'global-library',
        docId,
        page: ann.page > 0 ? ann.page : null,
        tag,
        text: noteText,
        sourceVerbatim: ann.quote || '',
      });
      setSavedNoteIds((prev) => ({ ...prev, [ann.id]: true }));
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save provenance note.');
    } finally {
      setSavingId(null);
    }
  };

  const handleCopyWithProvenance = async (ann: PdfAnnotationRecord) => {
    const tag = readProvenanceTag(ann);
    const label = LIBRARY_NOTE_TAG_META[tag].label.toUpperCase();
    const lines: string[] = [`[${label}] ${docTitle} (p. ${ann.page})`];
    if (ann.note.trim()) {
      lines.push(ann.note.trim());
    }
    if (ann.quote.trim()) {
      lines.push(`Source verbatim: "${ann.quote.trim()}"`);
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedId(ann.id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId((prev) => (prev === ann.id ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  const triggerExport = async (format: 'markdown' | 'zotero') => {
    setExporting(format);
    setSaveError(null);
    try {
      await onExport(format);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to export annotations.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <aside
      className="w-80 shrink-0 border-l border-hairline bg-surface flex flex-col min-h-0 select-none"
      aria-label="PDF annotations and provenance notes"
      data-testid="pdf-annotations-sidebar"
    >
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-hairline flex items-center justify-between gap-2 bg-paper">
        <div className="flex items-center gap-1.5 min-w-0">
          <Highlighter className="size-3.5 text-ink-muted shrink-0" />
          <span className="text-xs font-semibold text-ink truncate">Highlights &amp; Notes</span>
          <span className="text-[10.5px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-muted">
            {annotations.length}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          title="Hide annotations sidebar"
          aria-label="Hide annotations sidebar"
        >
          <X className="size-3.5" />
        </Button>
      </div>

      {saveError && (
        <div className="px-3 py-1.5 bg-error-tint border-b border-error-border text-[11px] text-signal-error flex items-center justify-between gap-2">
          <span className="truncate">{saveError}</span>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            className="text-[10px] underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filters & Search */}
      <div className="px-3 py-2 border-b border-hairline space-y-2 bg-desk/50">
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search quotes, notes, pages…"
          className="h-7 text-xs"
          aria-label="Search annotations"
        />

        {/* Provenance Tag Filter: Quote | Paraphrase | My Thought */}
        <div className="flex items-center gap-1 flex-wrap" data-testid="annotations-provenance-filter">
          <SealCheckIcon className="size-3 text-ink-faint shrink-0 mr-0.5" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setProvenanceFilter('all')}
            className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium transition-colors border ${
              provenanceFilter === 'all'
                ? 'bg-ink text-surface border-ink'
                : 'bg-paper text-ink-muted border-hairline hover:text-ink'
            }`}
          >
            All
          </button>
          {LIBRARY_NOTE_TAGS.map((tag) => {
            const active = provenanceFilter === tag;
            return (
              <button
                key={tag}
                type="button"
                onClick={() => setProvenanceFilter(active ? 'all' : tag)}
                className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium transition-colors border inline-flex items-center gap-1 ${
                  active
                    ? PROVENANCE_STYLES[tag]
                    : 'bg-paper text-ink-muted border-hairline hover:text-ink'
                }`}
              >
                <span>{LIBRARY_NOTE_TAG_META[tag].shortLabel}</span>
                {countsByProvenance[tag] > 0 && (
                  <span className="font-mono tabular-nums text-[9.5px] opacity-80">
                    {countsByProvenance[tag]}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Highlight Color Filter */}
        <div className="flex items-center gap-1 flex-wrap">
          <Filter className="size-3 text-ink-faint mr-0.5" />
          <button
            type="button"
            onClick={() => setColorFilter('all')}
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${
              colorFilter === 'all'
                ? 'bg-ink text-surface'
                : 'bg-paper text-ink-muted hover:text-ink border border-hairline'
            }`}
          >
            All ({annotations.length})
          </button>
          {HIGHLIGHT_COLORS.map((meta) => {
            const count = countsByColor[meta.id];
            return (
              <button
                key={meta.id}
                type="button"
                onClick={() => setColorFilter(colorFilter === meta.id ? 'all' : meta.id)}
                title={`${meta.label} (${count})`}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors border ${
                  colorFilter === meta.id
                    ? 'border-ink bg-paper text-ink'
                    : 'border-hairline bg-paper/60 text-ink-muted hover:text-ink'
                }`}
              >
                <span className={`size-2 rounded-full border ${meta.swatchClass}`} />
                {count > 0 && <span className="font-mono tabular-nums">{count}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Annotations list */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 space-y-2">
        {loading ? (
          <p className="text-xs text-ink-muted text-center py-8">Loading annotations…</p>
        ) : filtered.length === 0 ? (
          <div className="text-center py-8 px-3 space-y-2">
            <BookOpen className="size-5 text-ink-faint mx-auto" />
            <p className="text-xs font-medium text-ink-secondary">
              {annotations.length === 0 ? 'No highlights yet' : 'No matching annotations'}
            </p>
            <p className="text-[11px] text-ink-muted leading-relaxed">
              {annotations.length === 0
                ? 'Select any text on a PDF page to highlight, tag provenance (Quote / Paraphrase / My Thought), or insert cited quotes.'
                : 'Try clearing the provenance, color, or search filter.'}
            </p>
          </div>
        ) : (
          filtered.map((ann) => {
            const meta = getHighlightColorMeta(ann.color);
            const normalizedColor = normalizeHighlightColor(ann.color);
            const isActive = ann.id === activeAnnotationId;
            const isEditing = editingId === ann.id;
            const provenanceTag = readProvenanceTag(ann);
            const isSavedNote = Boolean(savedNoteIds[ann.id]);
            return (
              <div
                key={ann.id}
                data-testid={`pdf-annotation-card-${ann.id}`}
                className={`rounded-lg border p-2.5 transition-colors space-y-1.5 ${
                  isActive
                    ? 'border-ink bg-paper shadow-sm'
                    : 'border-hairline bg-paper/80 hover:border-ink/40'
                }`}
              >
                {/* Top row: page jump + color + delete */}
                <div className="flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    onClick={() => onJumpToAnnotation(ann)}
                    className="inline-flex items-center gap-1.5 text-[10.5px] font-mono tabular-nums text-ink-secondary hover:text-ink transition-colors"
                    title="Jump to highlight in PDF"
                  >
                    <span className={`size-2 rounded-full border ${meta.swatchClass}`} />
                    <span>p. {ann.page}</span>
                    <span className="text-ink-faint">·</span>
                    <span className="font-sans text-[10px] text-ink-muted">{meta.label}</span>
                  </button>

                  <div className="flex items-center gap-1">
                    {HIGHLIGHT_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setSaveError(null);
                          void Promise.resolve()
                            .then(() => onUpdateAnnotation(ann.id, { color: c.id }))
                            .catch((err: unknown) => {
                              setSaveError(err instanceof Error ? err.message : 'Unable to update highlight color.');
                            });
                        }}
                        title={`Change color to ${c.label}`}
                        aria-label={`Change color to ${c.label}`}
                        className={`size-2.5 rounded-full border ${c.swatchClass} transition-transform ${
                          normalizedColor === c.id
                            ? 'ring-1 ring-ink scale-110'
                            : 'opacity-45 hover:opacity-100'
                        }`}
                      />
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setSaveError(null);
                        void Promise.resolve()
                          .then(() => onDeleteAnnotation(ann.id))
                          .catch((err: unknown) => {
                            setSaveError(err instanceof Error ? err.message : 'Unable to delete highlight.');
                          });
                      }}
                      title="Delete highlight"
                      aria-label="Delete highlight"
                      className="ml-1 p-0.5 rounded text-ink-faint hover:text-signal-error transition-colors"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>

                {/* Explicit Provenance Selector: Quote | Paraphrase | My Thought */}
                <div
                  className="flex items-center gap-1 pt-0.5"
                  role="group"
                  aria-label="Provenance tag"
                  data-testid={`annotation-provenance-group-${ann.id}`}
                >
                  {LIBRARY_NOTE_TAGS.map((tag) => {
                    const selected = provenanceTag === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        disabled={savingId === ann.id}
                        onClick={() => void handleProvenanceChange(ann, tag)}
                        title={LIBRARY_NOTE_TAG_META[tag].description}
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors ${
                          selected
                            ? PROVENANCE_STYLES[tag]
                            : 'bg-paper/70 text-ink-muted border-hairline hover:text-ink'
                        }`}
                      >
                        {LIBRARY_NOTE_TAG_META[tag].label}
                      </button>
                    );
                  })}
                </div>

                {/* Preserved Verbatim Quote text */}
                {ann.quote && (
                  <button
                    type="button"
                    onClick={() => onJumpToAnnotation(ann)}
                    className="block w-full text-left text-[11.5px] leading-snug text-ink bg-desk/70 rounded px-2 py-1.5 border border-hairline hover:bg-desk transition-colors"
                  >
                    <span className="block text-[9.5px] font-mono uppercase tracking-[0.04em] text-ink-faint mb-0.5">
                      Source Verbatim
                    </span>
                    <span className="italic">&ldquo;{ann.quote}&rdquo;</span>
                  </button>
                )}

                {/* Margin note (view or edit) */}
                {isEditing ? (
                  <div className="space-y-1.5 pt-0.5">
                    <textarea
                      value={editingNote}
                      onChange={(e) => setEditingNote(e.target.value)}
                      rows={3}
                      placeholder={
                        provenanceTag === 'paraphrase'
                          ? 'Write your paraphrase here (source verbatim stays preserved)…'
                          : provenanceTag === 'my_thought'
                            ? 'Write your own critique or research thought…'
                            : 'Add a margin note or commentary…'
                      }
                      className="w-full rounded border border-hairline-strong bg-paper px-2 py-1.5 text-xs text-ink focus:outline-none focus:border-ink resize-none select-text"
                      autoFocus
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="default"
                        size="xs"
                        disabled={savingId === ann.id}
                        onClick={() => void commitEdit(ann)}
                      >
                        {savingId === ann.id ? 'Saving…' : 'Save note'}
                      </Button>
                    </div>
                  </div>
                ) : ann.note ? (
                  <div
                    onClick={() => beginEdit(ann)}
                    className="text-[11.5px] text-ink-secondary bg-surface/80 rounded px-2 py-1.5 border border-hairline cursor-text hover:border-hairline-strong whitespace-pre-wrap select-text"
                    title="Click to edit note"
                  >
                    {ann.note}
                  </div>
                ) : null}

                {/* Action row */}
                <div className="flex items-center justify-between gap-1 pt-0.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => beginEdit(ann)}
                      className="inline-flex items-center gap-1 text-[10.5px] text-ink-muted hover:text-ink transition-colors"
                    >
                      <MessageSquare className="size-3" />
                      <span>{ann.note ? 'Edit note' : 'Add note'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyWithProvenance(ann)}
                      className="inline-flex items-center gap-1 text-[10.5px] text-ink-muted hover:text-ink transition-colors"
                      title="Copy note with preserved source verbatim"
                    >
                      {copiedId === ann.id ? (
                        <>
                          <Check className="size-3 text-signal-done" />
                          <span className="text-signal-done">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={savingId === ann.id}
                      onClick={() => void handleSaveToProvenanceNotes(ann)}
                      className="inline-flex items-center gap-1 text-[10.5px] text-ink-muted hover:text-ink transition-colors"
                      title="Save tagged note into Quote Guard Provenance Notes"
                    >
                      {isSavedNote ? (
                        <>
                          <Check className="size-3 text-signal-done" />
                          <span className="text-signal-done">Saved</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="size-3" />
                          <span>Save Note</span>
                        </>
                      )}
                    </button>
                  </div>

                  {onInsertCitedQuote && (
                    <button
                      type="button"
                      onClick={() =>
                        onInsertCitedQuote({
                          docId,
                          title: docTitle,
                          page: ann.page,
                          quote: ann.quote,
                          note: ann.note || undefined,
                        })
                      }
                      className="inline-flex items-center gap-1 text-[10.5px] font-medium text-ink hover:underline"
                      title="Insert cited excerpt into the active Studio report"
                    >
                      <Quote className="size-3" />
                      <span>Cite in Report</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer export actions */}
      <div className="px-3 py-2 border-t border-hairline bg-paper flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-ink-muted">Export notes</span>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={annotations.length === 0 || exporting !== null}
            onClick={() => void triggerExport('markdown')}
            title="Download Markdown notes with page citations"
            className="gap-1"
          >
            <Download className="size-3" />
            <span>{exporting === 'markdown' ? '…' : 'MD'}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={annotations.length === 0 || exporting !== null}
            onClick={() => void triggerExport('zotero')}
            title="Download Zotero-compatible JSON annotations"
            className="gap-1"
          >
            <Download className="size-3" />
            <span>{exporting === 'zotero' ? '…' : 'Zotero'}</span>
          </Button>
        </div>
      </div>
    </aside>
  );
}
