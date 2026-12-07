import React, { Suspense, useContext, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  BarChart3,
  Box,
  Check,
  Copy,
  Database,
  GitFork,
  Layers,
  Maximize2,
  Network,
  ShieldCheck,
  Sigma,
  TrendingUp,
  X,
} from 'lucide-react';
import { EvidenceRegistryContext } from '../../components/EvidenceCitationExtension';
import { CitationBadge } from '../../components/CitationBadge';
import { COUNCIL_MOTION } from '../../design/motion';
import {
  isOptionalHeavyEngine,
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
      return <Network className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'markmap':
      return <GitFork className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'echarts':
      return <BarChart3 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'mafs':
      return <Sigma className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'function_plot':
      return <TrendingUp className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'plotly':
      return <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
    case 'r3f':
      return <Box className="h-3.5 w-3.5 text-accent" aria-hidden="true" />;
  }
}

export const VisualSourceFooter: React.FC<{
  sourceIds: string[];
  note?: string;
}> = ({ sourceIds, note }) => {
  const { evidenceMap, verdictMap, citationMap, activeEvidenceId, onInspectEvidence } =
    useContext(EvidenceRegistryContext);
  if (sourceIds.length === 0 && !note) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-hairline bg-recessed/70 px-5 py-3 text-[11.5px]">
      {note ? (
        <p className="m-0 max-w-2xl leading-snug text-ink-secondary">{note}</p>
      ) : (
        <span className="text-ink-muted">Source-grounded interactive figure</span>
      )}

      {sourceIds.length > 0 ? (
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
    <div className="h-5 w-5 animate-spin rounded-full border-2 border-hairline-strong border-t-accent" />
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
  const [heavyEngineUnlocked, setHeavyEngineUnlocked] = useState(false);

  useEffect(() => {
    if (!expandedModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpandedModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expandedModal]);

  const parsedResult = useMemo(() => {
    if (directSpec) {
      return { spec: directSpec, error: undefined, issues: undefined };
    }
    if (typeof rawSpec === 'string') {
      return parseVisualArtifactSpec(rawSpec);
    }
    return { spec: null, error: 'Missing visual specification', issues: undefined };
  }, [directSpec, rawSpec]);

  const serializedForFallback = useMemo(() => {
    if (typeof rawSpec === 'string' && rawSpec.trim()) return rawSpec;
    if (directSpec) return JSON.stringify(directSpec, null, 2);
    return '';
  }, [directSpec, rawSpec]);

  if (!parsedResult.spec) {
    const canRepair = Boolean(onRepairSpec && repairVisualSpecLocally(serializedForFallback));
    return (
      <div className="rounded-2xl border border-hairline bg-paper p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.07em] text-signal-warn">
              Visual Schema Validation Notice
            </div>
            <p className="mt-1 text-sm font-medium text-ink">
              {parsedResult.error || 'Unable to parse visualization specification'}
            </p>
          </div>
          {canRepair && onRepairSpec ? (
            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={() => {
                const repaired = repairVisualSpecLocally(serializedForFallback);
                if (repaired) onRepairSpec(repaired);
              }}
              className="btn-ink rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              Repair Spec
            </motion.button>
          ) : null}
        </div>
        {serializedForFallback ? (
          <pre className="mt-3 max-h-48 overflow-auto rounded-lg border border-hairline bg-recessed p-3 font-mono text-[11px] leading-relaxed text-ink-secondary">
            {serializedForFallback}
          </pre>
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
      window.setTimeout(() => setCopiedSpec(false), 1600);
    } catch {
      setCopiedSpec(false);
    }
  };

  const spec = parsedResult.spec;
  const meta = VISUAL_ENGINE_META[spec.kind];
  const isHeavyGated = isOptionalHeavyEngine(spec.kind) && !heavyEngineUnlocked;
  const LazyEngine = VISUAL_ENGINE_REGISTRY[spec.kind];
  const expandedSpec = expandedModal
    ? ({ ...spec, height: Math.max(spec.height ?? 380, 520) } as VisualArtifactSpec)
    : spec;

  const provenance = spec.provenance;
  const isDataBound = provenance?.status === 'data_bound';
  const showIllustrativeBadge =
    provenance?.status === 'illustrative_unverified' ||
    (!provenance && (spec.kind === 'echarts' || spec.kind === 'plotly'));

  const renderEngineBody = (targetSpec: VisualArtifactSpec, skeletonHeight?: number) => {
    if (isHeavyGated) {
      return (
        <div
          data-testid="visual-heavy-engine-gate"
          className="flex flex-col items-center justify-center gap-3 bg-recessed/60 px-6 py-10 text-center"
          style={{ minHeight: Math.min(skeletonHeight ?? 260, 320) }}
        >
          <div className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-muted">
            <Database className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{meta.label} · {meta.payloadNote || 'Optional Heavy Engine'}</span>
          </div>
          <p className="m-0 max-w-md text-[12.5px] leading-relaxed text-ink-secondary">
            This figure uses an optional scientific rendering engine that is deferred from the core publication bundle to keep the workspace fast.
          </p>
          <button
            type="button"
            onClick={() => setHeavyEngineUnlocked(true)}
            data-testid="load-optional-engine-btn"
            className="btn-ink inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium"
          >
            Load Optional Scientific Engine
          </button>
        </div>
      );
    }

    return (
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
  };

  return (
    <>
      <div
        data-visual-engine={spec.kind}
        data-visual-tier={meta.tier}
        className="overflow-hidden rounded-2xl border border-hairline bg-paper shadow-[var(--shadow-paper)] transition-colors"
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
                {isDataBound ? (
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
                    <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-[220px]">
                      Data Bound{provenance?.sourceLabel ? `: ${provenance.sourceLabel}` : ''}
                    </span>
                  </span>
                ) : showIllustrativeBadge ? (
                  <span
                    data-testid="visual-provenance-badge"
                    data-provenance="illustrative_unverified"
                    className="ml-1 inline-flex items-center gap-1 rounded-full border border-signal-warn/40 bg-signal-warn/10 px-2 py-0.5 font-mono text-[10px] font-medium normal-case tracking-normal text-signal-warn"
                    title="Numeric series could not be automatically matched to cited evidence snippets or extraction matrix rows"
                  >
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Illustrative / Unverified</span>
                  </span>
                ) : null}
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
            className="fixed inset-0 z-50 bg-backdrop backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-8"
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
                  <div className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.07em] text-ink-muted">
                    <EngineIcon kind={spec.kind} />
                    <span>{meta.label}</span>
                    {'unit' in spec && spec.unit ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="normal-case">{spec.unit}</span>
                      </>
                    ) : null}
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
      </AnimatePresence>
    </>
  );
};
