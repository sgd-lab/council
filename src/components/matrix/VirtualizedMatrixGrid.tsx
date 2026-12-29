import { memo, useCallback, useEffect, useState } from 'react';
import { useToastManager } from '../ui/toast';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Lock,
  Pencil,
  Quote,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { BooksMethodIcon, BrainResearchIcon } from '../icons';
import type {
  CitationCheck,
  CitationVerdict,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  PrismaDecision,
} from '../../council/types';
import { getEpistemicTierDisplay } from '../../council/citationStatus';
import { extractSourceLabel } from '../../council/markdownBridge';
import { COUNCIL_MOTION } from '../../design/motion';
import { CitationBadge } from '../CitationBadge';
import { OptionSelect } from '../ui';
import { SiteLogo } from '../SiteLogo';
import {
  CONFIDENCE_LABEL,
  CONFIDENCE_TONE,
  type ActiveLearningCandidate,
  type EditingCellState,
  type ExtractionCellWithStatus,
  type MatrixRowEntry,
} from './matrixTypes';
import { useVirtualRows } from './useVirtualRows';

interface VirtualizedMatrixGridProps {
  matrix: EvidenceExtractionMatrix;
  rows: MatrixRowEntry[];
  citationMap: Map<string, CitationCheck>;
  verdictMap: Map<string, CitationVerdict>;
  decisionMap: Map<string, PrismaDecision>;
  priorityMap: Map<string, ActiveLearningCandidate>;
  activeRowIndex: number;
  sortBy: { key: string; dir: 'asc' | 'desc' } | null;
  editingCell: EditingCellState | null;
  savingCell: boolean;
  reextractingKey: string | null;
  expandedCells: Record<string, boolean>;
  onSelectRow: (index: number) => void;
  onToggleSort: (key: string) => void;
  onMoveColumn: (columnId: string, delta: -1 | 1) => void;
  onDeleteColumn: (columnId: string) => void;
  onInspectEvidence: (evidenceId: string) => void;
  onOpenCellSource: (evidence: EvidenceRecord, cell: ExtractionMatrixCell) => void;
  onStartEditCell: (cell: EditingCellState) => void;
  onChangeEditCell: (updater: (prev: EditingCellState | null) => EditingCellState | null) => void;
  onCancelEditCell: () => void;
  onSaveEditCell: () => void;
  onRetryCell: (evidenceId: string, columnId: string) => void;
  onToggleQuote: (cellKey: string) => void;
  onQuickTriage: (evidenceId: string, decision: Exclude<PrismaDecision, 'unscreened'>) => void;
  onClearFilters: () => void;
}

const DECISION_BADGE: Record<
  Exclude<PrismaDecision, 'unscreened'>,
  { label: string; keyHint: string; className: string }
> = {
  include: {
    label: 'Include',
    keyHint: 'I',
    className: 'bg-done-tint border-done-border text-signal-done',
  },
  exclude: {
    label: 'Exclude',
    keyHint: 'E',
    className: 'bg-error-tint border-error-border text-signal-error',
  },
  maybe: {
    label: 'Maybe',
    keyHint: 'M',
    className: 'bg-warn-tint border-warn-border text-signal-warn',
  },
};

export const VirtualizedMatrixGrid = memo(function VirtualizedMatrixGrid({
  matrix,
  rows,
  citationMap,
  verdictMap,
  decisionMap,
  priorityMap,
  activeRowIndex,
  sortBy,
  editingCell,
  savingCell,
  reextractingKey,
  expandedCells,
  onSelectRow,
  onToggleSort,
  onMoveColumn,
  onDeleteColumn,
  onInspectEvidence,
  onOpenCellSource,
  onStartEditCell,
  onChangeEditCell,
  onCancelEditCell,
  onSaveEditCell,
  onRetryCell,
  onToggleQuote,
  onQuickTriage,
  onClearFilters,
}: VirtualizedMatrixGridProps) {
  const virtual = useVirtualRows({
    totalCount: rows.length,
    estimatedRowHeight: 112,
    overscan: 6,
    defaultViewportHeight: 620,
  });

  const toastManager = useToastManager();
  const [scrolledX, setScrolledX] = useState(false);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const [focusedCell, setFocusedCell] = useState<{ evidenceId: string; columnId: string } | null>(null);
  const [hoveredCellPreview, setHoveredCellPreview] = useState<{
    colLabel: string;
    sourceTitle: string;
    value: string;
    quote?: string;
    page?: number | null;
  } | null>(null);

  const handleViewportScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      virtual.onScroll(e);
      const nextScrolled = e.currentTarget.scrollLeft > 2;
      setScrolledX((prev) => (prev === nextScrolled ? prev : nextScrolled));
    },
    [virtual],
  );

  const handleAutoFitColumn = useCallback(
    (colId: string, colLabel: string) => {
      let maxChars = colLabel.length;
      for (const r of rows.slice(0, 60)) {
        const val = r.row.cells[colId]?.value ?? '';
        if (val.length > maxChars) maxChars = val.length;
      }
      const fitted = Math.max(180, Math.min(420, Math.round(maxChars * 6.4 + 48)));
      setColWidths((prev) => ({ ...prev, [colId]: fitted }));
    },
    [rows],
  );

  const handleTableKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        const activeEntry = rows[activeRowIndex];
        if (!activeEntry) return;
        let text = '';
        if (focusedCell && focusedCell.evidenceId === activeEntry.row.evidenceId) {
          text = activeEntry.row.cells[focusedCell.columnId]?.value ?? '';
        } else {
          const vals = [
            activeEntry.evidence.title,
            ...matrix.columns.map((c) => activeEntry.row.cells[c.id]?.value ?? ''),
          ];
          text = vals.join('\t');
        }
        if (text && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          e.preventDefault();
          void navigator.clipboard.writeText(text).then(() => {
            toastManager.add({ title: focusedCell ? 'Copied cell value' : 'Copied row as TSV', type: 'success' });
          });
        }
        return;
      }
      if (!focusedCell) return;
      const entry = rows.find((r) => r.row.evidenceId === focusedCell.evidenceId);
      if (!entry) return;
      const cell = entry.row.cells[focusedCell.columnId];
      if (!cell) return;
      if (e.key === 'Enter' && !editingCell) {
        e.preventDefault();
        onStartEditCell({
          evidenceId: focusedCell.evidenceId,
          columnId: focusedCell.columnId,
          value: cell.value,
          confidence: cell.confidence,
        });
      } else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !editingCell) {
        e.preventDefault();
        onRetryCell(focusedCell.evidenceId, focusedCell.columnId);
      } else if (e.key.toLowerCase() === 'l' && !e.metaKey && !e.ctrlKey && editingCell) {
        e.preventDefault();
        onSaveEditCell();
      }
    },
    [rows, activeRowIndex, focusedCell, matrix.columns, editingCell, onStartEditCell, onRetryCell, onSaveEditCell, toastManager],
  );

  useEffect(() => {
    if (activeRowIndex >= 0 && activeRowIndex < rows.length) {
      virtual.scrollToRow(activeRowIndex, 'auto');
    }
  }, [activeRowIndex, rows.length, virtual.scrollToRow]);

  if (rows.length === 0) {
    return (
      <div className="px-6 py-12 text-center space-y-2">
        <p className="text-[13px] text-ink-muted">No sources match the active filters.</p>
        <button
          type="button"
          onClick={onClearFilters}
          className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-3 py-1.5 text-[12px] font-medium rounded-lg"
        >
          Clear filters
        </button>
      </div>
    );
  }

  const visibleSlice =
    virtual.endIndex >= virtual.startIndex
      ? rows.slice(virtual.startIndex, virtual.endIndex + 1)
      : [];
  const totalCols = matrix.columns.length + 1;

  return (
    <div className="flex flex-col">
      <div className="px-5 py-1.5 border-b border-hairline bg-desk/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
          <span>
            Rows {virtual.startIndex + 1}–{Math.max(virtual.startIndex + 1, virtual.endIndex + 1)} of{' '}
            {rows.length}
          </span>
          <span aria-hidden="true">·</span>
          <span>Rendering {visibleSlice.length} virtualized rows</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <kbd className="px-1.5 py-0.5 rounded bg-paper border border-hairline font-mono text-[10px] text-ink">
              ↑/↓
            </kbd>
            <span>Navigate</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="px-1.5 py-0.5 rounded bg-done-tint border border-done-border font-mono text-[10px] text-signal-done">
              I
            </kbd>
            <span>Include</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="px-1.5 py-0.5 rounded bg-error-tint border border-error-border font-mono text-[10px] text-signal-error">
              E
            </kbd>
            <span>Exclude</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="px-1.5 py-0.5 rounded bg-warn-tint border border-warn-border font-mono text-[10px] text-signal-warn">
              M
            </kbd>
            <span>Maybe</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="px-1.5 py-0.5 rounded bg-paper border border-hairline font-mono text-[10px] text-ink">
              Enter/R/⌘C
            </kbd>
            <span>Edit · Retry · TSV</span>
          </span>
        </div>
      </div>

      <div
        ref={virtual.containerRef}
        onScroll={handleViewportScroll}
        onKeyDown={handleTableKeyDown}
        tabIndex={0}
        data-scrolled-x={scrolledX ? 'true' : 'false'}
        data-testid="virtualized-matrix-viewport"
        className="virtualized-scroller overflow-auto max-h-[68vh] focus:outline-none"
      >
        <table className="w-full border-collapse text-left min-w-[780px]">
          <thead className="sticky top-0 z-20">
            <tr className="border-b border-hairline bg-desk">
              <th
                scope="col"
                className={`sticky left-0 z-30 bg-desk py-2.5 pl-5 pr-4 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-secondary w-[292px] min-w-[260px] border-r border-hairline transition-shadow ${scrolledX ? "shadow-[6px_0_14px_-4px_rgba(24,22,19,0.16)]" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => onToggleSort('__source')}
                  className="inline-flex items-center gap-1.5 hover:text-ink transition-colors"
                >
                  <span>Source &amp; Triage</span>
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
              {matrix.columns.map((col, colIdx) => (
                <th
                  key={col.id}
                  scope="col"
                  style={colWidths[col.id] ? { width: colWidths[col.id], minWidth: colWidths[col.id] } : undefined}
                  className="relative py-2.5 px-3.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-secondary min-w-[205px] border-l border-hairline bg-desk"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => onToggleSort(col.id)}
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
                        onClick={() => onMoveColumn(col.id, -1)}
                        title="Move column left"
                        aria-label={`Move ${col.label} left`}
                        className="p-0.5 text-ink-faint hover:text-ink disabled:opacity-25 rounded"
                      >
                        <ChevronLeft className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={colIdx === matrix.columns.length - 1}
                        onClick={() => onMoveColumn(col.id, 1)}
                        title="Move column right"
                        aria-label={`Move ${col.label} right`}
                        className="p-0.5 text-ink-faint hover:text-ink disabled:opacity-25 rounded"
                      >
                        <ChevronRight className="w-3 h-3" />
                      </button>
                      {col.isCustom && (
                        <button
                          type="button"
                          onClick={() => onDeleteColumn(col.id)}
                          title={`Delete custom column ${col.label}`}
                          aria-label={`Delete custom column ${col.label}`}
                          className="p-0.5 text-ink-faint hover:text-signal-error rounded"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    title="Double-click to auto-fit column width"
                    onDoubleClick={() => handleAutoFitColumn(col.id, col.label)}
                    className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-accent/40 transition-colors"
                  />
                </th>
              ))}
            </tr>
          </thead>

          <tbody className="divide-y divide-hairline bg-paper">
            {virtual.topSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td colSpan={totalCols} style={{ height: virtual.topSpacerHeight, padding: 0 }} />
              </tr>
            )}

            {visibleSlice.map(({ row, evidence }, sliceOffset) => {
              const absoluteIndex = virtual.startIndex + sliceOffset;
              const isActiveRow = absoluteIndex === activeRowIndex;
              const domain = extractSourceLabel(evidence.url, evidence.title, evidence.provider);
              const tierDisplay = getEpistemicTierDisplay(evidence.epistemicTier);
              const stance = evidence.citationStance;
              const decision = decisionMap.get(evidence.id) ?? 'unscreened';
              const priority = priorityMap.get(evidence.id);

              return (
                <tr
                  key={row.evidenceId}
                  data-testid={`matrix-row-${row.evidenceId}`}
                  data-active-row={isActiveRow ? 'true' : 'false'}
                  onClick={() => onSelectRow(absoluteIndex)}
                  className={`group align-top transition-colors ${
                    isActiveRow ? 'bg-accent-tint/45' : 'hover:bg-desk/50'
                  }`}
                >
                  <td
                    className={`sticky left-0 z-10 transition-[background-color,box-shadow] py-3.5 pl-5 pr-4 border-r border-hairline ${scrolledX ? 'shadow-[6px_0_14px_-4px_rgba(24,22,19,0.14)]' : ''} ${
                      isActiveRow
                        ? 'bg-paper ring-1 ring-inset ring-accent/50'
                        : 'bg-paper group-hover:bg-desk'
                    }`}
                  >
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
                      <div className="min-w-0 space-y-1 flex-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectEvidence(evidence.id);
                          }}
                          className="text-left text-[12.5px] font-medium text-ink hover:text-accent leading-snug transition-colors line-clamp-2"
                        >
                          {evidence.title}
                        </button>

                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-ink-muted">
                          <SiteLogo url={evidence.url} label={domain} size="xs" />
                          <span className="truncate max-w-[140px]">{domain}</span>
                          {(evidence.publicationYear || evidence.publishedDate) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {evidence.publicationYear ?? evidence.publishedDate}
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          {tierDisplay && (
                            <span
                              className={`inline-flex px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-medium ${tierDisplay.bg}`}
                            >
                              {tierDisplay.code}
                            </span>
                          )}
                          {priority && (
                            <span
                              title={`Active-learning rank #${priority.rank} · relevance ${Math.round(priority.relevanceProbability * 100)}%`}
                              data-testid={`matrix-al-score-${evidence.id}`}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-accent/30 bg-accent-tint text-accent font-mono text-[9.5px] tabular-nums"
                            >
                              <BrainResearchIcon className="w-2.5 h-2.5" aria-hidden="true" />
                              {Math.round(priority.relevanceProbability * 100)}%
                            </span>
                          )}
                          {decision !== 'unscreened' && (
                            <span
                              className={`inline-flex px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-medium ${DECISION_BADGE[decision].className}`}
                            >
                              {DECISION_BADGE[decision].label}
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

                        <div className="flex items-center gap-1 pt-0.5 opacity-75 group-hover:opacity-100 transition-opacity">
                          {(['include', 'exclude', 'maybe'] as const).map((choice) => {
                            const meta = DECISION_BADGE[choice];
                            const selected = decision === choice;
                            return (
                              <button
                                key={choice}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onQuickTriage(evidence.id, choice);
                                }}
                                title={`${meta.label} (${meta.keyHint})`}
                                className={`px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-medium transition-colors ${
                                  selected
                                    ? meta.className
                                    : 'bg-desk border-hairline text-ink-muted hover:text-ink'
                                }`}
                              >
                                {meta.keyHint}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </td>

                  {matrix.columns.map((col) => {
                    const cell: ExtractionCellWithStatus = (row.cells[col.id] as
                      | ExtractionCellWithStatus
                      | undefined) ?? {
                      value: 'Not reported',
                      confidence: 'not_reported',
                    };
                    const cellKey = `${row.evidenceId}:${col.id}`;
                    const hasQuote = Boolean(cell.quote && cell.quote.trim().length > 0);
                    const isExpanded = Boolean(expandedCells[cellKey]);
                    const isExtractionFailed = cell.status === 'extraction_failed';
                    const isNotReported = !isExtractionFailed && cell.confidence === 'not_reported';
                    const isEditingThis =
                      editingCell?.evidenceId === row.evidenceId &&
                      editingCell?.columnId === col.id;
                    const isReextracting = reextractingKey === cellKey;

                    const isFocusedCell =
                      focusedCell?.evidenceId === row.evidenceId && focusedCell?.columnId === col.id;
                    return (
                      <td
                        key={col.id}
                        onClick={() => setFocusedCell({ evidenceId: row.evidenceId, columnId: col.id })}
                        onMouseEnter={() => {
                          if (!isNotReported && (cell.value.length > 72 || hasQuote)) {
                            setHoveredCellPreview({
                              colLabel: col.label,
                              sourceTitle: evidence.title,
                              value: cell.value,
                              quote: cell.quote,
                              page: cell.sourcePage,
                            });
                          }
                        }}
                        onMouseLeave={() => setHoveredCellPreview(null)}
                        className={`py-3.5 px-4 border-l border-hairline text-[12.5px] leading-relaxed group/cell ${
                          isExtractionFailed ? 'bg-error-tint/35' : ''
                        } ${isFocusedCell ? 'ring-1 ring-inset ring-accent/60 bg-accent-tint/20' : ''}`}
                      >
                        {isEditingThis ? (
                          <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
                            <textarea
                              rows={3}
                              value={editingCell.value}
                              onChange={(e) =>
                                onChangeEditCell((prev) =>
                                  prev ? { ...prev, value: e.target.value } : prev,
                                )
                              }
                              autoFocus
                              className="w-full px-2.5 py-1.5 text-[12px] text-ink bg-desk border border-accent rounded-lg focus:outline-none"
                            />
                            <div className="flex items-center justify-between gap-1.5">
                              <OptionSelect<ExtractionMatrixCell['confidence']>
                                ariaLabel="Cell confidence"
                                value={editingCell.confidence}
                                onChange={(val) =>
                                  onChangeEditCell((prev) =>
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
                                  onClick={onCancelEditCell}
                                  className="px-2 py-1 text-[11px] text-ink-muted hover:text-ink rounded"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={savingCell}
                                  onClick={onSaveEditCell}
                                  className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 text-[11px] font-medium rounded-md disabled:opacity-50"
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
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenCellSource(evidence, cell);
                              }}
                              title={
                                isExtractionFailed
                                  ? cell.error
                                    ? `Extraction failed: ${cell.error}`
                                    : 'Extraction failed'
                                  : evidence.vaultDocId
                                    ? 'Click to jump to highlighted PDF passage'
                                    : 'Click to inspect supporting source dossier'
                              }
                              className={`text-left w-full hover:text-accent transition-colors ${
                                isExtractionFailed
                                  ? 'text-signal-error italic'
                                  : isNotReported
                                    ? 'text-ink-faint italic'
                                    : 'text-ink-secondary'
                              }`}
                            >
                              {isExtractionFailed ? 'Extraction failed' : cell.value}
                            </button>

                            {isExtractionFailed && cell.error && (
                              <p className="mt-1 text-[10.5px] text-signal-error/85 line-clamp-2">
                                {cell.error}
                              </p>
                            )}

                            <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[11px]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {isExtractionFailed ? (
                                  <span
                                    data-testid={`matrix-cell-failed-${row.evidenceId}-${col.id}`}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-error-tint border border-error-border font-mono text-[9.5px] text-signal-error"
                                    title={cell.error}
                                  >
                                    <AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" />
                                    extraction_failed
                                  </span>
                                ) : (
                                  <span className={`font-mono ${CONFIDENCE_TONE[cell.confidence]}`}>
                                    {CONFIDENCE_LABEL[cell.confidence]}
                                  </span>
                                )}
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

                              <div
                                className="inline-flex items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {isExtractionFailed && (
                                  <button
                                    type="button"
                                    disabled={Boolean(reextractingKey)}
                                    onClick={() => onRetryCell(row.evidenceId, col.id)}
                                    data-testid={`matrix-cell-retry-${row.evidenceId}-${col.id}`}
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-error-border bg-error-tint text-signal-error text-[10px] font-medium hover:opacity-90 disabled:opacity-40"
                                  >
                                    <RotateCcw
                                      className={`w-2.5 h-2.5 ${isReextracting ? 'council-spinner-step' : ''}`}
                                      aria-hidden="true"
                                    />
                                    Retry
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    onStartEditCell({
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
                                {!isExtractionFailed && (
                                  <button
                                    type="button"
                                    disabled={Boolean(reextractingKey)}
                                    onClick={() => onRetryCell(row.evidenceId, col.id)}
                                    title="Re-extract single cell from full text"
                                    aria-label={`Re-extract cell ${col.label} for ${evidence.id}`}
                                    className="p-1 text-ink-faint hover:text-accent rounded opacity-60 group-hover/cell:opacity-100 transition-opacity disabled:opacity-40"
                                  >
                                    <RefreshCw
                                      className={`w-3 h-3 ${isReextracting ? 'council-spinner-step text-accent' : ''}`}
                                    />
                                  </button>
                                )}
                                {hasQuote && (
                                  <button
                                    type="button"
                                    onClick={() => onToggleQuote(cellKey)}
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
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenCellSource(evidence, cell);
                                      }}
                                      className="inline-flex items-center gap-1 font-sans text-[11px] font-medium text-accent hover:underline"
                                    >
                                      <BooksMethodIcon className="w-3 h-3" aria-hidden="true" />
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

            {virtual.bottomSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td colSpan={totalCols} style={{ height: virtual.bottomSpacerHeight, padding: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {hoveredCellPreview && (
        <div
          data-testid="matrix-cell-hover-reader"
          className="px-5 py-2 border-t border-hairline bg-desk/95 text-[11.5px] text-ink flex items-start justify-between gap-3"
        >
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[10.5px] font-mono text-ink-muted">
              <span className="font-semibold text-accent">{hoveredCellPreview.colLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{hoveredCellPreview.sourceTitle}</span>
              {hoveredCellPreview.page ? <span>· p.{hoveredCellPreview.page}</span> : null}
            </div>
            <p className="text-ink leading-snug line-clamp-2">{hoveredCellPreview.value}</p>
            {hoveredCellPreview.quote && (
              <p className="text-[11px] font-editorial italic text-ink-secondary line-clamp-1">
                “{hoveredCellPreview.quote}”
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
