import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CopyCheck,
  GitBranch,
  HelpCircle,
  Loader2,
  Pencil,
  Scale,
  X,
  XCircle,
} from 'lucide-react';
import { BrainResearchIcon, FileDiffIcon } from '../icons';
import { requestOpenStudioFeature } from '../studio/featurePanelRegistry';
import type {
  CitationCheck,
  CitationVerdict,
  EvidenceRecord,
  PrismaCounts,
  PrismaDecision,
  PrismaScreeningRecord,
} from '../../council/types';
import { extractSourceLabel } from '../../council/markdownBridge';
import { COUNCIL_MOTION } from '../../design/motion';
import { VisualRenderer } from '../../features/visuals/VisualRenderer';
import type { VisualArtifactSpec } from '../../features/visuals/schemas';
import { CitationBadge } from '../CitationBadge';
import { OptionSelect } from '../ui';
import {
  PRISMA_EXCLUSION_REASON_OPTIONS,
  type ActiveLearningCandidate,
  type ActiveLearningRankingResult,
  type Prisma2020Counts,
  type PrismaConflictReport,
  type PrismaDeduplicationResult,
  type PrismaExclusionReasonCode,
  type PrismaStage,
} from './matrixTypes';
import { useVirtualRows } from './useVirtualRows';

interface Prisma2020PanelProps {
  evidence: EvidenceRecord[];
  citationMap: Map<string, CitationCheck>;
  verdictMap: Map<string, CitationVerdict>;
  prismaRecordMap: Map<string, PrismaScreeningRecord>;
  prismaCounts: PrismaCounts;
  prisma2020Counts: Prisma2020Counts | null;
  deduplication: PrismaDeduplicationResult | null;
  conflictReport: PrismaConflictReport | null;
  activeLearning: ActiveLearningRankingResult | null;
  priorityMap: Map<string, ActiveLearningCandidate>;
  activeStage: PrismaStage;
  activeRowIndex: number;
  sortByActiveLearning: boolean;
  inclusionCriteria: string;
  exclusionCriteria: string;
  screeningBusy: boolean;
  dedupBusy: boolean;
  rankingBusy: boolean;
  snowballBusy?: boolean;
  onChangeInclusionCriteria: (value: string) => void;
  onChangeExclusionCriteria: (value: string) => void;
  onChangeStage: (stage: PrismaStage) => void;
  onToggleSortByActiveLearning: () => void;
  onSelectRow: (index: number) => void;
  onRunAiScreening: () => void;
  onRunDeduplicate: () => void;
  onRunActiveLearningRank: () => void;
  onRunSnowball?: (direction: 'backward' | 'forward' | 'both') => void;
  onStageDecision: (params: {
    evidenceId: string;
    stage: PrismaStage;
    decision: PrismaDecision;
    exclusionReasonCode?: PrismaExclusionReasonCode;
    reason?: string;
  }) => void;
  onInspectEvidence: (evidenceId: string) => void;
}

function buildPrisma2020FlowSpec(
  counts: Prisma2020Counts | null,
  fallbackCounts: PrismaCounts,
  sourceIds: string[],
): VisualArtifactSpec {
  const identified = counts?.identified ?? fallbackCounts.identified;
  const duplicatesRemoved = counts?.duplicatesRemoved ?? 0;
  const screened = counts?.recordsScreened ?? fallbackCounts.screened;
  const excludedTa = counts?.recordsExcludedTitleAbstract ?? fallbackCounts.excluded;
  const assessedFullText = counts?.reportsAssessedForEligibility ?? Math.max(0, screened - excludedTa);
  const excludedFullText = counts?.reportsExcludedFullText ?? 0;
  const included = counts?.studiesIncluded ?? fallbackCounts.included;
  const maybeOrUnscreened =
    (counts?.maybeCount ?? fallbackCounts.maybe) +
    (counts?.unscreenedCount ?? fallbackCounts.unscreened);

  return {
    kind: 'reactflow',
    title: 'PRISMA 2020 Systematic Screening Flow',
    subtitle: `${identified} identified · ${duplicatesRemoved} duplicates removed · ${included} included`,
    sourceIds: sourceIds.slice(0, 6),
    direction: 'TB',
    nodes: [
      {
        id: 'identified',
        label: 'Records Identified',
        sublabel: 'Scholarly DBs, Web & Vault',
        metric: `n = ${identified}`,
        tone: 'primary',
        sourceIds: [],
        position: { x: 0, y: 0 },
      },
      {
        id: 'duplicates',
        label: 'Duplicates Removed',
        sublabel: 'DOI · PMID · Title+Year',
        metric: `n = ${duplicatesRemoved}`,
        tone: 'neutral',
        sourceIds: [],
        position: { x: 290, y: 0 },
      },
      {
        id: 'screened',
        label: 'Stage 1: Title & Abstract Screened',
        sublabel: 'Initial relevance screening',
        metric: `n = ${screened}`,
        tone: 'accent',
        sourceIds: [],
        position: { x: 0, y: 120 },
      },
      {
        id: 'excluded-ta',
        label: 'Excluded (Title / Abstract)',
        sublabel: 'Stage 1 exclusions',
        metric: `n = ${excludedTa}`,
        tone: 'constraint',
        sourceIds: [],
        position: { x: 290, y: 120 },
      },
      {
        id: 'fulltext',
        label: 'Stage 2: Full-Text Eligibility',
        sublabel: 'Assessed with reason codes',
        metric: `n = ${assessedFullText}`,
        tone: 'accent',
        sourceIds: [],
        position: { x: 0, y: 240 },
      },
      {
        id: 'excluded-ft',
        label: 'Excluded (Full-Text)',
        sublabel: 'Coded exclusion reasons',
        metric: `n = ${excludedFullText}`,
        tone: 'constraint',
        sourceIds: [],
        position: { x: 290, y: 240 },
      },
      {
        id: 'included',
        label: 'Studies Included in Synthesis',
        sublabel: `${maybeOrUnscreened} pending / maybe`,
        metric: `n = ${included}`,
        tone: 'outcome',
        sourceIds: [],
        position: { x: 0, y: 360 },
      },
    ],
    edges: [
      { id: 'e-id-dup', source: 'identified', target: 'duplicates', label: 'Dedup', dashed: true, animated: false },
      { id: 'e-id-screen', source: 'identified', target: 'screened', dashed: false, animated: false },
      { id: 'e-s1-ex', source: 'screened', target: 'excluded-ta', label: 'Excluded', dashed: true, animated: false },
      { id: 'e-s1-s2', source: 'screened', target: 'fulltext', dashed: false, animated: false },
      { id: 'e-s2-ex', source: 'fulltext', target: 'excluded-ft', label: 'Coded', dashed: true, animated: false },
      { id: 'e-s2-inc', source: 'fulltext', target: 'included', label: 'Included', dashed: false, animated: true },
    ],
  };
}

export const Prisma2020Panel = memo(function Prisma2020Panel({
  evidence,
  citationMap,
  verdictMap,
  prismaRecordMap,
  prismaCounts,
  prisma2020Counts,
  deduplication,
  conflictReport,
  activeLearning,
  priorityMap,
  activeStage,
  activeRowIndex,
  sortByActiveLearning,
  inclusionCriteria,
  exclusionCriteria,
  screeningBusy,
  dedupBusy,
  rankingBusy,
  snowballBusy = false,
  onChangeInclusionCriteria,
  onChangeExclusionCriteria,
  onChangeStage,
  onToggleSortByActiveLearning,
  onSelectRow,
  onRunAiScreening,
  onRunDeduplicate,
  onRunActiveLearningRank,
  onRunSnowball,
  onStageDecision,
  onInspectEvidence,
}: Prisma2020PanelProps) {
  const [showPrismaDiagram, setShowPrismaDiagram] = useState(true);
  const [showDedupAudit, setShowDedupAudit] = useState(false);
  const [showConflicts, setShowConflicts] = useState(false);
  const [editingReasonId, setEditingReasonId] = useState<string | null>(null);
  const [reasonDraft, setReasonDraft] = useState('');
  const [reasonCodeDraft, setReasonCodeDraft] = useState<PrismaExclusionReasonCode>('other');

  const orderedEvidence = useMemo(() => {
    if (!sortByActiveLearning || priorityMap.size === 0) return evidence;
    return [...evidence].sort((a, b) => {
      const pa = priorityMap.get(a.id);
      const pb = priorityMap.get(b.id);
      if (pa && pb) return pa.rank - pb.rank;
      if (pa) return -1;
      if (pb) return 1;
      return 0;
    });
  }, [evidence, sortByActiveLearning, priorityMap]);

  // #35: Keyboard triage (I/E/M/Z) + live screening pace counter
  const [triageUndoStack, setTriageUndoStack] = useState<
    Array<{ evidenceId: string; prevDecision: PrismaDecision; prevReason?: string; rowIndex: number }>
  >([]);
  const [triageTimestamps, setTriageTimestamps] = useState<number[]>([]);

  const screenedCount = useMemo(() => {
    let n = 0;
    for (const ev of orderedEvidence) {
      const rec = prismaRecordMap.get(ev.id);
      if (rec && rec.decision !== 'unscreened') n += 1;
    }
    return n;
  }, [orderedEvidence, prismaRecordMap]);

  const paceSecondsPerPaper = useMemo(() => {
    if (triageTimestamps.length < 2) return null;
    const elapsedSec = Math.max(0.1, (triageTimestamps[triageTimestamps.length - 1] - triageTimestamps[0]) / 1000);
    return elapsedSec / (triageTimestamps.length - 1);
  }, [triageTimestamps]);

  const applyRapidTriage = useCallback(
    (decision: Exclude<PrismaDecision, 'unscreened'>) => {
      const targetIdx = activeRowIndex >= 0 && activeRowIndex < orderedEvidence.length ? activeRowIndex : 0;
      const ev = orderedEvidence[targetIdx];
      if (!ev) return;
      const prevRec = prismaRecordMap.get(ev.id);
      setTriageUndoStack((prev) => [
        ...prev.slice(-24),
        {
          evidenceId: ev.id,
          prevDecision: prevRec?.decision ?? 'unscreened',
          prevReason: prevRec?.reason,
          rowIndex: targetIdx,
        },
      ]);
      setTriageTimestamps((prev) => [...prev.slice(-29), Date.now()]);
      onStageDecision({
        evidenceId: ev.id,
        stage: activeStage,
        decision,
        exclusionReasonCode: activeStage === 'full_text' && decision === 'exclude' ? 'other' : undefined,
        reason: prevRec?.reason,
      });
      if (targetIdx + 1 < orderedEvidence.length) {
        onSelectRow(targetIdx + 1);
      }
    },
    [activeRowIndex, orderedEvidence, prismaRecordMap, onStageDecision, activeStage, onSelectRow],
  );

  const undoLastTriage = useCallback(() => {
    setTriageUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      onStageDecision({
        evidenceId: last.evidenceId,
        stage: activeStage,
        decision: last.prevDecision,
        reason: last.prevReason,
      });
      onSelectRow(last.rowIndex);
      return prev.slice(0, -1);
    });
  }, [activeStage, onStageDecision, onSelectRow]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || editingReasonId) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'i') {
        e.preventDefault();
        applyRapidTriage('include');
      } else if (key === 'e') {
        e.preventDefault();
        applyRapidTriage('exclude');
      } else if (key === 'm') {
        e.preventDefault();
        applyRapidTriage('maybe');
      } else if (key === 'z' && triageUndoStack.length > 0) {
        e.preventDefault();
        undoLastTriage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingReasonId, applyRapidTriage, undoLastTriage, triageUndoStack.length]);

  const virtual = useVirtualRows({
    totalCount: orderedEvidence.length,
    estimatedRowHeight: 92,
    overscan: 6,
    defaultViewportHeight: 460,
  });

  useEffect(() => {
    if (activeRowIndex >= 0 && activeRowIndex < orderedEvidence.length) {
      virtual.scrollToRow(activeRowIndex, 'auto');
    }
  }, [activeRowIndex, orderedEvidence.length, virtual.scrollToRow]);

  const prismaFlowSpec = useMemo(
    () =>
      buildPrisma2020FlowSpec(
        prisma2020Counts,
        prismaCounts,
        evidence.map((e) => e.id),
      ),
    [prisma2020Counts, prismaCounts, evidence],
  );

  const dedupPairs = useMemo(
    () => deduplication?.pairs ?? deduplication?.auditLog ?? [],
    [deduplication],
  );

  const snowballStats = useMemo(() => {
    let backward = 0;
    let forward = 0;
    for (const ev of evidence) {
      if (ev.identificationSource === 'citation_snowballing_backward') backward += 1;
      else if (ev.identificationSource === 'citation_snowballing_forward') forward += 1;
    }
    return { backward, forward, total: backward + forward };
  }, [evidence]);

  const exclusionReasonEntries = useMemo(() => {
    if (!prisma2020Counts?.fullTextExclusionReasons) return [];
    return PRISMA_EXCLUSION_REASON_OPTIONS.map((opt) => ({
      ...opt,
      count: prisma2020Counts.fullTextExclusionReasons[opt.value] ?? 0,
    })).filter((item) => item.count > 0);
  }, [prisma2020Counts]);

  const handleSaveReason = useCallback(
    (evId: string, currentDecision: PrismaDecision) => {
      const nextDecision: PrismaDecision =
        currentDecision === 'unscreened' ? 'exclude' : currentDecision;
      onStageDecision({
        evidenceId: evId,
        stage: activeStage,
        decision: nextDecision,
        exclusionReasonCode:
          activeStage === 'full_text' && nextDecision === 'exclude' ? reasonCodeDraft : undefined,
        reason: reasonDraft.trim(),
      });
      setEditingReasonId(null);
    },
    [activeStage, onStageDecision, reasonCodeDraft, reasonDraft],
  );

  const visibleEvidence =
    virtual.endIndex >= virtual.startIndex
      ? orderedEvidence.slice(virtual.startIndex, virtual.endIndex + 1)
      : [];

  const kappaDisplay =
    conflictReport && conflictReport.cohensKappa !== null
      ? conflictReport.cohensKappa.toFixed(2)
      : '—';

  return (
    <div className="p-5 space-y-5 bg-paper" data-testid="prisma-screening-view">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor="prisma-inclusion-input"
            className="block text-[11.5px] font-semibold text-ink-secondary"
          >
            Inclusion Criteria
          </label>
          <textarea
            id="prisma-inclusion-input"
            rows={2}
            value={inclusionCriteria}
            onChange={(e) => onChangeInclusionCriteria(e.target.value)}
            className="w-full px-3 py-2 text-[12.5px] text-ink bg-desk border border-hairline rounded-xl focus:outline-none focus:bg-paper focus:border-accent"
          />
        </div>
        <div className="space-y-1">
          <label
            htmlFor="prisma-exclusion-input"
            className="block text-[11.5px] font-semibold text-ink-secondary"
          >
            Exclusion Criteria
          </label>
          <textarea
            id="prisma-exclusion-input"
            rows={2}
            value={exclusionCriteria}
            onChange={(e) => onChangeExclusionCriteria(e.target.value)}
            className="w-full px-3 py-2 text-[12.5px] text-ink bg-desk border border-hairline rounded-xl focus:outline-none focus:bg-paper focus:border-accent"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div className="rounded-xl border border-hairline bg-desk p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
              Deterministic Deduplication
            </span>
            <button
              type="button"
              disabled={dedupBusy}
              onClick={onRunDeduplicate}
              data-testid="prisma-deduplicate-btn"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md disabled:opacity-50"
            >
              {dedupBusy ? (
                <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
              ) : (
                <CopyCheck className="w-3 h-3" aria-hidden="true" />
              )}
              Deduplicate
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] tabular-nums">
            <span className="text-ink">
              Identified: {prisma2020Counts?.identified ?? prismaCounts.identified}
            </span>
            <span className="text-ink-faint">·</span>
            <span className="text-signal-warn">
              Removed: {deduplication?.duplicatesRemoved ?? prisma2020Counts?.duplicatesRemoved ?? 0}
            </span>
            <span className="text-ink-faint">·</span>
            <span className="text-signal-done">
              Screened: {prisma2020Counts?.recordsScreened ?? prismaCounts.screened}
            </span>
          </div>
          {dedupPairs.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowDedupAudit((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
              >
                {showDedupAudit ? (
                  <ChevronDown className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-3 h-3" aria-hidden="true" />
                )}
                {dedupPairs.length} duplicate pairs logged
              </button>
              {showDedupAudit && (
                <div className="mt-2 max-h-28 overflow-y-auto space-y-1 text-[11px] font-mono text-ink-secondary">
                  {dedupPairs.slice(0, 20).map((pair, idx) => {
                    const kept = pair.canonicalId ?? pair.keptId ?? '—';
                    const dropped = pair.duplicateId ?? pair.droppedId ?? '—';
                    const match = pair.matchType ?? pair.reason ?? 'duplicate';
                    return (
                      <div
                        key={`${kept}-${dropped}-${idx}`}
                        className="px-2 py-1 rounded bg-paper border border-hairline"
                      >
                        kept {kept} ← dropped {dropped} ({match})
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-hairline bg-desk p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
              Dual-Reviewer Agreement
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-secondary">
              <Scale className="w-3 h-3 text-accent" aria-hidden="true" />
              κ = {kappaDisplay}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] tabular-nums">
            <span className="text-ink">
              Agreement:{' '}
              {conflictReport ? `${Math.round(conflictReport.percentAgreement)}%` : '—'}
            </span>
            <span className="text-ink-faint">·</span>
            <span
              className={
                (conflictReport?.disagreements ?? 0) > 0
                  ? 'text-signal-error font-medium'
                  : 'text-signal-done'
              }
            >
              Conflicts: {conflictReport?.disagreements ?? 0}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
            <span>{conflictReport?.kappaInterpretation || 'Human vs AI reviewer comparison'}</span>
            <div className="flex items-center gap-2 shrink-0">
              {conflictReport && conflictReport.conflicts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowConflicts((v) => !v)}
                  className="text-accent hover:underline shrink-0"
                >
                  {showConflicts ? 'Hide' : 'Inspect'}
                </button>
              )}
              <button
                type="button"
                data-testid="prisma-explain-disagreement-btn"
                onClick={() => requestOpenStudioFeature('disagreement-analyzer')}
                className="inline-flex items-center gap-1 text-ink hover:text-accent font-medium shrink-0"
              >
                <FileDiffIcon className="w-3 h-3" aria-hidden="true" />
                <span>Explain Disagreement</span>
              </button>
            </div>
          </div>
          {showConflicts && conflictReport && conflictReport.conflicts.length > 0 && (
            <div className="mt-1 max-h-28 overflow-y-auto space-y-1 text-[11px]">
              {conflictReport.conflicts.map((item) => (
                <div
                  key={item.evidenceId}
                  className="px-2 py-1 rounded bg-paper border border-hairline flex items-center justify-between gap-2 font-mono"
                >
                  <span>{item.evidenceId}</span>
                  <span className="text-signal-warn">
                    {item.decisionA} vs {item.decisionB}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-hairline bg-desk p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
              ASReview Active Learning
            </span>
            <button
              type="button"
              disabled={rankingBusy}
              onClick={onRunActiveLearningRank}
              data-testid="prisma-active-learning-btn"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md disabled:opacity-50"
            >
              {rankingBusy ? (
                <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
              ) : (
                <BrainResearchIcon className="w-3 h-3" aria-hidden="true" />
              )}
              Rank Queue
            </button>
          </div>
          {activeLearning ? (
            <>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] tabular-nums">
                <span className="text-ink">
                  Est. Recall: {Math.round(activeLearning.stoppingHeuristic.estimatedRecall * 100)}%
                </span>
                <span className="text-ink-faint">·</span>
                <span className="text-ink-secondary">
                  Streak Irrel.: {activeLearning.stoppingHeuristic.consecutiveIrrelevantCount}/
                  {activeLearning.stoppingHeuristic.consecutiveIrrelevantThreshold}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span
                  className={
                    activeLearning.stoppingHeuristic.shouldStop
                      ? 'text-signal-done font-medium'
                      : 'text-ink-muted'
                  }
                >
                  {activeLearning.stoppingHeuristic.reason}
                </span>
                <button
                  type="button"
                  onClick={onToggleSortByActiveLearning}
                  className={`px-2 py-0.5 rounded border text-[10.5px] font-medium shrink-0 ${
                    sortByActiveLearning
                      ? 'bg-accent-tint border-accent/30 text-accent'
                      : 'bg-paper border-hairline text-ink-muted'
                  }`}
                >
                  {sortByActiveLearning ? 'Priority Sort On' : 'Sort by Priority'}
                </button>
              </div>
            </>
          ) : (
            <p className="text-[11.5px] text-ink-muted leading-relaxed">
              Label papers with I/E/M then click Rank Queue to prioritize likely relevant studies.
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="PRISMA screening stage"
            className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline"
          >
            {(
              [
                { id: 'title_abstract' as const, label: 'Stage 1: Title & Abstract' },
                { id: 'full_text' as const, label: 'Stage 2: Full-Text Eligibility' },
              ] as const
            ).map(({ id, label }) => {
              const active = activeStage === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`prisma-stage-${id}`}
                  onClick={() => onChangeStage(id)}
                  className={`px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors ${
                    active
                      ? 'bg-elevated text-ink border border-hairline-strong shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
            <span className="px-2 py-1 rounded-lg bg-done-tint border border-done-border text-signal-done font-medium">
              Included: {prisma2020Counts?.studiesIncluded ?? prismaCounts.included}
            </span>
            <span className="px-2 py-1 rounded-lg bg-error-tint border border-error-border text-signal-error">
              S1 Excl: {prisma2020Counts?.recordsExcludedTitleAbstract ?? prismaCounts.excluded}
            </span>
            <span className="px-2 py-1 rounded-lg bg-error-tint border border-error-border text-signal-error">
              S2 Excl: {prisma2020Counts?.reportsExcludedFullText ?? 0}
            </span>
            <span className="px-2 py-1 rounded-lg bg-warn-tint border border-warn-border text-signal-warn">
              Maybe: {prisma2020Counts?.maybeCount ?? prismaCounts.maybe}
            </span>
            <span
              data-testid="prisma-triage-pace"
              title="Keyboard triage: I Include · E Exclude · M Maybe · Z Undo"
              className="px-2 py-1 rounded-lg bg-desk border border-hairline text-ink-secondary tabular-nums"
            >
              {screenedCount} / {orderedEvidence.length}
              {paceSecondsPerPaper !== null ? ` · ${paceSecondsPerPaper.toFixed(1)}s/paper` : ' · I/E/M/Z'}
            </span>
            {triageUndoStack.length > 0 && (
              <button
                type="button"
                onClick={undoLastTriage}
                data-testid="prisma-triage-undo-btn"
                className="px-2 py-1 rounded-lg bg-paper border border-hairline-strong text-ink hover:border-accent hover:text-accent transition-colors"
              >
                Undo (Z)
              </button>
            )}
            {snowballStats.total > 0 && (
              <span
                title={`${snowballStats.backward} backward references · ${snowballStats.forward} forward citations`}
                className="px-2 py-1 rounded-lg bg-accent-tint border border-accent/30 text-accent"
              >
                Snowballed: {snowballStats.total} ({snowballStats.backward}B/{snowballStats.forward}F)
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {onRunSnowball && (
            <button
              type="button"
              disabled={snowballBusy || evidence.length === 0}
              onClick={() => onRunSnowball('both')}
              data-testid="prisma-snowball-btn"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50"
            >
              {snowballBusy ? (
                <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
              ) : (
                <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              Snowball citations
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowPrismaDiagram((v) => !v)}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1.5 text-[12px] font-medium rounded-lg"
          >
            {showPrismaDiagram ? 'Hide Flow Diagram' : 'Show PRISMA Diagram'}
          </button>
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            disabled={screeningBusy}
            data-testid="prisma-screen-ai-btn"
            onClick={onRunAiScreening}
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50"
          >
            {screeningBusy ? (
              <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
            ) : (
              <BrainResearchIcon className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{screeningBusy ? 'Screening papers…' : 'Screen Papers with AI'}</span>
          </motion.button>
        </div>
      </div>

      {exclusionReasonEntries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="font-semibold text-ink-muted mr-1">Full-Text Exclusion Codes:</span>
          {exclusionReasonEntries.map((item) => (
            <span
              key={item.value}
              className="px-2 py-0.5 rounded-md bg-error-tint border border-error-border text-signal-error font-mono tabular-nums"
            >
              {item.label}: {item.count}
            </span>
          ))}
        </div>
      )}

      {showPrismaDiagram && (
        <div className="rounded-xl border border-hairline overflow-hidden bg-desk">
          <VisualRenderer
            spec={prismaFlowSpec}
            onInspectEvidence={onInspectEvidence}
            showFooter={false}
          />
        </div>
      )}

      <div
        ref={virtual.containerRef}
        onScroll={virtual.onScroll}
        className="virtualized-scroller overflow-auto max-h-[54vh] rounded-xl border border-hairline"
      >
        <table className="w-full border-collapse text-left min-w-[740px]">
          <thead className="sticky top-0 z-20">
            <tr className="border-b border-hairline bg-desk text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
              <th className="py-2.5 px-4">Study / Source</th>
              <th className="py-2.5 px-3 w-[235px]">Decision (I / M / E)</th>
              <th className="py-2.5 px-4">
                {activeStage === 'full_text' ? 'Exclusion Code & Rationale' : 'Rationale'}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline bg-paper">
            {virtual.topSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td colSpan={3} style={{ height: virtual.topSpacerHeight, padding: 0 }} />
              </tr>
            )}

            {visibleEvidence.map((ev, offset) => {
              const absoluteIdx = virtual.startIndex + offset;
              const isActive = absoluteIdx === activeRowIndex;
              const rec = prismaRecordMap.get(ev.id);
              const decision: PrismaDecision = rec?.decision ?? 'unscreened';
              const isEditingReason = editingReasonId === ev.id;
              const priority = priorityMap.get(ev.id);
              const hasConflict = conflictReport?.conflicts.some((c) => c.evidenceId === ev.id);

              return (
                <tr
                  key={ev.id}
                  onClick={() => onSelectRow(absoluteIdx)}
                  className={`align-top text-[12.5px] transition-colors ${
                    isActive ? 'bg-accent-tint/45' : 'hover:bg-desk/40'
                  }`}
                >
                  <td className="py-3 px-4 space-y-1">
                    <div className="flex items-start gap-2">
                      <CitationBadge
                        evId={ev.id}
                        variant="compact"
                        record={ev}
                        citationCheck={citationMap.get(ev.id)}
                        verdict={verdictMap.get(ev.id)}
                        onInspect={onInspectEvidence}
                        className="mt-0.5 shrink-0"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-medium text-ink leading-snug">{ev.title}</div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                          <span>
                            {extractSourceLabel(ev.url, ev.title, ev.provider)}
                            {ev.publicationYear ? ` · ${ev.publicationYear}` : ''}
                          </span>
                          {priority && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-accent/30 bg-accent-tint text-accent font-mono text-[9.5px] tabular-nums">
                              #{priority.rank} · {Math.round(priority.relevanceProbability * 100)}%
                            </span>
                          )}
                          {hasConflict && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-warn-border bg-warn-tint text-signal-warn font-mono text-[9.5px]">
                              <AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" />
                              Conflict
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="py-3 px-3" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline gap-0.5">
                      {(
                        [
                          {
                            id: 'include' as const,
                            label: 'Include',
                            Icon: CheckCircle2,
                            activeCls: 'bg-done-tint text-signal-done border-done-border',
                          },
                          {
                            id: 'maybe' as const,
                            label: 'Maybe',
                            Icon: HelpCircle,
                            activeCls: 'bg-warn-tint text-signal-warn border-warn-border',
                          },
                          {
                            id: 'exclude' as const,
                            label: 'Exclude',
                            Icon: XCircle,
                            activeCls: 'bg-error-tint text-signal-error border-error-border',
                          },
                        ] as const
                      ).map(({ id, label, Icon, activeCls }) => {
                        const active = decision === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            data-testid={`prisma-decision-${ev.id}-${id}`}
                            onClick={() =>
                              onStageDecision({
                                evidenceId: ev.id,
                                stage: activeStage,
                                decision: id,
                                exclusionReasonCode:
                                  activeStage === 'full_text' && id === 'exclude'
                                    ? 'other'
                                    : undefined,
                                reason: rec?.reason,
                              })
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                              active
                                ? activeCls
                                : 'border-transparent text-ink-muted hover:text-ink'
                            }`}
                          >
                            <Icon className="w-3 h-3" aria-hidden="true" />
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    {rec?.humanOverride && (
                      <div className="mt-1 font-mono text-[10px] text-accent">Human override</div>
                    )}
                  </td>

                  <td className="py-3 px-4 text-ink-secondary" onClick={(e) => e.stopPropagation()}>
                    {isEditingReason ? (
                      <div className="space-y-1.5">
                        {activeStage === 'full_text' && (
                          <OptionSelect<PrismaExclusionReasonCode>
                            ariaLabel="Full-text exclusion reason code"
                            value={reasonCodeDraft}
                            onChange={setReasonCodeDraft}
                            size="xs"
                            minMenuWidth="w-52"
                            options={PRISMA_EXCLUSION_REASON_OPTIONS}
                          />
                        )}
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={reasonDraft}
                            onChange={(e) => setReasonDraft(e.target.value)}
                            className="flex-1 px-2.5 py-1 text-[12px] bg-desk border border-accent rounded-lg text-ink focus:outline-none"
                            placeholder="Reason for inclusion/exclusion…"
                          />
                          <button
                            type="button"
                            onClick={() => handleSaveReason(ev.id, decision)}
                            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 text-[11px] rounded-md"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingReasonId(null)}
                            className="p-1 text-ink-muted hover:text-ink"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <span className="leading-relaxed">
                          {rec?.reason || 'Not screened yet.'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingReasonId(ev.id);
                            setReasonDraft(rec?.reason ?? '');
                            setReasonCodeDraft('other');
                          }}
                          title="Edit screening reason"
                          className="p-1 text-ink-faint hover:text-ink rounded shrink-0"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}

            {virtual.bottomSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td colSpan={3} style={{ height: virtual.bottomSpacerHeight, padding: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
});
