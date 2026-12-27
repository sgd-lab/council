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
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileWarning,
  FolderUp,
  Link2,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type {
  DraftAuditDropMatchBatchResponse,
  DraftAuditSourceRecord,
  DraftAuditSourceSummary,
} from '../../council/draftAuditTypes';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import { Button, Input, Spinner } from '../ui';

type SourceBucketTab = 'missing_pdf' | 'flagged' | 'ready' | 'offline' | 'all';

export interface PdfUploadBatchProgress {
  completed: number;
  total: number;
  batchIndex: number;
  totalBatches: number;
}

export interface UnmatchedDroppedPdfItem {
  id: string;
  file: File;
  filename: string;
  extractedTitle?: string | null;
  extractedDoi?: string | null;
  reason: string;
}

const MAX_FOLDER_DROP_PDFS = 250;

export interface DraftAuditSourcesPreflightProps {
  auditFilename: string;
  sources: DraftAuditSourceRecord[];
  summary: DraftAuditSourceSummary;
  preflightRunning: boolean;
  uploadingPdfs: boolean;
  uploadProgress?: PdfUploadBatchProgress | null;
  unmatchedPdfs?: UnmatchedDroppedPdfItem[];
  recheckingIds: Set<string>;
  lastDropResult: DraftAuditDropMatchBatchResponse | null;
  hasStartedClaimAudit: boolean;
  totalClaimsCount: number;
  pendingReverifyCount: number;
  offlineOnly: boolean;
  onDismissDropResult: () => void;
  onStartPreflight: (forceRecheck?: boolean) => void;
  onPausePreflight: () => void;
  onUploadPdfs: (files: File[], targetSourceId?: string) => Promise<void> | void;
  onBindUnmatchedPdf?: (unmatchedId: string, targetSourceId: string) => Promise<void> | void;
  onDismissUnmatchedPdf?: (unmatchedId: string) => void;
  onSkipSourceAbstractOnly?: (sourceId: string) => Promise<void> | void;
  onRecheckSource: (sourceId: string) => Promise<void> | void;
  onProceedToClaimAudit: () => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
}

function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

interface WebkitFileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitFileSystemEntryLike[]) => void,
      error?: (err: unknown) => void,
    ) => void;
  };
}

async function readAllDirectoryEntries(
  reader: NonNullable<WebkitFileSystemEntryLike['createReader']> extends () => infer R ? R : never,
): Promise<WebkitFileSystemEntryLike[]> {
  const all: WebkitFileSystemEntryLike[] = [];
  for (let guard = 0; guard < 100; guard += 1) {
    const batch = await new Promise<WebkitFileSystemEntryLike[]>((resolve) => {
      reader.readEntries(
        (entries) => resolve(entries),
        () => resolve([]),
      );
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

function isValidPdfFileEntry(file: File): boolean {
  if (!file.name || file.name.startsWith('.')) return false;
  return /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
}

async function traverseEntryForPdfs(
  entry: WebkitFileSystemEntryLike,
  out: File[],
  depth = 0,
): Promise<void> {
  if (depth > 6 || out.length >= MAX_FOLDER_DROP_PDFS) return;
  if (entry.name.startsWith('.')) return;
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((resolve) => {
      entry.file?.(
        (f) => resolve(f),
        () => resolve(null),
      );
    });
    if (file && isValidPdfFileEntry(file)) {
      out.push(file);
    }
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const entries = await readAllDirectoryEntries(entry.createReader());
    for (const child of entries) {
      if (out.length >= MAX_FOLDER_DROP_PDFS) break;
      await traverseEntryForPdfs(child, out, depth + 1);
    }
  }
}

async function collectDroppedPdfFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const collected: File[] = [];
  let usedEntries = false;

  for (const item of items) {
    const entryGetter = (
      item as DataTransferItem & { webkitGetAsEntry?: () => WebkitFileSystemEntryLike | null }
    ).webkitGetAsEntry;
    if (typeof entryGetter === 'function') {
      const entry = entryGetter.call(item);
      if (entry) {
        usedEntries = true;
        await traverseEntryForPdfs(entry, collected, 0);
      }
    }
  }

  if (usedEntries && collected.length > 0) {
    return collected.slice(0, MAX_FOLDER_DROP_PDFS);
  }

  return Array.from(dataTransfer.files ?? [])
    .filter(isValidPdfFileEntry)
    .slice(0, MAX_FOLDER_DROP_PDFS);
}

function formatMatchViaLabel(source: DraftAuditSourceRecord): string {
  if (source.status === 'oa_fetched') {
    return source.oaSource ? `OA Auto-Fetched · ${source.oaSource}` : 'OA Auto-Fetched';
  }
  if (source.status === 'matched_from_drop') {
    return source.matchedVia === 'manual_upload' ? 'Uploaded PDF' : 'Folder Drop Match';
  }
  switch (source.matchedVia) {
    case 'library_doi':
      return 'In Library · DOI';
    case 'library_arxiv':
      return 'In Library · arXiv';
    case 'library_pmid':
      return 'In Library · PMID';
    case 'library_fuzzy':
      return 'In Library · Matched';
    case 'manual_bind':
      return 'In Library · Linked';
    case 'session_evidence':
      return 'Session Full Text';
    default:
      return 'In Library';
  }
}

export function DraftAuditSourcesPreflight({
  auditFilename,
  sources,
  summary,
  preflightRunning,
  uploadingPdfs,
  uploadProgress,
  unmatchedPdfs = [],
  recheckingIds,
  lastDropResult,
  hasStartedClaimAudit,
  totalClaimsCount,
  pendingReverifyCount,
  offlineOnly,
  onDismissDropResult,
  onStartPreflight,
  onPausePreflight,
  onUploadPdfs,
  onBindUnmatchedPdf,
  onDismissUnmatchedPdf,
  onSkipSourceAbstractOnly,
  onRecheckSource,
  onProceedToClaimAudit,
  onOpenLibraryPassage,
}: DraftAuditSourcesPreflightProps) {
  const [bucket, setBucket] = useState<SourceBucketTab>(() => {
    if (summary.missingPdf > 0) return 'missing_pdf';
    if (summary.flaggedNonexistent > 0) return 'flagged';
    if (summary.readyCount > 0) return 'ready';
    return 'all';
  });
  const [userPickedBucket, setUserPickedBucket] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [pdfDragActive, setPdfDragActive] = useState(false);
  const [rowUploadTargetId, setRowUploadTargetId] = useState<string | null>(null);
  const [unmatchedOpen, setUnmatchedOpen] = useState(true);
  const [manualPairTargets, setManualPairTargets] = useState<Record<string, string>>({});

  const pdfFilesInputRef = useRef<HTMLInputElement | null>(null);
  const pdfFolderInputRef = useRef<HTMLInputElement | null>(null);
  const singleRowPdfInputRef = useRef<HTMLInputElement | null>(null);

  // Set webkitdirectory imperatively to stay strictly typed in TS 7 without ts-ignore
  useEffect(() => {
    const input = pdfFolderInputRef.current;
    if (input) {
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
  }, []);

  // Automatically focus the most actionable bucket once preflight finishes unless user already picked a tab
  useEffect(() => {
    if (userPickedBucket) return;
    if (summary.missingPdf > 0) {
      setBucket('missing_pdf');
    } else if (summary.flaggedNonexistent > 0) {
      setBucket('flagged');
    } else if (summary.uncheckedOffline > 0 && summary.readyCount === 0) {
      setBucket('offline');
    } else if (summary.readyCount > 0) {
      setBucket('ready');
    } else {
      setBucket('all');
    }
  }, [
    summary.flaggedNonexistent,
    summary.missingPdf,
    summary.readyCount,
    summary.uncheckedOffline,
    userPickedBucket,
  ]);

  const handleSelectBucket = (next: SourceBucketTab) => {
    setUserPickedBucket(true);
    setBucket(next);
  };

  const handlePdfDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setPdfDragActive(false);
    const pdfs = await collectDroppedPdfFiles(e.dataTransfer);
    if (pdfs.length > 0) {
      await onUploadPdfs(pdfs);
    }
  };

  const handleMultiPdfInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).filter(isValidPdfFileEntry);
    e.target.value = '';
    if (files.length > 0) {
      void onUploadPdfs(files.slice(0, MAX_FOLDER_DROP_PDFS));
    }
  };

  const handleSingleRowFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = rowUploadTargetId;
    e.target.value = '';
    setRowUploadTargetId(null);
    if (file && targetId) {
      void onUploadPdfs([file], targetId);
    }
  };

  const triggerRowPdfUpload = (sourceId: string) => {
    setRowUploadTargetId(sourceId);
    singleRowPdfInputRef.current?.click();
  };

  const filteredSources = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = sources.filter((s) => {
      if (bucket === 'missing_pdf' && s.status !== 'missing_pdf') return false;
      if (bucket === 'flagged' && s.status !== 'flagged_nonexistent') return false;
      if (
        bucket === 'ready' &&
        s.status !== 'in_library' &&
        s.status !== 'oa_fetched' &&
        s.status !== 'matched_from_drop'
      ) {
        return false;
      }
      if (bucket === 'offline' && s.status !== 'unchecked_offline') return false;

      if (!q) return true;
      const hay = [
        s.refKey,
        s.canonicalTitle ?? '',
        s.parsedTitle ?? '',
        s.canonicalAuthors.join(' '),
        s.parsedAuthors.join(' '),
        s.canonicalDoi ?? '',
        s.parsedDoi ?? '',
        s.parsedArxivId ?? '',
        s.canonicalVenue ?? '',
        s.existenceReason,
        s.rawReference,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    // Sort missing & flagged lists by citation count in draft descending so highest-impact sources come first
    if (bucket === 'missing_pdf' || bucket === 'flagged') {
      return [...list].sort(
        (a, b) =>
          b.citationCountInDraft - a.citationCountInDraft || a.refIndex - b.refIndex,
      );
    }
    return list;
  }, [bucket, searchQuery, sources]);

  const preflightPct =
    summary.total > 0 ? Math.min(100, Math.round((summary.checked / summary.total) * 100)) : 100;

  const renderSourceRow = useCallback(
    ({ item: s }: { item: DraftAuditSourceRecord }) => {
      const displayTitle = s.canonicalTitle || s.parsedTitle || s.rawReference;
      const displayAuthors =
        s.canonicalAuthors.length > 0 ? s.canonicalAuthors : s.parsedAuthors;
      const displayYear = s.canonicalYear ?? s.parsedYear;
      const displayDoi = s.canonicalDoi || s.parsedDoi;
      const doiHref = displayDoi ? isSafeHttpUrl(`https://doi.org/${displayDoi}`) : null;
      const oaHref = isSafeHttpUrl(s.oaPdfUrl);
      const isReady =
        s.status === 'in_library' ||
        s.status === 'oa_fetched' ||
        s.status === 'matched_from_drop';
      const isFlagged = s.status === 'flagged_nonexistent';
      const isMissing = s.status === 'missing_pdf';
      const isRechecking = recheckingIds.has(s.id);

      return (
        <article
          data-testid={`preflight-source-card-${s.refIndex || s.refKey}`}
          data-source-status={s.status}
          data-existence-verdict={s.existenceVerdict}
          className="mx-3 my-1.5 rounded-lg border border-hairline bg-surface p-3 space-y-2"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-hairline bg-desk text-ink-muted tabular-nums">
                  {s.refIndex > 0 ? `[${s.refIndex}]` : 'Inline'}
                </span>

                {isReady && (
                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium border border-done-border bg-done-tint text-signal-done">
                    <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
                    <span>{formatMatchViaLabel(s)}</span>
                  </span>
                )}

                {isMissing && (
                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium border border-warn-border bg-warn-tint text-signal-warn">
                    <FileWarning className="size-3 shrink-0" aria-hidden="true" />
                    <span>Paywalled · Missing PDF</span>
                  </span>
                )}

                {isFlagged && (
                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium border border-error-border bg-error-tint text-signal-error">
                    <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
                    <span>
                      {s.existenceVerdict === 'doi_mismatch'
                        ? 'DOI Mismatch'
                        : 'Not Found in Indexes'}
                    </span>
                  </span>
                )}

                {s.status === 'skipped_abstract_only' && (
                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium border border-hairline bg-desk text-ink-muted">
                    <span>Abstract Only</span>
                  </span>
                )}

                {s.status === 'unchecked_offline' && (
                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium border border-hairline bg-desk text-ink-muted">
                    <span>Unchecked (Offline)</span>
                  </span>
                )}

                {s.status === 'pending' && (
                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-mono border border-hairline bg-desk text-ink-faint">
                    <span>Queued</span>
                  </span>
                )}

                {s.citationCountInDraft > 0 && (
                  <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">
                    Cited {s.citationCountInDraft}×
                  </span>
                )}
              </div>

              <h4 className="text-[12.5px] font-semibold text-ink leading-snug break-words">
                {displayTitle}
              </h4>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-muted">
                {displayAuthors.length > 0 && (
                  <span className="truncate max-w-[340px]">
                    {displayAuthors.slice(0, 3).join(', ')}
                    {displayAuthors.length > 3 ? ' et al.' : ''}
                  </span>
                )}
                {displayYear && <span className="font-mono tabular-nums">{displayYear}</span>}
                {s.canonicalVenue && (
                  <span className="italic truncate max-w-[240px]">{s.canonicalVenue}</span>
                )}
                {doiHref && displayDoi && (
                  <a
                    href={doiHref}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-0.5 font-mono text-[10.5px] text-accent hover:underline"
                  >
                    <span>doi:{displayDoi}</span>
                    <ExternalLink className="size-2.5 shrink-0" aria-hidden="true" />
                  </a>
                )}
                {!doiHref && oaHref && (
                  <a
                    href={oaHref}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-0.5 text-[10.5px] text-accent hover:underline"
                  >
                    <span>Publisher link</span>
                    <ExternalLink className="size-2.5 shrink-0" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {s.libraryDocId && onOpenLibraryPassage && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    onOpenLibraryPassage({
                      docId: s.libraryDocId!,
                      page: 1,
                      text: displayTitle.slice(0, 180),
                      title: displayTitle,
                    })
                  }
                  data-testid={`preflight-open-doc-${s.refIndex || s.refKey}`}
                >
                  <BookOpen className="size-3" aria-hidden="true" />
                  <span>Open PDF</span>
                </Button>
              )}

              {!isReady && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={uploadingPdfs}
                    onClick={() => triggerRowPdfUpload(s.id)}
                    data-testid={`preflight-upload-row-${s.refIndex || s.refKey}`}
                  >
                    <Upload className="size-3" aria-hidden="true" />
                    <span>Upload PDF</span>
                  </Button>
                  {isMissing && onSkipSourceAbstractOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={uploadingPdfs}
                      onClick={() => void onSkipSourceAbstractOnly(s.id)}
                      title="Proceed with abstract/metadata verification only for this paywalled reference"
                      data-testid={`preflight-skip-abstract-${s.refIndex || s.refKey}`}
                    >
                      <span>Abstract Only</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={isRechecking || preflightRunning}
                    onClick={() => void onRecheckSource(s.id)}
                    title="Recheck academic indexes and Open Access"
                    aria-label="Recheck source"
                    data-testid={`preflight-recheck-row-${s.refIndex || s.refKey}`}
                  >
                    {isRechecking ? (
                      <Spinner size="xs" />
                    ) : (
                      <RefreshCw className="size-3" aria-hidden="true" />
                    )}
                  </Button>
                </>
              )}
            </div>
          </div>

          {isFlagged && (
            <div className="rounded-md border border-error-border/70 bg-error-tint/50 px-2.5 py-1.5 text-[11px] text-ink space-y-1">
              <div className="font-medium text-signal-error">{s.existenceReason}</div>
              <div className="text-ink-muted line-clamp-2">
                <span className="font-mono text-[10px] uppercase mr-1">Draft ref:</span>
                {s.rawReference}
              </div>
            </div>
          )}

          {!isFlagged && s.existenceReason && (isMissing || s.status === 'unchecked_offline') && (
            <p className="text-[11px] text-ink-muted leading-snug">{s.existenceReason}</p>
          )}
        </article>
      );
    },
    [
      onOpenLibraryPassage,
      onRecheckSource,
      onSkipSourceAbstractOnly,
      preflightRunning,
      recheckingIds,
      uploadingPdfs,
    ],
  );

  const pairableSources = useMemo(() => {
    const rank: Record<string, number> = {
      missing_pdf: 0,
      unchecked_offline: 1,
      pending: 2,
      flagged_nonexistent: 3,
      skipped_abstract_only: 4,
    };
    return sources
      .filter((s) => s.status in rank)
      .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || a.refIndex - b.refIndex);
  }, [sources]);

  const bucketTabs: ReadonlyArray<{ id: SourceBucketTab; label: string; count: number }> = [
    { id: 'missing_pdf', label: 'Missing PDFs Only', count: summary.missingPdf },
    { id: 'flagged', label: 'Flagged / Nonexistent', count: summary.flaggedNonexistent },
    { id: 'ready', label: 'Ready (Full Text)', count: summary.readyCount },
    ...(summary.uncheckedOffline > 0
      ? [{ id: 'offline' as const, label: 'Unchecked Offline', count: summary.uncheckedOffline }]
      : []),
    { id: 'all', label: 'All References', count: summary.total },
  ];

  const ctaLabel =
    pendingReverifyCount > 0
      ? `Resume & Re-verify (${pendingReverifyCount})`
      : hasStartedClaimAudit
        ? 'View Claim Verification'
        : summary.total > 0
          ? `Run Claim Audit (${summary.readyCount}/${summary.total} full-text)`
          : `Run Full Claim Audit (${totalClaimsCount})`;

  return (
    <div
      data-testid="draft-audit-preflight-view"
      className="flex-1 min-h-0 flex flex-col"
    >
      {/* Hidden file inputs for PDF selection, Folder upload, and single-row manual upload */}
      <input
        ref={pdfFilesInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        onChange={handleMultiPdfInputChange}
        className="hidden"
        data-testid="preflight-pdf-files-input"
      />
      <input
        ref={pdfFolderInputRef}
        type="file"
        multiple
        onChange={handleMultiPdfInputChange}
        className="hidden"
        data-testid="preflight-pdf-folder-input"
      />
      <input
        ref={singleRowPdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        onChange={handleSingleRowFileChange}
        className="hidden"
        data-testid="preflight-single-row-pdf-input"
      />

      {/* Top Preflight Summary & Action Strip */}
      <div className="shrink-0 px-4 py-3 border-b border-hairline bg-surface space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {preflightRunning ? (
                <Spinner size="xs" />
              ) : (
                <Sparkles className="size-3.5 text-accent shrink-0" aria-hidden="true" />
              )}
              <span className="text-[12px] font-semibold text-ink truncate">
                {preflightRunning
                  ? `Checking references & auto-fetching Open-Access PDFs (${summary.checked}/${summary.total})...`
                  : `Source Preflight · ${auditFilename}`}
              </span>
            </div>
            <p className="text-[11px] text-ink-muted mt-0.5">
              {summary.totalCitationsCoveredByFullText} citations covered by full text ·{' '}
              {summary.totalCitationsAbstractOnly} abstract-only (paywalled) ·{' '}
              {summary.totalCitationsFlaggedOrMissing} missing/flagged
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {preflightRunning ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onPausePreflight}
                data-testid="preflight-pause-btn"
              >
                <Pause className="size-3" aria-hidden="true" />
                <span>Pause</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onStartPreflight(true)}
                title={
                  offlineOnly
                    ? 'Re-check against Local Library (uncheck Offline mode to verify against Crossref/OpenAlex/PubMed/arXiv and auto-fetch OA PDFs)'
                    : 'Re-verify references against academic indexes and retry OA PDFs'
                }
                data-testid="preflight-rerun-btn"
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                <span>Re-check Sources</span>
              </Button>
            )}

            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={totalClaimsCount === 0}
              onClick={onProceedToClaimAudit}
              data-testid="preflight-run-claim-audit-btn"
            >
              <Play className="size-3" aria-hidden="true" />
              <span>{ctaLabel}</span>
            </Button>
          </div>
        </div>

        {/* Full-Text Coverage Meter & Live Preflight Progress Bar */}
        {summary.total > 0 && (
          <div className="space-y-1" data-testid="preflight-coverage-meter">
            <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums">
              <span className="text-signal-done font-medium">
                {summary.fullTextCoveragePct}% Full-Text Ready ({summary.readyCount}/{summary.total})
              </span>
              {preflightRunning || summary.pending > 0 ? (
                <span className="text-ink-muted">Checking {preflightPct}%</span>
              ) : (
                <span className="text-ink-muted">
                  {summary.skippedAbstractOnly > 0
                    ? `${summary.skippedAbstractOnly} abstract-only`
                    : `${summary.total} references`}
                </span>
              )}
            </div>
            <div className="h-1.5 w-full rounded-full bg-desk overflow-hidden">
              <div
                className={`h-full transition-[width] duration-200 ${
                  preflightRunning ? 'bg-accent' : 'bg-signal-done'
                }`}
                style={{
                  width: `${preflightRunning ? preflightPct : summary.fullTextCoveragePct}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* 4-Metric Readiness Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid="preflight-summary-strip">
          <div className="rounded-md border border-hairline bg-desk/50 px-2.5 py-1.5">
            <div className="text-[10.5px] text-ink-muted">In Library</div>
            <div className="font-mono text-[14px] font-semibold tabular-nums text-ink">
              {summary.inLibrary + summary.matchedFromDrop}
              {summary.matchedFromDrop > 0 && (
                <span className="ml-1 text-[10px] font-normal text-ink-muted">
                  ({summary.matchedFromDrop} dropped)
                </span>
              )}
            </div>
          </div>
          <div className="rounded-md border border-done-border/70 bg-done-tint/40 px-2.5 py-1.5">
            <div className="text-[10.5px] text-signal-done">OA Auto-Fetched</div>
            <div className="font-mono text-[14px] font-semibold tabular-nums text-signal-done">
              {summary.oaFetched}
            </div>
          </div>
          <div className="rounded-md border border-warn-border/70 bg-warn-tint/40 px-2.5 py-1.5">
            <div className="text-[10.5px] text-signal-warn">Missing PDFs Only</div>
            <div className="font-mono text-[14px] font-semibold tabular-nums text-signal-warn">
              {summary.missingPdf}
            </div>
          </div>
          <div className="rounded-md border border-error-border/70 bg-error-tint/40 px-2.5 py-1.5">
            <div className="text-[10.5px] text-signal-error">Flagged / Nonexistent</div>
            <div className="font-mono text-[14px] font-semibold tabular-nums text-signal-error">
              {summary.flaggedNonexistent}
            </div>
          </div>
        </div>

        {/* Folder / Batch PDF Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setPdfDragActive(true);
          }}
          onDragLeave={(e) => {
            e.stopPropagation();
            setPdfDragActive(false);
          }}
          onDrop={(e) => void handlePdfDrop(e)}
          data-testid="preflight-pdf-dropzone"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 transition-colors ${
            pdfDragActive
              ? 'border-accent bg-accent-tint/60'
              : 'border-hairline bg-desk/35 hover:border-ink-faint'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {uploadingPdfs ? (
              <Spinner size="xs" />
            ) : (
              <FolderUp className="size-4 text-accent shrink-0" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <div className="text-[11.5px] font-medium text-ink">
                Drop a folder of PDFs here to auto-match missing references
              </div>
              <div className="text-[10.5px] text-ink-muted">
                Matches by DOI, arXiv/PMID, first-page title &amp; authors, or filename — ingests into
                Library and clears the Missing PDFs list automatically.
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={uploadingPdfs}
              onClick={() => pdfFolderInputRef.current?.click()}
              data-testid="preflight-choose-folder-btn"
            >
              <FolderUp className="size-3" aria-hidden="true" />
              <span>Choose Folder</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={uploadingPdfs}
              onClick={() => pdfFilesInputRef.current?.click()}
              data-testid="preflight-choose-pdfs-btn"
            >
              <Upload className="size-3" aria-hidden="true" />
              <span>Select PDFs</span>
            </Button>
          </div>
        </div>

        {/* Chunked Folder Upload Live Progress Bar */}
        {uploadProgress && (
          <div
            data-testid="preflight-upload-progress"
            className="rounded-md border border-hairline bg-desk/50 px-3 py-1.5 space-y-1"
          >
            <div className="flex items-center justify-between text-[11px] text-ink-muted font-mono tabular-nums">
              <span>
                Matching batch {uploadProgress.batchIndex}/{uploadProgress.totalBatches} (
                {uploadProgress.completed}/{uploadProgress.total} PDFs)
              </span>
              <span>
                {Math.min(
                  100,
                  Math.round((uploadProgress.completed / Math.max(1, uploadProgress.total)) * 100),
                )}
                %
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-surface overflow-hidden">
              <div
                className="h-full bg-accent transition-[width] duration-200"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((uploadProgress.completed / Math.max(1, uploadProgress.total)) * 100),
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Last Folder Drop Batch Feedback */}
        {lastDropResult && (
          <div
            data-testid="preflight-drop-feedback"
            className="rounded-md border border-hairline bg-desk/60 px-3 py-2 text-[11.5px] space-y-1"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-ink">
                <CheckCircle2 className="size-3.5 text-signal-done shrink-0" aria-hidden="true" />
                <span>
                  Matched {lastDropResult.matchedCount} PDF
                  {lastDropResult.matchedCount === 1 ? '' : 's'}
                  {lastDropResult.unmatchedCount > 0
                    ? ` · ${lastDropResult.unmatchedCount} unmatched`
                    : ''}
                  {lastDropResult.invalidCount > 0
                    ? ` · ${lastDropResult.invalidCount} invalid`
                    : ''}
                  {lastDropResult.requeuedItemsCount > 0
                    ? ` · ${lastDropResult.requeuedItemsCount} claim${lastDropResult.requeuedItemsCount === 1 ? '' : 's'} queued for re-verification`
                    : ''}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-tiny"
                onClick={onDismissDropResult}
                aria-label="Dismiss drop summary"
              >
                <X className="size-3" />
              </Button>
            </div>
            {lastDropResult.results.slice(0, 4).map((r, idx) => (
              <div
                key={`${r.filename}-${idx}`}
                className="text-[11px] text-ink-muted flex items-center justify-between gap-2"
              >
                <span className="truncate font-mono">{r.filename}</span>
                <span
                  className={
                    r.outcome === 'matched'
                      ? 'text-signal-done shrink-0'
                      : r.outcome === 'unmatched'
                        ? 'text-signal-warn shrink-0'
                        : 'text-signal-error shrink-0'
                  }
                >
                  {r.message}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Collapsible Unmatched PDFs Drawer with One-Click Manual Pairing */}
        {unmatchedPdfs.length > 0 && (
          <div
            data-testid="preflight-unmatched-drawer"
            className="rounded-md border border-warn-border/70 bg-warn-tint/25 overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setUnmatchedOpen((prev) => !prev)}
              aria-expanded={unmatchedOpen}
              data-testid="preflight-unmatched-toggle"
              className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px] font-medium text-ink hover:bg-warn-tint/40 transition-colors"
            >
              <span className="inline-flex items-center gap-1.5">
                {unmatchedOpen ? (
                  <ChevronDown className="size-3.5 text-signal-warn" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5 text-signal-warn" aria-hidden="true" />
                )}
                <span>Unmatched PDFs ({unmatchedPdfs.length}) — pair manually to a reference</span>
              </span>
              <span className="text-[10.5px] text-ink-muted font-normal">
                {unmatchedOpen ? 'Hide' : 'Expand'}
              </span>
            </button>

            {unmatchedOpen && (
              <div className="px-3 pb-2.5 pt-1 space-y-2 border-t border-warn-border/40">
                {unmatchedPdfs.map((item, idx) => {
                  const defaultTarget = pairableSources[0]?.id ?? '';
                  const selectedTarget = manualPairTargets[item.id] ?? defaultTarget;
                  return (
                    <div
                      key={item.id}
                      data-testid={`preflight-unmatched-row-${idx}`}
                      className="rounded border border-hairline bg-surface px-2.5 py-2 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-mono font-medium text-ink truncate">
                            {item.filename}
                          </div>
                          {(item.extractedTitle || item.extractedDoi) && (
                            <div className="text-[10.5px] text-ink-muted truncate">
                              {item.extractedTitle ? item.extractedTitle : ''}
                              {item.extractedTitle && item.extractedDoi ? ' · ' : ''}
                              {item.extractedDoi ? `doi:${item.extractedDoi}` : ''}
                            </div>
                          )}
                        </div>
                        {onDismissUnmatchedPdf && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-tiny"
                            onClick={() => onDismissUnmatchedPdf(item.id)}
                            aria-label={`Dismiss ${item.filename}`}
                          >
                            <X className="size-3" />
                          </Button>
                        )}
                      </div>

                      {pairableSources.length > 0 && onBindUnmatchedPdf ? (
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Pair ${item.filename} with reference`}
                            value={selectedTarget}
                            onChange={(e) =>
                              setManualPairTargets((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                            data-testid={`preflight-pair-select-${idx}`}
                            className="flex-1 min-w-0 h-7 rounded border border-hairline bg-desk/40 px-2 text-[11px] text-ink focus:outline-none focus:ring-1 focus:ring-accent"
                          >
                            {pairableSources.map((src) => {
                              const label = src.canonicalTitle || src.parsedTitle || src.rawReference;
                              return (
                                <option key={src.id} value={src.id}>
                                  {src.refIndex > 0 ? `[${src.refIndex}] ` : ''}
                                  {label.slice(0, 72)}
                                </option>
                              );
                            })}
                          </select>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={uploadingPdfs || !selectedTarget}
                            onClick={() => void onBindUnmatchedPdf(item.id, selectedTarget)}
                            data-testid={`preflight-pair-btn-${idx}`}
                          >
                            <Link2 className="size-3" aria-hidden="true" />
                            <span>Pair</span>
                          </Button>
                        </div>
                      ) : (
                        <div className="text-[10.5px] text-ink-muted">
                          All references already have full text attached.
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bucket Filter Tabs & Search */}
      <div className="shrink-0 px-4 py-2 border-b border-hairline bg-desk/35 space-y-2">
        <div
          className="flex flex-wrap items-center gap-1"
          role="tablist"
          aria-label="Filter preflight bibliography sources"
        >
          {bucketTabs.map((tab) => {
            const active = bucket === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`preflight-tab-${tab.id}`}
                onClick={() => handleSelectBucket(tab.id)}
                className={`inline-flex items-center gap-1 rounded-md px-2 h-6 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-accent-tint text-accent'
                    : 'text-ink-muted hover:text-ink hover:bg-surface'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono tabular-nums text-[10.5px] opacity-85">
                  {tab.count}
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
            placeholder="Filter references by title, author, DOI, arXiv, or venue..."
            aria-label="Filter preflight sources"
            data-testid="preflight-search-input"
            className="h-7 pl-8 pr-7 text-[11.5px]"
          />
          {searchQuery && (
            <Button
              type="button"
              variant="ghost"
              size="icon-tiny"
              onClick={() => setSearchQuery('')}
              aria-label="Clear source filter"
              className="absolute right-1 top-1/2 -translate-y-1/2"
            >
              <X className="size-3" />
            </Button>
          )}
        </div>
      </div>

      {/* Source List (Virtualized for large 50–500 reference bibliographies) */}
      <div className="flex-1 min-h-0 flex flex-col">
        {sources.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
            <AlertTriangle className="size-6 text-ink-faint" aria-hidden="true" />
            <div className="text-[12.5px] font-medium text-ink">
              No bibliography entries extracted
            </div>
            <p className="text-[11.5px] text-ink-muted max-w-sm">
              Add a <code>References</code> section or inline DOIs/arXiv IDs, or jump straight into
              Claim Verification to check inline citations.
            </p>
          </div>
        ) : filteredSources.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
            <CheckCircle2 className="size-6 text-signal-done" aria-hidden="true" />
            <div className="text-[12.5px] font-medium text-ink">
              {bucket === 'missing_pdf'
                ? 'No missing paywalled PDFs!'
                : bucket === 'flagged'
                  ? 'No flagged or nonexistent references!'
                  : 'No references match this filter'}
            </div>
            <p className="text-[11.5px] text-ink-muted max-w-sm">
              {bucket === 'missing_pdf' && summary.readyCount > 0
                ? `${summary.readyCount} full-text source${summary.readyCount === 1 ? ' is' : 's are'} ready in your Library. You can run full claim-level verification now.`
                : 'Switch tabs or clear search to inspect all references.'}
            </p>
            {bucket === 'missing_pdf' && totalClaimsCount > 0 && (
              <Button
                type="button"
                variant="default"
                size="xs"
                onClick={onProceedToClaimAudit}
              >
                <Play className="size-3" aria-hidden="true" />
                <span>{ctaLabel}</span>
              </Button>
            )}
          </div>
        ) : (
          <LegendList<DraftAuditSourceRecord>
            data={filteredSources}
            renderItem={renderSourceRow}
            keyExtractor={(item) => item.id}
            estimatedItemSize={124}
            drawDistance={480}
            recycleItems={false}
            data-testid="preflight-sources-list"
            className="virtualized-scroller flex-1 min-h-0 py-1"
            style={{ overflowAnchor: 'none' }}
          />
        )}
      </div>
    </div>
  );
}
