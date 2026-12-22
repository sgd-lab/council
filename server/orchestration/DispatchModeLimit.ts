import type {
  DomainEvent,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from './types';

export interface DispatchModes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export interface DispatchModeRefusal extends DispatchModes {
  readonly threadId: ThreadId;
  readonly mode: 'runtime' | 'interaction';
}

export interface RuntimeModeCeiling {
  readonly organization: string;
  readonly maxRuntimeMode: RuntimeMode;
}

export interface RuntimeModeCeilingRefusal {
  readonly threadId: ThreadId;
  readonly runtimeMode: RuntimeMode;
  readonly refused: 'mode' | 'turn';
}

const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  read_only: 0,
  supervised: 1,
  auto_research: 2,
  full_access: 3,
};

const INTERACTION_MODE_RANK: Record<ProviderInteractionMode, number> = {
  plan: 0,
  default: 1,
};

export function isRuntimeModeAbove(mode: RuntimeMode, limit: RuntimeMode): boolean {
  return RUNTIME_MODE_RANK[mode] > RUNTIME_MODE_RANK[limit];
}

export function exceededDispatchModeLimit(
  limit: DispatchModes,
  modes: DispatchModes,
): 'runtime' | 'interaction' | undefined {
  if (isRuntimeModeAbove(modes.runtimeMode, limit.runtimeMode)) {
    return 'runtime';
  }
  if (INTERACTION_MODE_RANK[modes.interactionMode] > INTERACTION_MODE_RANK[limit.interactionMode]) {
    return 'interaction';
  }
  return undefined;
}

export function narrowToCeiling<Limit extends DispatchModes>(
  limit: Limit | undefined,
  ceiling: RuntimeModeCeiling | undefined,
): Limit | undefined {
  if (
    limit === undefined ||
    ceiling === undefined ||
    !isRuntimeModeAbove(limit.runtimeMode, ceiling.maxRuntimeMode)
  ) {
    return limit;
  }
  return { ...limit, runtimeMode: ceiling.maxRuntimeMode };
}

/**
 * Checks whether planned domain events would exceed `maxRuntimeMode`.
 * Lowering a mode or commands that start no work remain permitted.
 */
export function runtimeModeCeilingRefusal(
  maxRuntimeMode: RuntimeMode,
  events: ReadonlyArray<DomainEvent>,
  runtimeModes: ReadonlyMap<ThreadId, RuntimeMode>,
): RuntimeModeCeilingRefusal | undefined {
  const planned = new Map(runtimeModes);
  for (const event of events) {
    if (event.type === 'thread.created' || event.type === 'thread.runtime-mode-updated') {
      const runtimeMode = event.payload.runtimeMode;
      planned.set(event.threadId, runtimeMode);
      if (isRuntimeModeAbove(runtimeMode, maxRuntimeMode)) {
        return { threadId: event.threadId, runtimeMode, refused: 'mode' };
      }
    } else if (event.type === 'run.created' || event.type === 'run-attempt.created') {
      const runtimeMode = planned.get(event.threadId);
      if (runtimeMode !== undefined && isRuntimeModeAbove(runtimeMode, maxRuntimeMode)) {
        return { threadId: event.threadId, runtimeMode, refused: 'turn' };
      }
    }
  }
  return undefined;
}

export function threadsStartingWork(events: ReadonlyArray<DomainEvent>): ReadonlySet<ThreadId> {
  const created = new Set<ThreadId>();
  const starting = new Set<ThreadId>();
  for (const event of events) {
    if (event.type === 'thread.created') {
      created.add(event.threadId);
    } else if (
      (event.type === 'run.created' || event.type === 'run-attempt.created') &&
      !created.has(event.threadId)
    ) {
      starting.add(event.threadId);
    }
  }
  return starting;
}

export class DispatchModeLimitError extends Error {
  readonly code = 'DISPATCH_MODE_LIMIT';
  readonly refusal: DispatchModeRefusal | RuntimeModeCeilingRefusal;

  constructor(message: string, refusal: DispatchModeRefusal | RuntimeModeCeilingRefusal) {
    super(message);
    this.name = 'DispatchModeLimitError';
    this.refusal = refusal;
  }
}
