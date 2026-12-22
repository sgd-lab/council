import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from '../costLedger';
import { TwoTierCache } from '../engine/unifiedCache';
import type { CachedLlmResponse } from '../engine/llmResponseCache';
import {
  setProviderBaseUrl,
  setProviderKey,
  setProviderKeyStorePathForTests,
} from '../providerKeyStore';
import {
  ByokProviderAdapter,
  classifyByokProviderFailure,
  redactProviderFailureText,
  type ProviderAdapterEvent,
} from './ByokProviderAdapter';
import type { ProviderThread } from '../orchestration/types';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

interface MockSseServer {
  readonly url: string;
  readonly requests: Array<{ path: string; auth: string | undefined; body: string }>;
  close: () => Promise<void>;
}

async function startMockOpenAiServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<MockSseServer> {
  const requests: Array<{ path: string; auth: string | undefined; body: string }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += String(chunk);
    });
    req.on('end', () => {
      requests.push({ path: req.url ?? '/', auth: req.headers.authorization, body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    url: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe('ByokProviderAdapter', () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    setProviderKeyStorePathForTests(null);
    setCostLedgerRootDirForTests(null);
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redacts API keys, Bearer tokens, sk-*, AIza*, and URL credentials/queries', () => {
    const raw =
      'Error calling https://user:pw@api.example.com/v1/chat?api_key=secret123#frag with Bearer abcdefghij123456 sk-1234567890abcdefghijklmnop AIzaSyA1234567890123456789012345678 {"apiKey":"supersecret"}';
    const clean = redactProviderFailureText(raw);
    assert.ok(!clean.includes('secret123'));
    assert.ok(!clean.includes('user:pw'));
    assert.ok(!clean.includes('#frag'));
    assert.ok(!clean.includes('abcdefghij123456'));
    assert.ok(!clean.includes('sk-1234567890abcdefghijklmnop'));
    assert.ok(!clean.includes('AIzaSyA1234567890123456789012345678'));
    assert.ok(!clean.includes('supersecret'));
    assert.ok(clean.includes('[REDACTED]'));
  });

  it('classifies HTTP 429 as usage_limit with resetAt and modelCooldown, and HTTP 413 as non-retryable', () => {
    const now = Date.now();
    const rateErr = Object.assign(new Error('HTTP 429 Too Many Requests for sk-abcdefgh12345678901234'), {
      status: 429,
      retryAfterMs: 12_000,
    });
    const classified429 = classifyByokProviderFailure(rateErr);
    assert.equal(classified429.failure.class, 'usage_limit');
    assert.equal(classified429.rateLimited, true);
    assert.ok(classified429.failure.resetAt);
    assert.ok(Date.parse(classified429.failure.resetAt!) >= now + 10_000);
    assert.ok(classified429.modelCooldown?.resetAt);
    assert.ok(!classified429.failure.message.includes('sk-abcdefgh12345678901234'));

    const classified413 = classifyByokProviderFailure(new Error('HTTP 413 Payload Too Large'));
    assert.equal(classified413.failure.retryable, false);
    assert.equal(classified413.rateLimited, false);
    assert.match(classified413.failure.message, /413/);
  });

  it('executes streaming turn, hot model switch, history injection, fork, and rollback against a real loopback BYOK server and encrypted key vault', async () => {
    const dir = makeTempDir('council-byok-');
    cleanupDirs.push(dir);
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setCostLedgerRootDirForTests(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const cache = new TwoTierCache<CachedLlmResponse>({
      namespace: 'byok-test-cache',
      maxEntries: 64,
      diskDir: path.join(dir, 'cache'),
      defaultTtlMs: 60_000,
      registerGlobally: false,
    });

    const server = await startMockOpenAiServer((_req, res, body) => {
      const parsed = JSON.parse(body || '{}') as { model?: string; stream?: boolean; messages?: Array<{ role: string; content: string }> };
      const modelUsed = parsed.model ?? 'gpt-4o-mini';
      const replyText = `ACK(${modelUsed}): ${parsed.messages?.length ?? 0} msgs`;
      if (parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const mid = Math.floor(replyText.length / 2);
        res.write(
          `data: ${JSON.stringify({ id: 'cmpl-1', choices: [{ delta: { content: replyText.slice(0, mid) }, index: 0 }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({ id: 'cmpl-1', choices: [{ delta: { content: replyText.slice(mid) }, index: 0, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'cmpl-1',
            model: modelUsed,
            choices: [{ index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
          }),
        );
      }
    });

    try {
      setProviderKey('openai', { apiKey: 'sk-test-vault-key-1234567890abcdef' });
      setProviderBaseUrl('openai', server.url);
      setSessionBudgetCap('council-byok-1', 5.0);

      const adapter = new ByokProviderAdapter({
        provider: 'openai',
        responseCache: cache,
      });

      const diag = adapter.getProviderDiagnostics();
      assert.equal(diag.hasApiKey, true);
      assert.equal(diag.baseUrl, server.url);

      const runtime = await adapter.openSession({
        threadId: 'thr-1',
        providerSessionId: 'psess-1',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
      });

      let pThread: ProviderThread = await runtime.ensureThread({
        threadId: 'thr-1',
        title: 'BYOK test thread',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
      });

      const injected = await runtime.injectHistory({
        providerThread: pThread,
        context: 'Prior research context: Study A found p < 0.01.',
        messages: [
          {
            runId: 'run-0',
            itemId: 'item-0',
            threadId: 'thr-1',
            providerThreadId: pThread.id,
            status: 'completed',
            kind: 'user_message',
            role: 'user',
            text: 'Summarize Study A.',
          },
        ],
      });
      assert.equal(injected, true);

      const events1: ProviderAdapterEvent[] = [];
      await runtime.startTurn({
        councilId: 'council-byok-1',
        budgetCapUsd: 5.0,
        threadId: 'thr-1',
        runId: 'run-1',
        runOrdinal: 1,
        attemptId: 'att-1',
        rootNodeId: 'node-1',
        providerThread: pThread,
        message: { messageId: 'msg-1', text: 'First question' },
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
        onEvent: (ev) => {
          events1.push(ev);
        },
      });
      assert.ok(events1.some((e) => e.type === 'message.updated' && e.message.text.includes('ACK(gpt-4o-mini)')));
      assert.ok(events1.some((e) => e.type === 'turn.terminal' && e.status === 'completed'));

      // Hot model switch without reopening session.
      await runtime.applyModelSelection({
        providerThread: pThread,
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4.1-mini' },
      });
      assert.equal(runtime.providerSession.modelSelection.model, 'openai:gpt-4.1-mini');

      // Deterministic low-temperature call hits real TwoTierCache on second call.
      // Two clean threads with identical prompt, model, and temperature: 0 must share cache key
      // and serve the second completion directly from TwoTierCache without hitting the HTTP server.
      const requestsBeforeCache = server.requests.length;
      const pThreadCacheA = await runtime.ensureThread({
        threadId: 'thr-cache-a',
        title: 'Cache probe A',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4.1-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
        forceNewNativeThread: true,
      });
      const eventsCacheA: ProviderAdapterEvent[] = [];
      await runtime.startTurn({
        councilId: 'council-byok-1',
        budgetCapUsd: 5.0,
        threadId: 'thr-cache-a',
        runId: 'run-cache-a',
        runOrdinal: 1,
        attemptId: 'att-cache-a',
        rootNodeId: 'node-cache-a',
        providerThread: pThreadCacheA,
        message: { messageId: 'msg-cache-a', text: 'Cacheable check identical' },
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4.1-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
        temperature: 0,
        onEvent: (ev) => {
          eventsCacheA.push(ev);
        },
      });
      const msgCacheA = eventsCacheA.find(
        (e): e is Extract<ProviderAdapterEvent, { type: 'message.updated' }> =>
          e.type === 'message.updated' && e.message.role === 'assistant' && !e.message.streaming,
      );
      assert.ok(msgCacheA?.message.text.includes('ACK(gpt-4.1-mini)'));
      const countAfterFirst = server.requests.length;
      assert.equal(countAfterFirst, requestsBeforeCache + 1);

      const pThreadCacheB = await runtime.ensureThread({
        threadId: 'thr-cache-b',
        title: 'Cache probe B',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4.1-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
        forceNewNativeThread: true,
      });
      const eventsCacheB: ProviderAdapterEvent[] = [];
      await runtime.startTurn({
        councilId: 'council-byok-1',
        budgetCapUsd: 5.0,
        threadId: 'thr-cache-b',
        runId: 'run-cache-b',
        runOrdinal: 1,
        attemptId: 'att-cache-b',
        rootNodeId: 'node-cache-b',
        providerThread: pThreadCacheB,
        message: { messageId: 'msg-cache-b', text: 'Cacheable check identical' },
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4.1-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
        temperature: 0,
        onEvent: (ev) => {
          eventsCacheB.push(ev);
        },
      });
      const msgCacheB = eventsCacheB.find(
        (e): e is Extract<ProviderAdapterEvent, { type: 'message.updated' }> =>
          e.type === 'message.updated' && e.message.role === 'assistant' && !e.message.streaming,
      );
      assert.ok(eventsCacheB.some((e) => e.type === 'turn.terminal' && e.status === 'completed'));
      assert.equal(server.requests.length, countAfterFirst);
      assert.equal(msgCacheB?.message.text, msgCacheA?.message.text);

      // Fork thread after run 1.
      const snapshotBeforeFork = await runtime.readThreadSnapshot({ providerThread: pThread });
      const forked = await runtime.forkThread({
        sourceProviderThread: pThread,
        targetThreadId: 'thr-fork-1',
        sourceProviderTurns: [],
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4.1-mini' },
      });
      assert.notEqual(forked.id, pThread.id);
      assert.equal(forked.appThreadId, 'thr-fork-1');
      const forkedSnap = await runtime.readThreadSnapshot({ providerThread: forked });
      assert.ok(forkedSnap.messages.length > 0);
      assert.equal(forkedSnap.messages.length, snapshotBeforeFork.messages.length);

      // Rollback original thread back to thread_start.
      const rolled = await runtime.rollbackThread({
        providerThread: pThread,
        target: { type: 'thread_start', appRunOrdinal: 0 },
        providerThreadTurns: [],
      });
      assert.equal(rolled.messages.length, 0);
      assert.equal(rolled.providerThread.lastRunOrdinal, 0);

      // Confirm forked thread stayed isolated from rollback.
      const forkedSnapAfter = await runtime.readThreadSnapshot({ providerThread: forked });
      assert.ok(forkedSnapAfter.messages.length > 0);

      // Confirm closing one session runtime does NOT abort a sibling session runtime on the same shared adapter.
      const runtime2 = await adapter.openSession({
        threadId: 'thr-sibling',
        providerSessionId: 'psess-2',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
      });
      const sibThread = await runtime2.ensureThread({
        threadId: 'thr-sibling',
        title: 'Sibling',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
      });
      await runtime.close();
      const sibEvents: ProviderAdapterEvent[] = [];
      await runtime2.startTurn({
        councilId: 'council-byok-1',
        budgetCapUsd: 5.0,
        threadId: 'thr-sibling',
        runId: 'run-sib',
        runOrdinal: 1,
        attemptId: 'att-sib',
        rootNodeId: 'node-sib',
        providerThread: sibThread,
        message: { messageId: 'msg-sib', text: 'Still alive?' },
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        runtimePolicy: { runtimeMode: 'read_only', interactionMode: 'default', cwd: null },
        onEvent: (ev) => {
          sibEvents.push(ev);
        },
      });
      assert.ok(sibEvents.some((e) => e.type === 'turn.terminal' && e.status === 'completed'));
      await runtime2.close();
    } finally {
      await server.close();
    }
  });
});
