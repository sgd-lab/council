import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  Check,
  CheckCircle2,
  FileText,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { councilClient, type LibraryHit } from '../../council/client';
import {
  ROUND_TRIP_ACTION_META,
  ROUND_TRIP_KIND_LABELS,
  ROUND_TRIP_STATUS_LABELS,
  type LinkedEvidenceRef,
  type RoundTripImportRecord,
  type RoundTripItemRecord,
} from '../../council/roundTripTypes';
import {
  BooksMethodIcon,
  FileDiffIcon,
  GitMergeAiIcon,
  SealCheckIcon,
} from '../icons';
import type { StudioFeatureComponentProps } from './featurePanelRegistry';
import { ResponseLetterModal } from './ResponseLetterModal';
import { Button, EmptyState, OptionSelect, Skeleton } from '../ui';

type RoundTripFilterTab = 'all' | 'accept' | 'answer' | 'find_evidence' | 'resolved';

function isItemResolved(item: RoundTripItemRecord): boolean {
  return (
    item.status === 'applied' ||
    item.status === 'resolved' ||
    item.status === 'answered' ||
    item.status === 'rejected'
  );
}

function statusBadgeClass(status: RoundTripItemRecord['status']): string {
  switch (status) {
    case 'applied':
    case 'resolved':
    case 'answered':
      return 'bg-done-tint text-signal-done border-hairline';
    case 'accepted':
      return 'bg-accent/12 text-accent border-accent/30';
    case 'rejected':
      return 'bg-error-tint text-signal-error border-error-border';
    default:
      return 'bg-warn-tint text-signal-warn border-hairline';
  }
}

function kindBadgeClass(kind: RoundTripItemRecord['kind']): string {
  switch (kind) {
    case 'insertion':
      return 'bg-done-tint text-signal-done border-hairline';
    case 'deletion':
      return 'bg-error-tint text-signal-error border-error-border';
    default:
      return 'bg-desk text-ink-secondary border-hairline';
  }
}

function buildVaultSeedQuery(item: RoundTripItemRecord): string {
  const raw = (item.anchorText || item.commentText || item.sectionHeading || '').trim();
  const cleaned = raw
    .replace(/\[(?:ev-\d+|\d+)\]/g, ' ')
    .replace(/\([^)]{1,40}\)/g, ' ')
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.split(' ').slice(0, 12).join(' ');
}

export const SupervisorRoundTripPanel = memo(function SupervisorRoundTripPanel({
  session,
  onClose,
  onSessionUpdated,
  onOpenLibraryPassage,
  onShowToast,
}: StudioFeatureComponentProps) {
  const [imports, setImports] = useState<RoundTripImportRecord[]>([]);
  const [activeImport, setActiveImport] = useState<RoundTripImportRecord | null>(null);
  const [items, setItems] = useState<RoundTripItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const [filterTab, setFilterTab] = useState<RoundTripFilterTab>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  // Inline reply composer state
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [proposedDraft, setProposedDraft] = useState('');

  // Inline Vault evidence search state
  const [vaultOpenId, setVaultOpenId] = useState<string | null>(null);
  const [vaultQuery, setVaultQuery] = useState('');
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultHits, setVaultHits] = useState<LinkedEvidenceRef[]>([]);
  const [vaultError, setVaultError] = useState<string | null>(null);

  // Response Letter Modal state
  const [letterModalOpen, setLetterModalOpen] = useState(false);
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const armedDeleteTimerRef = useRef<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const vaultAbortRef = useRef<AbortController | null>(null);
  const activeSessionIdRef = useRef(session.id);
  activeSessionIdRef.current = session.id;
  const activeImportIdRef = useRef<string | null>(activeImport?.id ?? null);
  activeImportIdRef.current = activeImport?.id ?? null;

  const loadSessionImports = useCallback(
    async (preferredImportId?: string) => {
      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      setLoading(true);
      setErrorMessage(null);
      try {
        const res = await councilClient.getRoundTripForSession(session.id, {
          importId: preferredImportId,
          signal: controller.signal,
        });
        setImports(res.imports);
        setActiveImport(res.activeImport);
        setItems(res.items);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to load Supervisor Round Trip imports.',
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [session.id],
  );

  useEffect(() => {
    void loadSessionImports();
    return () => {
      loadAbortRef.current?.abort();
      vaultAbortRef.current?.abort();
      if (armedDeleteTimerRef.current !== null) window.clearTimeout(armedDeleteTimerRef.current);
    };
  }, [loadSessionImports]);

  const handleUploadFile = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith('.docx')) {
        setErrorMessage('Please select a Word (.docx) document with tracked changes or comments.');
        return;
      }
      setUploading(true);
      setErrorMessage(null);
      setNoticeMessage(null);
      try {
        const res = await councilClient.importRoundTripDocx(session.id, file);
        setActiveImport(res.importRecord);
        setItems(res.items);
        setImports((prev) => [
          res.importRecord,
          ...prev.filter((imp) => imp.id !== res.importRecord.id),
        ]);
        setFilterTab('all');
        const s = res.importRecord.summary;
        const msg = `Imported ${s.trackedChangesCount} tracked change(s) and ${s.commentsCount} comment(s) · ${s.citationPreservationPct}% citation links preserved.`;
        setNoticeMessage(msg);
        onShowToast?.(msg);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to parse Word document.',
        );
      } finally {
        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [onShowToast, session.id],
  );

  const onFileInputChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
        void handleUploadFile(file);
      }
    },
    [handleUploadFile],
  );

  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) {
        void handleUploadFile(file);
      }
    },
    [handleUploadFile],
  );

  const handlePatchItem = useCallback(
    async (
      itemId: string,
      patch: Parameters<typeof councilClient.updateRoundTripItem>[1],
      successMsg?: string,
    ) => {
      setBusyItemId(itemId);
      setErrorMessage(null);
      try {
        const res = await councilClient.updateRoundTripItem(itemId, patch);
        setItems((prev) => prev.map((it) => (it.id === itemId ? res.item : it)));
        setActiveImport((prev) => (prev ? { ...prev, summary: res.summary } : prev));
        setImports((prev) =>
          prev.map((imp) =>
            imp.id === res.item.importId ? { ...imp, summary: res.summary } : imp,
          ),
        );
        if (successMsg) {
          setNoticeMessage(successMsg);
          onShowToast?.(successMsg);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to update review item.');
      } finally {
        setBusyItemId(null);
      }
    },
    [onShowToast],
  );

  const handleOpenReply = useCallback(
    (item: RoundTripItemRecord) => {
      setVaultOpenId(null);
      if (replyOpenId === item.id) {
        setReplyOpenId(null);
        return;
      }
      setReplyDraft(item.responseText);
      setProposedDraft(item.proposedText);
      setReplyOpenId(item.id);
    },
    [replyOpenId],
  );

  const handleSaveReply = useCallback(
    async (item: RoundTripItemRecord) => {
      const nextStatus =
        item.status === 'open' || item.status === 'answered' ? 'answered' : item.status;
      await handlePatchItem(
        item.id,
        {
          responseText: replyDraft.trim(),
          proposedText: proposedDraft.trim(),
          status: nextStatus,
        },
        'Author response saved.',
      );
      setReplyOpenId(null);
    },
    [handlePatchItem, proposedDraft, replyDraft],
  );

  const runVaultSearch = useCallback(
    async (queryText: string) => {
      const trimmed = queryText.trim();
      vaultAbortRef.current?.abort();
      const controller = new AbortController();
      vaultAbortRef.current = controller;
      setVaultLoading(true);
      setVaultError(null);

      try {
        const localCandidates: LinkedEvidenceRef[] = [];
        const qTokens = trimmed
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length >= 3);

        for (const ev of session.evidence ?? []) {
          const excerptText = ev.fullTextExcerpt || ev.rawSnippet || ev.title;
          const hay = `${ev.title} ${excerptText} ${ev.authors?.join(' ') ?? ''}`.toLowerCase();
          const score = qTokens.reduce((acc, tok) => acc + (hay.includes(tok) ? 1 : 0), 0);
          if (qTokens.length === 0 || score > 0) {
            const authorSurname = ev.authors?.[0]?.split(/\s+/).slice(-1)[0] || ev.id;
            const yearBit = ev.publicationYear ? `, ${ev.publicationYear}` : '';
            localCandidates.push({
              docId: ev.vaultDocId || ev.id,
              chunkId: ev.vaultChunkId,
              title: ev.title,
              citationLabel: `${authorSurname}${yearBit}`,
              page: ev.vaultPageNumber ?? null,
              excerpt: excerptText.slice(0, 320),
              doi: ev.doi,
            });
          }
        }

        let remoteCandidates: LinkedEvidenceRef[] = [];
        if (trimmed) {
          try {
            const res = await councilClient.searchLibrary({
              query: trimmed,
              councilId: session.id,
              topK: 6,
            });
            remoteCandidates = (res.hits ?? []).map((hit: LibraryHit) => ({
              docId: hit.docId,
              title: hit.docTitle || hit.docId,
              citationLabel: hit.docTitle
                ? hit.docTitle.slice(0, 48)
                : hit.docId,
              page: hit.pageNumber ?? hit.page ?? null,
              excerpt: (hit.text || '').slice(0, 320),
            }));
          } catch {
            // Fall back cleanly to session evidence candidates if Vault search returns empty/offline
          }
        }

        if (controller.signal.aborted) return;

        const merged: LinkedEvidenceRef[] = [];
        const seen = new Set<string>();
        for (const cand of [...remoteCandidates, ...localCandidates]) {
          const key = `${cand.docId}::${cand.page ?? ''}::${cand.excerpt.slice(0, 40)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(cand);
          if (merged.length >= 8) break;
        }
        setVaultHits(merged);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setVaultError(err instanceof Error ? err.message : 'Vault search failed.');
      } finally {
        if (!controller.signal.aborted) {
          setVaultLoading(false);
        }
      }
    },
    [session.evidence, session.id],
  );

  const handleOpenVaultPicker = useCallback(
    (item: RoundTripItemRecord) => {
      setReplyOpenId(null);
      if (vaultOpenId === item.id) {
        setVaultOpenId(null);
        return;
      }
      const seed = buildVaultSeedQuery(item);
      setVaultOpenId(item.id);
      setVaultQuery(seed);
      void runVaultSearch(seed);
    },
    [runVaultSearch, vaultOpenId],
  );

  const handleAttachEvidence = useCallback(
    async (item: RoundTripItemRecord, evidence: LinkedEvidenceRef) => {
      await handlePatchItem(
        item.id,
        {
          appendEvidence: evidence,
          status: item.status === 'open' ? 'resolved' : item.status,
        },
        `Attached "${evidence.citationLabel}" to ${item.pageRef}.`,
      );
    },
    [handlePatchItem],
  );

  const handleApplyAccepted = useCallback(async () => {
    if (!activeImport) return;
    const targetImportId = activeImport.id;
    const targetSessionId = session.id;
    setApplying(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await councilClient.applyAcceptedRoundTripEdits(targetImportId);
      if (
        activeSessionIdRef.current !== targetSessionId ||
        activeImportIdRef.current !== targetImportId
      ) {
        return;
      }
      setItems(res.items);
      setActiveImport((prev) =>
        prev && prev.id === targetImportId ? { ...prev, summary: res.summary } : prev,
      );
      setImports((prev) =>
        prev.map((imp) =>
          imp.id === targetImportId ? { ...imp, summary: res.summary } : imp,
        ),
      );
      // Sync live TipTap editor & studio session immediately
      try {
        const refreshedSession = await councilClient.getCouncil(targetSessionId);
        if (activeSessionIdRef.current !== targetSessionId) return;
        onSessionUpdated?.(refreshedSession);
      } catch {
        if (activeSessionIdRef.current !== targetSessionId) return;
        onSessionUpdated?.({
          ...session,
          report: {
            ...session.report,
            markdown: res.markdown,
          },
        });
      }
      const msg = `Applied ${res.appliedCount} accepted edit(s) to draft · ${res.preservedCitationsRetained} inline citation(s) preserved.`;
      setNoticeMessage(msg);
      onShowToast?.(msg);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to apply accepted edits to draft.',
        );
      }
    } finally {
      setApplying(false);
    }
  }, [activeImport, onSessionUpdated, onShowToast, session]);

  const handleDeleteImport = useCallback(
    async (importId: string) => {
      if (armedDeleteId !== importId) {
        setArmedDeleteId(importId);
        if (armedDeleteTimerRef.current !== null) window.clearTimeout(armedDeleteTimerRef.current);
        armedDeleteTimerRef.current = window.setTimeout(() => {
          armedDeleteTimerRef.current = null;
          setArmedDeleteId((prev) => (prev === importId ? null : prev));
        }, 3500);
        return;
      }
      if (armedDeleteTimerRef.current !== null) {
        window.clearTimeout(armedDeleteTimerRef.current);
        armedDeleteTimerRef.current = null;
      }
      setArmedDeleteId(null);
      setErrorMessage(null);
      try {
        await councilClient.deleteRoundTripImport(importId);
        onShowToast?.('Removed round-trip import.');
        await loadSessionImports();
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to delete import.');
      }
    },
    [armedDeleteId, loadSessionImports, onShowToast],
  );

  const acceptedPendingCount = useMemo(
    () => items.filter((item) => item.status === 'accepted').length,
    [items],
  );

  const tabCounts = useMemo(() => {
    let accept = 0;
    let answer = 0;
    let findEvidence = 0;
    let resolved = 0;
    for (const item of items) {
      if (isItemResolved(item)) resolved += 1;
      if (item.actionType === 'accept') accept += 1;
      else if (item.actionType === 'answer') answer += 1;
      else if (item.actionType === 'find_evidence') findEvidence += 1;
    }
    return {
      all: items.length,
      accept,
      answer,
      find_evidence: findEvidence,
      resolved,
    };
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return items.filter((item) => {
      if (filterTab === 'resolved') {
        if (!isItemResolved(item)) return false;
      } else if (filterTab !== 'all') {
        if (item.actionType !== filterTab) return false;
      }
      if (!q) return true;
      const haystack = `${item.author} ${item.sectionHeading} ${item.pageRef} ${item.anchorText} ${item.commentText} ${item.proposedText} ${item.responseText}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [filterTab, items, searchTerm]);

  const manuscriptTitle = session.report?.title || session.title || 'Manuscript';

  return (
    <aside
      data-testid="supervisor-roundtrip-panel"
      className="print-hide flex h-full w-full flex-col bg-surface text-ink"
      aria-label="Supervisor Round Trip"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-hairline bg-desk/75 px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface text-accent">
            <GitMergeAiIcon className="h-4 w-4" aria-hidden />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-[13px] font-semibold text-ink truncate">
                Supervisor Round Trip
              </h2>
              <kbd className="rounded border border-hairline bg-surface px-1 py-0.5 font-mono text-[9.5px] text-ink-muted">
                Alt+W
              </kbd>
            </div>
            <p className="text-[11px] text-ink-muted truncate">
              Word tracked changes, anchored comments &amp; response letter
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Supervisor Round Trip"
          className="rounded-lg p-1.5 text-ink-muted hover:bg-surface hover:text-ink transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Upload Dropzone & Import Switcher */}
      <div className="border-b border-hairline bg-desk/35 px-4 py-3 space-y-2.5">
        <input
          ref={fileInputRef}
          type="file"
          accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          onChange={onFileInputChange}
          data-testid="roundtrip-file-input"
          className="hidden"
        />

        {!activeImport ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={onDrop}
            onClick={() => !uploading && fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !uploading) {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            data-testid="roundtrip-dropzone"
            className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-3.5 py-5 text-center transition-colors ${
              isDragging
                ? 'border-accent bg-accent/10'
                : 'border-hairline-strong bg-surface hover:border-accent/60 hover:bg-paper'
            }`}
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-desk text-accent">
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
            </div>
            <div>
              <div className="text-xs font-medium text-ink">
                {uploading
                  ? 'Parsing OOXML tracked changes & citation links…'
                  : 'Drop reviewed Word (.docx) here or click to browse'}
              </div>
              <div className="text-[10.5px] text-ink-muted">
                Preserves &lt;w:ins&gt;, &lt;w:del&gt;, anchored comments &amp; Council citation bookmarks
              </div>
            </div>
          </div>
        ) : (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={onDrop}
            data-testid="roundtrip-dropzone"
            className={`flex items-center gap-1.5 rounded-lg transition-colors ${
              isDragging ? 'ring-2 ring-accent bg-accent/10 p-1' : ''
            }`}
          >
            <OptionSelect
              ariaLabel="Select imported Word review"
              value={activeImport.id}
              onChange={(nextId) => void loadSessionImports(nextId)}
              options={imports.map((imp) => ({
                value: imp.id,
                label: imp.filename,
                description: imp.reviewerName,
                meta: `${imp.summary.totalItems}`,
              }))}
              size="sm"
              fullWidth
              minMenuWidth="w-[280px]"
              className="flex-1 min-w-0 bg-surface"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              title="Import another reviewed Word (.docx) file"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[11px] font-medium text-ink hover:border-accent/60 hover:text-accent transition-colors disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>Import .docx</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteImport(activeImport.id)}
              title={armedDeleteId === activeImport.id ? 'Click again to confirm deletion' : 'Delete this import'}
              aria-label={armedDeleteId === activeImport.id ? 'Confirm delete import' : 'Delete this import'}
              className={`inline-flex items-center gap-1 rounded-lg border transition-colors ${
                armedDeleteId === activeImport.id
                  ? 'border-error-border bg-error-tint px-2 py-1.5 text-[11px] font-medium text-signal-error'
                  : 'border-hairline bg-surface p-1.5 text-ink-muted hover:text-signal-error hover:border-error-border'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {armedDeleteId === activeImport.id && <span>Confirm?</span>}
            </button>
          </div>
        )}
      </div>

      {/* Notices / Errors */}
      {errorMessage && (
        <div className="mx-4 mt-3 flex items-start justify-between gap-2 rounded-xl border border-error-border bg-error-tint px-3 py-2 text-xs text-signal-error">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            aria-label="Dismiss error"
            className="shrink-0 opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {noticeMessage && (
        <div className="mx-4 mt-3 flex items-start justify-between gap-2 rounded-xl border border-hairline bg-done-tint px-3 py-2 text-xs text-signal-done">
          <span>{noticeMessage}</span>
          <button
            type="button"
            onClick={() => setNoticeMessage(null)}
            aria-label="Dismiss notice"
            className="shrink-0 opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Active Import Summary Strip + Primary CTAs */}
      {activeImport && (
        <div className="border-b border-hairline bg-paper px-4 py-3 space-y-2.5">
          <div
            data-testid="roundtrip-stats-strip"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] font-medium text-ink tabular-nums"
          >
            <span className="inline-flex items-center gap-1">
              <FileDiffIcon className="h-3.5 w-3.5 text-accent" aria-hidden />
              {activeImport.summary.trackedChangesCount} Tracked Change
              {activeImport.summary.trackedChangesCount === 1 ? '' : 's'}
            </span>
            <span className="text-ink-muted">·</span>
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="h-3.5 w-3.5 text-accent" aria-hidden />
              {activeImport.summary.commentsCount} Comment
              {activeImport.summary.commentsCount === 1 ? '' : 's'}
            </span>
            <span className="text-ink-muted">·</span>
            <span className="inline-flex items-center gap-1 text-signal-done">
              <SealCheckIcon className="h-3.5 w-3.5" aria-hidden />
              {activeImport.summary.citationPreservationPct}% Citation Links Preserved
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleApplyAccepted()}
              disabled={acceptedPendingCount === 0 || applying}
              data-testid="roundtrip-apply-accepted-btn"
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-95 transition-opacity disabled:opacity-45"
            >
              {applying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              <span className="tabular-nums">
                Apply Accepted to Draft ({acceptedPendingCount})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setLetterModalOpen(true)}
              disabled={items.length === 0}
              data-testid="roundtrip-response-letter-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-desk transition-colors disabled:opacity-45"
            >
              <FileText className="h-3.5 w-3.5 text-accent" />
              <span>Generate Response Letter</span>
            </button>
          </div>

          {/* Filter Tabs + Search */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div
              role="tablist"
              aria-label="Filter review tasks"
              className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-hairline bg-desk p-0.5"
            >
              {(
                [
                  ['all', `All (${tabCounts.all})`],
                  ['accept', `Accept (${tabCounts.accept})`],
                  ['answer', `Answer (${tabCounts.answer})`],
                  ['find_evidence', `Find Evidence (${tabCounts.find_evidence})`],
                  ['resolved', `Resolved (${tabCounts.resolved})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filterTab === key}
                  data-testid={`roundtrip-filter-${key}`}
                  onClick={() => setFilterTab(key)}
                  className={`rounded-md px-2 py-1 text-[10.5px] font-medium tabular-nums transition-colors ${
                    filterTab === key
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {items.length > 4 && (
              <div className="relative min-w-[140px] flex-1 max-w-[200px]">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-muted" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filter items…"
                  className="w-full rounded-lg border border-hairline bg-surface py-1 pl-6 pr-2 text-[11px] text-ink focus:outline-none focus:border-accent"
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Task List Body */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {loading ? (
          <div
            role="status"
            aria-busy="true"
            aria-label="Loading supervisor review imports"
            className="space-y-2.5 py-2"
          >
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="rounded-xl border border-hairline bg-desk/50 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-4 w-16 rounded-full" />
                </div>
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-[84%]" />
              </div>
            ))}
          </div>
        ) : !activeImport ? (
          <EmptyState
            bordered
            icon={<GitMergeAiIcon className="h-5 w-5 text-accent" aria-hidden="true" />}
            title="No Word Round-Trip imported yet"
            description="Export your manuscript to Word (.docx) from Studio—Council embeds invisible citation bookmarks—then drop your supervisor's commented or redlined .docx here to triage edits and draft a Point-by-Point Response Letter."
          />
        ) : visibleItems.length === 0 ? (
          <EmptyState
            compact
            bordered
            title="No review tasks match this filter"
            description="Clear the search query or switch the filter tab to inspect remaining supervisor items."
            action={
              (searchTerm.trim() || filterTab !== 'all') ? (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setSearchTerm('');
                    setFilterTab('all');
                  }}
                >
                  Reset filter
                </Button>
              ) : undefined
            }
          />
        ) : (
          visibleItems.map((item) => {
            const isBusy = busyItemId === item.id;
            const isReplyOpen = replyOpenId === item.id;
            const isVaultOpen = vaultOpenId === item.id;

            return (
              <article
                key={item.id}
                data-testid={`roundtrip-item-${item.id}`}
                className="rounded-xl border border-hairline bg-paper p-3.5 space-y-2.5 shadow-2xs"
              >
                {/* Card Top Meta */}
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="text-xs font-semibold text-ink truncate">
                      {item.author}
                    </span>
                    <span className="rounded border border-hairline bg-desk px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary tabular-nums">
                      {item.pageRef}
                    </span>
                    {item.sectionHeading && (
                      <span className="truncate max-w-[170px] text-[10.5px] text-ink-muted">
                        {item.sectionHeading}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${kindBadgeClass(item.kind)}`}
                    >
                      {ROUND_TRIP_KIND_LABELS[item.kind]}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusBadgeClass(item.status)}`}
                    >
                      {ROUND_TRIP_STATUS_LABELS[item.status]}
                    </span>
                  </div>
                </div>

                {/* Anchored Text & Preserved Citation Pills */}
                {item.anchorText && (
                  <div className="rounded-lg border border-hairline bg-desk/60 px-2.5 py-2 space-y-1.5">
                    <div className="text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                      Anchored Manuscript Text
                    </div>
                    <p className="text-xs text-ink leading-relaxed">
                      &ldquo;{item.anchorText}&rdquo;
                    </p>
                    {item.preservedCitations.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <span className="text-[10px] text-signal-done font-medium mr-0.5">
                          Preserved Links:
                        </span>
                        {item.preservedCitations.map((cite, idx) => (
                          <button
                            key={`${cite.rawMarker}-${idx}`}
                            type="button"
                            onClick={() =>
                              onOpenLibraryPassage?.({
                                docId: cite.docId,
                                page: cite.page ?? undefined,
                                text: cite.label,
                              })
                            }
                            title={`Open ${cite.docId}${cite.page ? ` (p. ${cite.page})` : ''} in Knowledge Vault`}
                            className="inline-flex items-center gap-1 rounded border border-hairline bg-surface px-1.5 py-0.5 font-mono text-[10px] text-accent hover:border-accent transition-colors"
                          >
                            <SealCheckIcon className="h-2.5 w-2.5" aria-hidden />
                            <span>{cite.label}</span>
                            {cite.page ? (
                              <span className="text-ink-muted tabular-nums">p.{cite.page}</span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Visual Diff / Supervisor Comment */}
                {item.kind === 'deletion' ? (
                  <div className="rounded-lg border border-error-border bg-error-tint/70 px-2.5 py-1.5 text-xs text-signal-error">
                    <span className="font-mono font-semibold mr-1.5">-</span>
                    <span className="line-through">{item.anchorText}</span>
                  </div>
                ) : item.kind === 'insertion' ? (
                  <div className="rounded-lg border border-hairline bg-done-tint px-2.5 py-1.5 text-xs text-signal-done">
                    <span className="font-mono font-semibold mr-1.5">+</span>
                    <span>{item.proposedText}</span>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <p className="text-xs text-ink leading-relaxed">{item.commentText}</p>
                    {item.proposedText && (
                      <div className="rounded-lg border border-hairline bg-done-tint/70 px-2.5 py-1.5 text-[11.5px] text-signal-done">
                        <span className="font-medium mr-1">Suggested edit:</span>
                        <span>{item.proposedText}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Triage Rationale */}
                <div className="flex items-center gap-1.5 text-[10.5px] text-ink-muted">
                  <Sparkles className="h-3 w-3 text-accent shrink-0" />
                  <span>
                    Triage:{' '}
                    <strong className="font-medium text-ink">
                      {ROUND_TRIP_ACTION_META[item.actionType].shortLabel}
                    </strong>{' '}
                    — {item.triageReason}
                  </span>
                </div>

                {/* Linked Evidence Chips */}
                {item.linkedEvidence.length > 0 && (
                  <div className="rounded-lg border border-hairline bg-done-tint/45 px-2.5 py-2 space-y-1.5">
                    <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-signal-done">
                      <BooksMethodIcon className="h-3 w-3" aria-hidden />
                      <span>Attached Supporting Evidence ({item.linkedEvidence.length})</span>
                    </div>
                    {item.linkedEvidence.map((ev, idx) => (
                      <div
                        key={`${ev.docId}-${idx}`}
                        className="flex items-start justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-ink">{ev.citationLabel}</span>
                          {ev.page ? (
                            <span className="ml-1 font-mono text-[10px] text-ink-muted tabular-nums">
                              p. {ev.page}
                            </span>
                          ) : null}
                          <p className="text-ink-muted line-clamp-2">{ev.excerpt}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void handlePatchItem(item.id, {
                              linkedEvidence: item.linkedEvidence.filter((_, i) => i !== idx),
                            })
                          }
                          aria-label="Remove attached evidence"
                          className="shrink-0 text-ink-muted hover:text-signal-error"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Saved Author Reply */}
                {item.responseText && !isReplyOpen && (
                  <div className="rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[11.5px] text-ink">
                    <span className="font-semibold text-accent mr-1">Author Reply:</span>
                    <span>{item.responseText}</span>
                  </div>
                )}

                {/* 1-Click Action Row */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-hairline/70">
                  <button
                    type="button"
                    disabled={isBusy || item.status === 'applied'}
                    data-testid={`roundtrip-accept-${item.id}`}
                    onClick={() =>
                      void handlePatchItem(
                        item.id,
                        { status: 'accepted', actionType: 'accept' },
                        'Marked accepted — click "Apply Accepted to Draft" when ready.',
                      )
                    }
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-45 ${
                      item.status === 'accepted' || item.status === 'applied'
                        ? 'border-accent/40 bg-accent/15 text-accent'
                        : 'border-hairline bg-surface text-ink hover:bg-desk'
                    }`}
                  >
                    <Check className="h-3 w-3" />
                    <span>{item.status === 'applied' ? 'Applied' : 'Accept Edit'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid={`roundtrip-reject-${item.id}`}
                    onClick={() =>
                      void handlePatchItem(
                        item.id,
                        { status: 'rejected', actionType: 'reject' },
                        'Marked declined for response letter.',
                      )
                    }
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-45 ${
                      item.status === 'rejected'
                        ? 'border-error-border bg-error-tint text-signal-error'
                        : 'border-hairline bg-surface text-ink hover:bg-desk'
                    }`}
                  >
                    <XCircle className="h-3 w-3" />
                    <span>Reject</span>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid={`roundtrip-reply-${item.id}`}
                    onClick={() => handleOpenReply(item)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                      isReplyOpen
                        ? 'border-accent/40 bg-accent/12 text-accent'
                        : 'border-hairline bg-surface text-ink hover:bg-desk'
                    }`}
                  >
                    <MessageSquare className="h-3 w-3" />
                    <span>Draft Reply</span>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid={`roundtrip-vault-${item.id}`}
                    onClick={() => handleOpenVaultPicker(item)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                      isVaultOpen
                        ? 'border-accent/40 bg-accent/12 text-accent'
                        : 'border-hairline bg-surface text-ink hover:bg-desk'
                    }`}
                  >
                    <Search className="h-3 w-3" />
                    <span>Find Evidence in Vault</span>
                  </button>
                </div>

                {/* Inline Reply Composer */}
                {isReplyOpen && (
                  <div className="rounded-lg border border-hairline bg-desk/60 p-2.5 space-y-2">
                    <label className="block text-[10.5px] font-medium text-ink-muted">
                      Point-by-Point Author Reply
                    </label>
                    <textarea
                      rows={3}
                      value={replyDraft}
                      onChange={(e) => setReplyDraft(e.target.value)}
                      data-testid={`roundtrip-reply-textarea-${item.id}`}
                      placeholder="Write your clear, scholarly response for the Response Letter…"
                      className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:border-accent"
                    />
                    {item.kind === 'comment' && (
                      <div>
                        <label className="block text-[10.5px] font-medium text-ink-muted mb-1">
                          Optional Replacement Wording (for Apply Accepted)
                        </label>
                        <input
                          type="text"
                          value={proposedDraft}
                          onChange={(e) => setProposedDraft(e.target.value)}
                          placeholder="Revised sentence to replace anchored text…"
                          className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:border-accent"
                        />
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setReplyOpenId(null)}
                        className="rounded-md border border-hairline bg-surface px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`roundtrip-save-reply-${item.id}`}
                        onClick={() => void handleSaveReply(item)}
                        className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-95 disabled:opacity-50"
                      >
                        Save Reply
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Vault Evidence Search Picker */}
                {isVaultOpen && (
                  <div className="rounded-lg border border-hairline bg-desk/60 p-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={vaultQuery}
                        onChange={(e) => setVaultQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void runVaultSearch(vaultQuery);
                          }
                        }}
                        placeholder="Search Knowledge Vault & session evidence…"
                        className="flex-1 min-w-0 rounded-lg border border-hairline bg-surface px-2.5 py-1 text-xs text-ink focus:outline-none focus:border-accent"
                      />
                      <button
                        type="button"
                        onClick={() => void runVaultSearch(vaultQuery)}
                        disabled={vaultLoading}
                        className="rounded-lg border border-hairline bg-surface px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-paper"
                      >
                        {vaultLoading ? 'Searching…' : 'Search'}
                      </button>
                    </div>

                    {vaultError && (
                      <p className="text-[11px] text-signal-error">{vaultError}</p>
                    )}

                    {vaultLoading ? (
                      <div className="flex items-center gap-1.5 py-3 text-[11px] text-ink-muted">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                        <span>Searching RAG Vault passages…</span>
                      </div>
                    ) : vaultHits.length === 0 ? (
                      <p className="py-2 text-[11px] text-ink-muted">
                        No matching Vault passages found. Try broadening your query or upload PDFs
                        to the Knowledge Vault.
                      </p>
                    ) : (
                      <div className="max-h-48 overflow-y-auto space-y-1.5">
                        {vaultHits.map((hit, idx) => (
                          <div
                            key={`${hit.docId}-${idx}`}
                            className="flex items-start justify-between gap-2 rounded-lg border border-hairline bg-surface p-2"
                          >
                            <div className="min-w-0">
                              <div className="text-[11px] font-semibold text-ink truncate">
                                {hit.citationLabel}
                                {hit.page ? (
                                  <span className="ml-1 font-mono text-[10px] text-ink-muted tabular-nums">
                                    p. {hit.page}
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-[10.5px] text-ink-muted line-clamp-2">
                                {hit.excerpt}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAttachEvidence(item, hit)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-hairline bg-desk px-2 py-1 text-[10.5px] font-medium text-ink hover:border-accent hover:text-accent transition-colors"
                            >
                              <Plus className="h-3 w-3" />
                              <span>Attach</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Response Letter Modal */}
      {activeImport && (
        <ResponseLetterModal
          open={letterModalOpen}
          importRecord={activeImport}
          manuscriptTitle={manuscriptTitle}
          onClose={() => setLetterModalOpen(false)}
          onShowToast={onShowToast}
        />
      )}
    </aside>
  );
});

export default SupervisorRoundTripPanel;
