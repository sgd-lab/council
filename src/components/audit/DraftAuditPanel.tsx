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
  computeDraftAuditSourceSummary,
  computeDraftAuditSummaryCounts,
  type DraftAuditDetail,
  type DraftAuditDropMatchBatchResponse,
  type DraftAuditFilterTab,
  type DraftAuditItem,
  type DraftAuditPreflightStreamEvent,
  type DraftAuditRecord,
  type DraftAuditSourceRecord,
  type DraftAuditSourceSummary,
  type DraftAuditStreamEvent,
  type DraftAuditUserDecision,
} from '../../council/draftAuditTypes';
import { ChecklistIcon } from '../icons';
import { deriveDraftAuditStepperStages } from '../../design/progressStepperHelpers';
import type { StudioFeatureComponentProps } from '../studio/featurePanelRegistry';
import { Button, Input, OptionSelect, ProgressStepper, Spinner } from '../ui';
import { AuditItemDiffCard } from './AuditItemDiffCard';
import { IssueStepperBar } from '../studio/IssueStepperBar';
import {
  DraftAuditSourcesPreflight,
  type PdfUploadBatchProgress,
  type UnmatchedDroppedPdfItem,
} from './DraftAuditSourcesPreflight';

const PDF_DROP_BATCH_SIZE = 18;

type AuditWorkspaceStage = 'preflight' | 'claims';

const EMPTY_SOURCE_SUMMARY: DraftAuditSourceSummary = computeDraftAuditSourceSummary([]);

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
  const [workspaceStage, setWorkspaceStage] = useState<AuditWorkspaceStage>('preflight');
  const [loadingList, setLoadingList] = useState(true);
  const [starting, setStarting] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [preflightStreaming, setPreflightStreaming] = useState(false);
  const [uploadingPdfs, setUploadingPdfs] = useState(false);
  const [pdfUploadProgress, setPdfUploadProgress] = useState<PdfUploadBatchProgress | null>(null);
  const [unmatchedDroppedPdfs, setUnmatchedDroppedPdfs] = useState<UnmatchedDroppedPdfItem[]>([]);
  const [recheckingSourceIds, setRecheckingSourceIds] = useState<Set<string>>(() => new Set());
  const [lastDropResult, setLastDropResult] = useState<DraftAuditDropMatchBatchResponse | null>(null);
  const [offlineOnly, setOfflineOnly] = useState(false);
  const [filterTab, setFilterTab] = useState<DraftAuditFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [stepIdx, setStepIdx] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [busyItemIds, setBusyItemIds] = useState<Set<string>>(() => new Set());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stopStreamRef = useRef<(() => void) | null>(null);
  const stopPreflightStreamRef = useRef<(() => void) | null>(null);
  const pdfUploadAbortRef = useRef<AbortController | null>(null);

  const stopActiveStream = useCallback(() => {
    if (stopStreamRef.current) {
      stopStreamRef.current();
      stopStreamRef.current = null;
    }
    setStreaming(false);
  }, []);

  const stopActivePreflightStream = useCallback(() => {
    if (stopPreflightStreamRef.current) {
      stopPreflightStreamRef.current();
      stopPreflightStreamRef.current = null;
    }
    setPreflightStreaming(false);
  }, []);

  useEffect(() => {
    return () => {
      stopActiveStream();
      stopActivePreflightStream();
      pdfUploadAbortRef.current?.abort();
    };
  }, [stopActivePreflightStream, stopActiveStream]);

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
            const hydrated: DraftAuditDetail = {
              audit: detail.audit,
              items: detail.items,
              summary: detail.summary,
              sources: detail.sources ?? [],
              sourceSummary:
                detail.sourceSummary ?? computeDraftAuditSourceSummary(detail.sources ?? []),
            };
            setActiveDetail(hydrated);
            // If claim audit already has progress, show Claims tab; otherwise open Sources Preflight
            if (hydrated.audit.completedCitations > 0) {
              setWorkspaceStage('claims');
            } else {
              setWorkspaceStage('preflight');
            }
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
    pdfUploadAbortRef.current?.abort();
    pdfUploadAbortRef.current = null;
    setUploadingPdfs(false);
    setPdfUploadProgress(null);
    stopActiveStream();
    stopActivePreflightStream();
    setAudits([]);
    setActiveDetail(null);
    setWorkspaceStage('preflight');
    setLastDropResult(null);
    setFilterTab('all');
    setSearchQuery('');
    setErrorMessage(null);
    setBusyItemIds(new Set());
    setRecheckingSourceIds(new Set());
    void loadSessionAudits(undefined, controller.signal);
    return () => controller.abort();
  }, [session.id, loadSessionAudits, stopActivePreflightStream, stopActiveStream]);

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
              setActiveDetail((prev) => ({
                audit: event.audit,
                items: event.items,
                summary: event.summary,
                sources: prev?.audit.id === event.audit.id ? prev.sources : undefined,
                sourceSummary: prev?.audit.id === event.audit.id ? prev.sourceSummary : undefined,
              }));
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
                  ...prev,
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

  // Connect to SSE stream for Source Preflight (existence check + OA PDF auto-fetch)
  const startPreflightStreamForAudit = useCallback(
    (auditId: string, useOfflineOnly: boolean, forceRecheck = false) => {
      const sessionAtStart = session.id;
      stopActivePreflightStream();
      setPreflightStreaming(true);
      setErrorMessage(null);

      const unsubscribe = councilClient.streamDraftAuditPreflight(
        auditId,
        {
          onEvent: (event: DraftAuditPreflightStreamEvent) => {
            if (activeSessionIdRef.current !== sessionAtStart) return;
            if (event.type === 'preflight_init') {
              setActiveDetail((prev) =>
                prev && prev.audit.id === event.auditId
                  ? { ...prev, sources: event.sources, sourceSummary: event.summary }
                  : prev,
              );
            } else if (event.type === 'preflight_source') {
              setActiveDetail((prev) => {
                if (!prev || prev.audit.id !== event.auditId) return prev;
                const prevSources = prev.sources ?? [];
                const nextSources = prevSources.some((s) => s.id === event.source.id)
                  ? prevSources.map((s) => (s.id === event.source.id ? event.source : s))
                  : [...prevSources, event.source];
                return {
                  ...prev,
                  sources: nextSources,
                  sourceSummary: event.summary,
                };
              });
            } else if (event.type === 'preflight_complete') {
              stopPreflightStreamRef.current = null;
              setActiveDetail((prev) =>
                prev && prev.audit.id === event.auditId
                  ? { ...prev, sources: event.sources, sourceSummary: event.summary }
                  : prev,
              );
              setPreflightStreaming(false);
              onShowToast?.(
                `Sources ready: ${event.summary.readyCount} full-text · ${event.summary.missingPdf} missing PDF · ${event.summary.flaggedNonexistent} flagged.`,
                3600,
              );
            } else if (event.type === 'preflight_paused') {
              stopPreflightStreamRef.current = null;
              setActiveDetail((prev) =>
                prev && prev.audit.id === event.auditId
                  ? { ...prev, sourceSummary: event.summary }
                  : prev,
              );
              setPreflightStreaming(false);
            } else if (event.type === 'preflight_error') {
              stopPreflightStreamRef.current = null;
              setErrorMessage(event.message);
              setPreflightStreaming(false);
            }
          },
          onError: (err) => {
            if (activeSessionIdRef.current !== sessionAtStart) return;
            stopPreflightStreamRef.current = null;
            setErrorMessage(err.message);
            setPreflightStreaming(false);
          },
          onClose: () => {
            if (activeSessionIdRef.current !== sessionAtStart) return;
            stopPreflightStreamRef.current = null;
            setPreflightStreaming(false);
          },
        },
        { offlineOnly: useOfflineOnly, autoFetchOa: true, forceRecheck },
      );

      stopPreflightStreamRef.current = unsubscribe;
    },
    [onShowToast, session.id, stopActivePreflightStream],
  );

  const handleAuditCurrentDraft = useCallback(async () => {
    const markdown = draftMarkdown.trim() || session.report.markdown.trim();
    if (!markdown) {
      setErrorMessage('The current Studio draft is empty. Write a draft or upload a manuscript file.');
      return;
    }
    setStarting(true);
    setErrorMessage(null);
    setLastDropResult(null);
    setFilterTab('all');
    try {
      const prepared = await councilClient.startDraftAuditFromSession({
        sessionId: session.id,
        filename: `${(session.title || 'studio-draft').trim()}.md`,
        markdown,
        offlineOnly,
        runImmediately: false,
      });
      const sources = prepared.sources ?? [];
      const sourceSummary =
        prepared.sourceSummary ?? computeDraftAuditSourceSummary(sources);
      setActiveDetail({
        audit: prepared.audit,
        items: prepared.items,
        summary: prepared.summary,
        sources,
        sourceSummary,
      });
      setAudits((prev) => [
        prepared.audit,
        ...prev.filter((a) => a.id !== prepared.audit.id),
      ]);
      if (sources.length > 0) {
        setWorkspaceStage('preflight');
        startPreflightStreamForAudit(prepared.audit.id, offlineOnly, false);
      } else if (prepared.audit.totalCitations > 0) {
        setWorkspaceStage('claims');
        startStreamForAudit(prepared.audit.id, offlineOnly);
      } else {
        onShowToast?.('No references or inline citations found in the current draft.', 3000);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to start Studio draft audit.');
    } finally {
      setStarting(false);
    }
  }, [
    draftMarkdown,
    offlineOnly,
    onShowToast,
    session.id,
    session.report.markdown,
    session.title,
    startPreflightStreamForAudit,
    startStreamForAudit,
  ]);

  const handleUploadFile = useCallback(
    async (file: File) => {
      setStarting(true);
      setErrorMessage(null);
      setLastDropResult(null);
      setFilterTab('all');
      try {
        const prepared = await councilClient.startDraftAuditFromFile(session.id, file, {
          offlineOnly,
          runImmediately: false,
        });
        const sources = prepared.sources ?? [];
        const sourceSummary =
          prepared.sourceSummary ?? computeDraftAuditSourceSummary(sources);
        setActiveDetail({
          audit: prepared.audit,
          items: prepared.items,
          summary: prepared.summary,
          sources,
          sourceSummary,
        });
        setAudits((prev) => [
          prepared.audit,
          ...prev.filter((a) => a.id !== prepared.audit.id),
        ]);
        if (sources.length > 0) {
          setWorkspaceStage('preflight');
          startPreflightStreamForAudit(prepared.audit.id, offlineOnly, false);
        } else if (prepared.audit.totalCitations > 0) {
          setWorkspaceStage('claims');
          startStreamForAudit(prepared.audit.id, offlineOnly);
        } else {
          onShowToast?.(`No references or inline citations detected in "${file.name}".`, 3000);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to upload manuscript for audit.');
      } finally {
        setStarting(false);
      }
    },
    [offlineOnly, onShowToast, session.id, startPreflightStreamForAudit, startStreamForAudit],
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
      setActiveDetail((prev) => ({
        audit: paused.audit,
        items: paused.items,
        summary: paused.summary,
        sources: paused.sources ?? prev?.sources ?? [],
        sourceSummary:
          paused.sourceSummary ??
          prev?.sourceSummary ??
          computeDraftAuditSourceSummary(paused.sources ?? []),
      }));
    } catch {
      // Stream disconnect already triggers checkpoint pause
    }
  }, [activeDetail, stopActiveStream]);

  const handlePausePreflight = useCallback(async () => {
    if (!activeDetail) return;
    stopActivePreflightStream();
    try {
      const paused = await councilClient.pauseDraftAuditPreflight(activeDetail.audit.id);
      setActiveDetail((prev) =>
        prev && prev.audit.id === paused.auditId
          ? { ...prev, sources: paused.sources, sourceSummary: paused.summary }
          : prev,
      );
    } catch {
      // ignore disconnect pause race
    }
  }, [activeDetail, stopActivePreflightStream]);

  const handleUploadSourcePdfs = useCallback(
    async (files: File[], targetSourceId?: string) => {
      if (!activeDetail || files.length === 0) return;
      pdfUploadAbortRef.current?.abort();
      const uploadController = new AbortController();
      pdfUploadAbortRef.current = uploadController;

      setUploadingPdfs(true);
      setErrorMessage(null);

      const totalFiles = files.length;
      const chunks: File[][] = targetSourceId
        ? [files]
        : Array.from(
            { length: Math.ceil(totalFiles / PDF_DROP_BATCH_SIZE) },
            (_, idx) => files.slice(idx * PDF_DROP_BATCH_SIZE, (idx + 1) * PDF_DROP_BATCH_SIZE),
          );

      let totalMatched = 0;
      let totalUnmatched = 0;
      let totalInvalid = 0;
      let totalRequeued = 0;
      let processedFiles = 0;
      const allResults: DraftAuditDropMatchBatchResponse['results'] = [];
      const newUnmatchedItems: UnmatchedDroppedPdfItem[] = [];
      let latestSources = activeDetail.sources ?? [];
      let latestSourceSummary =
        activeDetail.sourceSummary ?? computeDraftAuditSourceSummary(latestSources);

      try {
        for (let batchIdx = 0; batchIdx < chunks.length; batchIdx += 1) {
          if (uploadController.signal.aborted) break;
          const batch = chunks[batchIdx];
          setPdfUploadProgress({
            completed: processedFiles,
            total: totalFiles,
            batchIndex: batchIdx + 1,
            totalBatches: chunks.length,
          });

          const res = await councilClient.uploadDraftAuditSourcePdfs(activeDetail.audit.id, batch, {
            targetSourceId,
            signal: uploadController.signal,
          });
          if (uploadController.signal.aborted) break;

          totalMatched += res.matchedCount;
          totalUnmatched += res.unmatchedCount;
          totalInvalid += res.invalidCount;
          totalRequeued += res.requeuedItemsCount;
          processedFiles += batch.length;
          allResults.push(...res.results);
          latestSources = res.sources;
          latestSourceSummary = res.sourceSummary;

          // Capture unmatched File objects so the user can manually pair them in 1 click
          const batchFileByName = new Map(batch.map((f) => [f.name, f]));
          for (const item of res.results) {
            if (item.outcome === 'unmatched') {
              const matchedFile = batchFileByName.get(item.filename);
              if (matchedFile) {
                newUnmatchedItems.push({
                  id: `${item.filename}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  file: matchedFile,
                  filename: item.filename,
                  extractedTitle: item.extractedTitle ?? null,
                  extractedDoi: item.extractedDoi ?? null,
                  reason: item.message,
                });
              }
            }
          }

          setActiveDetail((prev) => {
            if (!prev || prev.audit.id !== activeDetail.audit.id) return prev;
            return {
              ...prev,
              audit: res.audit ?? prev.audit,
              summary: res.summary ?? prev.summary,
              sources: res.sources,
              sourceSummary: res.sourceSummary,
            };
          });
        }

        if (!uploadController.signal.aborted) {
          setLastDropResult({
            ok: true,
            matchedCount: totalMatched,
            unmatchedCount: totalUnmatched,
            invalidCount: totalInvalid,
            requeuedItemsCount: totalRequeued,
            results: allResults,
            sources: latestSources,
            sourceSummary: latestSourceSummary,
          });
          if (newUnmatchedItems.length > 0) {
            setUnmatchedDroppedPdfs((prev) => {
              const existingNames = new Set(prev.map((u) => u.filename));
              return [
                ...prev,
                ...newUnmatchedItems.filter((u) => !existingNames.has(u.filename)),
              ];
            });
          }

          if (totalMatched > 0) {
            onShowToast?.(
              `Matched ${totalMatched} PDF${totalMatched === 1 ? '' : 's'} into Library${
                latestSourceSummary.missingPdf > 0
                  ? ` · ${latestSourceSummary.missingPdf} still missing`
                  : ''
              }${
                totalRequeued > 0
                  ? ` (${totalRequeued} claim${totalRequeued === 1 ? '' : 's'} ready to re-verify)`
                  : ''
              }.`,
              3800,
            );
          } else {
            onShowToast?.(
              'Dropped PDFs did not auto-match a missing reference — use Unmatched PDFs below to pair manually.',
              3600,
            );
          }
        }
      } catch (err) {
        if (!uploadController.signal.aborted) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to match dropped PDFs.');
        }
      } finally {
        setUploadingPdfs(false);
        setPdfUploadProgress(null);
      }
    },
    [activeDetail, onShowToast],
  );

  const handleBindUnmatchedPdf = useCallback(
    async (unmatchedId: string, targetSourceId: string) => {
      if (!activeDetail) return;
      const entry = unmatchedDroppedPdfs.find((u) => u.id === unmatchedId);
      if (!entry) return;
      setUploadingPdfs(true);
      setErrorMessage(null);
      try {
        const res = await councilClient.uploadDraftAuditSourcePdfs(
          activeDetail.audit.id,
          [entry.file],
          { targetSourceId },
        );
        setUnmatchedDroppedPdfs((prev) => prev.filter((u) => u.id !== unmatchedId));
        setLastDropResult(res);
        setActiveDetail((prev) => {
          if (!prev || prev.audit.id !== activeDetail.audit.id) return prev;
          return {
            ...prev,
            audit: res.audit ?? prev.audit,
            summary: res.summary ?? prev.summary,
            sources: res.sources,
            sourceSummary: res.sourceSummary,
          };
        });
        onShowToast?.(`Paired "${entry.filename}" and added to Library.`, 3000);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to pair unmatched PDF.');
      } finally {
        setUploadingPdfs(false);
      }
    },
    [activeDetail, onShowToast, unmatchedDroppedPdfs],
  );

  const handleDismissUnmatchedPdf = useCallback((unmatchedId: string) => {
    setUnmatchedDroppedPdfs((prev) => prev.filter((u) => u.id !== unmatchedId));
  }, []);

  const handleSkipSourceAbstractOnly = useCallback(
    async (sourceId: string) => {
      if (!activeDetail) return;
      setErrorMessage(null);
      try {
        const res = await councilClient.skipDraftAuditSourceAbstractOnly(
          activeDetail.audit.id,
          sourceId,
        );
        setActiveDetail((prev) =>
          prev && prev.audit.id === activeDetail.audit.id
            ? { ...prev, sources: res.sources, sourceSummary: res.summary }
            : prev,
        );
        onShowToast?.('Marked reference to proceed with abstract-only verification.', 2500);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to update source status.');
      }
    },
    [activeDetail, onShowToast],
  );

  const handleRecheckSource = useCallback(
    async (sourceId: string) => {
      if (!activeDetail) return;
      setRecheckingSourceIds((prev) => {
        const next = new Set(prev);
        next.add(sourceId);
        return next;
      });
      setErrorMessage(null);
      try {
        const res = await councilClient.recheckDraftAuditSource(activeDetail.audit.id, sourceId, {
          offlineOnly,
          autoFetchOa: true,
        });
        setActiveDetail((prev) =>
          prev && prev.audit.id === activeDetail.audit.id
            ? { ...prev, sources: res.sources, sourceSummary: res.summary }
            : prev,
        );
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to recheck reference.');
      } finally {
        setRecheckingSourceIds((prev) => {
          const next = new Set(prev);
          next.delete(sourceId);
          return next;
        });
      }
    },
    [activeDetail, offlineOnly],
  );

  const handleProceedToClaimAudit = useCallback(() => {
    if (!activeDetail) return;
    setWorkspaceStage('claims');
    const hasPendingClaims =
      activeDetail.audit.completedCitations < activeDetail.audit.totalCitations ||
      activeDetail.audit.status === 'pending' ||
      activeDetail.audit.status === 'paused';
    if (hasPendingClaims && !streaming && activeDetail.audit.totalCitations > 0) {
      startStreamForAudit(activeDetail.audit.id, offlineOnly);
    }
  }, [activeDetail, offlineOnly, startStreamForAudit, streaming]);

  const handleResumeAudit = useCallback(() => {
    if (!activeDetail) return;
    setWorkspaceStage('claims');
    startStreamForAudit(activeDetail.audit.id, offlineOnly);
  }, [activeDetail, offlineOnly, startStreamForAudit]);

  const handleSelectAudit = useCallback(
    async (auditId: string) => {
      stopActiveStream();
      stopActivePreflightStream();
      pdfUploadAbortRef.current?.abort();
      setLastDropResult(null);
      setUnmatchedDroppedPdfs([]);
      setPdfUploadProgress(null);
      setErrorMessage(null);
      try {
        const detail = await councilClient.getDraftAudit(auditId);
        const sources = detail.sources ?? [];
        const hydrated: DraftAuditDetail = {
          audit: detail.audit,
          items: detail.items,
          summary: detail.summary,
          sources,
          sourceSummary: detail.sourceSummary ?? computeDraftAuditSourceSummary(sources),
        };
        setActiveDetail(hydrated);
        setWorkspaceStage(hydrated.audit.completedCitations > 0 ? 'claims' : 'preflight');
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to load selected audit.');
      }
    },
    [stopActivePreflightStream, stopActiveStream],
  );

  const handleDeleteAudit = useCallback(async () => {
    if (!activeDetail) return;
    const deletedId = activeDetail.audit.id;
    const sessionAtDelete = session.id;
    stopActiveStream();
    stopActivePreflightStream();
    try {
      await councilClient.deleteDraftAudit(deletedId);
      if (activeSessionIdRef.current !== sessionAtDelete) return;
      const remaining = audits.filter((a) => a.id !== deletedId);
      const nextAuditId = remaining[0]?.id ?? null;
      setAudits((prev) => prev.filter((a) => a.id !== deletedId));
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
  }, [
    activeDetail,
    audits,
    handleSelectAudit,
    onShowToast,
    session.id,
    stopActivePreflightStream,
    stopActiveStream,
  ]);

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

  const activeSources = useMemo<DraftAuditSourceRecord[]>(
    () => activeDetail?.sources ?? [],
    [activeDetail],
  );

  const activeSourceSummary = useMemo<DraftAuditSourceSummary>(() => {
    if (!activeDetail) return EMPTY_SOURCE_SUMMARY;
    return activeDetail.sourceSummary ?? computeDraftAuditSourceSummary(activeDetail.sources ?? []);
  }, [activeDetail]);

  const pendingReverifyCount = useMemo(() => {
    if (!activeDetail) return 0;
    if (activeDetail.audit.completedCitations === 0) return 0;
    return Math.max(0, activeDetail.audit.totalCitations - activeDetail.audit.completedCitations);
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

      {/* Intake & Controls (compact toolbar when an audit is active so Sources Preflight has room to breathe) */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
        data-testid="draft-audit-dropzone"
        className={`shrink-0 px-4 border-b border-hairline transition-colors ${
          activeDetail ? 'py-2 space-y-2' : 'py-3 space-y-2.5'
        } ${dragActive ? 'bg-accent-tint/50' : 'bg-desk/35'}`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".docx,.pdf,.md,.markdown,.txt"
          onChange={handleFileInputChange}
          className="hidden"
          data-testid="draft-audit-file-input"
        />

        {!activeDetail ? (
          <div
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
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={starting}
                onClick={() => fileInputRef.current?.click()}
                data-testid="draft-audit-upload-btn"
                title="Upload or drop a .docx, .pdf, .md, or .txt manuscript"
              >
                <Upload className="size-3" aria-hidden="true" />
                <span>New Draft File</span>
              </Button>
              <Button
                type="button"
                variant="outline"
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
                <span>Re-audit Studio Draft</span>
              </Button>

              {audits.length > 0 && (
                <div className="flex items-center gap-1">
                  <OptionSelect
                    testId="draft-audit-history-select"
                    ariaLabel="Select saved draft audit"
                    value={activeDetail.audit.id}
                    onChange={(nextId) => void handleSelectAudit(nextId)}
                    options={audits.map((a) => ({
                      value: a.id,
                      label: a.filename,
                      meta: `${a.completedCitations}/${a.totalCitations}`,
                    }))}
                    size="xs"
                    minMenuWidth="w-[260px]"
                    className="max-w-[185px] bg-surface"
                  />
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
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-muted cursor-pointer select-none whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={offlineOnly}
                  onChange={(e) => setOfflineOnly(e.target.checked)}
                  className="rounded border-hairline accent-accent"
                  data-testid="draft-audit-offline-toggle"
                />
                <span>Offline only</span>
              </label>

              <div className="flex items-center gap-1 shrink-0" data-testid="draft-audit-export-group">
                {(['xlsx', 'csv', 'md'] as const).map((fmt) => (
                  <a
                    key={fmt}
                    href={councilClient.getDraftAuditExportUrl(activeDetail.audit.id, fmt)}
                    download
                    data-testid={`draft-audit-export-${fmt}`}
                    className="inline-flex items-center gap-1 h-6 px-1.5 rounded border border-hairline bg-surface hover:bg-desk text-[10.5px] font-mono uppercase text-ink transition-colors"
                  >
                    <Download className="size-2.5 text-ink-muted" aria-hidden="true" />
                    <span>{fmt}</span>
                  </a>
                ))}
              </div>
            </div>
          </div>
        )}

        {!activeDetail && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-muted cursor-pointer select-none">
              <input
                type="checkbox"
                checked={offlineOnly}
                onChange={(e) => setOfflineOnly(e.target.checked)}
                className="rounded border-hairline accent-accent"
                data-testid="draft-audit-offline-toggle"
              />
              <span>Offline / Local Library only</span>
            </label>

            {audits.length > 0 && (
              <OptionSelect
                testId="draft-audit-history-select"
                ariaLabel="Select saved draft audit"
                value=""
                placeholder="Load saved audit…"
                onChange={(nextId) => void handleSelectAudit(nextId)}
                options={audits.map((a) => ({
                  value: a.id,
                  label: a.filename,
                  meta: `${a.completedCitations}/${a.totalCitations}`,
                }))}
                align="right"
                size="xs"
                minMenuWidth="w-[260px]"
                className="max-w-[210px] bg-surface"
              />
            )}
          </div>
        )}
      </div>

      {/* Ordered 3-stage Draft Audit Progress Stepper: Intake -> Sources Preflight -> Claim Audit */}
      <div className="shrink-0 px-4 py-1 border-b border-hairline bg-surface/80">
        <ProgressStepper
          variant="compact"
          ariaLabel="Draft audit workflow progress"
          data-testid="draft-audit-stepper"
          viewedStageId={activeDetail ? workspaceStage : 'intake'}
          onSelectStage={(stageId) => {
            if (activeDetail && (stageId === 'preflight' || stageId === 'claims')) {
              setWorkspaceStage(stageId);
            }
          }}
          stages={deriveDraftAuditStepperStages({
            hasSession: Boolean(activeDetail),
            auditStatus: activeDetail?.audit.status,
            preflightStreaming,
            streaming,
            totalSources: activeSourceSummary.total,
            resolvedSources: activeSourceSummary.readyCount,
            completedCitations: activeDetail?.audit.completedCitations,
            totalCitations: activeDetail?.audit.totalCitations,
          })}
        />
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

      {/* Two-Stage Workspace Switcher: 1. Sources Preflight -> 2. Claim Verification */}
      {activeDetail && (
        <div
          className="shrink-0 px-4 py-1.5 border-b border-hairline bg-desk/55 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5"
          role="tablist"
          aria-label="Draft audit workflow stages"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              role="tab"
              aria-selected={workspaceStage === 'preflight'}
              data-testid="draft-audit-stage-preflight"
              onClick={() => setWorkspaceStage('preflight')}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md px-2.5 h-7 text-[11.5px] font-medium transition-colors ${
                workspaceStage === 'preflight'
                  ? 'bg-surface text-ink border border-hairline shadow-xs'
                  : 'text-ink-muted hover:text-ink hover:bg-surface/60'
              }`}
            >
              <span>1. Sources Preflight</span>
              <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">
                {activeSourceSummary.readyCount}/{activeSourceSummary.total}
              </span>
              {activeSourceSummary.missingPdf > 0 && (
                <span className="rounded px-1 text-[10px] font-mono bg-warn-tint text-signal-warn">
                  {activeSourceSummary.missingPdf} missing
                </span>
              )}
              {activeSourceSummary.flaggedNonexistent > 0 && (
                <span className="rounded px-1 text-[10px] font-mono bg-error-tint text-signal-error">
                  {activeSourceSummary.flaggedNonexistent} flagged
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={workspaceStage === 'claims'}
              data-testid="draft-audit-stage-claims"
              onClick={() => setWorkspaceStage('claims')}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md px-2.5 h-7 text-[11.5px] font-medium transition-colors ${
                workspaceStage === 'claims'
                  ? 'bg-surface text-ink border border-hairline shadow-xs'
                  : 'text-ink-muted hover:text-ink hover:bg-surface/60'
              }`}
            >
              <span>2. Claim Verification</span>
              <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">
                {activeDetail.audit.completedCitations}/{activeDetail.audit.totalCitations}
              </span>
            </button>
          </div>

          {summary && workspaceStage === 'claims' && (
            <div
              data-testid="draft-audit-coverage-tally"
              className="flex items-center gap-2 text-[10.5px] font-mono tabular-nums text-ink-muted whitespace-nowrap"
            >
              <span className="text-signal-done">Full text: {summary.fullTextVerified}</span>
              <span>·</span>
              <span className="text-signal-warn">Abstract only: {summary.abstractOnlyVerified}</span>
              <span>·</span>
              <span>Missing: {summary.missingSource}</span>
            </div>
          )}
        </div>
      )}

      {/* Stage 1: Sources Preflight */}
      {activeDetail && workspaceStage === 'preflight' ? (
        <DraftAuditSourcesPreflight
          auditFilename={activeDetail.audit.filename}
          sources={activeSources}
          summary={activeSourceSummary}
          preflightRunning={preflightStreaming}
          uploadingPdfs={uploadingPdfs}
          uploadProgress={pdfUploadProgress}
          unmatchedPdfs={unmatchedDroppedPdfs}
          recheckingIds={recheckingSourceIds}
          lastDropResult={lastDropResult}
          hasStartedClaimAudit={activeDetail.audit.completedCitations > 0}
          totalClaimsCount={activeDetail.audit.totalCitations}
          pendingReverifyCount={pendingReverifyCount}
          offlineOnly={offlineOnly}
          onDismissDropResult={() => setLastDropResult(null)}
          onStartPreflight={(forceRecheck) =>
            startPreflightStreamForAudit(activeDetail.audit.id, offlineOnly, Boolean(forceRecheck))
          }
          onPausePreflight={() => void handlePausePreflight()}
          onUploadPdfs={handleUploadSourcePdfs}
          onBindUnmatchedPdf={handleBindUnmatchedPdf}
          onDismissUnmatchedPdf={handleDismissUnmatchedPdf}
          onSkipSourceAbstractOnly={handleSkipSourceAbstractOnly}
          onRecheckSource={handleRecheckSource}
          onProceedToClaimAudit={handleProceedToClaimAudit}
          onOpenLibraryPassage={onOpenLibraryPassage}
        />
      ) : (
        <>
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
                      <span>
                        {activeDetail.audit.completedCitations > 0 ? 'Resume Audit' : 'Run Audit'}
                      </span>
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
                  Click <strong>Audit Current Studio Draft</strong> or drop a <code>.docx</code>,{' '}
                  <code>.pdf</code>, or <code>.md</code> manuscript. Council will verify your
                  references, auto-fetch Open-Access PDFs, and highlight only the missing paywalled
                  papers before checking claims.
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
              <>
                <IssueStepperBar
                  total={filteredItems.length}
                  currentIndex={stepIdx}
                  label="Citation"
                  onStep={(idx) => {
                    setStepIdx(idx);
                    const target = filteredItems[idx];
                    if (target) {
                      document.querySelector(`[data-testid="audit-item-${target.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    }
                  }}
                />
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
              </>
            )}
          </div>
        </>
      )}

      {/* Footer Reviewer Tally */}
      {summary && (
        <footer
          data-testid="draft-audit-footer"
          className="shrink-0 h-8 px-4 border-t border-hairline bg-desk/75 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-ink-muted"
        >
          {workspaceStage === 'preflight' ? (
            <>
              <span>
                Ready: {activeSourceSummary.readyCount} · Missing PDFs:{' '}
                {activeSourceSummary.missingPdf} · Flagged: {activeSourceSummary.flaggedNonexistent}
              </span>
              <span className="truncate">
                {activeSourceSummary.total} unique reference
                {activeSourceSummary.total === 1 ? '' : 's'}
              </span>
            </>
          ) : (
            <>
              <span>
                Confirmed: {summary.confirmedIssue} · Dismissed: {summary.dismissed} · Fixed:{' '}
                {summary.fixed} · Pending: {summary.pendingReview}
              </span>
              <span className="truncate">
                Showing {filteredItems.length} of {summary.total}
              </span>
            </>
          )}
        </footer>
      )}
    </aside>
  );
}
