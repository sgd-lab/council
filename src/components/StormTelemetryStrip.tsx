import { memo, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  FileText,
  History,
  SkipForward,
  Square,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { DatabaseExportIcon } from './icons';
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
import { deriveStormStepperStages } from '../design/progressStepperHelpers';
import { CitationBadge } from './CitationBadge';
import { Button, InlineButton, ProgressStepper, Spinner } from './ui';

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

const STAGE_PLAIN_LABEL: Record<
  StormMachineState,
  { label: string; toneCls: string; active?: boolean; Icon?: LucideIcon }
> = {
  IDLE: { label: 'Ready to review', toneCls: 'text-muted-foreground', Icon: Circle },
  INIT: { label: 'Preparing manuscript review…', toneCls: 'text-foreground', active: true },
  DECOMPOSING: { label: 'Decomposing key claims…', toneCls: 'text-foreground', active: true },
  CRITIQUING: { label: 'Running expert critiques…', toneCls: 'text-foreground', active: true },
  SYNTHESIZING: { label: 'Synthesizing consensus & blind spots…', toneCls: 'text-foreground', active: true },
  COMPLETED: { label: 'Peer review complete', toneCls: 'text-signal-done', Icon: CheckCircle2 },
  PARTIAL_FAILURE: { label: 'Completed with partial gaps', toneCls: 'text-signal-warn', Icon: AlertTriangle },
  FAILED: { label: 'Peer review failed', toneCls: 'text-signal-error', Icon: XCircle },
  ABORTED: { label: 'Peer review stopped', toneCls: 'text-muted-foreground', Icon: Square },
};

const NODE_STATUS_META: Record<
  StormDagNodeStatus,
  { label: string; toneCls: string; borderCls: string; Icon?: LucideIcon; spinning?: boolean }
> = {
  pending: {
    label: 'pending',
    toneCls: 'text-muted-foreground',
    borderCls: 'border-border bg-recessed/50',
    Icon: Clock,
  },
  running: {
    label: 'running',
    toneCls: 'text-foreground',
    borderCls: 'border-border-strong bg-surface',
    spinning: true,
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
    toneCls: 'text-muted-foreground',
    borderCls: 'border-border bg-recessed/60',
    Icon: SkipForward,
  },
  aborted: {
    label: 'aborted',
    toneCls: 'text-muted-foreground',
    borderCls: 'border-border-strong bg-recessed',
    Icon: Square,
  },
};

const TIER_META: Record<StormModelTier, { label: string; cls: string }> = {
  small: { label: 'small', cls: 'bg-recessed text-muted-foreground border-border' },
  standard: { label: 'standard', cls: 'bg-surface text-muted-foreground border-border' },
  frontier: { label: 'frontier', cls: 'bg-surface text-foreground border-border-strong font-medium' },
};

const PIECE_ORDER: StormDagPieceRole[] = ['knight', 'rook', 'bishop'];

const PIECE_LABEL: Record<StormDagPieceRole, string> = {
  knight: 'Decompose',
  rook: 'Reviewers',
  bishop: 'Synthesis',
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
  const Icon = statusMeta.Icon;

  return (
    <div
      data-testid={`storm-dag-node-${node.id}`}
      title={node.assignedModel ? `${node.label} · ${node.assignedModel}` : node.label}
      className={`inline-flex flex-wrap items-center gap-1.5 px-2 py-1 rounded-md border text-2xs leading-none transition-colors ${statusMeta.borderCls}`}
    >
      {statusMeta.spinning ? (
        <Spinner size="xs" className={statusMeta.toneCls} />
      ) : Icon ? (
        <Icon className={`size-3 shrink-0 ${statusMeta.toneCls}`} aria-hidden="true" />
      ) : null}
      <span className="font-medium text-foreground truncate max-w-[160px]">{node.label}</span>
      <span className={`font-mono text-3xs ${statusMeta.toneCls}`}>{statusMeta.label}</span>
      {tierMeta && (
        <span
          className={`font-mono text-3xs px-1 py-0.5 rounded border ${tierMeta.cls}`}
          title={node.assignedModel ? `Model: ${node.assignedModel}` : undefined}
        >
          {tierMeta.label}
        </span>
      )}
      {duration && (
        <span className="font-mono text-3xs text-muted-foreground tabular-nums">{duration}</span>
      )}
      {node.prefixCacheHit && (
        <span
          className="inline-flex items-center gap-0.5 font-mono text-3xs text-signal-done"
          title="Reused shared PDF prefix cache"
        >
          <DatabaseExportIcon className="size-2.5 shrink-0" aria-hidden="true" />
          <span>cached</span>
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
  const [showTechnical, setShowTechnical] = useState(false);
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

  const stageMeta = STAGE_PLAIN_LABEL[effectiveState] ?? STAGE_PLAIN_LABEL.IDLE;
  const StageIcon = stageMeta.Icon;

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

  const progressPct = useMemo(() => {
    if (effectiveState === 'COMPLETED') return 100;
    if (nodeCounts.total > 0) {
      return Math.min(100, Math.round((nodeCounts.completed / nodeCounts.total) * 100));
    }
    if (effectiveState === 'INIT') return 15;
    if (effectiveState === 'DECOMPOSING') return 35;
    if (effectiveState === 'CRITIQUING') return 65;
    if (effectiveState === 'SYNTHESIZING') return 88;
    return 0;
  }, [effectiveState, nodeCounts.completed, nodeCounts.total]);

  const groupedStages = useMemo(() => {
    return PIECE_ORDER.map((piece) => ({
      piece,
      label: PIECE_LABEL[piece],
      nodes: dagNodes.filter((n) => n.piece === piece),
    })).filter((g) => g.nodes.length > 0);
  }, [dagNodes]);

  const stormStepperStages = useMemo(
    () =>
      deriveStormStepperStages({
        stateMachineState: effectiveState,
        dagNodes,
        optimisticAborted,
      }),
    [effectiveState, dagNodes, optimisticAborted],
  );

  if (!hasTelemetry) return null;

  const hasTechnicalDetails =
    groupedStages.length > 0 ||
    transitions.length > 0 ||
    atomicClaims.length > 0 ||
    Boolean(prefixCache) ||
    Boolean(modelCascade);

  return (
    <section
      aria-label="Peer review progress"
      data-testid="storm-telemetry-strip"
      className="rounded-lg border border-border bg-recessed/50 px-3 py-2.5 space-y-2"
    >
      {/* Calm default bar: plain stage label + thin progress bar + collapsed Technical Telemetry toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 text-xs">
          {stageMeta.active ? (
            <Spinner size="xs" className="text-accent shrink-0" />
          ) : StageIcon ? (
            <StageIcon className={`size-3.5 shrink-0 ${stageMeta.toneCls}`} aria-hidden="true" />
          ) : null}
          <span data-testid="storm-fsm-state" className={`font-medium ${stageMeta.toneCls}`}>
            {stageMeta.label}
          </span>
          {nodeCounts.total > 0 && (
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {nodeCounts.completed}/{nodeCounts.total} steps
              {nodeCounts.failed > 0 ? ` · ${nodeCounts.failed} failed` : ''}
            </span>
          )}
        </div>

        {hasTechnicalDetails && (
          <InlineButton
            variant="muted"
            aria-expanded={showTechnical}
            data-testid="storm-technical-telemetry-toggle"
            onClick={() => setShowTechnical((v) => !v)}
            className="gap-1 text-2xs"
          >
            <span>Technical Telemetry</span>
            <ChevronDown
              className={`size-3 transition-transform ${showTechnical ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </InlineButton>
        )}
      </div>

      {/* 4-stage STORM workflow stepper (Prepare -> Decompose -> Critique -> Synthesize) */}
      <ProgressStepper
        variant="compact"
        ariaLabel="STORM peer review stages"
        data-testid="storm-progress-stepper"
        stages={stormStepperStages}
      />

      {/* Calm thin progress bar */}
      {(stageMeta.active || nodeCounts.total > 0) && (
        <div
          aria-hidden="true"
          className="h-1 w-full rounded-full bg-border overflow-hidden"
        >
          <div
            className={`h-full transition-[width] duration-300 ${
              effectiveState === 'FAILED'
                ? 'bg-signal-error'
                : effectiveState === 'PARTIAL_FAILURE'
                  ? 'bg-signal-warn'
                  : effectiveState === 'COMPLETED'
                    ? 'bg-signal-done'
                    : 'bg-accent'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}

      {/* Collapsed Technical Telemetry disclosure */}
      <AnimatePresence initial={false}>
        {showTechnical && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.16, ease: COUNCIL_MOTION.easeEditorial }}
            className="overflow-hidden"
          >
            <div className="pt-2.5 mt-1 border-t border-border space-y-2.5">
              {/* Technical summary metadata */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono tabular-nums">
                  <span>State: {effectiveState}</span>
                  {prefixCache && (
                    <span
                      data-testid="storm-prefix-cache-summary"
                      title={`Prefix key: ${prefixCache.prefixKey} (${prefixCache.tokenEstimate.toLocaleString()} est. tokens)`}
                    >
                      Cache: {prefixCache.hits} {prefixCache.hits === 1 ? 'hit' : 'hits'} (
                      {formatCompactTokens(prefixCache.estimatedCachedTokensSaved)} tok saved)
                    </span>
                  )}
                  {modelCascade && (
                    <span
                      title={`Small: ${modelCascade.smallModel} · Frontier: ${modelCascade.frontierModel}`}
                    >
                      Cascade: {shortModelName(modelCascade.smallModel)} →{' '}
                      {shortModelName(modelCascade.frontierModel)}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {transitions.length > 0 && (
                    <Button
                      variant={showTransitions ? 'secondary' : 'outline'}
                      size="micro"
                      aria-expanded={showTransitions}
                      data-testid="storm-transitions-toggle"
                      onClick={() => setShowTransitions((v) => !v)}
                      className="gap-1 tabular-nums"
                    >
                      <History className="size-3 shrink-0" aria-hidden="true" />
                      <span>Audit Log ({transitions.length})</span>
                    </Button>
                  )}
                  {atomicClaims.length > 0 && (
                    <Button
                      variant={showClaims ? 'secondary' : 'outline'}
                      size="micro"
                      aria-expanded={showClaims}
                      data-testid="storm-claims-toggle"
                      onClick={() => setShowClaims((v) => !v)}
                      className="gap-1 tabular-nums"
                    >
                      <FileText className="size-3 shrink-0" aria-hidden="true" />
                      <span>Atomic Claims ({atomicClaims.length})</span>
                    </Button>
                  )}
                </div>
              </div>

              {groupedStages.length > 0 && (
                <div
                  data-testid="storm-dag-strip"
                  className="grid grid-cols-[72px_1fr] items-center gap-x-2 gap-y-1.5 pt-2 border-t border-border"
                >
                  {groupedStages.map((stage, stageIdx) => (
                    <div key={stage.piece} className="contents">
                      <div className="inline-flex items-center gap-1 font-mono text-3xs uppercase tracking-[0.06em] text-muted-foreground">
                        <span>{stage.label}</span>
                        {stageIdx < groupedStages.length - 1 && (
                          <ChevronRight className="size-3 text-muted-foreground/60 shrink-0" aria-hidden="true" />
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

              {showTransitions && transitions.length > 0 && (
                <div
                  data-testid="storm-transitions-drawer"
                  className="pt-2 border-t border-border space-y-1.5"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-3xs uppercase tracking-[0.06em] text-muted-foreground">
                      State Machine Transitions
                    </span>
                    {roundtable.runId && (
                      <span className="font-mono text-3xs text-muted-foreground tabular-nums">
                        run {roundtable.runId}
                      </span>
                    )}
                  </div>
                  <ol className="divide-y divide-border bg-surface rounded-lg border border-border px-3">
                    {transitions.map((tr, idx) => (
                      <li
                        key={`${tr.timestamp}-${idx}`}
                        className="py-1.5 flex items-baseline justify-between gap-3 text-2xs"
                      >
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0 flex-1">
                          <span className="font-mono text-3xs text-foreground shrink-0">
                            {tr.from} → {tr.to}
                          </span>
                          {tr.nodeId && (
                            <span className="font-mono text-3xs px-1.5 py-0.5 rounded bg-recessed border border-border text-muted-foreground shrink-0">
                              {tr.nodeId}
                            </span>
                          )}
                          <span className="text-muted-foreground">{tr.reason}</span>
                        </div>
                        <span className="font-mono text-3xs text-muted-foreground tabular-nums shrink-0 text-right">
                          {formatShortTime(tr.timestamp)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {showClaims && atomicClaims.length > 0 && (
                <div
                  data-testid="storm-claims-drawer"
                  className="pt-2 border-t border-border space-y-1.5"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-3xs uppercase tracking-[0.06em] text-muted-foreground">
                      Atomic Claim Decomposition
                    </span>
                    <span className="font-mono text-3xs text-muted-foreground tabular-nums">
                      {atomicClaims.length} claims extracted
                    </span>
                  </div>
                  <ul className="divide-y divide-border bg-surface rounded-lg border border-border px-3 max-h-64 overflow-y-auto">
                    {atomicClaims.map((claim) => (
                      <li
                        key={claim.id}
                        className="py-2 flex flex-wrap items-baseline justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-x-1.5 leading-snug">
                          <span className="font-mono text-3xs font-medium text-foreground tabular-nums">
                            {claim.id}
                          </span>
                          <span className="font-mono text-3xs px-1.5 py-0.5 rounded bg-recessed border border-border text-muted-foreground tabular-nums">
                            {claim.paragraphRef}
                          </span>
                          <span className="text-muted-foreground">{claim.text}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <ClaimEvidenceLinks
                            ids={claim.linkedEvidenceIds}
                            maps={citationMaps}
                            onInspect={onInspectEvidence}
                          />
                          {claim.requiresEvidence && claim.linkedEvidenceIds.length === 0 && (
                            <span className="font-mono text-3xs text-signal-warn">unverified</span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
});
