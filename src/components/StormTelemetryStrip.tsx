import { memo, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Database,
  FileText,
  History,
  Layers,
  Loader2,
  SkipForward,
  Square,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import type {
  EvidenceRecord,
  StormAtomicClaim,
  StormDagNodeStatus,
  StormDagNodeTrace,
  StormDagPieceRole,
  StormMachineState,
  StormModelTier,
  StormRoundtableData,
} from '../council/types';
import type { buildCitationStatusMaps } from '../council/citationStatus';
import { COUNCIL_MOTION } from '../design/motion';
import { CitationBadge } from './CitationBadge';

type CitationMaps = { evidenceMap: Map<string, EvidenceRecord> } & ReturnType<typeof buildCitationStatusMaps>;

interface StormTelemetryStripProps {
  roundtable: StormRoundtableData;
  citationMaps: CitationMaps;
  onInspectEvidence: (evidenceId: string) => void;
  optimisticAborted?: boolean;
}

const ACTIVE_FSM_STATES = new Set<StormMachineState>([
  'INIT',
  'DECOMPOSING',
  'CRITIQUING',
  'SYNTHESIZING',
]);

export function isStormMachineActive(state?: StormMachineState): boolean {
  return Boolean(state && ACTIVE_FSM_STATES.has(state));
}

const FSM_META: Record<
  StormMachineState,
  { label: string; badgeCls: string; Icon: LucideIcon; spin?: boolean }
> = {
  IDLE: {
    label: 'IDLE',
    badgeCls: 'bg-desk border-hairline text-ink-muted',
    Icon: Circle,
  },
  INIT: {
    label: 'INIT',
    badgeCls: 'bg-recessed border-hairline-strong text-ink',
    Icon: Loader2,
    spin: true,
  },
  DECOMPOSING: {
    label: 'DECOMPOSING',
    badgeCls: 'bg-recessed border-hairline-strong text-ink',
    Icon: Loader2,
    spin: true,
  },
  CRITIQUING: {
    label: 'CRITIQUING',
    badgeCls: 'bg-recessed border-hairline-strong text-ink',
    Icon: Loader2,
    spin: true,
  },
  SYNTHESIZING: {
    label: 'SYNTHESIZING',
    badgeCls: 'bg-recessed border-hairline-strong text-ink',
    Icon: Loader2,
    spin: true,
  },
  COMPLETED: {
    label: 'COMPLETED',
    badgeCls: 'bg-done-tint border-done-border text-signal-done',
    Icon: CheckCircle2,
  },
  PARTIAL_FAILURE: {
    label: 'PARTIAL_FAILURE',
    badgeCls: 'bg-desk border-hairline-strong text-signal-warn',
    Icon: AlertTriangle,
  },
  FAILED: {
    label: 'FAILED',
    badgeCls: 'bg-error-tint border-error-border text-signal-error',
    Icon: XCircle,
  },
  ABORTED: {
    label: 'ABORTED',
    badgeCls: 'bg-recessed border-hairline-strong text-ink-secondary',
    Icon: Square,
  },
};

const NODE_STATUS_META: Record<
  StormDagNodeStatus,
  { label: string; toneCls: string; borderCls: string; Icon: LucideIcon; spin?: boolean }
> = {
  pending: {
    label: 'pending',
    toneCls: 'text-ink-faint',
    borderCls: 'border-hairline bg-desk',
    Icon: Clock,
  },
  running: {
    label: 'running',
    toneCls: 'text-ink',
    borderCls: 'border-hairline-strong bg-paper',
    Icon: Loader2,
    spin: true,
  },
  completed: {
    label: 'done',
    toneCls: 'text-signal-done',
    borderCls: 'border-done-border bg-done-tint/40',
    Icon: CheckCircle2,
  },
  failed: {
    label: 'failed',
    toneCls: 'text-signal-error',
    borderCls: 'border-error-border bg-error-tint/50',
    Icon: XCircle,
  },
  skipped: {
    label: 'skipped',
    toneCls: 'text-ink-muted',
    borderCls: 'border-hairline bg-recessed/60',
    Icon: SkipForward,
  },
  aborted: {
    label: 'aborted',
    toneCls: 'text-ink-secondary',
    borderCls: 'border-hairline-strong bg-recessed',
    Icon: Square,
  },
};

const TIER_META: Record<StormModelTier, { label: string; cls: string }> = {
  small: { label: 'small', cls: 'bg-recessed text-ink-secondary border-hairline' },
  standard: { label: 'standard', cls: 'bg-desk text-ink-secondary border-hairline' },
  frontier: { label: 'frontier', cls: 'bg-paper text-ink border-hairline-strong font-medium' },
};

const PIECE_ORDER: StormDagPieceRole[] = ['knight', 'rook', 'bishop'];

const PIECE_LABEL: Record<StormDagPieceRole, string> = {
  knight: 'Knight',
  rook: 'Rooks',
  bishop: 'Bishop',
};

function formatDurationMs(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

function formatCompactTokens(tokens?: number): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function shortModelName(model?: string): string {
  if (!model) return '';
  const parts = model.split('/');
  return parts[parts.length - 1] || model;
}

const ClaimEvidenceLinks = memo(function ClaimEvidenceLinks({
  ids,
  maps,
  onInspect,
}: {
  ids: string[];
  maps: CitationMaps;
  onInspect: (id: string) => void;
}) {
  const validIds = ids.filter((id) => maps.evidenceMap.has(id));
  if (validIds.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {validIds.map((id) => (
        <CitationBadge
          key={id}
          evId={id}
          variant="compact"
          record={maps.evidenceMap.get(id)}
          citationCheck={maps.citationMap.get(id)}
          verdict={maps.verdictMap.get(id)}
          onInspect={onInspect}
        />
      ))}
    </span>
  );
});

const DagNodeChip = memo(function DagNodeChip({ node }: { node: StormDagNodeTrace }) {
  const statusMeta = NODE_STATUS_META[node.status] ?? NODE_STATUS_META.pending;
  const tierMeta = node.modelTier ? TIER_META[node.modelTier] : null;
  const duration = formatDurationMs(node.durationMs);

  return (
    <div
      data-testid={`storm-dag-node-${node.id}`}
      title={node.assignedModel ? `${node.label} · ${node.assignedModel}` : node.label}
      className={`inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11.5px] leading-none transition-colors ${statusMeta.borderCls}`}
    >
      <statusMeta.Icon
        className={`w-3 h-3 shrink-0 ${statusMeta.toneCls} ${statusMeta.spin ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      <span className="font-medium text-ink truncate max-w-[160px]">{node.label}</span>
      <span className={`font-mono text-[10px] ${statusMeta.toneCls}`}>{statusMeta.label}</span>
      {tierMeta && (
        <span
          className={`font-mono text-[10px] px-1.5 py-0.5 rounded border ${tierMeta.cls}`}
          title={node.assignedModel ? `Model: ${node.assignedModel}` : undefined}
        >
          {tierMeta.label}
        </span>
      )}
      {duration && (
        <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">{duration}</span>
      )}
      {node.prefixCacheHit && (
        <span
          className="inline-flex items-center gap-0.5 font-mono text-[10px] text-signal-done"
          title="Reused shared PDF prefix cache"
        >
          <Database className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
          <span>cache hit</span>
        </span>
      )}
    </div>
  );
});

export const StormTelemetryStrip = memo(function StormTelemetryStrip({
  roundtable,
  citationMaps,
  onInspectEvidence,
  optimisticAborted = false,
}: StormTelemetryStripProps) {
  const [showTransitions, setShowTransitions] = useState(false);
  const [showClaims, setShowClaims] = useState(false);

  const dagNodes = roundtable.dagNodes ?? [];
  const transitions = roundtable.transitions ?? [];
  const atomicClaims: StormAtomicClaim[] = roundtable.atomicClaims ?? [];
  const prefixCache = roundtable.prefixCache;
  const modelCascade = roundtable.modelCascade;

  const hasTelemetry = Boolean(
    roundtable.stateMachineState ||
      dagNodes.length > 0 ||
      transitions.length > 0 ||
      atomicClaims.length > 0 ||
      prefixCache ||
      modelCascade ||
      optimisticAborted,
  );

  const effectiveState: StormMachineState = optimisticAborted
    ? 'ABORTED'
    : roundtable.stateMachineState ?? (roundtable.personas.length > 0 ? 'COMPLETED' : 'IDLE');

  const fsmMeta = FSM_META[effectiveState] ?? FSM_META.IDLE;

  const nodeCounts = useMemo(() => {
    let active = 0;
    let completed = 0;
    let failed = 0;
    for (const node of dagNodes) {
      if (node.status === 'running') active++;
      else if (node.status === 'completed') completed++;
      else if (node.status === 'failed') failed++;
    }
    return { active, completed, failed, total: dagNodes.length };
  }, [dagNodes]);

  const groupedStages = useMemo(() => {
    return PIECE_ORDER.map((piece) => ({
      piece,
      label: PIECE_LABEL[piece],
      nodes: dagNodes.filter((n) => n.piece === piece),
    })).filter((g) => g.nodes.length > 0);
  }, [dagNodes]);

  if (!hasTelemetry) return null;

  return (
    <section
      aria-label="STORM execution telemetry"
      data-testid="storm-telemetry-strip"
      className="rounded-xl border border-hairline bg-desk/75 px-3.5 py-3 space-y-2.5"
    >
      {/* Compact default summary bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11.5px] text-ink-secondary tabular-nums">
          <span
            data-testid="storm-fsm-state"
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-mono text-[10.5px] font-medium tracking-[0.03em] ${fsmMeta.badgeCls}`}
          >
            <fsmMeta.Icon
              className={`w-3 h-3 shrink-0 ${fsmMeta.spin ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{fsmMeta.label}</span>
          </span>

          {nodeCounts.total > 0 && (
            <span className="inline-flex items-center gap-1 text-ink-secondary">
              <Layers className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
              <span>
                {nodeCounts.active > 0
                  ? `${nodeCounts.active} active · ${nodeCounts.completed}/${nodeCounts.total} nodes`
                  : `${nodeCounts.completed}/${nodeCounts.total} nodes`}
                {nodeCounts.failed > 0 ? ` · ${nodeCounts.failed} failed` : ''}
              </span>
            </span>
          )}

          {prefixCache && (
            <>
              <span aria-hidden="true" className="text-ink-faint">·</span>
              <span
                data-testid="storm-prefix-cache-summary"
                className="inline-flex items-center gap-1 text-ink-secondary"
                title={`Prefix key: ${prefixCache.prefixKey} (${prefixCache.tokenEstimate.toLocaleString()} est. tokens)`}
              >
                <Database className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
                <span>
                  {prefixCache.hits} cache {prefixCache.hits === 1 ? 'hit' : 'hits'}
                </span>
                <span className="text-ink-muted">
                  ({formatCompactTokens(prefixCache.estimatedCachedTokensSaved)} tok saved)
                </span>
              </span>
            </>
          )}

          {atomicClaims.length > 0 && (
            <>
              <span aria-hidden="true" className="text-ink-faint">·</span>
              <span data-testid="storm-claims-count" className="text-ink-secondary">
                {atomicClaims.length} atomic {atomicClaims.length === 1 ? 'claim' : 'claims'}
              </span>
            </>
          )}

          {modelCascade && (
            <span
              className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-paper border border-hairline text-ink-muted whitespace-nowrap"
              title={`Small (Knight): ${modelCascade.smallModel} · Frontier (Bishop): ${modelCascade.frontierModel}`}
            >
              {shortModelName(modelCascade.smallModel)} → {shortModelName(modelCascade.frontierModel)}
            </span>
          )}
        </div>

        {/* Progressive disclosure toggles */}
        <div className="flex items-center gap-1.5 shrink-0">
          {transitions.length > 0 && (
            <button
              type="button"
              aria-expanded={showTransitions}
              data-testid="storm-transitions-toggle"
              onClick={() => setShowTransitions((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                showTransitions ? 'bg-ink text-paper border-ink' : 'btn-subtle'
              }`}
            >
              <History className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Audit Log ({transitions.length})</span>
              <ChevronDown
                className={`w-3 h-3 shrink-0 transition-transform ${showTransitions ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
          )}
          {atomicClaims.length > 0 && (
            <button
              type="button"
              aria-expanded={showClaims}
              data-testid="storm-claims-toggle"
              onClick={() => setShowClaims((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                showClaims ? 'bg-ink text-paper border-ink' : 'btn-subtle'
              }`}
            >
              <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Atomic Claims ({atomicClaims.length})</span>
              <ChevronDown
                className={`w-3 h-3 shrink-0 transition-transform ${showClaims ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
          )}
        </div>
      </div>

      {/* Compact Knight -> Rooks -> Bishop DAG execution strip */}
      {groupedStages.length > 0 && (
        <div
          data-testid="storm-dag-strip"
          className="grid grid-cols-[64px_1fr] items-center gap-x-2 gap-y-1.5 pt-2 border-t border-hairline"
        >
          {groupedStages.map((stage, stageIdx) => (
            <div key={stage.piece} className="contents">
              <div className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em] text-ink-faint">
                <span>{stage.label}</span>
                {stageIdx < groupedStages.length - 1 && (
                  <ChevronRight className="w-3 h-3 text-ink-faint/70 shrink-0" aria-hidden="true" />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                {stage.nodes.map((node) => (
                  <DagNodeChip key={node.id} node={node} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Expandable Transitions Audit Log Drawer */}
      <AnimatePresence initial={false}>
        {showTransitions && transitions.length > 0 && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.16, ease: COUNCIL_MOTION.easeEditorial }}
            data-testid="storm-transitions-drawer"
            className="overflow-hidden"
          >
            <div className="pt-2.5 mt-1 border-t border-hairline space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-muted">
                  State Machine Transitions
                </span>
                {roundtable.runId && (
                  <span className="font-mono text-[10.5px] text-ink-faint tabular-nums">
                    run {roundtable.runId}
                  </span>
                )}
              </div>
              <ol className="divide-y divide-hairline bg-paper rounded-lg border border-hairline px-3">
                {transitions.map((tr, idx) => (
                  <li
                    key={`${tr.timestamp}-${idx}`}
                    className="py-1.5 flex items-baseline justify-between gap-3 text-[11.5px]"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0 flex-1">
                      <span className="font-mono text-[10.5px] text-ink shrink-0">
                        {tr.from} → {tr.to}
                      </span>
                      {tr.nodeId && (
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-muted shrink-0">
                          {tr.nodeId}
                        </span>
                      )}
                      <span className="text-ink-secondary">{tr.reason}</span>
                    </div>
                    <span className="font-mono text-[10.5px] text-ink-faint tabular-nums shrink-0 text-right">
                      {formatShortTime(tr.timestamp)}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Expandable Atomic Claims Drawer */}
      <AnimatePresence initial={false}>
        {showClaims && atomicClaims.length > 0 && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.16, ease: COUNCIL_MOTION.easeEditorial }}
            data-testid="storm-claims-drawer"
            className="overflow-hidden"
          >
            <div className="pt-2.5 mt-1 border-t border-hairline space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-muted">
                  Knight Atomic Claim Decomposition
                </span>
                <span className="font-mono text-[10.5px] text-ink-faint tabular-nums">
                  {atomicClaims.length} claims extracted
                </span>
              </div>
              <ul className="divide-y divide-hairline bg-paper rounded-lg border border-hairline px-3 max-h-64 overflow-y-auto">
                {atomicClaims.map((claim) => (
                  <li key={claim.id} className="py-2 flex flex-wrap items-baseline justify-between gap-2 text-[12px]">
                    <div className="min-w-0 flex-1 space-x-1.5 leading-snug">
                      <span className="font-mono text-[10.5px] font-medium text-ink tabular-nums">
                        {claim.id}
                      </span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-muted tabular-nums">
                        {claim.paragraphRef}
                      </span>
                      <span className="text-ink-secondary">{claim.text}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <ClaimEvidenceLinks
                        ids={claim.linkedEvidenceIds}
                        maps={citationMaps}
                        onInspect={onInspectEvidence}
                      />
                      {claim.requiresEvidence && claim.linkedEvidenceIds.length === 0 && (
                        <span className="font-mono text-[10px] text-signal-warn">unverified</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
});
