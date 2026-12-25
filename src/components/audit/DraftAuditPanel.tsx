import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { LegendList } from '@legendapp/list/react';
import {
  AlertCircle,
  Download,
  FileText,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import {
  computeDraftAuditSummaryCounts,
  type DraftAuditDetail,
  type DraftAuditFilterTab,
  type DraftAuditItem,
  type DraftAuditRecord,
  type DraftAuditStreamEvent,
  type DraftAuditUserDecision,
} from '../../council/draftAuditTypes';
import { ChecklistIcon } from '../icons';
import type { StudioFeatureComponentProps } from '../studio/featurePanelRegistry';
import { Button, Input, Spinner } from '../ui';
import { AuditItemDiffCard } from './AuditItemDiffCard';

const FILTER_TABS: ReadonlyArray<{ id: DraftAuditFilterTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'supported', label: 'Supported' },
  { id: 'stretched', label: 'Stretched' },
  { id: 'not_supported', label: 'Not Supported' },
  { id: 'cites_review_not_original', label: 'Cites Review' },
  { id: 'source_unavailable', label: 'Unavailable' },
  { id: 'metadata_mismatch', label: 'Metadata Mismatch' },
];

export default function DraftAuditPanel({
  session,
  draftMarkdown,
  onClose,
  onOpenLibraryPassage,
  onShowToast,
}: StudioFeatureComponentProps) {
  const [expanded, setExpanded] = useState(false);
  const [audits, setAudits] = useState<DraftAuditRecord[]>([]);
  const [activeDetail, setActiveDetail] = useState<DraftAuditDetail | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [starting, setStarting] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [offlineOnly, setOfflineOnly] = useState(true);
  const [filterTab, setFilterTab] = useState<DraftAuditFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [busyItemIds, setBusyItemIds] = useState<Set<string>>(() => new Set());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stopStreamRef = useRef<(() => void) | null>(null);

  const stopActiveStream = useCallback(() => {
    if (stopStreamRef.current) {
      stopStreamRef.current();
      stopStreamRef.current = null;
    }
    setStreaming(false);
  }, []);

  useEffect(() => {
    return () => {
      stopActiveStream();
    };
  }, [stopActiveStream]);

  // Load saved audits for this session
  const loadSessionAudits = useCallback(
    async (selectAuditId?: string, signal?: AbortSignal) => {
      setLoadingList(true);
      setErrorMessage(null);
      try {
        const res = await councilClient.listSessionDraftAudits(session.id, signal);
        if (signal?.aborted) return;
        setAudits(res.audits);
        const targetId = selectAuditId || res.audits[0]?.id;
        if (targetId) {
          const detail = await councilClient.getDraftAudit(targetId, signal);
          if (!signal?.aborted) {
            setActiveDetail({
              audit: detail.audit,
              items: detail.items,
              summary: detail.summary,
            });
          }
        } else {
          setActiveDetail(null);
        }
      } catch (err) {
        if (signal?.aborted) return;
        setErrorMessage(err instanceof Error ? err.message : 'Unable to load draft audits.');
      } finally {
        if (!signal?.aborted) setLoadingList(false);
      }
    },
    [session.id],
  );

  const activeSessionIdRef = useRef(session.id);

  useEffect(() => {
    activeSessionIdRef.current = session.id;
    const controller = new AbortController();
    stopActiveStream();
    setAudits([]);
    setActiveDetail(null);
    setFilterTab('all');
    setSearchQuery('');
    setErrorMessage(null);
    setBusyItemIds(new Set());
    void loadSessionAudits(undefined, controller.signal);
    return () => controller.abort();
  }, [session.id, loadSessionAudits, stopActiveStream]);

  // Connect to SSE stream for a prepared/paused audit
  const startStreamForAudit = useCallback(
    (auditId: string, useOfflineOnly: boolean) => {
      const sessionAtStart = session.id;
      stopActiveStream();
      setStreaming(true);
      setErrorMessage(null);

      const unsubscribe = councilClient.streamDraftAudit(
        auditId,
        {
          onEvent: (event: DraftAuditStreamEvent) => {
            if (activeSessionIdRef.current !== sessionAtStart) return;
            if (event.type === 'init') {
              setActiveDetail({
                audit: event.audit,
                items: event.items,
                summary: event.summary,
              });
              setAudits((prev) => [
                event.audit,
                ...prev.filter((a) => a.id !== event.audit.id),
              ]);
            } else if (event.type === 'item') {
              setActiveDetail((prev) => {
                if (!prev || prev.audit.id !== event.auditId) return prev;
                const nextItems = prev.items.map((it) =>
                  it.id === event.item.id ? event.item : it,
                );
                const nextAudit: DraftAuditRecord = {
                  ...prev.audit,
                  completedCitations: event.completedCitations,
                  totalCitations: event.totalCitations,
                  status: 'running',
                };
                return {
                  audit: nextAudit,
                  items: nextItems,
                  summary: event.summary,
                };
              });
            } else if (event.type === 'checkpoint') {
              setActiveDetail((prev) => {
                if (!prev || prev.audit.id !== event.auditId) return prev;
                return {
                  ...prev,
                  audit: {
                    ...prev.audit,
                    completedCitations: event.completedCitations,
                    totalCitations: event.totalCitations,
                    updatedAt: event.persistedAt,
                  },
                };
              });
            } else if (event.type === 'complete') {
              stopStreamRef.current = null;
              setActiveDetail((prev) =>
                prev && prev.audit.id === event.audit.id
                  ? { ...prev, audit: event.audit, summary: event.summary }
                  : prev,
              );
              setAudits((prev) => [
                event.audit,
                ...prev.filter((a) => a.id !== event.audit.id),
              ]);
              setStreaming(false);
              onShowToast?.(
                `Audit complete: ${event.summary.total} citation${event.summary.total === 1 ? '' : 's'} checked.`,
                3200,
              );
            } else if (event.type === 'paused') {
              stopStreamRef.current = null;
              setActiveDetail((prev) =>
                prev && prev.audit.id === event.audit.id
                  ? { ...prev, audit: event.audit, summary: event.summary }
                  : prev,
              );
              setAudits((prev) => [
                event.audit,
                ...prev.filter((a) => a.id !== event.audit.id),
              ]);
              setStreaming(false);
              onShowToast?.('Audit paused and checkpointed. Click Resume anytime.', 3000);
            } else if (event.type === 'error') {
              stopStreamRef.current = null;
              setErrorMessage(event.message);
              setStreaming(false);
            }
          },
          onError: (err) => {
            if (activeSessionIdRef.current !== sessionAtStart) return;
            stopStreamRef.current = null;
            setErrorMessage(err.message);
            setStreaming(false);
          },
          onClose: () => {
            if (activeSessionIdRef.current !== sessionAtStart) return;
            stopStreamRef.current = null;
            setStreaming(false);
          },
        },
        { offlineOnly: useOfflineOnly },
      );

      stopStreamRef.current = unsubscribe;
    },
    [onShowToast, session.id, stopActiveStream],
  );

  const handleAuditCurrentDraft = useCallback(async () => {
    const markdown = draftMarkdown.trim() || session.report.markdown.trim();
    if (!markdown) {
      setErrorMessage('The current Studio draft is empty. Write a draft or upload a manuscript file.');
      return;
    }
    setStarting(true);
    setErrorMessage(null);
    setFilterTab('all');
    try {
      const prepared = await councilClient.startDraftAuditFromSession({
        sessionId: session.id,
        filename: `${(session.title || 'studio-draft').trim()}.md`,
        markdown,
        offlineOnly,
        runImmediately: false,
      });
      setActiveDetail({
        audit: prepared.audit,
        items: prepared.items,
        summary: prepared.summary,
      });
      setAudits((prev) => [
        prepared.audit,
        ...prev.filter((a) => a.id !== prepared.audit.id),
      ]);
      if (prepared.audit.totalCitations > 0) {
        startStreamForAudit(prepared.audit.id, offlineOnly);
      } else {
        onShowToast?.('No inline citations found in the current draft.', 3000);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to start Studio draft audit.');
    } finally {
      setStarting(false);
    }
  }, [draftMarkdown, offlineOnly, onShowToast, session.id, session.report.markdown, session.title, startStreamForAudit]);

  const handleUploadFile = useCallback(
    async (file: File) => {
      setStarting(true);
      setErrorMessage(null);
      setFilterTab('all');
      try {
        const prepared = await councilClient.startDraftAuditFromFile(session.id, file, {
          offlineOnly,
          runImmediately: false,
        });
        setActiveDetail({
          audit: prepared.audit,
          items: prepared.items,
          summary: prepared.summary,
        });
        setAudits((prev) => [
          prepared.audit,
          ...prev.filter((a) => a.id !== prepared.audit.id),
        ]);
        if (prepared.audit.totalCitations > 0) {
          startStreamForAudit(prepared.audit.id, offlineOnly);
        } else {
          onShowToast?.(`No inline citations detected in "${file.name}".`, 3000);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to upload manuscript for audit.');
      } finally {
        setStarting(false);
      }
    },
    [offlineOnly, onShowToast, session.id, startStreamForAudit],
  );

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      void handleUploadFile(file);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleUploadFile(file);
    }
  };

  const handlePauseAudit = useCallback(async () => {
    if (!activeDetail) return;
    stopActiveStream();
    try {
      const paused = await councilClient.pauseDraftAudit(activeDetail.audit.id);
      setActiveDetail({
        audit: paused.audit,
        items: paused.items,
        summary: paused.summary,
      });
    } catch {
      // Stream disconnect already triggers checkpoint pause
    }
  }, [activeDetail, stopActiveStream]);

  const handleResumeAudit = useCallback(() => {
    if (!activeDetail) return;
    startStreamForAudit(activeDetail.audit.id, offlineOnly);
  }, [activeDetail, offlineOnly, startStreamForAudit]);

  const handleSelectAudit = useCallback(
    async (auditId: string) => {
      stopActiveStream();
      setErrorMessage(null);
      try {
        const detail = await councilClient.getDraftAudit(auditId);
        setActiveDetail({
          audit: detail.audit,
          items: detail.items,
          summary: detail.summary,
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to load selected audit.');
      }
    },
    [stopActiveStream],
  );

  const handleDeleteAudit = useCallback(async () => {
    if (!activeDetail) return;
    const deletedId = activeDetail.audit.id;
    const sessionAtDelete = session.id;
    stopActiveStream();
    try {
      await councilClient.deleteDraftAudit(deletedId);
      if (activeSessionIdRef.current !== sessionAtDelete) return;
      let nextAuditId: string | null = null;
      setAudits((prev) => {
        const remaining = prev.filter((a) => a.id !== deletedId);
        nextAuditId = remaining[0]?.id ?? null;
        return remaining;
      });
      if (nextAuditId) {
        await handleSelectAudit(nextAuditId);
      } else {
        setActiveDetail(null);
      }
      onShowToast?.('Deleted draft audit.', 2200);
    } catch (err) {
      if (activeSessionIdRef.current !== sessionAtDelete) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to delete draft audit.');
    }
  }, [activeDetail, handleSelectAudit, onShowToast, session.id, stopActiveStream]);

  const handleDecisionChange = useCallback(
    async (itemId: string, userDecision: DraftAuditUserDecision, userNote?: string) => {
      setBusyItemIds((prev) => {
        const next = new Set(prev);
        next.add(itemId);
        return next;
      });
      try {
        const res = await councilClient.updateDraftAuditItem(itemId, {
          userDecision,
          ...(userNote !== undefined ? { userNote } : {}),
        });
        setActiveDetail((prev) => {
          if (!prev || !prev.items.some((it) => it.id === itemId)) return prev;
          const nextItems = prev.items.map((it) => (it.id === itemId ? res.item : it));
          return {
            ...prev,
            items: nextItems,
            summary: res.summary ?? computeDraftAuditSummaryCounts(nextItems, prev.audit),
          };
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to save reviewer decision.');
      } finally {
        setBusyItemIds((prev) => {
          const next = new Set(prev);
          next.delete(itemId);
          return next;
        });
      }
    },
    [],
  );

  const summary = useMemo(() => {
    if (!activeDetail) return null;
    return activeDetail.summary;
  }, [activeDetail]);

  const filteredItems = useMemo<DraftAuditItem[]>(() => {
    if (!activeDetail) return [];
    const q = searchQuery.trim().toLowerCase();
    return activeDetail.items.filter((item) => {
      if (filterTab === 'metadata_mismatch') {
        if (item.metadataDiffs.length === 0) return false;
      } else if (filterTab !== 'all') {
        if (!item.processed || item.verdict !== filterTab) return false;
      }
      if (!q) return true;
      const haystack = [
        item.locationLabel,
        item.rawCitationText,
        item.draftSentence,
        item.sourcePassage,
        item.resolvedTitle ?? '',
        item.mismatchExplanation,
        item.originalSourceHint ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [activeDetail, filterTab, searchQuery]);

  const getTabCount = (tabId: DraftAuditFilterTab): number => {
    if (!summary) return 0;
    switch (tabId) {
      case 'all':
        return summary.total;
      case 'supported':
        return summary.supported;
      case 'stretched':
        return summary.stretched;
      case 'not_supported':
        return summary.notSupported;
      case 'cites_review_not_original':
        return summary.citesReviewNotOriginal;
      case 'source_unavailable':
        return summary.sourceUnavailable;
      case 'metadata_mismatch':
        return summary.metadataMismatch;
    }
  };

  const renderAuditItem = useCallback(
    ({ item }: { item: DraftAuditItem }) => (
      <AuditItemDiffCard
        item={item}
        busy={busyItemIds.has(item.id)}
        onDecisionChange={handleDecisionChange}
        onOpenLibraryPassage={onOpenLibraryPassage}
      />
    ),
    [busyItemIds, handleDecisionChange, onOpenLibraryPassage],
  );

  const progressPct =
    activeDetail && activeDetail.audit.totalCitations > 0
      ? Math.min(
          100,
          Math.round(
            (activeDetail.audit.completedCitations / activeDetail.audit.totalCitations) * 100,
          ),
        )
      : 0;

  const canResume =
    Boolean(activeDetail) &&
    !streaming &&
    (activeDetail!.audit.status === 'paused' ||
      activeDetail!.audit.status === 'failed' ||
      activeDetail!.audit.status === 'pending' ||
      activeDetail!.audit.completedCitations < activeDetail!.audit.totalCitations);

  return (
    <aside
      data-testid="draft-audit-panel"
      aria-label="Audit My Own Draft"
      className={`absolute inset-y-0 right-0 ${
        expanded ? 'w-[min(1080px,100%)]' : 'w-[min(860px,100%)]'
      } max-w-full min-w-0 h-full border-l border-hairline bg-surface shadow-[var(--shadow-popover)] flex flex-col z-30 transition-[width] duration-150`}
    >
      {/* Header */}
      <header className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-hairline bg-desk/70">
        <div className="flex items-center gap-2 min-w-0">
          <ChecklistIcon className="size-4 text-accent shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-[13px] font-semibold text-ink truncate">
              Audit My Own Draft
            </h2>
            <p className="text-[11px] text-ink-muted truncate">
              Full-manuscript citation fact-checker with side-by-side passage comparison
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Compact drawer width' : 'Expand drawer width'}
            title={expanded ? 'Compact width' : 'Expand width'}
          >
            {expanded ? (
              <Minimize2 className="size-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="size-3.5" aria-hidden="true" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close Draft Audit panel"
            title="Close (Esc)"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Intake & Controls */}
      <div className="shrink-0 px-4 py-3 border-b border-hairline bg-desk/35 space-y-2.5">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          data-testid="draft-audit-dropzone"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2.5 transition-colors ${
            dragActive
              ? 'border-accent bg-accent-tint/50'
              : 'border-hairline bg-surface hover:border-ink-faint'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Upload className="size-4 text-ink-muted shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-ink">
                Drop a manuscript (.docx, .pdf, .md, .txt) or audit this Studio draft
              </div>
              <div className="text-[11px] text-ink-muted">
                Minor metadata diffs are separated from claim support so real papers are never
                falsely flagged.
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".docx,.pdf,.md,.markdown,.txt"
              onChange={handleFileInputChange}
              className="hidden"
              data-testid="draft-audit-file-input"
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={starting}
              onClick={() => fileInputRef.current?.click()}
              data-testid="draft-audit-upload-btn"
            >
              <Upload className="size-3" aria-hidden="true" />
              <span>Upload File</span>
            </Button>
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={starting}
              onClick={() => void handleAuditCurrentDraft()}
              data-testid="draft-audit-current-btn"
            >
              {starting ? (
                <Spinner size="xs" />
              ) : (
                <FileText className="size-3" aria-hidden="true" />
              )}
              <span>Audit Current Studio Draft</span>
            </Button>
          </div>
        </div>

        {/* Options + Saved Audit Switcher + Exports */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-muted cursor-pointer select-none">
              <input
                type="checkbox"
                checked={offlineOnly}
                onChange={(e) => setOfflineOnly(e.target.checked)}
                className="rounded border-hairline accent-accent"
                data-testid="draft-audit-offline-toggle"
              />
              <span>Local Library &amp; Session only</span>
            </label>

            {audits.length > 0 && (
              <div className="flex items-center gap-1">
                <select
                  aria-label="Select saved draft audit"
                  value={activeDetail?.audit.id ?? ''}
                  onChange={(e) => void handleSelectAudit(e.target.value)}
                  data-testid="draft-audit-history-select"
                  className="h-7 max-w-[210px] rounded-md border border-hairline bg-surface px-2 text-[11.5px] text-ink focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  {audits.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.filename} ({a.completedCitations}/{a.totalCitations})
                    </option>
                  ))}
                </select>
                {activeDetail && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => void handleDeleteAudit()}
                    aria-label="Delete selected audit"
                    title="Delete this audit"
                    data-testid="draft-audit-delete-btn"
                  >
                    <Trash2 className="size-3 text-ink-muted hover:text-signal-error" />
                  </Button>
                )}
              </div>
            )}
          </div>

          {activeDetail && (
            <div className="flex items-center gap-1 shrink-0" data-testid="draft-audit-export-group">
              <span className="text-[10.5px] text-ink-faint mr-0.5">Export:</span>
              {(['xlsx', 'csv', 'md'] as const).map((fmt) => (
                <a
                  key={fmt}
                  href={councilClient.getDraftAuditExportUrl(activeDetail.audit.id, fmt)}
                  download
                  data-testid={`draft-audit-export-${fmt}`}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded border border-hairline bg-surface hover:bg-desk text-[11px] font-mono uppercase text-ink transition-colors"
                >
                  <Download className="size-3 text-ink-muted" aria-hidden="true" />
                  <span>{fmt}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Error Banner */}
      {errorMessage && (
        <div
          role="alert"
          data-testid="draft-audit-error"
          className="shrink-0 mx-4 mt-2.5 rounded-md border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{errorMessage}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-tiny"
            onClick={() => setErrorMessage(null)}
            aria-label="Dismiss error"
          >
            <X className="size-3" />
          </Button>
        </div>
      )}

      {/* Resumable Progress Strip */}
      {activeDetail && (streaming || canResume || activeDetail.audit.totalCitations > 0) && (
        <div
          data-testid="draft-audit-progress-bar"
          className="shrink-0 px-4 py-2 border-b border-hairline bg-surface space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2 text-[11.5px]">
            <div className="flex items-center gap-2 min-w-0">
              {streaming && <Spinner size="xs" />}
              <span className="font-medium text-ink truncate">
                {streaming
                  ? 'Auditing citations in concurrent batches (checkpointing every 10)...'
                  : activeDetail.audit.status === 'paused'
                    ? 'Audit paused at SQLite checkpoint'
                    : activeDetail.audit.status === 'completed'
                      ? `Completed · ${activeDetail.audit.filename}`
                      : `Ready · ${activeDetail.audit.filename}`}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                {activeDetail.audit.completedCitations}/{activeDetail.audit.totalCitations} (
                {progressPct}%)
              </span>
              {streaming && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void handlePauseAudit()}
                  data-testid="draft-audit-pause-btn"
                >
                  <Pause className="size-3" aria-hidden="true" />
                  <span>Pause</span>
                </Button>
              )}
              {canResume && (
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  onClick={handleResumeAudit}
                  data-testid="draft-audit-resume-btn"
                >
                  <Play className="size-3" aria-hidden="true" />
                  <span>Resume Audit</span>
                </Button>
              )}
            </div>
          </div>

          <div className="h-1.5 w-full rounded-full bg-desk overflow-hidden">
            <div
              className={`h-full transition-[width] duration-200 ${
                activeDetail.audit.status === 'paused' ? 'bg-signal-warn' : 'bg-accent'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Filter Tabs & Search */}
      {activeDetail && summary && (
        <div className="shrink-0 px-4 py-2 border-b border-hairline bg-desk/35 space-y-2">
          <div
            className="flex flex-wrap items-center gap-1"
            role="tablist"
            aria-label="Filter audited citations by verdict"
          >
            {FILTER_TABS.map((tab) => {
              const active = filterTab === tab.id;
              const count = getTabCount(tab.id);
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`draft-audit-filter-${tab.id}`}
                  onClick={() => setFilterTab(tab.id)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 h-6 text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-accent-tint text-accent'
                      : 'text-ink-muted hover:text-ink hover:bg-surface'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono tabular-nums text-[10.5px] opacity-85">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative">
            <Search
              className="size-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <Input
              type="text"
              size="sm"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter citations by sentence, passage, author, or location..."
              aria-label="Filter audited citations"
              data-testid="draft-audit-search-input"
              className="h-7 pl-8 pr-7 text-[11.5px]"
            />
            {searchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-tiny"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-1 top-1/2 -translate-y-1/2"
              >
                <X className="size-3" />
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Main Virtualized Body */}
      <div className="flex-1 min-h-0 flex flex-col">
        {loadingList ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 p-8 text-ink-muted">
            <Spinner size="sm" />
            <span className="text-[12px]">Loading draft audits...</span>
          </div>
        ) : !activeDetail ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2.5">
            <ChecklistIcon className="size-8 text-ink-faint" aria-hidden="true" />
            <h3 className="text-[13.5px] font-semibold text-ink">No draft audit yet</h3>
            <p className="text-[12px] text-ink-muted max-w-sm leading-relaxed">
              Click <strong>Audit Current Studio Draft</strong> or upload a <code>.docx</code>,{' '}
              <code>.pdf</code>, or <code>.md</code> manuscript to verify every citation against
              your Library and scholarly indexes.
            </p>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={starting}
              onClick={() => void handleAuditCurrentDraft()}
            >
              <FileText className="size-3.5" aria-hidden="true" />
              <span>Audit Current Studio Draft</span>
            </Button>
          </div>
        ) : activeDetail.items.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
            <FileText className="size-7 text-ink-faint" aria-hidden="true" />
            <div className="text-[13px] font-medium text-ink">No inline citations detected</div>
            <p className="text-[12px] text-ink-muted max-w-sm">
              Supported citation styles include <code>[ev-1]</code>, numbered <code>[1]</code>, and
              author-year <code>(Smith et al., 2021)</code> or <code>Smith (2021)</code>.
            </p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
            <Search className="size-5 text-ink-faint" aria-hidden="true" />
            <div className="text-[12.5px] font-medium text-ink">
              No citations match this filter
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setFilterTab('all');
                setSearchQuery('');
              }}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              <span>Reset filters</span>
            </Button>
          </div>
        ) : (
          <LegendList<DraftAuditItem>
            data={filteredItems}
            renderItem={renderAuditItem}
            keyExtractor={(item) => item.id}
            estimatedItemSize={240}
            drawDistance={480}
            recycleItems={false}
            data-testid="draft-audit-virtual-list"
            className="virtualized-scroller flex-1 min-h-0 py-1"
            style={{ overflowAnchor: 'none' }}
          />
        )}
      </div>

      {/* Footer Reviewer Tally */}
      {summary && (
        <footer
          data-testid="draft-audit-footer"
          className="shrink-0 h-8 px-4 border-t border-hairline bg-desk/75 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-ink-muted"
        >
          <span>
            Confirmed: {summary.confirmedIssue} · Dismissed: {summary.dismissed} · Fixed:{' '}
            {summary.fixed} · Pending: {summary.pendingReview}
          </span>
          <span className="truncate">Showing {filteredItems.length} of {summary.total}</span>
        </footer>
      )}
    </aside>
  );
}
