import { AsyncLocalStorage } from 'node:async_hooks';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import type { Orchestrator, RegisterSubagentThreadInput, WorkLogItemInput } from './Orchestrator';
import type {
  DelegationContextAttachment,
  ModelSelection,
  SubagentSource,
  SubagentStatus,
  ThreadId,
} from './types';

let globalOrchestrator: Orchestrator | null = null;

export function setGlobalSubagentOrchestrator(orchestrator: Orchestrator | null): void {
  globalOrchestrator = orchestrator;
}

export function getGlobalSubagentOrchestrator(): Orchestrator | null {
  return globalOrchestrator;
}

export interface ActiveSubagentBridgeContext {
  readonly councilId: string;
  readonly parentThreadId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly wavePhase: string;
  readonly agentName: string;
  readonly model: string;
}

const subagentBridgeStorage = new AsyncLocalStorage<ActiveSubagentBridgeContext>();

export function runWithSubagentContext<T>(
  ctx: ActiveSubagentBridgeContext,
  fn: () => T,
): T {
  return subagentBridgeStorage.run(ctx, fn);
}

export function getActiveSubagentContext(): ActiveSubagentBridgeContext | undefined {
  return subagentBridgeStorage.getStore();
}

export function rootThreadIdForCouncil(councilId: string): ThreadId {
  return `root:${councilId}`;
}

export function subagentThreadIdForCouncil(councilId: string, agentKey: string): ThreadId {
  const safeKey = agentKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `sub:${councilId}:${safeKey || 'agent'}`;
}

export function modelSelectionFromId(modelId: string, thinkingLevel?: string): ModelSelection {
  const clean = (modelId || 'gemini-4-hydrogen').trim();
  const provider = getProviderFromModelId(clean);
  return {
    instanceId: `byok:${provider}`,
    provider,
    model: clean,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

/**
 * Generates a concise unified diff string comparing `before` and `after` text.
 */
export function buildUnifiedDiff(
  before: string,
  after: string,
  targetPath: string,
  maxLines = 120,
): { diff: string; additions: number; deletions: number } {
  const oldLines = before ? before.replace(/\r\n/g, '\n').split('\n') : [];
  const newLines = after ? after.replace(/\r\n/g, '\n').split('\n') : [];

  const header = [`--- a/${targetPath}`, `+++ b/${targetPath}`];
  const body: string[] = [];
  let additions = 0;
  let deletions = 0;

  if (!before) {
    for (const line of newLines) {
      additions += 1;
      if (body.length < maxLines) body.push(`+${line}`);
    }
    header.push(`@@ -0,0 +1,${newLines.length} @@`);
  } else {
    // Simple prefix/suffix trimming keeps diffs fast and deterministic even on large chapters.
    let prefix = 0;
    const minLen = Math.min(oldLines.length, newLines.length);
    while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
      prefix += 1;
    }
    let oldEnd = oldLines.length;
    let newEnd = newLines.length;
    while (
      oldEnd > prefix &&
      newEnd > prefix &&
      oldLines[oldEnd - 1] === newLines[newEnd - 1]
    ) {
      oldEnd -= 1;
      newEnd -= 1;
    }

    const ctxStart = Math.max(0, prefix - 2);
    const oldCtxEnd = Math.min(oldLines.length, oldEnd + 2);
    const newCtxEnd = Math.min(newLines.length, newEnd + 2);
    header.push(
      `@@ -${ctxStart + 1},${Math.max(0, oldCtxEnd - ctxStart)} +${ctxStart + 1},${Math.max(0, newCtxEnd - ctxStart)} @@`,
    );
    for (let i = ctxStart; i < prefix; i += 1) {
      if (body.length < maxLines) body.push(` ${oldLines[i]}`);
    }
    for (let i = prefix; i < oldEnd; i += 1) {
      deletions += 1;
      if (body.length < maxLines) body.push(`-${oldLines[i]}`);
    }
    for (let i = prefix; i < newEnd; i += 1) {
      additions += 1;
      if (body.length < maxLines) body.push(`+${newLines[i]}`);
    }
    for (let i = oldEnd; i < oldCtxEnd; i += 1) {
      if (body.length < maxLines) body.push(` ${oldLines[i]}`);
    }
  }

  if (body.length >= maxLines) {
    body.push('... (diff truncated)');
  }
  return { diff: [...header, ...body].join('\n'), additions, deletions };
}

export function createLinkedAbortController(parentSignal?: AbortSignal): {
  controller: AbortController;
  dispose: () => void;
} {
  const controller = new AbortController();
  const onAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(parentSignal?.reason ?? new Error('Parent signal aborted'));
    }
  };
  if (parentSignal?.aborted) {
    onAbort();
  } else if (parentSignal) {
    parentSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    controller,
    dispose: () => {
      parentSignal?.removeEventListener('abort', onAbort);
    },
  };
}

export async function ensureCouncilRootThread(input: {
  councilId: string;
  title: string;
  model: string;
  budgetCapUsd?: number | null;
  orchestrator?: Orchestrator | null;
}): Promise<ThreadId | null> {
  const orch = input.orchestrator ?? globalOrchestrator;
  if (!orch) return null;
  const rootId = rootThreadIdForCouncil(input.councilId);
  try {
    await orch.ensureRootThread({
      threadId: rootId,
      councilId: input.councilId,
      title: input.title || 'Research Council',
      modelSelection: modelSelectionFromId(input.model),
      budgetCapUsd: input.budgetCapUsd ?? null,
    });
    return rootId;
  } catch {
    return null;
  }
}

export async function registerPipelineSubagent(input: {
  councilId: string;
  parentThreadId?: ThreadId;
  parentTitle?: string;
  agentKey: string;
  title: string;
  role: string;
  wavePhase: string;
  source: SubagentSource;
  model: string;
  modelLabel?: string;
  prompt: string;
  objective: string;
  attachedContext?: ReadonlyArray<DelegationContextAttachment>;
  interactive?: boolean;
  budgetCapUsd?: number | null;
  abortController?: AbortController;
  status?: SubagentStatus;
  orchestrator?: Orchestrator | null;
}): Promise<ThreadId | null> {
  const orch = input.orchestrator ?? globalOrchestrator;
  if (!orch) return null;
  const parentId = input.parentThreadId ?? rootThreadIdForCouncil(input.councilId);
  const childId = subagentThreadIdForCouncil(input.councilId, input.agentKey);
  try {
    await orch.ensureRootThread({
      threadId: parentId,
      councilId: input.councilId,
      title: input.parentTitle || 'Research Council',
      modelSelection: modelSelectionFromId(input.model),
      budgetCapUsd: input.budgetCapUsd ?? null,
    });
    const payload: RegisterSubagentThreadInput = {
      threadId: childId,
      councilId: input.councilId,
      parentThreadId: parentId,
      parentTitle: input.parentTitle ?? null,
      title: input.title,
      role: input.role,
      wavePhase: input.wavePhase,
      source: input.source,
      modelSelection: modelSelectionFromId(input.model),
      modelLabel: input.modelLabel ?? null,
      prompt: input.prompt,
      objective: input.objective,
      attachedContext: input.attachedContext ?? [],
      interactive: input.interactive ?? true,
      budgetCapUsd: input.budgetCapUsd ?? null,
      initialStatus: input.status ?? 'running',
    };
    await orch.registerSubagentThread(payload);
    if (input.abortController) {
      orch.registerExternalAbortController(childId, input.abortController);
    }
    return childId;
  } catch {
    return null;
  }
}

export function emitSubagentWorkSafe(
  threadId: ThreadId | null | undefined,
  item: WorkLogItemInput,
  orchestrator?: Orchestrator | null,
): void {
  const orch = orchestrator ?? globalOrchestrator;
  if (!orch || !threadId) return;
  void orch.emitWorkLogItem({ threadId, item }).catch(() => {});
}

export function updateSubagentProgressSafe(
  threadId: ThreadId | null | undefined,
  patch: {
    status?: SubagentStatus;
    currentActionPreview?: string | null;
    result?: string | null;
  },
  orchestrator?: Orchestrator | null,
): void {
  const orch = orchestrator ?? globalOrchestrator;
  if (!orch || !threadId) return;
  void orch.updateSubagentProgress({ threadId, ...patch }).catch(() => {});
}

export function completeSubagentSafe(
  threadId: ThreadId | null | undefined,
  input: {
    status: 'completed' | 'failed' | 'cancelled';
    result?: string | null;
    currentActionPreview?: string | null;
  },
  orchestrator?: Orchestrator | null,
): void {
  const orch = orchestrator ?? globalOrchestrator;
  if (!orch || !threadId) return;
  orch.unregisterExternalAbortController(threadId);
  void orch.completeSubagentThread({ threadId, ...input }).catch(() => {});
}

export function drainSubagentSteersSafe(
  threadId: ThreadId | null | undefined,
  orchestrator?: Orchestrator | null,
): string[] {
  const orch = orchestrator ?? globalOrchestrator;
  if (!orch || !threadId) return [];
  return orch.drainExternalSteers(threadId);
}

/**
 * Streams a live reasoning trace snapshot onto a pipeline subagent's `ThreadStream`
 * (coalesced by `itemId` in `ThreadLiveEventCoalescer`).
 */
export function emitSubagentReasoningDeltaSafe(
  threadId: ThreadId | null | undefined,
  itemId: string,
  text: string,
  streaming: boolean,
  title = 'Thinking…',
  orchestrator?: Orchestrator | null,
): void {
  const orch = orchestrator ?? globalOrchestrator;
  if (!orch || !threadId || !text) return;
  void orch
    .emitWorkLogItem({
      threadId,
      item: {
        id: itemId,
        type: 'reasoning',
        title,
        text,
        streaming,
        status: streaming ? 'running' : 'completed',
      },
    })
    .catch(() => {});
}
