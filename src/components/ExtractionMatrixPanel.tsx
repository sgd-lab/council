import { memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FilePlus2,
  Filter,
  GitBranch,
  HelpCircle,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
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
import {
  buildCitationStatusMaps,
  getEpistemicTierDisplay,
} from '../council/citationStatus';
import { buildFallbackExtractionMatrix } from '../council/scholarlyExport';
import { extractSourceLabel } from '../council/markdownBridge';
import { councilClient } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';
import { VisualRenderer } from '../features/visuals/VisualRenderer';
import type { VisualArtifactSpec } from '../features/visuals/schemas';
import type { LibraryPassageFocus } from './KnowledgeVaultView';
import { SiteLogo } from './SiteLogo';
import { CitationBadge } from './CitationBadge';
import { CustomSelect } from './CustomSelect';

interface ExtractionMatrixPanelProps {
  session: CouncilSession;
  onInspectEvidence: (evidenceId: string) => void;
  onOpenOverview?: () => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onInsertTableIntoManuscript?: (markdownTable: string) => void;
  onSessionUpdated?: (session: CouncilSession) => void;
}

const CONFIDENCE_LABEL: Record<ExtractionMatrixCell['confidence'], string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  not_reported: 'Not reported',
};

const CONFIDENCE_TONE: Record<ExtractionMatrixCell['confidence'], string> = {
  high: 'text-signal-done',
  medium: 'text-ink-secondary',
  low: 'text-signal-warn',
  not_reported: 'text-ink-faint',
};

const CONFIDENCE_RANK: Record<ExtractionMatrixCell['confidence'], number> = {
  high: 3,
  medium: 2,
  low: 1,
  not_reported: 0,
};

function sanitizeCellForMarkdown(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—';
}

function buildMatrixMarkdownTable(
  matrix: EvidenceExtractionMatrix,
  rows: Array<{ row: EvidenceExtractionMatrix['rows'][number]; evidence: EvidenceRecord }>,
): string {
  const headers = ['Source', ...matrix.columns.map((c) => sanitizeCellForMarkdown(c.label))];
  const divider = headers.map(() => '---');
  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
  ];
  for (const { row, evidence } of rows) {
    const sourceCell = `${sanitizeCellForMarkdown(evidence.title)} [${evidence.id}]`;
    const cells = matrix.columns.map((col) => {
      const cell = row.cells[col.id];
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

function buildPrismaFlowSpec(counts: PrismaCounts, sourceIds: string[]): VisualArtifactSpec {
  return {
    kind: 'reactflow',
    title: 'PRISMA 2020 Systematic Screening Flow',
    subtitle: `${counts.identified} identified · ${counts.screened} screened · ${counts.included} included`,
    sourceIds: sourceIds.slice(0, 6),
    direction: 'TB',
    nodes: [
      {
        id: 'identified',
        label: 'Records Identified',
        sublabel: 'Web, Scholarly DBs & Library',
        metric: `n = ${counts.identified}`,
        tone: 'primary',
        sourceIds: [],
        position: { x: 0, y: 0 },
      },
      {
        id: 'deduplicated',
        label: 'Records After Deduplication',
        sublabel: 'Unique evidence records',
        metric: `n = ${counts.deduplicated}`,
        tone: 'neutral',
        sourceIds: [],
        position: { x: 0, y: 120 },
      },
      {
        id: 'screened',
        label: 'Records Screened',
        sublabel: 'Title, abstract & full-text criteria',
        metric: `n = ${counts.screened}`,
        tone: 'accent',
        sourceIds: [],
        position: { x: 0, y: 240 },
      },
      {
        id: 'excluded',
        label: 'Records Excluded',
        sublabel: 'Failed inclusion / matched exclusion',
        metric: `n = ${counts.excluded}`,
        tone: 'constraint',
        sourceIds: [],
        position: { x: 280, y: 240 },
      },
      {
        id: 'maybe',
        label: 'Pending / Maybe Review',
        sublabel: 'Flagged for secondary check',
        metric: `n = ${counts.maybe + counts.unscreened}`,
        tone: 'neutral',
        sourceIds: [],
        position: { x: 280, y: 360 },
      },
      {
        id: 'included',
        label: 'Studies Included in Synthesis',
        sublabel: 'Approved for final manuscript',
        metric: `n = ${counts.included}`,
        tone: 'outcome',
        sourceIds: [],
        position: { x: 0, y: 360 },
      },
    ],
    edges: [
      { id: 'e-id-dedup', source: 'identified', target: 'deduplicated', dashed: false, animated: false },
      { id: 'e-dedup-screen', source: 'deduplicated', target: 'screened', dashed: false, animated: false },
      { id: 'e-screen-excl', source: 'screened', target: 'excluded', label: 'Excluded', dashed: true, animated: false },
      { id: 'e-screen-maybe', source: 'screened', target: 'maybe', label: 'Needs review', dashed: true, animated: false },
      { id: 'e-screen-incl', source: 'screened', target: 'included', label: 'Included', dashed: false, animated: true },
    ],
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
  const [subMode, setSubMode] = useState<'matrix' | 'prisma'>('matrix');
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
  const [editingCell, setEditingCell] = useState<{
    evidenceId: string;
    columnId: string;
    value: string;
    confidence: ExtractionMatrixCell['confidence'];
  } | null>(null);
  const [savingCell, setSavingCell] = useState(false);
  const [insertedToast, setInsertedToast] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [expandedCells, setExpandedCells] = useState<Record<string, boolean>>({});

  // PRISMA state
  const [inclusionCriteria, setInclusionCriteria] = useState(
    session.prismaScreening?.inclusionCriteria ??
      'Peer-reviewed empirical studies, primary regulatory filings, or quantitative benchmarks published within scope.',
  );
  const [exclusionCriteria, setExclusionCriteria] = useState(
    session.prismaScreening?.exclusionCriteria ??
      'Unverified social media posts, opinion blogs without primary data, duplicate press releases, or out-of-scope geographies.',
  );
  const [screeningBusy, setScreeningBusy] = useState(false);
  const [showPrismaDiagram, setShowPrismaDiagram] = useState(true);
  const [editingReasonId, setEditingReasonId] = useState<string | null>(null);
  const [reasonDraft, setReasonDraft] = useState('');

  useEffect(() => {
    setLocalMatrix(session.extractionMatrix ?? null);
  }, [session.id, session.extractionMatrix]);

  useEffect(() => {
    setLocalPrisma(session.prismaScreening ?? null);
    if (session.prismaScreening?.inclusionCriteria) {
      setInclusionCriteria(session.prismaScreening.inclusionCriteria);
    }
    if (session.prismaScreening?.exclusionCriteria) {
      setExclusionCriteria(session.prismaScreening.exclusionCriteria);
    }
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
  }, [session.id]);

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

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let joined = activeMatrix.rows
      .map((row) => ({
        row,
        evidence: evidenceMap.get(row.evidenceId),
      }))
      .filter(
        (entry): entry is { row: EvidenceExtractionMatrix['rows'][number]; evidence: EvidenceRecord } =>
          Boolean(entry.evidence),
      );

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
      const dir = sortBy.dir === 'asc' ? 1 : -1;
      joined = [...joined].sort((a, b) => {
        if (sortBy.key === '__source') {
          return a.evidence.title.localeCompare(b.evidence.title) * dir;
        }
        const cellA = a.row.cells[sortBy.key];
        const cellB = b.row.cells[sortBy.key];
        const valA = cellA?.value ?? '';
        const valB = cellB?.value ?? '';
        const cmp = valA.localeCompare(valB, undefined, { numeric: true });
        if (cmp !== 0) return cmp * dir;
        return (
          (CONFIDENCE_RANK[cellA?.confidence ?? 'not_reported'] -
            CONFIDENCE_RANK[cellB?.confidence ?? 'not_reported']) *
          dir
        );
      });
    }

    return joined;
  }, [activeMatrix, evidenceMap, verdictMap, searchQuery, tierFilter, flaggedOnly, confidenceFilter, sortBy]);

  const toggleSort = (key: string) => {
    setSortBy((prev) => {
      if (!prev || prev.key !== key) return { key, dir: 'asc' };
      if (prev.dir === 'asc') return { key, dir: 'desc' };
      return null;
    });
  };

  const toggleQuote = (cellKey: string) => {
    setExpandedCells((prev) => ({ ...prev, [cellKey]: !prev[cellKey] }));
  };

  const handleOpenCellSource = (evidence: EvidenceRecord, cell: ExtractionMatrixCell) => {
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
  };

  const handleExtractAll = async () => {
    if (extractingAll || session.evidence.length === 0) return;
    setExtractingAll(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.extractMatrix(session.id);
      setLocalMatrix(res.matrix);
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to extract evidence matrix.');
    } finally {
      setExtractingAll(false);
    }
  };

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
    setAddingColumn(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.addMatrixColumn(session.id, {
        label: trimmedLabel,
        description: columnDescription.trim() || undefined,
      });
      setLocalMatrix(res.matrix);
      onSessionUpdated?.(res.session);
      setColumnLabel('');
      setColumnDescription('');
      setShowAddColumn(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to extract custom column.');
    } finally {
      setAddingColumn(false);
    }
  };

  const handleDeleteColumn = async (columnId: string) => {
    setErrorMessage(null);
    try {
      const res = await councilClient.deleteMatrixColumn(session.id, columnId);
      setLocalMatrix(res.matrix);
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to delete column.');
    }
  };

  const handleMoveColumn = async (columnId: string, delta: -1 | 1) => {
    const ids = activeMatrix.columns.map((c) => c.id);
    const idx = ids.indexOf(columnId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    const reordered = [...ids];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(nextIdx, 0, moved);
    setErrorMessage(null);
    try {
      const res = await councilClient.reorderMatrixColumns(session.id, reordered);
      setLocalMatrix(res.matrix);
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to reorder columns.');
    }
  };

  const handleSaveCellEdit = async () => {
    if (!editingCell || savingCell) return;
    setSavingCell(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.updateMatrixCell(session.id, {
        evidenceId: editingCell.evidenceId,
        columnId: editingCell.columnId,
        value: editingCell.value.trim() || 'Not reported',
        confidence: editingCell.confidence,
        humanVerified: true,
      });
      setLocalMatrix(res.matrix);
      onSessionUpdated?.(res.session);
      setEditingCell(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to update matrix cell.');
    } finally {
      setSavingCell(false);
    }
  };

  const handleReextractCell = async (evidenceId: string, columnId: string) => {
    const key = `${evidenceId}:${columnId}`;
    if (reextractingKey) return;
    setReextractingKey(key);
    setErrorMessage(null);
    try {
      const res = await councilClient.reextractMatrix(session.id, { evidenceId, columnId });
      setLocalMatrix(res.matrix);
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to re-extract cell.');
    } finally {
      setReextractingKey(null);
    }
  };

  const handleInsertTable = () => {
    if (!onInsertTableIntoManuscript) return;
    const md = buildMatrixMarkdownTable(activeMatrix, filteredRows);
    onInsertTableIntoManuscript(md);
    setInsertedToast(true);
    setTimeout(() => setInsertedToast(false), 2200);
  };

  // PRISMA handlers
  const prismaRecordMap = useMemo(() => {
    const map = new Map<string, PrismaScreeningRecord>();
    for (const rec of localPrisma?.records ?? []) {
      map.set(rec.evidenceId, rec);
    }
    return map;
  }, [localPrisma]);

  const prismaCounts = useMemo(
    () =>
      localPrisma?.counts ??
      computePrismaCounts(session.evidence.length, localPrisma?.records ?? []),
    [localPrisma, session.evidence.length],
  );

  const prismaFlowSpec = useMemo(
    () =>
      buildPrismaFlowSpec(
        prismaCounts,
        session.evidence.map((e) => e.id),
      ),
    [prismaCounts, session.evidence],
  );

  const handleRunPrismaScreening = async () => {
    if (screeningBusy || session.evidence.length === 0) return;
    setScreeningBusy(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.runPrismaScreening(session.id, {
        inclusionCriteria: inclusionCriteria.trim(),
        exclusionCriteria: exclusionCriteria.trim(),
      });
      setLocalPrisma(res.prismaScreening);
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to run PRISMA screening.');
    } finally {
      setScreeningBusy(false);
    }
  };

  const handlePrismaOverride = async (
    evidenceId: string,
    decision: PrismaDecision,
    reason?: string,
  ) => {
    setErrorMessage(null);
    try {
      const res = await councilClient.updatePrismaDecision(session.id, {
        evidenceId,
        decision,
        reason,
      });
      setLocalPrisma(res.prismaScreening);
      onSessionUpdated?.(res.session);
      setEditingReasonId(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to update screening decision.');
    }
  };

  if (session.evidence.length === 0) {
    return (
      <div className="flex-1 min-w-0 h-full overflow-y-auto px-5 sm:px-8 py-10 bg-desk">
        <div className="max-w-lg mx-auto paper-sheet rounded-2xl p-9 text-center space-y-4">
          <div className="w-11 h-11 rounded-xl bg-recessed border border-hairline text-ink flex items-center justify-center mx-auto">
            <Table2 className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <div className="font-mono text-[10.5px] uppercase tracking-[0.07em] text-ink-muted">
              Structured Synthesis Ledger
            </div>
            <h2 className="font-editorial text-[22px] font-medium text-ink">
              Evidence Matrix awaits primary sources
            </h2>
            <p className="text-[13px] text-ink-secondary leading-relaxed">
              Send a research prompt in the left chat studio to harvest papers, regulatory filings, and web sources into a structured extraction table and PRISMA screening ledger.
            </p>
          </div>
          <div className="pt-1 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                const chatInput = document.querySelector<HTMLTextAreaElement>(
                  '[data-testid="left-chat-pane"] textarea',
                );
                chatInput?.focus();
              }}
              className="btn-ink px-4 py-2 text-[12.5px] font-medium rounded-xl"
            >
              Launch Research Brief
            </button>
            {onOpenOverview && (
              <button
                type="button"
                onClick={onOpenOverview}
                className="btn-subtle px-3.5 py-2 text-[12.5px] font-medium rounded-xl"
              >
                Inspect Roster
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="extraction-matrix-panel"
      className="flex-1 min-w-0 h-full overflow-y-auto px-4 sm:px-6 py-5 bg-desk"
    >
      <div className="max-w-[1320px] mx-auto paper-sheet rounded-2xl overflow-hidden flex flex-col">
        {/* Top Header */}
        <div className="px-5 py-4 border-b border-hairline space-y-3 bg-paper">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="font-editorial text-[19px] font-semibold text-ink leading-snug">
                  {subMode === 'matrix' ? 'Evidence Extraction Matrix' : 'PRISMA 2020 Screening'}
                </h2>

                <div
                  role="tablist"
                  aria-label="Evidence matrix mode"
                  className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline"
                >
                  {(
                    [
                      { id: 'matrix' as const, label: 'Extraction Matrix', icon: Table2 },
                      { id: 'prisma' as const, label: 'PRISMA Screening', icon: GitBranch },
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
                        className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap ${
                          active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="matrix-submode-pill"
                            transition={COUNCIL_MOTION.springSnappy}
                            className="absolute inset-0 rounded-md bg-elevated border border-hairline-strong shadow-xs"
                            aria-hidden="true"
                          />
                        )}
                        <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
                        <span className="relative z-10">{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-muted tabular-nums">
                <span>{activeMatrix.rows.length} sources</span>
                <span aria-hidden="true">·</span>
                <span>{activeMatrix.columns.length} structured columns</span>
                {subMode === 'prisma' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-signal-done font-medium">
                      {prismaCounts.included} included
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-signal-error">{prismaCounts.excluded} excluded</span>
                    {prismaCounts.maybe > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-signal-warn">{prismaCounts.maybe} maybe</span>
                      </>
                    )}
                  </>
                )}
                {activeMatrix.model && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[11px]">{activeMatrix.model}</span>
                  </>
                )}
              </div>
            </div>

            {subMode === 'matrix' && (
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => {
                    setShowAddColumn((v) => !v);
                    setErrorMessage(null);
                  }}
                  aria-expanded={showAddColumn}
                  data-testid="matrix-add-column-toggle"
                  className="btn-ink inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add Column
                </motion.button>

                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => void handleExtractAll()}
                  disabled={extractingAll}
                  data-testid="matrix-ai-extract-btn"
                  className="btn-subtle inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {extractingAll ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{extractingAll ? 'Extracting…' : 'AI Extract'}</span>
                </motion.button>

                {onInsertTableIntoManuscript && (
                  <motion.button
                    type="button"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    onClick={handleInsertTable}
                    data-testid="matrix-insert-manuscript-btn"
                    className="btn-subtle inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap shrink-0"
                  >
                    {insertedToast ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                        <span className="text-signal-done">Inserted</span>
                      </>
                    ) : (
                      <>
                        <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Insert into Manuscript</span>
                      </>
                    )}
                  </motion.button>
                )}

                <a
                  href={councilClient.getExportUrl(session.id, 'csv')}
                  download={`${session.id}-matrix.csv`}
                  data-testid="matrix-export-csv-link"
                  className="btn-subtle inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>.csv</span>
                </a>
              </div>
            )}
          </div>

          {subMode === 'matrix' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search
                    className="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <label htmlFor="matrix-search-input" className="sr-only">
                    Filter evidence matrix rows
                  </label>
                  <input
                    id="matrix-search-input"
                    data-search-input="true"
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter by source, author, DOI, or finding…"
                    className="w-full pl-8 pr-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint bg-desk border border-hairline rounded-lg focus:outline-none focus:bg-paper focus:border-accent transition-colors"
                  />
                </div>

                {/* Faceted filters */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  <Filter className="w-3.5 h-3.5 text-ink-faint mr-0.5" aria-hidden="true" />
                  <CustomSelect<'all' | ExtractionMatrixCell['confidence']>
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

                  <CustomSelect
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

                  <button
                    type="button"
                    aria-pressed={flaggedOnly}
                    onClick={() => setFlaggedOnly((v) => !v)}
                    className={`px-2.5 py-1 rounded-lg border text-[11.5px] font-medium transition-colors ${
                      flaggedOnly
                        ? 'bg-warn-tint border-warn-border text-signal-warn'
                        : 'bg-desk border-hairline text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Flagged / Conflicts
                  </button>
                </div>
              </div>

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
                    <div className="pt-3 border-t border-hairline flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
                      <div className="flex-1 min-w-0 space-y-1">
                        <label
                          htmlFor="matrix-new-column-label"
                          className="block text-[11.5px] font-medium text-ink-secondary"
                        >
                          New Column Name
                        </label>
                        <input
                          id="matrix-new-column-label"
                          type="text"
                          value={columnLabel}
                          onChange={(e) => {
                            setColumnLabel(e.target.value);
                            if (errorMessage) setErrorMessage(null);
                          }}
                          placeholder="e.g., Sample Size, Effect Size, 2030 Target Metric"
                          disabled={addingColumn}
                          className="w-full px-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint bg-desk focus:bg-paper border border-hairline-strong rounded-lg focus:outline-none focus:border-accent transition-colors"
                        />
                      </div>

                      <div className="flex-1 min-w-0 space-y-1">
                        <label
                          htmlFor="matrix-new-column-desc"
                          className="block text-[11.5px] font-medium text-ink-secondary"
                        >
                          Extraction Prompt <span className="text-ink-faint font-normal">(optional)</span>
                        </label>
                        <input
                          id="matrix-new-column-desc"
                          type="text"
                          value={columnDescription}
                          onChange={(e) => setColumnDescription(e.target.value)}
                          placeholder="Specific numbers, dates, or criteria to extract from full text"
                          disabled={addingColumn}
                          className="w-full px-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint bg-desk focus:bg-paper border border-hairline-strong rounded-lg focus:outline-none focus:border-accent transition-colors"
                        />
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="submit"
                          disabled={addingColumn}
                          data-testid="matrix-submit-column-btn"
                          className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                        >
                          {addingColumn && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                          <span>{addingColumn ? 'Extracting…' : 'Extract Column'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddColumn(false);
                            setErrorMessage(null);
                          }}
                          aria-label="Cancel adding column"
                          className="p-1.5 text-ink-muted hover:text-ink rounded-lg hover:bg-recessed transition-colors"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>
            </>
          )}

          {errorMessage && (
            <div
              role="alert"
              data-testid="matrix-error-alert"
              className="text-[12px] text-signal-error bg-error-tint border border-error-border rounded-lg px-3 py-2"
            >
              {errorMessage}
            </div>
          )}
        </div>

        {/* Sub-mode Body */}
        {subMode === 'matrix' ? (
          <div className="overflow-auto max-h-[68vh]">
            {filteredRows.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-2">
                <p className="text-[13px] text-ink-muted">
                  No sources match the active filters.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setConfidenceFilter('all');
                    setTierFilter('all');
                    setFlaggedOnly(false);
                  }}
                  className="btn-subtle px-3 py-1.5 text-[12px] font-medium rounded-lg"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <table className="w-full border-collapse text-left min-w-[760px]">
                <thead className="sticky top-0 z-20">
                  <tr className="border-b border-hairline bg-desk">
                    <th
                      scope="col"
                      className="sticky left-0 z-30 bg-desk py-2.5 pl-5 pr-4 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-secondary w-[276px] min-w-[244px] border-r border-hairline sticky-col-shadow"
                    >
                      <button
                        type="button"
                        onClick={() => toggleSort('__source')}
                        className="inline-flex items-center gap-1.5 hover:text-ink transition-colors"
                      >
                        <span>Source &amp; Authority</span>
                        {sortBy?.key === '__source' ? (
                          sortBy.dir === 'asc' ? (
                            <ArrowUp className="w-3 h-3 text-accent" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-accent" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-45" />
                        )}
                      </button>
                    </th>
                    {activeMatrix.columns.map((col, colIdx) => (
                      <th
                        key={col.id}
                        scope="col"
                        className="py-2.5 px-3.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-secondary min-w-[195px] border-l border-hairline bg-desk"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleSort(col.id)}
                            title={col.description || `Sort by ${col.label}`}
                            className="inline-flex items-center gap-1 text-ink hover:text-accent transition-colors text-left min-w-0"
                          >
                            <span className="truncate">{col.label}</span>
                            {sortBy?.key === col.id ? (
                              sortBy.dir === 'asc' ? (
                                <ArrowUp className="w-3 h-3 text-accent shrink-0" />
                              ) : (
                                <ArrowDown className="w-3 h-3 text-accent shrink-0" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3 h-3 opacity-40 shrink-0" />
                            )}
                          </button>

                          <div className="inline-flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={colIdx === 0}
                              onClick={() => void handleMoveColumn(col.id, -1)}
                              title="Move column left"
                              aria-label={`Move ${col.label} left`}
                              className="p-0.5 text-ink-faint hover:text-ink disabled:opacity-25 rounded"
                            >
                              <ChevronLeft className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={colIdx === activeMatrix.columns.length - 1}
                              onClick={() => void handleMoveColumn(col.id, 1)}
                              title="Move column right"
                              aria-label={`Move ${col.label} right`}
                              className="p-0.5 text-ink-faint hover:text-ink disabled:opacity-25 rounded"
                            >
                              <ChevronRight className="w-3 h-3" />
                            </button>
                            {col.isCustom && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteColumn(col.id)}
                                title={`Delete custom column ${col.label}`}
                                aria-label={`Delete custom column ${col.label}`}
                                className="p-0.5 text-ink-faint hover:text-signal-error rounded"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline bg-paper">
                  {filteredRows.map(({ row, evidence }) => {
                    const domain = extractSourceLabel(evidence.url, evidence.title, evidence.provider);
                    const tierDisplay = getEpistemicTierDisplay(evidence.epistemicTier);
                    const stance = evidence.citationStance;
                    return (
                      <tr
                        key={row.evidenceId}
                        data-testid={`matrix-row-${row.evidenceId}`}
                        className="group align-top hover:bg-desk/50 transition-colors"
                      >
                        <td className="sticky left-0 z-10 bg-paper group-hover:bg-desk transition-colors py-3.5 pl-5 pr-4 border-r border-hairline sticky-col-shadow">
                          <div className="flex items-start gap-2.5">
                            <CitationBadge
                              evId={evidence.id}
                              variant="compact"
                              record={evidence}
                              citationCheck={citationMap.get(evidence.id)}
                              verdict={verdictMap.get(evidence.id)}
                              onInspect={onInspectEvidence}
                              className="mt-0.5 shrink-0"
                            />
                            <div className="min-w-0 space-y-1">
                              <button
                                type="button"
                                onClick={() => onInspectEvidence(evidence.id)}
                                className="text-left text-[12.5px] font-medium text-ink hover:text-accent leading-snug transition-colors"
                              >
                                {evidence.title}
                              </button>
                              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-ink-muted">
                                <SiteLogo url={evidence.url} label={domain} size="xs" />
                                <span>{domain}</span>
                                {(evidence.publicationYear || evidence.publishedDate) && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono tabular-nums">
                                      {evidence.publicationYear ?? evidence.publishedDate}
                                    </span>
                                  </>
                                )}
                              </div>
                              {(tierDisplay || (stance && (stance.supporting > 0 || stance.contrasting > 0))) && (
                                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                  {tierDisplay && (
                                    <span
                                      className={`inline-flex px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-medium ${tierDisplay.bg}`}
                                    >
                                      {tierDisplay.code}
                                    </span>
                                  )}
                                  {stance && stance.supporting > 0 && (
                                    <span className="font-mono text-[9.5px] text-signal-done">
                                      +{stance.supporting}
                                    </span>
                                  )}
                                  {stance && stance.contrasting > 0 && (
                                    <span className="font-mono text-[9.5px] text-signal-error">
                                      -{stance.contrasting}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        {activeMatrix.columns.map((col) => {
                          const cell: ExtractionMatrixCell = row.cells[col.id] ?? {
                            value: 'Not reported',
                            confidence: 'not_reported',
                          };
                          const cellKey = `${row.evidenceId}:${col.id}`;
                          const hasQuote = Boolean(cell.quote && cell.quote.trim().length > 0);
                          const isExpanded = Boolean(expandedCells[cellKey]);
                          const isNotReported = cell.confidence === 'not_reported';
                          const isEditingThis =
                            editingCell?.evidenceId === row.evidenceId &&
                            editingCell?.columnId === col.id;
                          const isReextracting = reextractingKey === cellKey;

                          return (
                            <td
                              key={col.id}
                              className="py-3.5 px-4 border-l border-hairline text-[12.5px] leading-relaxed group/cell"
                            >
                              {isEditingThis ? (
                                <div className="space-y-2">
                                  <textarea
                                    rows={3}
                                    value={editingCell.value}
                                    onChange={(e) =>
                                      setEditingCell((prev) =>
                                        prev ? { ...prev, value: e.target.value } : prev,
                                      )
                                    }
                                    autoFocus
                                    className="w-full px-2.5 py-1.5 text-[12px] text-ink bg-desk border border-accent rounded-lg focus:outline-none"
                                  />
                                  <div className="flex items-center justify-between gap-1.5">
                                    <CustomSelect<ExtractionMatrixCell['confidence']>
                                      ariaLabel="Cell confidence"
                                      value={editingCell.confidence}
                                      onChange={(val) =>
                                        setEditingCell((prev) =>
                                          prev ? { ...prev, confidence: val } : prev,
                                        )
                                      }
                                      size="xs"
                                      minMenuWidth="w-36"
                                      options={[
                                        { value: 'high', label: 'High' },
                                        { value: 'medium', label: 'Medium' },
                                        { value: 'low', label: 'Low' },
                                        { value: 'not_reported', label: 'Not reported' },
                                      ]}
                                    />
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => setEditingCell(null)}
                                        className="px-2 py-1 text-[11px] text-ink-muted hover:text-ink rounded"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        disabled={savingCell}
                                        onClick={() => void handleSaveCellEdit()}
                                        className="btn-ink px-2.5 py-1 text-[11px] font-medium rounded-md disabled:opacity-50"
                                      >
                                        {savingCell ? 'Saving…' : 'Lock'}
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenCellSource(evidence, cell)}
                                    title={
                                      evidence.vaultDocId
                                        ? 'Click to jump to highlighted PDF passage'
                                        : 'Click to inspect supporting source dossier'
                                    }
                                    className={`text-left w-full hover:text-accent transition-colors ${
                                      isNotReported ? 'text-ink-faint italic' : 'text-ink-secondary'
                                    }`}
                                  >
                                    {cell.value}
                                  </button>

                                  <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[11px]">
                                    <div className="flex items-center gap-1.5">
                                      <span className={`font-mono ${CONFIDENCE_TONE[cell.confidence]}`}>
                                        {CONFIDENCE_LABEL[cell.confidence]}
                                      </span>
                                      {cell.humanVerified && (
                                        <span
                                          title="Human-verified and locked"
                                          data-testid={`matrix-cell-locked-${row.evidenceId}-${col.id}`}
                                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-done-tint border border-done-border text-signal-done font-mono text-[9.5px]"
                                        >
                                          <Lock className="w-2.5 h-2.5" aria-hidden="true" />
                                          Verified
                                        </span>
                                      )}
                                      {cell.sourcePage && (
                                        <span className="font-mono text-[10px] text-ink-faint">
                                          p.{cell.sourcePage}
                                        </span>
                                      )}
                                    </div>

                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingCell({
                                            evidenceId: row.evidenceId,
                                            columnId: col.id,
                                            value: cell.value,
                                            confidence: cell.confidence,
                                          })
                                        }
                                        title="Edit & lock cell value"
                                        aria-label={`Edit cell ${col.label} for ${evidence.id}`}
                                        className="p-1 text-ink-faint hover:text-ink rounded opacity-60 group-hover/cell:opacity-100 transition-opacity"
                                      >
                                        <Pencil className="w-3 h-3" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={Boolean(reextractingKey)}
                                        onClick={() => void handleReextractCell(row.evidenceId, col.id)}
                                        title="Re-extract single cell from full text"
                                        aria-label={`Re-extract cell ${col.label} for ${evidence.id}`}
                                        className="p-1 text-ink-faint hover:text-accent rounded opacity-60 group-hover/cell:opacity-100 transition-opacity disabled:opacity-40"
                                      >
                                        <RefreshCw
                                          className={`w-3 h-3 ${isReextracting ? 'animate-spin text-accent' : ''}`}
                                        />
                                      </button>
                                      {hasQuote && (
                                        <button
                                          type="button"
                                          onClick={() => toggleQuote(cellKey)}
                                          aria-expanded={isExpanded}
                                          data-testid={`matrix-quote-toggle-${row.evidenceId}-${col.id}`}
                                          className="inline-flex items-center gap-0.5 text-ink-muted hover:text-ink transition-colors whitespace-nowrap"
                                        >
                                          <Quote className="w-3 h-3" aria-hidden="true" />
                                          {isExpanded ? (
                                            <ChevronDown className="w-3 h-3" aria-hidden="true" />
                                          ) : (
                                            <ChevronRight className="w-3 h-3" aria-hidden="true" />
                                          )}
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  <AnimatePresence initial={false}>
                                    {hasQuote && isExpanded && (
                                      <motion.div
                                        initial={{ opacity: 0, height: 0 }}
                                        animate={{ opacity: 1, height: 'auto' }}
                                        exit={{ opacity: 0, height: 0 }}
                                        transition={COUNCIL_MOTION.springTactile}
                                        className="overflow-hidden"
                                      >
                                        <blockquote className="mt-2 pt-2 border-t border-hairline font-editorial text-[12px] text-ink-secondary leading-relaxed space-y-1.5">
                                          <p>“{cell.quote}”</p>
                                          <button
                                            type="button"
                                            onClick={() => handleOpenCellSource(evidence, cell)}
                                            className="inline-flex items-center gap-1 font-sans text-[11px] font-medium text-accent hover:underline"
                                          >
                                            <BookOpen className="w-3 h-3" aria-hidden="true" />
                                            {evidence.vaultDocId
                                              ? 'Jump to PDF passage'
                                              : 'Open Source Dossier'}
                                          </button>
                                        </blockquote>
                                      </motion.div>
                                    )}
                                  </AnimatePresence>
                                </>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        ) : (
          /* PRISMA Systematic Review Screening sub-mode */
          <div className="p-5 space-y-5 bg-paper" data-testid="prisma-screening-view">
            {/* Criteria + AI Screen bar */}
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
                  onChange={(e) => setInclusionCriteria(e.target.value)}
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
                  onChange={(e) => setExclusionCriteria(e.target.value)}
                  className="w-full px-3 py-2 text-[12.5px] text-ink bg-desk border border-hairline rounded-xl focus:outline-none focus:bg-paper focus:border-accent"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] tabular-nums">
                <span className="px-2.5 py-1 rounded-lg bg-desk border border-hairline text-ink">
                  Identified: {prismaCounts.identified}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-desk border border-hairline text-ink-secondary">
                  Screened: {prismaCounts.screened}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-done-tint border border-done-border text-signal-done font-medium">
                  Included: {prismaCounts.included}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-error-tint border border-error-border text-signal-error">
                  Excluded: {prismaCounts.excluded}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-warn-tint border border-warn-border text-signal-warn">
                  Maybe: {prismaCounts.maybe}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowPrismaDiagram((v) => !v)}
                  className="btn-subtle px-2.5 py-1.5 text-[12px] font-medium rounded-lg"
                >
                  {showPrismaDiagram ? 'Hide Flow Diagram' : 'Show PRISMA Diagram'}
                </button>
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  disabled={screeningBusy}
                  data-testid="prisma-screen-ai-btn"
                  onClick={() => void handleRunPrismaScreening()}
                  className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50"
                >
                  {screeningBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{screeningBusy ? 'Screening papers…' : 'Screen Papers with AI'}</span>
                </motion.button>
              </div>
            </div>

            {showPrismaDiagram && (
              <div className="rounded-xl border border-hairline overflow-hidden bg-desk">
                <VisualRenderer
                  spec={prismaFlowSpec}
                  onInspectEvidence={onInspectEvidence}
                  showFooter={false}
                />
              </div>
            )}

            {/* Per-row Screening Decisions */}
            <div className="overflow-x-auto rounded-xl border border-hairline">
              <table className="w-full border-collapse text-left min-w-[680px]">
                <thead>
                  <tr className="border-b border-hairline bg-desk text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
                    <th className="py-2.5 px-4">Study / Source</th>
                    <th className="py-2.5 px-3 w-[230px]">Decision</th>
                    <th className="py-2.5 px-4">Rationale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline bg-paper">
                  {session.evidence.map((ev) => {
                    const rec = prismaRecordMap.get(ev.id);
                    const decision: PrismaDecision = rec?.decision ?? 'unscreened';
                    const isEditingReason = editingReasonId === ev.id;
                    return (
                      <tr key={ev.id} className="align-top text-[12.5px]">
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
                            <div className="min-w-0">
                              <div className="font-medium text-ink leading-snug">{ev.title}</div>
                              <div className="text-[11px] text-ink-muted">
                                {extractSourceLabel(ev.url, ev.title, ev.provider)}
                                {ev.publicationYear ? ` · ${ev.publicationYear}` : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline gap-0.5">
                            {(
                              [
                                { id: 'include' as const, label: 'Include', Icon: CheckCircle2, activeCls: 'bg-done-tint text-signal-done border-done-border' },
                                { id: 'maybe' as const, label: 'Maybe', Icon: HelpCircle, activeCls: 'bg-warn-tint text-signal-warn border-warn-border' },
                                { id: 'exclude' as const, label: 'Exclude', Icon: XCircle, activeCls: 'bg-error-tint text-signal-error border-error-border' },
                              ] as const
                            ).map(({ id, label, Icon, activeCls }) => {
                              const active = decision === id;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  data-testid={`prisma-decision-${ev.id}-${id}`}
                                  onClick={() =>
                                    void handlePrismaOverride(ev.id, id, rec?.reason)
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
                            <div className="mt-1 font-mono text-[10px] text-accent">
                              Human override
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-ink-secondary">
                          {isEditingReason ? (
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
                                onClick={() =>
                                  void handlePrismaOverride(
                                    ev.id,
                                    decision === 'unscreened' ? 'maybe' : decision,
                                    reasonDraft.trim(),
                                  )
                                }
                                className="btn-ink px-2.5 py-1 text-[11px] rounded-md"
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
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
