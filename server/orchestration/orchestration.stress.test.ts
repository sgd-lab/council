import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import WebSocket from 'ws';
import {
  BudgetExceededError,
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from '../costLedger';
import {
  closeLibraryDb,
  setLibraryDbPathForTests,
  upsertLibraryDocument,
  listLibraryDocuments,
} from '../libraryDb';
import { syncLlmRatePoliciesFromStore } from '../llmProviderClient';
import {
  setProviderBaseUrl,
  setProviderKey,
  setProviderKeyStorePathForTests,
} from '../providerKeyStore';
import { ByokProviderAdapter } from '../providers/ByokProviderAdapter';
import { Orchestrator } from './Orchestrator';
import type { ThreadStreamItem } from './types';
import { attachOrchestrationWebSocket } from './wsServer';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(
  check: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 20_000,
  intervalMs = 40,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await sleep(intervalMs);
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe('Orchestration stress tests (Phase 1)', () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    setProviderKeyStorePathForTests(null);
    syncLlmRatePoliciesFromStore();
    setCostLedgerRootDirForTests(null);
    closeLibraryDb();
    setLibraryDbPathForTests(null);
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('(a) runs 150 concurrent subagent turns over real WAL workers, ProviderCommitBatch coalescing, and WebSocket ThreadStream without SQLite lock errors, dropped events, or OOM', async () => {
    const dir = makeTempDir('council-stress-150-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setCostLedgerRootDirForTests(dir);

    let activeHttp = 0;
    let peakHttp = 0;
    let totalHttp = 0;
    let firstReqAt = 0;
    const sseServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += String(c);
      });
      req.on('end', () => {
        if (!firstReqAt) firstReqAt = Date.now();
        activeHttp += 1;
        totalHttp += 1;
        if (activeHttp > peakHttp) peakHttp = activeHttp;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunks = ['Alpha ', 'Beta ', 'Gamma ', 'Delta ', 'Epsilon ', 'Done.'];
        let i = 0;
        const sendNext = () => {
          if (res.writableEnded || res.destroyed) {
            activeHttp = Math.max(0, activeHttp - 1);
            return;
          }
          if (i < chunks.length) {
            const isLast = i === chunks.length - 1;
            if (isLast && peakHttp < 60 && Date.now() - firstReqAt < 8_000) {
              setTimeout(sendNext, 100);
              return;
            }
            const payload = isLast
              ? {
                  id: `cmpl-${totalHttp}`,
                  choices: [{ delta: { content: chunks[i] }, index: 0, finish_reason: 'stop' }],
                  usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
                }
              : {
                  id: `cmpl-${totalHttp}`,
                  choices: [{ delta: { content: chunks[i] }, index: 0 }],
                };
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
            i += 1;
            setTimeout(sendNext, 100);
          } else {
            res.write('data: [DONE]\n\n');
            res.end();
            activeHttp = Math.max(0, activeHttp - 1);
          }
        };
        sendNext();
      });
    });
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
    const port = (sseServer.address() as { port: number }).port;

    const httpServer = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });

    const dbPath = path.join(dir, 'orchestration.db');
    setProviderKey('openai', {
      apiKey: 'sk-stress-test-key-1234567890abcdef',
      rpmLimit: 10_000,
      concurrencyLimit: 160,
    });
    setProviderBaseUrl('openai', `http://127.0.0.1:${port}/v1`);
    syncLlmRatePoliciesFromStore();
    setSessionBudgetCap('council-stress-150', 100);

    const orchestrator = new Orchestrator({
      dbPath,
      readerWorker: true,
      writerWorker: true,
      batchingEnabled: true,
      maxBatchEvents: 64,
      maxBatchHoldMs: 50,
      coalesceWindowMs: 25,
      adapters: [new ByokProviderAdapter({ provider: 'openai' })],
    });
    await orchestrator.init();
    const attachedWs = attachOrchestrationWebSocket(httpServer, orchestrator);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const wsPort = (httpServer.address() as { port: number }).port;

    const startRss = process.memoryUsage().rss;
    const sqliteErrors: unknown[] = [];

    try {
      assert.deepEqual(orchestrator.db.isUsingDedicatedWorkers(), {
        readerWorker: true,
        writerWorker: true,
      });
      assert.deepEqual(
        {
          concurrency: orchestrator.effectWorker.getLaneConfig('turns').concurrency,
          hardCap: orchestrator.effectWorker.getLaneConfig('turns').hardCap,
        },
        { concurrency: 100, hardCap: 160 },
      );

      // Create parent thread and attach a live WebSocket ThreadStream client.
      await orchestrator.dispatch({
        type: 'thread.create',
        commandId: 'cmd-parent-150',
        threadId: 'parent-150',
        councilId: 'council-stress-150',
        title: 'Stress Parent',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
      });

      const wsClient = new WebSocket(`ws://127.0.0.1:${wsPort}/ws/orchestration`);
      await new Promise<void>((resolve, reject) => {
        wsClient.once('open', () => resolve());
        wsClient.once('error', reject);
      });

      const parentStreamItems: ThreadStreamItem[] = [];
      const childStreamItems: ThreadStreamItem[] = [];
      let sawParentSynchronized = false;
      let sawChildSynchronized = false;
      wsClient.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          threadId?: string;
          items?: ThreadStreamItem[];
        };
        if (msg.type === 'thread.stream' && Array.isArray(msg.items)) {
          const target = msg.threadId === 'parent-150' ? parentStreamItems : childStreamItems;
          for (const item of msg.items) {
            target.push(item);
            if (item.kind === 'synchronized') {
              if (msg.threadId === 'parent-150') sawParentSynchronized = true;
              else sawChildSynchronized = true;
            }
          }
        }
      });

      wsClient.send(
        JSON.stringify({
          id: 1,
          method: 'subscribeThread',
          params: { threadId: 'parent-150', acceptTextDeltas: true },
        }),
      );
      await waitFor(() => sawParentSynchronized);

      // Spawn 150 concurrent read-only child subagents with zero worktree overhead.
      const tasks = Array.from({ length: 150 }, (_, idx) => ({
        title: `Subagent #${idx + 1}`,
        prompt: `Analyze evidence slice ${idx + 1}.`,
      }));
      const delegated = await orchestrator.delegateTasks({
        parentThreadId: 'parent-150',
        councilId: 'council-stress-150',
        budgetCapUsd: 100,
        defaultModelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        tasks,
      });
      assert.equal(delegated.spawnedCount, 150);
      assert.equal(delegated.worktreeOverhead, false);

      // Also subscribe a WS client to the first child to verify live text-delta/snapshot delivery.
      const child0Id = delegated.childThreadIds[0]!;
      wsClient.send(
        JSON.stringify({
          id: 2,
          method: 'subscribeThread',
          params: { threadId: child0Id, acceptTextDeltas: true },
        }),
      );
      await waitFor(() => sawChildSynchronized, 10_000);

      // Wait for all 150 child threads to reach completed status.
      await waitFor(async () => {
        try {
          const children = await orchestrator.projectionStore.getChildThreads('parent-150', true);
          const done = children.filter((c) => c.status === 'completed').length;
          return done === 150 ? true : false;
        } catch (err) {
          sqliteErrors.push(err);
          return false;
        }
      }, 45_000, 100);

      await orchestrator.flush();
      const children = await orchestrator.projectionStore.getChildThreads('parent-150', true);
      assert.equal(children.length, 150);
      assert.equal(children.filter((c) => c.status === 'completed').length, 150);
      assert.ok(children.every((c) => c.worktreePath === null));
      assert.equal(sqliteErrors.length, 0);

      // Wait briefly for coalesced WS frames to arrive on parent and child 0.
      await waitFor(
        () =>
          parentStreamItems.some(
            (i) => i.kind === 'event' && i.event.type === 'subagent.updated',
          ),
        5_000,
      );
      await waitFor(
        () => childStreamItems.some((i) => i.kind === 'snapshot' || i.kind === 'event' || i.kind === 'text-delta'),
        5_000,
      );

      // Verify coalescing happened BEFORE SQLite commit.
      const stats = orchestrator.getStats();
      assert.ok(
        stats.eventSink.batch.totalCoalesced > 0,
        `Expected ProviderCommitBatch coalescing > 0, got ${stats.eventSink.batch.totalCoalesced}`,
      );
      assert.ok(
        peakHttp >= 60,
        `Expected high parallel fan-out across 150 subagents, peakHttp=${peakHttp}`,
      );

      // Verify RSS stayed bounded (no OOM).
      const rssDeltaMb = (process.memoryUsage().rss - startRss) / (1024 * 1024);
      assert.ok(rssDeltaMb < 250, `RSS delta too high: ${rssDeltaMb.toFixed(1)} MB`);

      wsClient.close();
      assert.ok(childStreamItems.some((i) => i.kind === 'synchronized'));
      const child0Proj = await orchestrator.getThreadProjection(child0Id);
      const child0Assistant = child0Proj?.messages.find((m) => m.role === 'assistant');
      assert.equal(child0Assistant?.text, 'Alpha Beta Gamma Delta Epsilon Done.');
    } finally {
      await attachedWs.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await orchestrator.close();
      await new Promise<void>((resolve) => sseServer.close(() => resolve()));
    }
  });

  it('(b) hitting budgetCapUsd trips the hard circuit breaker and cleanly aborts remaining queued subagents', async () => {
    const dir = makeTempDir('council-stress-budget-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setCostLedgerRootDirForTests(dir);

    let callCount = 0;
    const sseServer = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        callCount += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        // Return large token counts so the very first turn(s) blow past $0.005 budget cap.
        res.write(
          `data: ${JSON.stringify({
            id: `b-${callCount}`,
            choices: [{ delta: { content: 'Expensive response' }, index: 0, finish_reason: 'stop' }],
            usage: { prompt_tokens: 20_000, completion_tokens: 10_000, total_tokens: 30_000 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
    const port = (sseServer.address() as { port: number }).port;

    setProviderKey('openai', {
      apiKey: 'sk-budget-test-key-1234567890abcdef',
      rpmLimit: 10_000,
      concurrencyLimit: 160,
    });
    setProviderBaseUrl('openai', `http://127.0.0.1:${port}/v1`);
    syncLlmRatePoliciesFromStore();
    // Tiny budget cap: $0.005; each simulated call costs > $0.005 on gpt-4o.
    setSessionBudgetCap('council-budget-cap', 0.005);

    const orchestrator = new Orchestrator({
      dbPath: path.join(dir, 'orchestration.db'),
      readerWorker: true,
      writerWorker: true,
      // Limit turns concurrency to 2 so remaining ~38 subagents stay queued when budget trips.
      lanes: { turns: { concurrency: 2, hardCap: 4, slotWaitMs: 5_000 } },
      adapters: [new ByokProviderAdapter({ provider: 'openai' })],
    });
    await orchestrator.init();

    try {
      await orchestrator.dispatch({
        type: 'thread.create',
        commandId: 'cmd-bparent',
        threadId: 'budget-parent',
        councilId: 'council-budget-cap',
        title: 'Budget Parent',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o' },
        budgetCapUsd: 0.005,
      });

      let threwBudgetExceeded = false;
      let spawnedCount = 0;
      try {
        const delegated = await orchestrator.delegateTasks({
          parentThreadId: 'budget-parent',
          councilId: 'council-budget-cap',
          budgetCapUsd: 0.005,
          defaultModelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o' },
          tasks: Array.from({ length: 40 }, (_, i) => ({ prompt: `Task ${i + 1}` })),
        });
        spawnedCount = delegated.spawnedCount;
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          threwBudgetExceeded = true;
        } else {
          throw err;
        }
      }

      await waitFor(async () => {
        const children = await orchestrator.projectionStore.getChildThreads('budget-parent', true);
        if (children.length === 0) return threwBudgetExceeded;
        const terminal = children.filter(
          (c) => c.status === 'completed' || c.status === 'cancelled' || c.status === 'failed',
        );
        return terminal.length === children.length ? true : false;
      }, 20_000, 80);

      const children = await orchestrator.projectionStore.getChildThreads('budget-parent', true);
      const cancelled = children.filter((c) => c.status === 'cancelled');
      const refusedOrCancelled = cancelled.length + (40 - children.length);
      assert.ok(
        threwBudgetExceeded || cancelled.length >= 30,
        `Expected BudgetExceededError or majority cancelled, threw=${threwBudgetExceeded}, spawned=${spawnedCount}, persisted=${children.length}, cancelled=${cancelled.length}`,
      );
      assert.ok(
        refusedOrCancelled >= 30,
        `Expected >= 30 of 40 subagents blocked/cancelled by budget cap, got ${refusedOrCancelled}`,
      );
      assert.ok(callCount < 10, `Expected circuit breaker to stop upstream calls early, got ${callCount}`);
    } finally {
      await orchestrator.close();
      await new Promise<void>((resolve) => sseServer.close(() => resolve()));
    }
  });

  it('(c) interrupting a parent thread cancels all active children promptly via the control lane', async () => {
    const dir = makeTempDir('council-stress-interrupt-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setCostLedgerRootDirForTests(dir);

    let abortedOnServer = 0;
    const activeResponses = new Set<http.ServerResponse>();
    const sseServer = http.createServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({ id: 'slow-1', choices: [{ delta: { content: 'Working...' }, index: 0 }] })}\n\n`,
      );
      activeResponses.add(res);
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(timer);
          return;
        }
        res.write(
          `data: ${JSON.stringify({ id: 'slow-1', choices: [{ delta: { content: '.' }, index: 0 }] })}\n\n`,
        );
      }, 200);
      res.on('close', () => {
        clearInterval(timer);
        activeResponses.delete(res);
        if (!res.writableEnded) abortedOnServer += 1;
      });
    });
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
    const port = (sseServer.address() as { port: number }).port;

    setProviderKey('openai', {
      apiKey: 'sk-interrupt-test-key-1234567890abcdef',
      rpmLimit: 10_000,
      concurrencyLimit: 160,
    });
    setProviderBaseUrl('openai', `http://127.0.0.1:${port}/v1`);
    syncLlmRatePoliciesFromStore();
    setSessionBudgetCap('council-interrupt', 50);

    const orchestrator = new Orchestrator({
      dbPath: path.join(dir, 'orchestration.db'),
      readerWorker: true,
      writerWorker: true,
      adapters: [new ByokProviderAdapter({ provider: 'openai' })],
    });
    await orchestrator.init();

    try {
      await orchestrator.dispatch({
        type: 'thread.create',
        commandId: 'cmd-iparent',
        threadId: 'int-parent',
        councilId: 'council-interrupt',
        title: 'Interrupt Parent',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
      });

      await orchestrator.delegateTasks({
        parentThreadId: 'int-parent',
        councilId: 'council-interrupt',
        defaultModelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        tasks: Array.from({ length: 20 }, (_, i) => ({ prompt: `Long task ${i + 1}` })),
      });

      // Wait until all 20 children have actively opened streaming turns.
      await waitFor(() => (activeResponses.size >= 20 ? true : false), 15_000, 50);

      // Interrupt parent -> control lane runs delegated-tasks.stop + provider-turn.interrupt.
      const interruptStart = Date.now();
      await orchestrator.dispatch({
        type: 'thread.interrupt',
        commandId: 'cmd-int-parent',
        threadId: 'int-parent',
        reason: 'User cancelled parent',
      });

      await waitFor(async () => {
        const children = await orchestrator.projectionStore.getChildThreads('int-parent', true);
        const stopped = children.filter(
          (c) => c.status === 'cancelled' || c.status === 'interrupted',
        );
        return stopped.length === 20 ? true : false;
      }, 10_000, 50);
      const elapsedMs = Date.now() - interruptStart;
      assert.ok(elapsedMs < 5_000, `Control-lane child cancellation took too long: ${elapsedMs}ms`);

      const parent = await orchestrator.projectionStore.getThread('int-parent', true);
      assert.equal(parent?.status, 'interrupted');
      await waitFor(() => (abortedOnServer >= 15 ? true : false), 5_000, 50);
    } finally {
      for (const r of activeResponses) r.destroy();
      await orchestrator.close();
      await new Promise<void>((resolve) => sseServer.close(() => resolve()));
    }
  });

  it('(d) orchestration WAL database runs cleanly alongside Council libraryDb without interference', async () => {
    const dir = makeTempDir('council-compat-');
    cleanupDirs.push(dir);
    setLibraryDbPathForTests(path.join(dir, 'library.db'));
    upsertLibraryDocument({
      sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      filename: 'compat.txt',
      title: 'Test Compatibility Paper',
      kind: 'other',
      mimeType: 'text/plain',
      sizeBytes: 64,
      authors: ['Council Test'],
      pages: [
        {
          pageNumber: 1,
          text: 'Compatibility check between orchestration WAL DB and libraryDb.',
          wordCount: 8,
        },
      ],
      chunks: [
        {
          id: 'chk-compat-1',
          docId: 'doc-compat-1',
          docTitle: 'Test Compatibility Paper',
          sectionHeading: 'Compatibility',
          pageNumber: 1,
          chunkIndex: 0,
          text: 'Compatibility check between orchestration WAL DB and libraryDb.',
          charStart: 0,
          charEnd: 63,
          tokenEstimate: 8,
        },
      ],
      councilId: 'compat-council',
    });

    const orchestrator = new Orchestrator({
      dbPath: path.join(dir, 'orchestration.db'),
      readerWorker: true,
      writerWorker: true,
    });
    await orchestrator.init();
    try {
      await orchestrator.dispatch({
        type: 'thread.create',
        commandId: 'cmd-compat',
        threadId: 'thr-compat',
        councilId: 'compat-council',
        title: 'Compat Check',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
      });
      const docs = listLibraryDocuments({ councilId: 'compat-council' });
      assert.equal(docs.length, 1);
      assert.equal(docs[0]?.title, 'Test Compatibility Paper');
      const thread = await orchestrator.projectionStore.getThread('thr-compat', true);
      assert.equal(thread?.title, 'Compat Check');
    } finally {
      await orchestrator.close();
    }
  });
});
