import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Edit3,
  ExternalLink,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import {
  MODERATOR_FACTOR_META,
  STUDY_DIRECTIONS,
  STUDY_DIRECTION_META,
  type DetectedConflictClaim,
  type DisagreementAnalysis,
  type DisagreementAnalysisRecord,
  type DisagreementProgressEvent,
  type DisagreementStudyPatchRequest,
  type ModeratorHypothesis,
  type StudyAttributeRow,
  type StudyDirection,
} from '../../council/disagreementTypes';
import { useAbortableQuery } from '../../hooks/useAbortableQuery';
import { FileDiffIcon } from '../icons';
import type { StudioFeatureComponentProps } from '../studio/featurePanelRegistry';
import { Button, Input, OptionSelect, Spinner } from '../ui';
import { useVirtualRows } from './useVirtualRows';

type SortColumn =
  | 'citationLabel'
  | 'direction'
  | 'sampleSize'
  | 'doseOrIntervention'
  | 'measure'
  | 'followUpMonths'
  | 'design'
  | 'year';

interface RowEditDraft {
  docId: string;
  direction: StudyDirection;
  sampleSize: string;
  doseOrIntervention: string;
  measure: string;
  followUpMonths: string;
  design: string;
  year: string;
}

const DIRECTION_STYLES: Record<
  StudyDirection,
  {
    text: string;
    surface: string;
    border: string;
    label: string;
  }
> = {
  positive: {
    text: 'text-signal-done',
    surface: 'bg-done-tint',
    border: 'border-done-border',
    label: 'Positive',
  },
  null: {
    text: 'text-signal-warn',
    surface: 'bg-warn-tint',
    border: 'border-warn-border',
    label: 'Null',
  },
  negative: {
    text: 'text-signal-error',
    surface: 'bg-error-tint',
    border: 'border-error-border',
    label: 'Negative',
  },
  mixed: {
    text: 'text-ink-secondary',
    surface: 'bg-recessed',
    border: 'border-hairline',
    label: 'Mixed',
  },
};

function compareStudyRows(
  a: StudyAttributeRow,
  b: StudyAttributeRow,
  column: SortColumn,
  direction: 'asc' | 'desc',
): number {
  const factor = direction === 'asc' ? 1 : -1;
  if (column === 'sampleSize' || column === 'followUpMonths' || column === 'year') {
    const va = a[column];
    const vb = b[column];
    if (va === null && vb === null) return a.citationLabel.localeCompare(b.citationLabel);
    if (va === null) return 1;
    if (vb === null) return -1;
    return (va - vb) * factor;
  }
  const sa = String(a[column] ?? '').toLowerCase();
  const sb = String(b[column] ?? '').toLowerCase();
  const cmp = sa.localeCompare(sb);
  return cmp !== 0 ? cmp * factor : a.citationLabel.localeCompare(b.citationLabel);
}

function parseNullableNumber(raw: string, integer: boolean): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = integer ? Number.parseInt(trimmed.replace(/,/g, ''), 10) : Number.parseFloat(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export default function DisagreementPanel({
  session,
  initialClaimText,
  onClose,
  onSessionUpdated,
  onOpenLibraryPassage,
  onShowToast,
}: StudioFeatureComponentProps) {
  const [expanded, setExpanded] = useState(false);
  const [claimInput, setClaimInput] = useState(
    () => initialClaimText?.trim() || session.researchBrief?.trim() || session.title || '',
  );
  const [activeAnalysis, setActiveAnalysis] = useState<DisagreementAnalysis | null>(null);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<DisagreementProgressEvent | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Table filter, sort & inline edit state
  const [directionFilter, setDirectionFilter] = useState<'all' | StudyDirection>('all');
  const [tableSearch, setTableSearch] = useState('');
  const [sortColumn, setSortColumn] = useState<SortColumn>('direction');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [editingRow, setEditingRow] = useState<RowEditDraft | null>(null);
  const [savingRowDocId, setSavingRowDocId] = useState<string | null>(null);
  const [lastRecomputeMs, setLastRecomputeMs] = useState<number | null>(null);
  const [highlightedDocId, setHighlightedDocId] = useState<string | null>(null);
  const [insertingKey, setInsertingKey] = useState<string | null>(null);
  const [insertedKeys, setInsertedKeys] = useState<Record<string, boolean>>({});
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const armedDeleteTimerRef = useRef<number | null>(null);

  const analyzeAbortRef = useRef<AbortController | null>(null);

  // Sync incoming claimText when opened from Matrix conflict banner
  useEffect(() => {
    if (initialClaimText && initialClaimText.trim().length > 0) {
      setClaimInput(initialClaimText.trim());
    }
  }, [initialClaimText]);

  // Abort in-flight SSE stream on unmount
  useEffect(() => {
    return () => {
      analyzeAbortRef.current?.abort();
      if (armedDeleteTimerRef.current !== null) window.clearTimeout(armedDeleteTimerRef.current);
    };
  }, []);

  // Load saved disagreement analyses + auto-detected candidate conflict claims
  const historyQuery = useAbortableQuery<{
    ok: true;
    sessionId: string;
    analyses: DisagreementAnalysisRecord[];
    suggestedClaims: DetectedConflictClaim[];
  }>({
    key: `disagreement-history:${session.id}`,
    enabled: Boolean(session.id),
    fetcher: (signal) => councilClient.listDisagreementAnalyses(session.id, signal),
  });

  const activeSessionIdRef = useRef(session.id);
  const deletedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    activeSessionIdRef.current = session.id;
    analyzeAbortRef.current?.abort();
    analyzeAbortRef.current = null;
    deletedIdsRef.current.clear();
    setActiveAnalysis(null);
    setSelectedHistoryId(null);
    setEditingRow(null);
    setRunning(false);
    setProgress(null);
    setErrorMessage(null);
    setLastRecomputeMs(null);
    setInsertedKeys({});
    setClaimInput('');
  }, [session.id]);

  const savedAnalyses = historyQuery.data?.analyses ?? [];
  const suggestedClaims = historyQuery.data?.suggestedClaims ?? [];

  // Auto-select latest saved analysis or first detected conflict claim
  useEffect(() => {
    const firstAvailable = savedAnalyses.find((r) => !deletedIdsRef.current.has(r.id));
    if (firstAvailable && !activeAnalysis) {
      setActiveAnalysis(firstAvailable.analysis);
      setSelectedHistoryId(firstAvailable.id);
      if (!initialClaimText) {
        setClaimInput(firstAvailable.analysis.claimText);
      }
    } else if (!initialClaimText && !claimInput.trim() && suggestedClaims.length > 0) {
      setClaimInput(suggestedClaims[0].claimText);
    }
  }, [savedAnalyses, suggestedClaims, activeAnalysis, initialClaimText, claimInput]);

  const handleRunAnalysis = useCallback(
    async (e?: FormEvent, overrideClaim?: string, overrideEvidenceIds?: string[]) => {
      e?.preventDefault();
      const targetClaim = (overrideClaim ?? claimInput).trim();
      if (targetClaim.length < 5) {
        setErrorMessage('Enter a claim or finding with at least 5 characters to analyze disagreement.');
        return;
      }

      const sessionAtStart = session.id;
      analyzeAbortRef.current?.abort();
      const ctrl = new AbortController();
      analyzeAbortRef.current = ctrl;

      setRunning(true);
      setErrorMessage(null);
      setLastRecomputeMs(null);
      setProgress({
        stage: 'extracting',
        percent: 8,
        message: 'Pulling study attributes from Extraction Matrix and evidence ledger…',
      });

      try {
        const result = await councilClient.streamDisagreementAnalysis(
          {
            sessionId: sessionAtStart,
            claimText: targetClaim,
            evidenceIds: overrideEvidenceIds,
          },
          {
            signal: ctrl.signal,
            onEvent: (evt) => {
              if (activeSessionIdRef.current !== sessionAtStart) return;
              setProgress(evt);
            },
          },
        );
        if (ctrl.signal.aborted || activeSessionIdRef.current !== sessionAtStart) return;
        setActiveAnalysis(result);
        setSelectedHistoryId(result.id);
        setEditingRow(null);
        setInsertedKeys({});
        historyQuery.refetch();
        onShowToast?.(
          `Analyzed ${result.studies.length} studies — ${result.hypotheses.length} candidate moderator ${result.hypotheses.length === 1 ? 'hypothesis' : 'hypotheses'}.`,
          3000,
        );
      } catch (err) {
        if (activeSessionIdRef.current !== sessionAtStart) return;
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (analyzeAbortRef.current === ctrl) {
            setErrorMessage('Disagreement analysis was cancelled.');
          }
        } else {
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to analyze study disagreement.',
          );
        }
      } finally {
        if (analyzeAbortRef.current === ctrl) {
          setRunning(false);
          analyzeAbortRef.current = null;
        }
      }
    },
    [claimInput, session.id, historyQuery, onShowToast],
  );

  const handleCancelAnalysis = useCallback(() => {
    analyzeAbortRef.current?.abort();
    setRunning(false);
    setProgress(null);
  }, []);

  const handleSelectHistory = useCallback((record: DisagreementAnalysisRecord) => {
    setActiveAnalysis(record.analysis);
    setSelectedHistoryId(record.id);
    setClaimInput(record.analysis.claimText);
    setEditingRow(null);
    setLastRecomputeMs(null);
    setErrorMessage(null);
  }, []);

  const handleDeleteAnalysis = useCallback(
    async (analysisId: string) => {
      if (armedDeleteId !== analysisId) {
        setArmedDeleteId(analysisId);
        if (armedDeleteTimerRef.current !== null) window.clearTimeout(armedDeleteTimerRef.current);
        armedDeleteTimerRef.current = window.setTimeout(() => {
          armedDeleteTimerRef.current = null;
          setArmedDeleteId((prev) => (prev === analysisId ? null : prev));
        }, 3500);
        return;
      }
      if (armedDeleteTimerRef.current !== null) {
        window.clearTimeout(armedDeleteTimerRef.current);
        armedDeleteTimerRef.current = null;
      }
      setArmedDeleteId(null);
      const sessionAtDelete = session.id;
      try {
        await councilClient.deleteDisagreementAnalysis(analysisId);
        if (activeSessionIdRef.current !== sessionAtDelete) return;
        deletedIdsRef.current.add(analysisId);
        if (activeAnalysis?.id === analysisId) {
          setActiveAnalysis(null);
          setSelectedHistoryId(null);
        }
        historyQuery.refetch();
        onShowToast?.('Deleted saved disagreement analysis.', 2200);
      } catch (err) {
        if (activeSessionIdRef.current !== sessionAtDelete) return;
        setErrorMessage(err instanceof Error ? err.message : 'Failed to delete analysis.');
      }
    },
    [activeAnalysis?.id, armedDeleteId, historyQuery, onShowToast, session.id],
  );

  const startEditingRow = useCallback((row: StudyAttributeRow) => {
    setEditingRow({
      docId: row.docId,
      direction: row.direction,
      sampleSize: row.sampleSize !== null ? String(row.sampleSize) : '',
      doseOrIntervention: row.doseOrIntervention,
      measure: row.measure,
      followUpMonths: row.followUpMonths !== null ? String(row.followUpMonths) : '',
      design: row.design,
      year: row.year !== null ? String(row.year) : '',
    });
    setErrorMessage(null);
  }, []);

  const handleSaveRowEdit = useCallback(async () => {
    if (!activeAnalysis || !editingRow) return;
    setSavingRowDocId(editingRow.docId);
    setErrorMessage(null);

    const payload: DisagreementStudyPatchRequest = {
      docId: editingRow.docId,
      direction: editingRow.direction,
      sampleSize: parseNullableNumber(editingRow.sampleSize, true),
      doseOrIntervention: editingRow.doseOrIntervention.trim() || 'Not reported',
      measure: editingRow.measure.trim() || 'Not reported',
      followUpMonths: parseNullableNumber(editingRow.followUpMonths, false),
      design: editingRow.design.trim() || 'Not reported',
      year: parseNullableNumber(editingRow.year, true),
    };

    try {
      const res = await councilClient.patchDisagreementStudy(activeAnalysis.id, payload);
      setActiveAnalysis(res.analysis);
      setLastRecomputeMs(res.recomputeMs);
      setEditingRow(null);
      historyQuery.refetch();
      onShowToast?.(
        `Study updated — moderator hypotheses recalculated locally in ${res.recomputeMs < 1 ? '<1' : res.recomputeMs.toFixed(1)} ms.`,
        2600,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to save study attribute edit.',
      );
    } finally {
      setSavingRowDocId(null);
    }
  }, [activeAnalysis, editingRow, historyQuery, onShowToast]);

  const handleInsertDiscussion = useCallback(
    async (hypothesisIds?: string[], key = 'all') => {
      if (!activeAnalysis) return;
      setInsertingKey(key);
      setErrorMessage(null);
      try {
        const res = await councilClient.insertDisagreementDiscussion(activeAnalysis.id, {
          sessionId: session.id,
          hypothesisIds,
          includeStudyTable: key === 'all',
        });
        onSessionUpdated?.(res.session);
        setInsertedKeys((prev) => ({ ...prev, [key]: true }));
        onShowToast?.('Inserted moderator hypotheses into Discussion.', 3000);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to insert hypotheses into Discussion.',
        );
      } finally {
        setInsertingKey(null);
      }
    },
    [activeAnalysis, session.id, onSessionUpdated, onShowToast],
  );

  const handleOpenStudyPassage = useCallback(
    (study: StudyAttributeRow) => {
      setHighlightedDocId(study.docId);
      if (onOpenLibraryPassage) {
        onOpenLibraryPassage({
          docId: study.docId,
          page: study.page,
          text: study.evidenceQuote || study.effectSummary,
          title: study.citationLabel,
        });
      }
    },
    [onOpenLibraryPassage],
  );

  const toggleSort = useCallback((column: SortColumn) => {
    setSortColumn((prev) => {
      if (prev === column) {
        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        return prev;
      }
      setSortDir('asc');
      return column;
    });
  }, []);

  const studies = activeAnalysis?.studies ?? [];
  const hypotheses = activeAnalysis?.hypotheses ?? [];

  const studyByDocId = useMemo(() => {
    const map = new Map<string, StudyAttributeRow>();
    for (const s of studies) map.set(s.docId, s);
    return map;
  }, [studies]);

  const buckets = useMemo(() => {
    const positive: StudyAttributeRow[] = [];
    const nullRows: StudyAttributeRow[] = [];
    const negative: StudyAttributeRow[] = [];
    const mixed: StudyAttributeRow[] = [];
    for (const row of studies) {
      if (row.direction === 'positive') positive.push(row);
      else if (row.direction === 'null') nullRows.push(row);
      else if (row.direction === 'negative') negative.push(row);
      else mixed.push(row);
    }
    return { positive, null: nullRows, negative, mixed };
  }, [studies]);

  const filteredStudies = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    const filtered = studies.filter((row) => {
      if (directionFilter !== 'all' && row.direction !== directionFilter) return false;
      if (!q) return true;
      const haystack = `${row.citationLabel} ${row.design} ${row.measure} ${row.doseOrIntervention} ${row.population} ${row.effectSummary} ${row.year ?? ''}`.toLowerCase();
      return haystack.includes(q);
    });
    return [...filtered].sort((a, b) => compareStudyRows(a, b, sortColumn, sortDir));
  }, [studies, directionFilter, tableSearch, sortColumn, sortDir]);

  const shouldVirtualize = filteredStudies.length > 50;
  const virtual = useVirtualRows({
    totalCount: filteredStudies.length,
    estimatedRowHeight: 44,
    overscan: 8,
    defaultViewportHeight: 360,
  });

  const visibleTableRows = useMemo(() => {
    if (!shouldVirtualize) return filteredStudies;
    return filteredStudies.slice(virtual.startIndex, virtual.endIndex + 1);
  }, [shouldVirtualize, filteredStudies, virtual.startIndex, virtual.endIndex]);

  const renderSortIcon = (col: SortColumn) => {
    if (sortColumn !== col) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="size-3 inline-block ml-0.5 text-ink" aria-hidden="true" />
    ) : (
      <ArrowDown className="size-3 inline-block ml-0.5 text-ink" aria-hidden="true" />
    );
  };

  return (
    <aside
      data-testid="disagreement-panel"
      aria-label="Conflict Moderator Analyzer"
      className={`absolute inset-y-0 right-0 ${
        expanded ? 'w-[min(1080px,100%)]' : 'w-[min(860px,100%)]'
      } max-w-full min-w-0 h-full border-l border-hairline bg-surface shadow-[var(--shadow-popover)] flex flex-col z-30`}
    >
      {/* Top Drawer Bar */}
      <header className="h-11 px-4 border-b border-hairline bg-desk shrink-0 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <FileDiffIcon className="size-4 text-ink shrink-0" aria-hidden="true" />
          <h2 className="text-[13px] font-semibold text-ink truncate">
            Why Do These Studies Disagree?
          </h2>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {savedAnalyses.length > 1 && (
            <label className="sr-only" htmlFor="disagreement-history-select">
              Saved disagreement analyses
            </label>
          )}
          {savedAnalyses.length > 1 && (
            <OptionSelect
              id="disagreement-history-select"
              ariaLabel="Saved disagreement analyses"
              value={selectedHistoryId ?? ''}
              onChange={(nextId) => {
                const found = savedAnalyses.find((item) => item.id === nextId);
                if (found) handleSelectHistory(found);
              }}
              options={savedAnalyses.map((item) => ({
                value: item.id,
                label:
                  item.analysis.claimText.length > 44
                    ? `${item.analysis.claimText.slice(0, 44)}…`
                    : item.analysis.claimText,
              }))}
              align="right"
              size="xs"
              minMenuWidth="w-[280px]"
              className="max-w-[190px] bg-surface"
            />
          )}

          {activeAnalysis && (
            <Button
              type="button"
              variant={armedDeleteId === activeAnalysis.id ? 'destructive-outline' : 'ghost'}
              size={armedDeleteId === activeAnalysis.id ? 'xs' : 'icon-xs'}
              onClick={() => void handleDeleteAnalysis(activeAnalysis.id)}
              aria-label={
                armedDeleteId === activeAnalysis.id
                  ? 'Confirm delete saved disagreement analysis'
                  : 'Delete saved disagreement analysis'
              }
              title={
                armedDeleteId === activeAnalysis.id
                  ? 'Click again to confirm deletion'
                  : 'Delete saved analysis'
              }
            >
              <Trash2
                className={
                  armedDeleteId === activeAnalysis.id
                    ? 'size-3 text-signal-error'
                    : 'size-3.5 text-ink-muted'
                }
                aria-hidden="true"
              />
              {armedDeleteId === activeAnalysis.id && <span>Confirm?</span>}
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Collapse disagreement drawer' : 'Expand disagreement drawer'}
            title={expanded ? 'Compact width' : 'Wide view'}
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
            aria-label="Close Disagreements panel"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5">
        {/* 1. Claim Selector & Analysis Trigger */}
        <section aria-label="Claim selector" className="space-y-3 pb-4 border-b border-hairline">
          {suggestedClaims.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-ink-muted">
                <span>Detected conflicts in this session</span>
                <span className="font-mono tabular-nums">{suggestedClaims.length} found</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {suggestedClaims.map((item) => {
                  const isSelected = claimInput.trim() === item.claimText.trim();
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setClaimInput(item.claimText);
                        setErrorMessage(null);
                      }}
                      className={`inline-flex items-center justify-between gap-2 text-left text-xs px-2.5 py-1.5 rounded-md border transition-colors max-w-full ${
                        isSelected
                          ? 'border-accent bg-accent-soft text-ink font-medium'
                          : 'border-hairline bg-desk text-ink-secondary hover:bg-recessed hover:text-ink'
                      }`}
                    >
                      <span className="truncate">{item.claimText}</span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-muted">
                        {item.conflictingStudyCount}{' '}
                        {item.conflictingStudyCount === 1 ? 'study' : 'studies'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <form onSubmit={(e) => void handleRunAnalysis(e)} noValidate className="space-y-2">
            <label
              htmlFor="disagreement-claim-input"
              className="block text-xs font-medium text-ink"
            >
              Disputed claim or finding to explain
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                id="disagreement-claim-input"
                data-testid="disagreement-claim-input"
                type="text"
                value={claimInput}
                onChange={(e) => {
                  setClaimInput(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="e.g., High-dose intervention improves 12-month cognitive outcomes across adult cohorts"
                disabled={running}
                className="flex-1 min-w-0"
              />
              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  type="submit"
                  variant="default"
                  size="sm"
                  disabled={running}
                  data-testid="disagreement-analyze-btn"
                  className="whitespace-nowrap gap-1.5"
                >
                  {running ? (
                    <Spinner size="xs" />
                  ) : (
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                  )}
                  <span>{running ? 'Analyzing…' : 'Analyze Disagreement'}</span>
                </Button>
                {running && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCancelAnalysis}
                    data-testid="disagreement-cancel-btn"
                  >
                    Cancel
                  </Button>
                )}
              </div>
            </div>
          </form>

          {running && progress && (
            <div
              role="status"
              aria-live="polite"
              data-testid="disagreement-progress"
              className="rounded-lg border border-hairline bg-desk px-3 py-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="text-ink font-medium">{progress.message}</span>
                <span className="font-mono tabular-nums text-ink-muted">
                  {Math.round(progress.percent)}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-recessed overflow-hidden">
                <div
                  className="h-full bg-accent transition-[width] duration-200"
                  style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
                />
              </div>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              data-testid="disagreement-error-alert"
              className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-xs text-signal-error flex items-center justify-between gap-2"
            >
              <span>{errorMessage}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-tiny"
                onClick={() => setErrorMessage(null)}
                aria-label="Dismiss error"
              >
                <X className="size-3" aria-hidden="true" />
              </Button>
            </div>
          )}
        </section>

        {/* Empty State */}
        {!activeAnalysis && !running && (
          <div
            data-testid="disagreement-empty-state"
            className="rounded-lg border border-hairline bg-desk p-6 text-center space-y-2"
          >
            <p className="text-sm font-medium text-ink">
              Inspect why studies report conflicting directions
            </p>
            <p className="text-xs text-ink-muted max-w-lg mx-auto leading-relaxed">
              Select a detected conflict or enter a disputed claim above. Council reuses your
              Extraction Matrix cells, partitions studies across sample size, dose, outcome measure,
              follow-up duration, study design, and publication year, and ranks testable moderator
              hypotheses.
            </p>
          </div>
        )}

        {/* Populated Analysis Workspace */}
        {activeAnalysis && (
          <>
            {/* 2. 3-Bucket Visual Alignment View */}
            <section aria-label="Study directional alignment" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-ink">
                    Directional Alignment
                  </h3>
                  <p className="text-xs text-ink-muted mt-0.5">
                    {studies.length} {studies.length === 1 ? 'study' : 'studies'} classified
                    {buckets.mixed.length > 0 ? ` · ${buckets.mixed.length} mixed` : ''}
                    {lastRecomputeMs !== null
                      ? ` · Recalculated locally in ${lastRecomputeMs < 1 ? '<1' : lastRecomputeMs.toFixed(1)} ms`
                      : ''}
                  </p>
                </div>
              </div>

              <div
                data-testid="disagreement-buckets"
                className="grid grid-cols-1 md:grid-cols-3 gap-3"
              >
                {(['positive', 'null', 'negative'] as const).map((dir) => {
                  const list = buckets[dir];
                  const style = DIRECTION_STYLES[dir];
                  return (
                    <div
                      key={dir}
                      data-testid={`disagreement-bucket-${dir}`}
                      className="rounded-lg border border-hairline bg-desk p-3 flex flex-col gap-2 min-w-0"
                    >
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-hairline">
                        <span className={`text-xs font-semibold ${style.text}`}>
                          {style.label}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-ink-muted">
                          {list.length} {list.length === 1 ? 'study' : 'studies'}
                        </span>
                      </div>

                      {list.length === 0 ? (
                        <p className="text-xs text-ink-muted py-2">
                          No {style.label.toLowerCase()} studies in this claim set.
                        </p>
                      ) : (
                        <ul className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
                          {list.map((study) => (
                            <li
                              key={study.docId}
                              className="rounded-md border border-hairline bg-surface px-2.5 py-2 space-y-1"
                            >
                              <div className="flex items-start justify-between gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleOpenStudyPassage(study)}
                                  className="text-left text-xs font-medium text-ink hover:text-accent transition-colors truncate"
                                  title={`Inspect ${study.citationLabel}`}
                                >
                                  {study.citationLabel}
                                </button>
                                <span className="font-mono text-[11px] tabular-nums text-ink-muted shrink-0">
                                  {study.year ?? '—'}
                                </span>
                              </div>
                              <p className="text-[11px] text-ink-muted truncate">
                                {[
                                  study.sampleSize !== null ? `n=${study.sampleSize.toLocaleString()}` : null,
                                  study.followUpMonths !== null ? `${study.followUpMonths} mo` : null,
                                  study.design && study.design !== 'Not reported' ? study.design : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ') || study.effectSummary.slice(0, 64)}
                              </p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>

              {buckets.mixed.length > 0 && (
                <div className="rounded-lg border border-hairline bg-desk px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-ink-secondary">
                    <strong className="font-medium text-ink">Mixed / subgroup-dependent:</strong>{' '}
                    {buckets.mixed.map((s) => s.citationLabel).join(', ')}
                  </span>
                  <span className="font-mono tabular-nums text-ink-muted">
                    {buckets.mixed.length} {buckets.mixed.length === 1 ? 'study' : 'studies'}
                  </span>
                </div>
              )}
            </section>

            {/* 3. Candidate Explanations (Strictly Badged Hypothesis to Test) */}
            <section aria-label="Candidate explanations" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-ink">
                    Candidate Explanations
                  </h3>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Ranked deterministic attribute partitions — treat every moderator split as a
                    hypothesis to test, never a proven causal finding.
                  </p>
                </div>

                {hypotheses.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={insertingKey === 'all'}
                    onClick={() => void handleInsertDiscussion(undefined, 'all')}
                    data-testid="disagreement-insert-all-btn"
                    className="gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {insertingKey === 'all' ? (
                      <Spinner size="xs" />
                    ) : insertedKeys.all ? (
                      <Check className="size-3.5 text-signal-done" aria-hidden="true" />
                    ) : (
                      <Plus className="size-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {insertedKeys.all ? 'Inserted into Discussion' : 'Insert All into Discussion'}
                    </span>
                  </Button>
                )}
              </div>

              {hypotheses.length === 0 ? (
                <div
                  data-testid="disagreement-no-hypotheses"
                  className="rounded-lg border border-hairline bg-desk px-4 py-4 text-xs text-ink-muted leading-relaxed"
                >
                  No single attribute cleanly separated conflicting study directions yet. Edit any
                  missing study attributes in the table below (e.g., follow-up duration, sample
                  size, measure, or design) to instantly recalculate moderator partitions with zero
                  LLM cost.
                </div>
              ) : (
                <div data-testid="disagreement-hypotheses-list" className="space-y-3">
                  {hypotheses.map((hyp: ModeratorHypothesis) => {
                    const factorMeta = MODERATOR_FACTOR_META[hyp.factor];
                    const scorePct = Math.round(hyp.separationScore * 100);
                    const isInserted = Boolean(insertedKeys[hyp.id]);
                    const isInserting = insertingKey === hyp.id;

                    return (
                      <article
                        key={hyp.id}
                        data-testid={`moderator-hypothesis-${hyp.factor}`}
                        className="rounded-lg border border-hairline bg-desk p-4 space-y-3"
                      >
                        {/* Top Caution Badge + Factor Metadata */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              data-testid="hypothesis-caution-badge"
                              className="inline-flex items-center gap-1.5 rounded-md border border-warn-border bg-warn-tint px-2 py-0.5 text-[11px] font-semibold text-signal-warn"
                            >
                              <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                              <span>Hypothesis to Test (Not a Finding)</span>
                            </span>
                            <span className="text-xs font-semibold text-ink">
                              {factorMeta.label}
                            </span>
                            {hyp.splitRule && (
                              <>
                                <span aria-hidden="true" className="text-ink-faint">
                                  ·
                                </span>
                                <span className="font-mono text-xs text-ink-secondary">
                                  {hyp.splitRule}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                            {hyp.ratioLabel && (
                              <span
                                data-testid={`hypothesis-ratio-${hyp.factor}`}
                                className="text-ink font-medium"
                              >
                                {hyp.ratioLabel}
                              </span>
                            )}
                            <span aria-hidden="true" className="text-ink-faint">
                              ·
                            </span>
                            <span className="text-ink-secondary">
                              Separation {scorePct}%
                            </span>
                          </div>
                        </div>

                        {/* Statement */}
                        <p className="text-[13px] text-ink leading-relaxed">{hyp.statement}</p>

                        {/* Testability Suggestion */}
                        <div className="rounded-md border border-hairline bg-surface px-3 py-2 text-xs text-ink-secondary leading-relaxed">
                          <span className="font-semibold text-ink">How to test: </span>
                          {hyp.testabilitySuggestion}
                        </div>

                        {/* Supporting / Contradicting Study Chips + Insert Action */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="text-[11px] text-ink-muted mr-0.5">Studies:</span>
                            {hyp.supportingDocIds.slice(0, 8).map((docId) => {
                              const study = studyByDocId.get(docId);
                              if (!study) return null;
                              const dirStyle = DIRECTION_STYLES[study.direction];
                              return (
                                <button
                                  key={docId}
                                  type="button"
                                  onClick={() => handleOpenStudyPassage(study)}
                                  data-testid={`hypothesis-study-chip-${docId}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-accent hover:text-accent transition-colors"
                                  title={`Open passage for ${study.citationLabel}${study.page ? ` (p. ${study.page})` : ''}`}
                                >
                                  <span className="truncate max-w-[140px]">
                                    {study.citationLabel}
                                  </span>
                                  <span className={`font-mono text-[10px] ${dirStyle.text}`}>
                                    {dirStyle.label}
                                  </span>
                                  <ExternalLink className="size-2.5 text-ink-muted shrink-0" aria-hidden="true" />
                                </button>
                              );
                            })}
                            {hyp.contradictingDocIds.length > 0 && (
                              <span className="text-[11px] text-ink-muted font-mono tabular-nums">
                                ({hyp.contradictingDocIds.length} exception
                                {hyp.contradictingDocIds.length === 1 ? '' : 's'})
                              </span>
                            )}
                          </div>

                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={isInserting}
                            onClick={() => void handleInsertDiscussion([hyp.id], hyp.id)}
                            data-testid={`insert-hypothesis-btn-${hyp.factor}`}
                            className="gap-1 whitespace-nowrap shrink-0"
                          >
                            {isInserting ? (
                              <Spinner size="xs" />
                            ) : isInserted ? (
                              <Check className="size-3 text-signal-done" aria-hidden="true" />
                            ) : (
                              <Plus className="size-3" aria-hidden="true" />
                            )}
                            <span>{isInserted ? 'Inserted' : 'Insert into Discussion'}</span>
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 4. Sortable, Inline-Editable Study Comparison Table */}
            <section aria-label="Study attribute comparison table" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-ink">
                    Study Comparison Matrix
                  </h3>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Edit any study row inline to instantaneously recalculate moderator partitions
                    locally.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-48">
                    <Search
                      className="size-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <label htmlFor="disagreement-table-search" className="sr-only">
                      Filter studies in comparison table
                    </label>
                    <Input
                      id="disagreement-table-search"
                      type="search"
                      size="sm"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="Filter studies…"
                      className="pl-8"
                    />
                  </div>

                  <div
                    role="group"
                    aria-label="Filter by study direction"
                    className="inline-flex items-center rounded-md border border-hairline bg-desk p-0.5"
                  >
                    {(['all', ...STUDY_DIRECTIONS] as const).map((dir) => {
                      const active = directionFilter === dir;
                      const label = dir === 'all' ? 'All' : STUDY_DIRECTION_META[dir].shortLabel;
                      return (
                        <button
                          key={dir}
                          type="button"
                          onClick={() => setDirectionFilter(dir)}
                          aria-pressed={active}
                          className={`px-2 py-1 text-[11px] rounded transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-surface text-ink font-medium shadow-xs'
                              : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div
                ref={shouldVirtualize ? virtual.containerRef : undefined}
                onScroll={shouldVirtualize ? virtual.onScroll : undefined}
                className={`rounded-lg border border-hairline bg-surface overflow-x-auto ${
                  shouldVirtualize ? 'max-h-[400px] overflow-y-auto' : ''
                }`}
              >
                <table
                  data-testid="disagreement-comparison-table"
                  className="w-full text-left border-collapse text-xs"
                >
                  <thead className="bg-desk border-b border-hairline text-[11px] font-medium text-ink-muted sticky top-0 z-20">
                    <tr>
                      <th className="sticky left-0 z-30 bg-desk border-r border-hairline py-2 px-2.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('citationLabel')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Study {renderSortIcon('citationLabel')}
                        </button>
                      </th>
                      <th className="py-2 px-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('direction')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Direction {renderSortIcon('direction')}
                        </button>
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('sampleSize')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Sample {renderSortIcon('sampleSize')}
                        </button>
                      </th>
                      <th className="py-2 px-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('doseOrIntervention')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Dose {renderSortIcon('doseOrIntervention')}
                        </button>
                      </th>
                      <th className="py-2 px-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('measure')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Measure {renderSortIcon('measure')}
                        </button>
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('followUpMonths')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Follow-up {renderSortIcon('followUpMonths')}
                        </button>
                      </th>
                      <th className="py-2 px-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('design')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Design {renderSortIcon('design')}
                        </button>
                      </th>
                      <th className="py-2 px-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('year')}
                          className="hover:text-ink inline-flex items-center"
                        >
                          Year {renderSortIcon('year')}
                        </button>
                      </th>
                      <th className="sticky right-0 z-30 bg-desk border-l border-hairline py-2 px-2 text-right whitespace-nowrap">
                        Edit
                      </th>
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-hairline">
                    {shouldVirtualize && virtual.topSpacerHeight > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={9} style={{ height: virtual.topSpacerHeight }} />
                      </tr>
                    )}

                    {visibleTableRows.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="py-6 px-3 text-center text-ink-muted">
                          No studies match the current filter.
                        </td>
                      </tr>
                    ) : (
                      visibleTableRows.map((row) => {
                        const isEditing = editingRow?.docId === row.docId;
                        const isSaving = savingRowDocId === row.docId;
                        const isHighlighted = highlightedDocId === row.docId;
                        const dirStyle = DIRECTION_STYLES[row.direction];

                        if (isEditing && editingRow) {
                          return (
                            <tr
                              key={row.docId}
                              data-testid={`study-row-editing-${row.docId}`}
                              className="bg-desk"
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  setEditingRow(null);
                                } else if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleSaveRowEdit();
                                }
                              }}
                            >
                              <td className="sticky left-0 z-10 bg-desk border-r border-hairline py-2 px-2.5 font-medium text-ink max-w-[140px] truncate">
                                {row.citationLabel}
                              </td>
                              <td className="py-1.5 px-1.5">
                                <label className="sr-only" htmlFor={`edit-dir-${row.docId}`}>
                                  Direction
                                </label>
                                <OptionSelect<StudyDirection>
                                  id={`edit-dir-${row.docId}`}
                                  testId={`edit-direction-${row.docId}`}
                                  ariaLabel="Direction"
                                  value={editingRow.direction}
                                  onChange={(nextDir) =>
                                    setEditingRow({
                                      ...editingRow,
                                      direction: nextDir,
                                    })
                                  }
                                  options={STUDY_DIRECTIONS.map((d) => ({
                                    value: d,
                                    label: STUDY_DIRECTION_META[d].label,
                                  }))}
                                  size="xs"
                                  minMenuWidth="w-[180px]"
                                  className="bg-surface"
                                />
                              </td>
                              <td className="py-1.5 px-1.5">
                                <input
                                  aria-label="Sample size"
                                  data-testid={`edit-sample-${row.docId}`}
                                  type="number"
                                  min={0}
                                  value={editingRow.sampleSize}
                                  onChange={(e) =>
                                    setEditingRow({ ...editingRow, sampleSize: e.target.value })
                                  }
                                  className="h-7 w-20 rounded border border-hairline bg-surface px-1.5 text-right font-mono tabular-nums text-xs text-ink"
                                />
                              </td>
                              <td className="py-1.5 px-1.5">
                                <input
                                  aria-label="Dose or intervention"
                                  data-testid={`edit-dose-${row.docId}`}
                                  type="text"
                                  value={editingRow.doseOrIntervention}
                                  onChange={(e) =>
                                    setEditingRow({
                                      ...editingRow,
                                      doseOrIntervention: e.target.value,
                                    })
                                  }
                                  className="h-7 w-28 rounded border border-hairline bg-surface px-1.5 text-xs text-ink"
                                />
                              </td>
                              <td className="py-1.5 px-1.5">
                                <input
                                  aria-label="Outcome measure"
                                  data-testid={`edit-measure-${row.docId}`}
                                  type="text"
                                  value={editingRow.measure}
                                  onChange={(e) =>
                                    setEditingRow({ ...editingRow, measure: e.target.value })
                                  }
                                  className="h-7 w-28 rounded border border-hairline bg-surface px-1.5 text-xs text-ink"
                                />
                              </td>
                              <td className="py-1.5 px-1.5">
                                <input
                                  aria-label="Follow-up months"
                                  data-testid={`edit-followup-${row.docId}`}
                                  type="number"
                                  min={0}
                                  step="0.5"
                                  value={editingRow.followUpMonths}
                                  onChange={(e) =>
                                    setEditingRow({ ...editingRow, followUpMonths: e.target.value })
                                  }
                                  className="h-7 w-16 rounded border border-hairline bg-surface px-1.5 text-right font-mono tabular-nums text-xs text-ink"
                                />
                              </td>
                              <td className="py-1.5 px-1.5">
                                <input
                                  aria-label="Study design"
                                  data-testid={`edit-design-${row.docId}`}
                                  type="text"
                                  value={editingRow.design}
                                  onChange={(e) =>
                                    setEditingRow({ ...editingRow, design: e.target.value })
                                  }
                                  className="h-7 w-28 rounded border border-hairline bg-surface px-1.5 text-xs text-ink"
                                />
                              </td>
                              <td className="py-1.5 px-1.5">
                                <input
                                  aria-label="Publication year"
                                  data-testid={`edit-year-${row.docId}`}
                                  type="number"
                                  min={1800}
                                  max={2100}
                                  value={editingRow.year}
                                  onChange={(e) =>
                                    setEditingRow({ ...editingRow, year: e.target.value })
                                  }
                                  className="h-7 w-16 rounded border border-hairline bg-surface px-1.5 text-right font-mono tabular-nums text-xs text-ink"
                                />
                              </td>
                              <td className="sticky right-0 z-10 bg-desk border-l border-hairline py-1.5 px-2 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    type="button"
                                    variant="default"
                                    size="xs"
                                    disabled={isSaving}
                                    onClick={() => void handleSaveRowEdit()}
                                    data-testid={`save-study-row-${row.docId}`}
                                  >
                                    {isSaving ? <Spinner size="xs" /> : 'Save'}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={isSaving}
                                    onClick={() => setEditingRow(null)}
                                    aria-label="Cancel row edit"
                                  >
                                    <X className="size-3" aria-hidden="true" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        }

                        return (
                          <tr
                            key={row.docId}
                            data-testid={`study-row-${row.docId}`}
                            onDoubleClick={() => startEditingRow(row)}
                            className={`group transition-colors hover:bg-desk ${
                              isHighlighted ? 'bg-accent-soft/40' : ''
                            }`}
                          >
                            <td
                              className={`sticky left-0 z-10 border-r border-hairline py-2 px-2.5 max-w-[140px] transition-colors ${
                                isHighlighted
                                  ? 'bg-accent-soft'
                                  : 'bg-surface group-hover:bg-desk'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleOpenStudyPassage(row)}
                                className="text-left font-medium text-ink hover:text-accent truncate block max-w-full"
                                title={row.evidenceQuote || row.citationLabel}
                              >
                                {row.citationLabel}
                              </button>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <span className={`font-medium ${dirStyle.text}`}>
                                {dirStyle.label}
                              </span>
                            </td>
                            <td className="py-2 px-2 text-right font-mono tabular-nums text-ink-secondary whitespace-nowrap">
                              {row.sampleSize !== null
                                ? row.sampleSize.toLocaleString('en-US')
                                : '—'}
                            </td>
                            <td className="py-2 px-2 text-ink-secondary max-w-[115px] truncate" title={row.doseOrIntervention}>
                              {row.doseOrIntervention || '—'}
                            </td>
                            <td className="py-2 px-2 text-ink-secondary max-w-[125px] truncate" title={row.measure}>
                              {row.measure || '—'}
                            </td>
                            <td className="py-2 px-2 text-right font-mono tabular-nums text-ink-secondary whitespace-nowrap">
                              {row.followUpMonths !== null ? `${row.followUpMonths} mo` : '—'}
                            </td>
                            <td className="py-2 px-2 text-ink-secondary max-w-[105px] truncate" title={row.design}>
                              {row.design || '—'}
                            </td>
                            <td className="py-2 px-2 text-right font-mono tabular-nums text-ink-secondary whitespace-nowrap">
                              {row.year ?? '—'}
                            </td>
                            <td
                              className={`sticky right-0 z-10 border-l border-hairline py-2 px-2 text-right whitespace-nowrap transition-colors ${
                                isHighlighted
                                  ? 'bg-accent-soft'
                                  : 'bg-surface group-hover:bg-desk'
                              }`}
                            >
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => startEditingRow(row)}
                                data-testid={`edit-study-btn-${row.docId}`}
                                aria-label={`Edit attributes for ${row.citationLabel}`}
                                title="Edit attributes inline"
                              >
                                <Edit3 className="size-3.5 text-ink-muted" aria-hidden="true" />
                              </Button>
                            </td>
                          </tr>
                        );
                      })
                    )}

                    {shouldVirtualize && virtual.bottomSpacerHeight > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={9} style={{ height: virtual.bottomSpacerHeight }} />
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
