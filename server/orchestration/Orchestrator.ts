import crypto from 'node:crypto';
import path from 'node:path';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  BudgetExceededError,
  checkSessionBudgetOrThrow,
  loadSessionUsageLedger,
} from '../costLedger';
import {
  ByokProviderAdapter,
  createByokAdaptersForAllProviders,
  type ProviderAdapterEvent,
  type ProviderAdapterSessionRuntime,
} from '../providers/ByokProviderAdapter';
import { ContextHandoffService, visibleDeltaRunOrdinals } from './ContextHandoffService';
import { DelegateLaunches } from './DelegateLaunches';
import {
  DispatchModeLimitError,
  runtimeModeCeilingRefusal,
  type RuntimeModeCeiling,
} from './DispatchModeLimit';
import {
  EffectOutbox,
  type OrchestrationEffect,
  type PendingOrchestrationEffect,
} from './EffectOutbox';
import {
  DEFAULT_EFFECT_LANE_OPTIONS,
  EffectWorker,
  type OrchestrationEffectLaneOptions,
} from './EffectWorker';
import { EventSink } from './EventSink';
import {
  ThreadLiveEventCoalescer,
  type ThreadLiveInput,
} from './ThreadLiveEventCoalescer';
import { ProjectionStore } from './ProjectionStore';
import { ProviderAdapterRegistry } from './ProviderAdapterRegistry';
import { ProviderSwitchService } from './ProviderSwitchService';
import { runOrchestrationMigrations } from './schema';
import { SqliteWorkerClient } from './SqliteWorkerClient';
import {
  THREAD_RESUME_MAX_REPLAY_EVENTS,
  buildBoundedThreadStreamSnapshot,
  decideThreadResume,
  isThreadReplayRawPayloadSafe,
  makeLiveTextDeltaBatchEncoder,
  threadReplayEncodedBytes,
} from './ThreadStream';
import {
  buildDelegateTaskPlan,
  type DelegateTaskToolArgs,
  type DelegateTaskToolResult,
} from './delegateTaskTool';
import {
  toSubagentStatus,
  type AppThread,
  type ChatAttachment,
  type CommandId,
  type DelegationContextAttachment,
  type DomainEvent,
  type MessageId,
  type ModelSelection,
  type NodeId,
  type OrchestrationCommand,
  type OrchestrationProviderFailure,
  type ProviderInstanceId,
  type ProviderSession,
  type ProviderThread,
  type ProviderTurnId,
  type Run,
  type RunAttempt,
  type RunId,
  type RuntimeMode,
  type RuntimeRequest,
  type RuntimeRequestId,
  type StoredEvent,
  type SubagentFamilyCounts,
  type SubagentRecord,
  type SubagentSource,
  type SubagentStatus,
  type SubagentThreadSummary,
  type ThreadEventStreamItem,
  type ThreadId,
  type ThreadLineage,
  type ThreadProjection,
  type ThreadStreamItem,
  type TurnItem,
} from './types';

function resolveModelLabel(modelSelection: ModelSelection): string {
  const raw = (modelSelection.model || '').trim();
  if (!raw) return 'Unknown Model';
  const stripped = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw;
  return stripped.length > 42 ? `${stripped.slice(0, 39)}...` : stripped;
}

function summarizeActionPreview(text: string | null | undefined): string | null {
  if (!text) return null;
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return null;
  return line.length > 140 ? `${line.slice(0, 137)}...` : line;
}

function summarizeWorkLogItem(item: TurnItem): string | null {
  switch (item.type) {
    case 'search':
      return summarizeActionPreview(`Searching "${item.query}" (${item.resultCount} results)`);
    case 'resource_read':
      return summarizeActionPreview(
        `Reading ${item.pageNumber ? `p.${item.pageNumber} · ` : ''}${item.title}`,
      );
    case 'file_edit':
    case 'draft_write':
      return summarizeActionPreview(
        `${item.type === 'draft_write' ? 'Drafting' : 'Editing'} ${item.sectionTitle || item.targetPath}`,
      );
    case 'tool_call':
      return summarizeActionPreview(
        `${item.callStatus === 'running' ? 'Running' : item.callStatus === 'failed' ? 'Failed' : 'Ran'} ${item.toolName}`,
      );
    case 'question_answer':
      return summarizeActionPreview(
        item.decision === 'pending' || item.status === 'pending'
          ? `Waiting: ${item.question}`
          : `Answered: ${item.question}`,
      );
    case 'reasoning':
      return summarizeActionPreview(item.title || 'Thinking...');
    default:
      return summarizeActionPreview(item.title);
  }
}

export type WorkLogItemInput =
  | {
      readonly id?: string;
      readonly type: 'reasoning';
      readonly title?: string;
      readonly status?: TurnItem['status'];
      readonly text: string;
      readonly streaming?: boolean;
      readonly runId?: RunId | null;
      readonly nodeId?: NodeId | null;
      readonly parentItemId?: string | null;
      readonly ordinal?: number;
    }
  | {
      readonly id?: string;
      readonly type: 'resource_read';
      readonly title: string;
      readonly status?: TurnItem['status'];
      readonly resourceKind: 'pdf_page' | 'vault_doc' | 'url' | 'file' | 'artifact';
      readonly uri?: string | null;
      readonly docId?: string | null;
      readonly pageNumber?: number | null;
      readonly snippet?: string | null;
      readonly wordCount?: number | null;
      readonly metadata?: Readonly<Record<string, unknown>>;
      readonly runId?: RunId | null;
      readonly nodeId?: NodeId | null;
      readonly parentItemId?: string | null;
      readonly ordinal?: number;
    }
  | {
      readonly id?: string;
      readonly type: 'search';
      readonly title?: string;
      readonly status?: TurnItem['status'];
      readonly engine: 'web' | 'academic' | 'vault' | 'hybrid';
      readonly query: string;
      readonly provider?: string | null;
      readonly resultCount: number;
      readonly sources: ReadonlyArray<{
        readonly title: string;
        readonly url: string;
        readonly domain?: string;
        readonly snippet?: string;
        readonly doi?: string;
        readonly evidenceId?: string;
        readonly year?: number;
      }>;
      readonly durationMs?: number | null;
      readonly runId?: RunId | null;
      readonly nodeId?: NodeId | null;
      readonly parentItemId?: string | null;
      readonly ordinal?: number;
    }
  | {
      readonly id?: string;
      readonly type: 'file_edit' | 'draft_write';
      readonly title?: string;
      readonly status?: TurnItem['status'];
      readonly targetPath: string;
      readonly sectionSlug?: string | null;
      readonly sectionTitle?: string | null;
      readonly diff?: string | null;
      readonly beforeSnippet?: string | null;
      readonly afterSnippet?: string | null;
      readonly wordCount?: number | null;
      readonly changeKind?: 'create' | 'update' | 'delete';
      readonly additions?: number;
      readonly deletions?: number;
      readonly runId?: RunId | null;
      readonly nodeId?: NodeId | null;
      readonly parentItemId?: string | null;
      readonly ordinal?: number;
    }
  | {
      readonly id?: string;
      readonly type: 'tool_call';
      readonly title?: string;
      readonly status?: TurnItem['status'];
      readonly toolName: string;
      readonly input?: Readonly<Record<string, unknown>>;
      readonly output?: unknown;
      readonly callStatus: 'running' | 'completed' | 'failed';
      readonly durationMs?: number | null;
      readonly error?: string | null;
      readonly runId?: RunId | null;
      readonly nodeId?: NodeId | null;
      readonly parentItemId?: string | null;
      readonly ordinal?: number;
    }
  | {
      readonly id?: string;
      readonly type: 'question_answer';
      readonly title?: string;
      readonly status?: TurnItem['status'];
      readonly requestId?: RuntimeRequestId | null;
      readonly kind?: 'approval' | 'clarification';
      readonly question: string;
      readonly askedBy: string;
      readonly answeredBy?: string | null;
      readonly answer?: string | null;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly decision?: 'approved' | 'rejected' | 'answered' | 'pending' | null;
      readonly runId?: RunId | null;
      readonly nodeId?: NodeId | null;
      readonly parentItemId?: string | null;
      readonly ordinal?: number;
    };

export interface RegisterSubagentThreadInput {
  readonly threadId: ThreadId;
  readonly councilId: string;
  readonly parentThreadId: ThreadId;
  readonly parentTitle?: string | null;
  readonly title: string;
  readonly role?: string | null;
  readonly wavePhase?: string | null;
  readonly source: SubagentSource;
  readonly modelSelection: ModelSelection;
  readonly modelLabel?: string | null;
  readonly prompt: string;
  readonly objective: string;
  readonly attachedContext?: ReadonlyArray<DelegationContextAttachment>;
  readonly interactive?: boolean;
  readonly budgetCapUsd?: number | null;
  readonly spawnedByNodeId?: NodeId | null;
  readonly initialStatus?: SubagentStatus;
  readonly runtimeMode?: RuntimeMode;
}

export interface SubagentFamilyResponse {
  readonly rootThreadId: ThreadId;
  readonly subagents: Array<SubagentThreadSummary>;
  readonly pendingRequests: Array<RuntimeRequest>;
  readonly summary: SubagentFamilyCounts;
}

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private ended = false;

  push(item: T): void {
    if (this.ended) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.buffer.push(item);
    }
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.buffer.length > 0) {
          return Promise.resolve({ value: this.buffer.shift()!, done: false });
        }
        if (this.ended) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

interface ActiveRunRuntime {
  readonly threadId: ThreadId;
  readonly councilId: string;
  readonly runId: RunId;
  readonly attemptId: string;
  readonly providerSessionId: string;
  readonly providerThread: ProviderThread;
  readonly runtime: ProviderAdapterSessionRuntime;
  readonly abortController: AbortController;
  providerTurnId?: ProviderTurnId;
  emittedTerminal: boolean;
}

export interface OrchestratorOptions {
  readonly dbPath?: string;
  readonly readerWorker?: boolean;
  readonly writerWorker?: boolean;
  readonly batchingEnabled?: boolean;
  readonly maxBatchEvents?: number;
  readonly maxBatchBytes?: number;
  readonly maxBatchHoldMs?: number;
  readonly coalesceWindowMs?: number;
  readonly handoffTokenCap?: number;
  readonly runtimeModeCeiling?: RuntimeModeCeiling;
  readonly lanes?: Partial<
    Record<'control' | 'turns' | 'titles' | 'housekeeping', Partial<OrchestrationEffectLaneOptions>>
  >;
  readonly maxRecoveryWindowByProviderKey?: Readonly<Record<string, number>>;
  readonly livenessPollIntervalMs?: number;
  readonly adapters?: ReadonlyArray<ByokProviderAdapter>;
  readonly startWorkers?: boolean;
}

export interface ThreadStreamSubscription {
  readonly unsubscribe: () => void;
}

function uid(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

export class Orchestrator {
  readonly db: SqliteWorkerClient;
  readonly projectionStore: ProjectionStore;
  readonly outbox: EffectOutbox;
  readonly eventSink: EventSink;
  readonly launches: DelegateLaunches;
  readonly adapterRegistry: ProviderAdapterRegistry;
  readonly providerSwitch: ProviderSwitchService;
  readonly handoffService: ContextHandoffService;
  readonly effectWorker: EffectWorker;

  private readonly coalesceWindowMs: number;
  private readonly runtimeModeCeiling?: RuntimeModeCeiling;
  private readonly viewedThreadCounts = new Map<ThreadId, number>();
  private readonly activeRunsByThread = new Map<ThreadId, ActiveRunRuntime>();
  private readonly activeSessionsByThread = new Map<
    ThreadId,
    { session: ProviderSession; runtime: ProviderAdapterSessionRuntime; providerThread: ProviderThread }
  >();
  private readonly threadLocks = new Map<ThreadId, Promise<void>>();
  private readonly externalAbortControllers = new Map<ThreadId, AbortController>();
  private readonly externalSteerQueues = new Map<ThreadId, string[]>();
  private readonly externalSteerHandlers = new Map<
    ThreadId,
    (text: string) => void | Promise<void>
  >();
  private readonly pendingRequestWaiters = new Map<
    RuntimeRequestId,
    {
      resolve: (res: {
        decision: 'approved' | 'rejected' | 'answered';
        response?: string;
        answeredBy?: string;
        attachments?: ReadonlyArray<ChatAttachment>;
      }) => void;
      reject: (err: Error) => void;
    }
  >();
  private readonly workItemSeqByThread = new Map<ThreadId, number>();
  private readonly startWorkersOnInit: boolean;
  private started = false;
  private closed = false;

  constructor(options?: OrchestratorOptions) {
    const dbPath =
      options?.dbPath ??
      process.env.COUNCIL_ORCHESTRATION_DB_PATH?.trim() ??
      path.resolve(process.cwd(), '.council-workspaces', 'orchestration.db');

    this.db = new SqliteWorkerClient({
      filename: dbPath,
      readerWorker: options?.readerWorker ?? true,
      writerWorker: options?.writerWorker ?? true,
      onMigrate: runOrchestrationMigrations,
    });

    this.projectionStore = new ProjectionStore(this.db);
    this.outbox = new EffectOutbox(this.db);
    this.eventSink = new EventSink({
      db: this.db,
      outbox: this.outbox,
      batchingEnabled: options?.batchingEnabled,
      maxBatchEvents: options?.maxBatchEvents,
      maxBatchBytes: options?.maxBatchBytes,
      maxBatchHoldMs: options?.maxBatchHoldMs,
      isViewed: (tid) => (this.viewedThreadCounts.get(tid) ?? 0) > 0,
    });

    this.launches = new DelegateLaunches({
      maxRecoveryWindowByProviderKey: options?.maxRecoveryWindowByProviderKey,
      resolveProviderKey: (instanceId) => instanceId,
    });

    this.adapterRegistry = new ProviderAdapterRegistry();
    const initialAdapters = options?.adapters ?? createByokAdaptersForAllProviders();
    for (const adapter of initialAdapters) {
      this.adapterRegistry.register(adapter);
    }

    this.providerSwitch = new ProviderSwitchService(this.adapterRegistry);
    this.handoffService = new ContextHandoffService({ tokenCap: options?.handoffTokenCap });
    this.coalesceWindowMs = options?.coalesceWindowMs ?? 50;
    this.runtimeModeCeiling = options?.runtimeModeCeiling;
    this.startWorkersOnInit = options?.startWorkers ?? true;

    this.effectWorker = new EffectWorker(
      this.outbox,
      {
        execute: (effect, ctx) => this.executeEffect(effect, ctx),
      },
      {
        launches: this.launches,
        livenessPollIntervalMs: options?.livenessPollIntervalMs,
        lanes: {
          control: { ...DEFAULT_EFFECT_LANE_OPTIONS.control, ...options?.lanes?.control },
          turns: { ...DEFAULT_EFFECT_LANE_OPTIONS.turns, ...options?.lanes?.turns },
          titles: { ...DEFAULT_EFFECT_LANE_OPTIONS.titles, ...options?.lanes?.titles },
          housekeeping: {
            ...DEFAULT_EFFECT_LANE_OPTIONS.housekeeping,
            ...options?.lanes?.housekeeping,
          },
        },
      },
    );
  }

  async init(): Promise<void> {
    if (this.started) return;
    await this.db.open();
    await this.outbox.reconcileAfterProcessLoss();
    if (this.startWorkersOnInit) {
      this.effectWorker.start();
    }
    this.started = true;
  }

  markThreadViewed(threadId: ThreadId, viewed: boolean): void {
    const current = this.viewedThreadCounts.get(threadId) ?? 0;
    if (viewed) {
      this.viewedThreadCounts.set(threadId, current + 1);
    } else if (current <= 1) {
      this.viewedThreadCounts.delete(threadId);
    } else {
      this.viewedThreadCounts.set(threadId, current - 1);
    }
  }

  private withThreadLock<T>(threadId: ThreadId, fn: () => Promise<T>): Promise<T> {
    const prev = this.threadLocks.get(threadId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.threadLocks.set(threadId, chained);
    return prev.then(fn).finally(() => {
      release();
      if (this.threadLocks.get(threadId) === chained) {
        this.threadLocks.delete(threadId);
      }
    });
  }

  private enforceRuntimeModeCeiling(
    events: ReadonlyArray<DomainEvent>,
    currentModeByThread: ReadonlyMap<ThreadId, RuntimeMode>,
  ): void {
    if (!this.runtimeModeCeiling) return;
    const refusal = runtimeModeCeilingRefusal(
      this.runtimeModeCeiling.maxRuntimeMode,
      events,
      currentModeByThread,
    );
    if (refusal) {
      throw new DispatchModeLimitError(
        `Runtime mode "${refusal.runtimeMode}" exceeds ceiling "${this.runtimeModeCeiling.maxRuntimeMode}" for thread "${refusal.threadId}".`,
        refusal,
      );
    }
  }

  async getThreadProjection(threadId: ThreadId): Promise<ThreadProjection | null> {
    return this.projectionStore.getThreadProjection(threadId, true);
  }

  async listThreads(options?: {
    readonly councilId?: string;
    readonly parentThreadId?: ThreadId;
    readonly includeArchived?: boolean;
    readonly limit?: number;
  }): Promise<Array<AppThread>> {
    return this.projectionStore.listThreads(options);
  }

  async getThreadFamily(threadId: ThreadId): Promise<{
    readonly root: AppThread | null;
    readonly children: Array<AppThread>;
    readonly subagents: Array<SubagentThreadSummary>;
    readonly pendingChildRequests: Array<RuntimeRequest>;
    readonly summary: SubagentFamilyCounts;
  }> {
    const root = await this.projectionStore.getThread(threadId, true);
    if (!root) {
      return {
        root: null,
        children: [],
        subagents: [],
        pendingChildRequests: [],
        summary: { total: 0, queued: 0, running: 0, waiting: 0, completed: 0, failed: 0, cancelled: 0 },
      };
    }
    const children = await this.projectionStore.getChildThreads(threadId, true);
    const enriched = await this.getSubagentFamily(threadId);
    return {
      root,
      children,
      subagents: enriched.subagents,
      pendingChildRequests: enriched.pendingRequests,
      summary: enriched.summary,
    };
  }

  private async resolveLineage(
    parentThreadId: ThreadId | null | undefined,
    source: SubagentSource,
    explicitParentTitle?: string | null,
    spawnedByNodeId?: NodeId | null,
    fallbackRootId?: ThreadId,
  ): Promise<ThreadLineage> {
    if (!parentThreadId) {
      return {
        parentThreadId: null,
        rootThreadId: fallbackRootId ?? 'root',
        depth: 0,
        source,
        spawnedByNodeId: spawnedByNodeId ?? null,
        parentTitle: null,
      };
    }
    const parent = await this.projectionStore.getThread(parentThreadId, true);
    const parentDepth = parent?.lineage?.depth ?? (parent?.parentThreadId ? 1 : 0);
    const rootThreadId = parent?.lineage?.rootThreadId ?? parent?.parentThreadId ?? parentThreadId;
    return {
      parentThreadId,
      rootThreadId,
      depth: parentDepth + 1,
      source,
      spawnedByNodeId: spawnedByNodeId ?? null,
      parentTitle: explicitParentTitle ?? parent?.title ?? null,
    };
  }

  private buildSubagentRecordFromThread(
    thread: AppThread,
    overrides?: Partial<SubagentRecord>,
  ): SubagentRecord {
    const now = overrides?.updatedAt ?? new Date().toISOString();
    const provider =
      thread.modelSelection.provider ?? getProviderFromModelId(thread.modelSelection.model);
    return {
      id: `sa-${thread.id}`,
      threadId: thread.parentThreadId ?? thread.id,
      childThreadId: thread.id,
      parentRunId: null,
      nativeTaskId: thread.id,
      label: thread.title,
      model: thread.modelSelection.model,
      modelLabel: thread.modelLabel ?? resolveModelLabel(thread.modelSelection),
      provider,
      role: thread.role ?? null,
      wavePhase: thread.wavePhase ?? null,
      lineage: thread.lineage ?? {
        parentThreadId: thread.parentThreadId,
        rootThreadId: thread.parentThreadId ?? thread.id,
        depth: thread.parentThreadId ? 1 : 0,
        source: 'manual',
      },
      status: toSubagentStatus(overrides?.status ?? thread.status),
      result: overrides?.result ?? null,
      currentActionPreview:
        overrides?.currentActionPreview !== undefined
          ? overrides.currentActionPreview
          : (thread.currentActionPreview ?? null),
      interactive: thread.interactive ?? true,
      pendingRequestId: overrides?.pendingRequestId ?? null,
      pendingRequestKind: overrides?.pendingRequestKind ?? null,
      pendingRequestPrompt: overrides?.pendingRequestPrompt ?? null,
      startedAt: overrides?.startedAt ?? thread.startedAt ?? thread.createdAt,
      completedAt:
        overrides?.completedAt !== undefined ? overrides.completedAt : (thread.completedAt ?? null),
      updatedAt: now,
    };
  }

  async ensureRootThread(input: {
    readonly threadId: ThreadId;
    readonly councilId: string;
    readonly title: string;
    readonly modelSelection: ModelSelection;
    readonly budgetCapUsd?: number | null;
  }): Promise<AppThread> {
    return this.withThreadLock(input.threadId, async () => {
      const existing = await this.projectionStore.getThread(input.threadId, true);
      if (existing) return existing;
      const now = new Date().toISOString();
      const thread: AppThread = {
        id: input.threadId,
        councilId: input.councilId,
        title: input.title,
        status: 'idle',
        parentThreadId: null,
        delegated: false,
        role: 'coordinator',
        brief: null,
        lineage: {
          parentThreadId: null,
          rootThreadId: input.threadId,
          depth: 0,
          source: 'manual',
        },
        wavePhase: null,
        modelLabel: resolveModelLabel(input.modelSelection),
        startedAt: null,
        completedAt: null,
        currentActionPreview: null,
        interactive: true,
        modelSelection: input.modelSelection,
        runtimeMode: 'read_only',
        interactionMode: 'default',
        worktreePath: null,
        activeProviderThreadId: null,
        activeRunId: null,
        lastRunOrdinal: 0,
        forkedFrom: null,
        historyOrigin: 'native',
        budgetCapUsd: input.budgetCapUsd ?? null,
        createdAt: now,
        updatedAt: now,
      };
      await this.eventSink.write({
        events: [{ type: 'thread.created', threadId: thread.id, occurredAt: now, payload: thread }],
      });
      return thread;
    });
  }

  registerExternalAbortController(threadId: ThreadId, controller: AbortController): void {
    this.externalAbortControllers.set(threadId, controller);
  }

  unregisterExternalAbortController(threadId: ThreadId): void {
    this.externalAbortControllers.delete(threadId);
    this.externalSteerHandlers.delete(threadId);
    this.externalSteerQueues.delete(threadId);
  }

  registerExternalSteerHandler(
    threadId: ThreadId,
    handler: (text: string) => void | Promise<void>,
  ): void {
    this.externalSteerHandlers.set(threadId, handler);
  }

  drainExternalSteers(threadId: ThreadId): string[] {
    const queue = this.externalSteerQueues.get(threadId);
    if (!queue || queue.length === 0) return [];
    return queue.splice(0);
  }

  private async nextWorkItemOrdinal(threadId: ThreadId): Promise<number> {
    let current = this.workItemSeqByThread.get(threadId);
    if (current === undefined) {
      const projection = await this.projectionStore.getThreadProjection(threadId, true);
      const maxOrd = (projection?.turnItems ?? []).reduce(
        (m, it) => Math.max(m, Number(it.ordinal ?? 0)),
        0,
      );
      current = Math.max(10, maxOrd);
    }
    const next = current + 1;
    this.workItemSeqByThread.set(threadId, next);
    return next;
  }

  /**
   * Registers (or refreshes) a live child thread for Deep Research, Fast Research, STORM waves,
   * or manual subagents, always seeding `parent_delegation` as item #0 on the child stream.
   */
  async registerSubagentThread(input: RegisterSubagentThreadInput): Promise<AppThread> {
    return this.withThreadLock(input.threadId, async () => {
      const existing = await this.projectionStore.getThread(input.threadId, true);
      const now = new Date().toISOString();
      const lineage = await this.resolveLineage(
        input.parentThreadId,
        input.source,
        input.parentTitle,
        input.spawnedByNodeId,
      );
      const modelLabel = input.modelLabel ?? resolveModelLabel(input.modelSelection);
      const initialStatus: SubagentStatus = input.initialStatus ?? 'queued';
      const threadStatus =
        initialStatus === 'queued'
          ? 'starting'
          : initialStatus === 'cancelled'
            ? 'cancelled'
            : initialStatus;

      const thread: AppThread = {
        id: input.threadId,
        councilId: input.councilId,
        title: input.title,
        status: threadStatus,
        parentThreadId: input.parentThreadId,
        delegated: true,
        role: input.role ?? existing?.role ?? 'researcher',
        brief: input.prompt,
        lineage,
        wavePhase: input.wavePhase ?? existing?.wavePhase ?? null,
        modelLabel,
        startedAt: existing?.startedAt ?? now,
        completedAt:
          initialStatus === 'completed' || initialStatus === 'failed' || initialStatus === 'cancelled'
            ? now
            : null,
        currentActionPreview:
          summarizeActionPreview(
            initialStatus === 'running' ? `Starting ${input.wavePhase || input.role || 'task'}...` : 'Queued',
          ),
        interactive: input.interactive ?? existing?.interactive ?? true,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode ?? existing?.runtimeMode ?? 'read_only',
        interactionMode: existing?.interactionMode ?? 'default',
        worktreePath: null,
        activeProviderThreadId: existing?.activeProviderThreadId ?? null,
        activeRunId: existing?.activeRunId ?? null,
        lastRunOrdinal: existing?.lastRunOrdinal ?? 0,
        forkedFrom: existing?.forkedFrom ?? null,
        historyOrigin: 'native',
        budgetCapUsd: input.budgetCapUsd ?? existing?.budgetCapUsd ?? null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      const events: DomainEvent[] = [
        {
          type: existing ? 'thread.updated' : 'thread.created',
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        },
        {
          type: 'subagent.updated',
          threadId: input.parentThreadId,
          occurredAt: now,
          payload: this.buildSubagentRecordFromThread(thread, {
            status: initialStatus,
            startedAt: thread.startedAt ?? now,
            completedAt: thread.completedAt ?? null,
            updatedAt: now,
          }),
        },
      ];

      if (!existing) {
        this.workItemSeqByThread.set(thread.id, 10);
        const delegationItem: TurnItem = {
          id: `item-delegation-${thread.id}`,
          threadId: thread.id,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: 'completed',
          title: `Delegated by ${lineage.parentTitle || 'Parent Coordinator'}`,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: 'parent_delegation',
          prompt: input.prompt,
          objective: input.objective,
          attachedContext: input.attachedContext ?? [],
          parentThreadId: input.parentThreadId,
          parentTitle: lineage.parentTitle ?? null,
          wavePhase: thread.wavePhase ?? null,
          role: thread.role ?? null,
          modelLabel,
        };
        events.push({
          type: 'turn-item.updated',
          threadId: thread.id,
          occurredAt: now,
          payload: delegationItem,
        });
      }

      this.enforceRuntimeModeCeiling(events, new Map());
      await this.eventSink.write({ events });
      return thread;
    });
  }

  async emitWorkLogItem(input: {
    readonly threadId: ThreadId;
    readonly item: WorkLogItemInput;
    readonly updateActionPreview?: boolean;
  }): Promise<TurnItem | null> {
    const thread = await this.projectionStore.getThread(input.threadId, true);
    if (!thread) return null;
    const now = new Date().toISOString();
    const itemId = input.item.id ?? uid('wl');
    const ordinal = input.item.ordinal ?? (await this.nextWorkItemOrdinal(input.threadId));
    const status = input.item.status ?? (input.item.type === 'tool_call' ? (input.item.callStatus === 'running' ? 'running' : input.item.callStatus === 'failed' ? 'failed' : 'completed') : input.item.type === 'reasoning' && input.item.streaming ? 'running' : input.item.type === 'question_answer' && input.item.decision === 'pending' ? 'pending' : 'completed');

    const base = {
      id: itemId,
      threadId: thread.id,
      runId: input.item.runId ?? thread.activeRunId ?? null,
      nodeId: input.item.nodeId ?? null,
      providerThreadId: thread.activeProviderThreadId ?? null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: input.item.parentItemId ?? null,
      ordinal,
      status,
      startedAt: now,
      completedAt: status === 'running' || status === 'pending' ? null : now,
      updatedAt: now,
    };

    let turnItem: TurnItem;
    switch (input.item.type) {
      case 'reasoning':
        turnItem = {
          ...base,
          type: 'reasoning',
          title: input.item.title ?? 'Thinking',
          text: input.item.text,
          streaming: Boolean(input.item.streaming),
        };
        break;
      case 'resource_read':
        turnItem = {
          ...base,
          type: 'resource_read',
          title: input.item.title,
          resourceKind: input.item.resourceKind,
          uri: input.item.uri ?? null,
          docId: input.item.docId ?? null,
          pageNumber: input.item.pageNumber ?? null,
          snippet: input.item.snippet ?? null,
          wordCount: input.item.wordCount ?? null,
          metadata: input.item.metadata,
        };
        break;
      case 'search':
        turnItem = {
          ...base,
          type: 'search',
          title: input.item.title ?? `Search: ${input.item.query.slice(0, 64)}`,
          engine: input.item.engine,
          query: input.item.query,
          provider: input.item.provider ?? null,
          resultCount: input.item.resultCount,
          sources: input.item.sources,
          durationMs: input.item.durationMs ?? null,
        };
        break;
      case 'file_edit':
      case 'draft_write':
        turnItem = {
          ...base,
          type: input.item.type,
          title:
            input.item.title ??
            `${input.item.type === 'draft_write' ? 'Draft' : 'Edit'}: ${input.item.sectionTitle || input.item.targetPath}`,
          targetPath: input.item.targetPath,
          sectionSlug: input.item.sectionSlug ?? null,
          sectionTitle: input.item.sectionTitle ?? null,
          diff: input.item.diff ?? null,
          beforeSnippet: input.item.beforeSnippet ?? null,
          afterSnippet: input.item.afterSnippet ?? null,
          wordCount: input.item.wordCount ?? null,
          changeKind: input.item.changeKind,
          additions: input.item.additions,
          deletions: input.item.deletions,
        };
        break;
      case 'tool_call':
        turnItem = {
          ...base,
          type: 'tool_call',
          title: input.item.title ?? input.item.toolName,
          toolName: input.item.toolName,
          input: input.item.input,
          output: input.item.output,
          callStatus: input.item.callStatus,
          durationMs: input.item.durationMs ?? null,
          error: input.item.error ?? null,
        };
        break;
      case 'question_answer':
        turnItem = {
          ...base,
          type: 'question_answer',
          title: input.item.title ?? input.item.question.slice(0, 72),
          requestId: input.item.requestId ?? null,
          kind: input.item.kind ?? 'clarification',
          question: input.item.question,
          askedBy: input.item.askedBy,
          answeredBy: input.item.answeredBy ?? null,
          answer: input.item.answer ?? null,
          attachments: input.item.attachments ?? [],
          decision: input.item.decision ?? 'pending',
        };
        break;
    }

    const events: DomainEvent[] = [
      { type: 'turn-item.updated', threadId: thread.id, runId: base.runId, occurredAt: now, payload: turnItem },
    ];

    if (input.updateActionPreview !== false) {
      const preview = summarizeWorkLogItem(turnItem);
      if (preview && preview !== thread.currentActionPreview) {
        const updatedThread: AppThread = {
          ...thread,
          currentActionPreview: preview,
          updatedAt: now,
        };
        events.push({ type: 'thread.updated', threadId: thread.id, occurredAt: now, payload: updatedThread });
        if (thread.parentThreadId) {
          events.push({
            type: 'subagent.updated',
            threadId: thread.parentThreadId,
            occurredAt: now,
            payload: this.buildSubagentRecordFromThread(updatedThread, {
              currentActionPreview: preview,
              updatedAt: now,
            }),
          });
        }
      }
    }

    await this.eventSink.write({ events });
    return turnItem;
  }

  async updateSubagentProgress(input: {
    readonly threadId: ThreadId;
    readonly status?: SubagentStatus;
    readonly currentActionPreview?: string | null;
    readonly result?: string | null;
  }): Promise<void> {
    const thread = await this.projectionStore.getThread(input.threadId, true);
    if (!thread) return;
    const now = new Date().toISOString();
    const preview =
      input.currentActionPreview !== undefined
        ? summarizeActionPreview(input.currentActionPreview)
        : thread.currentActionPreview ?? null;
    const nextThreadStatus =
      input.status === undefined
        ? thread.status
        : input.status === 'queued'
          ? 'starting'
          : input.status;
    const isTerminal =
      input.status === 'completed' || input.status === 'failed' || input.status === 'cancelled';

    const updated: AppThread = {
      ...thread,
      status: nextThreadStatus,
      currentActionPreview: preview,
      startedAt: thread.startedAt ?? now,
      completedAt: isTerminal ? now : thread.completedAt ?? null,
      updatedAt: now,
    };

    const events: DomainEvent[] = [
      { type: 'thread.updated', threadId: thread.id, occurredAt: now, payload: updated },
    ];
    if (thread.parentThreadId) {
      events.push({
        type: 'subagent.updated',
        threadId: thread.parentThreadId,
        occurredAt: now,
        payload: this.buildSubagentRecordFromThread(updated, {
          status: input.status ?? toSubagentStatus(updated.status),
          currentActionPreview: preview,
          result: input.result ?? null,
          completedAt: isTerminal ? now : null,
          updatedAt: now,
        }),
      });
    }
    await this.eventSink.write({ events });
  }

  async completeSubagentThread(input: {
    readonly threadId: ThreadId;
    readonly status: 'completed' | 'failed' | 'cancelled';
    readonly result?: string | null;
    readonly currentActionPreview?: string | null;
  }): Promise<void> {
    await this.updateSubagentProgress({
      threadId: input.threadId,
      status: input.status,
      result: input.result ?? null,
      currentActionPreview:
        input.currentActionPreview !== undefined
          ? input.currentActionPreview
          : input.status === 'completed'
            ? 'Completed'
            : input.status === 'cancelled'
              ? 'Cancelled'
              : 'Failed',
    });
    await this.cancelPendingRequestsForThread(input.threadId, `Subagent ${input.status}`);
  }

  /**
   * Raises an approval or clarification request from a subagent and bubbles it up
   * the `parentThreadId` lineage chain so the parent thread stream never misses a blocked child.
   */
  async requestChildInput(input: {
    readonly threadId: ThreadId;
    readonly kind: 'approval' | 'user_input';
    readonly prompt: string;
    readonly options?: ReadonlyArray<string>;
    readonly askedBy?: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
    readonly requestId?: RuntimeRequestId;
    readonly waitForResponse?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly request: RuntimeRequest;
    readonly resolution?: {
      readonly decision: 'approved' | 'rejected' | 'answered';
      readonly response?: string;
      readonly answeredBy?: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
    };
  }> {
    const child = await this.projectionStore.getThread(input.threadId, true);
    if (!child) {
      throw new Error(`Thread "${input.threadId}" not found.`);
    }
    const now = new Date().toISOString();
    const requestId: RuntimeRequestId = input.requestId ?? uid('rreq');
    const askedBy = input.askedBy ?? child.title;
    const preview = summarizeActionPreview(
      `Waiting for ${input.kind === 'approval' ? 'approval' : 'input'}: ${input.prompt}`,
    );

    const childReq: RuntimeRequest = {
      id: requestId,
      threadId: child.id,
      providerSessionId: this.activeSessionsByThread.get(child.id)?.session.id ?? `ext:${child.id}`,
      providerTurnId: this.activeRunsByThread.get(child.id)?.providerTurnId ?? null,
      kind: input.kind,
      prompt: input.prompt,
      status: 'pending',
      decision: null,
      response: null,
      sourceThreadId: child.id,
      sourceThreadTitle: child.title,
      sourceWavePhase: child.wavePhase ?? null,
      bubbledFromChild: false,
      options: input.options,
      askedBy,
      metadata: input.metadata,
      createdAt: now,
      updatedAt: now,
    };

    const waitingChild: AppThread = {
      ...child,
      status: 'waiting',
      currentActionPreview: preview,
      updatedAt: now,
    };

    const events: DomainEvent[] = [
      { type: 'runtime-request.updated', threadId: child.id, occurredAt: now, payload: childReq },
      { type: 'thread.updated', threadId: child.id, occurredAt: now, payload: waitingChild },
    ];

    const qaOrdinal = await this.nextWorkItemOrdinal(child.id);
    const qaItem: TurnItem = {
      id: `item-qa-${requestId}`,
      threadId: child.id,
      runId: child.activeRunId ?? null,
      nodeId: null,
      providerThreadId: child.activeProviderThreadId ?? null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: qaOrdinal,
      status: 'pending',
      title: input.prompt.slice(0, 72),
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: 'question_answer',
      requestId,
      kind: input.kind === 'approval' ? 'approval' : 'clarification',
      question: input.prompt,
      askedBy,
      answeredBy: null,
      answer: null,
      attachments: [],
      decision: 'pending',
    };
    events.push({ type: 'turn-item.updated', threadId: child.id, occurredAt: now, payload: qaItem });

    // Walk up lineage and bubble to parent + root parent streams.
    const seen = new Set<ThreadId>([child.id]);
    let cursorParentId = child.parentThreadId;
    let firstParent = true;
    while (cursorParentId && !seen.has(cursorParentId)) {
      seen.add(cursorParentId);
      const ancestor = await this.projectionStore.getThread(cursorParentId, true);
      if (!ancestor) break;
      const bubbledReq: RuntimeRequest = {
        ...childReq,
        threadId: ancestor.id,
        bubbledFromChild: true,
      };
      events.push({
        type: 'runtime-request.updated',
        threadId: ancestor.id,
        occurredAt: now,
        payload: bubbledReq,
      });
      if (firstParent) {
        events.push({
          type: 'subagent.updated',
          threadId: ancestor.id,
          occurredAt: now,
          payload: this.buildSubagentRecordFromThread(waitingChild, {
            status: 'waiting',
            currentActionPreview: preview,
            pendingRequestId: requestId,
            pendingRequestKind: input.kind,
            pendingRequestPrompt: input.prompt,
            updatedAt: now,
          }),
        });
        firstParent = false;
      }
      cursorParentId = ancestor.parentThreadId;
    }

    await this.eventSink.write({ events });

    if (!input.waitForResponse) {
      return { request: childReq };
    }

    const resolution = await new Promise<{
      decision: 'approved' | 'rejected' | 'answered';
      response?: string;
      answeredBy?: string;
      attachments?: ReadonlyArray<ChatAttachment>;
    }>((resolve, reject) => {
      const onAbort = () => {
        this.pendingRequestWaiters.delete(requestId);
        reject(new Error('Request aborted'));
      };
      if (input.signal?.aborted) {
        onAbort();
        return;
      }
      input.signal?.addEventListener('abort', onAbort, { once: true });
      this.pendingRequestWaiters.set(requestId, {
        resolve: (val) => {
          input.signal?.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          input.signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });
    });

    return { request: childReq, resolution };
  }

  private async cancelPendingRequestsForThread(threadId: ThreadId, reason: string): Promise<void> {
    const allPending = await this.projectionStore.getPendingRuntimeRequests(threadId, true);
    const pending = allPending.filter((r) => r.status === 'pending' && !r.bubbledFromChild);
    if (pending.length === 0) return;

    const thread = await this.projectionStore.getThread(threadId, true);
    if (!thread) return;

    const now = new Date().toISOString();
    const events: DomainEvent[] = [];
    for (const req of pending) {
      events.push({
        type: 'runtime-request.updated',
        threadId,
        occurredAt: now,
        payload: { ...req, status: 'cancelled', decision: 'cancelled', response: reason, updatedAt: now },
      });
      // Resolve bubbled copies on ancestors.
      const seen = new Set<ThreadId>([threadId]);
      let ancId = thread.parentThreadId;
      while (ancId && !seen.has(ancId)) {
        seen.add(ancId);
        const anc = await this.projectionStore.getThread(ancId, true);
        if (!anc) break;
        events.push({
          type: 'runtime-request.updated',
          threadId: anc.id,
          occurredAt: now,
          payload: {
            ...req,
            threadId: anc.id,
            bubbledFromChild: true,
            status: 'cancelled',
            decision: 'cancelled',
            response: reason,
            updatedAt: now,
          },
        });
        ancId = anc.parentThreadId;
      }
      const waiter = this.pendingRequestWaiters.get(req.id);
      if (waiter) {
        this.pendingRequestWaiters.delete(req.id);
        waiter.reject(new Error(reason));
      }
    }
    if (events.length > 0) {
      await this.eventSink.write({ events });
    }
  }

  async getSubagentFamily(rootThreadId: ThreadId): Promise<SubagentFamilyResponse> {
    const bulk = await this.projectionStore.getSubagentFamilyData(rootThreadId, {
      fromWriter: false,
    });
    if (!bulk) {
      return {
        rootThreadId,
        subagents: [],
        pendingRequests: [],
        summary: { total: 0, queued: 0, running: 0, waiting: 0, completed: 0, failed: 0, cancelled: 0 },
      };
    }

    const {
      root,
      descendants,
      childCountByThread,
      rootPendingRequests: pendingRequests,
      directPendingByThread,
      workCountByThread,
      turnTokensByThread,
    } = bulk;

    const pendingBySource = new Map<ThreadId, RuntimeRequest>();
    for (const req of pendingRequests) {
      const src = req.sourceThreadId ?? req.threadId;
      if (!pendingBySource.has(src)) pendingBySource.set(src, req);
    }

    const counts: {
      total: number;
      queued: number;
      running: number;
      waiting: number;
      completed: number;
      failed: number;
      cancelled: number;
      totalTokens: number;
      totalCostUsd: number;
    } = {
      total: 0,
      queued: 0,
      running: 0,
      waiting: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      totalTokens: 0,
      totalCostUsd: 0,
    };

    const usageByAgent = new Map<string, { inputTokens: number; outputTokens: number; costUsd: number }>();
    try {
      const ledger = loadSessionUsageLedger(root.councilId);
      for (const [agentKey, bucket] of Object.entries(ledger.totals.byAgent ?? {})) {
        const key = agentKey.trim();
        if (!key) continue;
        usageByAgent.set(key, {
          inputTokens: Number(bucket.promptTokens) || 0,
          outputTokens: Number(bucket.completionTokens) || 0,
          costUsd: Number(bucket.costUsd) || 0,
        });
      }
    } catch {
      // Usage ledger may be unavailable in isolated unit tests.
    }

    const subagents: SubagentThreadSummary[] = [];
    for (const child of descendants) {
      const workCount = workCountByThread.get(child.id) ?? 0;
      const directPending =
        directPendingByThread.get(child.id) ?? pendingBySource.get(child.id) ?? null;
      const effectiveStatus = directPending ? 'waiting' : toSubagentStatus(child.status);
      counts.total += 1;
      counts[effectiveStatus] += 1;

      const ledgerUsage = usageByAgent.get(child.id) ?? usageByAgent.get(child.title);
      const turnTokens = turnTokensByThread.get(child.id);
      const turnPromptTokens = turnTokens?.promptTokens ?? 0;
      const turnCompletionTokens = turnTokens?.completionTokens ?? 0;
      const inputTokens = Math.max(ledgerUsage?.inputTokens ?? 0, turnPromptTokens);
      const outputTokens = Math.max(ledgerUsage?.outputTokens ?? 0, turnCompletionTokens);
      const costUsd = Number((ledgerUsage?.costUsd ?? 0).toFixed(6));
      counts.totalTokens += inputTokens + outputTokens;
      counts.totalCostUsd = Number((counts.totalCostUsd + costUsd).toFixed(6));

      const lineage: ThreadLineage = child.lineage ?? {
        parentThreadId: child.parentThreadId,
        rootThreadId,
        depth: child.parentThreadId === rootThreadId ? 1 : 2,
        source: 'manual',
      };
      const provider =
        child.modelSelection.provider ?? getProviderFromModelId(child.modelSelection.model);

      subagents.push({
        id: `sa-${child.id}`,
        threadId: child.id,
        title: child.title,
        role: child.role ?? null,
        wavePhase: child.wavePhase ?? null,
        lineage,
        model: child.modelSelection.model,
        modelLabel: child.modelLabel ?? resolveModelLabel(child.modelSelection),
        provider,
        status: effectiveStatus,
        startedAt: child.startedAt ?? child.createdAt,
        completedAt: child.completedAt ?? null,
        updatedAt: child.updatedAt,
        currentActionPreview:
          directPending
            ? summarizeActionPreview(
                `Waiting for ${directPending.kind === 'approval' ? 'approval' : 'input'}: ${directPending.prompt}`,
              )
            : (child.currentActionPreview ?? null),
        interactive: child.interactive ?? true,
        childCount: childCountByThread.get(child.id) ?? 0,
        workCount,
        pendingRequestId: directPending?.id ?? null,
        pendingRequestKind: directPending?.kind ?? null,
        pendingRequestPrompt: directPending?.prompt ?? null,
        inputTokens,
        outputTokens,
        costUsd,
      });
    }

    return {
      rootThreadId,
      subagents,
      pendingRequests,
      summary: counts,
    };
  }

  /**
   * Retries a subagent thread using its original `parent_delegation` prompt (or an explicit
   * prompt override), optionally escalating/switching to a new `modelSelection` first.
   */
  async retrySubagentThread(input: {
    readonly threadId: ThreadId;
    readonly modelSelection?: ModelSelection;
    readonly promptOverride?: string;
    readonly commandId?: CommandId;
  }): Promise<{
    readonly committed: boolean;
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly modelSwitched: boolean;
  }> {
    const proj = await this.projectionStore.getThreadProjection(input.threadId, true);
    if (!proj) {
      throw new Error(`Thread "${input.threadId}" not found.`);
    }
    const thread = proj.thread;
    if (thread.interactive === false) {
      throw new DispatchModeLimitError(
        `Thread "${thread.id}" is read-only (interactive: false) and cannot be retried.`,
        { threadId: thread.id, runtimeMode: thread.runtimeMode, refused: 'turn' },
      );
    }
    checkSessionBudgetOrThrow(thread.councilId, thread.budgetCapUsd ?? undefined);

    let modelSwitched = false;
    if (
      input.modelSelection &&
      (input.modelSelection.model !== thread.modelSelection.model ||
        input.modelSelection.instanceId !== thread.modelSelection.instanceId)
    ) {
      await this.dispatch({
        type: 'thread.model.switch',
        commandId: uid('cmd-retry-model'),
        threadId: thread.id,
        modelSelection: input.modelSelection,
      });
      modelSwitched = true;
    }

    const delegationItem = proj.turnItems.find((it) => it.type === 'parent_delegation');
    const retryText =
      input.promptOverride?.trim() ||
      (delegationItem && delegationItem.type === 'parent_delegation'
        ? `Retry delegated objective: ${delegationItem.objective}\n\n${delegationItem.prompt}`
        : thread.brief?.trim() || `Retry task: ${thread.title}`);

    const commandId = input.commandId ?? uid('cmd-retry');
    const messageId = uid('msg');
    await this.dispatch({
      type: 'thread.steer',
      commandId,
      threadId: thread.id,
      messageId,
      text: retryText,
      modelSelection: input.modelSelection,
    });

    return {
      committed: true,
      threadId: thread.id,
      commandId,
      messageId,
      modelSwitched,
    };
  }

  async getCouncilSubagents(councilId: string): Promise<SubagentFamilyResponse> {
    const rootId = `root:${councilId}`;
    const explicitRoot = await this.projectionStore.getThread(rootId, true);
    if (explicitRoot) {
      return this.getSubagentFamily(rootId);
    }
    const threads = await this.projectionStore.listThreads({ councilId, limit: 100 });
    const firstRoot = threads.find((t) => !t.parentThreadId);
    if (!firstRoot) {
      return {
        rootThreadId: rootId,
        subagents: [],
        pendingRequests: [],
        summary: { total: 0, queued: 0, running: 0, waiting: 0, completed: 0, failed: 0, cancelled: 0 },
      };
    }
    return this.getSubagentFamily(firstRoot.id);
  }

  getStats() {
    return {
      workers: this.db.isUsingDedicatedWorkers(),
      effectWorker: this.effectWorker.getStats(),
      eventSink: this.eventSink.getStats(),
      launches: this.launches.getSnapshot(),
      activeRuns: this.activeRunsByThread.size,
      activeSessions: this.activeSessionsByThread.size,
    };
  }

  async dispatch(command: OrchestrationCommand): Promise<{
    readonly committed: boolean;
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly storedEvents: ReadonlyArray<StoredEvent>;
  }> {
    switch (command.type) {
      case 'thread.create':
        return this.handleCreateThread(command);
      case 'message.dispatch':
        return this.handleDispatchMessage(command);
      case 'thread.interrupt':
        return this.handleInterruptThread(command);
      case 'thread.force-stop':
        return this.handleInterruptThread({
          ...command,
          type: 'thread.interrupt',
          cascadeChildren: true,
        });
      case 'thread.steer':
        return this.handleSteerThread(command);
      case 'runtime-request.respond':
        return this.handleRespondRuntimeRequest(command);
      case 'thread.model.switch':
        return this.handleSwitchModel(command);
      case 'thread.metadata.update':
        return this.handleMetadataUpdate(command);
      case 'thread.fork':
        return this.handleForkThread(command);
      case 'thread.rollback':
        return this.handleRollbackThread(command);
    }
  }

  private async handleCreateThread(command: Extract<OrchestrationCommand, { type: 'thread.create' }>) {
    return this.withThreadLock(command.threadId, async () => {
      const now = new Date().toISOString();
      const lineage =
        command.lineage ??
        (await this.resolveLineage(
          command.parentThreadId ?? null,
          command.delegated ? 'delegate_task' : 'manual',
          null,
          null,
          command.threadId,
        ));
      const thread: AppThread = {
        id: command.threadId,
        councilId: command.councilId,
        title: command.title,
        status: 'idle',
        parentThreadId: command.parentThreadId ?? null,
        delegated: Boolean(command.delegated),
        role: command.role ?? null,
        brief: command.brief ?? null,
        lineage,
        wavePhase: command.wavePhase ?? null,
        modelLabel: command.modelLabel ?? resolveModelLabel(command.modelSelection),
        startedAt: null,
        completedAt: null,
        currentActionPreview: null,
        interactive: command.interactive ?? true,
        modelSelection: command.modelSelection,
        runtimeMode: command.runtimeMode ?? 'read_only',
        interactionMode: command.interactionMode ?? 'default',
        worktreePath: null, // Read-only research tasks carry zero Git worktree overhead.
        activeProviderThreadId: null,
        activeRunId: null,
        lastRunOrdinal: 0,
        forkedFrom: null,
        historyOrigin: 'native',
        budgetCapUsd: command.budgetCapUsd ?? null,
        createdAt: now,
        updatedAt: now,
      };
      const events: DomainEvent[] = [
        { type: 'thread.created', threadId: thread.id, occurredAt: now, payload: thread },
      ];
      this.enforceRuntimeModeCeiling(events, new Map());
      const res = await this.eventSink.commitCommand({
        commandId: command.commandId,
        threadId: thread.id,
        commandType: command.type,
        acceptedAt: now,
        events,
        effects: [],
      });
      return {
        committed: res.committed,
        threadId: thread.id,
        commandId: command.commandId,
        storedEvents: res.storedEvents,
      };
    });
  }

  private async handleDispatchMessage(
    command: Extract<OrchestrationCommand, { type: 'message.dispatch' }>,
  ) {
    return this.withThreadLock(command.threadId, async () => {
      const thread = await this.projectionStore.getThread(command.threadId, true);
      if (!thread) {
        await this.eventSink.commitRejectedCommand({
          commandId: command.commandId,
          threadId: command.threadId,
          commandType: command.type,
          rejectedAt: new Date().toISOString(),
          error: `Thread "${command.threadId}" not found.`,
        });
        throw new Error(`Thread "${command.threadId}" not found.`);
      }

      // Gate every turn dispatch through costLedger hard USD circuit breaker.
      try {
        checkSessionBudgetOrThrow(thread.councilId, thread.budgetCapUsd ?? undefined);
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          await this.cancelCouncilRemainingWork(thread.councilId, err.message);
        }
        throw err;
      }

      const now = new Date().toISOString();
      const nextOrdinal = thread.lastRunOrdinal + 1;
      const runId: RunId = uid('run');
      const attemptId = uid('att');
      const rootNodeId: NodeId = uid('node');
      const modelSelection = command.modelSelection ?? thread.modelSelection;

      const msgEvent: DomainEvent = {
        type: 'message.updated',
        threadId: thread.id,
        runId,
        occurredAt: now,
        payload: {
          id: command.messageId,
          threadId: thread.id,
          runId,
          role: 'user',
          text: command.text,
          streaming: false,
          attachments: command.attachments ?? [],
          createdBy: command.createdBy ?? 'user',
          creationSource: command.creationSource ?? (thread.delegated ? 'delegation' : 'api'),
          ...(command.usageLimitContinuationOfRunId ? { usageLimitResume: true } : {}),
          createdAt: now,
          updatedAt: now,
        },
      };

      const run: Run = {
        id: runId,
        threadId: thread.id,
        ordinal: nextOrdinal,
        status: 'queued',
        messageId: command.messageId,
        modelSelection,
        activeAttemptId: attemptId,
        rootNodeId,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      };

      const attempt: RunAttempt = {
        id: attemptId,
        threadId: thread.id,
        runId,
        ordinal: 1,
        status: 'queued',
        providerSessionId: null,
        providerThreadId: thread.activeProviderThreadId,
        nativeThreadId: null,
        rootNodeId,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };

      const updatedThread: AppThread = {
        ...thread,
        modelSelection,
        status: 'starting',
        activeRunId: runId,
        lastRunOrdinal: nextOrdinal,
        lastErrorClass: null,
        usageLimitResetAt: null,
        updatedAt: now,
      };

      const events: DomainEvent[] = [
        msgEvent,
        { type: 'run.created', threadId: thread.id, runId, occurredAt: now, payload: run },
        { type: 'run-attempt.created', threadId: thread.id, runId, occurredAt: now, payload: attempt },
        {
          type: 'node.updated',
          threadId: thread.id,
          runId,
          occurredAt: now,
          payload: {
            id: rootNodeId,
            threadId: thread.id,
            runId,
            parentNodeId: null,
            kind: thread.delegated ? 'subagent_turn' : 'root_turn',
            label: thread.title,
            status: 'pending',
            startedAt: now,
            completedAt: null,
            updatedAt: now,
          },
        },
        { type: 'thread.updated', threadId: thread.id, runId, occurredAt: now, payload: updatedThread },
      ];

      this.enforceRuntimeModeCeiling(events, new Map([[thread.id, thread.runtimeMode]]));

      const effect: PendingOrchestrationEffect = {
        id: uid('eff'),
        commandId: command.commandId,
        threadId: thread.id,
        delegated: thread.delegated,
        providerInstanceId: modelSelection.instanceId,
        modelId: modelSelection.model,
        request: {
          type: 'provider-turn.start',
          runId,
          delegated: thread.delegated,
          providerInstanceId: modelSelection.instanceId,
          modelId: modelSelection.model,
        },
      };

      const res = await this.eventSink.commitCommand({
        commandId: command.commandId,
        threadId: thread.id,
        commandType: command.type,
        acceptedAt: now,
        events,
        effects: [effect],
      });
      return {
        committed: res.committed,
        threadId: thread.id,
        commandId: command.commandId,
        storedEvents: res.storedEvents,
      };
    });
  }

  private async handleSteerThread(
    command: Extract<OrchestrationCommand, { type: 'thread.steer' }>,
  ): Promise<{
    readonly committed: boolean;
    readonly mode: 'steered_active_run' | 'dispatched_turn';
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly storedEvents: ReadonlyArray<StoredEvent>;
  }> {
    const thread = await this.projectionStore.getThread(command.threadId, true);
    if (!thread) {
      throw new Error(`Thread "${command.threadId}" not found.`);
    }

    if (thread.interactive === false) {
      throw new DispatchModeLimitError(
        `Thread "${thread.id}" is read-only (interactive: false) and cannot be steered.`,
        { threadId: thread.id, runtimeMode: thread.runtimeMode, refused: 'turn' },
      );
    }

    // Hard USD budget circuit breaker before accepting any steer/continuation.
    try {
      checkSessionBudgetOrThrow(thread.councilId, thread.budgetCapUsd ?? undefined);
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        await this.cancelCouncilRemainingWork(thread.councilId, err.message);
      }
      throw err;
    }

    // Respect DispatchModeLimit permission ceiling.
    this.enforceRuntimeModeCeiling(
      [
        {
          type: 'run.created',
          threadId: thread.id,
          runId: thread.activeRunId ?? 'steer-check',
          occurredAt: new Date().toISOString(),
          payload: {
            id: thread.activeRunId ?? 'steer-check',
            threadId: thread.id,
            ordinal: thread.lastRunOrdinal + 1,
            status: 'queued',
            messageId: command.messageId,
            modelSelection: command.modelSelection ?? thread.modelSelection,
            activeAttemptId: null,
            rootNodeId: null,
            requestedAt: new Date().toISOString(),
            startedAt: null,
            completedAt: null,
            updatedAt: new Date().toISOString(),
          },
        },
      ],
      new Map([[thread.id, thread.runtimeMode]]),
    );

    const activeRun = this.activeRunsByThread.get(thread.id);
    const hasExternalActive = this.externalAbortControllers.has(thread.id);

    if (activeRun || hasExternalActive) {
      const now = new Date().toISOString();
      const ordinal = await this.nextWorkItemOrdinal(thread.id);
      const userMsgEvent: DomainEvent = {
        type: 'message.updated',
        threadId: thread.id,
        runId: activeRun?.runId ?? thread.activeRunId ?? null,
        occurredAt: now,
        payload: {
          id: command.messageId,
          threadId: thread.id,
          runId: activeRun?.runId ?? thread.activeRunId ?? null,
          role: 'user',
          text: command.text,
          streaming: false,
          attachments: command.attachments ?? [],
          createdBy: 'user',
          creationSource: 'ui',
          createdAt: now,
          updatedAt: now,
        },
      };
      const userItemEvent: DomainEvent = {
        type: 'turn-item.updated',
        threadId: thread.id,
        runId: activeRun?.runId ?? thread.activeRunId ?? null,
        occurredAt: now,
        payload: {
          id: `item-user-${command.messageId}`,
          threadId: thread.id,
          runId: activeRun?.runId ?? thread.activeRunId ?? null,
          nodeId: null,
          providerThreadId: activeRun?.providerThread.id ?? thread.activeProviderThreadId ?? null,
          providerTurnId: activeRun?.providerTurnId ?? null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: 'completed',
          title: 'Steering Instruction',
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: 'user_message',
          messageId: command.messageId,
          text: command.text,
          attachments: command.attachments ?? [],
        },
      };

      const res = await this.eventSink.commitCommand({
        commandId: command.commandId,
        threadId: thread.id,
        commandType: command.type,
        acceptedAt: now,
        events: [userMsgEvent, userItemEvent],
        effects: [],
      });

      // Inject directly into active BYOK turn loop (and any external pipeline loop).
      if (activeRun) {
        if (command.modelSelection) {
          await activeRun.runtime.applyModelSelection({
            providerThread: activeRun.providerThread,
            modelSelection: command.modelSelection,
          });
        }
        await activeRun.runtime.steerTurn({
          providerThread: activeRun.providerThread,
          providerTurnId: activeRun.providerTurnId ?? activeRun.runId,
          text: command.text,
        });
      }
      if (this.externalAbortControllers.has(thread.id) || this.externalSteerHandlers.has(thread.id)) {
        const steerQueue = this.externalSteerQueues.get(thread.id) ?? [];
        steerQueue.push(command.text);
        this.externalSteerQueues.set(thread.id, steerQueue);
      }
      const extHandler = this.externalSteerHandlers.get(thread.id);
      if (extHandler) {
        await extHandler(command.text);
      }

      return {
        committed: res.committed,
        mode: 'steered_active_run',
        threadId: thread.id,
        commandId: command.commandId,
        messageId: command.messageId,
        storedEvents: res.storedEvents,
      };
    }

    // No active loop: continue child thread directly via standard message.dispatch (preserving parentThreadId/lineage).
    const dispatchRes = await this.handleDispatchMessage({
      type: 'message.dispatch',
      commandId: command.commandId,
      threadId: thread.id,
      messageId: command.messageId,
      text: command.text,
      attachments: command.attachments,
      modelSelection: command.modelSelection,
      createdBy: 'user',
      creationSource: 'ui',
    });
    return {
      committed: dispatchRes.committed,
      mode: 'dispatched_turn',
      threadId: thread.id,
      commandId: command.commandId,
      messageId: command.messageId,
      storedEvents: dispatchRes.storedEvents,
    };
  }

  private async handleRespondRuntimeRequest(
    command: Extract<OrchestrationCommand, { type: 'runtime-request.respond' }>,
  ) {
    const targetProjection = await this.projectionStore.getThreadProjection(command.threadId, true);
    const req = targetProjection?.runtimeRequests.find((r) => r.id === command.requestId);
    if (!req) {
      throw new Error(`Runtime request "${command.requestId}" not found on thread "${command.threadId}".`);
    }

    const sourceThreadId = req.sourceThreadId ?? req.threadId;
    const sourceThread = await this.projectionStore.getThread(sourceThreadId, true);
    if (command.decision === 'approved' && sourceThread) {
      this.enforceRuntimeModeCeiling(
        [
          {
            type: 'thread.runtime-mode-updated',
            threadId: sourceThread.id,
            occurredAt: new Date().toISOString(),
            payload: { runtimeMode: sourceThread.runtimeMode },
          },
        ],
        new Map([[sourceThread.id, sourceThread.runtimeMode]]),
      );
    }

    const now = new Date().toISOString();
    const answeredBy = command.answeredBy ?? 'user';
    const resolvedReq: RuntimeRequest = {
      ...req,
      status: 'resolved',
      decision: command.decision,
      response: command.response ?? null,
      answeredBy,
      attachments: command.attachments ?? req.attachments ?? [],
      updatedAt: now,
    };

    const events: DomainEvent[] = [];
    const seenThreads = new Set<ThreadId>();
    const pushReqUpdate = (tid: ThreadId, bubbled: boolean) => {
      if (seenThreads.has(tid)) return;
      seenThreads.add(tid);
      events.push({
        type: 'runtime-request.updated',
        threadId: tid,
        occurredAt: now,
        payload: { ...resolvedReq, threadId: tid, bubbledFromChild: bubbled },
      });
    };

    pushReqUpdate(sourceThreadId, false);
    if (command.threadId !== sourceThreadId) {
      pushReqUpdate(command.threadId, true);
    }

    if (sourceThread) {
      const resumedPreview = summarizeActionPreview(
        `Resumed (${command.decision}${command.response ? `: ${command.response}` : ''})`,
      );
      const resumedThread: AppThread = {
        ...sourceThread,
        status: sourceThread.status === 'waiting' ? 'running' : sourceThread.status,
        currentActionPreview: resumedPreview,
        updatedAt: now,
      };
      events.push({
        type: 'thread.updated',
        threadId: sourceThread.id,
        occurredAt: now,
        payload: resumedThread,
      });

      const sourceProj = await this.projectionStore.getThreadProjection(sourceThread.id, true);
      const existingQa = sourceProj?.turnItems.find(
        (it) => it.type === 'question_answer' && it.requestId === command.requestId,
      );
      events.push({
        type: 'turn-item.updated',
        threadId: sourceThread.id,
        occurredAt: now,
        payload: {
          id: existingQa?.id ?? `item-qa-${command.requestId}`,
          threadId: sourceThread.id,
          runId: existingQa?.runId ?? sourceThread.activeRunId ?? null,
          nodeId: null,
          providerThreadId: sourceThread.activeProviderThreadId ?? null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: existingQa?.ordinal ?? (await this.nextWorkItemOrdinal(sourceThread.id)),
          status: 'completed',
          title: req.prompt.slice(0, 72),
          startedAt: existingQa?.startedAt ?? req.createdAt,
          completedAt: now,
          updatedAt: now,
          type: 'question_answer',
          requestId: command.requestId,
          kind: req.kind === 'approval' ? 'approval' : 'clarification',
          question: req.prompt,
          askedBy: req.askedBy ?? sourceThread.title,
          answeredBy,
          answer: command.response ?? command.decision,
          attachments: command.attachments ?? [],
          decision: command.decision,
        },
      });

      let ancId = sourceThread.parentThreadId;
      let firstParent = true;
      const visitedAncestors = new Set<ThreadId>([sourceThread.id]);
      while (ancId) {
        if (visitedAncestors.has(ancId)) break;
        visitedAncestors.add(ancId);
        const anc = await this.projectionStore.getThread(ancId, true);
        if (!anc) break;
        pushReqUpdate(anc.id, true);
        if (firstParent) {
          events.push({
            type: 'subagent.updated',
            threadId: anc.id,
            occurredAt: now,
            payload: this.buildSubagentRecordFromThread(resumedThread, {
              status: toSubagentStatus(resumedThread.status),
              currentActionPreview: resumedPreview,
              pendingRequestId: null,
              pendingRequestKind: null,
              pendingRequestPrompt: null,
              updatedAt: now,
            }),
          });
          firstParent = false;
        }
        ancId = anc.parentThreadId;
      }
    }

    const res = await this.eventSink.commitCommand({
      commandId: command.commandId,
      threadId: command.threadId,
      commandType: command.type,
      acceptedAt: now,
      events,
      effects: [
        {
          id: uid('eff-rreq'),
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: 'runtime-request.respond',
            providerSessionId: req.providerSessionId,
            requestId: command.requestId,
            decision: command.decision,
            feedback: command.response,
            answeredBy,
            sourceThreadId,
          },
        },
      ],
    });

    return {
      committed: res.committed,
      threadId: command.threadId,
      requestId: command.requestId,
      sourceThreadId,
      commandId: command.commandId,
      storedEvents: res.storedEvents,
    };
  }

  private async handleInterruptThread(
    command: Extract<OrchestrationCommand, { type: 'thread.interrupt' }>,
  ) {
    const now = new Date().toISOString();
    const thread = await this.projectionStore.getThread(command.threadId, true);
    if (!thread) {
      return {
        committed: false,
        threadId: command.threadId,
        commandId: command.commandId,
        storedEvents: [],
      };
    }

    const shouldStopSelf = !command.wavePhase;
    const effects: PendingOrchestrationEffect[] = [];
    const events: DomainEvent[] = [];

    if (shouldStopSelf) {
      const activeRun = this.activeRunsByThread.get(command.threadId);
      if (activeRun) {
        activeRun.abortController.abort(new Error(command.reason ?? 'Interrupted by caller'));
        if (activeRun.providerTurnId) {
          effects.push({
            id: uid('eff-int'),
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: 'provider-turn.interrupt',
              providerSessionId: activeRun.providerSessionId,
              providerThreadId: activeRun.providerThread.id,
              providerTurnId: activeRun.providerTurnId,
            },
          });
        }
      }
      const extCtrl = this.externalAbortControllers.get(command.threadId);
      if (extCtrl && !extCtrl.signal.aborted) {
        extCtrl.abort(new Error(command.reason ?? 'Interrupted by caller'));
      }
    }

    if (command.cascadeChildren !== false) {
      effects.push({
        id: uid('eff-stop-kids'),
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: 'delegated-tasks.stop',
          reason: command.reason ?? (command.wavePhase ? `Wave "${command.wavePhase}" cancelled` : 'Parent thread interrupted'),
          ...(command.wavePhase ? { wavePhase: command.wavePhase } : {}),
        },
      });
    }

    if (shouldStopSelf) {
      const updatedThread: AppThread = {
        ...thread,
        status: thread.delegated ? 'cancelled' : 'interrupted',
        activeRunId: null,
        completedAt: now,
        currentActionPreview: command.reason ? summarizeActionPreview(`Stopped: ${command.reason}`) : 'Cancelled',
        updatedAt: now,
      };
      events.push({
        type: 'thread.updated',
        threadId: thread.id,
        occurredAt: now,
        payload: updatedThread,
      });
      if (thread.parentThreadId) {
        events.push({
          type: 'subagent.updated',
          threadId: thread.parentThreadId,
          occurredAt: now,
          payload: this.buildSubagentRecordFromThread(updatedThread, {
            status: 'cancelled',
            result: command.reason ?? 'Cancelled',
            currentActionPreview: updatedThread.currentActionPreview ?? 'Cancelled',
            completedAt: now,
            updatedAt: now,
          }),
        });
      }
      if (thread.activeRunId) {
        const run = await this.projectionStore.getRun(thread.id, thread.activeRunId, true);
        if (run && (run.status === 'queued' || run.status === 'starting' || run.status === 'running')) {
          events.push({
            type: 'run.updated',
            threadId: thread.id,
            runId: run.id,
            occurredAt: now,
            payload: {
              ...run,
              status: thread.delegated ? 'cancelled' : 'interrupted',
              completedAt: now,
              updatedAt: now,
            },
          });
        }
      }
    }

    const res = await this.eventSink.commitCommand({
      commandId: command.commandId,
      threadId: thread.id,
      commandType: command.type,
      acceptedAt: now,
      events,
      effects,
      ...(shouldStopSelf
        ? {
            cancelUnsettledEffects: {
              threadId: thread.id,
              effectTypes: ['provider-turn.start', 'provider-turn.restart', 'provider-turn.steer'],
              reason: command.reason ?? 'Interrupted by caller',
            },
          }
        : {}),
    });

    if (shouldStopSelf) {
      await this.cancelPendingRequestsForThread(thread.id, command.reason ?? 'Cancelled');
    }

    return {
      committed: res.committed,
      threadId: thread.id,
      commandId: command.commandId,
      storedEvents: res.storedEvents,
    };
  }

  private async handleSwitchModel(
    command: Extract<OrchestrationCommand, { type: 'thread.model.switch' }>,
  ) {
    return this.withThreadLock(command.threadId, async () => {
      const projection = await this.projectionStore.getThreadProjection(command.threadId, true);
      if (!projection) {
        throw new Error(`Thread "${command.threadId}" not found.`);
      }
      const plan = await this.providerSwitch.plan({
        projection,
        targetModelSelection: command.modelSelection,
      });
      const now = new Date().toISOString();
      const nextModelLabel = resolveModelLabel(command.modelSelection);
      const updatedThread: AppThread = {
        ...projection.thread,
        modelSelection: command.modelSelection,
        modelLabel: nextModelLabel,
        updatedAt: now,
      };
      const events: DomainEvent[] = [
        {
          type: 'thread.model-selection-updated',
          threadId: command.threadId,
          occurredAt: now,
          payload: { modelSelection: command.modelSelection },
        },
        {
          type: 'thread.updated',
          threadId: command.threadId,
          occurredAt: now,
          payload: updatedThread,
        },
      ];
      if (projection.thread.parentThreadId) {
        events.push({
          type: 'subagent.updated',
          threadId: projection.thread.parentThreadId,
          occurredAt: now,
          payload: this.buildSubagentRecordFromThread(updatedThread, {
            model: command.modelSelection.model,
            modelLabel: nextModelLabel,
            updatedAt: now,
          }),
        });
      }
      const effects: PendingOrchestrationEffect[] = [];

      const activeSess = this.activeSessionsByThread.get(command.threadId);
      if (plan.transition.type === 'switch_model_in_session' && activeSess) {
        effects.push({
          id: uid('eff-model'),
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: 'provider-session.apply-model-selection',
            providerSessionId: activeSess.session.id,
            providerThreadId: activeSess.providerThread.id,
            modelSelection: command.modelSelection,
          },
        });
      } else if (plan.transition.type === 'create_with_handoff' && projection.turnItems.length > 0) {
        const handoff = this.handoffService.prepareProviderHandoff({
          threadId: command.threadId,
          targetRunId: projection.thread.activeRunId ?? uid('run-handoff'),
          fromProviderThreadIds: projection.providerThreads.map((pt) => pt.id),
          toProviderThreadId: uid('pth-next'),
          fromProviderInstanceId: projection.thread.modelSelection.instanceId,
          toProviderInstanceId: command.modelSelection.instanceId,
          coveredRunOrdinals: visibleDeltaRunOrdinals(projection.runs, projection.turnItems),
          strategy: 'full_thread_summary',
          items: projection.turnItems,
          createdAt: now,
        });
        events.push({
          type: 'handoff.recorded',
          threadId: command.threadId,
          occurredAt: now,
          payload: handoff,
        });
      }

      for (const releaseId of plan.releaseProviderSessionIds) {
        effects.push({
          id: uid('eff-detach'),
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: 'provider-session.detach',
            providerSessionId: releaseId,
            detail: `Released for transition: ${plan.transition.type}`,
          },
        });
      }

      const res = await this.eventSink.commitCommand({
        commandId: command.commandId,
        threadId: command.threadId,
        commandType: command.type,
        acceptedAt: now,
        events,
        effects,
      });
      return {
        committed: res.committed,
        threadId: command.threadId,
        commandId: command.commandId,
        storedEvents: res.storedEvents,
      };
    });
  }

  private async handleMetadataUpdate(
    command: Extract<OrchestrationCommand, { type: 'thread.metadata.update' }>,
  ) {
    return this.withThreadLock(command.threadId, async () => {
      const thread = await this.projectionStore.getThread(command.threadId, true);
      if (!thread) throw new Error(`Thread "${command.threadId}" not found.`);
      const now = new Date().toISOString();
      const updated: AppThread = {
        ...thread,
        ...(command.title !== undefined ? { title: command.title } : {}),
        ...(command.limitRecovery !== undefined ? { limitRecovery: command.limitRecovery } : {}),
        ...(command.snoozedUntil !== undefined ? { snoozedUntil: command.snoozedUntil } : {}),
        ...(command.settledOverride !== undefined ? { settledOverride: command.settledOverride } : {}),
        updatedAt: now,
      };
      const res = await this.eventSink.commitCommand({
        commandId: command.commandId,
        threadId: command.threadId,
        commandType: command.type,
        acceptedAt: now,
        events: [
          { type: 'thread.updated', threadId: command.threadId, occurredAt: now, payload: updated },
        ],
        effects: [],
      });
      return {
        committed: res.committed,
        threadId: command.threadId,
        commandId: command.commandId,
        storedEvents: res.storedEvents,
      };
    });
  }

  private async handleForkThread(
    command: Extract<OrchestrationCommand, { type: 'thread.fork' }>,
  ) {
    const source = await this.projectionStore.getThreadProjection(command.sourceThreadId, true);
    if (!source) throw new Error(`Source thread "${command.sourceThreadId}" not found.`);
    const now = new Date().toISOString();
    const keptRuns = command.upToRunId
      ? (() => {
          const targetRun = source.runs.find((r) => r.id === command.upToRunId);
          return targetRun
            ? source.runs.filter((r) => r.ordinal <= targetRun.ordinal)
            : source.runs;
        })()
      : source.runs;
    const modelSelection = command.modelSelection ?? source.thread.modelSelection;
    let forkedProviderThread: ProviderThread | null = null;

    const activeSrc = this.activeSessionsByThread.get(command.sourceThreadId);
    if (activeSrc) {
      forkedProviderThread = await activeSrc.runtime.forkThread({
        sourceProviderThread: activeSrc.providerThread,
        sourceProviderTurns: source.providerTurns,
        targetThreadId: command.targetThreadId,
        modelSelection,
      });
    }

    const forkedThread: AppThread = {
      ...source.thread,
      id: command.targetThreadId,
      title: command.title ?? `Fork of ${source.thread.title}`,
      status: 'idle',
      activeRunId: null,
      activeProviderThreadId: forkedProviderThread?.id ?? null,
      forkedFrom: {
        type: command.upToRunId ? 'run' : 'thread',
        threadId: source.thread.id,
        ...(command.upToRunId ? { runId: command.upToRunId } : {}),
      },
      modelSelection,
      lastRunOrdinal: 0,
      createdAt: now,
      updatedAt: now,
    };

    const events: DomainEvent[] = [
      { type: 'thread.created', threadId: forkedThread.id, occurredAt: now, payload: forkedThread },
    ];
    if (forkedProviderThread) {
      events.push({
        type: 'provider-thread.updated',
        threadId: forkedThread.id,
        occurredAt: now,
        payload: forkedProviderThread,
      });
    }

    const res = await this.eventSink.commitCommand({
      commandId: command.commandId,
      threadId: forkedThread.id,
      commandType: command.type,
      acceptedAt: now,
      events,
      effects: [],
    });
    if (res.committed && keptRuns.length > 0) {
      await this.projectionStore.recordForkSourceRuns(
        forkedThread.id,
        keptRuns.map((r) => r.id),
      );
    }
    return {
      committed: res.committed,
      threadId: forkedThread.id,
      commandId: command.commandId,
      storedEvents: res.storedEvents,
    };
  }

  private async handleRollbackThread(
    command: Extract<OrchestrationCommand, { type: 'thread.rollback' }>,
  ) {
    return this.withThreadLock(command.threadId, async () => {
      const projection = await this.projectionStore.getThreadProjection(command.threadId, true);
      if (!projection) throw new Error(`Thread "${command.threadId}" not found.`);
      const targetRunOrdinal = Math.max(
        0,
        Math.min(command.targetRunOrdinal, projection.thread.lastRunOrdinal),
      );
      const reason = 'Thread rolled back';
      const activeRun = this.activeRunsByThread.get(command.threadId);
      if (activeRun && !activeRun.abortController.signal.aborted) {
        activeRun.abortController.abort(new Error(reason));
      }
      const extCtrl = this.externalAbortControllers.get(command.threadId);
      if (extCtrl && !extCtrl.signal.aborted) {
        extCtrl.abort(new Error(reason));
      }
      await this.outbox.cancelUnsettled({
        threadId: command.threadId,
        effectTypes: ['provider-turn.start', 'provider-turn.restart', 'provider-turn.steer'],
        reason,
      });
      const now = new Date().toISOString();
      const events: DomainEvent[] = [];
      for (const run of projection.runs) {
        if (run.ordinal > targetRunOrdinal && run.status !== 'rolled_back') {
          events.push({
            type: 'run.updated',
            threadId: command.threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: 'rolled_back', updatedAt: now },
          });
        }
      }
      events.push({
        type: 'thread.updated',
        threadId: command.threadId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          status: 'idle',
          activeRunId: null,
          lastRunOrdinal: targetRunOrdinal,
          updatedAt: now,
        },
      });
      const effects: PendingOrchestrationEffect[] = [];
      const activeSess = this.activeSessionsByThread.get(command.threadId);
      if (activeSess) {
        effects.push({
          id: uid('eff-rb'),
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: 'provider-thread.rollback',
            providerThreadId: activeSess.providerThread.id,
            targetRunOrdinal,
          },
        });
      }
      const res = await this.eventSink.commitCommand({
        commandId: command.commandId,
        threadId: command.threadId,
        commandType: command.type,
        acceptedAt: now,
        events,
        effects,
      });
      await this.cancelPendingRequestsForThread(command.threadId, reason);
      return {
        committed: res.committed,
        threadId: command.threadId,
        commandId: command.commandId,
        storedEvents: res.storedEvents,
      };
    });
  }

  /**
   * `delegate_task` execution helper: spawns 1..150 read-only BYOK child threads
   * (zero Git worktree overhead) with optional `@model` overrides.
   */
  async delegateTasks(args: DelegateTaskToolArgs): Promise<DelegateTaskToolResult> {
    const plan = buildDelegateTaskPlan(args);
    const parent = await this.projectionStore.getThread(args.parentThreadId, true);
    if (!parent) {
      throw new Error(`Parent thread "${args.parentThreadId}" not found.`);
    }

    const effectiveCap = args.budgetCapUsd ?? parent.budgetCapUsd ?? null;
    try {
      checkSessionBudgetOrThrow(args.councilId, effectiveCap ?? undefined);
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        await this.cancelCouncilRemainingWork(args.councilId, err.message);
      }
      throw err;
    }

    const childThreadIds: ThreadId[] = [];
    const taskResults: DelegateTaskToolResult['tasks'] = [];
    const events: DomainEvent[] = [];
    const effects: PendingOrchestrationEffect[] = [];
    const now = new Date().toISOString();
    const batchCommandId: CommandId = `cmd:delegate:${uid('del')}`;

    const parentLineageDepth = parent.lineage?.depth ?? (parent.parentThreadId ? 1 : 0);
    if (parentLineageDepth >= 3) {
      throw new Error(
        `Maximum delegation depth of 3 reached for parent thread "${args.parentThreadId}".`,
      );
    }
    const rootThreadId = parent.lineage?.rootThreadId ?? parent.parentThreadId ?? args.parentThreadId;

    for (const item of plan) {
      const childId: ThreadId = uid('child');
      const runId: RunId = uid('run');
      const attemptId = uid('att');
      const rootNodeId: NodeId = uid('node');
      const msgId: MessageId = uid('msg');
      const modelLabel = resolveModelLabel(item.modelSelection);
      const lineage: ThreadLineage = {
        parentThreadId: args.parentThreadId,
        rootThreadId,
        depth: parentLineageDepth + 1,
        source: item.source,
        parentTitle: parent.title,
      };
      const provider =
        item.modelSelection.provider ?? getProviderFromModelId(item.modelSelection.model);

      const childThread: AppThread = {
        id: childId,
        councilId: args.councilId,
        title: item.title,
        status: 'starting',
        parentThreadId: args.parentThreadId,
        delegated: true,
        role: item.role,
        brief: item.prompt,
        lineage,
        wavePhase: item.wavePhase,
        modelLabel,
        startedAt: now,
        completedAt: null,
        currentActionPreview: 'Queued',
        interactive: item.interactive,
        modelSelection: item.modelSelection,
        runtimeMode: 'read_only',
        interactionMode: 'default',
        worktreePath: null, // Read-only research tasks carry zero Git worktree overhead.
        activeProviderThreadId: null,
        activeRunId: runId,
        lastRunOrdinal: 1,
        forkedFrom: null,
        historyOrigin: 'native',
        budgetCapUsd: effectiveCap,
        createdAt: now,
        updatedAt: now,
      };

      const run: Run = {
        id: runId,
        threadId: childId,
        ordinal: 1,
        status: 'queued',
        messageId: msgId,
        modelSelection: item.modelSelection,
        activeAttemptId: attemptId,
        rootNodeId,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      };

      const attempt: RunAttempt = {
        id: attemptId,
        threadId: childId,
        runId,
        ordinal: 1,
        status: 'queued',
        providerSessionId: null,
        providerThreadId: null,
        nativeThreadId: null,
        rootNodeId,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };

      events.push(
        { type: 'thread.created', threadId: childId, occurredAt: now, payload: childThread },
        {
          type: 'subagent.updated',
          threadId: args.parentThreadId,
          occurredAt: now,
          payload: {
            id: `sa-${childId}`,
            threadId: args.parentThreadId,
            childThreadId: childId,
            parentRunId: parent.activeRunId,
            nativeTaskId: childId,
            label: item.title,
            model: item.modelSelection.model,
            modelLabel,
            provider,
            role: item.role,
            wavePhase: item.wavePhase,
            lineage,
            status: 'queued',
            result: null,
            currentActionPreview: 'Queued',
            interactive: item.interactive,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
          },
        },
        {
          type: 'turn-item.updated',
          threadId: childId,
          runId,
          occurredAt: now,
          payload: {
            id: `item-delegation-${childId}`,
            threadId: childId,
            runId,
            nodeId: rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: 'completed',
            title: `Delegated by ${parent.title}`,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: 'parent_delegation',
            prompt: item.prompt,
            objective: item.objective,
            attachedContext: item.attachedContext,
            parentThreadId: args.parentThreadId,
            parentTitle: parent.title,
            wavePhase: item.wavePhase,
            role: item.role,
            modelLabel,
          },
        },
        {
          type: 'message.updated',
          threadId: childId,
          runId,
          occurredAt: now,
          payload: {
            id: msgId,
            threadId: childId,
            runId,
            role: 'user',
            text: item.prompt,
            streaming: false,
            attachments: [],
            createdBy: 'agent',
            creationSource: 'delegation',
            createdAt: now,
            updatedAt: now,
          },
        },
        { type: 'run.created', threadId: childId, runId, occurredAt: now, payload: run },
        { type: 'run-attempt.created', threadId: childId, runId, occurredAt: now, payload: attempt },
        {
          type: 'node.updated',
          threadId: childId,
          runId,
          occurredAt: now,
          payload: {
            id: rootNodeId,
            threadId: childId,
            runId,
            parentNodeId: null,
            kind: 'subagent_turn',
            label: item.title,
            status: 'pending',
            startedAt: now,
            completedAt: null,
            updatedAt: now,
          },
        },
      );

      effects.push({
        id: uid('eff'),
        commandId: batchCommandId,
        threadId: childId,
        delegated: true,
        providerInstanceId: item.modelSelection.instanceId,
        modelId: item.modelSelection.model,
        request: {
          type: 'provider-turn.start',
          runId,
          delegated: true,
          providerInstanceId: item.modelSelection.instanceId,
          modelId: item.modelSelection.model,
        },
      });

      childThreadIds.push(childId);
      taskResults.push({
        threadId: childId,
        title: item.title,
        model: item.modelSelection.model,
        instanceId: item.modelSelection.instanceId,
        worktreePath: null,
      });
    }

    this.enforceRuntimeModeCeiling(events, new Map());

    // Single atomic SQLite transaction + single ProviderCommitBatch barrier spawns 1..150
    // child threads instantaneously with zero partial state and wakes all turn-lane slots at once.
    await this.eventSink.commitCommand({
      commandId: batchCommandId,
      threadId: args.parentThreadId,
      commandType: 'delegated-tasks.spawn',
      acceptedAt: now,
      events,
      effects,
    });

    return {
      parentThreadId: args.parentThreadId,
      councilId: args.councilId,
      spawnedCount: childThreadIds.length,
      worktreeOverhead: false,
      childThreadIds,
      tasks: taskResults,
    };
  }

  private async cancelCouncilRemainingWork(councilId: string, reason: string): Promise<void> {
    const threads = await this.projectionStore.listThreads({ councilId, limit: 500 });
    const threadIds = threads.map((t) => t.id);
    if (threadIds.length === 0) return;

    await this.outbox.cancelUnsettled({
      threadId: threadIds[0]!,
      threadIds,
      effectTypes: ['provider-turn.start', 'provider-turn.restart', 'provider-turn.steer'],
      reason,
    });

    const now = new Date().toISOString();
    const events: DomainEvent[] = [];
    for (const thread of threads) {
      const active = this.activeRunsByThread.get(thread.id);
      if (active) {
        active.abortController.abort(new Error(reason));
      }
      if (
        thread.status === 'starting' ||
        thread.status === 'running' ||
        thread.status === 'waiting' ||
        (thread.delegated && thread.status === 'idle')
      ) {
        events.push({
          type: 'thread.updated',
          threadId: thread.id,
          occurredAt: now,
          payload: {
            ...thread,
            status: 'cancelled',
            activeRunId: null,
            lastErrorClass: 'permission_error',
            updatedAt: now,
          },
        });
      }
    }
    if (events.length > 0) {
      await this.eventSink.write({ events });
    }
  }

  private async executeEffect(
    effect: OrchestrationEffect,
    ctx: { readonly willRetry: boolean; readonly signal: AbortSignal; readonly launchSlot?: { capacity: number; release?: () => void } },
  ): Promise<void> {
    switch (effect.request.type) {
      case 'provider-turn.start':
        await this.executeTurnStart(effect, ctx);
        return;

      case 'delegated-tasks.stop':
        await this.executeDelegatedTasksStop(
          effect.threadId,
          effect.request.reason ?? 'Parent interrupted',
          effect.commandId,
          effect.request.wavePhase,
        );
        return;

      case 'runtime-request.respond': {
        const waiter = this.pendingRequestWaiters.get(effect.request.requestId);
        if (waiter) {
          this.pendingRequestWaiters.delete(effect.request.requestId);
          const decision =
            effect.request.decision === 'approved' || effect.request.decision === 'rejected'
              ? effect.request.decision
              : 'answered';
          waiter.resolve({
            decision,
            response: effect.request.feedback,
            answeredBy: effect.request.answeredBy,
          });
        }
        return;
      }

      case 'provider-turn.interrupt': {
        const active = this.activeRunsByThread.get(effect.threadId);
        if (active) {
          active.abortController.abort(new Error('Interrupted via control lane'));
          await active.runtime.interruptTurn({
            providerThread: active.providerThread,
            providerTurnId: effect.request.providerTurnId,
          });
        }
        const extCtrl = this.externalAbortControllers.get(effect.threadId);
        if (extCtrl && !extCtrl.signal.aborted) {
          extCtrl.abort(new Error('Interrupted via control lane'));
        }
        return;
      }

      case 'provider-session.apply-model-selection': {
        const sess = this.activeSessionsByThread.get(effect.threadId);
        if (sess) {
          await sess.runtime.applyModelSelection({
            providerThread: sess.providerThread,
            modelSelection: effect.request.modelSelection,
          });
        }
        return;
      }

      case 'provider-session.apply-thread-title': {
        const sess = this.activeSessionsByThread.get(effect.threadId);
        if (sess) {
          await sess.runtime.applyThreadTitle({
            providerThread: sess.providerThread,
            title: effect.request.title,
          });
        }
        return;
      }

      case 'provider-session.detach': {
        const sess = this.activeSessionsByThread.get(effect.threadId);
        if (sess && sess.session.id === effect.request.providerSessionId) {
          this.activeSessionsByThread.delete(effect.threadId);
          await sess.runtime.close();
        }
        return;
      }

      case 'provider-thread.rollback': {
        const sess = this.activeSessionsByThread.get(effect.threadId);
        if (sess) {
          const projection = await this.projectionStore.getThreadProjection(effect.threadId, true);
          const targetOrdinal = effect.request.targetRunOrdinal;
          const targetTurn =
            targetOrdinal > 0
              ? projection?.providerTurns.find((t) => t.ordinal === targetOrdinal)
              : undefined;
          await sess.runtime.rollbackThread({
            providerThread: sess.providerThread,
            target:
              targetOrdinal > 0 && targetTurn
                ? { type: 'provider_turn', appRunOrdinal: targetOrdinal, providerTurn: targetTurn }
                : { type: 'thread_start', appRunOrdinal: 0 },
            providerThreadTurns: projection?.providerTurns ?? [],
          });
        }
        return;
      }

      default:
        // Housekeeping/title no-ops succeed cleanly when no external handler is configured.
        return;
    }
  }

  private async executeDelegatedTasksStop(
    parentThreadId: ThreadId,
    reason: string,
    commandId: CommandId,
    wavePhase?: string,
  ): Promise<void> {
    const normalizedPhase = wavePhase?.trim().toLowerCase() || null;
    // Collect descendant child threads recursively (BFS). If wavePhase is specified, match that wave + its subtree.
    const descendants: AppThread[] = [];
    const queue: Array<{ id: ThreadId; inMatchedWave: boolean }> = [
      { id: parentThreadId, inMatchedWave: !normalizedPhase },
    ];
    const seen = new Set<ThreadId>([parentThreadId]);
    while (queue.length > 0) {
      const current = queue.shift()!;
      const children = await this.projectionStore.getChildThreads(current.id, true);
      for (const child of children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        const matchesPhase =
          current.inMatchedWave ||
          (normalizedPhase !== null && (child.wavePhase ?? '').trim().toLowerCase() === normalizedPhase);
        if (matchesPhase) {
          descendants.push(child);
        }
        queue.push({ id: child.id, inMatchedWave: matchesPhase });
      }
    }
    if (descendants.length === 0) return;

    const childIds = descendants.map((c) => c.id);
    // Cancel all queued/running turn starts for children immediately.
    await this.outbox.cancelUnsettled({
      threadId: parentThreadId,
      threadIds: childIds,
      effectTypes: ['provider-turn.start', 'provider-turn.restart', 'provider-turn.steer'],
      reason,
    });

    const interruptEffects: PendingOrchestrationEffect[] = [];
    const now = new Date().toISOString();
    const events: DomainEvent[] = [];

    for (const child of descendants) {
      const active = this.activeRunsByThread.get(child.id);
      if (active) {
        active.abortController.abort(new Error(reason));
        if (active.providerTurnId) {
          interruptEffects.push({
            id: uid('eff-cint'),
            commandId,
            threadId: child.id,
            request: {
              type: 'provider-turn.interrupt',
              providerSessionId: active.providerSessionId,
              providerThreadId: active.providerThread.id,
              providerTurnId: active.providerTurnId,
            },
          });
        }
      }
      const extCtrl = this.externalAbortControllers.get(child.id);
      if (extCtrl && !extCtrl.signal.aborted) {
        extCtrl.abort(new Error(reason));
      }
      if (
        child.status === 'starting' ||
        child.status === 'running' ||
        child.status === 'waiting' ||
        child.status === 'idle'
      ) {
        const cancelledChild: AppThread = {
          ...child,
          status: 'cancelled',
          activeRunId: null,
          completedAt: now,
          currentActionPreview: 'Cancelled',
          updatedAt: now,
        };
        events.push({
          type: 'thread.updated',
          threadId: child.id,
          occurredAt: now,
          payload: cancelledChild,
        });
        events.push({
          type: 'subagent.updated',
          threadId: child.parentThreadId ?? parentThreadId,
          occurredAt: now,
          payload: this.buildSubagentRecordFromThread(cancelledChild, {
            status: 'cancelled',
            result: reason,
            currentActionPreview: 'Cancelled',
            completedAt: now,
            updatedAt: now,
          }),
        });
      }
    }

    if (events.length > 0 || interruptEffects.length > 0) {
      await this.eventSink.write({
        commandId,
        events,
        effects: interruptEffects,
      });
    }
    await Promise.all(
      descendants.map((child) => this.cancelPendingRequestsForThread(child.id, reason)),
    );
  }

  private async executeTurnStart(
    effect: OrchestrationEffect,
    ctx: { readonly signal: AbortSignal; readonly launchSlot?: { capacity: number; release?: () => void } },
  ): Promise<void> {
    if (effect.request.type !== 'provider-turn.start') return;
    const { runId } = effect.request;
    // Prior enqueue + claimBatch already committed in WAL; read projection on readerWorker so
    // 100+ concurrent turn starts never saturate writerWorker behind 1,300+ serialized reads.
    const projection = await this.projectionStore.getThreadProjection(effect.threadId, false);
    if (!projection) return;
    const { thread } = projection;
    const run = projection.runs.find((r) => r.id === runId);
    if (!run || run.status === 'cancelled' || run.status === 'interrupted' || run.status === 'rolled_back') {
      return;
    }

    // Hard USD/token circuit breaker before every single turn start (parent AND child subagents).
    try {
      checkSessionBudgetOrThrow(thread.councilId, thread.budgetCapUsd ?? undefined);
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        await this.cancelCouncilRemainingWork(thread.councilId, err.message);
        throw err;
      }
      throw err;
    }

    const attempt = projection.attempts.find((a) => a.id === run.activeAttemptId);
    if (!attempt) return;
    const userMessage = projection.messages.find((m) => m.id === run.messageId);
    if (!userMessage) return;

    const modelSelection = run.modelSelection;
    const lease = thread.delegated
      ? this.launches.acquire({
          instanceId: modelSelection.instanceId,
          parentThreadId: thread.parentThreadId ?? thread.id,
          attemptId: attempt.id,
          slot: { capacity: ctx.launchSlot?.capacity ?? 99, release: ctx.launchSlot?.release },
          model: modelSelection.model,
        })
      : null;

    if (lease) {
      const granted = await lease.waitForGrant(ctx.signal);
      if (!granted || ctx.signal.aborted) {
        lease.release(false);
        return;
      }
    }

    // Re-check budget right after waiting in DelegateLaunches queue!
    try {
      checkSessionBudgetOrThrow(thread.councilId, thread.budgetCapUsd ?? undefined);
    } catch (err) {
      lease?.release(false);
      if (err instanceof BudgetExceededError) {
        await this.cancelCouncilRemainingWork(thread.councilId, err.message);
        throw err;
      }
      throw err;
    }

    let sessEntry = this.activeSessionsByThread.get(thread.id);
    const turnAbort = new AbortController();
    const onEffectAbort = () => {
      if (!turnAbort.signal.aborted) {
        turnAbort.abort(ctx.signal.reason ?? new Error('Turn aborted'));
      }
    };
    const startIso = new Date().toISOString();
    let activeRun: ActiveRunRuntime;
    if (ctx.signal.aborted) {
      lease?.release(false);
      return;
    }
    try {
      const adapter = this.adapterRegistry.get(modelSelection.instanceId);
      if (!sessEntry || sessEntry.session.providerInstanceId !== modelSelection.instanceId) {
        const providerSessionId = uid('psess');
        const runtime = await adapter.openSession({
          threadId: thread.id,
          providerSessionId,
          modelSelection,
          runtimePolicy: {
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            cwd: thread.worktreePath,
          },
        });
        const providerThread = await runtime.ensureThread({
          threadId: thread.id,
          title: thread.title,
          modelSelection,
          runtimePolicy: {
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            cwd: thread.worktreePath,
          },
        });
        // Inject pending context handoff if one exists for this thread and target instance.
        const pendingHandoff = [...projection.handoffs]
          .reverse()
          .find((h) => h.toProviderInstanceId === modelSelection.instanceId);
        if (pendingHandoff) {
          await runtime.injectHistory({
            messages: pendingHandoff.messages,
            context: pendingHandoff.context,
            providerThread,
          });
        }
        sessEntry = { session: runtime.providerSession, runtime, providerThread };
        this.activeSessionsByThread.set(thread.id, sessEntry);
      }

      if (ctx.signal.aborted) onEffectAbort();
      else ctx.signal.addEventListener('abort', onEffectAbort, { once: true });

      activeRun = {
        threadId: thread.id,
        councilId: thread.councilId,
        runId: run.id,
        attemptId: attempt.id,
        providerSessionId: sessEntry.session.id,
        providerThread: sessEntry.providerThread,
        runtime: sessEntry.runtime,
        abortController: turnAbort,
        emittedTerminal: false,
      };
      this.activeRunsByThread.set(thread.id, activeRun);

      const runningThread: AppThread = {
        ...thread,
        status: 'running',
        startedAt: thread.startedAt ?? startIso,
        currentActionPreview: 'Running...',
        activeProviderThreadId: sessEntry.providerThread.id,
        updatedAt: startIso,
      };
      const startEvents: DomainEvent[] = [
        {
          type: 'run.updated',
          threadId: thread.id,
          runId: run.id,
          occurredAt: startIso,
          payload: { ...run, status: 'running', startedAt: startIso, updatedAt: startIso },
        },
        {
          type: 'run-attempt.updated',
          threadId: thread.id,
          runId: run.id,
          occurredAt: startIso,
          payload: {
            ...attempt,
            status: 'running',
            providerSessionId: sessEntry.session.id,
            providerThreadId: sessEntry.providerThread.id,
            nativeThreadId: sessEntry.providerThread.nativeThreadRef?.nativeId ?? null,
            updatedAt: startIso,
          },
        },
        {
          type: 'thread.updated',
          threadId: thread.id,
          runId: run.id,
          occurredAt: startIso,
          payload: runningThread,
        },
      ];
      if (thread.parentThreadId) {
        startEvents.push({
          type: 'subagent.updated',
          threadId: thread.parentThreadId,
          occurredAt: startIso,
          payload: this.buildSubagentRecordFromThread(runningThread, {
            status: 'running',
            startedAt: runningThread.startedAt ?? startIso,
            currentActionPreview: 'Running...',
            updatedAt: startIso,
          }),
        });
      }
      await this.eventSink.write({ events: startEvents });
      lease?.markAccepted();
    } catch (err) {
      ctx.signal.removeEventListener('abort', onEffectAbort);
      this.activeRunsByThread.delete(thread.id);
      lease?.release(false);
      throw err;
    }

    const eventQueue = new AsyncEventQueue<ProviderAdapterEvent>();
    let terminalStatus: 'completed' | 'failed' | 'interrupted' | 'cancelled' = 'completed';
    let terminalFailure: OrchestrationProviderFailure | null = null;
    let finalAssistantText = '';

    const consumerPromise = this.eventSink.consumeProviderEvents(
      eventQueue,
      async (ev) => {
        const occurredAt = new Date().toISOString();
        if (ev.type === 'provider_session.updated') {
          await this.eventSink.write({
            events: [{ type: 'provider-session.updated', threadId: thread.id, runId: run.id, occurredAt, payload: ev.providerSession }],
          });
          return;
        }
        if (ev.type === 'provider_thread.updated') {
          await this.eventSink.write({
            events: [{ type: 'provider-thread.updated', threadId: thread.id, runId: run.id, occurredAt, payload: ev.providerThread }],
          });
          return;
        }
        if (ev.type === 'provider_turn.updated') {
          activeRun.providerTurnId = ev.providerTurn.id;
          await this.eventSink.write({
            events: [{ type: 'provider-turn.updated', threadId: thread.id, runId: run.id, occurredAt, payload: ev.providerTurn }],
          });
          return;
        }
        if (ev.type === 'message.updated') {
          if (ev.message.role === 'assistant') finalAssistantText = ev.message.text;
          await this.eventSink.write({
            events: [{ type: 'message.updated', threadId: thread.id, runId: run.id, occurredAt, payload: ev.message }],
          });
          return;
        }
        if (ev.type === 'turn_item.updated') {
          await this.eventSink.write({
            events: [{ type: 'turn-item.updated', threadId: thread.id, runId: run.id, occurredAt, payload: ev.turnItem }],
          });
          return;
        }
        if (ev.type === 'turn.terminal') {
          activeRun.emittedTerminal = true;
          terminalStatus = ev.status;
          if (ev.status === 'failed') {
            terminalFailure = ev.failure;
            this.launches.observe(
              modelSelection.instanceId,
              {
                id: ev.providerTurnId,
                providerThreadId: ev.providerThreadId,
                startedAt: startIso,
                status: 'failed',
                failure: ev.failure,
                updatedAt: occurredAt,
              },
              {
                providerKey: modelSelection.instanceId,
                model: modelSelection.model,
                rateLimited: ev.rateLimited,
                modelCooldown: ev.modelCooldown
                  ? {
                      model: modelSelection.model,
                      resetAt: ev.modelCooldown.resetAt,
                      accountResetAt: ev.modelCooldown.accountResetAt,
                    }
                  : undefined,
              },
            );
          }
        }
      },
      {
        priority: { threadId: thread.id, delegated: thread.delegated },
      },
    );

    let turnError: unknown = null;
    try {
      await sessEntry.runtime.startTurn({
        councilId: thread.councilId,
        budgetCapUsd: thread.budgetCapUsd,
        threadId: thread.id,
        runId: run.id,
        runOrdinal: run.ordinal,
        attemptId: attempt.id,
        rootNodeId: run.rootNodeId ?? uid('node'),
        providerThread: sessEntry.providerThread,
        message: {
          messageId: userMessage.id,
          text: userMessage.text,
        },
        modelSelection,
        runtimePolicy: {
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          cwd: thread.worktreePath,
        },
        delegated: thread.delegated,
        signal: turnAbort.signal,
        onEvent: (ev) => {
          eventQueue.push(ev);
        },
      });
    } catch (err) {
      turnError = err;
      if (err instanceof BudgetExceededError) {
        terminalStatus = 'failed';
        terminalFailure = {
          class: 'permission_error',
          code: 'BUDGET_EXCEEDED',
          message: err.message,
          retryable: false,
        };
      } else if (turnAbort.signal.aborted) {
        terminalStatus = 'interrupted';
      } else {
        terminalStatus = 'failed';
      }
    } finally {
      eventQueue.end();
      await consumerPromise;
      ctx.signal.removeEventListener('abort', onEffectAbort);
      this.activeRunsByThread.delete(thread.id);
    }

    const doneIso = new Date().toISOString();
    const latestThread = (await this.projectionStore.getThread(thread.id, true)) ?? thread;
    const finalStatus =
      turnAbort.signal.aborted && latestThread.status === 'cancelled' ? 'cancelled' : terminalStatus;

    const doneThread: AppThread = {
      ...latestThread,
      status: finalStatus === 'completed' ? 'completed' : finalStatus,
      activeRunId: null,
      completedAt: doneIso,
      currentActionPreview:
        finalStatus === 'completed'
          ? summarizeActionPreview(finalAssistantText || 'Completed')
          : finalStatus === 'failed'
            ? summarizeActionPreview(terminalFailure?.message || 'Failed')
            : 'Cancelled',
      lastErrorClass: terminalFailure?.class ?? null,
      usageLimitResetAt:
        terminalFailure?.class === 'usage_limit' ? (terminalFailure.resetAt ?? null) : null,
      updatedAt: doneIso,
    };

    const finalEvents: DomainEvent[] = [
      {
        type: 'run.updated',
        threadId: thread.id,
        runId: run.id,
        occurredAt: doneIso,
        payload: {
          ...run,
          status: finalStatus,
          ...(terminalFailure ? { failure: terminalFailure } : {}),
          completedAt: doneIso,
          updatedAt: doneIso,
        },
      },
      {
        type: 'run-attempt.updated',
        threadId: thread.id,
        runId: run.id,
        occurredAt: doneIso,
        payload: {
          ...attempt,
          status: finalStatus,
          ...(terminalFailure ? { failure: terminalFailure } : {}),
          completedAt: doneIso,
          updatedAt: doneIso,
        },
      },
      {
        type: 'thread.updated',
        threadId: thread.id,
        runId: run.id,
        occurredAt: doneIso,
        payload: doneThread,
      },
    ];

    if (thread.parentThreadId) {
      finalEvents.push({
        type: 'subagent.updated',
        threadId: thread.parentThreadId,
        occurredAt: doneIso,
        payload: this.buildSubagentRecordFromThread(doneThread, {
          status: toSubagentStatus(finalStatus),
          result: finalAssistantText || terminalFailure?.message || null,
          currentActionPreview: doneThread.currentActionPreview ?? null,
          startedAt: thread.startedAt ?? startIso,
          completedAt: doneIso,
          updatedAt: doneIso,
        }),
      });
    }

    try {
      await this.eventSink.write({ events: finalEvents });
      await this.cancelPendingRequestsForThread(thread.id, `Subagent ${finalStatus}`);
    } finally {
      lease?.release(finalStatus === 'completed');
    }

    if (turnError instanceof BudgetExceededError) {
      await this.cancelCouncilRemainingWork(thread.councilId, turnError.message);
      throw turnError;
    }
  }

  /**
   * Faithful T3 `subscribeOrchestrationV2Thread` pipeline:
   * 1. Decide replay-vs-snapshot (128 events / 1 MiB cap)
   * 2. Emit initial replay/snapshot + `{ kind: 'synchronized' }`
   * 3. Live tail through `ThreadLiveEventCoalescer` (50 ms window / 8 MiB cap)
   * 4. Encode whole stream via `makeLiveTextDeltaBatchEncoder` (`withLiveTextDeltas`)
   */
  async subscribeThread(
    input: {
      readonly threadId: ThreadId;
      readonly afterSequence?: number;
      readonly requestCompletionMarker?: boolean;
      readonly acceptTextDeltas?: boolean;
      readonly maxMessages?: number;
      readonly maxTurnItems?: number;
    },
    onItems: (items: ReadonlyArray<ThreadStreamItem>) => void,
    onError?: (err: Error) => void,
  ): Promise<ThreadStreamSubscription> {
    const encoder = input.acceptTextDeltas !== false ? makeLiveTextDeltaBatchEncoder() : null;
    const emitBatch = (raw: ReadonlyArray<ThreadStreamItem>) => {
      if (raw.length === 0) return;
      const out = encoder ? encoder(raw) : [...raw];
      if (out.length > 0) onItems(out);
    };

    const coalescer = new ThreadLiveEventCoalescer({
      windowMs: this.coalesceWindowMs,
      onFlush: (items) => emitBatch(items),
      onOverflow: (err) => {
        onError?.(err);
        unsubscribe();
      },
    });

    let highWaterAtSubscribe = 0;
    let initialized = false;
    const bufferedDuringInit: StoredEvent[] = [];

    const unsubEvents = this.eventSink.subscribe({
      threadId: input.threadId,
      onEvents: (events) => {
        if (!initialized) {
          bufferedDuringInit.push(...events);
          return;
        }
        const liveItems: ThreadLiveInput[] = events
          .filter((e) => e.sequence > highWaterAtSubscribe)
          .map((e): ThreadEventStreamItem => ({
            kind: 'event',
            sequence: e.sequence,
            event: e.event,
          }));
        if (liveItems.length > 0) {
          coalescer.offerAll(liveItems);
        }
      },
    });

    let unsubscribed = false;
    const unsubscribe = () => {
      if (unsubscribed) return;
      unsubscribed = true;
      unsubEvents();
      coalescer.close();
      this.markThreadViewed(input.threadId, false);
    };

    this.markThreadViewed(input.threadId, true);

    try {
      const highWater = await this.projectionStore.getLatestSequence(input.threadId);
      highWaterAtSubscribe = highWater;
      const initial: ThreadStreamItem[] = [];

      const loadBoundedSnapshot = async (): Promise<void> => {
        const maxMessages = Math.max(1, input.maxMessages ?? 200);
        const maxTurnItems = Math.max(1, input.maxTurnItems ?? 400);
        // Fetch max + 1 rows via SQL LIMIT on readerWorker (safe after getLatestSequence barrier)
        // so `buildBoundedThreadStreamSnapshot` preserves exact `hasMoreHistory` without loading
        // unbounded history or queuing behind writerWorker bursts.
        const projection = await this.projectionStore.getThreadProjection(input.threadId, {
          fromWriter: false,
          maxMessages: maxMessages + 1,
          maxTurnItems: maxTurnItems + 1,
        });
        if (projection) {
          initial.push(
            buildBoundedThreadStreamSnapshot({
              snapshotSequence: highWater,
              projection,
              maxMessages,
              maxTurnItems,
            }),
          );
        }
      };

      if (input.afterSequence !== undefined) {
        const stats = await this.projectionStore.getReplayStats({
          threadId: input.threadId,
          afterSequence: input.afterSequence,
          throughSequence: highWater,
          maxEvents: THREAD_RESUME_MAX_REPLAY_EVENTS,
        });
        if (
          input.afterSequence <= highWater &&
          stats.eventCount <= THREAD_RESUME_MAX_REPLAY_EVENTS &&
          isThreadReplayRawPayloadSafe(stats.rawPayloadBytes)
        ) {
          const replayed = await this.projectionStore.readEvents({
            threadId: input.threadId,
            afterSequence: input.afterSequence,
            throughSequence: highWater,
            limit: THREAD_RESUME_MAX_REPLAY_EVENTS + 1,
          });
          const replayItems: ThreadEventStreamItem[] = replayed.map((s) => ({
            kind: 'event',
            sequence: s.sequence,
            event: s.event,
          }));
          const plan = decideThreadResume({
            afterSequence: input.afterSequence,
            highWater,
            replayEventCount: replayItems.length,
            replayEncodedBytes: threadReplayEncodedBytes(replayItems),
          });
          if (plan.mode === 'replay') {
            initial.push(...replayItems);
          } else {
            await loadBoundedSnapshot();
          }
        } else {
          await loadBoundedSnapshot();
        }
      } else {
        await loadBoundedSnapshot();
      }

      if (unsubscribed) {
        bufferedDuringInit.length = 0;
        return { unsubscribe };
      }
      if (input.requestCompletionMarker !== false) {
        initial.push({ kind: 'synchronized' });
      }
      emitBatch(initial);

      initialized = true;
      const tail = bufferedDuringInit
        .splice(0)
        .filter((e) => e.sequence > highWaterAtSubscribe)
        .map((e): ThreadEventStreamItem => ({
          kind: 'event',
          sequence: e.sequence,
          event: e.event,
        }));
      if (tail.length > 0) {
        coalescer.offerAll(tail);
      }
    } catch (err) {
      unsubscribe();
      throw err;
    }

    return { unsubscribe };
  }

  async flush(): Promise<void> {
    await this.eventSink.flushBatches();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const active of this.activeRunsByThread.values()) {
      if (!active.abortController.signal.aborted) {
        active.abortController.abort(new Error('Orchestrator shutting down'));
      }
    }
    await this.effectWorker.stop();
    await this.eventSink.flushBatches().catch(() => {});
    for (const sess of this.activeSessionsByThread.values()) {
      await sess.runtime.close().catch(() => {});
    }
    this.activeSessionsByThread.clear();
    this.activeRunsByThread.clear();
    this.launches.close();
    this.eventSink.close();
    await this.db.close();
  }
}
