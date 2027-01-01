import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  EyeOff,
  FilePlus2,
  Info,
} from 'lucide-react';
import { BooksMethodIcon } from '../icons';
import type { CitationVerdict, CslStyleId, EvidenceRecord } from '../../council/types';
import {
  getCitationStatusDisplay,
  getEpistemicTierDisplay,
} from '../../council/citationStatus';
import {
  buildLiveBibliography,
  upsertBibliographySectionInMarkdown,
} from '../../council/liveBibliography';
import { resolveExternalSourceUrl } from '../../council/referenceVisibility';
import { extractCitationOrdinal, extractSourceLabel } from '../../council/markdownBridge';
import { SiteLogo } from '../SiteLogo';
import { CitationStyleSelect } from './CitationStyleSelect';
import { setHoveredCitationId, subscribeHoveredCitation } from '../../lib/citationHighlightBus';

interface StudioReferencesDossierProps {
  citedEvidence: EvidenceRecord[];
  allEvidence?: EvidenceRecord[];
  draftMarkdown?: string;
  cslStyle?: CslStyleId;
  cslStylesVersion?: number;
  onChangeCslStyle?: (style: CslStyleId) => void;
  onOpenCustomCslStyles?: () => void;
  onInsertBibliographyIntoDraft?: (nextMarkdown: string) => void;
  totalCitations: number;
  verifiedCitations: number;
  inspectedEvidenceId: string | null;
  verdictMap: Map<string, CitationVerdict>;
  expandedRefSnippets: Record<string, boolean>;
  onToggleRefSnippet: (evId: string) => void;
  onInspectEvidence: (evId: string) => void;
  showReferences: boolean;
  onToggleReferences: () => void;
  referencesCount?: number;
  hideOnPrint?: boolean;
}

const INITIAL_VISIBLE_REFS = 25;
const REFS_PAGE_STEP = 50;

function renderFormattedCitationText(text: string) {
  const parts = text.split(/(\*[^*]+\*)/g);
  return parts.map((part, idx) => {
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) {
      return (
        <em key={idx} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export const StudioReferencesDossier = memo(function StudioReferencesDossier({
  citedEvidence,
  allEvidence,
  draftMarkdown = '',
  cslStyle = 'apa',
  cslStylesVersion = 0,
  onChangeCslStyle,
  onOpenCustomCslStyles,
  onInsertBibliographyIntoDraft,
  totalCitations,
  verifiedCitations,
  inspectedEvidenceId,
  verdictMap,
  expandedRefSnippets,
  onToggleRefSnippet,
  onInspectEvidence,
  showReferences,
  onToggleReferences,
  referencesCount,
  hideOnPrint = false,
}: StudioReferencesDossierProps) {
  const displayCount = referencesCount ?? citedEvidence.length;
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_REFS);
  const [isPrinting, setIsPrinting] = useState(false);
  const [viewMode, setViewMode] = useState<'bibliography' | 'dossier'>('bibliography');
  const [copiedBib, setCopiedBib] = useState(false);
  const [hoveredCitationId, setHoveredCitationIdState] = useState<string | null>(null);

  useEffect(() => subscribeHoveredCitation(setHoveredCitationIdState), []);
  const [insertedBib, setInsertedBib] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const insertedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (insertedTimerRef.current !== null) window.clearTimeout(insertedTimerRef.current);
    };
  }, []);

  const liveBib = useMemo(
    () => buildLiveBibliography(draftMarkdown, allEvidence ?? citedEvidence, cslStyle),
    [draftMarkdown, allEvidence, citedEvidence, cslStyle, cslStylesVersion],
  );

  const handleCopyBibliography = async () => {
    if (!liveBib.plainText) return;
    try {
      await navigator.clipboard.writeText(liveBib.plainText);
      setCopiedBib(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedBib(false), 1800);
    } catch {
      // Clipboard blocked in non-secure context
    }
  };

  const handleInsertBibliography = () => {
    if (!onInsertBibliographyIntoDraft || liveBib.citedCount === 0) return;
    const nextMd = upsertBibliographySectionInMarkdown(draftMarkdown, liveBib);
    onInsertBibliographyIntoDraft(nextMd);
    setInsertedBib(true);
    if (insertedTimerRef.current !== null) window.clearTimeout(insertedTimerRef.current);
    insertedTimerRef.current = window.setTimeout(() => setInsertedBib(false), 1800);
  };

  // Mount full print DOM on demand when browser print is triggered so collapsed or
  // large dossiers never bloat the live DOM with hundreds of hidden print nodes.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforePrint = () => setIsPrinting(true);
    const onAfterPrint = () => setIsPrinting(false);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    const mql =
      typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    const onMediaChange = (e: MediaQueryListEvent) => setIsPrinting(e.matches);
    mql?.addEventListener?.('change', onMediaChange);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      mql?.removeEventListener?.('change', onMediaChange);
    };
  }, []);

  const inspectedIndex = useMemo(() => {
    if (!inspectedEvidenceId) return -1;
    return citedEvidence.findIndex((ev) => ev.id === inspectedEvidenceId);
  }, [citedEvidence, inspectedEvidenceId]);

  const effectiveLimit = isPrinting
    ? citedEvidence.length
    : Math.max(visibleLimit, inspectedIndex >= 0 ? inspectedIndex + 1 : 0);

  const visibleEvidence = useMemo(
    () =>
      effectiveLimit >= citedEvidence.length
        ? citedEvidence
        : citedEvidence.slice(0, effectiveLimit),
    [citedEvidence, effectiveLimit],
  );
  const remainingCount = Math.max(0, citedEvidence.length - visibleEvidence.length);

  if (!showReferences) {
    return (
      <>
        <section
          id="report-references-dossier"
          data-testid="report-references-dossier"
          aria-label="Hidden references summary"
          className="print-hide mt-10 pt-5 border-t border-hairline"
        >
          <button
            type="button"
            onClick={onToggleReferences}
            aria-expanded={false}
            data-testid="dossier-toggle-references-btn"
            className="w-full flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-hairline bg-desk hover:bg-recessed text-left transition-colors"
          >
            <span className="inline-flex items-center gap-2 text-[12.5px] font-medium text-ink-secondary">
              <EyeOff className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
              <span>
                Sources &amp; inline citations hidden ({displayCount}) — <span className="text-accent font-semibold">Show</span>
              </span>
            </span>
            <ChevronDown className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
          </button>
        </section>
        {!hideOnPrint && citedEvidence.length > 0 && (
          <section
            aria-label="References for print"
            className="hidden print:block mt-10 pt-6 border-t border-hairline"
          >
            <h2 className="font-editorial text-[17px] font-semibold text-ink mb-3">
              References &amp; Grounded Sources ({citedEvidence.length})
            </h2>
            <ol className="space-y-2 text-[11.5px] leading-relaxed">
              {citedEvidence.map((ev, idx) => (
                <li key={ev.id} className="break-inside-avoid">
                  <span className="font-mono font-semibold mr-1.5">[{idx + 1}]</span>
                  <span className="font-medium">{ev.title}</span>
                  {ev.url ? <span className="text-ink-muted"> — {ev.url}</span> : null}
                </li>
              ))}
            </ol>
          </section>
        )}
      </>
    );
  }

  return (
    <section
      id="report-references-dossier"
      data-testid="report-references-dossier"
      aria-labelledby="cited-sources-ledger-heading"
      className={`mt-12 pt-7 border-t border-hairline${hideOnPrint ? ' print-hide' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2
            id="cited-sources-ledger-heading"
            className="font-editorial text-[17px] font-semibold text-ink"
          >
            {viewMode === 'bibliography' ? liveBib.headingTitle : 'References & Grounded Sources'}
          </h2>
          <div
            role="tablist"
            aria-label="References display mode"
            className="print-hide inline-flex items-center p-0.5 rounded-lg border border-hairline bg-desk text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'bibliography'}
              onClick={() => setViewMode('bibliography')}
              className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                viewMode === 'bibliography'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Bibliography
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'dossier'}
              onClick={() => setViewMode('dossier')}
              className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                viewMode === 'dossier'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Source Dossier
            </button>
          </div>
          <button
            type="button"
            onClick={onToggleReferences}
            aria-expanded={true}
            data-testid="dossier-toggle-references-btn"
            className="print-hide inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-hairline bg-desk hover:bg-recessed text-[11px] font-mono text-ink-secondary hover:text-ink transition-colors"
          >
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Hide</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewMode === 'bibliography' && onChangeCslStyle && (
            <div className="print-hide inline-flex items-center">
              <CitationStyleSelect
                testId="live-bibliography-csl-select"
                ariaLabel="Bibliography citation style"
                value={cslStyle}
                onChange={onChangeCslStyle}
                cslStylesVersion={cslStylesVersion}
                onOpenCustomCslStyles={onOpenCustomCslStyles}
                customCslButtonTestId="dossier-add-csl-btn"
                compactTriggerLabel
                align="right"
                size="xs"
                minMenuWidth="w-[268px]"
                className="min-w-[112px] bg-desk"
              />
            </div>
          )}
          {viewMode === 'bibliography' && liveBib.citedCount > 0 && (
            <div className="print-hide inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCopyBibliography()}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-hairline bg-desk hover:bg-recessed text-[11px] font-medium text-ink-secondary hover:text-ink transition-colors"
              >
                {copiedBib ? <Check className="w-3 h-3 text-signal-done" aria-hidden="true" /> : <Copy className="w-3 h-3" aria-hidden="true" />}
                <span>{copiedBib ? 'Copied' : 'Copy'}</span>
              </button>
              {onInsertBibliographyIntoDraft && (
                <button
                  type="button"
                  onClick={handleInsertBibliography}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-hairline bg-desk hover:bg-recessed text-[11px] font-medium text-ink-secondary hover:text-ink transition-colors"
                >
                  {insertedBib ? <Check className="w-3 h-3 text-signal-done" aria-hidden="true" /> : <FilePlus2 className="w-3 h-3" aria-hidden="true" />}
                  <span>{insertedBib ? 'Inserted' : 'Insert in Draft'}</span>
                </button>
              )}
            </div>
          )}
          <span className="text-[11.5px] font-mono tabular-nums text-ink-muted">
            {viewMode === 'bibliography'
              ? `${liveBib.citedCount} cited`
              : `${citedEvidence.length} grounded source${citedEvidence.length === 1 ? '' : 's'}`}
            {totalCitations > 0 && viewMode === 'dossier' && (
              <>
                {' · '}
                <span className="text-signal-done font-medium">
                  {verifiedCitations} verified citation{verifiedCitations === 1 ? '' : 's'}
                </span>
              </>
            )}
          </span>
        </div>
      </div>

      {viewMode === 'bibliography' ? (
        liveBib.entries.length === 0 ? (
          <div className="rounded-xl border border-hairline bg-desk/65 px-5 py-4 space-y-1">
            <div className="text-[13px] font-medium text-ink">
              No inline citations in this draft yet
            </div>
            <p className="text-[12.5px] text-ink-secondary leading-relaxed">
              Type <kbd className="font-mono text-[11px] px-1 py-0.5 rounded border border-hairline bg-surface text-ink">@</kbd> anywhere in your manuscript (or click <strong>Cite @</strong> above) to cite a paper from your Library. Your {liveBib.styleLabel} bibliography updates automatically as you write.
            </p>
          </div>
        ) : (
          <ol
            data-testid="live-bibliography-list"
            className="space-y-3 font-editorial text-[13.5px] leading-relaxed text-ink"
          >
            {liveBib.entries.map((entry) => {
              const isSelected = inspectedEvidenceId === entry.evidenceId;
              return (
                <li
                  key={entry.evidenceId}
                  className={`pl-6 -indent-6 py-1.5 px-3 -mx-3 rounded-lg transition-colors flex items-start justify-between gap-3 ${
                    isSelected ? 'bg-accent-tint/70' : 'hover:bg-recessed/40'
                  }`}
                >
                  <span className="flex-1 min-w-0">
                    {renderFormattedCitationText(entry.formattedText)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onInspectEvidence(entry.evidenceId)}
                    className="print-hide indent-0 shrink-0 px-2 py-0.5 rounded-md border border-hairline bg-desk hover:bg-recessed font-mono text-[10.5px] text-ink-muted hover:text-ink transition-colors"
                  >
                    Inspect
                  </button>
                </li>
              );
            })}
          </ol>
        )
      ) : citedEvidence.length === 0 ? (
        <div className="rounded-xl border border-hairline bg-desk/65 px-5 py-4 space-y-1.5">
          <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
            <AlertCircle className="w-4 h-4 text-signal-warn shrink-0" aria-hidden="true" />
            <span>0 external sources were indexed in this run</span>
          </div>
          <p className="text-[12.5px] text-ink-secondary leading-relaxed">
            Verify your active search engines or LLM provider keys in the Sources tab, or cite papers directly from your Library using @.
          </p>
        </div>
      ) : (
        <>
        <ol className="divide-y divide-hairline">
          {visibleEvidence.map((ev) => {
            const domain = extractSourceLabel(ev.url, ev.title, ev.provider);
            const num = extractCitationOrdinal(ev.id).padStart(2, '0');
            const isSelected = inspectedEvidenceId === ev.id;
            const verdict = verdictMap.get(ev.id);
            const statusDisplay = getCitationStatusDisplay(verdict, true);
            const snippetOpen = Boolean(expandedRefSnippets[ev.id]);
            const resolvedUrl = resolveExternalSourceUrl(ev.url, ev.doi);
            const hasSafeUrl = Boolean(resolvedUrl);
            const tier = getEpistemicTierDisplay(ev.epistemicTier);
            return (
              <li
                key={ev.id}
                data-evidence-id={ev.id}
                onMouseEnter={() => setHoveredCitationId(ev.id)}
                onMouseLeave={() => setHoveredCitationId(null)}
                className={`${hoveredCitationId === ev.id ? 'ring-1 ring-accent bg-accent-tint/35 ' : ''}py-3.5 px-3 -mx-3 rounded-xl transition-colors ${
                  isSelected ? 'bg-accent-tint/70' : 'hover:bg-recessed/50'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <span className="font-mono text-[11px] font-semibold tabular-nums text-ink-muted mt-0.5 shrink-0">
                      [{num}]
                    </span>
                    <SiteLogo
                      url={resolvedUrl ?? ev.url}
                      label={domain}
                      size="sm"
                      className="mt-0.5 shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-[13.5px] font-medium text-ink leading-snug">
                        {hasSafeUrl && resolvedUrl ? (
                          <a
                            href={resolvedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid={`reference-title-link-${ev.id}`}
                            className="hover:text-accent hover:underline underline-offset-2 inline-flex items-baseline gap-1 cursor-pointer"
                          >
                            <span>{ev.title}</span>
                            <ArrowUpRight className="w-3 h-3 shrink-0 text-ink-faint inline" aria-hidden="true" />
                          </a>
                        ) : (
                          <span>{ev.title}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-muted">
                        {hasSafeUrl && resolvedUrl ? (
                          <a
                            href={resolvedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-accent hover:underline underline-offset-2 truncate max-w-[260px]"
                          >
                            {domain}
                          </a>
                        ) : (
                          <span className="font-medium text-ink-secondary">{domain}</span>
                        )}
                        {ev.publishedDate && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{ev.publishedDate}</span>
                          </>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-desk border border-hairline font-mono text-[10px] text-ink-secondary">
                          {ev.provider}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 font-mono text-[10.5px] font-medium ${statusDisplay.tone}`}
                        >
                          {statusDisplay.icon === 'verified' ? (
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          ) : statusDisplay.icon === 'partial' ? (
                            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                          ) : statusDisplay.icon === 'alert' ? (
                            <AlertCircle className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <Info className="w-3 h-3" aria-hidden="true" />
                          )}
                          <span>{statusDisplay.shortLabel}</span>
                        </span>
                        {tier && (
                          <span
                            title={ev.epistemicTierReason || tier.label}
                            className={`px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-medium ${tier.bg}`}
                          >
                            {tier.label}
                          </span>
                        )}
                        {ev.citationStance &&
                          (ev.citationStance.supporting > 0 ||
                            ev.citationStance.contrasting > 0) && (
                            <span className="inline-flex items-center gap-1 font-mono text-[9.5px] tabular-nums">
                              {ev.citationStance.supporting > 0 && (
                                <span className="text-signal-done">
                                  +{ev.citationStance.supporting} support
                                </span>
                              )}
                              {ev.citationStance.contrasting > 0 && (
                                <span className="text-signal-error">
                                  -{ev.citationStance.contrasting} contrast
                                </span>
                              )}
                            </span>
                          )}
                      </div>
                    </div>
                  </div>

                  <div className="print-hide flex items-center gap-1 shrink-0">
                    {hasSafeUrl && resolvedUrl && (
                      <a
                        href={resolvedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid={`reference-open-link-${ev.id}`}
                        title={`Open ${ev.title} in a new tab`}
                        aria-label={`Open ${ev.title} in a new tab`}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-mono text-[10.5px] text-accent hover:bg-accent-tint border border-hairline transition-colors"
                      >
                        <span className="hidden sm:inline">Open</span>
                        <ArrowUpRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                    )}
                    {ev.rawSnippet && (
                      <button
                        type="button"
                        onClick={() => onToggleRefSnippet(ev.id)}
                        aria-expanded={snippetOpen}
                        className="px-2 py-1 rounded-md font-mono text-[10.5px] text-ink-muted hover:text-ink hover:bg-recessed border border-hairline transition-colors"
                      >
                        {snippetOpen ? 'Hide' : 'Snippet'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onInspectEvidence(ev.id)}
                      title="Inspect full evidence dossier"
                      aria-label={`Inspect evidence ${ev.id}`}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-mono text-[10.5px] text-ink-secondary hover:text-ink hover:bg-recessed border border-hairline transition-colors"
                    >
                      <BooksMethodIcon className="w-3 h-3" aria-hidden="true" />
                      <span className="hidden sm:inline">Dossier</span>
                    </button>
                  </div>
                </div>

                {snippetOpen && ev.rawSnippet && (
                  <blockquote className="mt-2.5 ml-8 pl-3 border-l-2 border-hairline-strong text-[12.5px] font-editorial text-ink-secondary leading-relaxed">
                    “{ev.rawSnippet}”
                  </blockquote>
                )}
              </li>
            );
          })}
        </ol>
        {remainingCount > 0 && (
          <div className="print-hide mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              data-testid="dossier-show-more-refs-btn"
              onClick={() => setVisibleLimit((n) => n + REFS_PAGE_STEP)}
              className="px-3.5 py-1.5 rounded-lg border border-hairline bg-desk hover:bg-recessed text-[12px] font-medium text-ink-secondary hover:text-ink transition-colors"
            >
              Show {Math.min(REFS_PAGE_STEP, remainingCount)} more ({remainingCount} remaining)
            </button>
            <button
              type="button"
              data-testid="dossier-show-all-refs-btn"
              onClick={() => setVisibleLimit(citedEvidence.length)}
              className="px-3.5 py-1.5 rounded-lg border border-hairline bg-paper hover:bg-recessed text-[11.5px] font-mono text-ink-muted hover:text-ink transition-colors"
            >
              Show all {citedEvidence.length}
            </button>
          </div>
        )}
        </>
      )}
    </section>
  );
});
