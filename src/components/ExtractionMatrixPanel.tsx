import { useEffect, useMemo, useState } from 'react';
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
  CouncilSession,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
} from '../council/types';
import { buildFallbackExtractionMatrix } from '../council/scholarlyExport';
import { extractCitationOrdinal, extractSourceLabel } from '../council/markdownBridge';
import { councilClient } from '../council/client';
import { SiteLogo } from './SiteLogo';

interface ExtractionMatrixPanelProps {
  session: CouncilSession;
  onInspectEvidence: (evidenceId: string) => void;
}

const CONFIDENCE_LABEL: Record<ExtractionMatrixCell['confidence'], string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  not_reported: 'Not reported',
};

const CONFIDENCE_TONE: Record<ExtractionMatrixCell['confidence'], string> = {
  high: 'text-[#15803D]',
  medium: 'text-[#525A6A]',
  low: 'text-[#B45309]',
  not_reported: 'text-[#8A92A4]',
};

export function ExtractionMatrixPanel({
  session,
  onInspectEvidence,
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

  const evidenceMap = useMemo(
    () => new Map<string, EvidenceRecord>(session.evidence.map((ev) => [ev.id, ev])),
    [session.evidence],
  );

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
      setErrorMessage('Enter a column name to extract across sources (for example, "Sample Size" or "2030 Target").');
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
      <div className="flex-1 min-w-0 h-full overflow-y-auto px-5 sm:px-8 py-8 bg-[#F5F6F8]">
        <div className="max-w-lg mx-auto bg-white border border-[#E4E7EC] rounded-2xl p-8 text-center space-y-3">
          <div className="w-10 h-10 rounded-xl bg-[#F2F4F7] text-[#525A6A] flex items-center justify-center mx-auto">
            <Table2 className="w-5 h-5" aria-hidden="true" />
          </div>
          <h2 className="font-editorial text-[20px] font-medium text-[#111317]">
            No evidence indexed yet
          </h2>
          <p className="text-[13px] text-[#525A6A] leading-relaxed">
            Run a research brief in the chat pane to populate the structured Evidence Extraction Matrix across papers, regulatory filings, and web sources.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="extraction-matrix-panel"
      className="flex-1 min-w-0 h-full overflow-y-auto px-4 sm:px-6 py-5 bg-[#F5F6F8]"
    >
      <div className="max-w-[1280px] mx-auto bg-white border border-[#E4E7EC] rounded-2xl overflow-hidden flex flex-col">
        {/* Matrix Header & Controls */}
        <div className="px-5 py-4 border-b border-[#E4E7EC] space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <h2 className="font-editorial text-[19px] font-semibold text-[#111317] leading-snug">
                Evidence Extraction Matrix
              </h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[#6C7486] tabular-nums">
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
              <button
                type="button"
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
              </button>

              <button
                type="button"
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
              </button>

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
                className="w-3.5 h-3.5 text-[#8A92A4] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="matrix-search-input" className="sr-only">
                Filter evidence matrix rows
              </label>
              <input
                id="matrix-search-input"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by source, author, DOI, or extracted finding…"
                className="w-full pl-8 pr-3 py-1.5 text-[12.5px] text-[#111317] placeholder:text-[#8A92A4] bg-[#F8F9FB] border border-[#E4E7EC] rounded-lg focus:outline-none focus:bg-white focus:border-[#111317]"
              />
            </div>

            <div className="text-[11.5px] text-[#6C7486] tabular-nums">
              {searchQuery.trim()
                ? `Showing ${filteredRows.length} of ${activeMatrix.rows.length} sources`
                : 'Click any source title to open its dossier · Click any quoted cell to inspect verbatim text'}
            </div>
          </div>

          {/* Inline Custom Column Extraction Form */}
          {showAddColumn && (
            <form
              onSubmit={handleAddColumn}
              noValidate
              data-testid="matrix-add-column-form"
              className="pt-3 border-t border-[#EEF0F3] flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5"
            >
              <div className="flex-1 min-w-0 space-y-1">
                <label
                  htmlFor="matrix-new-column-label"
                  className="block text-[11.5px] font-medium text-[#3F4654]"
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
                  className="w-full px-3 py-1.5 text-[12.5px] text-[#111317] placeholder:text-[#8A92A4] bg-white border border-[#D0D5DD] rounded-lg focus:outline-none focus:border-[#111317]"
                />
              </div>

              <div className="flex-1 min-w-0 space-y-1">
                <label
                  htmlFor="matrix-new-column-desc"
                  className="block text-[11.5px] font-medium text-[#3F4654]"
                >
                  Extraction Prompt <span className="text-[#8A92A4] font-normal">(optional)</span>
                </label>
                <input
                  id="matrix-new-column-desc"
                  type="text"
                  value={columnDescription}
                  onChange={(e) => setColumnDescription(e.target.value)}
                  placeholder="Specific numbers, dates, or criteria to extract from each source"
                  disabled={addingColumn}
                  className="w-full px-3 py-1.5 text-[12.5px] text-[#111317] placeholder:text-[#8A92A4] bg-white border border-[#D0D5DD] rounded-lg focus:outline-none focus:border-[#111317]"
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
                  className="p-1.5 text-[#6C7486] hover:text-[#111317] rounded-lg hover:bg-[#F2F4F7]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </form>
          )}

          {errorMessage && (
            <div
              role="alert"
              data-testid="matrix-error-alert"
              className="text-[12px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2"
            >
              {errorMessage}
            </div>
          )}
        </div>

        {/* Structured Extraction Table */}
        <div className="overflow-x-auto">
          {filteredRows.length === 0 ? (
            <div className="px-6 py-10 text-center text-[13px] text-[#6C7486]">
              No sources match <span className="font-medium text-[#111317]">“{searchQuery}”</span>.
            </div>
          ) : (
            <table className="w-full border-collapse text-left min-w-[740px]">
              <thead>
                <tr className="border-b border-[#E4E7EC] bg-[#FAFBFC]">
                  <th
                    scope="col"
                    className="sticky left-0 z-10 bg-[#FAFBFC] py-2.5 pl-5 pr-4 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#525A6A] w-[240px] min-w-[215px] shadow-[1px_0_0_0_#E4E7EC]"
                  >
                    Source &amp; Metadata
                  </th>
                  {activeMatrix.columns.map((col) => (
                    <th
                      key={col.id}
                      scope="col"
                      className="py-2.5 px-3.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#525A6A] min-w-[165px] border-l border-[#EEF0F3]"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[#111317]">{col.label}</span>
                        {col.isCustom && (
                          <span className="font-mono text-[10px] font-normal normal-case tracking-normal text-[#1D4ED8]">
                            Custom
                          </span>
                        )}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0F3]">
                {filteredRows.map(({ row, evidence }) => {
                  const domain = extractSourceLabel(evidence.url, evidence.title, evidence.provider);
                  const ordinal = extractCitationOrdinal(evidence.id).padStart(2, '0');
                  return (
                    <tr
                      key={row.evidenceId}
                      data-testid={`matrix-row-${row.evidenceId}`}
                      className="group align-top hover:bg-[#FAFBFC] transition-colors"
                    >
                      {/* Pinned Source Identification Cell */}
                      <td className="sticky left-0 z-10 bg-white group-hover:bg-[#FAFBFC] transition-colors py-3.5 pl-5 pr-4 shadow-[1px_0_0_0_#EEF0F3]">
                        <div className="flex items-start gap-2.5">
                          <span className="font-mono text-[11px] text-[#8A92A4] tabular-nums pt-0.5 shrink-0">
                            {ordinal}
                          </span>
                          <SiteLogo url={evidence.url} label={domain} size="sm" className="mt-0.5" />
                          <div className="min-w-0 space-y-1">
                            <button
                              type="button"
                              onClick={() => onInspectEvidence(evidence.id)}
                              className="text-left text-[12.5px] font-medium text-[#111317] hover:text-[#1D4ED8] leading-snug transition-colors"
                            >
                              {evidence.title}
                            </button>
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#6C7486]">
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
                              <div className="text-[11px] text-[#6C7486] truncate max-w-[215px]">
                                {evidence.authors.slice(0, 2).join(', ')}
                                {evidence.authors.length > 2 ? ' et al.' : ''}
                              </div>
                            )}
                            {evidence.doi && (
                              <div className="font-mono text-[10.5px] truncate max-w-[215px]">
                                <a
                                  href={`https://doi.org/${encodeURIComponent(evidence.doi)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[#1D4ED8] hover:underline"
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
                            className="py-3.5 px-4 border-l border-[#EEF0F3] text-[12.5px] leading-relaxed"
                          >
                            <div
                              className={
                                isNotReported
                                  ? 'text-[#8A92A4] italic'
                                  : 'text-[#1F242F]'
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
                                  className="inline-flex items-center gap-1 text-[#525A6A] hover:text-[#111317] transition-colors whitespace-nowrap"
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

                            {hasQuote && isExpanded && (
                              <blockquote className="mt-2 pt-2 border-t border-[#EEF0F3] font-editorial text-[12px] text-[#3F4654] leading-relaxed">
                                “{cell.quote}”
                              </blockquote>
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
      </div>
    </div>
  );
}
