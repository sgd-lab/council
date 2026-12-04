import React, { Suspense, useContext, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Box,
  GitFork,
  Layers,
  Maximize2,
  Network,
  Sigma,
  TrendingUp,
  X,
} from 'lucide-react';
import { extractCitationOrdinal, extractSourceLabel } from '../../council/markdownBridge';
import { EvidenceRegistryContext } from '../../components/EvidenceCitationExtension';
import { SiteLogo } from '../../components/SiteLogo';
import { VISUAL_ENGINE_META, VISUAL_ENGINE_REGISTRY } from './registry';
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
      return <Network className="h-3.5 w-3.5 text-[#111317]" aria-hidden="true" />;
    case 'markmap':
      return <GitFork className="h-3.5 w-3.5 text-[#111317]" aria-hidden="true" />;
    case 'echarts':
      return <BarChart3 className="h-3.5 w-3.5 text-[#111317]" aria-hidden="true" />;
    case 'mafs':
      return <Sigma className="h-3.5 w-3.5 text-[#111317]" aria-hidden="true" />;
    case 'function_plot':
      return <TrendingUp className="h-3.5 w-3.5 text-[#111317]" aria-hidden="true" />;
    case 'plotly':
      return <Layers className="h-3.5 w-3.5 text-[#111317]" aria-hidden="true" />;
    case 'r3f':
      return <Box className="h-3.5 w-3.5 text-[#111317]" aria-hidden="true" />;
  }
}

export const VisualSourceFooter: React.FC<{
  sourceIds: string[];
  note?: string;
}> = ({ sourceIds, note }) => {
  const { evidenceMap, onInspectEvidence } = useContext(EvidenceRegistryContext);
  if (sourceIds.length === 0 && !note) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[#EEF0F3] bg-[#FAFBFD] px-5 py-3 text-[11.5px]">
      {note ? (
        <p className="m-0 max-w-2xl leading-snug text-[#525A6A]">{note}</p>
      ) : (
        <span className="text-[#6C7486]">Source-grounded interactive figure</span>
      )}

      {sourceIds.length > 0 ? (
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#8A92A4]">
            Sources
          </span>
          {sourceIds.map((evId) => {
            const ev = evidenceMap.get(evId);
            const domain = extractSourceLabel(ev?.url, ev?.title, ev?.provider);
            const ord = extractCitationOrdinal(evId);
            return (
              <button
                key={evId}
                type="button"
                contentEditable={false}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onInspectEvidence(evId);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#E4E7EC] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[#343A46] transition-colors hover:border-[#111317]/35 hover:text-[#111317]"
                title={ev ? `${ev.title} (${evId})` : evId}
              >
                {ev?.url ? <SiteLogo url={ev.url} label={domain} size="xs" /> : null}
                <span className="max-w-[110px] truncate">{domain}</span>
                <span className="font-mono text-[10px] tabular-nums text-[#8A92A4]">[{ord}]</span>
              </button>
            );
          })}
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
    className="flex flex-col items-center justify-center gap-2.5 bg-[#FAFBFD] px-6 text-center"
    style={{ minHeight: height }}
  >
    <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#E4E7EC] border-t-[#111317]" />
    <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-[#667085]">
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
      <div className="rounded-2xl border border-[#E4E7EC] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.07em] text-[#B45309]">
              Visual Schema Validation Notice
            </div>
            <p className="mt-1 text-sm font-medium text-[#111317]">
              {parsedResult.error || 'Unable to parse visualization specification'}
            </p>
          </div>
          {canRepair && onRepairSpec ? (
            <button
              type="button"
              onClick={() => {
                const repaired = repairVisualSpecLocally(serializedForFallback);
                if (repaired) onRepairSpec(repaired);
              }}
              className="rounded-lg border border-[#111317] bg-[#111317] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#272B35]"
            >
              Repair Spec
            </button>
          ) : null}
        </div>
        {serializedForFallback ? (
          <pre className="mt-3 max-h-48 overflow-auto rounded-lg border border-[#ECEFF3] bg-[#FAFBFD] p-3 font-mono text-[11px] leading-relaxed text-[#475467]">
            {serializedForFallback}
          </pre>
        ) : null}
      </div>
    );
  }

  const spec = parsedResult.spec;
  const meta = VISUAL_ENGINE_META[spec.kind];
  const LazyEngine = VISUAL_ENGINE_REGISTRY[spec.kind];
  const expandedSpec = expandedModal
    ? ({ ...spec, height: Math.max(spec.height ?? 380, 520) } as VisualArtifactSpec)
    : spec;

  return (
    <>
      <div
        data-visual-engine={spec.kind}
        data-visual-tier={meta.tier}
        className="overflow-hidden rounded-2xl border border-[#E4E7EC] bg-white shadow-[0_1px_2px_rgba(17,19,23,0.03)]"
        style={{ fontFamily: 'var(--font-sans)' }}
      >
        {showHeader ? (
          <div className="flex items-start justify-between gap-3 border-b border-[#EEF0F3] px-5 py-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.07em] text-[#6C7486]">
                <EngineIcon kind={spec.kind} />
                <span>{meta.label}</span>
                {'unit' in spec && spec.unit ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="normal-case">{spec.unit}</span>
                  </>
                ) : null}
              </div>
              <figcaption className="font-editorial text-[17.5px] font-medium leading-snug tracking-[-0.015em] text-[#111317]">
                {spec.title}
              </figcaption>
              {spec.subtitle ? (
                <p className="m-0 text-[12.5px] text-[#525A6A]">{spec.subtitle}</p>
              ) : null}
            </div>
            <button
              type="button"
              contentEditable={false}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setExpandedModal(true);
              }}
              aria-label={`Expand ${spec.title} to full view`}
              title="Expand figure"
              data-testid="visual-expand-btn"
              className="print-hide shrink-0 p-1.5 rounded-lg text-[#6C7486] hover:text-[#111317] hover:bg-[#F2F4F7] transition-colors"
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <VisualErrorBoundary
          engineLabel={meta.label}
          rawSpec={serializedForFallback}
          onRepairSpec={onRepairSpec}
        >
          <Suspense fallback={<VisualLoadingSkeleton label={meta.label} height={spec.height} />}>
            <LazyEngine spec={spec} onInspectEvidence={handleInspect} />
          </Suspense>
        </VisualErrorBoundary>

        {showFooter ? <VisualSourceFooter sourceIds={spec.sourceIds} note={spec.note} /> : null}
      </div>

      {expandedModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Expanded visual: ${spec.title}`}
          data-testid="visual-focus-modal"
          onClick={() => setExpandedModal(false)}
          className="fixed inset-0 z-50 bg-[#111317]/55 backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-8"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-6xl max-h-[92vh] overflow-y-auto rounded-2xl border border-[#E4E7EC] bg-white shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[#EEF0F3] px-6 py-4 bg-white sticky top-0 z-10">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.07em] text-[#6C7486]">
                  <EngineIcon kind={spec.kind} />
                  <span>{meta.label}</span>
                  {'unit' in spec && spec.unit ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="normal-case">{spec.unit}</span>
                    </>
                  ) : null}
                </div>
                <div className="font-editorial text-[20px] font-medium text-[#111317] leading-snug">
                  {spec.title}
                </div>
                {spec.subtitle && (
                  <p className="m-0 text-[13px] text-[#525A6A]">{spec.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setExpandedModal(false)}
                aria-label="Close expanded figure"
                className="p-1.5 rounded-lg text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7] transition-colors shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <VisualErrorBoundary
              engineLabel={meta.label}
              rawSpec={serializedForFallback}
              onRepairSpec={onRepairSpec}
            >
              <Suspense fallback={<VisualLoadingSkeleton label={meta.label} height={520} />}>
                <LazyEngine spec={expandedSpec} onInspectEvidence={handleInspect} />
              </Suspense>
            </VisualErrorBoundary>

            <VisualSourceFooter sourceIds={spec.sourceIds} note={spec.note} />
          </div>
        </div>
      )}
    </>
  );
};
