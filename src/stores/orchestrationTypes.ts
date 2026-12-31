/**
 * Browser-safe orchestration wire protocol types mirroring Phase 1
 * `server/orchestration/types.ts` and `server/orchestration/wsServer.ts`.
 */

import type { LlmProviderId } from '../council/types';

export type ThreadId = string;
export type RunId = string;
export type RunAttemptId = string;
export type CommandId = string;
export type MessageId = string;
export type NodeId = string;
export type ProviderInstanceId = string;
export type ProviderSessionId = string;
export type ProviderThreadId = string;
export type ProviderTurnId = string;
export type TurnItemId = string;
export type PlanId = string;

export type ProviderDriverKind = LlmProviderId | 'byok';
export type RuntimeMode = 'read_only' | 'supervised' | 'auto_research' | 'full_access';
export type ProviderInteractionMode = 'plan' | 'default';

export interface OrchestrationModelSelection {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly provider?: LlmProviderId;
  readonly thinkingLevel?: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface OrchestrationChatAttachment {
  readonly id: string;
  readonly type: 'image' | 'file';
  readonly name: string;
  readonly mimeType?: string;
  readonly path?: string;
  readonly byteLength?: number;
}

export type ThreadStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export type SubagentDisplayStatus =
  | 'idle'
  | 'running'
  | 'streaming'
  | 'waiting'
  | 'queued'
  | 'completed'
  | 'failed'
  | 'rate-limited'
  | 'cancelled'
  | 'interrupted';

export type SubagentSummaryStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ThreadLineage {
  readonly parentThreadId: string | null;
  readonly rootThreadId: string;
  readonly depth: number;
  readonly source: 'deep_research' | 'fast_research' | 'storm' | 'delegate_task' | 'manual';
  readonly spawnedByNodeId?: string | null;
  readonly parentTitle?: string | null;
}

export interface OrchestrationProviderFailure {
  readonly class:
    | 'usage_limit'
    | 'provider_error'
    | 'transport_error'
    | 'permission_error'
    | 'validation_error'
    | 'unknown';
  readonly message: string;
  readonly code: string | null;
  readonly retryable: boolean | null;
  readonly resetAt?: string;
  readonly verificationUrl?: string;
}

export interface AppThread {
  readonly id: ThreadId;
  readonly councilId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly parentThreadId: ThreadId | null;
  readonly delegated: boolean;
  readonly role?: string | null;
  readonly brief?: string | null;
  readonly lineage?: ThreadLineage;
  readonly wavePhase?: string | null;
  readonly modelLabel?: string | null;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly currentActionPreview?: string | null;
  readonly interactive?: boolean;
  readonly modelSelection: OrchestrationModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly worktreePath: string | null;
  readonly activeProviderThreadId: ProviderThreadId | null;
  readonly activeRunId: RunId | null;
  readonly lastRunOrdinal: number;
  readonly lastErrorClass?: OrchestrationProviderFailure['class'] | null;
  readonly usageLimitResetAt?: string | null;
  readonly budgetCapUsd?: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SubagentRecord {
  readonly id: NodeId;
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId | null;
  readonly parentRunId: RunId | null;
  readonly nativeTaskId: string;
  readonly label: string;
  readonly model?: string;
  readonly modelLabel?: string | null;
  readonly wavePhase?: string | null;
  readonly lineage?: ThreadLineage;
  readonly status:
    | 'queued'
    | 'running'
    | 'waiting'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'interrupted';
  readonly currentActionPreview?: string | null;
  readonly interactive?: boolean;
  readonly result: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface SubagentThreadSummary {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly role?: string | null;
  readonly model: string;
  readonly modelLabel?: string | null;
  readonly provider?: string | null;
  readonly wavePhase?: string | null;
  readonly lineage: ThreadLineage;
  readonly status: SubagentSummaryStatus;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly currentActionPreview: string | null;
  readonly interactive: boolean;
  readonly childCount: number;
  readonly pendingRequestId?: string | null;
  readonly pendingRequestKind?: string | null;
  readonly pendingRequestPrompt?: string | null;
  readonly workCount?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
  readonly updatedAt: string;
}

export interface RuntimeRequest {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly runId?: RunId | null;
  readonly kind: 'approval' | 'clarification' | string;
  readonly status: 'pending' | 'approved' | 'rejected' | 'answered' | 'expired' | 'cancelled' | string;
  readonly prompt: string;
  readonly detail?: string | null;
  readonly sourceThreadId?: ThreadId;
  readonly sourceThreadTitle?: string;
  readonly sourceWavePhase?: string | null;
  readonly bubbledFromChild?: boolean;
  readonly options?: ReadonlyArray<string>;
  readonly askedBy?: string;
  readonly answeredBy?: string;
  readonly response?: string | null;
  readonly attachments?: ReadonlyArray<OrchestrationChatAttachment>;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SubagentListSummary {
  readonly total: number;
  readonly queued: number;
  readonly running: number;
  readonly waiting: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly totalTokens?: number;
  readonly totalCostUsd?: number;
}

export interface ThreadSubagentsResponse {
  readonly rootThreadId: string;
  readonly subagents: ReadonlyArray<SubagentThreadSummary>;
  readonly pendingRequests: ReadonlyArray<RuntimeRequest>;
  readonly summary: SubagentListSummary;
}

export interface ThreadFamilyResponse {
  readonly root: AppThread;
  readonly children: ReadonlyArray<AppThread>;
  readonly subagents: ReadonlyArray<SubagentThreadSummary>;
  readonly pendingChildRequests: ReadonlyArray<RuntimeRequest>;
  readonly summary: SubagentListSummary;
}

export interface ExecutionNode {
  readonly id: NodeId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly parentNodeId: NodeId | null;
  readonly kind: 'root_turn' | 'subagent_turn' | 'tool_call' | 'delegation';
  readonly label: string;
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface ConversationMessage {
  readonly id: MessageId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  readonly streaming: boolean;
  readonly attachments: ReadonlyArray<OrchestrationChatAttachment>;
  readonly createdBy: 'user' | 'agent' | 'system';
  readonly creationSource: 'ui' | 'api' | 'delegation' | 'server' | 'handoff';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type TurnItemStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export interface TurnItemBase {
  readonly id: TurnItemId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly ordinal: number;
  readonly status: TurnItemStatus;
  readonly title: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface DelegationContextAttachment {
  readonly label: string;
  readonly kind: 'document' | 'evidence' | 'url' | 'note' | 'branch' | 'manuscript' | 'pdf_page';
  readonly snippet?: string;
  readonly refId?: string;
  readonly url?: string;
  readonly docId?: string;
  readonly pageNumber?: number;
}

export type TurnItem =
  | (TurnItemBase & {
      readonly type: 'parent_delegation';
      readonly prompt: string;
      readonly objective: string;
      readonly attachedContext: ReadonlyArray<DelegationContextAttachment>;
      readonly parentThreadId: string;
      readonly parentTitle?: string;
      readonly wavePhase?: string;
      readonly role?: string;
      readonly modelLabel?: string;
    })
  | (TurnItemBase & {
      readonly type: 'user_message';
      readonly messageId: MessageId;
      readonly text: string;
    })
  | (TurnItemBase & {
      readonly type: 'assistant_message';
      readonly messageId: MessageId;
      readonly text: string;
      readonly streaming: boolean;
      readonly textOmitted?: boolean;
    })
  | (TurnItemBase & {
      readonly type: 'reasoning';
      readonly text: string;
      readonly streaming: boolean;
    })
  | (TurnItemBase & {
      readonly type: 'resource_read';
      readonly resourceKind: 'pdf_page' | 'vault_doc' | 'url' | 'file' | 'artifact';
      readonly uri?: string;
      readonly docId?: string;
      readonly pageNumber?: number;
      readonly snippet?: string;
      readonly wordCount?: number;
      readonly metadata?: Readonly<Record<string, unknown>>;
    })
  | (TurnItemBase & {
      readonly type: 'search';
      readonly engine: 'web' | 'academic' | 'vault' | 'hybrid';
      readonly query: string;
      readonly provider?: string;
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
      readonly durationMs?: number;
    })
  | (TurnItemBase & {
      readonly type: 'file_edit' | 'draft_write';
      readonly targetPath: string;
      readonly sectionSlug?: string;
      readonly sectionTitle?: string;
      readonly diff?: string;
      readonly beforeSnippet?: string;
      readonly afterSnippet?: string;
      readonly wordCount?: number;
      readonly changeKind?: 'create' | 'update' | 'delete';
      readonly additions?: number;
      readonly deletions?: number;
    })
  | (TurnItemBase & {
      readonly type: 'tool_call';
      readonly toolName: string;
      readonly input?: unknown;
      readonly output?: unknown;
      readonly callStatus: 'running' | 'completed' | 'failed';
      readonly durationMs?: number;
      readonly error?: string;
    })
  | (TurnItemBase & {
      readonly type: 'question_answer';
      readonly requestId?: string;
      readonly kind?: 'approval' | 'clarification';
      readonly question: string;
      readonly askedBy: string;
      readonly answeredBy?: string;
      readonly answer?: string | null;
      readonly attachments?: ReadonlyArray<OrchestrationChatAttachment>;
      readonly decision?: 'approved' | 'rejected' | 'answered' | 'pending' | null;
    })
  | (TurnItemBase & {
      readonly type: 'proposed_plan';
      readonly planId: PlanId;
      readonly markdown: string;
      readonly streaming: boolean;
    })
  | (TurnItemBase & {
      readonly type: 'command_execution';
      readonly input: string;
      readonly output?: string;
      readonly exitCode?: number | null;
    })
  | (TurnItemBase & {
      readonly type: 'file_change';
      readonly fileName: string;
    })
  | (TurnItemBase & {
      readonly type: 'file_search';
      readonly query: string;
      readonly matches?: ReadonlyArray<string>;
    })
  | (TurnItemBase & {
      readonly type: 'web_search';
      readonly patterns?: ReadonlyArray<string>;
      readonly results?: ReadonlyArray<{ readonly title?: string; readonly url?: string; readonly snippet?: string }>;
    })
  | (TurnItemBase & {
      readonly type: 'dynamic_tool';
      readonly toolName: string;
      readonly input?: Record<string, unknown>;
      readonly output?: unknown;
    })
  | (TurnItemBase & {
      readonly type: 'error';
      readonly failure: OrchestrationProviderFailure;
    })
  | (TurnItemBase & {
      readonly type: 'run_interrupt_result';
      readonly message: string;
    })
  | (TurnItemBase & {
      readonly type: 'checkpoint';
      readonly checkpointId: string;
      readonly files: ReadonlyArray<string>;
    })
  | (TurnItemBase & {
      readonly type: 'handoff';
      readonly strategy: string;
      readonly summary?: string;
    });

export interface PlanArtifact {
  readonly id: PlanId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly kind: 'proposed_plan' | 'research_plan';
  readonly status: 'draft' | 'active' | 'accepted' | 'rejected';
  readonly title: string;
  readonly markdown: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ThreadProjection {
  readonly thread: AppThread;
  readonly runs: ReadonlyArray<{ readonly id: RunId; readonly status: string; readonly ordinal: number }>;
  readonly nodes: ReadonlyArray<ExecutionNode>;
  readonly subagents: ReadonlyArray<SubagentRecord>;
  readonly messages: ReadonlyArray<ConversationMessage>;
  readonly turnItems: ReadonlyArray<TurnItem>;
  readonly plans: ReadonlyArray<PlanArtifact>;
  readonly pendingRequests?: ReadonlyArray<RuntimeRequest>;
}

export type DomainEvent =
  | { readonly type: 'thread.created'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: AppThread }
  | { readonly type: 'thread.updated'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: AppThread }
  | {
      readonly type: 'thread.model-selection-updated';
      readonly threadId: ThreadId;
      readonly occurredAt: string;
      readonly payload: { readonly modelSelection: OrchestrationModelSelection };
    }
  | { readonly type: 'thread.deleted'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: { readonly threadId: ThreadId } }
  | { readonly type: 'node.updated'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: ExecutionNode }
  | { readonly type: 'subagent.updated'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: SubagentRecord }
  | { readonly type: 'message.updated'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: ConversationMessage }
  | { readonly type: 'turn-item.updated'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: TurnItem }
  | { readonly type: 'plan.updated'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: PlanArtifact }
  | { readonly type: 'runtime-request.updated'; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: RuntimeRequest }
  | { readonly type: string; readonly threadId: ThreadId; readonly occurredAt: string; readonly payload: unknown };

export interface ThreadTextDelta {
  readonly kind: 'text-delta';
  readonly sequence: number;
  readonly target: 'message' | 'turn-item' | 'plan';
  readonly id: string;
  readonly mirrorItemId?: string;
  readonly offset: number;
  readonly chunk: string;
  readonly occurredAt: string;
  readonly updatedAt?: string;
  readonly mirrorUpdatedAt?: string;
  readonly done?: true;
}

export interface ThreadSnapshotStreamItem {
  readonly kind: 'snapshot';
  readonly snapshotSequence: number;
  readonly projection: ThreadProjection;
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly latestLocalTurnOrdinal: number;
}

export interface ThreadEventStreamItem {
  readonly kind: 'event';
  readonly sequence: number;
  readonly event: DomainEvent;
}

export interface ThreadSynchronizedStreamItem {
  readonly kind: 'synchronized';
}

export type ThreadStreamItem =
  | ThreadSnapshotStreamItem
  | ThreadEventStreamItem
  | ThreadTextDelta
  | ThreadSynchronizedStreamItem;

export interface SubagentTreeNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly displayName?: string | null;
  readonly role?: string | null;
  readonly subtitle?: string | null;
  readonly currentAction?: string | null;
  readonly model?: string | null;
  readonly status: SubagentDisplayStatus;
  readonly turnCount?: number;
  readonly lastError?: string | null;
  readonly threadId?: ThreadId | null;
  readonly depth: number;
  readonly children: SubagentTreeNode[];
  readonly totalDescendants: number;
  readonly activeDescendants: number;
}
