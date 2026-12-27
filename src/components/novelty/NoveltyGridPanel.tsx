import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Edit3,
  FilePlus2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import {
  IDEA_FACETS,
  IDEA_FACET_META,
  OVERLAP_STATUS_META,
  type DecomposedFacets,
  type IdeaFacet,
  type NoveltyAnalysisRecord,
  type NoveltyCandidatePaper,
  type NoveltyProgressEvent,
  type NoveltyProgressStage,
  type NoveltyReport,
} from '../../council/noveltyTypes';
import { councilClient } from '../../council/client';
import { useAbortableQuery } from '../../hooks/useAbortableQuery';
import { TelescopeIcon } from '../icons';
import { useVirtualRows } from '../matrix/useVirtualRows';
import type { StudioFeatureComponentProps } from '../studio/featurePanelRegistry';
import { Button, Spinner } from '../ui';
import { getOverlapStatusStyles, NoveltyCellPopover } from './NoveltyCellPopover';

type OverlapFilterMode = 'all' | 'high' | 'has_same' | 'vault';

const STAGE_ORDER: ReadonlyArray<{ id: NoveltyProgressStage; label: string }> = [
  { id: 'decomposing', label: 'Decompose' },
  { id: 'searching', label: 'Search' },
  { id: 'expanding_graph', label: 'Graph' },
  { id: 'scoring_papers', label: 'Score' },
  { id: 'synthesizing', label: 'Synthesize' },
];

const EXAMPLE_RESEARCH_IDEA =
  'Does a 20-minute structured nap protocol during 12-hour rotating night shifts reduce emotional exhaustion and medication administration errors among early-career ICU nurses in public tertiary hospitals, evaluated via a stepped-wedge cluster randomized trial with wrist actigraphy?';

function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return 'just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function getStageIndex(stage: NoveltyProgressStage | null): number {
  if (!stage) return -1;
  if (stage === 'done') return STAGE_ORDER.length;
  return STAGE_ORDER.findIndex((s) => s.id === stage);
}

export default function NoveltyGridPanel({
  session,
  onClose,
  onSessionUpdated,
  onInsertMarkdown,
  onOpenLibraryPassage,
  onShowToast,
}: StudioFeatureComponentProps) {
  const getInitialIdeaFromSession = (brief?: string) => {
    const trimmed = brief?.trim() || '';
    if (!trimmed || trimmed === 'Direct manuscript workspace') return '';
    return trimmed;
  };

  const [expandedWidth, setExpandedWidth] = useState(false);
  const [rawIdea, setRawIdea] = useState(() => getInitialIdeaFromSession(session.researchBrief));
  const [offlineOnly, setOfflineOnly] = useState(false);
  const [activeReport, setActiveReport] = useState<NoveltyReport | null>(null);
  const [editingFacets, setEditingFacets] = useState(false);
  const [facetDraft, setFacetDraft] = useState<DecomposedFacets | null>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<NoveltyProgressEvent | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const [filterText, setFilterText] = useState('');
  const [filterMode, setFilterMode] = useState<OverlapFilterMode>('all');
  const [selectedCell, setSelectedCell] = useState<{
    paperId: string;
    facet: IdeaFacet;
  } | null>(null);

  const [copiedWording, setCopiedWording] = useState(false);
  const [insertingWording, setInsertingWording] = useState(false);
  const [insertedWording, setInsertedWording] = useState(false);

  const streamAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const activeSessionIdRef = useRef(session.id);
  activeSessionIdRef.current = session.id;

  // Load saved novelty analyses for this session with automatic abort on unmount/switch
  const historyQuery = useAbortableQuery<NoveltyAnalysisRecord[]>({
    key: session.id ? `novelty-history:${session.id}` : null,
    enabled: Boolean(session.id),
    fetcher: async (signal: AbortSignal) => {
      const res = await councilClient.listNoveltyAnalyses(session.id, signal);
      return res.analyses;
    },
  });

  const savedAnalyses = historyQuery.data ?? [];

  // Hydrate most recent saved analysis automatically when opening panel on a session
  useEffect(() => {
    if (activeReport || running || savedAnalyses.length === 0) return;
    const latest = savedAnalyses[0]?.report;
    if (latest) {
      setActiveReport(latest);
      setFacetDraft(latest.decomposedFacets);
      if (!rawIdea.trim()) {
        setRawIdea(latest.rawIdea);
      }
    }
  }, [activeReport, running, savedAnalyses, rawIdea]);

  // Reset active report when switching sessions
  const prevSessionIdRef = useRef(session.id);
  useEffect(() => {
    if (prevSessionIdRef.current !== session.id) {
      prevSessionIdRef.current = session.id;
      streamAbortRef.current?.abort();
      setRunning(false);
      setProgress(null);
      setRunError(null);
      setActiveReport(null);
      setFacetDraft(null);
      setEditingFacets(false);
      setSelectedCell(null);
      setInsertedWording(false);
      setRawIdea(getInitialIdeaFromSession(session.researchBrief));
    }
  }, [session.id, session.researchBrief]);

  // Clean up in-flight SSE stream and timers on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const runAnalysis = useCallback(
    async (opts?: { overrideFacets?: Partial<DecomposedFacets>; bypassCache?: boolean }) => {
      const trimmedIdea = rawIdea.trim();
      if (trimmedIdea.length < 10) {
        setRunError('Please describe your planned research idea in at least 10 characters.');
        return;
      }

      const runSessionId = session.id;
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      setRunning(true);
      setRunError(null);
      setSelectedCell(null);
      setFacetDraft(null);
      setInsertedWording(false);
      setProgress({
        stage: 'decomposing',
        percent: 6,
        message: 'Starting novelty & overlap analysis…',
      });

      try {
        const report = await councilClient.streamNoveltyAnalysis(
          {
            sessionId: session.id,
            rawIdea: trimmedIdea,
            overrideFacets: opts?.overrideFacets,
            bypassCache: opts?.bypassCache,
            offlineOnly,
          },
          {
            signal: controller.signal,
            onEvent: (evt) => {
              if (!mountedRef.current || streamAbortRef.current !== controller || activeSessionIdRef.current !== runSessionId) {
                return;
              }
              setProgress(evt);
              if (evt.decomposedFacets) {
                setFacetDraft((prev) => prev ?? evt.decomposedFacets ?? null);
              }
            },
          },
        );

        if (!mountedRef.current || streamAbortRef.current !== controller || activeSessionIdRef.current !== runSessionId) {
          return;
        }
        setActiveReport(report);
        setFacetDraft(report.decomposedFacets);
        setEditingFacets(false);
        historyQuery.refetch();
      } catch (err) {
        if (!mountedRef.current || streamAbortRef.current !== controller || activeSessionIdRef.current !== runSessionId) {
          return;
        }
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          setProgress(null);
          onShowToast?.('Novelty analysis cancelled.', 2200);
        } else {
          setRunError(
            err instanceof Error ? err.message : 'Unable to complete novelty analysis.',
          );
        }
      } finally {
        if (streamAbortRef.current === controller) {
          streamAbortRef.current = null;
          if (mountedRef.current) {
            setRunning(false);
          }
        }
      }
    },
    [rawIdea, session.id, offlineOnly, historyQuery, onShowToast],
  );

  const handleCancelRun = useCallback(() => {
    streamAbortRef.current?.abort();
  }, []);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void runAnalysis();
  };

  const handleRerunWithEditedFacets = () => {
    if (!facetDraft) return;
    void runAnalysis({ overrideFacets: facetDraft, bypassCache: true });
  };

  const handleSelectSavedAnalysis = (analysisId: string) => {
    const found = savedAnalyses.find((a) => a.id === analysisId);
    if (!found) return;
    setActiveReport(found.report);
    setRawIdea(found.report.rawIdea);
    setFacetDraft(found.report.decomposedFacets);
    setEditingFacets(false);
    setSelectedCell(null);
    setInsertedWording(false);
    setRunError(null);
  };

  const filteredCandidates = useMemo<NoveltyCandidatePaper[]>(() => {
    const list = activeReport?.candidates ?? [];
    const q = filterText.trim().toLowerCase();
    return list.filter((paper) => {
      if (filterMode === 'high' && paper.overallOverlapScore < 0.5) return false;
      if (
        filterMode === 'has_same' &&
        !IDEA_FACETS.some((f) => paper.cells[f].status === 'same')
      ) {
        return false;
      }
      if (filterMode === 'vault' && !paper.vaultDocId) return false;
      if (!q) return true;
      const haystack = `${paper.title} ${paper.authors.join(' ')} ${paper.venue} ${paper.doi ?? ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [activeReport, filterText, filterMode]);

  const virtualRows = useVirtualRows({
    totalCount: filteredCandidates.length,
    estimatedRowHeight: 68,
    overscan: 6,
    defaultViewportHeight: 340,
  });

  const visibleRows = useMemo(() => {
    if (virtualRows.visibleCount <= 0) return [];
    const rows: Array<{ index: number; paper: NoveltyCandidatePaper }> = [];
    for (let i = virtualRows.startIndex; i <= virtualRows.endIndex; i++) {
      const paper = filteredCandidates[i];
      if (paper) rows.push({ index: i, paper });
    }
    return rows;
  }, [filteredCandidates, virtualRows.startIndex, virtualRows.endIndex, virtualRows.visibleCount]);

  const inspectedSelection = useMemo(() => {
    if (!selectedCell || !activeReport) return null;
    const paper = activeReport.candidates.find((c) => c.paperId === selectedCell.paperId);
    if (!paper) return null;
    return {
      paper,
      facet: selectedCell.facet,
      cell: paper.cells[selectedCell.facet],
    };
  }, [selectedCell, activeReport]);

  const zeroSameFacetCount = useMemo(() => {
    if (!activeReport) return 0;
    return IDEA_FACETS.filter(
      (facet) => !activeReport.candidates.some((c) => c.cells[facet].status === 'same'),
    ).length;
  }, [activeReport]);

  const handleCopyWording = async () => {
    const text = activeReport?.suggestedContributionWording?.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedWording(true);
      onShowToast?.('Copied contribution wording to clipboard.', 2200);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedWording(false), 2000);
    } catch {
      onShowToast?.('Clipboard unavailable in this browser context.', 2600);
    }
  };

  const handleInsertWording = async () => {
    if (!activeReport || insertingWording) return;
    const targetSessionId = session.id;
    const targetReport = activeReport;
    setInsertingWording(true);
    try {
      const res = await councilClient.insertNoveltyWording(targetReport.id, {
        sessionId: targetSessionId,
      });
      if (!mountedRef.current || activeSessionIdRef.current !== targetSessionId) return;
      setInsertedWording(true);
      if (onSessionUpdated) {
        onSessionUpdated(res.session);
      } else if (onInsertMarkdown) {
        onInsertMarkdown(res.insertedMarkdown);
      }
      onShowToast?.('Inserted contribution wording into your active report.', 3200);
    } catch (err) {
      if (!mountedRef.current || activeSessionIdRef.current !== targetSessionId) return;
      // Fallback to direct markdown insertion if session isn't persisted on server yet
      if (onInsertMarkdown) {
        onInsertMarkdown(
          `\n\n## Contribution & Novelty Positioning\n\n${targetReport.suggestedContributionWording}\n`,
        );
        setInsertedWording(true);
        onShowToast?.('Inserted contribution wording into draft.', 2800);
      } else {
        onShowToast?.(
          err instanceof Error ? err.message : 'Unable to insert contribution wording.',
          3200,
        );
      }
    } finally {
      if (mountedRef.current) {
        setInsertingWording(false);
      }
    }
  };

  const activeStageIdx = getStageIndex(progress?.stage ?? null);

  return (
    <aside
      data-testid="novelty-grid-panel"
      aria-label="Novelty and Overlap Grid"
      className={`absolute inset-y-0 right-0 ${
        expandedWidth ? 'w-[min(960px,100%)]' : 'w-[min(740px,100%)]'
      } max-w-full min-w-0 h-full border-l border-hairline bg-surface shadow-[var(--shadow-popover)] flex flex-col z-30 transition-[width] duration-150`}
    >
      {/* Top Bar */}
      <header className="h-11 px-3.5 border-b border-hairline bg-desk flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <TelescopeIcon className="size-4 text-accent shrink-0" aria-hidden="true" />
          <h2 className="text-[13px] font-semibold text-ink truncate">
            Has My Idea Already Been Done?
          </h2>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {savedAnalyses.length > 1 && (
            <select
              aria-label="Saved novelty analyses"
              data-testid="novelty-history-select"
              value={activeReport?.id ?? ''}
              onChange={(e) => handleSelectSavedAnalysis(e.target.value)}
              className="h-7 max-w-[190px] rounded-md border border-hairline bg-surface px-2 text-[11px] text-ink focus:outline-none focus:ring-2 focus:ring-accent"
            >
              {savedAnalyses.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.report.rawIdea.slice(0, 34)}
                  {item.report.rawIdea.length > 34 ? '…' : ''} ({formatRelativeTime(item.createdAt)})
                </option>
              ))}
            </select>
          )}

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setExpandedWidth((v) => !v)}
            aria-label={expandedWidth ? 'Compact panel width' : 'Expand panel width'}
            title={expandedWidth ? 'Compact width' : 'Expand width for matrix'}
            data-testid="novelty-expand-width-btn"
          >
            {expandedWidth ? (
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
            aria-label="Close Novelty Grid"
            data-testid="novelty-close-btn"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-4">
        {/* Idea Input Form */}
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-hairline bg-desk p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="novelty-idea-input"
              className="text-[12px] font-medium text-ink"
            >
              Planned research idea or hypothesis
            </label>
            <div className="flex items-center gap-2">
              {!rawIdea.trim() && (
                <button
                  type="button"
                  onClick={() => setRawIdea(EXAMPLE_RESEARCH_IDEA)}
                  data-testid="novelty-try-example-btn"
                  className="text-[11px] font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded px-1"
                >
                  Try example idea
                </button>
              )}
              {session.researchBrief &&
                session.researchBrief.trim() !== 'Direct manuscript workspace' &&
                session.researchBrief.trim() !== rawIdea.trim() && (
                  <button
                    type="button"
                    onClick={() => setRawIdea(session.researchBrief)}
                    className="text-[11px] text-ink-muted hover:text-ink transition-colors"
                  >
                    Use session brief
                  </button>
                )}
            </div>
          </div>

          <textarea
            id="novelty-idea-input"
            data-testid="novelty-idea-input"
            rows={3}
            value={rawIdea}
            onChange={(e) => setRawIdea(e.target.value)}
            disabled={running}
            placeholder="Paste your planned research question, population, method, setting, and target outcome…"
            className="w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-[12.5px] text-ink placeholder:text-ink-muted leading-relaxed resize-y min-h-[74px] max-h-[200px] focus:outline-none focus:border-accent focus:ring-2 focus:ring-inset focus:ring-accent/20 disabled:opacity-60"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-muted select-none cursor-pointer">
              <input
                type="checkbox"
                checked={offlineOnly}
                onChange={(e) => setOfflineOnly(e.target.checked)}
                disabled={running}
                data-testid="novelty-offline-only-checkbox"
                className="rounded border-hairline accent-accent"
              />
              <span>Local Library only</span>
            </label>

            <div className="flex items-center gap-2">
              {running ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={handleCancelRun}
                  data-testid="novelty-cancel-btn"
                  className="text-signal-error border-error-border hover:bg-error-tint"
                >
                  <Square className="size-3 fill-current" aria-hidden="true" />
                  <span>Cancel</span>
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="default"
                  size="xs"
                  disabled={rawIdea.trim().length < 10}
                  data-testid="novelty-analyze-btn"
                  className="whitespace-nowrap shrink-0"
                >
                  <TelescopeIcon className="size-3.5" aria-hidden="true" />
                  <span>{activeReport ? 'Re-check Novelty' : 'Check Novelty'}</span>
                </Button>
              )}
            </div>
          </div>

          {/* Live SSE Progress Strip */}
          {running && progress && (
            <div
              data-testid="novelty-sse-progress"
              aria-live="polite"
              className="pt-2 border-t border-hairline space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="inline-flex items-center gap-2 text-ink min-w-0">
                  <Spinner size="xs" />
                  <span className="truncate">{progress.message}</span>
                </span>
                <span className="font-mono text-[11px] text-ink-muted tabular-nums shrink-0">
                  {Math.round(progress.percent)}%
                </span>
              </div>

              <div className="h-1.5 w-full rounded-full bg-recessed overflow-hidden">
                <div
                  className="h-full bg-accent transition-[width] duration-200"
                  style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
                />
              </div>

              <div className="grid grid-cols-5 gap-1">
                {STAGE_ORDER.map((step, idx) => {
                  const done = activeStageIdx > idx;
                  const current = activeStageIdx === idx;
                  return (
                    <div
                      key={step.id}
                      className={`text-[10.5px] font-mono text-center py-0.5 rounded border ${
                        current
                          ? 'border-accent/40 bg-accent-tint text-accent font-semibold'
                          : done
                            ? 'border-done-border bg-done-tint text-signal-done'
                            : 'border-hairline bg-surface text-ink-muted'
                      }`}
                    >
                      {step.label}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Error Banner */}
          {runError && (
            <div
              role="alert"
              data-testid="novelty-error-banner"
              className="rounded-lg border border-error-border bg-error-tint px-3 py-2 flex items-start justify-between gap-2 text-[12px] text-signal-error"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="size-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                <span className="break-words">{runError}</span>
              </div>
              <button
                type="button"
                onClick={() => setRunError(null)}
                aria-label="Dismiss error"
                className="shrink-0 hover:opacity-75"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </form>

        {/* Decomposed Facet Strip (Editable to re-run) */}
        {facetDraft && (
          <section
            data-testid="novelty-facets-section"
            className="rounded-xl border border-hairline bg-desk p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                  Decomposed Idea Facets
                </h3>
                {activeReport?.meta?.fromCache && (
                  <span className="font-mono text-[10.5px] text-ink-muted">
                    · Cached ({activeReport.meta.cacheTier?.toUpperCase() ?? 'L1'})
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {editingFacets ? (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setFacetDraft(activeReport?.decomposedFacets ?? facetDraft);
                        setEditingFacets(false);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      disabled={running}
                      onClick={handleRerunWithEditedFacets}
                      data-testid="novelty-rerun-facets-btn"
                    >
                      <RefreshCw className="size-3" aria-hidden="true" />
                      <span>Re-run with Edited Facets</span>
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={running}
                    onClick={() => setEditingFacets(true)}
                    data-testid="novelty-edit-facets-btn"
                  >
                    <Edit3 className="size-3" aria-hidden="true" />
                    <span>Edit Facets</span>
                  </Button>
                )}
              </div>
            </div>

            {editingFacets ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {IDEA_FACETS.map((facet) => {
                  const meta = IDEA_FACET_META[facet];
                  return (
                    <div
                      key={facet}
                      className={facet === 'question' ? 'sm:col-span-2 space-y-1' : 'space-y-1'}
                    >
                      <label
                        htmlFor={`novelty-facet-input-${facet}`}
                        className="text-[11px] font-medium text-ink-muted block"
                      >
                        {meta.label}
                      </label>
                      <input
                        id={`novelty-facet-input-${facet}`}
                        data-testid={`novelty-facet-input-${facet}`}
                        type="text"
                        value={facetDraft[facet]}
                        onChange={(e) =>
                          setFacetDraft((prev) =>
                            prev ? { ...prev, [facet]: e.target.value } : prev,
                          )
                        }
                        placeholder={meta.placeholder}
                        className="w-full h-8 rounded-md border border-hairline bg-surface px-2.5 text-[12px] text-ink focus:outline-none focus:border-accent focus:ring-2 focus:ring-inset focus:ring-accent/20"
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {IDEA_FACETS.map((facet) => {
                  const meta = IDEA_FACET_META[facet];
                  return (
                    <button
                      key={facet}
                      type="button"
                      onClick={() => setEditingFacets(true)}
                      data-testid={`novelty-facet-chip-${facet}`}
                      title={`Click to edit ${meta.label}`}
                      className={`${
                        facet === 'question' ? 'sm:col-span-2' : ''
                      } text-left rounded-lg border border-hairline bg-surface px-2.5 py-1.5 hover:border-accent/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`}
                    >
                      <div className="text-[10px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                        {meta.shortLabel}
                      </div>
                      <div className="text-[12px] text-ink line-clamp-2 leading-snug mt-0.5">
                        {facetDraft[facet]}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Loading Skeleton while running first analysis */}
        {running && !activeReport && (
          <div
            data-testid="novelty-loading-skeleton"
            className="rounded-xl border border-hairline bg-desk overflow-hidden"
          >
            <div className="h-9 px-3 border-b border-hairline bg-recessed/50 flex items-center justify-between text-[11px] font-mono text-ink-muted">
              <span>Building overlap matrix…</span>
              <span>5 facets</span>
            </div>
            <div className="divide-y divide-hairline">
              {Array.from({ length: 5 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-[68px] px-3 flex items-center gap-2 animate-pulse"
                >
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-3/4 rounded bg-recessed" />
                    <div className="h-2.5 w-1/2 rounded bg-recessed/70" />
                  </div>
                  <div className="w-12 h-4 rounded bg-recessed" />
                  {IDEA_FACETS.map((f) => (
                    <div key={f} className="w-[62px] h-7 rounded bg-recessed" />
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Empty State (before first analysis) */}
        {!running && !activeReport && (
          <div
            data-testid="novelty-empty-state"
            className="rounded-xl border border-dashed border-hairline bg-desk/50 px-5 py-8 text-center space-y-3"
          >
            <div className="size-10 rounded-full bg-accent-tint text-accent flex items-center justify-center mx-auto">
              <TelescopeIcon className="size-5" aria-hidden="true" />
            </div>
            <div className="space-y-1 max-w-md mx-auto">
              <h3 className="text-[14px] font-semibold text-ink">
                Check overlap before investing months of work
              </h3>
              <p className="text-[12px] text-ink-muted leading-relaxed">
                Council splits your idea into Question, Population, Method, Setting, and Outcome,
                searches your local Library and scholarly citation graphs, and verifies every overlap
                cell against a verbatim source quote.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setRawIdea(EXAMPLE_RESEARCH_IDEA)}
              >
                Load Example Research Idea
              </Button>
            </div>
          </div>
        )}

        {/* Populated Virtualized Overlap Matrix Grid */}
        {activeReport && (
          <section className="space-y-2.5" data-testid="novelty-matrix-section">
            {/* Filter & Legend Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <div className="relative flex-1 min-w-[160px] max-w-[260px]">
                  <Search
                    className="size-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder="Filter papers by title, author, DOI…"
                    aria-label="Filter candidate papers"
                    data-testid="novelty-filter-input"
                    className="w-full h-7 pl-8 pr-2.5 rounded-md border border-hairline bg-desk text-[11.5px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent"
                  />
                </div>

                <div
                  role="group"
                  aria-label="Overlap filter"
                  className="inline-flex items-center rounded-md border border-hairline bg-desk p-0.5 text-[11px]"
                >
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'high', label: '≥50%' },
                      { id: 'has_same', label: 'Has Same' },
                      { id: 'vault', label: 'Library' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterMode(tab.id)}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        filterMode === tab.id
                          ? 'bg-surface text-ink font-medium shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <span className="font-mono text-[11px] text-ink-muted tabular-nums shrink-0">
                {filteredCandidates.length} of {activeReport.candidates.length} papers
              </span>
            </div>

            {/* Matrix Table Surface */}
            <div className="rounded-xl border border-hairline bg-desk overflow-hidden">
              {/* Sticky Column Header */}
              <div className="overflow-x-auto">
                <div className="min-w-[560px]">
                  <div
                    role="row"
                    className="grid grid-cols-[minmax(175px,1fr)_48px_repeat(5,62px)] items-center gap-1 px-2.5 py-2 border-b border-hairline bg-recessed/50 text-[10px] font-mono uppercase tracking-[0.04em] text-ink-muted"
                  >
                    <div>Closest Papers</div>
                    <div className="text-right">Overlap</div>
                    {IDEA_FACETS.map((facet) => (
                      <div key={facet} className="text-center">
                        {IDEA_FACET_META[facet].shortLabel}
                      </div>
                    ))}
                  </div>

                  {/* Virtualized Scroll Body */}
                  {filteredCandidates.length === 0 ? (
                    <div className="px-4 py-8 text-center text-[12px] text-ink-muted">
                      {activeReport.candidates.length === 0
                        ? 'No overlapping papers were retrieved in this search scope. Try broadening your idea wording or disabling Local Library only.'
                        : 'No candidate papers match the active filter.'}
                    </div>
                  ) : (
                    <div
                      ref={virtualRows.containerRef}
                      onScroll={virtualRows.onScroll}
                      data-testid="novelty-matrix-scroll"
                      className="max-h-[360px] overflow-y-auto divide-y divide-hairline"
                    >
                      {virtualRows.topSpacerHeight > 0 && (
                        <div
                          style={{ height: virtualRows.topSpacerHeight }}
                          aria-hidden="true"
                        />
                      )}

                      {visibleRows.map(({ paper }) => {
                        const overlapPct = Math.round(paper.overallOverlapScore * 100);
                        const firstAuthor = paper.authors[0] || 'Unknown';
                        const authorSummary =
                          paper.authors.length > 1 ? `${firstAuthor} et al.` : firstAuthor;

                        return (
                          <div
                            key={paper.paperId}
                            role="row"
                            data-testid={`novelty-row-${paper.paperId}`}
                            className="grid grid-cols-[minmax(175px,1fr)_48px_repeat(5,62px)] items-center gap-1 px-2.5 py-2 min-h-[68px] bg-surface hover:bg-desk/70 transition-colors"
                          >
                            {/* Paper identity */}
                            <div className="min-w-0 pr-1 space-y-0.5">
                              <div
                                title={paper.title}
                                className="text-[12px] font-medium text-ink line-clamp-2 leading-snug"
                              >
                                {paper.title}
                              </div>
                              <div className="flex items-center gap-1.5 text-[10.5px] text-ink-muted min-w-0">
                                <span className="truncate">{authorSummary}</span>
                                {paper.year && (
                                  <span className="font-mono tabular-nums shrink-0">
                                    · {paper.year}
                                  </span>
                                )}
                                {paper.vaultDocId && (
                                  <span className="shrink-0 font-mono text-[9.5px] px-1 py-0.25 rounded bg-accent-tint text-accent">
                                    PDF
                                  </span>
                                )}
                                {(paper.citationRelation === 'reference' ||
                                  paper.citationRelation === 'cited_by') && (
                                  <span className="shrink-0 font-mono text-[9.5px] px-1 py-0.25 rounded bg-recessed text-ink-muted">
                                    1-hop
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Overlap score */}
                            <div className="text-right font-mono text-[12px] font-semibold tabular-nums text-ink">
                              {overlapPct}%
                            </div>

                            {/* Five Facet Status Cells */}
                            {IDEA_FACETS.map((facet) => {
                              const cell = paper.cells[facet];
                              const styles = getOverlapStatusStyles(cell.status);
                              const meta = OVERLAP_STATUS_META[cell.status];
                              const isSelected =
                                selectedCell?.paperId === paper.paperId &&
                                selectedCell?.facet === facet;

                              return (
                                <button
                                  key={facet}
                                  type="button"
                                  data-testid={`novelty-cell-${paper.paperId}-${facet}`}
                                  aria-pressed={isSelected}
                                  aria-label={`${paper.title}, ${IDEA_FACET_META[facet].label}: ${meta.label}`}
                                  onClick={() =>
                                    setSelectedCell((prev) =>
                                      prev?.paperId === paper.paperId && prev.facet === facet
                                        ? null
                                        : { paperId: paper.paperId, facet },
                                    )
                                  }
                                  className={`h-7 px-1.5 rounded-md border text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                                    styles.cell
                                  } ${isSelected ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''}`}
                                >
                                  <span
                                    className={`size-1.5 rounded-full shrink-0 ${styles.dot}`}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{meta.shortLabel}</span>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}

                      {virtualRows.bottomSpacerHeight > 0 && (
                        <div
                          style={{ height: virtualRows.bottomSpacerHeight }}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Anchored Cell Evidence Inspector Popover */}
              {inspectedSelection && (
                <NoveltyCellPopover
                  sessionId={session.id}
                  paper={inspectedSelection.paper}
                  facet={inspectedSelection.facet}
                  cell={inspectedSelection.cell}
                  onClose={() => setSelectedCell(null)}
                  onOpenLibraryPassage={onOpenLibraryPassage}
                  onShowToast={onShowToast}
                />
              )}
            </div>
          </section>
        )}

        {/* Bottom Editorial Card: "What Is Still Yours" */}
        {activeReport && (
          <section
            data-testid="novelty-residual-card"
            className="rounded-xl border border-hairline bg-paper p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-accent">
                  Residual Novelty Synthesis
                </div>
                <h3 className="font-editorial text-[16px] font-medium text-ink">
                  What Is Still Yours
                </h3>
              </div>
              <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                {zeroSameFacetCount} of {IDEA_FACETS.length} facets with zero exact matches
              </span>
            </div>

            {activeReport.residualNoveltyBullets.length > 0 && (
              <ul className="space-y-1.5 pl-4 list-disc text-[12.5px] text-ink leading-relaxed">
                {activeReport.residualNoveltyBullets.map((bullet, idx) => (
                  <li key={idx}>{bullet}</li>
                ))}
              </ul>
            )}

            <div className="rounded-lg border border-hairline bg-surface p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                  Suggested Contribution Wording
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void handleCopyWording()}
                    data-testid="novelty-copy-wording-btn"
                  >
                    {copiedWording ? (
                      <Check className="size-3 text-signal-done" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3" aria-hidden="true" />
                    )}
                    <span>{copiedWording ? 'Copied' : 'Copy Wording'}</span>
                  </Button>

                  <Button
                    type="button"
                    variant="default"
                    size="xs"
                    disabled={insertingWording}
                    onClick={() => void handleInsertWording()}
                    data-testid="novelty-insert-wording-btn"
                  >
                    {insertingWording ? (
                      <Spinner size="xs" />
                    ) : insertedWording ? (
                      <Check className="size-3" aria-hidden="true" />
                    ) : (
                      <FilePlus2 className="size-3" aria-hidden="true" />
                    )}
                    <span>{insertedWording ? 'Inserted in Report' : 'Insert into Report'}</span>
                  </Button>
                </div>
              </div>

              <p
                data-testid="novelty-suggested-wording"
                className="font-editorial text-[13.5px] text-ink leading-relaxed"
              >
                {activeReport.suggestedContributionWording}
              </p>
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
