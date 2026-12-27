import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Download,
  FilePlus2,
  Filter,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  Table2,
  X,
} from 'lucide-react';
import { FileDiffIcon, MathFunctionIcon, SealCheckIcon } from './icons';
import { requestOpenStudioFeature } from './studio/featurePanelRegistry';
import type {
  CouncilSession,
  EpistemicTier,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  PrismaCounts,
  PrismaDecision,
  PrismaScreeningRecord,
  PrismaScreeningState,
} from '../council/types';
import { buildCitationStatusMaps } from '../council/citationStatus';
import { buildFallbackExtractionMatrix } from '../council/scholarlyExport';
import { councilClient } from '../council/client';
import { useSafeTimeout } from '../hooks/useSafeTimeout';
import { downloadFromUrl } from '../council/downloadHelper';
import { COUNCIL_MOTION } from '../design/motion';
import type { LibraryPassageFocus } from './KnowledgeVaultView';
import { Button, Input, OptionSelect, Spinner } from './ui';
import { ExtractionQueueBar } from './matrix/ExtractionQueueBar';
import { Prisma2020Panel } from './matrix/Prisma2020Panel';
import { RiskOfBiasPanel } from './matrix/RiskOfBiasPanel';
import { VirtualizedMatrixGrid } from './matrix/VirtualizedMatrixGrid';
import {
  cancelExtractionJob,
  createExtractionJob,
  getExtractionJob,
  getPrisma2020Counts,
  getPrismaConflicts,
  listExtractionJobs,
  pauseExtractionJob,
  rankActiveLearningCandidates,
  resumeExtractionJob,
  retryFailedExtractionCells,
  runPrismaDeduplicate,
  updatePrismaStageDecision,
} from './matrix/matrixApi';
import { useMatrixKeyboardTriage, type TriageDecisionKey } from './matrix/matrixKeyboard';
import {
  CONFIDENCE_RANK,
  type ActiveLearningCandidate,
  type ActiveLearningRankingResult,
  type EditingCellState,
  type ExtractionCellWithStatus,
  type ExtractionJobStatus,
  type MatrixRowEntry,
  type MatrixSubMode,
  type Prisma2020Counts,
  type PrismaConflictReport,
  type PrismaDeduplicationResult,
  type PrismaExclusionReasonCode,
  type PrismaStage,
} from './matrix/matrixTypes';

interface ExtractionMatrixPanelProps {
  session: CouncilSession;
  onInspectEvidence: (evidenceId: string) => void;
  onOpenOverview?: () => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onInsertTableIntoManuscript?: (markdownTable: string) => void;
  onSessionUpdated?: (session: CouncilSession) => void;
}

const MATRIX_NUMERIC_COLLATOR = new Intl.Collator(undefined, { numeric: true });
const MATRIX_TITLE_COLLATOR = new Intl.Collator();

export function sortMatrixRows(
  rows: ReadonlyArray<MatrixRowEntry>,
  sortBy: { key: string; dir: 'asc' | 'desc' },
): MatrixRowEntry[] {
  const dir = sortBy.dir === 'asc' ? 1 : -1;
  const copy = rows.slice();
  if (sortBy.key === '__source') {
    copy.sort((a, b) => MATRIX_TITLE_COLLATOR.compare(a.evidence.title, b.evidence.title) * dir);
    return copy;
  }
  const colKey = sortBy.key;
  copy.sort((a, b) => {
    const cellA = a.row.cells[colKey];
    const cellB = b.row.cells[colKey];
    const valA = cellA?.value ?? '';
    const valB = cellB?.value ?? '';
    const cmp = MATRIX_NUMERIC_COLLATOR.compare(valA, valB);
    if (cmp !== 0) return cmp * dir;
    return (
      (CONFIDENCE_RANK[cellA?.confidence ?? 'not_reported'] -
        CONFIDENCE_RANK[cellB?.confidence ?? 'not_reported']) *
      dir
    );
  });
  return copy;
}

function sanitizeCellForMarkdown(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—';
}

function buildMatrixMarkdownTable(
  matrix: EvidenceExtractionMatrix,
  rows: MatrixRowEntry[],
): string {
  const headers = ['Source', ...matrix.columns.map((c) => sanitizeCellForMarkdown(c.label))];
  const divider = headers.map(() => '---');
  const lines = [`| ${headers.join(' | ')} |`, `| ${divider.join(' | ')} |`];
  for (const { row, evidence } of rows) {
    const sourceCell = `${sanitizeCellForMarkdown(evidence.title)} [${evidence.id}]`;
    const cells = matrix.columns.map((col) => {
      const cell = row.cells[col.id] as ExtractionCellWithStatus | undefined;
      if (cell?.status === 'extraction_failed') {
        return 'Extraction failed';
      }
      return sanitizeCellForMarkdown(cell?.value ?? 'Not reported');
    });
    lines.push(`| ${[sourceCell, ...cells].join(' | ')} |`);
  }
  return `\n\n### Evidence Extraction Matrix\n\n${lines.join('\n')}\n\n`;
}

function computePrismaCounts(
  evidenceCount: number,
  records: PrismaScreeningRecord[],
): PrismaCounts {
  let included = 0;
  let excluded = 0;
  let maybe = 0;
  let unscreened = 0;
  const seen = new Set<string>();
  for (const r of records) {
    seen.add(r.evidenceId);
    if (r.decision === 'include') included++;
    else if (r.decision === 'exclude') excluded++;
    else if (r.decision === 'maybe') maybe++;
    else unscreened++;
  }
  const missing = Math.max(0, evidenceCount - seen.size);
  unscreened += missing;
  const screened = included + excluded + maybe;
  return {
    identified: evidenceCount,
    deduplicated: evidenceCount,
    screened,
    excluded,
    maybe,
    included,
    unscreened,
  };
}

export const ExtractionMatrixPanel = memo(function ExtractionMatrixPanel({
  session,
  onInspectEvidence,
  onOpenOverview,
  onOpenLibraryPassage,
  onInsertTableIntoManuscript,
  onSessionUpdated,
}: ExtractionMatrixPanelProps) {
  const [subMode, setSubMode] = useState<MatrixSubMode>('matrix');
  const [localMatrix, setLocalMatrix] = useState<EvidenceExtractionMatrix | null>(
    session.extractionMatrix ?? null,
  );
  const [localPrisma, setLocalPrisma] = useState<PrismaScreeningState | null>(
    session.prismaScreening ?? null,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [confidenceFilter, setConfidenceFilter] = useState<
    'all' | ExtractionMatrixCell['confidence']
  >('all');
  const [tierFilter, setTierFilter] = useState<'all' | EpistemicTier>('all');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);

  const [showAddColumn, setShowAddColumn] = useState(false);
  const [columnLabel, setColumnLabel] = useState('');
  const [columnDescription, setColumnDescription] = useState('');
  const [addingColumn, setAddingColumn] = useState(false);
  const [extractingAll, setExtractingAll] = useState(false);
  const [reextractingKey, setReextractingKey] = useState<string | null>(null);
  const [editingCell, setEditingCell] = useState<EditingCellState | null>(null);
  const [savingCell, setSavingCell] = useState(false);
  const [insertedToast, setInsertedToast] = useState(false);
  const { setSafeTimeout } = useSafeTimeout();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [expandedCells, setExpandedCells] = useState<Record<string, boolean>>({});
  const [activeRowIndex, setActiveRowIndex] = useState(0);

  const [activeJob, setActiveJob] = useState<ExtractionJobStatus | null>(null);
  const [queueBusy, setQueueBusy] = useState<'start' | 'pause' | 'resume' | 'cancel' | 'retry' | null>(
    null,
  );

  const [inclusionCriteria, setInclusionCriteria] = useState(
    session.prismaScreening?.inclusionCriteria ??
      'Peer-reviewed empirical studies, primary regulatory filings, or quantitative benchmarks published within scope.',
  );
  const [exclusionCriteria, setExclusionCriteria] = useState(
    session.prismaScreening?.exclusionCriteria ??
      'Unverified social media posts, opinion blogs without primary data, duplicate press releases, or out-of-scope geographies.',
  );
  const [screeningBusy, setScreeningBusy] = useState(false);
  const [dedupBusy, setDedupBusy] = useState(false);
  const [rankingBusy, setRankingBusy] = useState(false);
  const [snowballBusy, setSnowballBusy] = useState(false);
  const [prismaStage, setPrismaStage] = useState<PrismaStage>('title_abstract');
  const [prisma2020Counts, setPrisma2020Counts] = useState<Prisma2020Counts | null>(null);
  const [deduplication, setDeduplication] = useState<PrismaDeduplicationResult | null>(null);
  const [conflictReport, setConflictReport] = useState<PrismaConflictReport | null>(null);
  const [activeLearning, setActiveLearning] = useState<ActiveLearningRankingResult | null>(null);
  const [sortByActiveLearning, setSortByActiveLearning] = useState(false);
  const activeSessionIdRef = useRef(session.id);
  activeSessionIdRef.current = session.id;

  useEffect(() => {
    setLocalMatrix(session.extractionMatrix ?? null);
  }, [session.id, session.extractionMatrix]);

  useEffect(() => {
    setLocalPrisma(session.prismaScreening ?? null);
    setInclusionCriteria(
      session.prismaScreening?.inclusionCriteria ??
        'Peer-reviewed empirical studies, primary regulatory filings, or quantitative benchmarks published within scope.',
    );
    setExclusionCriteria(
      session.prismaScreening?.exclusionCriteria ??
        'Unverified social media posts, opinion blogs without primary data, duplicate press releases, or out-of-scope geographies.',
    );
  }, [session.id, session.prismaScreening]);

  useEffect(() => {
    setSearchQuery('');
    setConfidenceFilter('all');
    setTierFilter('all');
    setFlaggedOnly(false);
    setSortBy(null);
    setShowAddColumn(false);
    setColumnLabel('');
    setColumnDescription('');
    setEditingCell(null);
    setErrorMessage(null);
    setExpandedCells({});
    setActiveRowIndex(0);
    setActiveJob(null);
    setPrisma2020Counts(null);
    setDeduplication(null);
    setConflictReport(null);
    setActiveLearning(null);
    setExtractingAll(false);
    setAddingColumn(false);
    setSavingCell(false);
    setReextractingKey(null);
    setQueueBusy(null);
    setSnowballBusy(false);
    setScreeningBusy(false);
    setDedupBusy(false);
    setRankingBusy(false);
  }, [session.id]);

  useEffect(() => {
    if (session.evidence.length === 0) return;
    let cancelled = false;
    listExtractionJobs(session.id)
      .then((res) => {
        if (cancelled || !res.jobs?.length) return;
        setActiveJob(res.jobs[0]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session.id, session.evidence.length]);

  const activeJobId = activeJob?.id;
  const activeJobStatus = activeJob?.status;

  useEffect(() => {
    if (!activeJobId || (activeJobStatus !== 'running' && activeJobStatus !== 'queued')) {
      return;
    }
    let cancelled = false;
    const timer = window.setInterval(() => {
      getExtractionJob(session.id, activeJobId)
        .then((res) => {
          if (cancelled) return;
          setActiveJob(res.job);
          if (res.matrix) {
            setLocalMatrix(res.matrix);
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeJobId, activeJobStatus, session.id]);

  useEffect(() => {
    if (subMode !== 'prisma' || session.evidence.length === 0) return;
    let cancelled = false;
    getPrisma2020Counts(session.id)
      .then((res) => {
        if (cancelled) return;
        setPrisma2020Counts(res.counts);
        setDeduplication(res.deduplication);
      })
      .catch(() => {});
    getPrismaConflicts(session.id, { stage: prismaStage })
      .then((res) => {
        if (cancelled) return;
        setConflictReport(res.conflicts);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [subMode, prismaStage, session.id, session.evidence.length]);

  const activeMatrix = useMemo<EvidenceExtractionMatrix>(() => {
    if (localMatrix && localMatrix.columns.length > 0 && localMatrix.rows.length > 0) {
      return localMatrix;
    }
    return buildFallbackExtractionMatrix(session.evidence);
  }, [localMatrix, session.evidence]);

  const { evidenceMap, citationMap, verdictMap } = useMemo(() => {
    const evMap = new Map<string, EvidenceRecord>();
    for (const ev of session.evidence) evMap.set(ev.id, ev);
    const { citationMap: citMap, verdictMap: vMap } = buildCitationStatusMaps(session.citations);
    return { evidenceMap: evMap, citationMap: citMap, verdictMap: vMap };
  }, [session.evidence, session.citations]);

  const prismaRecordMap = useMemo(() => {
    const map = new Map<string, PrismaScreeningRecord>();
    for (const rec of localPrisma?.records ?? []) {
      map.set(rec.evidenceId, rec);
    }
    return map;
  }, [localPrisma]);

  const decisionMap = useMemo(() => {
    const map = new Map<string, PrismaDecision>();
    for (const rec of localPrisma?.records ?? []) {
      map.set(rec.evidenceId, rec.decision);
    }
    return map;
  }, [localPrisma]);

  const priorityMap = useMemo(() => {
    const map = new Map<string, ActiveLearningCandidate>();
    for (const item of activeLearning?.rankedCandidates ?? []) {
      map.set(item.evidenceId, item);
    }
    return map;
  }, [activeLearning]);

  const failedCellCount = useMemo(() => {
    let failed = 0;
    for (const row of activeMatrix.rows) {
      for (const col of activeMatrix.columns) {
        const cell = row.cells[col.id] as ExtractionCellWithStatus | undefined;
        if (cell?.status === 'extraction_failed') failed++;
      }
    }
    return failed;
  }, [activeMatrix]);

  const filteredRows = useMemo<MatrixRowEntry[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    let joined = activeMatrix.rows
      .map((row) => ({
        row,
        evidence: evidenceMap.get(row.evidenceId),
      }))
      .filter((entry): entry is MatrixRowEntry => Boolean(entry.evidence));

    if (tierFilter !== 'all') {
      joined = joined.filter(({ evidence }) => evidence.epistemicTier === tierFilter);
    }

    if (flaggedOnly) {
      joined = joined.filter(({ evidence }) => {
        const verdict = verdictMap.get(evidence.id);
        return (
          verdict === 'contradicted' ||
          verdict === 'unsupported' ||
          verdict === 'partially_supported' ||
          Boolean(evidence.isRetracted) ||
          Boolean(evidence.tierBlocked) ||
          (evidence.citationStance?.contrasting ?? 0) > 0
        );
      });
    }

    if (confidenceFilter !== 'all') {
      joined = joined.filter(({ row }) =>
        activeMatrix.columns.some((col) => row.cells[col.id]?.confidence === confidenceFilter),
      );
    }

    if (q) {
      joined = joined.filter(({ row, evidence }) => {
        if (evidence.title.toLowerCase().includes(q)) return true;
        if (evidence.id.toLowerCase().includes(q)) return true;
        if (evidence.doi?.toLowerCase().includes(q)) return true;
        if (evidence.venue?.toLowerCase().includes(q)) return true;
        if (evidence.authors?.some((a) => a.toLowerCase().includes(q))) return true;
        return activeMatrix.columns.some((col) => {
          const cell = row.cells[col.id];
          if (!cell) return false;
          return (
            cell.value.toLowerCase().includes(q) ||
            (cell.quote?.toLowerCase().includes(q) ?? false)
          );
        });
      });
    }

    if (sortBy) {
      joined = sortMatrixRows(joined, sortBy);
    } else if (sortByActiveLearning && priorityMap.size > 0) {
      joined = [...joined].sort((a, b) => {
        const pa = priorityMap.get(a.evidence.id);
        const pb = priorityMap.get(b.evidence.id);
        if (pa && pb) return pa.rank - pb.rank;
        if (pa) return -1;
        if (pb) return 1;
        return 0;
      });
    }

    return joined;
  }, [
    activeMatrix,
    evidenceMap,
    verdictMap,
    searchQuery,
    tierFilter,
    flaggedOnly,
    confidenceFilter,
    sortBy,
    sortByActiveLearning,
    priorityMap,
  ]);

  const prismaCounts = useMemo(
    () =>
      localPrisma?.counts ??
      computePrismaCounts(session.evidence.length, localPrisma?.records ?? []),
    [localPrisma, session.evidence.length],
  );

  const handlePrismaOverride = useCallback(
    async (
      evidenceId: string,
      decision: PrismaDecision,
      reason?: string,
      stage: PrismaStage = prismaStage,
      exclusionReasonCode?: PrismaExclusionReasonCode,
    ) => {
      const targetSessionId = session.id;
      setErrorMessage(null);
      try {
        const [legacyRes, stageRes] = await Promise.allSettled([
          councilClient.updatePrismaDecision(targetSessionId, {
            evidenceId,
            decision,
            reason,
          }),
          updatePrismaStageDecision(targetSessionId, {
            evidenceId,
            stage,
            decision,
            exclusionReasonCode,
            reason,
          }),
        ]);
        if (activeSessionIdRef.current !== targetSessionId) return;
        if (legacyRes.status === 'fulfilled') {
          const val = legacyRes.value;
          if (val.prismaScreening) {
            setLocalPrisma(val.prismaScreening);
            onSessionUpdated?.(
              val.session ?? {
                ...session,
                prismaScreening: val.prismaScreening,
                ...(val.streamSeq !== undefined ? { streamSeq: val.streamSeq } : {}),
              },
            );
          } else {
            const nextRecord: PrismaScreeningRecord = val.record ?? {
              evidenceId,
              decision,
              reason: reason ?? '',
              humanOverride: true,
              updatedAt: val.updatedAt ?? new Date().toISOString(),
            };
            let computedNext: PrismaScreeningState | null = null;
            setLocalPrisma((prev) => {
              const baseRecords = prev?.records ?? session.prismaScreening?.records ?? [];
              const exists = baseRecords.some((r) => r.evidenceId === evidenceId);
              const nextRecords = exists
                ? baseRecords.map((r) => (r.evidenceId === evidenceId ? nextRecord : r))
                : [...baseRecords, nextRecord];
              computedNext = {
                inclusionCriteria:
                  val.inclusionCriteria ??
                  prev?.inclusionCriteria ??
                  session.prismaScreening?.inclusionCriteria ??
                  inclusionCriteria,
                exclusionCriteria:
                  val.exclusionCriteria ??
                  prev?.exclusionCriteria ??
                  session.prismaScreening?.exclusionCriteria ??
                  exclusionCriteria,
                updatedAt: val.updatedAt ?? new Date().toISOString(),
                counts: val.counts ?? computePrismaCounts(session.evidence.length, nextRecords),
                records: nextRecords,
              };
              return computedNext;
            });
            if (val.session || computedNext) {
              onSessionUpdated?.(
                val.session ?? {
                  ...session,
                  prismaScreening: computedNext!,
                  ...(val.streamSeq !== undefined ? { streamSeq: val.streamSeq } : {}),
                },
              );
            }
          }
        }
        if (stageRes.status === 'fulfilled') {
          setPrisma2020Counts(stageRes.value.counts);
          setConflictReport(stageRes.value.conflicts);
        }
        if (legacyRes.status === 'rejected' && stageRes.status === 'rejected') {
          throw legacyRes.reason;
        }
      } catch (err) {
        if (activeSessionIdRef.current === targetSessionId) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to update screening decision.',
          );
        }
      }
    },
    [exclusionCriteria, inclusionCriteria, onSessionUpdated, prismaStage, session],
  );

  const handleRunSnowball = useCallback(
    async (direction: 'backward' | 'forward' | 'both') => {
      const targetSessionId = session.id;
      setSnowballBusy(true);
      setErrorMessage(null);
      try {
        const res = await councilClient.snowballCitationGraph(targetSessionId, {
          direction,
          limit: 25,
        });
        if (activeSessionIdRef.current !== targetSessionId) return;
        if (res.session) {
          onSessionUpdated?.(res.session);
          if (res.session.prismaScreening) {
            setLocalPrisma(res.session.prismaScreening);
          }
        }
        const refreshed = await getPrisma2020Counts(targetSessionId).catch(() => null);
        if (activeSessionIdRef.current !== targetSessionId) return;
        if (refreshed) {
          setPrisma2020Counts(refreshed.counts);
          setDeduplication(refreshed.deduplication);
        }
      } catch (err) {
        if (activeSessionIdRef.current === targetSessionId) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to snowball citations into PRISMA queue.',
          );
        }
      } finally {
        if (activeSessionIdRef.current === targetSessionId) {
          setSnowballBusy(false);
        }
      }
    },
    [onSessionUpdated, session.id],
  );

  const keyboardRowIds = useMemo(() => {
    if (subMode === 'matrix') {
      return filteredRows.map((entry) => entry.evidence.id);
    }
    if (subMode === 'prisma') {
      if (sortByActiveLearning && priorityMap.size > 0) {
        return [...session.evidence]
          .sort((a, b) => {
            const pa = priorityMap.get(a.id);
            const pb = priorityMap.get(b.id);
            if (pa && pb) return pa.rank - pb.rank;
            if (pa) return -1;
            if (pb) return 1;
            return 0;
          })
          .map((ev) => ev.id);
      }
      return session.evidence.map((ev) => ev.id);
    }
    return [];
  }, [filteredRows, priorityMap, session.evidence, sortByActiveLearning, subMode]);

  const handleKeyboardTriage = useCallback(
    (evidenceId: string, decision: TriageDecisionKey) => {
      void handlePrismaOverride(evidenceId, decision);
    },
    [handlePrismaOverride],
  );

  useMatrixKeyboardTriage({
    enabled: (subMode === 'matrix' || subMode === 'prisma') && !editingCell && !showAddColumn,
    rowIds: keyboardRowIds,
    activeIndex: activeRowIndex,
    autoAdvance: true,
    onActiveIndexChange: setActiveRowIndex,
    onTriageDecision: handleKeyboardTriage,
  });

  const toggleSort = useCallback((key: string) => {
    setSortBy((prev) => {
      if (!prev || prev.key !== key) return { key, dir: 'asc' };
      if (prev.dir === 'asc') return { key, dir: 'desc' };
      return null;
    });
  }, []);

  const toggleQuote = useCallback((cellKey: string) => {
    setExpandedCells((prev) => ({ ...prev, [cellKey]: !prev[cellKey] }));
  }, []);

  const handleOpenCellSource = useCallback(
    (evidence: EvidenceRecord, cell: ExtractionMatrixCell) => {
      if (evidence.vaultDocId && onOpenLibraryPassage) {
        onOpenLibraryPassage({
          docId: evidence.vaultDocId,
          page: cell.sourcePage ?? evidence.vaultPageNumber ?? 1,
          bboxes: cell.sourceBbox ? [cell.sourceBbox] : evidence.vaultBboxes,
          text: cell.quote || evidence.rawSnippet || undefined,
          title: evidence.title,
        });
        return;
      }
      onInspectEvidence(evidence.id);
    },
    [onInspectEvidence, onOpenLibraryPassage],
  );

  const handleStartQueue = useCallback(async () => {
    if (queueBusy || session.evidence.length === 0) return;
    const targetSessionId = session.id;
    setQueueBusy('start');
    setErrorMessage(null);
    try {
      const res = await createExtractionJob(targetSessionId, {
        columns: activeMatrix.columns,
        autoStart: true,
      });
      if (activeSessionIdRef.current !== targetSessionId) return;
      setActiveJob(res.job);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to start extraction queue.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setQueueBusy(null);
      }
    }
  }, [activeMatrix.columns, queueBusy, session.evidence.length, session.id]);

  const handlePauseQueue = useCallback(async () => {
    if (!activeJob || queueBusy) return;
    const targetSessionId = session.id;
    setQueueBusy('pause');
    try {
      const res = await pauseExtractionJob(targetSessionId, activeJob.id);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setActiveJob(res.job);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to pause queue.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setQueueBusy(null);
      }
    }
  }, [activeJob, queueBusy, session.id]);

  const handleResumeQueue = useCallback(async () => {
    if (!activeJob || queueBusy) return;
    const targetSessionId = session.id;
    setQueueBusy('resume');
    try {
      const res = await resumeExtractionJob(targetSessionId, activeJob.id);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setActiveJob(res.job);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to resume queue.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setQueueBusy(null);
      }
    }
  }, [activeJob, queueBusy, session.id]);

  const handleCancelQueue = useCallback(async () => {
    if (!activeJob || queueBusy) return;
    const targetSessionId = session.id;
    setQueueBusy('cancel');
    try {
      const res = await cancelExtractionJob(targetSessionId, activeJob.id);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setActiveJob(res.job);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to cancel queue.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setQueueBusy(null);
      }
    }
  }, [activeJob, queueBusy, session.id]);

  const handleRetryAllFailed = useCallback(async () => {
    if (queueBusy) return;
    const targetSessionId = session.id;
    setQueueBusy('retry');
    setErrorMessage(null);
    try {
      if (activeJob) {
        const res = await retryFailedExtractionCells(targetSessionId, activeJob.id);
        if (activeSessionIdRef.current !== targetSessionId) return;
        setActiveJob(res.job);
      } else {
        const res = await councilClient.extractMatrix(targetSessionId);
        if (activeSessionIdRef.current !== targetSessionId) return;
        setLocalMatrix(res.matrix);
        onSessionUpdated?.(res.session);
      }
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to retry failed cells.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setQueueBusy(null);
      }
    }
  }, [activeJob, onSessionUpdated, queueBusy, session.id]);

  const handleExtractAll = useCallback(async () => {
    if (extractingAll || session.evidence.length === 0) return;
    const targetSessionId = session.id;
    setExtractingAll(true);
    setErrorMessage(null);
    try {
      if (session.evidence.length >= 25) {
        const jobRes = await createExtractionJob(targetSessionId, {
          columns: activeMatrix.columns,
          autoStart: true,
        });
        if (activeSessionIdRef.current !== targetSessionId) return;
        setActiveJob(jobRes.job);
      } else {
        const res = await councilClient.extractMatrix(targetSessionId);
        if (activeSessionIdRef.current !== targetSessionId) return;
        setLocalMatrix(res.matrix);
        onSessionUpdated?.(res.session);
      }
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to extract evidence matrix.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setExtractingAll(false);
      }
    }
  }, [activeMatrix.columns, extractingAll, onSessionUpdated, session.evidence.length, session.id]);

  const handleAddColumn = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedLabel = columnLabel.trim();
    if (!trimmedLabel) {
      setErrorMessage(
        'Enter a column name to extract across sources (for example, "Sample Size" or "2030 Target").',
      );
      return;
    }
    if (addingColumn) return;
    const targetSessionId = session.id;
    setAddingColumn(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.addMatrixColumn(targetSessionId, {
        label: trimmedLabel,
        description: columnDescription.trim() || undefined,
      });
      if (activeSessionIdRef.current !== targetSessionId) return;
      setLocalMatrix(res.matrix);
      onSessionUpdated?.(res.session);
      setColumnLabel('');
      setColumnDescription('');
      setShowAddColumn(false);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to extract custom column.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setAddingColumn(false);
      }
    }
  };

  const handleDeleteColumn = useCallback(
    async (columnId: string) => {
      const targetSessionId = session.id;
      setErrorMessage(null);
      try {
        const res = await councilClient.deleteMatrixColumn(targetSessionId, columnId);
        if (activeSessionIdRef.current !== targetSessionId) return;
        const nextMatrix: EvidenceExtractionMatrix = res.matrix ?? {
          ...activeMatrix,
          generatedAt: res.generatedAt ?? activeMatrix.generatedAt,
          columns: res.columns ?? activeMatrix.columns.filter((c) => c.id !== columnId),
          rows: activeMatrix.rows.map((row) => {
            if (!(columnId in row.cells)) return row;
            const nextCells = { ...row.cells };
            delete nextCells[columnId];
            return { ...row, cells: nextCells };
          }),
        };
        setLocalMatrix(nextMatrix);
        onSessionUpdated?.(
          res.session ?? {
            ...session,
            extractionMatrix: nextMatrix,
            ...(res.streamSeq !== undefined ? { streamSeq: res.streamSeq } : {}),
          },
        );
      } catch (err) {
        if (activeSessionIdRef.current === targetSessionId) {
          setErrorMessage(err instanceof Error ? err.message : 'Unable to delete column.');
        }
      }
    },
    [activeMatrix, onSessionUpdated, session],
  );

  const handleMoveColumn = useCallback(
    async (columnId: string, delta: -1 | 1) => {
      const ids = activeMatrix.columns.map((c) => c.id);
      const idx = ids.indexOf(columnId);
      const nextIdx = idx + delta;
      if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
      const reordered = [...ids];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(nextIdx, 0, moved);
      const targetSessionId = session.id;
      setErrorMessage(null);
      try {
        const res = await councilClient.reorderMatrixColumns(targetSessionId, reordered);
        if (activeSessionIdRef.current !== targetSessionId) return;
        const colById = new Map(activeMatrix.columns.map((c) => [c.id, c]));
        const fallbackCols = reordered
          .map((id) => colById.get(id))
          .filter((c): c is NonNullable<typeof c> => Boolean(c));
        const nextMatrix: EvidenceExtractionMatrix = res.matrix ?? {
          ...activeMatrix,
          generatedAt: res.generatedAt ?? activeMatrix.generatedAt,
          columns: res.columns ?? fallbackCols,
        };
        setLocalMatrix(nextMatrix);
        onSessionUpdated?.(
          res.session ?? {
            ...session,
            extractionMatrix: nextMatrix,
            ...(res.streamSeq !== undefined ? { streamSeq: res.streamSeq } : {}),
          },
        );
      } catch (err) {
        if (activeSessionIdRef.current === targetSessionId) {
          setErrorMessage(err instanceof Error ? err.message : 'Unable to reorder columns.');
        }
      }
    },
    [activeMatrix, onSessionUpdated, session],
  );

  const handleSaveCellEdit = useCallback(async () => {
    if (!editingCell || savingCell) return;
    const targetSessionId = session.id;
    setSavingCell(true);
    setErrorMessage(null);
    try {
      const cleanedValue = editingCell.value.trim() || 'Not reported';
      const res = await councilClient.updateMatrixCell(targetSessionId, {
        evidenceId: editingCell.evidenceId,
        columnId: editingCell.columnId,
        value: cleanedValue,
        confidence: editingCell.confidence,
        humanVerified: true,
      });
      if (activeSessionIdRef.current !== targetSessionId) return;
      const nextMatrix: EvidenceExtractionMatrix =
        res.matrix ??
        (() => {
          const nextCell: ExtractionMatrixCell = res.cell ?? {
            value: cleanedValue,
            confidence: editingCell.confidence,
            humanVerified: true,
          };
          let found = false;
          const nextRows = activeMatrix.rows.map((row) => {
            if (row.evidenceId !== editingCell.evidenceId) return row;
            found = true;
            return {
              ...row,
              cells: {
                ...row.cells,
                [editingCell.columnId]: nextCell,
              },
            };
          });
          if (!found) {
            nextRows.push({
              evidenceId: editingCell.evidenceId,
              cells: { [editingCell.columnId]: nextCell },
            });
          }
          return {
            ...activeMatrix,
            generatedAt: res.generatedAt ?? activeMatrix.generatedAt,
            rows: nextRows,
          };
        })();
      setLocalMatrix(nextMatrix);
      onSessionUpdated?.(
        res.session ?? {
          ...session,
          extractionMatrix: nextMatrix,
          ...(res.streamSeq !== undefined ? { streamSeq: res.streamSeq } : {}),
        },
      );
      setEditingCell(null);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to update matrix cell.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setSavingCell(false);
      }
    }
  }, [activeMatrix, editingCell, onSessionUpdated, savingCell, session]);

  const handleRetryCell = useCallback(
    async (evidenceId: string, columnId: string) => {
      const key = `${evidenceId}:${columnId}`;
      if (reextractingKey) return;
      const targetSessionId = session.id;
      setReextractingKey(key);
      setErrorMessage(null);
      try {
        if (activeJob && activeJob.failedCells > 0) {
          const retryRes = await retryFailedExtractionCells(targetSessionId, activeJob.id, {
            evidenceId,
            columnId,
          });
          if (activeSessionIdRef.current !== targetSessionId) return;
          setActiveJob(retryRes.job);
          const refreshed = await getExtractionJob(targetSessionId, activeJob.id);
          if (activeSessionIdRef.current !== targetSessionId) return;
          if (refreshed.matrix) {
            setLocalMatrix(refreshed.matrix);
          }
        } else {
          const res = await councilClient.reextractMatrix(targetSessionId, { evidenceId, columnId });
          if (activeSessionIdRef.current !== targetSessionId) return;
          setLocalMatrix(res.matrix);
          onSessionUpdated?.(res.session);
        }
      } catch (err) {
        if (activeSessionIdRef.current === targetSessionId) {
          setErrorMessage(err instanceof Error ? err.message : 'Unable to re-extract cell.');
        }
      } finally {
        if (activeSessionIdRef.current === targetSessionId) {
          setReextractingKey(null);
        }
      }
    },
    [activeJob, onSessionUpdated, reextractingKey, session.id],
  );

  const handleInsertTable = () => {
    if (!onInsertTableIntoManuscript) return;
    const md = buildMatrixMarkdownTable(activeMatrix, filteredRows);
    onInsertTableIntoManuscript(md);
    setInsertedToast(true);
    setSafeTimeout(() => setInsertedToast(false), 2200);
  };

  const handleRunPrismaScreening = useCallback(async () => {
    if (screeningBusy || session.evidence.length === 0) return;
    const targetSessionId = session.id;
    setScreeningBusy(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.runPrismaScreening(targetSessionId, {
        inclusionCriteria: inclusionCriteria.trim(),
        exclusionCriteria: exclusionCriteria.trim(),
      });
      if (activeSessionIdRef.current !== targetSessionId) return;
      setLocalPrisma(res.prismaScreening);
      onSessionUpdated?.(res.session);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to run PRISMA screening.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setScreeningBusy(false);
      }
    }
  }, [exclusionCriteria, inclusionCriteria, onSessionUpdated, screeningBusy, session.evidence.length, session.id]);

  const handleRunDeduplicate = useCallback(async () => {
    if (dedupBusy) return;
    const targetSessionId = session.id;
    setDedupBusy(true);
    setErrorMessage(null);
    try {
      const res = await runPrismaDeduplicate(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setDeduplication(res.deduplication);
      setPrisma2020Counts(res.counts);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to run deduplication.');
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setDedupBusy(false);
      }
    }
  }, [dedupBusy, session.id]);

  const handleRunActiveLearningRank = useCallback(async () => {
    if (rankingBusy) return;
    const targetSessionId = session.id;
    setRankingBusy(true);
    setErrorMessage(null);
    try {
      const labels = (localPrisma?.records ?? [])
        .filter((r): r is PrismaScreeningRecord & { decision: 'include' | 'exclude' } =>
          r.decision === 'include' || r.decision === 'exclude',
        )
        .map((r) => ({ evidenceId: r.evidenceId, label: r.decision }));
      const res = await rankActiveLearningCandidates(targetSessionId, { labels });
      if (activeSessionIdRef.current !== targetSessionId) return;
      setActiveLearning(res.ranking);
      setSortByActiveLearning(true);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to rank candidates with active learning.',
        );
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setRankingBusy(false);
      }
    }
  }, [localPrisma, rankingBusy, session.id]);

  if (session.evidence.length === 0) {
    return (
      <div className="flex-1 min-w-0 h-full overflow-y-auto px-6 py-12 bg-surface flex items-center justify-center">
        <div className="max-w-md w-full text-center space-y-4">
          <div className="size-10 rounded-lg bg-recessed border border-border text-foreground flex items-center justify-center mx-auto">
            <Table2 className="size-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-editorial text-xl font-medium text-foreground">
              Evidence Matrix awaits primary sources
            </h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Send a research prompt in the left chat studio to harvest papers, regulatory filings, and web sources into a structured extraction table, PRISMA 2020 screening ledger, and Risk-of-Bias appraisal.
            </p>
          </div>
          <div className="pt-1 flex items-center justify-center gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => {
                const chatInput = document.querySelector<HTMLElement>(
                  '[data-testid="left-chat-pane"] [contenteditable="true"], [data-chat-composer-form] [contenteditable="true"]',
                );
                chatInput?.focus();
              }}
            >
              Launch Research Brief
            </Button>
            {onOpenOverview && (
              <Button variant="outline" size="sm" onClick={onOpenOverview}>
                Inspect Subagents
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="extraction-matrix-panel"
      className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-surface"
    >
      {/* Compact sticky h-10 primary toolbar */}
      <div className="shrink-0 min-h-10 border-b border-border bg-surface px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div
            role="tablist"
            aria-label="Evidence matrix mode"
            className="inline-flex items-center p-0.5 rounded-lg bg-recessed border border-border"
          >
            {(
              [
                { id: 'matrix' as const, label: 'Matrix', icon: Table2 },
                { id: 'prisma' as const, label: 'PRISMA 2020', icon: GitBranch },
                { id: 'rob' as const, label: 'Risk of Bias', icon: SealCheckIcon },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = subMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`matrix-submode-${id}`}
                  onClick={() => setSubMode(id)}
                  className={`relative inline-flex items-center gap-1.5 h-6 px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                    active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="matrix-submode-pill"
                      transition={COUNCIL_MOTION.springSnappy}
                      className="absolute inset-0 rounded-md bg-surface-raised border border-border-strong shadow-xs"
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="size-3.5 relative z-10" aria-hidden="true" />
                  <span className="relative z-10">{label}</span>
                </button>
              );
            })}
          </div>

          <div className="hidden sm:flex items-center gap-1.5 text-2xs font-mono text-muted-foreground tabular-nums">
            <span>{activeMatrix.rows.length} sources</span>
            <span aria-hidden="true">·</span>
            <span>{activeMatrix.columns.length} cols</span>
            {subMode === 'prisma' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-signal-done font-medium">
                  {prisma2020Counts?.studiesIncluded ?? prismaCounts.included} incl
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-signal-error">
                  {(prisma2020Counts?.recordsExcludedTitleAbstract ?? prismaCounts.excluded) +
                    (prisma2020Counts?.reportsExcludedFullText ?? 0)}{' '}
                  excl
                </span>
              </>
            )}
          </div>
        </div>

        {subMode === 'matrix' && (
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <Button
              variant="default"
              size="xs"
              onClick={() => {
                setShowAddColumn((v) => !v);
                setErrorMessage(null);
              }}
              aria-expanded={showAddColumn}
              data-testid="matrix-add-column-toggle"
              className="gap-1 whitespace-nowrap"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Add Column
            </Button>

            <Button
              variant="outline"
              size="xs"
              onClick={() => void handleExtractAll()}
              disabled={extractingAll}
              data-testid="matrix-ai-extract-btn"
              className="gap-1 whitespace-nowrap"
            >
              {extractingAll ? (
                <Spinner size="xs" />
              ) : (
                <RefreshCw className="size-3" aria-hidden="true" />
              )}
              <span>{extractingAll ? 'Extracting…' : 'AI Extract'}</span>
            </Button>

            {onInsertTableIntoManuscript && (
              <Button
                variant="outline"
                size="xs"
                onClick={handleInsertTable}
                data-testid="matrix-insert-manuscript-btn"
                className="gap-1 whitespace-nowrap"
              >
                {insertedToast ? (
                  <>
                    <Check className="size-3.5 text-signal-done" aria-hidden="true" />
                    <span className="text-signal-done">Inserted</span>
                  </>
                ) : (
                  <>
                    <FilePlus2 className="size-3" aria-hidden="true" />
                    <span className="hidden md:inline">Insert into Manuscript</span>
                    <span className="md:hidden">Insert</span>
                  </>
                )}
              </Button>
            )}

            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setErrorMessage(null);
                void downloadFromUrl(
                  councilClient.getExportUrl(session.id, 'csv'),
                  `${session.id}-matrix.csv`,
                ).catch((err) => {
                  setErrorMessage(
                    err instanceof Error ? `CSV export failed: ${err.message}` : 'CSV export failed.',
                  );
                });
              }}
              data-testid="matrix-export-csv-link"
              className="gap-1 whitespace-nowrap"
            >
              <Download className="size-3" aria-hidden="true" />
              <span>.csv</span>
            </Button>
          </div>
        )}
      </div>

      {/* Single compact filter/queue strip when in matrix mode */}
      {subMode === 'matrix' && (
        <div className="shrink-0 border-b border-border bg-surface px-3 py-2 space-y-2">
          <ExtractionQueueBar
            job={activeJob}
            failedCellCount={failedCellCount}
            busyAction={queueBusy}
            onStartQueue={() => void handleStartQueue()}
            onPauseQueue={() => void handlePauseQueue()}
            onResumeQueue={() => void handleResumeQueue()}
            onCancelQueue={() => void handleCancelQueue()}
            onRetryAllFailed={() => void handleRetryAllFailed()}
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[180px] max-w-sm">
              <Search
                className="size-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="matrix-search-input" className="sr-only">
                Filter evidence matrix rows
              </label>
              <Input
                id="matrix-search-input"
                data-search-input="true"
                size="sm"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by source, author, DOI, or finding…"
                className="pl-8"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Filter className="size-3.5 text-muted-foreground mr-0.5" aria-hidden="true" />
              <OptionSelect<'all' | ExtractionMatrixCell['confidence']>
                ariaLabel="Filter by confidence"
                value={confidenceFilter}
                onChange={setConfidenceFilter}
                size="sm"
                minMenuWidth="w-44"
                options={[
                  { value: 'all', label: 'Confidence: All' },
                  { value: 'high', label: 'High' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'low', label: 'Low' },
                  { value: 'not_reported', label: 'Not reported' },
                ]}
              />

              <OptionSelect
                ariaLabel="Filter by epistemic tier"
                value={tierFilter === 'all' ? 'all' : String(tierFilter)}
                onChange={(val) =>
                  setTierFilter(val === 'all' ? 'all' : (Number(val) as EpistemicTier))
                }
                size="sm"
                minMenuWidth="w-48"
                options={[
                  { value: 'all', label: 'Tier: All' },
                  { value: '1', label: 'T1 Peer-Reviewed' },
                  { value: '2', label: 'T2 Preprint' },
                  { value: '3', label: 'T3 Trade/Press' },
                  { value: '4', label: 'T4 Social/Unverified' },
                ]}
              />

              <Button
                variant={flaggedOnly ? 'secondary' : 'outline'}
                size="xs"
                aria-pressed={flaggedOnly}
                onClick={() => setFlaggedOnly((v) => !v)}
                className={flaggedOnly ? 'border-warn-border bg-warn-tint text-signal-warn' : ''}
              >
                Flagged / Conflicts
              </Button>

              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="matrix-explain-disagreement-btn"
                onClick={() => {
                  const firstConflictClaim =
                    session.citations?.find(
                      (c) =>
                        c.verdict === 'contradicted' ||
                        c.granularVerdict === 'contradicted' ||
                        (c.contradictingEvidenceIds?.length ?? 0) > 0,
                    )?.claimText ??
                    session.researchBrief ??
                    session.title;
                  requestOpenStudioFeature('disagreement-analyzer', undefined, firstConflictClaim);
                }}
                className="gap-1.5 whitespace-nowrap"
              >
                <FileDiffIcon className="size-3.5" aria-hidden="true" />
                <span>Explain Disagreement</span>
              </Button>

              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="matrix-open-meta-analysis-btn"
                onClick={() => requestOpenStudioFeature('meta-analysis')}
                className="gap-1.5 whitespace-nowrap"
              >
                <MathFunctionIcon className="size-3.5" aria-hidden="true" />
                <span>Meta-Analysis</span>
              </Button>
            </div>
          </div>

          {((conflictReport?.disagreements ?? 0) > 0 ||
            (session.citations?.some(
              (c) =>
                c.verdict === 'contradicted' ||
                c.granularVerdict === 'contradicted' ||
                (c.contradictingEvidenceIds?.length ?? 0) > 0,
            ) ??
              false)) && (
            <div
              data-testid="matrix-conflict-banner"
              className="rounded-lg border border-warn-border bg-warn-tint px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span className="text-ink">
                Conflicting findings detected across studies in this matrix. Run the Conflict
                Moderator Analyzer to inspect candidate methodological moderators.
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="matrix-conflict-banner-explain-btn"
                onClick={() => {
                  const firstConflictClaim =
                    session.citations?.find(
                      (c) =>
                        c.verdict === 'contradicted' ||
                        c.granularVerdict === 'contradicted' ||
                        (c.contradictingEvidenceIds?.length ?? 0) > 0,
                    )?.claimText ??
                    session.researchBrief ??
                    session.title;
                  requestOpenStudioFeature('disagreement-analyzer', undefined, firstConflictClaim);
                }}
                className="gap-1.5 whitespace-nowrap bg-surface"
              >
                <FileDiffIcon className="size-3.5" aria-hidden="true" />
                <span>Explain Disagreement</span>
              </Button>
            </div>
          )}

          <AnimatePresence initial={false}>
            {showAddColumn && (
              <motion.form
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.18, ease: COUNCIL_MOTION.easeEditorial }}
                onSubmit={handleAddColumn}
                noValidate
                data-testid="matrix-add-column-form"
                className="overflow-hidden"
              >
                <div className="pt-2.5 border-t border-border flex flex-col sm:flex-row items-stretch sm:items-end gap-2">
                  <div className="flex-1 min-w-0 space-y-1">
                    <label
                      htmlFor="matrix-new-column-label"
                      className="block text-2xs font-medium text-muted-foreground"
                    >
                      New Column Name
                    </label>
                    <Input
                      id="matrix-new-column-label"
                      size="sm"
                      type="text"
                      value={columnLabel}
                      onChange={(e) => {
                        setColumnLabel(e.target.value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      placeholder="e.g., Sample Size, Effect Size, 2030 Target Metric"
                      disabled={addingColumn}
                    />
                  </div>

                  <div className="flex-1 min-w-0 space-y-1">
                    <label
                      htmlFor="matrix-new-column-desc"
                      className="block text-2xs font-medium text-muted-foreground"
                    >
                      Extraction Prompt <span className="font-normal">(optional)</span>
                    </label>
                    <Input
                      id="matrix-new-column-desc"
                      size="sm"
                      type="text"
                      value={columnDescription}
                      onChange={(e) => setColumnDescription(e.target.value)}
                      placeholder="Specific numbers, dates, or criteria to extract from full text"
                      disabled={addingColumn}
                    />
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="submit"
                      variant="default"
                      size="sm"
                      disabled={addingColumn}
                      data-testid="matrix-submit-column-btn"
                      className="gap-1.5 whitespace-nowrap"
                    >
                      {addingColumn && <Spinner size="xs" />}
                      <span>{addingColumn ? 'Extracting…' : 'Extract Column'}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => {
                        setShowAddColumn(false);
                        setErrorMessage(null);
                      }}
                      aria-label="Cancel adding column"
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </motion.form>
            )}
          </AnimatePresence>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          data-testid="matrix-error-alert"
          className="shrink-0 mx-3 mt-2 text-xs text-signal-error bg-error-tint border border-error-border rounded-lg px-3 py-2 flex items-center justify-between gap-2"
        >
          <span>{errorMessage}</span>
          <Button
            variant="ghost"
            size="icon-tiny"
            onClick={() => setErrorMessage(null)}
            aria-label="Dismiss error"
          >
            <X className="size-3" />
          </Button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">

        {subMode === 'matrix' ? (
          <VirtualizedMatrixGrid
            matrix={activeMatrix}
            rows={filteredRows}
            citationMap={citationMap}
            verdictMap={verdictMap}
            decisionMap={decisionMap}
            priorityMap={priorityMap}
            activeRowIndex={activeRowIndex}
            sortBy={sortBy}
            editingCell={editingCell}
            savingCell={savingCell}
            reextractingKey={reextractingKey}
            expandedCells={expandedCells}
            onSelectRow={setActiveRowIndex}
            onToggleSort={toggleSort}
            onMoveColumn={(colId, delta) => void handleMoveColumn(colId, delta)}
            onDeleteColumn={(colId) => void handleDeleteColumn(colId)}
            onInspectEvidence={onInspectEvidence}
            onOpenCellSource={handleOpenCellSource}
            onStartEditCell={setEditingCell}
            onChangeEditCell={setEditingCell}
            onCancelEditCell={() => setEditingCell(null)}
            onSaveEditCell={() => void handleSaveCellEdit()}
            onRetryCell={(evId, colId) => void handleRetryCell(evId, colId)}
            onToggleQuote={toggleQuote}
            onQuickTriage={(evId, decision) => void handlePrismaOverride(evId, decision)}
            onClearFilters={() => {
              setSearchQuery('');
              setConfidenceFilter('all');
              setTierFilter('all');
              setFlaggedOnly(false);
            }}
          />
        ) : subMode === 'prisma' ? (
          <Prisma2020Panel
            evidence={session.evidence}
            citationMap={citationMap}
            verdictMap={verdictMap}
            prismaRecordMap={prismaRecordMap}
            prismaCounts={prismaCounts}
            prisma2020Counts={prisma2020Counts}
            deduplication={deduplication}
            conflictReport={conflictReport}
            activeLearning={activeLearning}
            priorityMap={priorityMap}
            activeStage={prismaStage}
            activeRowIndex={activeRowIndex}
            sortByActiveLearning={sortByActiveLearning}
            inclusionCriteria={inclusionCriteria}
            exclusionCriteria={exclusionCriteria}
            screeningBusy={screeningBusy}
            dedupBusy={dedupBusy}
            rankingBusy={rankingBusy}
            snowballBusy={snowballBusy}
            onChangeInclusionCriteria={setInclusionCriteria}
            onChangeExclusionCriteria={setExclusionCriteria}
            onChangeStage={setPrismaStage}
            onToggleSortByActiveLearning={() => setSortByActiveLearning((v) => !v)}
            onSelectRow={setActiveRowIndex}
            onRunAiScreening={() => void handleRunPrismaScreening()}
            onRunDeduplicate={() => void handleRunDeduplicate()}
            onRunActiveLearningRank={() => void handleRunActiveLearningRank()}
            onRunSnowball={(dir) => void handleRunSnowball(dir)}
            onStageDecision={({ evidenceId, stage, decision, exclusionReasonCode, reason }) =>
              void handlePrismaOverride(evidenceId, decision, reason, stage, exclusionReasonCode)
            }
            onInspectEvidence={onInspectEvidence}
          />
        ) : (
          <RiskOfBiasPanel
            councilId={session.id}
            evidence={session.evidence}
            onInspectEvidence={onInspectEvidence}
          />
        )}
      </div>
    </div>
  );
});
