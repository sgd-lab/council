import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  Check,
  FileText,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  councilClient,
  type ManuscriptImportPreviewPayload,
} from '../../council/client';
import type { CouncilSession } from '../../council/types';
import {
  Button,
  DisclosurePanel,
  EmptyState,
  FormField,
  Input,
  ResponsiveDrawer,
  Skeleton,
  Spinner,
  StatusBanner,
} from '../ui';

export interface ImportManuscriptDrawerProps {
  open: boolean;
  onClose: () => void;
  activeSession?: CouncilSession | null;
  onImported: (result: {
    session: CouncilSession;
    mode: 'new' | 'replace';
    linkedEvidenceCount: number;
  }) => void;
}

const ACCEPTED_EXTENSIONS = '.docx,.md,.markdown,.tex,.latex,.ltx,.txt';

export function ImportManuscriptDrawer({
  open,
  onClose,
  activeSession = null,
  onImported,
}: ImportManuscriptDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ManuscriptImportPreviewPayload | null>(null);
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [mode, setMode] = useState<'new' | 'replace'>('new');
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);

  const resetState = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setDragging(false);
    setParsing(false);
    setCommitting(false);
    setError(null);
    setPreview(null);
    setTitle('');
    setTitleTouched(false);
    setMode('new');
    setSelectedDocIds([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);

  useEffect(() => {
    if (!open) {
      resetState();
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [open, resetState]);

  const titleError =
    titleTouched && title.trim().length === 0
      ? 'Please enter a title for your manuscript.'
      : title.trim().length > 140
        ? 'Title must be 140 characters or fewer.'
        : null;

  const handleFile = useCallback(async (file: File | null | undefined) => {
    if (!file) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setParsing(true);
    try {
      const { preview: parsed } = await councilClient.previewImportedManuscript(
        file,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPreview(parsed);
      setTitle(parsed.title);
      setTitleTouched(false);
      setSelectedDocIds(parsed.matchedLibraryDocs.map((d) => d.docId));
    } catch (err) {
      if (controller.signal.aborted) return;
      setPreview(null);
      setError(
        err instanceof Error ? err.message : 'Unable to parse the selected manuscript file.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setParsing(false);
      }
    }
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setDragging(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) void handleFile(file);
    },
    [handleFile],
  );

  const handleCommit = async () => {
    setTitleTouched(true);
    const trimmedTitle = title.trim();
    if (!preview || !trimmedTitle || trimmedTitle.length > 140) return;

    const effectiveMode = mode === 'replace' && activeSession ? 'replace' : 'new';
    setCommitting(true);
    setError(null);
    try {
      const res = await councilClient.commitImportedManuscript({
        title: trimmedTitle,
        markdown: preview.markdown,
        mode: effectiveMode,
        councilId: effectiveMode === 'replace' ? activeSession?.id : undefined,
        matchedLibraryDocIds: selectedDocIds,
      });
      onImported({
        session: res.session,
        mode: effectiveMode,
        linkedEvidenceCount: res.linkedEvidenceCount,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to import manuscript into editor.',
      );
    } finally {
      setCommitting(false);
    }
  };

  const toggleMatchedDoc = (docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId],
    );
  };

  const formatLabel =
    preview?.format === 'docx'
      ? 'Word (.docx)'
      : preview?.format === 'tex'
        ? 'LaTeX (.tex)'
        : 'Markdown (.md)';

  return (
    <ResponsiveDrawer
      open={open}
      onClose={onClose}
      size="lg"
      data-testid="import-manuscript-drawer"
      title="Import Manuscript"
      subtitle="Open an existing Word, Markdown, or LaTeX paper and keep writing in Council"
      icon={<FileText className="size-4 text-accent" aria-hidden="true" />}
      footer={
        <div className="flex items-center justify-between gap-2 w-full">
          <div>
            {preview && (
              <Button
                variant="ghost"
                size="sm"
                onClick={resetState}
                disabled={committing}
                className="gap-1.5"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                Choose another file
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={committing}>
              Cancel
            </Button>
            <Button
              variant="default"
              size="sm"
              data-testid="import-manuscript-commit-btn"
              disabled={!preview || parsing || committing || Boolean(titleError)}
              onClick={() => void handleCommit()}
              className="gap-1.5"
            >
              {committing ? (
                <>
                  <Spinner size="xs" />
                  <span>Importing…</span>
                </>
              ) : (
                <>
                  <Check className="size-3.5" aria-hidden="true" />
                  <span>
                    {mode === 'replace' && activeSession ? 'Replace Current Draft' : 'Open in Editor'}
                  </span>
                </>
              )}
            </Button>
          </div>
        </div>
      }
    >
      <div className="px-5 py-4 space-y-4">
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_EXTENSIONS}
          data-testid="import-manuscript-file-input"
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleFile(file);
          }}
        />

        {error && (
          <StatusBanner
            tone="error"
            title="Could not import manuscript"
            description={error}
            onDismiss={() => setError(null)}
          />
        )}

        {parsing ? (
          <div
            data-testid="import-manuscript-loading"
            className="rounded-xl border border-hairline bg-desk/60 p-5 space-y-3"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-ink">
              <Spinner size="xs" className="text-accent" />
              <span>Parsing manuscript structure, headings, tables, and references…</span>
            </div>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-5/6" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : !preview ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            data-testid="import-manuscript-dropzone"
            className={`rounded-xl border border-dashed transition-colors ${
              dragging
                ? 'border-accent bg-accent-tint/40'
                : 'border-border-strong bg-desk/50 hover:border-accent/60'
            }`}
          >
            <EmptyState
              icon={<Upload className="size-5 text-accent" aria-hidden="true" />}
              title="Drop a .docx, .md, or .tex manuscript"
              description="Headings, tables, blockquotes, KaTeX math, and footnotes are converted cleanly into your editable Council draft."
              action={
                <Button
                  variant="default"
                  size="sm"
                  data-testid="import-manuscript-browse-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className="gap-1.5"
                >
                  <Upload className="size-3.5" aria-hidden="true" />
                  <span>Choose file</span>
                </Button>
              }
            />
          </div>
        ) : (
          <>
            <FormField
              label="Document Title"
              htmlFor="import-manuscript-title"
              required
              error={titleError}
              hint={`Parsed from ${preview.filename} (${formatLabel})`}
            >
              {(binding) => (
                <Input
                  {...binding}
                  value={title}
                  data-testid="import-manuscript-title-input"
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={() => setTitleTouched(true)}
                  placeholder="Enter manuscript title"
                />
              )}
            </FormField>

            {/* Compact structural summary bar — editorial hairline grid, tabular-nums */}
            <div
              data-testid="import-manuscript-stats"
              className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-xl border border-hairline bg-desk/60 p-3"
            >
              <div>
                <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                  Words
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums text-ink">
                  {preview.wordCount.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                  Headings
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums text-ink">
                  {preview.headingCount}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                  Footnotes
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums text-ink">
                  {preview.footnoteCount}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                  Tables / Math
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums text-ink">
                  {preview.tableCount} / {preview.mathBlockCount}
                </div>
              </div>
            </div>

            {preview.warnings.length > 0 && (
              <div className="rounded-xl border border-hairline bg-warn-tint/50 px-3.5 py-2.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-signal-warn">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Conversion notes</span>
                </div>
                <ul className="list-disc pl-4 text-[11.5px] text-ink-secondary space-y-0.5">
                  {preview.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <DisclosurePanel
              title="Destination & Library Links"
              subtitle={
                preview.matchedLibraryDocs.length > 0
                  ? `${selectedDocIds.length} of ${preview.matchedLibraryDocs.length} Library papers matched`
                  : activeSession
                    ? 'Open as new document or replace current draft'
                    : 'Opens as a new full-width draft'
              }
              defaultOpen={Boolean(activeSession) || preview.matchedLibraryDocs.length > 0}
              data-testid="import-manuscript-options-panel"
            >
              <div className="space-y-3">
                {activeSession && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                      Import Destination
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setMode('new')}
                        data-testid="import-mode-new"
                        className={`p-2.5 rounded-lg border text-left transition-colors ${
                          mode === 'new'
                            ? 'border-accent bg-accent-tint/40 text-ink'
                            : 'border-hairline bg-surface hover:bg-recessed text-ink-secondary'
                        }`}
                      >
                        <div className="text-[12px] font-medium text-ink">New Document</div>
                        <div className="text-[11px] text-ink-muted">
                          Opens in a fresh full-width manuscript tab
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMode('replace')}
                        data-testid="import-mode-replace"
                        className={`p-2.5 rounded-lg border text-left transition-colors ${
                          mode === 'replace'
                            ? 'border-accent bg-accent-tint/40 text-ink'
                            : 'border-hairline bg-surface hover:bg-recessed text-ink-secondary'
                        }`}
                      >
                        <div className="text-[12px] font-medium text-ink">Replace Current Draft</div>
                        <div className="text-[11px] text-ink-muted">
                          Saves an automatic snapshot in Version History first
                        </div>
                      </button>
                    </div>
                  </div>
                )}

                {preview.matchedLibraryDocs.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                      Matched Library Papers ({preview.matchedLibraryDocs.length})
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
                      {preview.matchedLibraryDocs.map((doc) => {
                        const checked = selectedDocIds.includes(doc.docId);
                        return (
                          <label
                            key={doc.docId}
                            className="flex items-start gap-2.5 p-2 rounded-lg border border-hairline bg-surface hover:bg-recessed cursor-pointer transition-colors"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleMatchedDoc(doc.docId)}
                              className="mt-0.5 accent-[var(--accent)]"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-[12px] font-medium text-ink line-clamp-1">
                                {doc.title}
                              </div>
                              <div className="text-[10.5px] text-ink-muted truncate">
                                {doc.authors.slice(0, 2).join(', ')}
                                {doc.year ? ` (${doc.year})` : ''} · matched by {doc.matchReason}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </DisclosurePanel>

            {/* Read-only Markdown preview */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                <span>Converted Draft Preview</span>
                <span className="tabular-nums">{formatLabel}</span>
              </div>
              <pre
                data-testid="import-manuscript-preview-text"
                className="max-h-56 overflow-y-auto rounded-xl border border-hairline bg-desk/60 p-3.5 text-[11.5px] font-mono text-ink-secondary whitespace-pre-wrap leading-relaxed"
              >
                {preview.markdown.slice(0, 3500)}
                {preview.markdown.length > 3500 ? '\n\n… (preview truncated, full manuscript will be imported)' : ''}
              </pre>
            </div>
          </>
        )}
      </div>
    </ResponsiveDrawer>
  );
}
