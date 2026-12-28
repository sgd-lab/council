import crypto from 'node:crypto';
import { Type } from '../genaiTypes';
import type {
  EvidenceRecord,
  ModelCatalogEntry,
  ResearchTopicBranch,
  StormAtomicClaim,
  StormDagNodeStatus,
  StormDagNodeTrace,
  StormDagPieceRole,
  StormMachineState,
  StormModelCascadeSummary,
  StormModelTier,
  StormPrefixCacheStats,
  StormRoundtableData,
  StormStateTransition,
} from '../../src/council/types';
import { normalizeStormRoundtable, selectStormPersonasForTopic } from '../../src/council/stormRoundtable';
import {
  buildSharedPdfPrefixContext,
  PromptPrefixCache,
  sharedPromptPrefixCache,
  type CachedPromptPrefix,
} from './promptPrefixCache';
import { createAbortError } from './providerCircuitBreaker';
import { parseJsonObjectSafely } from './modelGateway';
import {
  buildUnifiedDiff,
  completeSubagentSafe,
  createLinkedAbortController,
  emitSubagentWorkSafe,
  registerPipelineSubagent,
  rootThreadIdForCouncil,
} from '../orchestration/subagentBridge';
import type {
  AuditedStormRoundtableData,
  Storm20CritiqueItem,
  Storm20CustomPersona,
  Storm20PersonaCritique,
  StormExecutionStatus,
  StormFailedPersona,
  StormReportingStandard,
  StructuredModelCaller,
} from '../scholarlyPipeline';

export const VALID_STORM_TRANSITIONS: Record<StormMachineState, readonly StormMachineState[]> = {
  IDLE: ['INIT', 'ABORTED'],
  INIT: ['DECOMPOSING', 'FAILED', 'ABORTED'],
  DECOMPOSING: ['CRITIQUING', 'FAILED', 'ABORTED'],
  CRITIQUING: ['SYNTHESIZING', 'FAILED', 'ABORTED'],
  SYNTHESIZING: ['COMPLETED', 'PARTIAL_FAILURE', 'FAILED', 'ABORTED'],
  COMPLETED: [],
  PARTIAL_FAILURE: [],
  FAILED: [],
  ABORTED: [],
};

export class InvalidStateTransitionError extends Error {
  readonly code = 'INVALID_STORM_TRANSITION';
  readonly from: StormMachineState;
  readonly to: StormMachineState;

  constructor(from: StormMachineState, to: StormMachineState, reason?: string) {
    super(
      `Illegal STORM state transition: ${from} -> ${to}${reason ? ` (${reason})` : ''}.`,
    );
    this.name = 'InvalidStateTransitionError';
    this.from = from;
    this.to = to;
  }
}

export class CyclicDagError extends Error {
  readonly code = 'CYCLIC_STORM_DAG';
  readonly cycleNodeIds: string[];

  constructor(cycleNodeIds: string[]) {
    super(`STORM DAG contains a cycle or unresolvable dependencies involving: ${cycleNodeIds.join(', ')}.`);
    this.name = 'CyclicDagError';
    this.cycleNodeIds = cycleNodeIds;
  }
}

/**
 * Deterministic finite state machine governing the STORM roundtable lifecycle.
 * Rejects any illegal transition via `InvalidStateTransitionError` and maintains
 * an append-only audit log of every transition.
 */
export class StormRoundtableStateMachine {
  private currentState: StormMachineState = 'IDLE';
  private readonly history: StormStateTransition[] = [];

  public get state(): StormMachineState {
    return this.currentState;
  }

  public get transitions(): readonly StormStateTransition[] {
    return this.history;
  }

  public canTransition(to: StormMachineState): boolean {
    return VALID_STORM_TRANSITIONS[this.currentState].includes(to);
  }

  public transition(to: StormMachineState, reason: string, nodeId?: string): StormStateTransition {
    if (!this.canTransition(to)) {
      throw new InvalidStateTransitionError(this.currentState, to, reason);
    }
    const entry: StormStateTransition = {
      from: this.currentState,
      to,
      reason,
      timestamp: new Date().toISOString(),
      ...(nodeId ? { nodeId } : {}),
    };
    this.currentState = to;
    this.history.push(entry);
    return entry;
  }
}

// ---------------------------------------------------------------------------
// Model Cascading (Small -> Standard -> Frontier)
// ---------------------------------------------------------------------------

export type StormCatalogModelHint = Pick<ModelCatalogEntry, 'id'> &
  Partial<Pick<ModelCatalogEntry, 'tier' | 'isFree'>>;

export function classifyModelTier(modelId: string, catalogEntry?: StormCatalogModelHint): StormModelTier {
  const id = modelId.toLowerCase();
  if (
    /(flash-lite|nano|mini|haiku|8b|7b|3b|4b|small|subq-snap|\blite\b)/.test(id) &&
    !/(o3-pro|opus)/.test(id)
  ) {
    return 'small';
  }
  if (
    /(opus|gpt-5(?![-_]?(?:mini|nano))|\bo3\b|\bo4\b|gemini-(?:3|3\.1|3\.5|2\.5)-pro|gemini-4-(?:carbon|neon|argon)|claude-sonnet-4|deepseek-r1|deepseek-reasoner|subq-savant)/.test(
      id,
    )
  ) {
    return 'frontier';
  }
  if (catalogEntry?.tier === 'fast') return 'small';
  if (catalogEntry?.tier === 'deep') return 'frontier';
  return 'standard';
}

function scoreSmallModelCandidate(modelId: string, catalogEntry?: StormCatalogModelHint): number {
  const tier = classifyModelTier(modelId, catalogEntry);
  const id = modelId.toLowerCase();
  let score = tier === 'small' ? 100 : tier === 'standard' ? 50 : 10;
  if (/(flash-lite|gpt-5-nano|gpt-4\.1-nano|haiku)/.test(id)) score += 20;
  else if (/(mini|flash|lite|8b|7b)/.test(id)) score += 12;
  if (catalogEntry?.isFree || /:free$/i.test(id)) score += 5;
  return score;
}

function scoreFrontierModelCandidate(modelId: string, catalogEntry?: StormCatalogModelHint): number {
  const tier = classifyModelTier(modelId, catalogEntry);
  const id = modelId.toLowerCase();
  let score = tier === 'frontier' ? 100 : tier === 'standard' ? 55 : 15;
  if (/(opus-4|claude-opus|gpt-5(?![-_]?(?:mini|nano))|gemini-4-(?:carbon|neon)|o3(?![-_]?mini))/.test(id)) {
    score += 25;
  } else if (/(sonnet-4|pro|deepseek-r1|subq-savant|argon)/.test(id)) {
    score += 15;
  }
  return score;
}

export function resolveStormModelCascade(params: {
  personaModels: string[];
  synthesisModel: string;
  smallModel?: string;
  frontierModel?: string;
  catalog?: StormCatalogModelHint[];
  personaIds: string[];
  customPersonaModels?: Record<string, string | undefined>;
}): StormModelCascadeSummary {
  const catalogById = new Map((params.catalog ?? []).map((m) => [m.id, m]));
  const pool = Array.from(
    new Set(
      [
        params.smallModel,
        params.frontierModel,
        params.synthesisModel,
        ...params.personaModels,
        ...Object.values(params.customPersonaModels ?? {}),
      ]
        .map((s) => (s ?? '').trim())
        .filter(Boolean),
    ),
  );

  const pickSmallest = (): string => {
    if (params.smallModel?.trim()) return params.smallModel.trim();
    const ranked = [...pool].sort((a, b) => {
      const diff = scoreSmallModelCandidate(b, catalogById.get(b)) - scoreSmallModelCandidate(a, catalogById.get(a));
      return diff !== 0 ? diff : a.localeCompare(b);
    });
    return ranked[0] || params.synthesisModel;
  };

  const pickFrontier = (): string => {
    if (params.frontierModel?.trim()) return params.frontierModel.trim();
    const explicitSynthTier = classifyModelTier(params.synthesisModel, catalogById.get(params.synthesisModel));
    if (explicitSynthTier === 'frontier') return params.synthesisModel;
    // Cascade up to a frontier model in the pool if one is strictly frontier-tier;
    // otherwise preserve the caller's explicit synthesisModel.
    const frontierCandidates = pool
      .filter((id) => classifyModelTier(id, catalogById.get(id)) === 'frontier')
      .sort((a, b) => {
        const diff =
          scoreFrontierModelCandidate(b, catalogById.get(b)) -
          scoreFrontierModelCandidate(a, catalogById.get(a));
        return diff !== 0 ? diff : a.localeCompare(b);
      });
    return frontierCandidates[0] || params.synthesisModel;
  };

  const smallModel = pickSmallest();
  const frontierModel = pickFrontier();

  const rookModels: Record<string, string> = {};
  const fallbackRookPool = params.personaModels.length > 0 ? params.personaModels : [params.synthesisModel];
  params.personaIds.forEach((personaId, idx) => {
    const custom = params.customPersonaModels?.[personaId]?.trim();
    rookModels[personaId] = custom || fallbackRookPool[idx % fallbackRookPool.length] || params.synthesisModel;
  });

  return {
    smallModel,
    frontierModel,
    rookModels,
  };
}

// ---------------------------------------------------------------------------
// Deterministic DAG Executor (Knights, Rooks, Bishop)
// ---------------------------------------------------------------------------

export interface StormDagNodeSpec<TOut = unknown> {
  id: string;
  piece: StormDagPieceRole;
  label: string;
  dependsOn: string[];
  assignedModel?: string;
  modelTier?: StormModelTier;
  idempotencyKey: string;
  /** If true, this node still executes even if some upstream dependencies failed (e.g., partial-failure Bishop synthesis). */
  allowPartialDependencies?: boolean;
  run: (ctx: {
    signal: AbortSignal;
    upstreamResults: ReadonlyMap<string, unknown>;
    upstreamErrors: ReadonlyMap<string, Error>;
    markPrefixCacheHit: (hit: boolean) => void;
  }) => Promise<TOut>;
}

export interface StormDagExecutionResult {
  traces: StormDagNodeTrace[];
  results: Map<string, unknown>;
  errors: Map<string, Error>;
  aborted: boolean;
  topologicalOrder: string[];
}

/**
 * Validates acyclicity and computes deterministic Kahn's topological order.
 */
export function validateAndSortDag(
  nodes: ReadonlyArray<Pick<StormDagNodeSpec, 'id' | 'dependsOn'>>,
): string[] {
  const indexById = new Map<string, number>();
  nodes.forEach((n, idx) => {
    if (indexById.has(n.id)) {
      throw new Error(`Duplicate STORM DAG node id: "${n.id}".`);
    }
    indexById.set(n.id, idx);
  });

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    dependents.set(n.id, []);
  }

  for (const n of nodes) {
    const uniqueDeps = Array.from(new Set(n.dependsOn));
    for (const dep of uniqueDeps) {
      if (!indexById.has(dep)) {
        throw new Error(`STORM DAG node "${n.id}" depends on unknown node "${dep}".`);
      }
      dependents.get(dep)!.push(n.id);
      inDegree.set(n.id, (inDegree.get(n.id) ?? 0) + 1);
    }
  }

  const ready: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      ready.push(n.id);
    }
  }

  const order: string[] = [];
  while (ready.length > 0) {
    // Deterministic ordering by original declaration index.
    ready.sort((a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));
    const current = ready.shift()!;
    order.push(current);
    for (const depId of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(depId) ?? 1) - 1;
      inDegree.set(depId, nextDeg);
      if (nextDeg === 0) {
        ready.push(depId);
      }
    }
  }

  if (order.length !== nodes.length) {
    const stuck = nodes.filter((n) => !order.includes(n.id)).map((n) => n.id);
    throw new CyclicDagError(stuck);
  }

  return order;
}

/**
 * Executes a validated DAG with bounded parallelism and immediate cancellation propagation.
 * When `signal` aborts, every in-flight node's `AbortSignal` fires synchronously and
 * all unstarted downstream nodes are marked `'aborted'` without executing.
 */
export async function executeStormDag(params: {
  nodes: StormDagNodeSpec[];
  concurrency?: number;
  signal?: AbortSignal;
  onNodeTransition?: (trace: StormDagNodeTrace) => void;
}): Promise<StormDagExecutionResult> {
  const topologicalOrder = validateAndSortDag(params.nodes);
  const nodeById = new Map(params.nodes.map((n) => [n.id, n]));
  const concurrency = Math.max(1, Math.min(12, params.concurrency ?? 4));

  const traces = new Map<string, StormDagNodeTrace>();
  for (const id of topologicalOrder) {
    const spec = nodeById.get(id)!;
    traces.set(id, {
      id: spec.id,
      piece: spec.piece,
      label: spec.label,
      dependsOn: [...spec.dependsOn],
      status: 'pending',
      assignedModel: spec.assignedModel,
      modelTier: spec.modelTier,
      idempotencyKey: spec.idempotencyKey,
    });
  }

  const results = new Map<string, unknown>();
  const errors = new Map<string, Error>();

  const dagController = new AbortController();
  const onParentAbort = () => {
    dagController.abort(params.signal?.reason ?? createAbortError('STORM DAG run aborted.'));
  };
  if (params.signal?.aborted) {
    dagController.abort(params.signal.reason ?? createAbortError('STORM DAG run aborted.'));
  } else {
    params.signal?.addEventListener('abort', onParentAbort, { once: true });
  }

  const markStatus = (id: string, status: StormDagNodeStatus, patch?: Partial<StormDagNodeTrace>) => {
    const tr = traces.get(id)!;
    Object.assign(tr, { status, ...patch });
    params.onNodeTransition?.({ ...tr });
  };

  try {
    const settled = new Set<string>();
    const running = new Map<string, Promise<void>>();

    const isTerminal = (id: string) => settled.has(id);

    const scheduleReady = () => {
      if (dagController.signal.aborted) {
        for (const id of topologicalOrder) {
          const tr = traces.get(id)!;
          if (tr.status === 'pending') {
            markStatus(id, 'aborted', { error: 'Aborted before execution.' });
            settled.add(id);
          }
        }
        return;
      }

      for (const id of topologicalOrder) {
        if (running.size >= concurrency) break;
        const tr = traces.get(id)!;
        if (tr.status !== 'pending') continue;

        const spec = nodeById.get(id)!;
        const allDepsSettled = spec.dependsOn.every((depId) => isTerminal(depId));
        if (!allDepsSettled) continue;

        const failedDeps = spec.dependsOn.filter((depId) => {
          const depStatus = traces.get(depId)?.status;
          return depStatus === 'failed' || depStatus === 'skipped' || depStatus === 'aborted';
        });

        if (failedDeps.length > 0 && !spec.allowPartialDependencies) {
          markStatus(id, 'skipped', {
            error: `Skipped because upstream dependency failed: ${failedDeps.join(', ')}`,
          });
          settled.add(id);
          continue;
        }

        const startedAtMs = Date.now();
        markStatus(id, 'running', { startedAt: new Date(startedAtMs).toISOString() });

        const upstreamResults = new Map<string, unknown>();
        const upstreamErrors = new Map<string, Error>();
        for (const depId of spec.dependsOn) {
          if (results.has(depId)) upstreamResults.set(depId, results.get(depId));
          if (errors.has(depId)) upstreamErrors.set(depId, errors.get(depId)!);
        }

        const task = (async () => {
          try {
            const output = await spec.run({
              signal: dagController.signal,
              upstreamResults,
              upstreamErrors,
              markPrefixCacheHit: (hit: boolean) => {
                const cur = traces.get(id);
                if (cur) cur.prefixCacheHit = hit;
              },
            });
            results.set(id, output);
            const finishedAtMs = Date.now();
            markStatus(id, 'completed', {
              finishedAt: new Date(finishedAtMs).toISOString(),
              durationMs: Math.max(0, finishedAtMs - startedAtMs),
            });
          } catch (err) {
            const finishedAtMs = Date.now();
            const isBudget = (err as { code?: string })?.code === 'BUDGET_EXCEEDED';
            const isAbort =
              dagController.signal.aborted ||
              (err instanceof Error && err.name === 'AbortError');
            const errObj = err instanceof Error ? err : new Error(String(err));
            errors.set(id, errObj);
            if (isBudget) {
              // Budget exceeded halts remaining DAG nodes immediately.
              dagController.abort(errObj);
            }
            markStatus(id, isAbort && !isBudget ? 'aborted' : 'failed', {
              finishedAt: new Date(finishedAtMs).toISOString(),
              durationMs: Math.max(0, finishedAtMs - startedAtMs),
              error: errObj.message.slice(0, 240),
            });
          } finally {
            settled.add(id);
            running.delete(id);
          }
        })();

        running.set(id, task);
      }
    };

    while (settled.size < topologicalOrder.length) {
      scheduleReady();
      if (running.size === 0) {
        // Any remaining pending nodes are unreachable due to abort or skip; settle them cleanly.
        for (const id of topologicalOrder) {
          if (!settled.has(id)) {
            markStatus(id, dagController.signal.aborted ? 'aborted' : 'skipped', {
              error: dagController.signal.aborted ? 'Aborted.' : 'Unreachable DAG node.',
            });
            settled.add(id);
          }
        }
        break;
      }
      await Promise.race(running.values());
    }

    // Ensure all active promises have fully cleaned up before returning.
    if (running.size > 0) {
      await Promise.allSettled(running.values());
    }

    return {
      traces: topologicalOrder.map((id) => ({ ...traces.get(id)! })),
      results,
      errors,
      aborted: Boolean(params.signal?.aborted),
      topologicalOrder,
    };
  } finally {
    params.signal?.removeEventListener('abort', onParentAbort);
  }
}

// ---------------------------------------------------------------------------
// STORM Roundtable Deterministic State Machine Orchestrator
// ---------------------------------------------------------------------------

const S_STR = { type: Type.STRING };
const S_BOOL = { type: Type.BOOLEAN };
const S_STR_ARR = { type: Type.ARRAY, items: S_STR };
const sObj = (properties: Record<string, unknown>, required?: string[]) => ({
  type: Type.OBJECT,
  properties,
  ...(required ? { required } : {}),
});
const sArr = (items: Record<string, unknown>) => ({ type: Type.ARRAY, items });

const KNIGHT_ATOMIC_CLAIMS_SCHEMA = sObj(
  {
    atomicClaims: sArr(
      sObj(
        {
          id: S_STR,
          text: S_STR,
          paragraphRef: S_STR,
          linkedEvidenceIds: S_STR_ARR,
          requiresEvidence: S_BOOL,
        },
        ['text', 'paragraphRef'],
      ),
    ),
  },
  ['atomicClaims'],
);

const STORM_PERSONA_SCHEMA = sObj(
  {
    coreThesisChallenge: S_STR,
    keyCritiques: sArr(
      sObj(
        {
          point: S_STR,
          severity: S_STR,
          citedEvidenceIds: S_STR_ARR,
          manuscriptParagraphRef: S_STR,
          counterEvidenceChunkRef: S_STR,
          checklistItem: S_STR,
        },
        ['point', 'severity', 'citedEvidenceIds', 'manuscriptParagraphRef', 'counterEvidenceChunkRef'],
      ),
    ),
    probingQuestions: S_STR_ARR,
    recommendedQueries: S_STR_ARR,
  },
  ['coreThesisChallenge', 'keyCritiques', 'probingQuestions', 'recommendedQueries'],
);

const STORM_SYNTHESIS_SCHEMA = sObj(
  {
    consensusPoints: S_STR_ARR,
    unresolvedTensions: sArr(
      sObj({ topic: S_STR, positionA: S_STR, positionB: S_STR, evidenceIds: S_STR_ARR }, [
        'topic',
        'positionA',
        'positionB',
        'evidenceIds',
      ]),
    ),
    blindSpots: sArr(
      sObj({ title: S_STR, description: S_STR, raisedBy: S_STR, severity: S_STR, suggestedQuery: S_STR }, [
        'title',
        'description',
        'raisedBy',
        'severity',
      ]),
    ),
    targetedFollowUpQueries: S_STR_ARR,
  },
  ['consensusPoints', 'unresolvedTensions', 'blindSpots', 'targetedFollowUpQueries'],
);

export function indexManuscriptParagraphsForStorm(
  reportExcerpt: string | undefined,
  mainThesis: string,
): { formatted: string; refs: string[]; paragraphs: Array<{ ref: string; text: string }> } {
  const sourceText = (reportExcerpt || '').trim();
  const rawParagraphs = sourceText
    ? sourceText
        .split(/\r?\n\s*\r?\n/)
        .map((p) => p.replace(/\s+/g, ' ').trim())
        .filter((p) => p.length >= 20)
        .slice(0, 12)
    : [];
  if (rawParagraphs.length === 0) {
    const fallback = mainThesis.slice(0, 500);
    return {
      formatted: `[P1] ${fallback}`,
      refs: ['P1'],
      paragraphs: [{ ref: 'P1', text: fallback }],
    };
  }
  const refs: string[] = [];
  const paragraphs: Array<{ ref: string; text: string }> = [];
  const lines = rawParagraphs.map((para, idx) => {
    const ref = `P${idx + 1}`;
    refs.push(ref);
    const slice = para.slice(0, 420);
    paragraphs.push({ ref, text: slice });
    return `[${ref}] ${slice}`;
  });
  return { formatted: lines.join('\n'), refs, paragraphs };
}

export function decomposeClaimsDeterministically(
  indexed: { paragraphs: Array<{ ref: string; text: string }> },
  validEvidenceIds: Set<string>,
): StormAtomicClaim[] {
  const claims: StormAtomicClaim[] = [];
  let counter = 1;
  for (const para of indexed.paragraphs) {
    const sentences = para.text
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 16);
    const picks = sentences.length > 0 ? sentences.slice(0, 3) : [para.text];
    for (const s of picks) {
      const cited = Array.from(s.matchAll(/\[(ev-\d+)\]/gi))
        .map((m) => m[1])
        .filter((id) => validEvidenceIds.has(id));
      claims.push({
        id: `C${counter++}`,
        text: s.slice(0, 260),
        paragraphRef: para.ref,
        linkedEvidenceIds: Array.from(new Set(cited)),
        requiresEvidence: true,
      });
      if (claims.length >= 12) return claims;
    }
  }
  return claims;
}

export function deriveStormNodeIdempotencyKey(params: {
  runId: string;
  nodeId: string;
  model: string;
  prefixHash: string;
}): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${params.runId}|${params.nodeId}|${params.model}|${params.prefixHash}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
  return `storm:${params.runId}:${params.nodeId}:${digest}`;
}

export interface StormReportingStandardResolver {
  assignStandard: (
    persona: Pick<Storm20CustomPersona, 'disciplineLens' | 'mandate' | 'reportingStandard'>,
    topic: string,
    index: number,
  ) => StormReportingStandard;
  standards: Record<
    StormReportingStandard,
    { id: StormReportingStandard; title: string; focus: string; requiredChecks: string[] }
  >;
}

export interface StormCheckpointSnapshot {
  runId: string;
  prefixHash: string;
  state: StormMachineState;
  atomicClaims?: StormAtomicClaim[];
  completedPersonas: Storm20PersonaCritique[];
  failedPersonas?: StormFailedPersona[];
  completedNodeIds: string[];
  completedIdempotencyKeys: string[];
  synthesis?: {
    consensusPoints?: string[];
    unresolvedTensions?: Array<{ topic: string; positionA: string; positionB: string; evidenceIds: string[] }>;
    blindSpots?: Array<{ title: string; description: string; raisedBy: string; severity: string; suggestedQuery?: string }>;
    targetedFollowUpQueries?: string[];
  } | null;
  updatedAt: string;
}

export interface RunStormStateMachineParams {
  runId?: string;
  topic: string;
  mainThesis: string;
  branches: Array<Pick<ResearchTopicBranch, 'topic' | 'subtopics'>>;
  scoutBriefsSummary?: string;
  reportExcerpt?: string;
  evidence: EvidenceRecord[];
  focusPrompt?: string;
  personaModels: string[];
  synthesisModel: string;
  /** Optional explicit small model override for Knight atomic claim decomposition. */
  smallModel?: string;
  /** Optional explicit frontier model override for Bishop synthesis. */
  frontierModel?: string;
  /** Optional live model catalog to improve tier classification in model cascading. */
  catalog?: StormCatalogModelHint[];
  customPersonas?: Storm20CustomPersona[];
  reportingStandards?: StormReportingStandard[];
  /** Optional extra Rook DAG edges (personaId -> dependent personaIds) for multi-wave rebuttal graphs. */
  rookDependencies?: Record<string, string[]>;
  /** Concurrency cap for parallel DAG execution (default 4). */
  concurrency?: number;
  /** Optional council ID for unified child-thread projection & live work-log streaming. */
  councilId?: string;
  /** Optional parent orchestration thread ID for STORM subagent lineage. */
  parentThreadId?: string;
  /** Optional grouping label (defaults to 'STORM'). */
  wavePhase?: string;
  /** Optional isolated PromptPrefixCache instance (defaults to sharedPromptPrefixCache). */
  prefixCache?: PromptPrefixCache;
  /** Optional prior checkpoint snapshot for resuming completed Knight/Rook/Bishop DAG nodes. */
  resumeFromCheckpoint?: StormCheckpointSnapshot | null;
  /** Invoked after each DAG checkpoint boundary (Knight decomp, each Rook, Bishop synthesis). */
  onCheckpoint?: (snapshot: StormCheckpointSnapshot) => void;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
  standardResolver: StormReportingStandardResolver;
  onStateTransition?: (transition: StormStateTransition) => void;
  onNodeTransition?: (trace: StormDagNodeTrace) => void;
}

const isBudgetErr = (err: unknown) => (err as { code?: string })?.code === 'BUDGET_EXCEEDED';
const errMsg = (err: unknown, max = 240) => (err instanceof Error ? err.message : String(err)).slice(0, max);

export async function runStormStateMachine(
  params: RunStormStateMachineParams,
): Promise<AuditedStormRoundtableData> {
  const fsm = new StormRoundtableStateMachine();
  const transition = (to: StormMachineState, reason: string, nodeId?: string) => {
    const entry = fsm.transition(to, reason, nodeId);
    params.onStateTransition?.(entry);
    return entry;
  };

  const runId = params.runId?.trim() || `storm-${crypto.randomBytes(6).toString('hex')}`;
  const prefixCache = params.prefixCache ?? sharedPromptPrefixCache;

  if (params.signal?.aborted) {
    transition('ABORTED', 'Run aborted before initialization.');
    return {
      generatedAt: new Date().toISOString(),
      focusPrompt: params.focusPrompt,
      personas: [],
      consensusPoints: [],
      unresolvedTensions: [],
      blindSpots: [],
      targetedFollowUpQueries: [],
      runId,
      stateMachineState: fsm.state,
      transitions: [...fsm.transitions],
      dagNodes: [],
      status: 'failed',
      error: 'STORM peer-review roundtable aborted.',
    };
  }

  transition('INIT', 'Resolving persona blueprints, model cascade, and shared PDF prefix context.');

  const activeEvidence = params.evidence.filter((e) => !e.isRetracted && !e.tierBlocked);
  const validIds = new Set(activeEvidence.map((e) => e.id));
  const pickStd = (idx: number) =>
    params.reportingStandards?.length
      ? params.reportingStandards[idx % params.reportingStandards.length]
      : undefined;

  const personaBlueprints: Array<Storm20CustomPersona & { reportingStandard: StormReportingStandard }> =
    params.customPersonas?.length
      ? params.customPersonas.map((p, idx) => ({
          id: p.id || `custom-persona-${idx + 1}`,
          personaName: p.personaName.trim() || `Reviewer ${idx + 1}`,
          disciplineLens: p.disciplineLens.trim() || 'Interdisciplinary Peer Review',
          mandate: p.mandate.trim() || 'Interrogate methodology, evidence grounding, and unstated assumptions.',
          model: p.model?.trim() || undefined,
          reportingStandard: params.standardResolver.assignStandard(
            { ...p, reportingStandard: p.reportingStandard ?? pickStd(idx) },
            params.topic,
            idx,
          ),
        }))
      : selectStormPersonasForTopic(params.topic, params.branches).map((bp, idx) => ({
          ...bp,
          reportingStandard:
            pickStd(idx) ?? params.standardResolver.assignStandard(bp, params.topic, idx),
        }));

  const customPersonaModels: Record<string, string | undefined> = {};
  for (const bp of personaBlueprints) {
    customPersonaModels[bp.id] = bp.model;
  }

  const modelCascade = resolveStormModelCascade({
    personaModels: params.personaModels,
    synthesisModel: params.synthesisModel,
    smallModel: params.smallModel,
    frontierModel: params.frontierModel,
    catalog: params.catalog,
    personaIds: personaBlueprints.map((p) => p.id),
    customPersonaModels,
  });

  const indexedManuscript = indexManuscriptParagraphsForStorm(params.reportExcerpt, params.mainThesis);
  const defaultParagraphRef = indexedManuscript.refs[0] ?? 'P1';
  const defaultChunkRef = activeEvidence[0] ? `${activeEvidence[0].id}#c1` : 'ledger#unanchored';

  const sharedPdf = buildSharedPdfPrefixContext({
    topic: params.topic,
    mainThesis: params.mainThesis,
    evidence: activeEvidence,
    maxItems: 22,
    namespace: 'storm-pdf',
  });

  const reportingStandardsApplied = Array.from(new Set(personaBlueprints.map((p) => p.reportingStandard)));
  const knightPrefixNodeId = 'knight:pdf-prefix';
  const knightDecompNodeId = 'knight:claim-decomp';
  const bishopNodeId = 'bishop:synthesis';

  const rookNodeIdByPersonaId = new Map<string, string>();
  for (const bp of personaBlueprints) {
    rookNodeIdByPersonaId.set(bp.id, `rook:${bp.id}`);
  }

  const resumeSnap =
    params.resumeFromCheckpoint &&
    params.resumeFromCheckpoint.prefixHash === sharedPdf.prefix.contentHash
      ? params.resumeFromCheckpoint
      : null;
  const resumedNodeIds = new Set<string>(resumeSnap?.completedNodeIds ?? []);
  const resumedIdempotencyKeys = new Set<string>(resumeSnap?.completedIdempotencyKeys ?? []);
  const resumedPersonasById = new Map<string, Storm20PersonaCritique>(
    (resumeSnap?.completedPersonas ?? []).map((p) => [p.id, p]),
  );

  let atomicClaims: StormAtomicClaim[] = resumeSnap?.atomicClaims ? [...resumeSnap.atomicClaims] : [];
  let latestPrefixStats: StormPrefixCacheStats | undefined;
  const completedPersonasById = new Map<string, Storm20PersonaCritique>();
  const failedPersonasById = new Map<string, StormFailedPersona>();
  const completedNodeIdsSet = new Set<string>();
  const completedIdempotencyKeysSet = new Set<string>();
  type StormSynthesisPayload = {
    consensusPoints?: string[];
    unresolvedTensions?: Array<{ topic: string; positionA: string; positionB: string; evidenceIds: string[] }>;
    blindSpots?: Array<{ title: string; description: string; raisedBy: string; severity: string; suggestedQuery?: string }>;
    targetedFollowUpQueries?: string[];
  };
  const synthesisState: { parsed: StormSynthesisPayload | null; error?: string } = {
    parsed: null,
  };

  const emitCheckpoint = () => {
    if (!params.onCheckpoint) return;
    const orderedCompletedPersonas = personaBlueprints
      .map((bp) => completedPersonasById.get(bp.id))
      .filter((p): p is Storm20PersonaCritique => Boolean(p));
    const orderedFailedPersonas = personaBlueprints
      .map((bp) => failedPersonasById.get(bp.id))
      .filter((p): p is StormFailedPersona => Boolean(p));
    try {
      params.onCheckpoint({
        runId,
        prefixHash: sharedPdf.prefix.contentHash,
        state: fsm.state,
        atomicClaims: [...atomicClaims],
        completedPersonas: orderedCompletedPersonas,
        failedPersonas: orderedFailedPersonas,
        completedNodeIds: Array.from(completedNodeIdsSet),
        completedIdempotencyKeys: Array.from(completedIdempotencyKeysSet),
        synthesis: synthesisState.parsed ?? null,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Checkpoint observer errors must not corrupt in-flight STORM execution.
    }
  };

  // Build DAG Nodes: Knights -> Rooks -> Bishop
  const dagNodes: StormDagNodeSpec[] = [];

  // Knight 1: Deterministic PDF Prefix Cache Warmup & Context Indexing
  dagNodes.push({
    id: knightPrefixNodeId,
    piece: 'knight',
    label: 'Knight · Shared PDF Prefix Context',
    dependsOn: [],
    modelTier: 'small',
    idempotencyKey: deriveStormNodeIdempotencyKey({
      runId,
      nodeId: knightPrefixNodeId,
      model: 'local:prefix-builder',
      prefixHash: sharedPdf.prefix.contentHash,
    }),
    run: async ({ signal, markPrefixCacheHit }) => {
      if (signal.aborted) throw createAbortError('STORM aborted during prefix build.');
      const accessed = prefixCache.access(sharedPdf.prefix);
      latestPrefixStats = accessed.stats;
      markPrefixCacheHit(accessed.hit);
      return accessed.prefix;
    },
  });

  // Knight 2: Small-Model Atomic Claim Decomposition
  dagNodes.push({
    id: knightDecompNodeId,
    piece: 'knight',
    label: 'Knight · Atomic Claim Decomposition',
    dependsOn: [knightPrefixNodeId],
    assignedModel: modelCascade.smallModel,
    modelTier: 'small',
    idempotencyKey: deriveStormNodeIdempotencyKey({
      runId,
      nodeId: knightDecompNodeId,
      model: modelCascade.smallModel,
      prefixHash: sharedPdf.prefix.contentHash,
    }),
    run: async ({ signal, upstreamResults, markPrefixCacheHit }) => {
      if (signal.aborted) throw createAbortError('STORM aborted before atomic claim decomposition.');
      const cachedPrefix = (upstreamResults.get(knightPrefixNodeId) as CachedPromptPrefix | undefined) ?? sharedPdf.prefix;
      const accessed = prefixCache.access(cachedPrefix);
      latestPrefixStats = accessed.stats;
      markPrefixCacheHit(accessed.hit);

      if (
        resumedNodeIds.has(knightDecompNodeId) &&
        resumeSnap?.atomicClaims &&
        resumeSnap.atomicClaims.length > 0
      ) {
        atomicClaims = [...resumeSnap.atomicClaims];
        completedNodeIdsSet.add(knightDecompNodeId);
        completedIdempotencyKeysSet.add(
          deriveStormNodeIdempotencyKey({
            runId,
            nodeId: knightDecompNodeId,
            model: modelCascade.smallModel,
            prefixHash: sharedPdf.prefix.contentHash,
          }),
        );
        emitCheckpoint();
        return atomicClaims;
      }

      try {
        const res = await params.callModel({
          model: modelCascade.smallModel,
          thinkingLevel: 'LOW',
          maxOutputTokens: 1200,
          signal,
          cachedPrefix: accessed.prefix,
          idempotencyKey: deriveStormNodeIdempotencyKey({
            runId,
            nodeId: knightDecompNodeId,
            model: modelCascade.smallModel,
            prefixHash: accessed.prefix.contentHash,
          }),
          systemInstruction: `You are a Knight Atomic Claim Decomposer for a STORM scientific peer review.
Decompose the manuscript paragraphs and central thesis into 3–10 concise, falsifiable atomic claims.
Rules:
1. Each claim MUST reference its source paragraph (\`paragraphRef\`, e.g. "P1", "P2") and cite any real evidence IDs from the shared PDF context (\`linkedEvidenceIds\`).
2. Keep each claim atomic (one verifiable assertion per item).`,
          contents: `Topic: ${params.topic}
Main Thesis: ${params.mainThesis}
${params.focusPrompt ? `Review Focus: ${params.focusPrompt}\n` : ''}
Indexed Manuscript Paragraphs:
${indexedManuscript.formatted}

Return JSON with \`atomicClaims\`.`,
          responseMimeType: 'application/json',
          responseSchema: KNIGHT_ATOMIC_CLAIMS_SCHEMA,
        });

        const parsed = parseJsonObjectSafely<{
          atomicClaims?: Array<{
            id?: string;
            text?: string;
            paragraphRef?: string;
            linkedEvidenceIds?: string[];
            requiresEvidence?: boolean;
          }>;
        }>(res.text);

        const parsedClaims: StormAtomicClaim[] = (parsed?.atomicClaims ?? [])
          .map((c, idx) => {
            const text = String(c?.text ?? '').trim().slice(0, 260);
            if (!text) return null;
            return {
              id: String(c?.id || `C${idx + 1}`).trim(),
              text,
              paragraphRef: String(c?.paragraphRef || defaultParagraphRef).trim() || defaultParagraphRef,
              linkedEvidenceIds: Array.from(
                new Set((c?.linkedEvidenceIds ?? []).filter((id) => validIds.has(id))),
              ),
              requiresEvidence: c?.requiresEvidence !== false,
            };
          })
          .filter((c): c is StormAtomicClaim => Boolean(c))
          .slice(0, 12);

        atomicClaims =
          parsedClaims.length > 0
            ? parsedClaims
            : decomposeClaimsDeterministically(indexedManuscript, validIds);
        completedNodeIdsSet.add(knightDecompNodeId);
        completedIdempotencyKeysSet.add(
          deriveStormNodeIdempotencyKey({
            runId,
            nodeId: knightDecompNodeId,
            model: modelCascade.smallModel,
            prefixHash: sharedPdf.prefix.contentHash,
          }),
        );
        emitCheckpoint();
        return atomicClaims;
      } catch (err) {
        if (isBudgetErr(err)) throw err;
        if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw createAbortError('STORM aborted during Knight claim decomposition.');
        }
        // Deterministic graceful fallback so Rook critique nodes still run and surface exact persona outcomes.
        atomicClaims = decomposeClaimsDeterministically(indexedManuscript, validIds);
        completedNodeIdsSet.add(knightDecompNodeId);
        emitCheckpoint();
        return atomicClaims;
      }
    },
  });

  // Rooks: Parallel Persona Critique Tracks depending on Knights (and optional cross-Rook edges)
  for (const bp of personaBlueprints) {
    const rookId = rookNodeIdByPersonaId.get(bp.id)!;
    const assignedModel = modelCascade.rookModels[bp.id] || params.synthesisModel;
    const standardSpec = params.standardResolver.standards[bp.reportingStandard];
    const extraRookDeps = (params.rookDependencies?.[bp.id] ?? [])
      .map((depPersonaId) => rookNodeIdByPersonaId.get(depPersonaId))
      .filter((id): id is string => Boolean(id));

    const rookIdempotencyKey = deriveStormNodeIdempotencyKey({
      runId,
      nodeId: rookId,
      model: assignedModel,
      prefixHash: sharedPdf.prefix.contentHash,
    });

    dagNodes.push({
      id: rookId,
      piece: 'rook',
      label: `Rook · ${bp.personaName}`,
      dependsOn: Array.from(new Set([knightPrefixNodeId, knightDecompNodeId, ...extraRookDeps])),
      assignedModel,
      modelTier: classifyModelTier(assignedModel),
      idempotencyKey: rookIdempotencyKey,
      allowPartialDependencies: extraRookDeps.length > 0,
      run: async ({ signal, upstreamResults, markPrefixCacheHit }) => {
        if (signal.aborted) throw createAbortError(`STORM aborted before Rook ${bp.personaName}.`);
        if (fsm.state === 'DECOMPOSING') {
          transition('CRITIQUING', 'Knight decomposition complete; dispatching parallel Rook persona critiques.', rookId);
        }

        const linkedRook = createLinkedAbortController(signal);
        const rookTid = params.councilId
          ? await registerPipelineSubagent({
              councilId: params.councilId,
              parentThreadId: params.parentThreadId ?? rootThreadIdForCouncil(params.councilId),
              parentTitle: params.topic,
              agentKey: `storm-${runId}-${bp.id}`,
              title: `STORM · ${bp.personaName}`,
              role: 'verifier',
              wavePhase: params.wavePhase ?? 'STORM',
              source: 'storm',
              model: assignedModel,
              prompt: `Critique "${params.topic}" through lens "${bp.disciplineLens}" (${standardSpec.id}). Mandate: ${bp.mandate}`,
              objective: bp.mandate,
              attachedContext: [
                {
                  label: `${standardSpec.id} Reporting Standard`,
                  kind: 'note',
                  snippet: standardSpec.focus,
                },
              ],
              interactive: true,
              abortController: linkedRook.controller,
              status: 'running',
            })
          : null;
        const rookSignal = linkedRook.controller.signal;

        const cachedPrefix =
          (upstreamResults.get(knightPrefixNodeId) as CachedPromptPrefix | undefined) ?? sharedPdf.prefix;
        const accessed = prefixCache.access(cachedPrefix);
        latestPrefixStats = accessed.stats;
        markPrefixCacheHit(accessed.hit);

        const resumedPersona = resumedPersonasById.get(bp.id);
        if (
          resumedPersona &&
          (resumedIdempotencyKeys.has(rookIdempotencyKey) || resumedNodeIds.has(rookId))
        ) {
          completedPersonasById.set(bp.id, resumedPersona);
          completedNodeIdsSet.add(rookId);
          completedIdempotencyKeysSet.add(rookIdempotencyKey);
          if (rookTid) {
            completeSubagentSafe(rookTid, {
              status: 'completed',
              result: `Restored ${bp.personaName} critique from checkpoint.`,
            });
          }
          linkedRook.dispose();
          emitCheckpoint();
          return resumedPersona;
        }

        const claimsFromKnight =
          (upstreamResults.get(knightDecompNodeId) as StormAtomicClaim[] | undefined) ?? atomicClaims;
        const claimsBlock =
          claimsFromKnight.length > 0
            ? claimsFromKnight
                .map(
                  (c) =>
                    `- [${c.id} | ${c.paragraphRef}] ${c.text}${c.linkedEvidenceIds.length > 0 ? ` (${c.linkedEvidenceIds.join(', ')})` : ''}`,
                )
                .join('\n')
            : '(No atomic claims decomposed.)';

        const upstreamPeerBlocks = extraRookDeps
          .map((depId) => upstreamResults.get(depId) as Storm20PersonaCritique | undefined)
          .filter((p): p is Storm20PersonaCritique => Boolean(p))
          .map(
            (p) =>
              `Upstream Reviewer ${p.personaName} (${p.disciplineLens}): ${p.coreThesisChallenge}`,
          )
          .join('\n');

        try {
          const res = await params.callModel({
            model: assignedModel,
            thinkingLevel: 'LOW',
            maxOutputTokens: 1800,
            signal: rookSignal,
            cachedPrefix: accessed.prefix,
            idempotencyKey: rookIdempotencyKey,
            systemInstruction: `You are ${bp.personaName}, an adversarial scientific peer reviewer (Rook track) specializing in "${bp.disciplineLens}".
Reporting Standard Binding: ${standardSpec.title} (${standardSpec.id})
Standard Focus: ${standardSpec.focus}
Mandatory Checklist Items: ${standardSpec.requiredChecks.join(' | ')}
Your strict review mandate: ${bp.mandate}
Critically interrogate the research thesis, decomposed atomic claims, manuscript paragraphs, and the shared cached PDF & evidence context provided in the system prefix strictly under ${standardSpec.id}.
Rules:
1. Be constructive, rigorous, and quantitative — cite ONLY real evidence IDs present in the shared cached PDF & evidence context in your system prefix (e.g. ev-1, ev-4).
2. Every critique MUST anchor to a specific \`manuscriptParagraphRef\` (e.g. "P1", "P2") and a \`counterEvidenceChunkRef\` (e.g. "ev-1#c1") from the shared cached PDF & evidence context in your system prefix.
3. Map each critique to a concrete \`checklistItem\` from ${standardSpec.id} where applicable.
4. Propose 1–2 concrete web/academic search queries that would empirically test or close your biggest blind spot.`,
            contents: `Topic: ${params.topic}
Main Thesis Under Review: ${params.mainThesis}
Assigned Reporting Standard: ${standardSpec.id} (${standardSpec.title})
${params.focusPrompt ? `Specific Review Focus Requested: ${params.focusPrompt}\n` : ''}
${params.scoutBriefsSummary ? `Scout Dossiers:\n${params.scoutBriefsSummary.slice(0, 3200)}\n` : ''}
Decomposed Atomic Claims (from Knight):
${claimsBlock}

${upstreamPeerBlocks ? `Upstream Rook Critiques to Cross-Examine:\n${upstreamPeerBlocks}\n\n` : ''}Indexed Manuscript Paragraphs:
${indexedManuscript.formatted}

Cite evidence IDs and ChunkRefs exclusively from the shared cached PDF & evidence context (${activeEvidence.length} indexed sources) in the system prefix.

Return structured JSON.`,
            responseMimeType: 'application/json',
            responseSchema: STORM_PERSONA_SCHEMA,
          });

          const parsed = parseJsonObjectSafely<{
            coreThesisChallenge: string;
            keyCritiques: Array<{
              point: string;
              severity: string;
              citedEvidenceIds: string[];
              manuscriptParagraphRef?: string;
              counterEvidenceChunkRef?: string;
              checklistItem?: string;
            }>;
            probingQuestions: string[];
            recommendedQueries: string[];
          }>(res.text);
          if (!parsed) {
            throw new Error(`Malformed JSON response from Rook ${bp.personaName}.`);
          }

          const enrichedCritiques: Storm20CritiqueItem[] = (parsed.keyCritiques ?? []).map((c) => {
            const validCited = (c.citedEvidenceIds ?? []).filter((id) => validIds.has(id));
            const sevLow = String(c.severity ?? '').toLowerCase();
            const severity: 'high' | 'medium' | 'low' =
              sevLow === 'high' || sevLow === 'critical' ? 'high' : sevLow === 'low' ? 'low' : 'medium';
            const fallbackChunk =
              (validCited[0] ? sharedPdf.defaultChunkByEvId.get(validCited[0]) : undefined) ?? defaultChunkRef;
            return {
              point: String(c.point || '').trim(),
              severity,
              citedEvidenceIds: validCited,
              manuscriptParagraphRef: (c.manuscriptParagraphRef || '').trim() || defaultParagraphRef,
              counterEvidenceChunkRef: (c.counterEvidenceChunkRef || '').trim() || fallbackChunk,
              reportingStandard: bp.reportingStandard,
              checklistItem: c.checklistItem?.trim() || undefined,
            };
          });

          const persona: Storm20PersonaCritique = {
            id: bp.id,
            personaName: bp.personaName,
            disciplineLens: bp.disciplineLens,
            reportingStandard: bp.reportingStandard,
            model: res.usedModel || assignedModel,
            coreThesisChallenge: parsed.coreThesisChallenge,
            keyCritiques: enrichedCritiques,
            probingQuestions: parsed.probingQuestions ?? [],
            recommendedQueries: parsed.recommendedQueries ?? [],
          };
          completedPersonasById.set(bp.id, persona);
          completedNodeIdsSet.add(rookId);
          completedIdempotencyKeysSet.add(rookIdempotencyKey);
          if (rookTid) {
            emitSubagentWorkSafe(rookTid, {
              type: 'reasoning',
              title: `${bp.personaName} critique`,
              text: `${persona.coreThesisChallenge}\n\n${enrichedCritiques.map((c) => `[${c.severity}] ${c.point}`).join('\n')}`,
              streaming: false,
            });
            completeSubagentSafe(rookTid, {
              status: 'completed',
              result: persona.coreThesisChallenge,
              currentActionPreview: `Completed · ${enrichedCritiques.length} critiques`,
            });
          }
          linkedRook.dispose();
          emitCheckpoint();
          return persona;
        } catch (err) {
          if (isBudgetErr(err)) {
            completeSubagentSafe(rookTid, { status: 'cancelled', result: 'Budget cap reached' });
            linkedRook.dispose();
            throw err;
          }
          if (rookSignal.aborted || signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            completeSubagentSafe(rookTid, { status: 'cancelled', result: `Aborted during ${bp.personaName}` });
            linkedRook.dispose();
            throw createAbortError(`STORM aborted during Rook ${bp.personaName}.`);
          }
          failedPersonasById.set(bp.id, {
            id: bp.id,
            personaName: bp.personaName,
            disciplineLens: bp.disciplineLens,
            model: assignedModel,
            reportingStandard: bp.reportingStandard,
            error: errMsg(err),
          });
          completeSubagentSafe(rookTid, { status: 'failed', result: errMsg(err) });
          linkedRook.dispose();
          emitCheckpoint();
          throw err;
        }
      },
    });
  }

  // Bishop: Frontier-Model Panel Synthesis depending on all Rook nodes
  const allRookNodeIds = personaBlueprints.map((bp) => rookNodeIdByPersonaId.get(bp.id)!);
  const bishopIdempotencyKey = deriveStormNodeIdempotencyKey({
    runId,
    nodeId: bishopNodeId,
    model: modelCascade.frontierModel,
    prefixHash: sharedPdf.prefix.contentHash,
  });

  dagNodes.push({
    id: bishopNodeId,
    piece: 'bishop',
    label: 'Bishop · Frontier Synthesis & Adjudication',
    dependsOn: [knightPrefixNodeId, knightDecompNodeId, ...allRookNodeIds],
    assignedModel: modelCascade.frontierModel,
    modelTier: 'frontier',
    idempotencyKey: bishopIdempotencyKey,
    allowPartialDependencies: true,
    run: async ({ signal, upstreamResults, markPrefixCacheHit }) => {
      if (signal.aborted) throw createAbortError('STORM aborted before Bishop synthesis.');

      const orderedCompleted = personaBlueprints
        .map((bp) => completedPersonasById.get(bp.id))
        .filter((p): p is Storm20PersonaCritique => Boolean(p));

      if (orderedCompleted.length === 0) {
        throw new Error('No Rook persona critiques succeeded; skipping Bishop synthesis.');
      }

      if (fsm.state === 'CRITIQUING') {
        transition(
          'SYNTHESIZING',
          `Reconciling ${orderedCompleted.length} Rook critiques with Bishop frontier model (${modelCascade.frontierModel}).`,
          bishopNodeId,
        );
      }

      const cachedPrefix =
        (upstreamResults.get(knightPrefixNodeId) as CachedPromptPrefix | undefined) ?? sharedPdf.prefix;
      const accessed = prefixCache.access(cachedPrefix);
      latestPrefixStats = accessed.stats;
      markPrefixCacheHit(accessed.hit);

      if (
        resumeSnap?.synthesis &&
        (resumedIdempotencyKeys.has(bishopIdempotencyKey) || resumedNodeIds.has(bishopNodeId))
      ) {
        synthesisState.parsed = resumeSnap.synthesis;
        completedNodeIdsSet.add(bishopNodeId);
        completedIdempotencyKeysSet.add(bishopIdempotencyKey);
        emitCheckpoint();
        return synthesisState.parsed;
      }

      const critiquesDigest = orderedCompleted
        .map(
          (p) =>
            `Reviewer: ${p.personaName} (${p.disciplineLens} · ${p.reportingStandard} · ${p.model})\nCore Challenge: ${p.coreThesisChallenge}\nCritiques:\n${p.keyCritiques.map((c) => `- [${c.severity}] [${c.manuscriptParagraphRef} vs ${c.counterEvidenceChunkRef}] ${c.point} (${c.citedEvidenceIds.join(', ')})`).join('\n')}\nRecommended Queries: ${p.recommendedQueries.join(' | ')}`,
        )
        .join('\n\n');

      const claimsDigest = atomicClaims
        .map((c) => `- [${c.id} | ${c.paragraphRef}] ${c.text}`)
        .join('\n');

      let bishopTid: string | null = null;
      try {
        bishopTid = params.councilId
          ? await registerPipelineSubagent({
              councilId: params.councilId,
              parentThreadId: params.parentThreadId ?? rootThreadIdForCouncil(params.councilId),
              parentTitle: params.topic,
              agentKey: `storm-${runId}-bishop`,
              title: 'STORM · Bishop Synthesis',
              role: 'author',
              wavePhase: params.wavePhase ?? 'STORM',
              source: 'storm',
              model: modelCascade.frontierModel,
              prompt: `Reconcile ${orderedCompleted.length} independent STORM peer-review critiques into consensus points, unresolved tensions, and ranked blind spots.`,
              objective: 'Synthesize STORM panel adjudication.',
              interactive: true,
              status: 'running',
            })
          : null;
        const synthRes = await params.callModel({
          model: modelCascade.frontierModel,
          thinkingLevel: 'LOW',
          maxOutputTokens: 2000,
          signal,
          cachedPrefix: accessed.prefix,
          idempotencyKey: bishopIdempotencyKey,
          systemInstruction: `You are the Peer-Review Panel Chair (Bishop Synthesis) reconciling critiques from ${orderedCompleted.length} independent scientific reviewers (Stanford STORM 2.0 roundtable bound to ${reportingStandardsApplied.join(', ')}).
Synthesize:
1. \`consensusPoints\`: 2–4 high-confidence findings where the reviewers and evidence agree.
2. \`unresolvedTensions\`: 2–3 genuine disagreements in the literature or between reviewers (specifying Position A vs. Position B and valid evidenceIds).
3. \`blindSpots\`: 3–5 concrete evidence gaps or unchallenged assumptions, ranked by severity, each with a sharp \`suggestedQuery\` to investigate.`,
          contents: `Topic: ${params.topic}
Main Thesis: ${params.mainThesis}

Decomposed Atomic Claims:
${claimsDigest || '(None)'}

Peer-Review Panel Critiques:
${critiquesDigest}

Return structured JSON.`,
          responseMimeType: 'application/json',
          responseSchema: STORM_SYNTHESIS_SCHEMA,
        });

        const parsedSynth = parseJsonObjectSafely<StormSynthesisPayload>(synthRes.text);
        if (!parsedSynth) {
          throw new Error('Malformed JSON response from Bishop synthesis.');
        }
        synthesisState.parsed = parsedSynth;
        completedNodeIdsSet.add(bishopNodeId);
        completedIdempotencyKeysSet.add(bishopIdempotencyKey);
        if (bishopTid) {
          const diffInfo = buildUnifiedDiff(
            '',
            JSON.stringify(parsedSynth, null, 2),
            `storm/${runId}-adjudication.json`,
          );
          emitSubagentWorkSafe(bishopTid, {
            type: 'draft_write',
            title: 'STORM adjudication synthesis',
            targetPath: `storm/${runId}-adjudication.json`,
            diff: diffInfo.diff,
            additions: diffInfo.additions,
            deletions: diffInfo.deletions,
            changeKind: 'create',
          });
          completeSubagentSafe(bishopTid, {
            status: 'completed',
            result: `Synthesized ${parsedSynth.consensusPoints?.length ?? 0} consensus points & ${parsedSynth.blindSpots?.length ?? 0} blind spots.`,
          });
        }
        emitCheckpoint();
        return synthesisState.parsed;
      } catch (err) {
        const isAbort = signal.aborted || (err instanceof Error && err.name === 'AbortError');
        if (bishopTid) {
          completeSubagentSafe(bishopTid, {
            status: isAbort ? 'cancelled' : 'failed',
            result: errMsg(err),
          });
        }
        if (isBudgetErr(err)) throw err;
        if (isAbort) {
          throw createAbortError('STORM aborted during Bishop synthesis.');
        }
        synthesisState.error = errMsg(err);
        emitCheckpoint();
        throw err;
      }
    },
  });

  // Transition INIT -> DECOMPOSING and execute DAG
  transition('DECOMPOSING', `Executing Knight nodes (small model: ${modelCascade.smallModel}) and shared PDF prefix cache.`);

  const dagResult = await executeStormDag({
    nodes: dagNodes,
    concurrency: params.concurrency ?? 4,
    signal: params.signal,
    onNodeTransition: params.onNodeTransition,
  });

  // Ensure terminal FSM state before re-throwing BudgetExceededError
  for (const err of dagResult.errors.values()) {
    if (isBudgetErr(err)) {
      if (fsm.canTransition('FAILED')) {
        transition('FAILED', `STORM halted on session budget cap: ${errMsg(err)}`);
      }
      throw err;
    }
  }

  const completedPersonas = personaBlueprints
    .map((bp) => completedPersonasById.get(bp.id))
    .filter((p): p is Storm20PersonaCritique => Boolean(p));
  const failedPersonas = personaBlueprints
    .map((bp) => failedPersonasById.get(bp.id))
    .filter((p): p is StormFailedPersona => Boolean(p));

  if (dagResult.aborted || params.signal?.aborted) {
    if (fsm.canTransition('ABORTED')) {
      transition('ABORTED', 'Run cancelled via AbortSignal; in-flight requests killed immediately.');
    }
    return {
      generatedAt: new Date().toISOString(),
      focusPrompt: params.focusPrompt,
      personas: completedPersonas,
      reportingStandardsApplied,
      consensusPoints: [],
      unresolvedTensions: [],
      blindSpots: [],
      targetedFollowUpQueries: [],
      runId,
      stateMachineState: fsm.state,
      transitions: [...fsm.transitions],
      dagNodes: dagResult.traces,
      atomicClaims,
      modelCascade,
      prefixCache: latestPrefixStats,
      status: 'failed',
      error: 'STORM peer-review roundtable aborted.',
      ...(failedPersonas.length > 0 ? { failedPersonas } : {}),
    };
  }

  if (completedPersonas.length === 0) {
    if (fsm.canTransition('FAILED')) {
      transition('FAILED', 'All Rook persona critique nodes failed.');
    }
    const errorSummary = failedPersonas
      .map((p) => `${p.personaName} (${p.model}): ${p.error}`)
      .join('; ')
      .slice(0, 480);
    return {
      generatedAt: new Date().toISOString(),
      focusPrompt: params.focusPrompt,
      personas: [],
      reportingStandardsApplied,
      consensusPoints: [],
      unresolvedTensions: [],
      blindSpots: [],
      targetedFollowUpQueries: [],
      runId,
      stateMachineState: fsm.state,
      transitions: [...fsm.transitions],
      dagNodes: dagResult.traces,
      atomicClaims,
      modelCascade,
      prefixCache: latestPrefixStats,
      status: 'failed',
      error: errorSummary || 'All STORM peer-review personas failed to execute.',
      failedPersonas,
    };
  }

  const normalized: StormRoundtableData = normalizeStormRoundtable(
    {
      focusPrompt: params.focusPrompt,
      personas: completedPersonas,
      consensusPoints: synthesisState.parsed?.consensusPoints ?? [],
      unresolvedTensions: synthesisState.parsed?.unresolvedTensions ?? [],
      blindSpots: synthesisState.parsed?.blindSpots ?? [],
      targetedFollowUpQueries: synthesisState.parsed?.targetedFollowUpQueries ?? [],
    },
    validIds,
  );

  const completedById = new Map(completedPersonas.map((p) => [p.id, p]));
  const storm20Personas: Storm20PersonaCritique[] = normalized.personas.map((p) => {
    const rich = completedById.get(p.id);
    const std = rich?.reportingStandard ?? 'PRISMA';
    const validRichCritiques = (rich?.keyCritiques ?? []).filter(
      (rc) => typeof rc?.point === 'string' && rc.point.trim().length > 0,
    );
    return {
      ...p,
      reportingStandard: std,
      keyCritiques: p.keyCritiques.map((c, idx) => {
        const richCrit = validRichCritiques[idx];
        const fallbackChunk =
          (c.citedEvidenceIds[0] ? sharedPdf.defaultChunkByEvId.get(c.citedEvidenceIds[0]) : undefined) ??
          defaultChunkRef;
        return {
          ...c,
          manuscriptParagraphRef: richCrit?.manuscriptParagraphRef || defaultParagraphRef,
          counterEvidenceChunkRef: richCrit?.counterEvidenceChunkRef || fallbackChunk,
          reportingStandard: richCrit?.reportingStandard ?? std,
          checklistItem: richCrit?.checklistItem,
        };
      }),
    };
  });

  const errorParts: string[] = [];
  if (failedPersonas.length > 0) {
    errorParts.push(failedPersonas.map((p) => `${p.personaName} (${p.model}): ${p.error}`).join('; '));
  }
  if (synthesisState.error) {
    errorParts.push(`Synthesis failed: ${synthesisState.error}`);
  }
  const status: StormExecutionStatus =
    synthesisState.error || failedPersonas.length > 0
      ? 'partial_failure'
      : 'completed';

  const finalMachineState: StormMachineState =
    status === 'partial_failure'
      ? 'PARTIAL_FAILURE'
      : 'COMPLETED';
  if (fsm.canTransition(finalMachineState)) {
    transition(
      finalMachineState,
      status === 'completed'
        ? `STORM DAG completed (${completedPersonas.length} Rooks + Bishop synthesis).`
        : synthesisState.error
          ? `STORM Bishop synthesis failed; preserved ${completedPersonas.length} completed Rook critique(s): ${synthesisState.error}.`
          : `STORM DAG completed with ${failedPersonas.length} failed Rook(s).`,
    );
  }

  return {
    ...normalized,
    personas: storm20Personas,
    reportingStandardsApplied,
    runId,
    stateMachineState: fsm.state,
    transitions: [...fsm.transitions],
    dagNodes: dagResult.traces,
    atomicClaims,
    modelCascade,
    prefixCache: latestPrefixStats,
    status,
    ...(errorParts.length > 0 ? { error: errorParts.join(' | ').slice(0, 480) } : {}),
    ...(failedPersonas.length > 0 ? { failedPersonas } : {}),
    blindSpots: normalized.blindSpots.map((bs) => ({
      ...bs,
      status: bs.status ?? 'open',
      dispatchedEvidenceIds: bs.dispatchedEvidenceIds ?? [],
    })),
  };
}
