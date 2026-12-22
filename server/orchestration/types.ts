import type { LlmProviderId } from '../../src/council/types';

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
export type CheckpointId = string;
export type CheckpointScopeId = string;
export type RuntimeRequestId = string;

export type ProviderDriverKind = LlmProviderId | 'byok';

export type RuntimeMode = 'read_only' | 'supervised' | 'auto_research' | 'full_access';
export type ProviderInteractionMode = 'plan' | 'default';

export interface ModelSelection {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly provider?: LlmProviderId;
  readonly thinkingLevel?: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface ThreadTokenUsageSnapshot {
  readonly usedTokens: number;
  readonly maxTokens?: number;
  readonly autoCompactThreshold?: number;
  readonly updatedAt?: string;
}

export interface ChatAttachment {
  readonly id: string;
  readonly type: 'image' | 'file';
  readonly name: string;
  readonly mimeType?: string;
  readonly path?: string;
  readonly byteLength?: number;
}

export type OrchestrationProviderFailureClass =
  | 'usage_limit'
  | 'provider_error'
  | 'transport_error'
  | 'permission_error'
  | 'validation_error'
  | 'unknown';

export interface OrchestrationProviderFailure {
  readonly class: OrchestrationProviderFailureClass;
  readonly message: string;
  readonly code: string | null;
  readonly retryable: boolean | null;
  readonly resetAt?: string;
  readonly verificationUrl?: string;
}

export interface OrchestrationProviderRetry {
  readonly attempt: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number | null;
  readonly nextRetryAt?: string | null;
}

export interface ProviderCapabilities {
  readonly supportsStreaming: boolean;
  readonly supportsHotModelSwitch: boolean;
  readonly supportsFork: boolean;
  readonly supportsRollback: boolean;
  readonly supportsHistoryInjection: boolean;
  readonly supportsSteering: boolean;
  readonly supportsSubagents: boolean;
  readonly supportsCompaction: boolean;
  readonly maxContextTokens?: number;
}

export interface ProviderSessionCapabilities extends ProviderCapabilities {
  readonly negotiatedModel?: string;
}

export type ProviderSessionStatus =
  | 'starting'
  | 'ready'
  | 'running'
  | 'waiting'
  | 'stopped'
  | 'error';

export interface ProviderSession {
  readonly id: ProviderSessionId;
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly status: ProviderSessionStatus;
  readonly cwd: string | null;
  readonly capabilities: ProviderSessionCapabilities;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly lastError?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface NativeThreadRef {
  readonly nativeId: string;
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
}

export interface ProviderThread {
  readonly id: ProviderThreadId;
  readonly appThreadId: ThreadId | null;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly nativeThreadRef: NativeThreadRef | null;
  readonly status: 'active' | 'idle' | 'broken' | 'archived';
  readonly contextUsage: ThreadTokenUsageSnapshot | null;
  readonly lastRunOrdinal: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ProviderTurnStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export interface ProviderTurn {
  readonly id: ProviderTurnId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly runId: RunId | null;
  readonly runAttemptId: RunAttemptId | null;
  readonly nodeId: NodeId | null;
  readonly ordinal: number;
  readonly status: ProviderTurnStatus;
  readonly nativeTurnId?: string | null;
  readonly tokenUsage?: {
    readonly usedTokens: number;
    readonly maxTokens?: number;
    readonly promptTokens?: number;
    readonly completionTokens?: number;
    readonly cachedTokens?: number;
    readonly updatedAt: string;
  } | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export type ExecutionNodeStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export interface ExecutionNode {
  readonly id: NodeId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly parentNodeId: NodeId | null;
  readonly kind: 'root_turn' | 'subagent_turn' | 'tool_call' | 'delegation';
  readonly label: string;
  readonly status: ExecutionNodeStatus;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export type SubagentStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type SubagentSource =
  | 'deep_research'
  | 'fast_research'
  | 'storm'
  | 'delegate_task'
  | 'manual';

export interface ThreadLineage {
  readonly parentThreadId: ThreadId | null;
  readonly rootThreadId: ThreadId;
  readonly depth: number;
  readonly source: SubagentSource;
  readonly spawnedByNodeId?: NodeId | null;
  readonly parentTitle?: string | null;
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
  readonly provider?: LlmProviderId | null;
  readonly role?: string | null;
  readonly wavePhase?: string | null;
  readonly lineage?: ThreadLineage | null;
  readonly status: SubagentStatus | 'interrupted';
  readonly result: string | null;
  readonly currentActionPreview?: string | null;
  readonly interactive?: boolean;
  readonly pendingRequestId?: RuntimeRequestId | null;
  readonly pendingRequestKind?: 'approval' | 'user_input' | null;
  readonly pendingRequestPrompt?: string | null;
  readonly childCount?: number;
  readonly workCount?: number;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface SubagentThreadSummary {
  readonly id: NodeId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly role: string | null;
  readonly wavePhase: string | null;
  readonly lineage: ThreadLineage;
  readonly model: string;
  readonly modelLabel: string | null;
  readonly provider: LlmProviderId | null;
  readonly status: SubagentStatus;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
  readonly currentActionPreview: string | null;
  readonly interactive: boolean;
  readonly childCount: number;
  readonly workCount: number;
  readonly pendingRequestId: RuntimeRequestId | null;
  readonly pendingRequestKind: 'approval' | 'user_input' | null;
  readonly pendingRequestPrompt: string | null;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
}

export interface SubagentFamilyCounts {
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

export function toSubagentStatus(
  status: ThreadStatus | SubagentRecord['status'] | string,
): SubagentStatus {
  switch (status) {
    case 'running':
      return 'running';
    case 'waiting':
      return 'waiting';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
    case 'interrupted':
      return 'cancelled';
    case 'queued':
    case 'idle':
    case 'starting':
    default:
      return 'queued';
  }
}

export interface ConversationMessage {
  readonly id: MessageId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  readonly streaming: boolean;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly createdBy: 'user' | 'agent' | 'system';
  readonly creationSource: 'ui' | 'api' | 'delegation' | 'server' | 'handoff';
  readonly senderThreadId?: ThreadId | null;
  readonly scheduledTaskId?: string | null;
  readonly context?: string | null;
  readonly usageLimitResume?: boolean;
  readonly compactionCommand?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type TurnItemStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export interface TurnItemBase {
  readonly id: TurnItemId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly providerThreadId: ProviderThreadId | null;
  readonly providerTurnId: ProviderTurnId | null;
  readonly nativeItemRef: string | null;
  readonly parentItemId: TurnItemId | null;
  readonly ordinal: number;
  readonly status: TurnItemStatus;
  readonly title: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface UserMessageTurnItem extends TurnItemBase {
  readonly type: 'user_message';
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly senderThreadId?: ThreadId | null;
  readonly usageLimitResume?: boolean;
}

export interface AssistantMessageTurnItem extends TurnItemBase {
  readonly type: 'assistant_message';
  readonly messageId: MessageId;
  readonly text: string;
  readonly streaming: boolean;
  readonly textOmitted?: boolean;
}

export interface ReasoningTurnItem extends TurnItemBase {
  readonly type: 'reasoning';
  readonly text: string;
  readonly streaming: boolean;
}

export interface ProposedPlanTurnItem extends TurnItemBase {
  readonly type: 'proposed_plan';
  readonly planId: PlanId;
  readonly markdown: string;
  readonly streaming: boolean;
}

export interface CommandExecutionTurnItem extends TurnItemBase {
  readonly type: 'command_execution';
  readonly input: string;
  readonly output?: string;
  readonly exitCode?: number | null;
}

export interface FileChangeTurnItem extends TurnItemBase {
  readonly type: 'file_change';
  readonly fileName: string;
  readonly changes?: ReadonlyArray<{ readonly path: string; readonly kind?: string }>;
}

export interface FileSearchTurnItem extends TurnItemBase {
  readonly type: 'file_search';
  readonly query: string;
  readonly matches?: ReadonlyArray<string>;
}

export interface WebSearchTurnItem extends TurnItemBase {
  readonly type: 'web_search';
  readonly patterns?: ReadonlyArray<string>;
  readonly results?: ReadonlyArray<{ readonly title?: string; readonly url?: string; readonly snippet?: string }>;
}

export interface DynamicToolTurnItem extends TurnItemBase {
  readonly type: 'dynamic_tool';
  readonly toolName: string;
  readonly input?: Record<string, unknown>;
  readonly output?: unknown;
}

export interface ErrorTurnItem extends TurnItemBase {
  readonly type: 'error';
  readonly failure: OrchestrationProviderFailure;
  readonly retry?: OrchestrationProviderRetry;
}

export interface InterruptResultTurnItem extends TurnItemBase {
  readonly type: 'run_interrupt_result';
  readonly message: string;
}

export interface CheckpointTurnItem extends TurnItemBase {
  readonly type: 'checkpoint';
  readonly checkpointId: CheckpointId;
  readonly files: ReadonlyArray<string>;
}

export interface HandoffTurnItem extends TurnItemBase {
  readonly type: 'handoff';
  readonly strategy: ContextHandoff['strategy'];
  readonly summary?: string;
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

export interface ParentDelegationTurnItem extends TurnItemBase {
  readonly type: 'parent_delegation';
  readonly prompt: string;
  readonly objective: string;
  readonly attachedContext: ReadonlyArray<DelegationContextAttachment>;
  readonly parentThreadId: ThreadId;
  readonly parentTitle?: string | null;
  readonly wavePhase?: string | null;
  readonly role?: string | null;
  readonly modelLabel?: string | null;
}

export interface ResourceReadTurnItem extends TurnItemBase {
  readonly type: 'resource_read';
  readonly resourceKind: 'pdf_page' | 'vault_doc' | 'url' | 'file' | 'artifact';
  readonly uri?: string | null;
  readonly docId?: string | null;
  readonly pageNumber?: number | null;
  readonly snippet?: string | null;
  readonly wordCount?: number | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SearchSourceEntry {
  readonly title: string;
  readonly url: string;
  readonly domain?: string;
  readonly snippet?: string;
  readonly doi?: string;
  readonly evidenceId?: string;
  readonly year?: number;
}

export interface SearchTurnItem extends TurnItemBase {
  readonly type: 'search';
  readonly engine: 'web' | 'academic' | 'vault' | 'hybrid';
  readonly query: string;
  readonly provider?: string | null;
  readonly resultCount: number;
  readonly sources: ReadonlyArray<SearchSourceEntry>;
  readonly durationMs?: number | null;
}

export interface FileEditTurnItem extends TurnItemBase {
  readonly type: 'file_edit' | 'draft_write';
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
}

export interface ToolCallTurnItem extends TurnItemBase {
  readonly type: 'tool_call';
  readonly toolName: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly output?: unknown;
  readonly callStatus: 'running' | 'completed' | 'failed';
  readonly durationMs?: number | null;
  readonly error?: string | null;
}

export interface QuestionAnswerTurnItem extends TurnItemBase {
  readonly type: 'question_answer';
  readonly requestId?: RuntimeRequestId | null;
  readonly kind?: 'approval' | 'clarification';
  readonly question: string;
  readonly askedBy: string;
  readonly answeredBy?: string | null;
  readonly answer?: string | null;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly decision?: 'approved' | 'rejected' | 'answered' | 'pending' | null;
}

export type TurnItem =
  | UserMessageTurnItem
  | AssistantMessageTurnItem
  | ReasoningTurnItem
  | ProposedPlanTurnItem
  | CommandExecutionTurnItem
  | FileChangeTurnItem
  | FileSearchTurnItem
  | WebSearchTurnItem
  | DynamicToolTurnItem
  | ErrorTurnItem
  | InterruptResultTurnItem
  | CheckpointTurnItem
  | HandoffTurnItem
  | ParentDelegationTurnItem
  | ResourceReadTurnItem
  | SearchTurnItem
  | FileEditTurnItem
  | ToolCallTurnItem
  | QuestionAnswerTurnItem;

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

export interface PendingBackgroundTask {
  readonly taskId: string;
  readonly kind: string;
  readonly label?: string;
  readonly startedAt: string;
}

export interface RuntimeRequest {
  readonly id: RuntimeRequestId;
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerTurnId: ProviderTurnId | null;
  readonly kind: 'approval' | 'user_input';
  readonly prompt: string;
  readonly status: 'pending' | 'resolved' | 'cancelled';
  readonly decision?: string | null;
  readonly response?: unknown;
  readonly sourceThreadId?: ThreadId | null;
  readonly sourceThreadTitle?: string | null;
  readonly sourceWavePhase?: string | null;
  readonly bubbledFromChild?: boolean;
  readonly options?: ReadonlyArray<string>;
  readonly askedBy?: string | null;
  readonly answeredBy?: string | null;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HistoricalMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly itemId: TurnItemId;
  readonly providerThreadId: ProviderThreadId | null;
  readonly status: TurnItemStatus;
  readonly kind: TurnItem['type'];
  readonly runStatus?: RunStatus;
  readonly usageLimitResume?: boolean;
  readonly compactionCommand?: boolean;
}

export interface ContextHandoff {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly sourceThreadId: ThreadId;
  readonly targetRunId: RunId;
  readonly transferId: string | null;
  readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
  readonly toProviderThreadId: ProviderThreadId;
  readonly fromProviderInstanceId: ProviderInstanceId;
  readonly toProviderInstanceId: ProviderInstanceId;
  readonly strategy:
    | 'legacy_import'
    | 'fork_delta'
    | 'delta_since_target_last_seen'
    | 'full_thread_summary'
    | 'side_chat_context';
  readonly coveredRunOrdinals: { readonly from: number; readonly to: number };
  readonly context: string;
  readonly messages: ReadonlyArray<HistoricalMessage>;
  readonly omittedItemIds: ReadonlyArray<string>;
  readonly omittedItems: number;
  readonly estimatedTokens: number;
  readonly byteLength: number;
  readonly summary?: string;
  readonly createdAt: string;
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

export interface LimitRecoveryState {
  readonly runId: RunId;
  readonly resetAt: string;
  readonly autoResume: boolean;
  readonly snooze?: boolean;
  readonly requestId?: string;
}

export interface ForkedFromRef {
  readonly type: 'run' | 'thread';
  readonly threadId: ThreadId;
  readonly runId?: RunId;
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
  readonly lineage?: ThreadLineage | null;
  readonly wavePhase?: string | null;
  readonly modelLabel?: string | null;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly currentActionPreview?: string | null;
  readonly interactive?: boolean;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Always null for read-only research subagents (zero Git worktree overhead). */
  readonly worktreePath: string | null;
  readonly activeProviderThreadId: ProviderThreadId | null;
  readonly activeRunId: RunId | null;
  readonly lastRunOrdinal: number;
  readonly forkedFrom: ForkedFromRef | null;
  readonly historyOrigin?: 'native' | 'legacy_import' | null;
  readonly lastErrorClass?: OrchestrationProviderFailureClass | null;
  readonly usageLimitResetAt?: string | null;
  readonly limitRecovery?: LimitRecoveryState | null;
  readonly refusedContinuationOfRunId?: RunId | null;
  readonly snoozedUntil?: string | null;
  readonly settledOverride?: 'settled' | null;
  readonly archivedAt?: string | null;
  readonly budgetCapUsd?: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled'
  | 'rolled_back';

export interface Run {
  readonly id: RunId;
  readonly threadId: ThreadId;
  readonly ordinal: number;
  readonly status: RunStatus;
  readonly messageId: MessageId;
  readonly modelSelection: ModelSelection;
  readonly activeAttemptId: RunAttemptId | null;
  readonly rootNodeId: NodeId | null;
  readonly delegatedCompletion?: string | null;
  readonly failure?: OrchestrationProviderFailure | null;
  readonly requestedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface RunAttempt {
  readonly id: RunAttemptId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly status: RunStatus;
  readonly providerSessionId: ProviderSessionId | null;
  readonly providerThreadId: ProviderThreadId | null;
  readonly nativeThreadId: string | null;
  readonly rootNodeId: NodeId | null;
  readonly failure?: OrchestrationProviderFailure | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface VisibleTurnItemRow {
  readonly visibility: 'local' | 'inherited';
  readonly sourceThreadId: ThreadId;
  readonly item: TurnItem;
}

export interface ThreadProjection {
  readonly thread: AppThread;
  readonly runs: ReadonlyArray<Run>;
  readonly attempts: ReadonlyArray<RunAttempt>;
  readonly providerSessions: ReadonlyArray<ProviderSession>;
  readonly providerThreads: ReadonlyArray<ProviderThread>;
  readonly providerTurns: ReadonlyArray<ProviderTurn>;
  readonly nodes: ReadonlyArray<ExecutionNode>;
  readonly subagents: ReadonlyArray<SubagentRecord>;
  readonly messages: ReadonlyArray<ConversationMessage>;
  readonly turnItems: ReadonlyArray<TurnItem>;
  readonly visibleTurnItems: ReadonlyArray<VisibleTurnItemRow>;
  readonly plans: ReadonlyArray<PlanArtifact>;
  readonly handoffs: ReadonlyArray<ContextHandoff>;
  readonly runtimeRequests: ReadonlyArray<RuntimeRequest>;
}

export type DomainEvent =
  | {
      readonly type: 'thread.created';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: AppThread;
    }
  | {
      readonly type: 'thread.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: AppThread;
    }
  | {
      readonly type: 'thread.runtime-mode-updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: {
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode?: ProviderInteractionMode;
      };
    }
  | {
      readonly type: 'thread.model-selection-updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: { readonly modelSelection: ModelSelection };
    }
  | {
      readonly type: 'thread.deleted';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: { readonly threadId: ThreadId };
    }
  | {
      readonly type: 'run.created';
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly occurredAt: string;
      readonly payload: Run;
    }
  | {
      readonly type: 'run.updated';
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly occurredAt: string;
      readonly payload: Run;
    }
  | {
      readonly type: 'run-attempt.created';
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly occurredAt: string;
      readonly payload: RunAttempt;
    }
  | {
      readonly type: 'run-attempt.updated';
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly occurredAt: string;
      readonly payload: RunAttempt;
    }
  | {
      readonly type: 'provider-session.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: ProviderSession;
    }
  | {
      readonly type: 'provider-thread.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: ProviderThread;
    }
  | {
      readonly type: 'provider-turn.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: ProviderTurn;
    }
  | {
      readonly type: 'node.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: ExecutionNode;
    }
  | {
      readonly type: 'subagent.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: SubagentRecord;
    }
  | {
      readonly type: 'message.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: ConversationMessage;
    }
  | {
      readonly type: 'turn-item.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: TurnItem;
    }
  | {
      readonly type: 'plan.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: PlanArtifact;
    }
  | {
      readonly type: 'handoff.recorded';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: ContextHandoff;
    }
  | {
      readonly type: 'runtime-request.updated';
      readonly threadId: ThreadId;
      readonly runId?: RunId | null;
      readonly occurredAt: string;
      readonly payload: RuntimeRequest;
    };

export interface StoredEvent {
  readonly sequence: number;
  readonly commandId: CommandId | null;
  readonly threadId: ThreadId;
  readonly event: DomainEvent;
  readonly recordedAt: string;
}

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
  readonly historyGapCursor?: string;
  readonly turnItemsOmitLocalVisible?: true;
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

export type OrchestrationCommand =
  | {
      readonly type: 'thread.create';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly councilId: string;
      readonly title: string;
      readonly modelSelection: ModelSelection;
      readonly runtimeMode?: RuntimeMode;
      readonly interactionMode?: ProviderInteractionMode;
      readonly parentThreadId?: ThreadId | null;
      readonly delegated?: boolean;
      readonly role?: string | null;
      readonly brief?: string | null;
      readonly lineage?: ThreadLineage | null;
      readonly wavePhase?: string | null;
      readonly modelLabel?: string | null;
      readonly interactive?: boolean;
      readonly budgetCapUsd?: number | null;
    }
  | {
      readonly type: 'message.dispatch';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
      readonly text: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly modelSelection?: ModelSelection;
      readonly dispatchMode?: { readonly type: 'start_immediately' | 'queue_after_active' };
      readonly createdBy?: 'user' | 'agent' | 'system';
      readonly creationSource?: 'ui' | 'api' | 'delegation' | 'server' | 'handoff';
      readonly usageLimitContinuationOfRunId?: RunId;
      readonly usageLimitRecoveryRequestId?: string;
    }
  | {
      readonly type: 'thread.interrupt';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly reason?: string;
      readonly cascadeChildren?: boolean;
      readonly wavePhase?: string;
    }
  | {
      readonly type: 'thread.steer';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
      readonly text: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly modelSelection?: ModelSelection;
    }
  | {
      readonly type: 'runtime-request.respond';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly requestId: RuntimeRequestId;
      readonly decision: 'approved' | 'rejected' | 'answered';
      readonly response?: string;
      readonly answeredBy?: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
    }
  | {
      readonly type: 'thread.force-stop';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly reason?: string;
    }
  | {
      readonly type: 'thread.model.switch';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly modelSelection: ModelSelection;
    }
  | {
      readonly type: 'thread.metadata.update';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly title?: string;
      readonly limitRecovery?: LimitRecoveryState | null;
      readonly snoozedUntil?: string | null;
      readonly settledOverride?: 'settled' | null;
    }
  | {
      readonly type: 'thread.fork';
      readonly commandId: CommandId;
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly upToRunId?: RunId;
      readonly title?: string;
      readonly modelSelection?: ModelSelection;
    }
  | {
      readonly type: 'thread.rollback';
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly targetRunOrdinal: number;
    };
