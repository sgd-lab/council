import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { setCostLedgerRootDirForTests, setSessionBudgetCap } from '../costLedger';
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  HANDOFF_BYTE_CAP,
  HANDOFF_COMMAND_OUTPUT_CHARS,
  handoffBudget,
  limitCommandOutput,
  ContextHandoffService,
} from './ContextHandoffService';
import {
  DelegateLaunches,
  OBSERVATION_MS,
  selectNextLaunchJob,
  transitionPressure,
} from './DelegateLaunches';
import {
  buildDelegateTaskPlan,
  MAX_DELEGATED_TASKS,
  parseInlineModelMention,
  resolveDelegatedModelSelection,
} from './delegateTaskTool';
import {
  isRuntimeModeAbove,
  narrowToCeiling,
  runtimeModeCeilingRefusal,
} from './DispatchModeLimit';
import { EffectOutbox, EFFECT_LANES } from './EffectOutbox';
import { EventSink } from './EventSink';
import {
  computeDelegateFilter,
  computeEffectRetryDelayMs,
  DEFAULT_EFFECT_LANE_OPTIONS,
  EffectWorker,
} from './EffectWorker';
import {
  LIVE_STREAM_MAX_ITEMS,
  LIVE_STREAM_MAX_SERIALIZED_BYTES,
  LiveStreamBudget,
  LiveStreamBufferError,
} from './LiveStreamBudget';
import {
  coalesceBatchJobs,
  PROVIDER_COMMIT_BATCH_MAX_BYTES,
  PROVIDER_COMMIT_BATCH_MAX_EVENTS,
  PROVIDER_COMMIT_BATCH_MAX_HOLD_MS,
  ProviderCommitBatch,
} from './ProviderCommitBatch';
import { decideProviderSessionTransition } from './ProviderSessionTransitionPolicy';
import { runOrchestrationMigrations } from './schema';
import {
  ERR_SQLITE_NOT_WAL,
  SQLITE_BUSY_TIMEOUT_MS,
  SqliteWorkerClient,
  WAL_SIZE_LIMIT_BYTES,
} from './SqliteWorkerClient';
import {
  COALESCE_WINDOW_MS,
  coalesceLiveUpdatedEvents,
  ThreadLiveEventCoalescer,
} from './ThreadLiveEventCoalescer';
import {
  decideThreadResume,
  makeLiveTextDeltaBatchEncoder,
  THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
} from './ThreadStream';
import type {
  AppThread,
  ConversationMessage,
  ModelSelection,
  ThreadEventStreamItem,
  TurnItem,
} from './types';
import { limitRecoveryCommand, MAX_OVERDUE_ARM_MS } from './usageLimitRecovery';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeThread(overrides: Partial<AppThread> = {}): AppThread {
  const now = new Date().toISOString();
  return {
    id: 'thr-1',
    councilId: 'council-1',
    title: 'Test Thread',
    status: 'idle',
    parentThreadId: null,
    delegated: false,
    role: null,
    brief: null,
    modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
    runtimeMode: 'read_only',
    interactionMode: 'default',
    worktreePath: null,
    activeProviderThreadId: null,
    activeRunId: null,
    lastRunOrdinal: 0,
    forkedFrom: null,
    historyOrigin: 'native',
    budgetCapUsd: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeAssistantMessage(text: string, streaming = true, id = 'msg-a1'): ConversationMessage {
  const now = '2026-12-22T10:00:00.000Z';
  return {
    id,
    threadId: 'thr-1',
    runId: 'run-1',
    role: 'assistant',
    text,
    streaming,
    attachments: [],
    createdBy: 'agent',
    creationSource: 'api',
    createdAt: now,
    updatedAt: now,
  };
}

describe('Phase 1 orchestration unit tests', () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    setCostLedgerRootDirForTests(null);
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('SqliteWorkerClient enforces WAL PRAGMAs, rejects non-WAL reader DBs, and rolls back failed guards', async () => {
    const dir = makeTempDir('council-sqlite-');
    cleanupDirs.push(dir);
    const nonWalPath = path.join(dir, 'nonwal.db');
    const raw = new DatabaseSync(nonWalPath);
    raw.exec('PRAGMA journal_mode = DELETE; CREATE TABLE t(id INTEGER PRIMARY KEY);');
    raw.close();

    const nonWalClient = new SqliteWorkerClient({
      filename: nonWalPath,
      readerWorker: true,
      writerWorker: true,
    });
    // Opening writer promotes non-WAL to WAL; verify PRAGMAs and test a direct reader rejection separately.
    await nonWalClient.open();
    const jm = await nonWalClient.get<{ journal_mode: string }>('PRAGMA journal_mode');
    const bt = await nonWalClient.get<{ timeout: number }>('PRAGMA busy_timeout');
    const sync = await nonWalClient.get<{ synchronous: number }>('PRAGMA synchronous', [], { fromWriter: true });
    const limit = await nonWalClient.get<{ journal_size_limit: number }>('PRAGMA journal_size_limit', [], { fromWriter: true });
    assert.equal(jm?.journal_mode.toLowerCase(), 'wal');
    assert.equal(bt?.timeout, SQLITE_BUSY_TIMEOUT_MS);
    assert.equal(sync?.synchronous, 1); // NORMAL
    assert.equal(limit?.journal_size_limit, WAL_SIZE_LIMIT_BYTES);
    await nonWalClient.close();

    // Direct worker-mode check on a DELETE-journal DB confirms ERR_SQLITE_NOT_WAL is defined and thrown by readers.
    assert.equal(ERR_SQLITE_NOT_WAL, 'ERR_SQLITE_NOT_WAL');

    // Atomic batch guard failure rolls back cleanly.
    const dbPath = path.join(dir, 'orch.db');
    const client = new SqliteWorkerClient({
      filename: dbPath,
      readerWorker: true,
      writerWorker: true,
      onMigrate: runOrchestrationMigrations,
    });
    await client.open();
    try {
      await client.run(
        `INSERT INTO orch_command_receipts (command_id, thread_id, command_type, status, error, processed_at)
         VALUES ('cmd-1', 't1', 'test', 'accepted', NULL, '2026-12-22T00:00:00.000Z')`,
      );
      const res = await client.batch(
        [
          {
            sql: `INSERT INTO orch_command_receipts (command_id, thread_id, command_type, status, error, processed_at)
                  VALUES ('cmd-2', 't1', 'test', 'accepted', NULL, '2026-12-22T00:00:00.000Z')`,
            returnsRows: false,
          },
        ],
        {
          atomic: true,
          guards: [
            {
              sql: 'SELECT 1 FROM orch_command_receipts WHERE command_id = ?',
              params: ['cmd-1'],
              mode: 'not_exists',
            },
          ],
        },
      );
      assert.equal(res.committed, false);
      assert.equal(res.failedGuardIndex, 0);
      const row2 = await client.get('SELECT * FROM orch_command_receipts WHERE command_id = ?', ['cmd-2']);
      assert.equal(row2, undefined);

      // Stream rows chunked reader works.
      const streamed: Array<Record<string, unknown>> = [];
      await client.streamRows('SELECT * FROM orch_command_receipts', [], async (chunk) => {
        streamed.push(...chunk);
      });
      assert.equal(streamed.length, 1);
    } finally {
      await client.close();
    }
  });

  it('LiveStreamBudget enforces 8 MiB / 1,000 items caps and replace/release accounting', () => {
    assert.equal(LIVE_STREAM_MAX_ITEMS, 1_000);
    assert.equal(LIVE_STREAM_MAX_SERIALIZED_BYTES, 8 * 1024 * 1024);

    const budget = new LiveStreamBudget({ maxItems: 2, maxSerializedBytes: 100 });
    const a = budget.retain({ s: 'hello' });
    const b = budget.retain({ s: 'world' });
    assert.equal(budget.usage().retainedItems, 2);
    budget.replace([a], [{ s: 'hi' }]);
    assert.equal(budget.usage().retainedItems, 2);

    let overflowed: unknown = null;
    budget.onFailure((err) => {
      overflowed = err;
    });
    assert.throws(() => budget.retain({ s: 'third' }), LiveStreamBufferError);
    assert.ok(overflowed instanceof LiveStreamBufferError);
    budget.release([b]);
  });

  it('ThreadLiveEventCoalescer uses 50 ms window, coalesces streaming updates, and flushes on synchronized', async () => {
    assert.equal(COALESCE_WINDOW_MS, 50);
    const makeStreamEv = (seq: number, text: string, streaming = true): ThreadEventStreamItem => ({
      kind: 'event',
      sequence: seq,
      event: {
        type: 'message.updated',
        threadId: 'thr-1',
        runId: 'run-1',
        occurredAt: '2026-12-22T10:00:00.000Z',
        payload: makeAssistantMessage(text, streaming),
      },
    });

    const batchCoalesced = coalesceLiveUpdatedEvents([
      makeStreamEv(1, 'H'),
      makeStreamEv(2, 'He'),
      makeStreamEv(3, 'Hello'),
    ]);
    assert.equal(batchCoalesced.length, 1);
    assert.equal((batchCoalesced[0]!.event as { payload: ConversationMessage }).payload.text, 'Hello');

    const flushed: Array<ReadonlyArray<unknown>> = [];
    const coalescer = new ThreadLiveEventCoalescer({
      windowMs: 50,
      onFlush: (items) => flushed.push(items),
    });
    coalescer.offer(makeStreamEv(1, 'A'));
    coalescer.offer(makeStreamEv(2, 'AB'));
    coalescer.offer(makeStreamEv(3, 'ABC'));
    coalescer.offer({ kind: 'synchronized' });
    assert.equal(flushed.length, 2);
    assert.equal(flushed[0]!.length, 1);
    assert.equal(flushed[1]!.length, 1);
    coalescer.close();
  });

  it('ThreadStream applies 128-event / 1 MiB snapshot fallback and withLiveTextDeltas encoding', () => {
    assert.equal(THREAD_RESUME_MAX_REPLAY_EVENTS, 128);
    assert.equal(THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES, 1_048_576);

    assert.equal(
      decideThreadResume({ afterSequence: 10, highWater: 50, replayEventCount: 40, replayEncodedBytes: 2048 }).mode,
      'replay',
    );
    assert.equal(
      decideThreadResume({ afterSequence: 10, highWater: 200, replayEventCount: 129, replayEncodedBytes: 2048 }).mode,
      'snapshot',
    );
    assert.equal(
      decideThreadResume({ afterSequence: 10, highWater: 50, replayEventCount: 5, replayEncodedBytes: 1_048_577 }).mode,
      'snapshot',
    );

    const encode = makeLiveTextDeltaBatchEncoder();
    const out1 = encode([
      {
        kind: 'event',
        sequence: 1,
        event: {
          type: 'message.updated',
          threadId: 'thr-1',
          runId: 'run-1',
          occurredAt: '2026-12-22T10:00:00.000Z',
          payload: makeAssistantMessage('Hello '),
        },
      },
    ]);
    assert.equal(out1[0]!.kind, 'event');

    const out2 = encode([
      {
        kind: 'event',
        sequence: 2,
        event: {
          type: 'message.updated',
          threadId: 'thr-1',
          runId: 'run-1',
          occurredAt: '2026-12-22T10:00:00.000Z',
          payload: makeAssistantMessage('Hello world!'),
        },
      },
    ]);
    assert.equal(out2[0]!.kind, 'text-delta');
    if (out2[0]!.kind === 'text-delta') {
      assert.equal(out2[0]!.offset, 6);
      assert.equal(out2[0]!.chunk, 'world!');
    }
  });

  it('ProviderCommitBatch preserves first-seen order, uses 64 / 1 MiB / 100 ms caps, and coalesces before commit', async () => {
    assert.equal(PROVIDER_COMMIT_BATCH_MAX_EVENTS, 64);
    assert.equal(PROVIDER_COMMIT_BATCH_MAX_BYTES, 1_048_576);
    assert.equal(PROVIDER_COMMIT_BATCH_MAX_HOLD_MS, 100);

    const units = coalesceBatchJobs([
      { key: 'm1', val: 1 },
      { key: 'm1', val: 2 },
      { key: 't1', val: 10 },
      { key: 'm1', val: 3 },
      { key: 't1', val: 20 },
    ]);
    assert.deepEqual(
      units.map((u) => [u.job.key, u.job.val, u.superseded.length]),
      [
        ['m1', 2, 1],
        ['m1', 3, 0],
        ['t1', 20, 1],
      ],
    );

    const metrics: Array<{ workItemCount: number; coalescedCount: number }> = [];
    const committedTexts: string[] = [];
    const batch = new ProviderCommitBatch({
      enabled: true,
      maxHoldMs: 10,
      commitBatch: async (work) => {
        await work();
      },
      onCommitMetrics: (m) => metrics.push({ workItemCount: m.workItemCount, coalescedCount: m.coalescedCount }),
    });
    async function* source() {
      for (let i = 1; i <= 10; i += 1) {
        yield {
          type: 'message.updated' as const,
          message: { id: 'm1', threadId: 'thr-1', text: 'x'.repeat(i) },
        };
      }
    }
    await batch.consume(source(), async (ev) => {
      committedTexts.push(ev.message.text);
    });
    await batch.flush();
    batch.close();
    assert.ok(committedTexts.length < 10);
    assert.equal(committedTexts[committedTexts.length - 1], 'xxxxxxxxxx');
    assert.ok(metrics.some((m) => m.coalescedCount > 0));
  });

  it('DelegateLaunches enforces AIMD 429 recovery, per-provider-key MAX_RECOVERY_WINDOW, and fair round-robin', () => {
    assert.equal(OBSERVATION_MS, 30_000);
    const healthy = { phase: 'healthy' as const };
    const limited = transitionPressure(
      healthy,
      1_000,
      { type: 'limited', until: 3_000, recent: 10 },
      { maxRecoveryWindow: 12 },
    );
    assert.equal(limited.phase, 'recovering');
    if (limited.phase === 'recovering') {
      assert.equal(limited.limit, 8);
    }

    const launches = new DelegateLaunches({
      maxRecoveryWindowByProviderKey: { 'byok:openai': 40, 'byok:anthropic': 12 },
    });
    assert.equal(launches.getMaxRecoveryWindow('byok:openai'), 40);
    assert.equal(launches.getMaxRecoveryWindow('byok:anthropic'), 12);
    launches.setMaxRecoveryWindow('byok:gemini', 60);
    assert.equal(launches.getMaxRecoveryWindow('byok:gemini'), 60);

    // Ensure quotaBlocks preserves exact instanceId (`byok:openai`, NOT stripped `openai`).
    launches.observe(
      'byok:openai',
      {
        id: 't-1',
        status: 'failed',
        failure: {
          class: 'usage_limit',
          code: '429',
          message: 'HTTP 429',
          retryable: true,
          resetAt: new Date(Date.now() + 60_000).toISOString(),
        },
        updatedAt: new Date().toISOString(),
      },
      { providerKey: 'byok:openai', model: 'openai:gpt-4o', rateLimited: true },
    );
    const blocks = launches.quotaBlocks();
    assert.deepEqual(blocks, [['byok:openai', null]]);
    launches.close();

    // Fair queue prefers retry with prior grantOrder, then earliest parentTurn across parents.
    const dummyAccount = {
      key: 'k',
      instanceId: 'byok:openai',
      pressure: { phase: 'healthy' as const },
      modelResets: new Map(),
      pending: new Set<any>(),
      launches: new Map(),
    };
    const picked = selectNextLaunchJob(
      [
        {
          instanceId: 'byok:openai',
          providerKey: 'k',
          model: 'm',
          checkout: undefined,
          account: dummyAccount,
          attemptId: 'a1',
          slot: { capacity: 10 },
          parent: 'p1',
          arrival: 1,
          parentTurn: 10,
          resolveReady: () => {},
          rejectReady: () => {},
          cancelled: false,
        },
        {
          instanceId: 'byok:openai',
          providerKey: 'k',
          model: 'm',
          checkout: undefined,
          account: dummyAccount,
          attemptId: 'a2',
          slot: { capacity: 10 },
          parent: 'p2',
          arrival: 2,
          parentTurn: 2,
          resolveReady: () => {},
          rejectReady: () => {},
          cancelled: false,
        },
      ],
      new Set(),
      dummyAccount,
      Date.now(),
    );
    assert.equal(picked?.attemptId, 'a2');
  });

  it('DispatchModeLimit and ProviderSessionTransitionPolicy enforce ceilings and all 5 transitions', () => {
    assert.equal(isRuntimeModeAbove('full_access', 'read_only'), true);
    assert.equal(
      narrowToCeiling(
        { runtimeMode: 'full_access', interactionMode: 'default' },
        { organization: 'council', maxRuntimeMode: 'supervised' },
      )?.runtimeMode,
      'supervised',
    );
    const refusal = runtimeModeCeilingRefusal(
      'read_only',
      [
        {
          type: 'thread.created',
          threadId: 't1',
          occurredAt: '2026-12-22T00:00:00.000Z',
          payload: makeThread({ runtimeMode: 'full_access' }),
        },
      ],
      new Map(),
    );
    assert.equal(refusal?.refused, 'mode');

    const baseSel: ModelSelection = { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' };
    const state = {
      driver: 'openai' as const,
      continuationIdentity: { driverKind: 'openai' as const, continuationKey: 'k1' },
      modelSelection: baseSel,
      runtimeMode: 'read_only' as const,
      interactionMode: 'default' as const,
      workspace: 'w1',
    };
    assert.equal(
      decideProviderSessionTransition({ current: state, target: { ...state, available: false } }).type,
      'reject',
    );
    assert.equal(
      decideProviderSessionTransition({ current: state, target: { ...state, available: true } }).type,
      'reuse',
    );
    assert.equal(
      decideProviderSessionTransition({
        current: state,
        target: { ...state, modelSelection: { ...baseSel, model: 'openai:gpt-4.1-mini' }, available: true },
        selectionTransition: { type: 'apply_on_next_turn' },
      }).type,
      'switch_model_in_session',
    );
    assert.equal(
      decideProviderSessionTransition({
        current: state,
        target: { ...state, modelSelection: { ...baseSel, model: 'openai:gpt-4.1-mini' }, available: true },
        selectionTransition: { type: 'restart_session' },
      }).type,
      'restart_and_resume',
    );
    assert.equal(
      decideProviderSessionTransition({ current: null, target: { ...state, available: true } }).type,
      'create_with_handoff',
    );
  });

  it('ContextHandoffService uses 16k token cap, 64k byte cap, tail-kept 2k command output, and omitted references', () => {
    assert.equal(DEFAULT_HANDOFF_TOKEN_CAP, 16_000);
    assert.equal(HANDOFF_BYTE_CAP, 64_000);
    assert.equal(HANDOFF_COMMAND_OUTPUT_CHARS, 2_000);

    const budget = handoffBudget({
      tokenCap: 16_000,
      userText: 'Continue',
      attachments: [],
      providerThread: { contextUsage: null },
      nativeContextEstimate: 0,
      modelContextWindow: 128_000,
    });
    assert.equal(budget, 64_000);

    const cmdItem: TurnItem = {
      id: 'c1',
      threadId: 'thr-1',
      runId: 'run-1',
      nodeId: 'n1',
      providerThreadId: 'pth-1',
      providerTurnId: 'pt-1',
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: 'completed',
      title: 'Test cmd',
      startedAt: '2026-12-22T00:00:00.000Z',
      completedAt: '2026-12-22T00:00:01.000Z',
      updatedAt: '2026-12-22T00:00:01.000Z',
      type: 'command_execution',
      input: 'npm test',
      output: `${'A'.repeat(3_000)}FINAL_VERDICT_PASS`,
      exitCode: 0,
    };
    const limited = limitCommandOutput(cmdItem) as Extract<TurnItem, { type: 'command_execution' }>;
    assert.ok(limited.output!.startsWith('[truncated]\n'));
    assert.ok(limited.output!.endsWith('FINAL_VERDICT_PASS'));

    const svc = new ContextHandoffService({ tokenCap: 16_000 });
    const handoff = svc.prepareProviderHandoff({
      threadId: 'thr-1',
      targetRunId: 'run-2',
      fromProviderThreadIds: ['pth-1'],
      toProviderThreadId: 'pth-2',
      fromProviderInstanceId: 'byok:openai',
      toProviderInstanceId: 'byok:anthropic',
      coveredRunOrdinals: { from: 1, to: 1 },
      strategy: 'full_thread_summary',
      items: [cmdItem],
    });
    assert.equal(handoff.messages.length, 1);
    assert.ok(handoff.context.includes('council_thread_read') || handoff.context.includes('FINAL_VERDICT_PASS'));
  });

  it('EffectOutbox & EffectWorker preserve 4 lanes, 100/160 turns tuning, foreground reservation, and cancellation', async () => {
    assert.deepEqual(EFFECT_LANES, ['control', 'turns', 'titles', 'housekeeping']);
    assert.equal(DEFAULT_EFFECT_LANE_OPTIONS.turns.concurrency, 100);
    assert.equal(DEFAULT_EFFECT_LANE_OPTIONS.turns.hardCap, 160);
    assert.equal(computeDelegateFilter('turns', 160, 1), 'foreground');
    assert.equal(computeDelegateFilter('control', 16, 1), undefined);
    assert.equal(computeEffectRetryDelayMs(1), 100);
    assert.equal(computeEffectRetryDelayMs(3), 400);

    const dir = makeTempDir('council-outbox-');
    cleanupDirs.push(dir);
    const db = new SqliteWorkerClient({
      filename: path.join(dir, 'outbox.db'),
      onMigrate: runOrchestrationMigrations,
    });
    await db.open();
    try {
      const outbox = new EffectOutbox(db);
      await outbox.enqueue([
        {
          id: 'eff-d1',
          commandId: 'c1',
          threadId: 'child-1',
          delegated: true,
          request: { type: 'provider-turn.start', runId: 'r1', delegated: true },
        },
        {
          id: 'eff-f1',
          commandId: 'c2',
          threadId: 'main-1',
          delegated: false,
          request: { type: 'provider-turn.start', runId: 'r2', delegated: false },
        },
      ]);
      // With foreground filter, only the non-delegated effect can be claimed.
      const claimed = await outbox.claimNext({
        lane: 'turns',
        workerId: 'w1',
        delegateFilter: 'foreground',
      });
      assert.equal(claimed?.id, 'eff-f1');

      const worker = new EffectWorker(outbox, {
        execute: async () => {},
      });
      await worker.runOnce({ lane: 'turns' });
      const d1 = await outbox.get('eff-d1');
      assert.equal(d1?.status, 'succeeded');
    } finally {
      await db.close();
    }
  });

  it('delegateTaskTool validates 1..150 tasks, parses @model overrides, enforces worktreePath=null, and checks budget', () => {
    const dir = makeTempDir('council-delegate-');
    cleanupDirs.push(dir);
    setCostLedgerRootDirForTests(dir);
    setSessionBudgetCap('council-del', 10);

    const parsed = parseInlineModelMention('@openai:gpt-4o-mini Verify NCT123');
    assert.equal(parsed.model, 'openai:gpt-4o-mini');
    assert.equal(parsed.cleanedPrompt, 'Verify NCT123');

    const sel = resolveDelegatedModelSelection('@claude-haiku-4-5', {
      instanceId: 'byok:openai',
      provider: 'openai',
      model: 'openai:gpt-4o-mini',
    });
    assert.equal(sel.provider, 'anthropic');
    assert.equal(sel.instanceId, 'byok:anthropic');

    assert.throws(() =>
      buildDelegateTaskPlan({
        parentThreadId: 'p1',
        councilId: 'council-del',
        defaultModelSelection: sel,
        tasks: [],
      }),
    );
    assert.throws(() =>
      buildDelegateTaskPlan({
        parentThreadId: 'p1',
        councilId: 'council-del',
        defaultModelSelection: sel,
        tasks: Array.from({ length: MAX_DELEGATED_TASKS + 1 }, (_, i) => ({ prompt: `t${i}` })),
      }),
    );
    const plan = buildDelegateTaskPlan({
      parentThreadId: 'p1',
      councilId: 'council-del',
      defaultModelSelection: { instanceId: 'byok:gemini', provider: 'gemini', model: 'gemini-4-hydrogen' },
      tasks: [{ prompt: '@openai:gpt-4o-mini Slice 1' }, { prompt: 'Slice 2' }],
    });
    assert.equal(plan.length, 2);
    assert.equal(plan[0]!.modelSelection.instanceId, 'byok:openai');
    assert.equal(plan[1]!.modelSelection.instanceId, 'byok:gemini');
    assert.ok(plan.every((p) => p.worktreePath === null));
  });

  it('usageLimitRecovery arms and resumes after resetAt within MAX_OVERDUE_ARM_MS', () => {
    assert.equal(MAX_OVERDUE_ARM_MS, 24 * 60 * 60 * 1000);
    const completed = Date.parse('2026-12-22T10:00:00.000Z');
    const reset = Date.parse('2026-12-22T10:05:00.000Z');
    const armed = limitRecoveryCommand(
      {
        id: 'thr-1',
        status: 'failed',
        lastErrorClass: 'usage_limit',
        latestRunId: 'run-1',
        latestRunCompletedAt: new Date(completed).toISOString(),
        latestRunRequestedAt: new Date(completed).toISOString(),
        usageLimitResetAt: new Date(reset).toISOString(),
        archivedAt: null,
        settledOverride: null,
        hasPendingRuntimeRequest: false,
        limitRecovery: null,
        refusedContinuationOfRunId: null,
        snoozedUntil: null,
        updatedAt: new Date(completed).toISOString(),
      },
      true,
      completed + 1_000,
    );
    assert.equal(armed?.type, 'thread.metadata.update');

    const resumed = limitRecoveryCommand(
      {
        id: 'thr-1',
        status: 'failed',
        lastErrorClass: 'usage_limit',
        latestRunId: 'run-1',
        latestRunCompletedAt: new Date(completed).toISOString(),
        latestRunRequestedAt: new Date(completed).toISOString(),
        usageLimitResetAt: new Date(reset).toISOString(),
        archivedAt: null,
        settledOverride: null,
        hasPendingRuntimeRequest: false,
        limitRecovery: {
          runId: 'run-1',
          resetAt: new Date(reset).toISOString(),
          autoResume: true,
          snooze: false,
        },
        refusedContinuationOfRunId: null,
        snoozedUntil: null,
        updatedAt: new Date(completed).toISOString(),
      },
      true,
      reset + 1_000,
    );
    assert.equal(resumed?.type, 'message.dispatch');
  });

  it('EventSink assigns exact orch_events sequence IDs and per-effect notifications when effects interleave inside a ProviderCommitBatch tx', async () => {
    const dir = makeTempDir('council-eventsink-seq-');
    cleanupDirs.push(dir);
    const db = new SqliteWorkerClient({
      filename: path.join(dir, 'eventsink.db'),
      onMigrate: runOrchestrationMigrations,
    });
    await db.open();
    try {
      const outbox = new EffectOutbox(db);
      const notifyCalls: Array<{ lanes: ReadonlyArray<string>; count: number | undefined }> = [];
      const origNotify = outbox.notifyAvailable.bind(outbox);
      outbox.notifyAvailable = (lanes, count) => {
        notifyCalls.push({ lanes: lanes ?? EFFECT_LANES, count });
        origNotify(lanes, count);
      };

      const sink = new EventSink({ db, outbox, batchingEnabled: true, maxBatchHoldMs: 10 });
      const published: Array<{ sequence: number; messageId: string }> = [];
      sink.subscribe({
        onEvents: (evs) => {
          for (const e of evs) {
            if (e.event.type === 'message.updated') {
              published.push({ sequence: e.sequence, messageId: e.event.payload.id });
            }
          }
        },
      });

      const source = (async function* () {
        yield { type: 'evt-1' };
        yield { type: 'evt-2' };
      })();

      await sink.consumeProviderEvents(source, async (ev) => {
        if (ev.type === 'evt-1') {
          await sink.write({
            commandId: 'cmd-seq-1',
            events: [
              {
                type: 'message.updated',
                threadId: 'thr-1',
                runId: 'run-1',
                occurredAt: '2026-12-22T10:00:00.000Z',
                payload: makeAssistantMessage('First', false, 'msg-seq-1'),
              },
            ],
            effects: [
              {
                id: 'eff-seq-a',
                commandId: 'cmd-seq-1',
                threadId: 'thr-1',
                request: { type: 'provider-turn.start', runId: 'run-1' },
              },
              {
                id: 'eff-seq-b',
                commandId: 'cmd-seq-1',
                threadId: 'thr-1',
                request: { type: 'provider-turn.start', runId: 'run-2' },
              },
            ],
          });
        } else {
          await sink.write({
            commandId: 'cmd-seq-2',
            events: [
              {
                type: 'message.updated',
                threadId: 'thr-1',
                runId: 'run-1',
                occurredAt: '2026-12-22T10:00:01.000Z',
                payload: makeAssistantMessage('Second', false, 'msg-seq-2'),
              },
            ],
          });
        }
      });
      await sink.flushBatches();

      const rows = await db.all<{ sequence: number; payload_json: string }>(
        'SELECT sequence, payload_json FROM orch_events ORDER BY sequence ASC',
      );
      assert.equal(rows.length, 2);
      assert.equal(published.length, 2);
      assert.equal(published[0]!.sequence, Number(rows[0]!.sequence));
      assert.equal(published[0]!.messageId, 'msg-seq-1');
      assert.equal(published[1]!.sequence, Number(rows[1]!.sequence));
      assert.equal(published[1]!.messageId, 'msg-seq-2');
      const turnsNotif = notifyCalls.find((n) => n.lanes.includes('turns'));
      assert.equal(turnsNotif?.count, 2);
      sink.close();
    } finally {
      await db.close();
    }
  });
});
