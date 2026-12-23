import { AsyncLocalStorage } from 'node:async_hooks';
import {
  EFFECT_LANES,
  buildEnqueueEffectQueries,
  lanesForEffects,
  type EffectLane,
  type EffectOutbox,
  type PendingOrchestrationEffect,
} from './EffectOutbox';
import { buildProjectionQueriesForEvent } from './ProjectionStore';
import {
  ProviderCommitBatch,
  type BatchCommitMetrics,
  type StreamPriority,
} from './ProviderCommitBatch';
import type { SqlGuard, SqlQuery, SqliteWorkerClient } from './SqliteWorkerClient';
import type { CommandId, DomainEvent, StoredEvent, ThreadId } from './types';

export interface CommandReceipt {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly commandType: string;
  readonly status: 'accepted' | 'rejected';
  readonly error: string | null;
  readonly processedAt: string;
}

export interface EventCancellationSpec {
  readonly threadId: ThreadId;
  readonly threadIds?: ReadonlyArray<ThreadId>;
  readonly effectTypes: ReadonlyArray<PendingOrchestrationEffect['request']['type']>;
  readonly reason: string;
}

export interface EventSubscriber {
  readonly threadId?: ThreadId;
  readonly onEvents: (events: ReadonlyArray<StoredEvent>) => void;
}

interface PendingBatchTx {
  readonly queries: SqlQuery[];
  readonly pendingEvents: Array<{
    commandId: CommandId | null;
    event: DomainEvent;
    recordedAt: string;
    queryIndex: number;
  }>;
  readonly notifyLanes: Map<EffectLane, number>;
}

export interface EventSinkOptions {
  readonly db: SqliteWorkerClient;
  readonly outbox: EffectOutbox;
  readonly batchingEnabled?: boolean;
  readonly maxBatchEvents?: number;
  readonly maxBatchBytes?: number;
  readonly maxBatchHoldMs?: number;
  readonly isViewed?: (threadId: ThreadId) => boolean;
  readonly onCommitMetrics?: (metrics: BatchCommitMetrics) => void;
}

/**
 * Atomic event + projection + outbox + receipt writer with post-commit PubSub
 * and integrated `ProviderCommitBatch` coalescing before SQLite commit.
 */
export class EventSink {
  private readonly db: SqliteWorkerClient;
  private readonly outbox: EffectOutbox;
  private readonly commitBatch: ProviderCommitBatch;
  private readonly batchContext = new AsyncLocalStorage<PendingBatchTx>();
  private readonly subscribers = new Set<EventSubscriber>();
  private totalPersistedEvents = 0;
  private totalTransactions = 0;

  constructor(options: EventSinkOptions) {
    this.db = options.db;
    this.outbox = options.outbox;
    this.commitBatch = new ProviderCommitBatch({
      enabled: options.batchingEnabled,
      maxEvents: options.maxBatchEvents,
      maxBytes: options.maxBatchBytes,
      maxHoldMs: options.maxBatchHoldMs,
      isViewed: options.isViewed,
      onCommitMetrics: options.onCommitMetrics,
      commitBatch: async (work) => {
        await this.executeProviderBatchTx(work);
      },
      runUnit: async (work) => {
        await this.executeProviderBatchUnit(work);
      },
    });
  }

  getStats() {
    return {
      totalPersistedEvents: this.totalPersistedEvents,
      totalTransactions: this.totalTransactions,
      batch: this.commitBatch.getStats(),
    };
  }

  subscribe(subscriber: EventSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  private publish(events: ReadonlyArray<StoredEvent>): void {
    if (events.length === 0 || this.subscribers.size === 0) return;
    for (const sub of this.subscribers) {
      const relevant = sub.threadId
        ? events.filter((e) => e.threadId === sub.threadId)
        : events;
      if (relevant.length === 0) continue;
      try {
        sub.onEvents(relevant);
      } catch {
        // Subscriber errors must never break the commit pipeline.
      }
    }
  }

  private buildEventQueries(
    events: ReadonlyArray<DomainEvent>,
    commandId: CommandId | null,
    recordedAt: string,
  ): SqlQuery[] {
    const queries: SqlQuery[] = [];
    for (const event of events) {
      const payloadJson = JSON.stringify(event);
      const payloadBytes = Buffer.byteLength(payloadJson, 'utf8');
      queries.push({
        sql: `INSERT INTO orch_events (
                command_id, thread_id, run_id, event_type, payload_json, payload_bytes, occurred_at, recorded_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          commandId,
          event.threadId,
          event.runId ?? null,
          event.type,
          payloadJson,
          payloadBytes,
          event.occurredAt,
          recordedAt,
        ],
        returnsRows: false,
      });
      queries.push(...buildProjectionQueriesForEvent(event));
    }
    return queries;
  }

  private async executeProviderBatchUnit(work: () => Promise<void>): Promise<void> {
    const activeBatch = this.batchContext.getStore();
    if (!activeBatch) {
      await work();
      return;
    }
    const qLen = activeBatch.queries.length;
    const eLen = activeBatch.pendingEvents.length;
    const savedLanes = new Map(activeBatch.notifyLanes);
    try {
      await work();
    } catch (err) {
      activeBatch.queries.length = qLen;
      activeBatch.pendingEvents.length = eLen;
      activeBatch.notifyLanes.clear();
      for (const [k, v] of savedLanes) activeBatch.notifyLanes.set(k, v);
      throw err;
    }
  }

  private async executeProviderBatchTx(work: () => Promise<void>): Promise<void> {
    const tx: PendingBatchTx = {
      queries: [],
      pendingEvents: [],
      notifyLanes: new Map(),
    };
    await this.batchContext.run(tx, work);
    if (tx.queries.length === 0) return;

    const batchResult = await this.db.batch(tx.queries, { atomic: true });
    this.totalTransactions += 1;

    // Extract assigned AUTOINCREMENT sequence numbers from each event's exact INSERT query index.
    const stored: StoredEvent[] = [];
    for (const entry of tx.pendingEvents) {
      const insertRes = batchResult.results[entry.queryIndex];
      const seq = Number(insertRes?.lastInsertRowid ?? 0);
      stored.push({
        sequence: seq,
        commandId: entry.commandId,
        threadId: entry.event.threadId,
        event: entry.event,
        recordedAt: entry.recordedAt,
      });
    }

    this.totalPersistedEvents += stored.length;
    for (const [lane, cnt] of tx.notifyLanes) {
      this.outbox.notifyAvailable([lane], cnt);
    }
    this.publish(stored);
  }

  /**
   * Persists events (and optional outbox effects + optimistic SQL guards) atomically.
   * When called inside `ProviderCommitBatch`, buffers into the shared batch transaction!
   */
  async write(input: {
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<DomainEvent>;
    readonly effects?: ReadonlyArray<PendingOrchestrationEffect>;
    readonly guards?: ReadonlyArray<SqlGuard>;
  }): Promise<{ readonly committed: boolean; readonly storedEvents: ReadonlyArray<StoredEvent> }> {
    const effects = input.effects ?? [];
    if (input.events.length === 0 && effects.length === 0) {
      return { committed: true, storedEvents: [] };
    }
    const recordedAt = new Date().toISOString();
    const commandId = input.commandId ?? null;

    const activeBatch = this.batchContext.getStore();
    if (activeBatch && !input.guards?.length) {
      for (const event of input.events) {
        const queryIndex = activeBatch.queries.length;
        activeBatch.queries.push(...this.buildEventQueries([event], commandId, recordedAt));
        activeBatch.pendingEvents.push({ commandId, event, recordedAt, queryIndex });
      }
      if (effects.length > 0) {
        activeBatch.queries.push(...buildEnqueueEffectQueries(effects, recordedAt));
        for (const eff of effects) {
          for (const lane of lanesForEffects([eff])) {
            activeBatch.notifyLanes.set(lane, (activeBatch.notifyLanes.get(lane) ?? 0) + 1);
          }
        }
      }
      return { committed: true, storedEvents: [] };
    }

    const queries = this.buildEventQueries(input.events, commandId, recordedAt);
    if (effects.length > 0) {
      queries.push(...buildEnqueueEffectQueries(effects, recordedAt));
    }

    const res = await this.db.batch(queries, { atomic: true, guards: input.guards });
    if (!res.committed) {
      return { committed: false, storedEvents: [] };
    }
    this.totalTransactions += 1;

    const stored: StoredEvent[] = [];
    let qIdx = 0;
    for (const event of input.events) {
      const seq = Number(res.results[qIdx]?.lastInsertRowid ?? 0);
      qIdx += 1 + buildProjectionQueriesForEvent(event).length;
      stored.push({
        sequence: seq,
        commandId,
        threadId: event.threadId,
        event,
        recordedAt,
      });
    }
    this.totalPersistedEvents += stored.length;

    if (effects.length > 0) {
      const counts = new Map<EffectLane, number>();
      for (const eff of effects) {
        for (const lane of lanesForEffects([eff])) {
          counts.set(lane, (counts.get(lane) ?? 0) + 1);
        }
      }
      for (const [lane, cnt] of counts) {
        this.outbox.notifyAvailable([lane], cnt);
      }
    }
    this.publish(stored);
    return { committed: true, storedEvents: stored };
  }

  async writeWithEffects(input: {
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<DomainEvent>;
    readonly effects: ReadonlyArray<PendingOrchestrationEffect>;
    readonly guards?: ReadonlyArray<SqlGuard>;
  }): Promise<ReadonlyArray<StoredEvent>> {
    const res = await this.write(input);
    return res.storedEvents;
  }

  async writeIfRunCurrent(input: {
    readonly commandId?: CommandId;
    readonly threadId: ThreadId;
    readonly runId: string;
    readonly activeAttemptId: string;
    readonly expectedStatus: string;
    readonly events: ReadonlyArray<DomainEvent>;
    readonly effects?: ReadonlyArray<PendingOrchestrationEffect>;
  }): Promise<{ readonly committed: boolean; readonly storedEvents: ReadonlyArray<StoredEvent> }> {
    return this.write({
      commandId: input.commandId,
      events: input.events,
      effects: input.effects,
      guards: [
        {
          sql: 'SELECT status FROM orch_runs WHERE thread_id = ? AND run_id = ?',
          params: [input.threadId, input.runId],
          mode: 'equals',
          column: 'status',
          value: input.expectedStatus,
        },
        {
          sql: 'SELECT active_attempt_id FROM orch_runs WHERE thread_id = ? AND run_id = ?',
          params: [input.threadId, input.runId],
          mode: 'equals',
          column: 'active_attempt_id',
          value: input.activeAttemptId,
        },
      ],
    });
  }

  async writeIfProviderThreadOwner(input: {
    readonly commandId?: CommandId;
    readonly providerThreadId: string;
    readonly expectedLastRunOrdinal: number;
    readonly events: ReadonlyArray<DomainEvent>;
  }): Promise<{ readonly committed: boolean; readonly storedEvents: ReadonlyArray<StoredEvent> }> {
    return this.write({
      commandId: input.commandId,
      events: input.events,
      guards: [
        {
          sql: 'SELECT last_run_ordinal FROM orch_provider_threads WHERE provider_thread_id = ?',
          params: [input.providerThreadId],
          mode: 'equals',
          column: 'last_run_ordinal',
          value: input.expectedLastRunOrdinal,
        },
      ],
    });
  }

  async commitCommand(input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly acceptedAt: string;
    readonly events: ReadonlyArray<DomainEvent>;
    readonly effects: ReadonlyArray<PendingOrchestrationEffect>;
    readonly cancelUnsettledEffects?: EventCancellationSpec;
  }): Promise<{
    readonly receipt: CommandReceipt;
    readonly storedEvents: ReadonlyArray<StoredEvent>;
    readonly committed: boolean;
    readonly cancelledEffectIds: ReadonlyArray<string>;
  }> {
    return this.commitBatch.barrier(
      async () => {
        const queries: SqlQuery[] = [
          {
            sql: `INSERT INTO orch_command_receipts (command_id, thread_id, command_type, status, error, processed_at)
                  VALUES (?, ?, ?, 'accepted', NULL, ?)`,
            params: [input.commandId, input.threadId, input.commandType, input.acceptedAt],
            returnsRows: false,
          },
        ];

        const eventQueries = this.buildEventQueries(input.events, input.commandId, input.acceptedAt);
        const eventStartIdx = queries.length;
        queries.push(...eventQueries);

        if (input.effects.length > 0) {
          queries.push(...buildEnqueueEffectQueries(input.effects, input.acceptedAt));
        }

        const res = await this.db.batch(queries, {
          atomic: true,
          guards: [
            {
              sql: 'SELECT 1 FROM orch_command_receipts WHERE command_id = ?',
              params: [input.commandId],
              mode: 'not_exists',
            },
          ],
        });

        if (!res.committed) {
          const existing = await this.db.get<{
            command_id: string;
            thread_id: string;
            command_type: string;
            status: 'accepted' | 'rejected';
            error: string | null;
            processed_at: string;
          }>(
            'SELECT * FROM orch_command_receipts WHERE command_id = ?',
            [input.commandId],
            { fromWriter: true },
          );
          return {
            receipt: existing
              ? {
                  commandId: existing.command_id,
                  threadId: existing.thread_id,
                  commandType: existing.command_type,
                  status: existing.status,
                  error: existing.error,
                  processedAt: existing.processed_at,
                }
              : {
                  commandId: input.commandId,
                  threadId: input.threadId,
                  commandType: input.commandType,
                  status: 'accepted',
                  error: null,
                  processedAt: input.acceptedAt,
                },
            storedEvents: [],
            committed: false,
            cancelledEffectIds: [],
          };
        }

        this.totalTransactions += 1;
        const stored: StoredEvent[] = [];
        let qIdx = eventStartIdx;
        for (const event of input.events) {
          const seq = Number(res.results[qIdx]?.lastInsertRowid ?? 0);
          qIdx += 1 + buildProjectionQueriesForEvent(event).length;
          stored.push({
            sequence: seq,
            commandId: input.commandId,
            threadId: event.threadId,
            event,
            recordedAt: input.acceptedAt,
          });
        }
        this.totalPersistedEvents += stored.length;

        let cancelledEffectIds: string[] = [];
        if (input.cancelUnsettledEffects) {
          const excludeIds = input.effects.map((e) => e.id);
          cancelledEffectIds = await this.outbox.cancelUnsettled({
            ...input.cancelUnsettledEffects,
            ...(excludeIds.length > 0 ? { excludeEffectIds: excludeIds } : {}),
          });
        }

        if (input.effects.length > 0) {
          const counts = new Map<EffectLane, number>();
          for (const eff of input.effects) {
            for (const lane of lanesForEffects([eff])) {
              counts.set(lane, (counts.get(lane) ?? 0) + 1);
            }
          }
          for (const [lane, cnt] of counts) {
            this.outbox.notifyAvailable([lane], cnt);
          }
        }

        this.publish(stored);

        return {
          receipt: {
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            status: 'accepted',
            error: null,
            processedAt: input.acceptedAt,
          },
          storedEvents: stored,
          committed: true,
          cancelledEffectIds,
        };
      },
      [input.threadId],
      'command',
    );
  }

  async commitRejectedCommand(input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly rejectedAt: string;
    readonly error: string;
  }): Promise<CommandReceipt> {
    await this.db.run(
      `INSERT OR IGNORE INTO orch_command_receipts (command_id, thread_id, command_type, status, error, processed_at)
       VALUES (?, ?, ?, 'rejected', ?, ?)`,
      [input.commandId, input.threadId, input.commandType, input.error.slice(0, 2000), input.rejectedAt],
    );
    return {
      commandId: input.commandId,
      threadId: input.threadId,
      commandType: input.commandType,
      status: 'rejected',
      error: input.error,
      processedAt: input.rejectedAt,
    };
  }

  /**
   * Routes provider events through `ProviderCommitBatch` so streaming text/snapshot updates
   * are coalesced BEFORE hitting SQLite.
   */
  async consumeProviderEvents<A extends { readonly type: string }>(
    source: AsyncIterable<A>,
    process: (event: A) => Promise<void>,
    options?: {
      readonly priority?: StreamPriority;
      readonly canBatch?: (event: A) => boolean;
      readonly afterEvent?: () => Promise<boolean>;
    },
  ): Promise<void> {
    await this.commitBatch.consume(source, process, options);
  }

  async flushBatches(): Promise<void> {
    await this.commitBatch.flush();
  }

  notifyAllLanes(): void {
    this.outbox.notifyAvailable(EFFECT_LANES, 1);
  }

  close(): void {
    this.commitBatch.close();
    this.subscribers.clear();
  }
}
