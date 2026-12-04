import { createContext, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, CheckCircle2, AlertCircle, BookOpen } from 'lucide-react';
import type { CitationCheck, CitationVerdict, EvidenceRecord } from '../council/types';
import { extractCitationOrdinal, extractSourceLabel } from '../council/markdownBridge';
import { isSafeExternalUrl } from '../council/protocol';
import { SiteLogo } from './SiteLogo';

export interface EvidenceRegistryContextValue {
  evidenceMap: Map<string, EvidenceRecord>;
  verdictMap: Map<string, CitationVerdict>;
  citationMap: Map<string, CitationCheck>;
  activeEvidenceId: string | null;
  onInspectEvidence: (evId: string) => void;
}

export const EvidenceRegistryContext = createContext<EvidenceRegistryContextValue>({
  evidenceMap: new Map(),
  verdictMap: new Map(),
  citationMap: new Map(),
  activeEvidenceId: null,
  onInspectEvidence: () => {},
});

function getVerificationDisplay(verdict: CitationVerdict | undefined, hasRecord: boolean) {
  if (verdict === 'contradicted') {
    return {
      label: 'Source conflict',
      tone: 'text-[#B91C1C]',
      bg: 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]',
      summary: 'Another indexed source contradicts this claim. Open the dossier to compare.',
      isAlert: true,
    };
  }
  if (verdict === 'unsupported') {
    return {
      label: 'Needs second source',
      tone: 'text-[#B45309]',
      bg: 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]',
      summary: 'Auditor flagged a partial coverage gap for this claim and requested a corroborating source.',
      isAlert: true,
    };
  }
  if (verdict === 'pending') {
    return {
      label: 'Indexed source',
      tone: 'text-[#525A6A]',
      bg: 'bg-[#F8F9FB] border-[#E4E7EC] text-[#3F4654]',
      summary: 'Retrieved from primary web source; automated citation audit is pending.',
      isAlert: false,
    };
  }
  if (hasRecord) {
    return {
      label: 'Verified source',
      tone: 'text-[#15803D]',
      bg: 'bg-[#ECFDF5] border-[#BBF7D0] text-[#166534]',
      summary: 'Claim verified directly against the retrieved primary source excerpt.',
      isAlert: false,
    };
  }
  return {
    label: 'Unlinked reference',
    tone: 'text-[#6C7486]',
    bg: 'bg-[#F8F9FB] border-[#E4E7EC] text-[#525A6A]',
    summary: 'Reference anchor not matched to an indexed evidence record yet.',
    isAlert: false,
  };
}

function EvidenceCitationNodeView({ node }: NodeViewProps) {
  const evId = String(node.attrs.evId ?? '');
  const { evidenceMap, verdictMap, citationMap, activeEvidenceId, onInspectEvidence } =
    useContext(EvidenceRegistryContext);

  const [hovered, setHovered] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'above' | 'below' } | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const record = evidenceMap.get(evId);
  const citationCheck = citationMap.get(evId);
  const verdict = citationCheck?.verdict ?? verdictMap.get(evId) ?? (record ? 'verified' : undefined);
  const verification = getVerificationDisplay(verdict, Boolean(record));
  const isActive = activeEvidenceId === evId;
  const domainLabel = extractSourceLabel(record?.url, record?.title, record?.provider);
  const ordinal = extractCitationOrdinal(evId);

  const openPopover = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const el = triggerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const cardWidth = 368;
      const margin = 16;
      const rawLeft = rect.left + rect.width / 2 - cardWidth / 2;
      const clampedLeft = Math.max(margin, Math.min(window.innerWidth - cardWidth - margin, rawLeft));
      const spaceAbove = rect.top;
      const placement: 'above' | 'below' = spaceAbove > 250 ? 'above' : 'below';
      const top = placement === 'above' ? rect.top - 10 : rect.bottom + 10;
      setCoords({ top, left: clampedLeft, placement });
    }
    setHovered(true);
  };

  const scheduleClose = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setHovered(false);
    }, 150);
  };

  return (
    <NodeViewWrapper as="span" className="inline align-baseline" contentEditable={false}>
      <button
        ref={triggerRef}
        type="button"
        data-citation-id={evId}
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
          setHovered(false);
          onInspectEvidence(evId);
        }}
        aria-label={
          record
            ? `Source ${ordinal}: ${record.title} (${domainLabel})`
            : `Inspect citation ${evId}`
        }
        className={`group inline-flex items-center gap-1.5 mx-0.5 pl-1 pr-1.5 py-[1.5px] rounded-[5px] align-baseline text-[11px] font-sans font-medium leading-[1.35] border transition-all duration-150 select-none ${
          isActive
            ? 'bg-[#111317] text-white border-[#111317] shadow-xs'
            : record
              ? 'bg-[#F2F4F7] text-[#343A46] border-[#111317]/10 hover:bg-[#111317] hover:text-white hover:border-[#111317]'
              : 'bg-[#F8F9FB] text-[#6C7486] border-[#E4E7EC] hover:border-[#111317]/30'
        }`}
      >
        <SiteLogo url={record?.url} label={domainLabel} size="xs" />
        <span className="max-w-[114px] truncate tracking-[-0.005em]">{domainLabel}</span>
        <span
          className={`font-mono text-[10px] tabular-nums pl-1 border-l ${
            isActive
              ? 'border-white/25 text-white/85'
              : 'border-[#111317]/12 text-[#6C7486] group-hover:border-white/25 group-hover:text-white/80'
          }`}
        >
          {ordinal}
        </span>
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {hovered && coords && (
              <motion.div
                role="tooltip"
                onMouseEnter={() => {
                  if (closeTimerRef.current) {
                    window.clearTimeout(closeTimerRef.current);
                    closeTimerRef.current = null;
                  }
                }}
                onMouseLeave={scheduleClose}
                initial={{ opacity: 0, y: coords.placement === 'above' ? 6 : -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: coords.placement === 'above' ? 4 : -4, scale: 0.98 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                style={{
                  position: 'fixed',
                  left: coords.left,
                  ...(coords.placement === 'above'
                    ? { bottom: Math.max(16, window.innerHeight - coords.top) }
                    : { top: coords.top }),
                  width: 368,
                }}
                className="z-50 popover-surface rounded-xl p-4 text-left pointer-events-auto"
              >
                {record ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <SiteLogo url={record.url} label={domainLabel} size="md" />
                        <div className="min-w-0">
                          <div className="text-[12px] font-semibold text-[#111317] truncate">
                            {domainLabel}
                          </div>
                          {record.publishedDate && (
                            <div className="text-[10.5px] font-mono text-[#6C7486] tabular-nums">
                              Published {record.publishedDate}
                            </div>
                          )}
                        </div>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${verification.tone}`}
                      >
                        {verification.isAlert ? (
                          <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {verification.label}
                      </span>
                    </div>

                    <div className="text-[13.5px] font-semibold text-[#111317] leading-snug">
                      {record.title}
                    </div>

                    {(record.authors?.length ||
                      typeof record.citationCount === 'number' ||
                      record.doi) && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#525A6A] font-mono tabular-nums">
                        {record.authors && record.authors.length > 0 && (
                          <span className="font-sans text-[#3F4654] truncate max-w-[200px]">
                            {record.authors.slice(0, 2).join(', ')}
                            {record.authors.length > 2 ? ' et al.' : ''}
                            {record.publicationYear ? ` (${record.publicationYear})` : ''}
                          </span>
                        )}
                        {typeof record.citationCount === 'number' && (
                          <span>{record.citationCount.toLocaleString()} cites</span>
                        )}
                        {record.citationHop && record.citationHop > 0 && (
                          <span className="text-[#1D4ED8]">
                            1-hop {record.citationRelation === 'cited_by' ? 'cited-by' : 'ref'}
                          </span>
                        )}
                        {record.doi && (
                          <span className="truncate max-w-[160px] text-[#6C7486]">
                            doi:{record.doi}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="bg-[#F7F8FA] border border-[#EEF0F3] rounded-lg px-3 py-2.5">
                      <p className="text-[12px] text-[#3F4654] leading-[1.6] line-clamp-3 font-editorial">
                        “{record.rawSnippet}”
                      </p>
                    </div>

                    {(verification.isAlert || citationCheck?.auditorNote) && (
                      <div className={`rounded-lg border px-3 py-2 text-[11.5px] leading-snug ${verification.bg}`}>
                        <span className="font-semibold">
                          {verification.isAlert ? 'Auditor note: ' : 'Audit check: '}
                        </span>
                        {citationCheck?.auditorNote || verification.summary}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11.5px] text-[#6C7486]">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setHovered(false);
                          onInspectEvidence(evId);
                        }}
                        className="inline-flex items-center gap-1 font-medium text-[#111317] hover:text-[#1D4ED8] transition-colors"
                      >
                        <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                        Inspect dossier
                      </button>
                      {record.url && isSafeExternalUrl(record.url) && (
                        <a
                          href={record.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-[#1D4ED8] hover:underline font-medium"
                        >
                          Open source
                          <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="text-[12px] font-medium text-[#111317]">
                      Reference {evId}
                    </div>
                    <p className="text-[11.5px] text-[#6C7486]">
                      Click to inspect evidence details for this citation anchor.
                    </p>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </NodeViewWrapper>
  );
}

export const EvidenceCitationExtension = Node.create({
  name: 'evidenceCitation',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      evId: {
        default: 'ev-1',
        parseHTML: (element) => element.getAttribute('data-ev-id') ?? 'ev-1',
        renderHTML: (attributes) => ({
          'data-ev-id': attributes.evId,
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="evidence-citation"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-type': 'evidence-citation' }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EvidenceCitationNodeView);
  },
});
