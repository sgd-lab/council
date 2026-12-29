import { createContext, memo, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Info,
} from 'lucide-react';
import { BooksMethodIcon } from './icons';
import type { CitationCheck, CitationVerdict, EvidenceRecord } from '../council/types';
import {
  getCitationStatusDisplay,
  getEpistemicTierDisplay,
  resolveEffectiveCitationVerdict,
} from '../council/citationStatus';
import { extractCitationOrdinal, extractSourceLabel } from '../council/markdownBridge';
import { isSafeExternalUrl } from '../council/protocol';
import { COUNCIL_MOTION } from '../design/motion';
import { SiteLogo } from './SiteLogo';
import { CopyMorphButton } from './ui';
import { setHoveredCitationId } from '../lib/citationHighlightBus';

export interface LiveCitationDisplayEntry {
  displayLabel: string;
  displayNumber?: number;
}

export const LiveCitationContext = createContext<ReadonlyMap<
  string,
  LiveCitationDisplayEntry
> | null>(null);

export interface CitationBadgeProps {
  evId: string;
  record?: EvidenceRecord;
  citationCheck?: CitationCheck;
  verdict?: CitationVerdict;
  active?: boolean;
  variant?: 'pill' | 'compact';
  displayLabel?: string;
  displayNumber?: number;
  onInspect: (evId: string) => void;
  className?: string;
}

const NUMERIC_DISPLAY_LABEL_RE = /^(?:\[\d+\]|\(\d+\)|\^\d+|\d+)$/;

export const CitationBadge = memo(function CitationBadge({
  evId,
  record,
  citationCheck,
  verdict: explicitVerdict,
  active = false,
  variant = 'compact',
  displayLabel,
  displayNumber,
  onInspect,
  className = '',
}: CitationBadgeProps) {
  const liveCitationMap = useContext(LiveCitationContext);
  const liveEntry = liveCitationMap?.get(evId);
  const effectiveDisplayLabel = displayLabel ?? liveEntry?.displayLabel;
  const effectiveDisplayNumber = displayNumber ?? liveEntry?.displayNumber;

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    placement: 'above' | 'below';
  } | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  const hasExplicitVerdict = Boolean(citationCheck?.verdict || explicitVerdict);
  const verdict = hasExplicitVerdict
    ? resolveEffectiveCitationVerdict(citationCheck, explicitVerdict)
    : record
      ? 'unaudited'
      : undefined;
  const verification = getCitationStatusDisplay(verdict, Boolean(record));
  const tierDisplay = getEpistemicTierDisplay(record?.epistemicTier);
  const stance = record?.citationStance;
  const domainLabel = extractSourceLabel(record?.url, record?.title, record?.provider);
  const ordinal = extractCitationOrdinal(evId);
  const paddedOrdinal = ordinal.padStart(2, '0');
  const trimmedDisplayLabel = effectiveDisplayLabel?.trim() || undefined;
  const resolvedCompactText =
    trimmedDisplayLabel ??
    (effectiveDisplayNumber !== undefined ? `[${effectiveDisplayNumber}]` : `[${paddedOrdinal}]`);
  const isNumericDisplay =
    trimmedDisplayLabel !== undefined && NUMERIC_DISPLAY_LABEL_RE.test(trimmedDisplayLabel);
  const pillNumberText = isNumericDisplay
    ? trimmedDisplayLabel
    : effectiveDisplayNumber !== undefined
      ? String(effectiveDisplayNumber)
      : ordinal;
  const ariaRefLabel =
    trimmedDisplayLabel ??
    (effectiveDisplayNumber !== undefined ? String(effectiveDisplayNumber) : paddedOrdinal);

  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openPopover = () => {
    clearCloseTimer();
    const el = triggerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const cardWidth = 368;
      const margin = 16;
      const rawLeft = rect.left + rect.width / 2 - cardWidth / 2;
      const clampedLeft = Math.max(
        margin,
        Math.min(window.innerWidth - cardWidth - margin, rawLeft),
      );
      const placement: 'above' | 'below' = rect.top > 260 ? 'above' : 'below';
      const top = placement === 'above' ? rect.top - 10 : rect.bottom + 10;
      setCoords({ top, left: clampedLeft, placement });
    }
    setHoveredCitationId(evId);
    setOpen(true);
  };

  const scheduleClose = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      setHoveredCitationId(null);
    }, 180);
  };

  const triggerClassName =
    variant === 'pill'
      ? `group inline-flex items-center gap-1.5 mx-0.5 pl-1 pr-1.5 py-[1.5px] rounded-[5px] align-baseline text-[11px] font-sans font-medium leading-[1.35] border transition-all duration-150 select-none ${
          active
            ? 'bg-ink text-paper border-ink shadow-xs'
            : record
              ? 'bg-recessed text-ink-secondary border-hairline hover:bg-ink hover:text-paper hover:border-ink'
              : 'bg-desk text-ink-muted border-hairline hover:border-hairline-strong'
        } ${className}`
      : `inline-flex items-center font-mono text-[11px] tabular-nums font-medium px-1.5 py-0.5 rounded-[5px] border transition-colors select-none ${
          active
            ? 'bg-ink text-paper border-ink'
            : 'bg-accent-tint text-accent border-hairline hover:bg-ink hover:text-paper hover:border-ink'
        } ${className}`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-citation-id={evId}
        data-citation-display={trimmedDisplayLabel}
        data-citation-number={effectiveDisplayNumber}
        data-testid={`citation-badge-${evId}`}
        data-evidence-id={evId}
        onMouseEnter={openPopover}
        onMouseLeave={scheduleClose}
        onFocus={openPopover}
        onBlur={scheduleClose}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          onInspect(evId);
        }}
        aria-label={
          record
            ? `Source ${ariaRefLabel}: ${record.title} (${domainLabel})`
            : `Inspect citation ${evId}`
        }
        className={triggerClassName}
      >
        {variant === 'pill' ? (
          trimmedDisplayLabel && !isNumericDisplay ? (
            <>
              <SiteLogo url={record?.url} label={domainLabel} size="xs" />
              <span className="max-w-[180px] truncate tracking-[-0.005em]">
                {trimmedDisplayLabel}
              </span>
            </>
          ) : (
            <>
              <SiteLogo url={record?.url} label={domainLabel} size="xs" />
              <span className="max-w-[114px] truncate tracking-[-0.005em]">{domainLabel}</span>
              <span
                className={`font-mono text-[10px] tabular-nums pl-1 border-l ${
                  active
                    ? 'border-paper/25 text-paper/85'
                    : 'border-hairline-strong text-ink-muted group-hover:border-paper/25 group-hover:text-paper/80'
                }`}
              >
                {pillNumberText}
              </span>
            </>
          )
        ) : (
          <span>{resolvedCompactText}</span>
        )}
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && coords && (
              <motion.div
                role="tooltip"
                data-testid="citation-preview-popover"
                onMouseEnter={clearCloseTimer}
                onMouseLeave={scheduleClose}
                initial={{
                  opacity: 0,
                  y: coords.placement === 'above' ? 6 : -6,
                  scale: 0.97,
                }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{
                  opacity: 0,
                  y: coords.placement === 'above' ? 4 : -4,
                  scale: 0.98,
                }}
                transition={COUNCIL_MOTION.springSnappy}
                style={{
                  position: 'fixed',
                  left: coords.left,
                  ...(coords.placement === 'above'
                    ? { bottom: Math.max(16, window.innerHeight - coords.top) }
                    : { top: coords.top }),
                  width: 368,
                }}
                className="z-50 popover-surface rounded-xl p-4 text-left pointer-events-auto border border-hairline-strong"
              >
                {record ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <SiteLogo url={record.url} label={domainLabel} size="md" />
                        <div className="min-w-0">
                          <div className="text-[12px] font-semibold text-ink truncate">
                            {domainLabel}
                          </div>
                          {(record.publishedDate || record.publicationYear) && (
                            <div className="text-[10.5px] font-mono text-ink-muted tabular-nums">
                              Published {record.publishedDate || record.publicationYear}
                            </div>
                          )}
                        </div>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${verification.tone}`}
                      >
                        {verification.icon === 'verified' ? (
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : verification.icon === 'partial' ? (
                          <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : verification.icon === 'alert' ? (
                          <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <Info className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {verification.label}
                      </span>
                    </div>

                    {(tierDisplay ||
                      record.isRetracted ||
                      record.tierBlocked ||
                      (stance && (stance.supporting > 0 || stance.contrasting > 0 || stance.mentioning > 0))) && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {tierDisplay && (
                          <span
                            title={record.epistemicTierReason || tierDisplay.label}
                            data-testid="citation-tier-pill"
                            className={`inline-flex items-center px-1.5 py-0.5 rounded-md border font-mono text-[10px] font-medium ${tierDisplay.bg}`}
                          >
                            {tierDisplay.label}
                          </span>
                        )}
                        {record.tierBlocked && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error font-mono text-[10px] font-medium">
                            Blocked (Scholarly Mode)
                          </span>
                        )}
                        {record.isRetracted && (
                          <span
                            title={record.retractionNote || 'Retracted publication'}
                            className="inline-flex items-center px-1.5 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error font-mono text-[10px] font-semibold"
                          >
                            Retracted
                          </span>
                        )}
                        {stance && (stance.supporting > 0 || stance.contrasting > 0) && (
                          <span
                            data-testid="citation-stance-badges"
                            className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums"
                          >
                            {stance.supporting > 0 && (
                              <span className="px-1.5 py-0.5 rounded-md border bg-done-tint border-done-border text-signal-done">
                                +{stance.supporting} support
                              </span>
                            )}
                            {stance.contrasting > 0 && (
                              <span className="px-1.5 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error">
                                -{stance.contrasting} contrast
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="text-[13.5px] font-semibold text-ink leading-snug">
                      {record.title}
                    </div>

                    {(record.authors?.length ||
                      typeof record.citationCount === 'number' ||
                      record.doi) && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-muted font-mono tabular-nums">
                        {record.authors && record.authors.length > 0 && (
                          <span className="font-sans text-ink-secondary truncate max-w-[200px]">
                            {record.authors.slice(0, 2).join(', ')}
                            {record.authors.length > 2 ? ' et al.' : ''}
                            {record.publicationYear ? ` (${record.publicationYear})` : ''}
                          </span>
                        )}
                        {typeof record.citationCount === 'number' && (
                          <span>{record.citationCount.toLocaleString()} cites</span>
                        )}
                        {record.citationHop && record.citationHop > 0 && (
                          <span className="text-accent">
                            1-hop {record.citationRelation === 'cited_by' ? 'cited-by' : 'ref'}
                          </span>
                        )}
                        {record.doi && (
                          <span className="truncate max-w-[160px] text-ink-muted">
                            doi:{record.doi}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="bg-desk border border-hairline rounded-lg px-3 py-2.5">
                      <p className="text-[12px] text-ink-secondary leading-[1.6] line-clamp-3 font-editorial">
                        “{record.rawSnippet}”
                      </p>
                    </div>

                    {(verification.isAlert ||
                      !verification.isVerified ||
                      citationCheck?.auditorNote) && (
                      <div
                        className={`rounded-lg border px-3 py-2 text-[11.5px] leading-snug ${verification.bg}`}
                      >
                        <span className="font-semibold">
                          {verification.isAlert
                            ? 'Auditor note: '
                            : verification.isVerified
                              ? 'Audit check: '
                              : 'Audit status: '}
                        </span>
                        {citationCheck?.auditorNote || verification.summary}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11.5px] text-ink-muted">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setOpen(false);
                          onInspect(evId);
                        }}
                        className="inline-flex items-center gap-1 font-medium text-ink hover:text-accent transition-colors"
                      >
                        <BooksMethodIcon className="w-3.5 h-3.5" aria-hidden="true" />
                        Inspect Dossier
                      </button>
                      {record.url && isSafeExternalUrl(record.url) && (
                        <a
                          href={record.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-accent hover:text-accent-bright hover:underline font-medium"
                        >
                          Open source
                          <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="text-[12px] font-medium text-ink">Reference {evId}</div>
                    <p className="text-[11.5px] text-ink-muted">
                      Click to inspect evidence details for this citation anchor.
                    </p>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
});
