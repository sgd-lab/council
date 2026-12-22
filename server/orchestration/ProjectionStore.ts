import type { SqlQuery, SqliteWorkerClient } from './SqliteWorkerClient';
import type {
  AppThread,
  ContextHandoff,
  ConversationMessage,
  DomainEvent,
  ExecutionNode,
  PlanArtifact,
  ProviderSession,
  ProviderThread,
  ProviderTurn,
  Run,
  RunAttempt,
  RunId,
  RuntimeRequest,
  StoredEvent,
  SubagentRecord,
  ThreadId,
  ThreadProjection,
  TurnItem,
  VisibleTurnItemRow,
} from './types';
import type { LimitRecoveryCandidate } from './usageLimitRecovery';

export const ORCHESTRATION_PROJECTION_SCHEMA_VERSION = 1;

export function emptyProjection(thread: AppThread): ThreadProjection {
  return {
    thread,
    runs: [],
    attempts: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    nodes: [],
    subagents: [],
    messages: [],
    turnItems: [],
    visibleTurnItems: [],
    plans: [],
    handoffs: [],
    runtimeRequests: [],
  };
}

/**
 * Generates SQLite upsert/update statements to keep materialized projection tables
 * in sync atomically inside the EventSink write transaction.
 */
export function buildProjectionQueriesForEvent(event: DomainEvent): SqlQuery[] {
  const now = event.occurredAt;
  switch (event.type) {
    case 'thread.created':
    case 'thread.updated': {
      const t = event.payload;
      return [
        {
          sql: `INSERT INTO orch_threads (
                  thread_id, council_id, parent_thread_id, delegated, status,
                  runtime_mode, interaction_mode, last_run_ordinal, active_run_id,
                  last_error_class, usage_limit_reset_at, archived_at, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET
                  council_id = excluded.council_id,
                  parent_thread_id = excluded.parent_thread_id,
                  delegated = excluded.delegated,
                  status = excluded.status,
                  runtime_mode = excluded.runtime_mode,
                  interaction_mode = excluded.interaction_mode,
                  last_run_ordinal = excluded.last_run_ordinal,
                  active_run_id = excluded.active_run_id,
                  last_error_class = excluded.last_error_class,
                  usage_limit_reset_at = excluded.usage_limit_reset_at,
                  archived_at = excluded.archived_at,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            t.id,
            t.councilId,
            t.parentThreadId,
            t.delegated ? 1 : 0,
            t.status,
            t.runtimeMode,
            t.interactionMode,
            t.lastRunOrdinal,
            t.activeRunId,
            t.lastErrorClass ?? null,
            t.usageLimitResetAt ?? null,
            t.archivedAt ?? null,
            JSON.stringify(t),
            t.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'thread.runtime-mode-updated':
    case 'thread.model-selection-updated':
      // Callers emit the full `thread.updated` alongside these; projection is updated there.
      return [];

    case 'thread.deleted': {
      const tid = event.payload.threadId;
      return [
        { sql: 'DELETE FROM orch_runtime_requests WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_fork_source_runs WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_handoffs WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_plans WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_turn_items WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_messages WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_subagents WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_nodes WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_provider_turns WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_provider_threads WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_provider_sessions WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_run_attempts WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_runs WHERE thread_id = ?', params: [tid], returnsRows: false },
        { sql: 'DELETE FROM orch_threads WHERE thread_id = ?', params: [tid], returnsRows: false },
      ];
    }

    case 'run.created':
    case 'run.updated': {
      const r = event.payload;
      return [
        {
          sql: `INSERT INTO orch_runs (
                  run_id, thread_id, ordinal, status, message_id, active_attempt_id, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(run_id) DO UPDATE SET
                  ordinal = excluded.ordinal,
                  status = excluded.status,
                  message_id = excluded.message_id,
                  active_attempt_id = excluded.active_attempt_id,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            r.id,
            r.threadId,
            r.ordinal,
            r.status,
            r.messageId,
            r.activeAttemptId,
            JSON.stringify(r),
            r.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'run-attempt.created':
    case 'run-attempt.updated': {
      const a = event.payload;
      return [
        {
          sql: `INSERT INTO orch_run_attempts (
                  attempt_id, thread_id, run_id, ordinal, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(attempt_id) DO UPDATE SET
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            a.id,
            a.threadId,
            a.runId,
            a.ordinal,
            a.status,
            JSON.stringify(a),
            a.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'provider-session.updated': {
      const s = event.payload;
      return [
        {
          sql: `INSERT INTO orch_provider_sessions (
                  provider_session_id, thread_id, provider_instance_id, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(provider_session_id) DO UPDATE SET
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            s.id,
            s.threadId,
            s.providerInstanceId,
            s.status,
            JSON.stringify(s),
            s.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'provider-thread.updated': {
      const pt = event.payload;
      return [
        {
          sql: `INSERT INTO orch_provider_threads (
                  provider_thread_id, thread_id, app_thread_id, provider_instance_id,
                  native_id, last_run_ordinal, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(provider_thread_id) DO UPDATE SET
                  app_thread_id = excluded.app_thread_id,
                  native_id = excluded.native_id,
                  last_run_ordinal = excluded.last_run_ordinal,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            pt.id,
            event.threadId,
            pt.appThreadId,
            pt.providerInstanceId,
            pt.nativeThreadRef?.nativeId ?? null,
            pt.lastRunOrdinal,
            JSON.stringify(pt),
            pt.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'provider-turn.updated': {
      const pt = event.payload;
      return [
        {
          sql: `INSERT INTO orch_provider_turns (
                  provider_turn_id, thread_id, provider_thread_id, run_id, ordinal, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(provider_turn_id) DO UPDATE SET
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            pt.id,
            pt.threadId,
            pt.providerThreadId,
            pt.runId,
            pt.ordinal,
            pt.status,
            JSON.stringify(pt),
            pt.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'node.updated': {
      const n = event.payload;
      return [
        {
          sql: `INSERT INTO orch_nodes (
                  node_id, thread_id, run_id, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(node_id) DO UPDATE SET
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [n.id, n.threadId, n.runId, n.status, JSON.stringify(n), n.updatedAt || now],
          returnsRows: false,
        },
      ];
    }

    case 'subagent.updated': {
      const sa = event.payload;
      return [
        {
          sql: `INSERT INTO orch_subagents (
                  subagent_id, thread_id, child_thread_id, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(subagent_id) DO UPDATE SET
                  child_thread_id = excluded.child_thread_id,
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            sa.id,
            sa.threadId,
            sa.childThreadId,
            sa.status,
            JSON.stringify(sa),
            sa.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'message.updated': {
      const m = event.payload;
      return [
        {
          sql: `INSERT INTO orch_messages (
                  message_id, thread_id, run_id, created_at, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(message_id) DO UPDATE SET
                  run_id = excluded.run_id,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            m.id,
            m.threadId,
            m.runId,
            m.createdAt,
            JSON.stringify(m),
            m.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'turn-item.updated': {
      const item = event.payload;
      return [
        {
          sql: `INSERT INTO orch_turn_items (
                  item_id, thread_id, run_id, ordinal, item_type, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id) DO UPDATE SET
                  ordinal = excluded.ordinal,
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [
            item.id,
            item.threadId,
            item.runId,
            item.ordinal,
            item.type,
            item.status,
            JSON.stringify(item),
            item.updatedAt || now,
          ],
          returnsRows: false,
        },
      ];
    }

    case 'plan.updated': {
      const p = event.payload;
      return [
        {
          sql: `INSERT INTO orch_plans (
                  plan_id, thread_id, run_id, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(plan_id) DO UPDATE SET
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [p.id, p.threadId, p.runId, p.status, JSON.stringify(p), p.updatedAt || now],
          returnsRows: false,
        },
      ];
    }

    case 'handoff.recorded': {
      const h = event.payload;
      return [
        {
          sql: `INSERT OR REPLACE INTO orch_handoffs (
                  handoff_id, thread_id, target_run_id, created_at, data_json
                ) VALUES (?, ?, ?, ?, ?)`,
          params: [h.id, h.threadId, h.targetRunId, h.createdAt, JSON.stringify(h)],
          returnsRows: false,
        },
      ];
    }

    case 'runtime-request.updated': {
      const rr = event.payload;
      const storageId = rr.bubbledFromChild ? `${rr.id}::${rr.threadId}` : rr.id;
      return [
        {
          sql: `INSERT INTO orch_runtime_requests (
                  request_id, thread_id, status, data_json, updated_at
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(request_id) DO UPDATE SET
                  thread_id = excluded.thread_id,
                  status = excluded.status,
                  data_json = excluded.data_json,
                  updated_at = excluded.updated_at`,
          params: [storageId, rr.threadId, rr.status, JSON.stringify(rr), rr.updatedAt || now],
          returnsRows: false,
        },
      ];
    }
  }
}

function parseJsonRows<T>(rows: ReadonlyArray<Record<string, unknown>>): Array<T> {
  return rows.map((r) => JSON.parse(String(r.data_json)) as T);
}

export class ProjectionStore {
  private readonly db: SqliteWorkerClient;

  constructor(db: SqliteWorkerClient) {
    this.db = db;
  }

  async getThread(threadId: ThreadId, fromWriter = false): Promise<AppThread | null> {
    const row = await this.db.get<{ data_json: string }>(
      'SELECT data_json FROM orch_threads WHERE thread_id = ?',
      [threadId],
      { fromWriter },
    );
    return row ? (JSON.parse(row.data_json) as AppThread) : null;
  }

  async listThreads(options?: {
    readonly councilId?: string;
    readonly parentThreadId?: ThreadId;
    readonly includeArchived?: boolean;
    readonly limit?: number;
  }): Promise<Array<AppThread>> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options?.councilId) {
      clauses.push('council_id = ?');
      params.push(options.councilId);
    }
    if (options?.parentThreadId !== undefined) {
      clauses.push('parent_thread_id = ?');
      params.push(options.parentThreadId);
    }
    if (!options?.includeArchived) {
      clauses.push('archived_at IS NULL');
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, options?.limit ?? 250));
    params.push(limit);
    const rows = await this.db.all<{ data_json: string }>(
      `SELECT data_json FROM orch_threads ${where} ORDER BY updated_at DESC LIMIT ?`,
      params,
    );
    return parseJsonRows<AppThread>(rows);
  }

  async getChildThreads(parentThreadId: ThreadId, fromWriter = false): Promise<Array<AppThread>> {
    const rows = await this.db.all<{ data_json: string }>(
      'SELECT data_json FROM orch_threads WHERE parent_thread_id = ? ORDER BY updated_at ASC',
      [parentThreadId],
      { fromWriter },
    );
    return parseJsonRows<AppThread>(rows);
  }

  async getRuns(threadId: ThreadId, fromWriter = false): Promise<Array<Run>> {
    const rows = await this.db.all<{ data_json: string }>(
      'SELECT data_json FROM orch_runs WHERE thread_id = ? ORDER BY ordinal ASC',
      [threadId],
      { fromWriter },
    );
    return parseJsonRows<Run>(rows);
  }

  async getRun(threadId: ThreadId, runId: RunId, fromWriter = false): Promise<Run | null> {
    const row = await this.db.get<{ data_json: string }>(
      'SELECT data_json FROM orch_runs WHERE thread_id = ? AND run_id = ?',
      [threadId, runId],
      { fromWriter },
    );
    return row ? (JSON.parse(row.data_json) as Run) : null;
  }

  async getThreadProjection(threadId: ThreadId, fromWriter = false): Promise<ThreadProjection | null> {
    const thread = await this.getThread(threadId, fromWriter);
    if (!thread) return null;

    const [
      runRows,
      attemptRows,
      sessionRows,
      pThreadRows,
      pTurnRows,
      nodeRows,
      subagentRows,
      msgRows,
      itemRows,
      planRows,
      handoffRows,
      rreqRows,
    ] = await Promise.all([
      this.db.all('SELECT data_json FROM orch_runs WHERE thread_id = ? ORDER BY ordinal ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_run_attempts WHERE thread_id = ? ORDER BY ordinal ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_provider_sessions WHERE thread_id = ? ORDER BY updated_at DESC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_provider_threads WHERE thread_id = ? ORDER BY updated_at ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_provider_turns WHERE thread_id = ? ORDER BY ordinal ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_nodes WHERE thread_id = ? ORDER BY updated_at ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_subagents WHERE thread_id = ? ORDER BY updated_at ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_messages WHERE thread_id = ? ORDER BY created_at ASC, message_id ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_turn_items WHERE thread_id = ? ORDER BY ordinal ASC, item_id ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_plans WHERE thread_id = ? ORDER BY updated_at ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_handoffs WHERE thread_id = ? ORDER BY created_at ASC', [threadId], { fromWriter }),
      this.db.all('SELECT data_json FROM orch_runtime_requests WHERE thread_id = ? ORDER BY updated_at ASC', [threadId], { fromWriter }),
    ]);

    const turnItems = parseJsonRows<TurnItem>(itemRows);
    const visibleTurnItems: VisibleTurnItemRow[] = turnItems.map((item) => ({
      visibility: item.threadId === threadId ? 'local' : 'inherited',
      sourceThreadId: item.threadId,
      item,
    }));

    return {
      thread,
      runs: parseJsonRows<Run>(runRows),
      attempts: parseJsonRows<RunAttempt>(attemptRows),
      providerSessions: parseJsonRows<ProviderSession>(sessionRows),
      providerThreads: parseJsonRows<ProviderThread>(pThreadRows),
      providerTurns: parseJsonRows<ProviderTurn>(pTurnRows),
      nodes: parseJsonRows<ExecutionNode>(nodeRows),
      subagents: parseJsonRows<SubagentRecord>(subagentRows),
      messages: parseJsonRows<ConversationMessage>(msgRows),
      turnItems,
      visibleTurnItems,
      plans: parseJsonRows<PlanArtifact>(planRows),
      handoffs: parseJsonRows<ContextHandoff>(handoffRows),
      runtimeRequests: parseJsonRows<RuntimeRequest>(rreqRows),
    };
  }

  async recordForkSourceRuns(threadId: ThreadId, runIds: ReadonlyArray<RunId>): Promise<void> {
    if (runIds.length === 0) return;
    await this.db.batch(
      runIds.map((runId) => ({
        sql: 'INSERT OR IGNORE INTO orch_fork_source_runs (thread_id, run_id) VALUES (?, ?)',
        params: [threadId, runId],
        returnsRows: false,
      })),
      { atomic: true },
    );
  }

  async getForkSourceRunIds(threadId: ThreadId): Promise<Array<RunId>> {
    const rows = await this.db.all<{ run_id: string }>(
      'SELECT run_id FROM orch_fork_source_runs WHERE thread_id = ?',
      [threadId],
    );
    return rows.map((r) => r.run_id);
  }

  async getHandoffItems(
    threadId: ThreadId,
    runIds: ReadonlyArray<RunId | null>,
  ): Promise<Array<TurnItem>> {
    const nonNull = runIds.filter((id): id is RunId => id !== null);
    const includeNull = runIds.some((id) => id === null);
    if (nonNull.length === 0 && !includeNull) return [];
    const clauses: string[] = [];
    const params: Array<string> = [threadId];
    if (nonNull.length > 0) {
      clauses.push(`run_id IN (${nonNull.map(() => '?').join(',')})`);
      params.push(...nonNull);
    }
    if (includeNull) {
      clauses.push('run_id IS NULL');
    }
    const rows = await this.db.all<{ data_json: string }>(
      `SELECT data_json FROM orch_turn_items
       WHERE thread_id = ? AND (${clauses.join(' OR ')})
       ORDER BY ordinal ASC, item_id ASC`,
      params,
    );
    return parseJsonRows<TurnItem>(rows);
  }

  async getLimitRecoveryCandidates(): Promise<Array<LimitRecoveryCandidate>> {
    const rows = await this.db.all<{ data_json: string }>(
      `SELECT data_json FROM orch_threads
       WHERE status = 'failed'
         AND last_error_class = 'usage_limit'
         AND usage_limit_reset_at IS NOT NULL
         AND archived_at IS NULL`,
    );
    const out: LimitRecoveryCandidate[] = [];
    for (const thread of parseJsonRows<AppThread>(rows)) {
      const runs = await this.getRuns(thread.id);
      const latestRun = runs[runs.length - 1] ?? null;
      const pendingReq = await this.db.get<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM orch_runtime_requests WHERE thread_id = ? AND status = 'pending'`,
        [thread.id],
      );
      out.push({
        id: thread.id,
        status: thread.status,
        lastErrorClass: thread.lastErrorClass ?? null,
        latestRunId: latestRun?.id ?? null,
        latestRunCompletedAt: latestRun?.completedAt ?? null,
        latestRunRequestedAt: latestRun?.requestedAt ?? null,
        usageLimitResetAt: thread.usageLimitResetAt ?? null,
        archivedAt: thread.archivedAt ?? null,
        settledOverride: thread.settledOverride ?? null,
        hasPendingRuntimeRequest: Number(pendingReq?.cnt ?? 0) > 0,
        limitRecovery: thread.limitRecovery ?? null,
        refusedContinuationOfRunId: thread.refusedContinuationOfRunId ?? null,
        snoozedUntil: thread.snoozedUntil ?? null,
        updatedAt: thread.updatedAt,
      });
    }
    return out;
  }

  async getLatestSequence(threadId?: ThreadId): Promise<number> {
    const row = threadId
      ? await this.db.get<{ max_seq: number | null }>(
          'SELECT MAX(sequence) AS max_seq FROM orch_events WHERE thread_id = ?',
          [threadId],
          { fromWriter: true },
        )
      : await this.db.get<{ max_seq: number | null }>(
          'SELECT MAX(sequence) AS max_seq FROM orch_events',
          [],
          { fromWriter: true },
        );
    return Number(row?.max_seq ?? 0);
  }

  async getReplayStats(input: {
    readonly threadId: ThreadId;
    readonly afterSequence: number;
    readonly throughSequence: number;
    readonly maxEvents: number;
  }): Promise<{ readonly eventCount: number; readonly rawPayloadBytes: number }> {
    const row = await this.db.get<{ cnt: number; total_bytes: number | null }>(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(payload_bytes), 0) AS total_bytes
       FROM (
         SELECT payload_bytes FROM orch_events
         WHERE thread_id = ? AND sequence > ? AND sequence <= ?
         ORDER BY sequence ASC
         LIMIT ?
       )`,
      [input.threadId, input.afterSequence, input.throughSequence, input.maxEvents + 1],
      { fromWriter: true },
    );
    return {
      eventCount: Number(row?.cnt ?? 0),
      rawPayloadBytes: Number(row?.total_bytes ?? 0),
    };
  }

  async readEvents(input: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    readonly throughSequence?: number;
    readonly limit?: number;
  }): Promise<Array<StoredEvent>> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.threadId) {
      clauses.push('thread_id = ?');
      params.push(input.threadId);
    }
    if (input.afterSequence !== undefined) {
      clauses.push('sequence > ?');
      params.push(input.afterSequence);
    }
    if (input.throughSequence !== undefined) {
      clauses.push('sequence <= ?');
      params.push(input.throughSequence);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = input.limit !== undefined ? Math.max(1, Math.floor(input.limit)) : 500;
    params.push(limit);
    const rows = await this.db.all<{
      sequence: number;
      command_id: string | null;
      thread_id: string;
      payload_json: string;
      recorded_at: string;
    }>(
      `SELECT sequence, command_id, thread_id, payload_json, recorded_at
       FROM orch_events ${where}
       ORDER BY sequence ASC
       LIMIT ?`,
      params,
      { fromWriter: true },
    );
    return rows.map((r) => ({
      sequence: Number(r.sequence),
      commandId: r.command_id,
      threadId: r.thread_id,
      event: JSON.parse(r.payload_json) as DomainEvent,
      recordedAt: r.recorded_at,
    }));
  }
}
