import React, { Suspense, useContext, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  Copy,
  Maximize2,
  X,
} from 'lucide-react';
import { SealCheckIcon, SwissMetroSplitIcon, TopologyStarIcon } from '../../components/icons';
import { EvidenceRegistryContext } from '../../components/EvidenceCitationExtension';
import { CitationBadge } from '../../components/CitationBadge';
import { COUNCIL_MOTION } from '../../design/motion';
import { useSafeTimeout } from '../../hooks/useSafeTimeout';
import {
  VISUAL_ENGINE_META,
  VISUAL_ENGINE_REGISTRY,
} from './registry';
import {
  parseVisualArtifactSpec,
  repairVisualSpecLocally,
  type VisualArtifactSpec,
  type VisualKind,
} from './schemas';
import { VisualErrorBoundary } from './VisualErrorBoundary';

function EngineIcon({ kind }: { kind: VisualKind }) {
  switch (kind) {
    case 'reactflow':
      return <TopologyStarIcon className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'markmap':
      return <SwissMetroSplitIcon className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'echarts':
      return <BarChart3 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
  }
}

export const VisualSourceFooter: React.FC<{
  sourceIds: string[];
  note?: string;
}> = ({ sourceIds, note }) => {
  const { evidenceMap, verdictMap, citationMap, activeEvidenceId, hideCitations, onInspectEvidence } =
    useContext(EvidenceRegistryContext);
  const visibleSourceIds = hideCitations ? [] : sourceIds;
  if (visibleSourceIds.length === 0 && !note) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-hairline bg-recessed/70 px-5 py-3 text-[11.5px]">
      {note ? (
        <p className="m-0 max-w-2xl leading-snug text-ink-secondary">{note}</p>
      ) : (
        <span className="text-ink-muted">
          Source-grounded <span className="print-hide">interactive </span>figure
        </span>
      )}

      {visibleSourceIds.length > 0 ? (
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-faint">
            Sources
          </span>
          {sourceIds.map((evId) => (
            <CitationBadge
              key={evId}
              evId={evId}
              record={evidenceMap.get(evId)}
              verdict={verdictMap.get(evId)}
              citationCheck={citationMap.get(evId)}
              active={activeEvidenceId === evId}
              variant="pill"
              onInspect={onInspectEvidence}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
};

const VisualLoadingSkeleton: React.FC<{ label: string; height?: number }> = ({
  label,
  height = 320,
}) => (
  <div
    className="flex flex-col items-center justify-center gap-2.5 bg-recessed/60 px-6 text-center"
    style={{ minHeight: height }}
  >
    <div className="h-5 w-5 council-spinner-step rounded-full border-2 border-hairline-strong border-t-accent" />
    <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-ink-muted">
      Loading {label}…
    </span>
  </div>
);

export interface VisualRendererProps {
  spec?: VisualArtifactSpec;
  rawSpec?: string;
  onInspectEvidence?: (evId: string) => void;
  onRepairSpec?: (repairedJson: string) => void;
  showHeader?: boolean;
  showFooter?: boolean;
}

export const VisualRenderer: React.FC<VisualRendererProps> = ({
  spec: directSpec,
  rawSpec,
  onInspectEvidence,
  onRepairSpec,
  showHeader = true,
  showFooter = true,
}) => {
  const evidenceCtx = useContext(EvidenceRegistryContext);
  const handleInspect = onInspectEvidence ?? evidenceCtx.onInspectEvidence;
  const [expandedModal, setExpandedModal] = useState(false);
  const [copiedSpec, setCopiedSpec] = useState(false);
  const { setSafeTimeout } = useSafeTimeout();

  useEffect(() => {
    if (!expandedModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setExpandedModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [expandedModal]);

  const parsedResult = useMemo(() => {
    if (directSpec) {
      return { spec: directSpec, error: undefined, issues: undefined };
    }
    if (typeof rawSpec === 'string') {
      const direct = parseVisualArtifactSpec(rawSpec);
      if (direct.spec) return direct;
      const repaired = repairVisualSpecLocally(rawSpec);
      if (repaired) {
        const retried = parseVisualArtifactSpec(repaired);
        if (retried.spec) return retried;
      }
      return direct;
    }
    return { spec: null, error: 'Missing visual specification', issues: undefined };
  }, [directSpec, rawSpec]);

  const serializedForFallback = useMemo(() => {
    if (parsedResult.spec) return JSON.stringify(parsedResult.spec, null, 2);
    if (typeof rawSpec === 'string' && rawSpec.trim()) return rawSpec;
    if (directSpec) return JSON.stringify(directSpec, null, 2);
    return '';
  }, [directSpec, parsedResult.spec, rawSpec]);

  if (!parsedResult.spec) {
    const canRepair = Boolean(onRepairSpec && repairVisualSpecLocally(serializedForFallback));
    return (
      <div
        data-testid="visual-unavailable-card"
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-hairline bg-recessed/50 px-5 py-4"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-paper text-ink-muted">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="font-mono text-[10.5px] uppercase tracking-[0.07em] text-ink-muted">
              Visual Unavailable
            </div>
            <p className="mt-0.5 text-[12.5px] text-ink-secondary">
              This interactive figure could not be rendered from the current specification.
            </p>
          </div>
        </div>
        {canRepair && onRepairSpec ? (
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            onClick={() => {
              const repaired = repairVisualSpecLocally(serializedForFallback);
              if (repaired) onRepairSpec(repaired);
            }}
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent rounded-lg px-3 py-1.5 text-xs font-medium shrink-0"
          >
            Repair Spec
          </motion.button>
        ) : null}
      </div>
    );
  }

  const handleCopySpec = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!serializedForFallback) return;
    try {
      await navigator.clipboard.writeText(serializedForFallback);
      setCopiedSpec(true);
      setSafeTimeout(() => setCopiedSpec(false), 1600);
    } catch {
      setCopiedSpec(false);
    }
  };

  const spec = parsedResult.spec;
  const meta = VISUAL_ENGINE_META[spec.kind];
  const LazyEngine = VISUAL_ENGINE_REGISTRY[spec.kind];
  const expandedSpec = expandedModal
    ? ({ ...spec, height: Math.max(spec.height ?? 380, 520) } as VisualArtifactSpec)
    : spec;

  const provenance = spec.provenance;
  const isDataBound = provenance?.status === 'data_bound';
  const showIllustrativeBadge =
    provenance?.status === 'illustrative_unverified' || !provenance;

  const provenanceBadge = isDataBound ? (
    <span
      data-testid="visual-provenance-badge"
      data-provenance="data_bound"
      className="ml-1 inline-flex items-center gap-1 rounded-full border border-signal-done/35 bg-signal-done/10 px-2 py-0.5 font-mono text-[10px] font-medium normal-case tracking-normal text-signal-done"
      title={
        provenance?.totalNumericPoints
          ? `${provenance.verifiedNumericMatches ?? 0}/${provenance.totalNumericPoints} plotted values verified against cited evidence`
          : 'Grounded in cited evidence'
      }
    >
      <SealCheckIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="truncate max-w-[220px]">
        Data Bound{provenance?.sourceLabel ? `: ${provenance.sourceLabel}` : ''}
      </span>
    </span>
  ) : showIllustrativeBadge ? (
    <span
      data-testid="visual-provenance-badge"
      data-provenance="illustrative_unverified"
      className="print-hide ml-1 inline-flex items-center gap-1 rounded-full border border-signal-warn/40 bg-signal-warn/10 px-2 py-0.5 font-mono text-[10px] font-medium normal-case tracking-normal text-signal-warn"
      title="Numeric series could not be automatically matched to cited evidence snippets or extraction matrix rows"
    >
      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>Illustrative / Unverified</span>
    </span>
  ) : null;

  const renderEngineBody = (targetSpec: VisualArtifactSpec, skeletonHeight?: number) => (
    <VisualErrorBoundary
      engineLabel={meta.label}
      rawSpec={serializedForFallback}
      onRepairSpec={onRepairSpec}
    >
      <Suspense fallback={<VisualLoadingSkeleton label={meta.label} height={skeletonHeight} />}>
        <LazyEngine spec={targetSpec} onInspectEvidence={handleInspect} />
      </Suspense>
    </VisualErrorBoundary>
  );

  return (
    <>
      <div
        data-visual-engine={spec.kind}
        data-visual-tier={meta.tier}
        className="overflow-hidden rounded-2xl border border-hairline bg-paper shadow-[var(--shadow-paper)] print:shadow-none print:rounded-lg transition-colors"
        style={{ fontFamily: 'var(--font-sans)' }}
      >
        {showHeader ? (
          <div className="flex items-start justify-between gap-3 border-b border-hairline bg-paper px-5 py-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.07em] text-ink-muted">
                <EngineIcon kind={spec.kind} />
                <span>{meta.label}</span>
                {'unit' in spec && spec.unit ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="normal-case">{spec.unit}</span>
                  </>
                ) : null}
                {provenanceBadge}
              </div>
              <figcaption className="font-editorial text-[17.5px] font-medium leading-snug tracking-[-0.015em] text-ink">
                {spec.title}
              </figcaption>
              {spec.subtitle ? (
                <p className="m-0 text-[12.5px] text-ink-secondary">{spec.subtitle}</p>
              ) : null}
            </div>
            <div className="print-hide shrink-0 flex items-center gap-1">
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                contentEditable={false}
                onClick={handleCopySpec}
                aria-label={`Copy ${spec.title} JSON spec`}
                title="Copy Spec JSON"
                data-testid="visual-copy-spec-btn"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg font-mono text-[10.5px] text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
              >
                {copiedSpec ? (
                  <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                ) : (
                  <Copy className="w-3 h-3" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">{copiedSpec ? 'Copied' : 'JSON'}</span>
              </motion.button>
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                contentEditable={false}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setExpandedModal(true);
                }}
                aria-label={`Expand ${spec.title} to full view`}
                title="Expand figure"
                data-testid="visual-expand-btn"
                className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              </motion.button>
            </div>
          </div>
        ) : null}

        {renderEngineBody(spec, spec.height)}

        {showFooter ? <VisualSourceFooter sourceIds={spec.sourceIds} note={spec.note} /> : null}
      </div>

      {typeof document !== 'undefined'
        ? createPortal(
            <AnimatePresence>
              {expandedModal && (
                <motion.div
                  role="dialog"
                  aria-modal="true"
                  aria-label={`Expanded visual: ${spec.title}`}
                  data-testid="visual-focus-modal"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  onClick={() => setExpandedModal(false)}
                  className="print-hide fixed inset-0 z-[80] bg-backdrop backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-8"
                >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, y: 4 }}
              transition={COUNCIL_MOTION.springDrawer}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-6xl max-h-[92vh] overflow-y-auto rounded-2xl border border-hairline-strong bg-elevated shadow-[var(--shadow-popover)]"
            >
              <div className="flex items-start justify-between gap-4 border-b border-hairline px-6 py-4 bg-elevated sticky top-0 z-10">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.07em] text-ink-muted">
                    <EngineIcon kind={spec.kind} />
                    <span>{meta.label}</span>
                    {'unit' in spec && spec.unit ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="normal-case">{spec.unit}</span>
                      </>
                    ) : null}
                    {provenanceBadge}
                  </div>
                  <div className="font-editorial text-[20px] font-medium text-ink leading-snug">
                    {spec.title}
                  </div>
                  {spec.subtitle && (
                    <p className="m-0 text-[13px] text-ink-secondary">{spec.subtitle}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setExpandedModal(false)}
                  aria-label="Close expanded figure"
                  className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-recessed transition-colors shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {renderEngineBody(expandedSpec, 520)}

              <VisualSourceFooter sourceIds={spec.sourceIds} note={spec.note} />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>,
            document.body,
          )
        : null}
    </>
  );
};
