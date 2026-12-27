import { memo, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Info,
} from 'lucide-react';
import { BooksMethodIcon } from '../icons';
import type { CitationVerdict, EvidenceRecord } from '../../council/types';
import {
  getCitationStatusDisplay,
  getEpistemicTierDisplay,
} from '../../council/citationStatus';
import { resolveExternalSourceUrl } from '../../council/referenceVisibility';
import { extractCitationOrdinal, extractSourceLabel } from '../../council/markdownBridge';
import { SiteLogo } from '../SiteLogo';

interface StudioReferencesDossierProps {
  citedEvidence: EvidenceRecord[];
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

export const StudioReferencesDossier = memo(function StudioReferencesDossier({
  citedEvidence,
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
        {isPrinting && !hideOnPrint && citedEvidence.length > 0 && (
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
        <div className="flex items-center gap-2.5">
          <h2
            id="cited-sources-ledger-heading"
            className="font-editorial text-[17px] font-semibold text-ink"
          >
            References &amp; Grounded Sources
          </h2>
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
        <span className="text-[11.5px] font-mono tabular-nums text-ink-muted">
          {citedEvidence.length} grounded source{citedEvidence.length === 1 ? '' : 's'}
          {totalCitations > 0 && (
            <>
              {' · '}
              <span className="text-signal-done font-medium">
                {verifiedCitations} verified citation{verifiedCitations === 1 ? '' : 's'}
              </span>
            </>
          )}
        </span>
      </div>

      {citedEvidence.length === 0 ? (
        <div className="rounded-xl border border-hairline bg-desk/65 px-5 py-4 space-y-1.5">
          <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
            <AlertCircle className="w-4 h-4 text-signal-warn shrink-0" aria-hidden="true" />
            <span>0 external sources were indexed in this run</span>
          </div>
          <p className="text-[12.5px] text-ink-secondary leading-relaxed">
            Verify your active search engines or LLM provider keys in the Sources tab, or re-run the research prompt to ground claims against live web and scholarly references.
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
                className={`py-3.5 px-3 -mx-3 rounded-xl transition-colors ${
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
              className="px-3 py-1.5 rounded-lg border border-hairline bg-paper hover:bg-recessed text-[11.5px] font-mono text-ink-muted hover:text-ink transition-colors"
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
