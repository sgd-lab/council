import { memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  Plus,
  Quote,
  RefreshCw,
  Search,
  Table2,
  X,
} from 'lucide-react';
import type {
  CitationCheck,
  CitationVerdict,
  CouncilSession,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
} from '../council/types';
import { buildFallbackExtractionMatrix } from '../council/scholarlyExport';
import { extractSourceLabel } from '../council/markdownBridge';
import { councilClient } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';
import { SiteLogo } from './SiteLogo';
import { CitationBadge } from './CitationBadge';

interface ExtractionMatrixPanelProps {
  session: CouncilSession;
  onInspectEvidence: (evidenceId: string) => void;
  onOpenOverview?: () => void;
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

export const ExtractionMatrixPanel = memo(function ExtractionMatrixPanel({
  session,
  onInspectEvidence,
  onOpenOverview,
}: ExtractionMatrixPanelProps) {
  const [localMatrix, setLocalMatrix] = useState<EvidenceExtractionMatrix | null>(
    session.extractionMatrix ?? null,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddColumn, setShowAddColumn] = useState(false);
  const [columnLabel, setColumnLabel] = useState('');
  const [columnDescription, setColumnDescription] = useState('');
  const [addingColumn, setAddingColumn] = useState(false);
  const [extractingAll, setExtractingAll] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [expandedCells, setExpandedCells] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setLocalMatrix(session.extractionMatrix ?? null);
  }, [session.id, session.extractionMatrix]);

  useEffect(() => {
    setSearchQuery('');
    setShowAddColumn(false);
    setColumnLabel('');
    setColumnDescription('');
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
    const citMap = new Map<string, CitationCheck>();
    const vMap = new Map<string, CitationVerdict>();
    for (const c of session.citations) {
      if (!citMap.has(c.evidenceId)) citMap.set(c.evidenceId, c);
      if (!vMap.has(c.evidenceId)) vMap.set(c.evidenceId, c.verdict);
    }
    return { evidenceMap: evMap, citationMap: citMap, verdictMap: vMap };
  }, [session.evidence, session.citations]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const joined = activeMatrix.rows
      .map((row) => ({
        row,
        evidence: evidenceMap.get(row.evidenceId),
      }))
      .filter((entry): entry is { row: typeof activeMatrix.rows[number]; evidence: EvidenceRecord } =>
        Boolean(entry.evidence),
      );

    if (!q) return joined;

    return joined.filter(({ row, evidence }) => {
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
  }, [activeMatrix, evidenceMap, searchQuery]);

  const toggleQuote = (cellKey: string) => {
    setExpandedCells((prev) => ({ ...prev, [cellKey]: !prev[cellKey] }));
  };

  const handleExtractAll = async () => {
    if (extractingAll || session.evidence.length === 0) return;
    setExtractingAll(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.extractMatrix(session.id);
      setLocalMatrix(res.matrix);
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
      setColumnLabel('');
      setColumnDescription('');
      setShowAddColumn(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to extract custom column.');
    } finally {
      setAddingColumn(false);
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
              Send a research prompt in the left chat studio to harvest papers, regulatory filings, and web sources into a structured, CSV-exportable extraction table.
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
      <div className="max-w-[1280px] mx-auto paper-sheet rounded-2xl overflow-hidden flex flex-col">
        {/* Matrix Header & Controls */}
        <div className="px-5 py-4 border-b border-hairline space-y-3 bg-paper">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <h2 className="font-editorial text-[19px] font-semibold text-ink leading-snug">
                Evidence Extraction Matrix
              </h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-muted tabular-nums">
                <span>{activeMatrix.rows.length} sources</span>
                <span aria-hidden="true">·</span>
                <span>{activeMatrix.columns.length} structured columns</span>
                {activeMatrix.model && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[11px]">{activeMatrix.model}</span>
                  </>
                )}
              </div>
            </div>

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

              <a
                href={councilClient.getExportUrl(session.id, 'csv')}
                download={`${session.id}-matrix.csv`}
                data-testid="matrix-export-csv-link"
                className="btn-subtle inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Export .csv</span>
              </a>
            </div>
          </div>

          {/* Search Bar & Column Helper */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-md">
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
                placeholder="Filter by source, author, DOI, or extracted finding (/)…"
                className="w-full pl-8 pr-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint bg-desk border border-hairline rounded-lg focus:outline-none focus:bg-paper focus:border-accent transition-colors"
              />
            </div>

            <div className="text-[11.5px] text-ink-muted tabular-nums">
              {searchQuery.trim()
                ? `Showing ${filteredRows.length} of ${activeMatrix.rows.length} sources`
                : 'Hover any [##] citation to preview · Click Quote to expand verbatim text'}
            </div>
          </div>

          {/* Crisp Animated Custom Column Creation Bar */}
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
                      placeholder="e.g., 2030 Target Metric, Sample Size, Geographic Scope"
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
                      placeholder="Specific numbers, dates, or criteria to extract from each source"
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
                      <span>{addingColumn ? 'Extracting across sources…' : 'Extract Column'}</span>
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

        {/* Structured Extraction Table with Sticky Header & Sticky Source Column */}
        <div className="overflow-auto max-h-[68vh]">
          {filteredRows.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-2">
              <p className="text-[13px] text-ink-muted">
                No sources match <span className="font-medium text-ink">“{searchQuery}”</span>.
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="btn-subtle px-3 py-1.5 text-[12px] font-medium rounded-lg"
              >
                Clear search
              </button>
            </div>
          ) : (
            <table className="w-full border-collapse text-left min-w-[740px]">
              <thead className="sticky top-0 z-20">
                <tr className="border-b border-hairline bg-desk">
                  <th
                    scope="col"
                    className="sticky left-0 z-30 bg-desk py-2.5 pl-5 pr-4 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-secondary w-[256px] min-w-[228px] border-r border-hairline sticky-col-shadow"
                  >
                    Source &amp; Metadata
                  </th>
                  {activeMatrix.columns.map((col) => (
                    <th
                      key={col.id}
                      scope="col"
                      className="py-2.5 px-3.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-secondary min-w-[175px] border-l border-hairline bg-desk"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-ink">{col.label}</span>
                        {col.isCustom && (
                          <span className="font-mono text-[10px] font-normal normal-case tracking-normal text-accent">
                            Custom
                          </span>
                        )}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline bg-paper">
                {filteredRows.map(({ row, evidence }) => {
                  const domain = extractSourceLabel(evidence.url, evidence.title, evidence.provider);
                  return (
                    <tr
                      key={row.evidenceId}
                      data-testid={`matrix-row-${row.evidenceId}`}
                      className="group align-top hover:bg-desk/50 transition-colors"
                    >
                      {/* Pinned Source Identification Cell */}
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
                              {typeof evidence.citationCount === 'number' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums">
                                    {evidence.citationCount.toLocaleString()} cites
                                  </span>
                                </>
                              )}
                            </div>
                            {evidence.authors && evidence.authors.length > 0 && (
                              <div className="text-[11px] text-ink-muted truncate max-w-[200px]">
                                {evidence.authors.slice(0, 2).join(', ')}
                                {evidence.authors.length > 2 ? ' et al.' : ''}
                              </div>
                            )}
                            {evidence.doi && (
                              <div className="font-mono text-[10.5px] truncate max-w-[200px]">
                                <a
                                  href={`https://doi.org/${encodeURIComponent(evidence.doi)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-accent hover:underline"
                                >
                                  doi:{evidence.doi}
                                </a>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Extracted Data Cells */}
                      {activeMatrix.columns.map((col) => {
                        const cell: ExtractionMatrixCell = row.cells[col.id] ?? {
                          value: 'Not reported',
                          confidence: 'not_reported',
                        };
                        const cellKey = `${row.evidenceId}:${col.id}`;
                        const hasQuote = Boolean(cell.quote && cell.quote.trim().length > 0);
                        const isExpanded = Boolean(expandedCells[cellKey]);
                        const isNotReported = cell.confidence === 'not_reported';

                        return (
                          <td
                            key={col.id}
                            className="py-3.5 px-4 border-l border-hairline text-[12.5px] leading-relaxed"
                          >
                            <div
                              className={
                                isNotReported
                                  ? 'text-ink-faint italic'
                                  : 'text-ink-secondary'
                              }
                            >
                              {cell.value}
                            </div>

                            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                              <span className={`font-mono ${CONFIDENCE_TONE[cell.confidence]}`}>
                                {CONFIDENCE_LABEL[cell.confidence]}
                              </span>

                              {hasQuote && (
                                <button
                                  type="button"
                                  onClick={() => toggleQuote(cellKey)}
                                  aria-expanded={isExpanded}
                                  data-testid={`matrix-quote-toggle-${row.evidenceId}-${col.id}`}
                                  className="inline-flex items-center gap-1 text-ink-muted hover:text-ink transition-colors whitespace-nowrap"
                                >
                                  <Quote className="w-3 h-3" aria-hidden="true" />
                                  <span>{isExpanded ? 'Hide quote' : 'Quote'}</span>
                                  {isExpanded ? (
                                    <ChevronDown className="w-3 h-3" aria-hidden="true" />
                                  ) : (
                                    <ChevronRight className="w-3 h-3" aria-hidden="true" />
                                  )}
                                </button>
                              )}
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
                                  <blockquote className="mt-2 pt-2 border-t border-hairline font-editorial text-[12px] text-ink-secondary leading-relaxed">
                                    “{cell.quote}”
                                  </blockquote>
                                </motion.div>
                              )}
                            </AnimatePresence>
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
      </div>
    </div>
  );
});
