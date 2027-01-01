import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Info,
} from 'lucide-react';
import { BooksMethodIcon } from '../icons';
import type {
  CitationCheck,
  CitationVerdict,
  EvidenceRecord,
} from '../../council/types';
import {
  getCitationStatusDisplay,
  getEpistemicTierDisplay,
} from '../../council/citationStatus';
import { isSafeExternalUrl } from '../../council/protocol';
import { withAuthFetchInit } from '../../council/apiAuth';
import { extractCitationOrdinal, extractSourceLabel } from '../../council/markdownBridge';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import { SiteLogo } from '../SiteLogo';
import { ResponsiveDrawer } from '../ui';

interface StudioEvidenceDossierDrawerProps {
  inspectedEvidence: EvidenceRecord | null;
  citedEvidence: EvidenceRecord[];
  inspectedIndex: number;
  inspectedCitationClaims: CitationCheck[];
  verdictMap: Map<string, CitationVerdict>;
  citationMap: Map<string, CitationCheck>;
  onSelectEvidence: (id: string | null) => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onInspectClaimProvenance?: (claim: CitationCheck) => void;
}

export function StudioEvidenceDossierDrawer({
  inspectedEvidence,
  citedEvidence,
  inspectedIndex,
  inspectedCitationClaims,
  verdictMap,
  citationMap,
  onSelectEvidence,
  onOpenLibraryPassage,
  onInspectClaimProvenance,
}: StudioEvidenceDossierDrawerProps) {
  const safeImageUrl =
    inspectedEvidence?.imageUrl && isSafeExternalUrl(inspectedEvidence.imageUrl)
      ? inspectedEvidence.imageUrl
      : null;
  const [mediaBlobUrl, setMediaBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    setMediaBlobUrl(null);
    if (!safeImageUrl) {
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    void fetch(
      `/api/media?url=${encodeURIComponent(safeImageUrl)}`,
      withAuthFetchInit({ credentials: 'same-origin', signal: controller.signal }),
    )
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob) {
          setMediaBlobUrl(null);
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setMediaBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMediaBlobUrl(null);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [safeImageUrl]);
  return (
    <ResponsiveDrawer
      open={Boolean(inspectedEvidence)}
      onClose={() => onSelectEvidence(null)}
      size="sm"
      className="print-hide"
      ariaLabel={
        inspectedEvidence
          ? `Evidence dossier for ${inspectedEvidence.id}`
          : 'Evidence dossier'
      }
      data-testid="evidence-dossier-drawer"
      icon={
        inspectedEvidence ? (
          <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-ink text-paper tabular-nums">
            {extractCitationOrdinal(inspectedEvidence.id).padStart(2, '0')}
          </span>
        ) : undefined
      }
      title="Source Dossier"
      subtitle={
        inspectedEvidence
          ? extractSourceLabel(
              inspectedEvidence.url,
              inspectedEvidence.title,
              inspectedEvidence.provider,
            )
          : undefined
      }
      headerActions={
        inspectedEvidence && citedEvidence.length > 1 && inspectedIndex >= 0 ? (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                const prevIdx =
                  (inspectedIndex - 1 + citedEvidence.length) % citedEvidence.length;
                onSelectEvidence(citedEvidence[prevIdx].id);
              }}
              aria-label="Previous source"
              className="size-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                const nextIdx = (inspectedIndex + 1) % citedEvidence.length;
                onSelectEvidence(citedEvidence[nextIdx].id);
              }}
              aria-label="Next source"
              className="size-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        ) : undefined
      }
      bodyClassName="p-5 space-y-5"
      footer={
        inspectedEvidence?.url && isSafeExternalUrl(inspectedEvidence.url) ? (
          <a
            href={inspectedEvidence.url}
            target="_blank"
            rel="noopener noreferrer"
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl"
          >
            Open Original Source
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        ) : undefined
      }
    >
      {inspectedEvidence && (
        <>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-muted">
                <SiteLogo
                  url={inspectedEvidence.url}
                  label={extractSourceLabel(
                    inspectedEvidence.url,
                    inspectedEvidence.title,
                    inspectedEvidence.provider,
                  )}
                  size="sm"
                />
                <span className="font-medium text-ink">
                  {extractSourceLabel(
                    inspectedEvidence.url,
                    inspectedEvidence.title,
                    inspectedEvidence.provider,
                  )}
                </span>
                {inspectedEvidence.publishedDate && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {inspectedEvidence.publishedDate}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                {(() => {
                  const dossierStatus = getCitationStatusDisplay(
                    verdictMap.get(inspectedEvidence.id),
                    true,
                  );
                  return (
                    <span
                      data-testid="dossier-verdict-badge"
                      className={`inline-flex items-center gap-1 font-medium ${dossierStatus.tone}`}
                    >
                      {dossierStatus.icon === 'verified' ? (
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : dossierStatus.icon === 'partial' ? (
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : dossierStatus.icon === 'alert' ? (
                        <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Info className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {dossierStatus.label}
                    </span>
                  );
                })()}
              </div>

              {(() => {
                const tierDisplay = getEpistemicTierDisplay(inspectedEvidence.epistemicTier);
                const stance = inspectedEvidence.citationStance;
                if (
                  !tierDisplay &&
                  !inspectedEvidence.tierBlocked &&
                  !inspectedEvidence.isRetracted &&
                  !(stance && (stance.supporting > 0 || stance.contrasting > 0))
                ) {
                  return null;
                }
                return (
                  <div
                    data-testid="dossier-epistemic-badges"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {tierDisplay && (
                      <span
                        title={inspectedEvidence.epistemicTierReason || tierDisplay.label}
                        className={`inline-flex items-center px-2 py-0.5 rounded-md border font-mono text-[10.5px] font-medium ${tierDisplay.bg}`}
                      >
                        {tierDisplay.label}
                      </span>
                    )}
                    {inspectedEvidence.tierBlocked && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error font-mono text-[10.5px] font-medium">
                        Blocked in Scholarly Mode
                      </span>
                    )}
                    {stance && stance.supporting > 0 && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md border bg-done-tint border-done-border text-signal-done font-mono text-[10.5px] tabular-nums">
                        +{stance.supporting} support
                      </span>
                    )}
                    {stance && stance.contrasting > 0 && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error font-mono text-[10.5px] tabular-nums">
                        -{stance.contrasting} contrast
                      </span>
                    )}
                  </div>
                );
              })()}

              <h3 className="font-editorial text-[18px] font-semibold text-ink leading-snug">
                {inspectedEvidence.title}
              </h3>

              {inspectedEvidence.vaultDocId && onOpenLibraryPassage && (
                <div className="pt-1">
                  <button
                    type="button"
                    data-testid="open-pdf-passage-btn"
                    onClick={() =>
                      onOpenLibraryPassage({
                        docId: inspectedEvidence.vaultDocId!,
                        page: inspectedEvidence.vaultPageNumber ?? 1,
                        bboxes: inspectedEvidence.vaultBboxes,
                        text:
                          inspectedEvidence.rawSnippet ||
                          inspectedEvidence.fullTextExcerpt ||
                          undefined,
                        title: inspectedEvidence.title,
                      })
                    }
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-warn-tint hover:opacity-90 border border-warn-border text-xs font-medium text-foreground transition-colors"
                  >
                    <BooksMethodIcon
                      className="size-3.5 text-signal-warn"
                      aria-hidden="true"
                    />
                    <span>
                      Open Highlighted Passage in PDF Reader
                      {inspectedEvidence.vaultPageNumber
                        ? ` · p.${inspectedEvidence.vaultPageNumber}`
                        : ''}
                    </span>
                  </button>
                </div>
              )}

              {(inspectedEvidence.authors?.length ||
                inspectedEvidence.venue ||
                inspectedEvidence.doi ||
                typeof inspectedEvidence.citationCount === 'number' ||
                inspectedEvidence.citationHop) && (
                <div className="pt-1.5 border-t border-hairline space-y-1 text-[12px] text-ink-secondary">
                  {inspectedEvidence.authors && inspectedEvidence.authors.length > 0 && (
                    <div className="text-ink leading-snug">
                      {inspectedEvidence.authors.slice(0, 4).join(', ')}
                      {inspectedEvidence.authors.length > 4 ? ' et al.' : ''}
                      {inspectedEvidence.publicationYear
                        ? ` (${inspectedEvidence.publicationYear})`
                        : ''}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-ink-muted tabular-nums">
                    {inspectedEvidence.venue && (
                      <span className="font-sans italic text-ink-secondary">
                        {inspectedEvidence.venue}
                      </span>
                    )}
                    {typeof inspectedEvidence.citationCount === 'number' && (
                      <span>{inspectedEvidence.citationCount.toLocaleString()} cites</span>
                    )}
                    {inspectedEvidence.citationHop && inspectedEvidence.citationHop > 0 && (
                      <span className="text-accent">
                        1-hop{' '}
                        {inspectedEvidence.citationRelation === 'cited_by'
                          ? 'cited-by'
                          : 'reference'}
                      </span>
                    )}
                    {inspectedEvidence.isOpenAccess && (
                      <span className="text-signal-done">Open Access</span>
                    )}
                    {inspectedEvidence.isRetracted && (
                      <span className="text-signal-error font-semibold">Retracted</span>
                    )}
                  </div>
                  {inspectedEvidence.doi && (
                    <div className="font-mono text-[11px] break-all">
                      <a
                        href={`https://doi.org/${encodeURIComponent(inspectedEvidence.doi)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent hover:underline"
                      >
                        doi:{inspectedEvidence.doi}
                      </a>
                    </div>
                  )}
                </div>
              )}

              {(() => {
                const dossierStatus = getCitationStatusDisplay(
                  verdictMap.get(inspectedEvidence.id),
                  true,
                );
                const note = citationMap.get(inspectedEvidence.id)?.auditorNote;
                if (!note && dossierStatus.isVerified) return null;
                return (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed ${dossierStatus.bg}`}
                  >
                    <span className="font-semibold">
                      {note ? 'Auditor review: ' : 'Audit status: '}
                    </span>
                    {note || dossierStatus.summary}
                  </div>
                );
              })()}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-ink-muted">
                <span>Extracted Evidence Passage</span>
                {inspectedEvidence.pageWordCount && inspectedEvidence.pageWordCount > 0 && (
                  <span className="font-mono tabular-nums text-ink-secondary">
                    {inspectedEvidence.pageWordCount.toLocaleString()} words read
                  </span>
                )}
              </div>
              <blockquote className="bg-recessed border border-hairline rounded-xl p-4 font-editorial text-[14px] text-ink leading-relaxed">
                “{inspectedEvidence.rawSnippet}”
              </blockquote>
            </div>

            {inspectedEvidence.fullTextExcerpt &&
              inspectedEvidence.fullTextExcerpt.trim() !==
                inspectedEvidence.rawSnippet.trim() && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-ink-muted">
                    Deep-Read Page Excerpt
                  </div>
                  <div className="bg-paper border border-hairline rounded-xl p-3.5 text-[12.5px] text-ink-secondary leading-relaxed">
                    {inspectedEvidence.fullTextExcerpt}
                  </div>
                </div>
              )}

            {safeImageUrl && mediaBlobUrl && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-ink-muted">
                  Extracted Source Visual
                </div>
                <figure className="rounded-xl border border-hairline bg-recessed overflow-hidden">
                  <img
                    src={mediaBlobUrl}
                    alt={inspectedEvidence.imageCaption || inspectedEvidence.title}
                    loading="lazy"
                    className="w-full max-h-44 object-contain bg-paper"
                  />
                  {inspectedEvidence.imageCaption && (
                    <figcaption className="px-3 py-2 text-[11px] text-ink-secondary border-t border-hairline">
                      {inspectedEvidence.imageCaption}
                    </figcaption>
                  )}
                </figure>
              </div>
            )}

            {inspectedCitationClaims.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-ink-muted">
                  Audited Claims Grounded by This Source
                </div>
                <div className="space-y-2">
                  {inspectedCitationClaims.map((claim) => (
                    <div
                      key={claim.id}
                      className="p-3 rounded-xl border border-hairline bg-paper space-y-1"
                    >
                      <p className="text-[12.5px] text-ink leading-snug">
                        {claim.claimText}
                      </p>
                      <div className="text-[11px] text-ink-muted">
                        Audited by {claim.auditor} · {claim.auditorNote}
                      </div>
                      {onInspectClaimProvenance && (
                        <button
                          type="button"
                          onClick={() => onInspectClaimProvenance(claim)}
                          className="inline-flex items-center gap-1 pt-0.5 text-[11px] font-medium text-accent hover:underline"
                        >
                          Why do you believe this?
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <dl className="grid grid-cols-2 gap-3 pt-4 border-t border-hairline text-[12px]">
              <div>
                <dt className="text-ink-muted">Retrieval Engine</dt>
                <dd className="font-mono text-ink mt-0.5">{inspectedEvidence.provider}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Scout Piece</dt>
                <dd className="font-mono text-ink mt-0.5">{inspectedEvidence.retrievedBy}</dd>
              </div>
            </dl>
        </>
      )}
    </ResponsiveDrawer>
  );
}
