import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import {
  closeChatsDb,
  getAllChatMessagesForBranch,
  getBoardMessagesPage,
  getRunCheckpoint,
  listPinnedMemory,
  promoteResearchLedgerToPinnedMemory,
  recoverInterruptedRunsOnStartup,
  saveCouncilSessionToDb,
  setChatsDbPathForTests,
  upsertChatMessage,
  upsertRunCheckpoint,
} from '../chatsDb';
import {
  clearSessionUsageCache,
  getLedgerCacheSize,
  MAX_LEDGER_CACHE_ENTRIES,
  recordSessionLlmUsage,
  setCostLedgerRootDirForTests,
} from '../costLedger';
import {
  parseSseStreamEvents,
  streamUniversalLlmCompletion,
} from '../llmProviderClient';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import { createPartialTextFlusher, PartialStreamError } from './streamingHelper';
import { callGeminiWithThinkingFallback } from './modelGateway';
import {
  handleChatQa,
  handleTargetedResearchAppend,
} from './reportUpdateHandler';
import { executeChatResearchPipeline } from './chatResearchPipeline';
import {
  BOARD_MEMORY_TAIL_LIMIT,
  postBoardInternal,
  rebuildNarratorView,
} from './narratorAndActivity';
import {
  buildWindowedWireSession,
  createSseSessionHub,
  SSE_MAX_BACKPRESSURE_FRAMES,
  SSE_WINDOW_MAX_BOARD_POSTS,
  SSE_WINDOW_MAX_CHAT_TURNS,
} from './sseDiff';
import { executeBoundedWaves } from './waveExecutor';
import { createAsyncCompressionMiddleware } from '../httpCompression';
import { cleanupUploadedFiles, readMulterFileBuffer } from '../uploadTemp';
import {
  clearModelQuarantine,
  getModelQuarantineSize,
  MAX_MODEL_QUARANTINE_ENTRIES,
  quarantineModel,
} from '../../src/council/modelResilience';
import {
  createCouncilSession,
  getCouncilSession,
  removeCouncilSession,
  resumeInterruptedRun,
  withSessionLock,
} from '../councilEngine';
import { setWorkspacesRootForTests } from '../workspaceStore';
import type { CouncilSession } from '../../src/council/types';
import { getExtractionQueueStore, setExtractionQueueDbPathForTests } from '../extractionQueue';
import { closeDiscoveryAuditDb, setDiscoveryAuditDbPathForTests } from '../discoveryAuditLog';
import { closeRevisionsDb } from '../revisionsDb';
import { closeLibraryDb } from '../libraryDb';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeReadableStreamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function makeBaseSession(id: string): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Phase 3 Test Session',
    researchBrief: 'Verify streaming, checkpointing, and server hardening.',
    status: 'active',
    orchestrationStage: 'planning',
    createdAt: now,
    updatedAt: now,
    defaultModel: 'openai:gpt-4o-mini',
    defaultThinkingLevel: 'LOW',
    boardSeq: 0,
    activeBranchId: 'main',
    channels: [{ name: 'main', topic: 'Main', createdBy: 'coordinator', createdAt: now, archived: false }],
    members: [
      {
        name: 'coordinator',
        chessPiece: 'king',
        role: 'coordinator',
        title: 'Chair',
        brief: 'Lead',
        state: 'working',
        model: 'openai:gpt-4o-mini',
        channels: ['main'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'user',
        addedAt: now,
        turnCount: 0,
        conversation: [],
      },
    ],
    board: [],
    sections: [],
    evidence: [],
    citations: [],
    chat: [
      {
        id: `${id}-u1`,
        role: 'user',
        text: 'Explain streaming checkpoint recovery.',
        timestamp: now,
        seq: 1,
        branchId: 'main',
      },
      {
        id: `${id}-a1`,
        role: 'assistant',
        text: 'Working...',
        timestamp: now,
        seq: 2,
        branchId: 'main',
        status: 'streaming',
        stage: 'planning',
      },
    ],
    liveActivities: [],
    report: {
      title: 'Phase 3 Test Report',
      markdown: '# Phase 3 Test Report\n\n## Overview\n\nInitial overview content.',
      updatedAt: now,
      revision: 1,
      wordCount: 8,
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: now,
      goal: { title: 'Phase 3 Test', line: 'Testing' },
      headline: 'Testing',
      running_summary: 'Testing',
      phase: { label: 'Source Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: [],
    monitor: {
      cronActive: false,
      dormant: true,
      intervalSeconds: 180,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: null,
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: {
      mode: 'auto',
      enabledProviders: ['google_search'],
      fallbackToGoogleSearch: true,
    },
  };
}

function setupIsolatedEnv(prefix: string): { root: string; cleanup: () => void } {
  const root = makeTempDir(prefix);
  setWorkspacesRootForTests(root);
  setChatsDbPathForTests(path.join(root, 'chats.db'));
  setCostLedgerRootDirForTests(root);
  setExtractionQueueDbPathForTests(path.join(root, 'extraction_queue.db'));
  setDiscoveryAuditDbPathForTests(path.join(root, 'discovery-audit.db'));
  return {
    root,
    cleanup: () => {
      clearSessionUsageCache();
      setWorkspacesRootForTests(null);
      setChatsDbPathForTests(null);
      setCostLedgerRootDirForTests(null);
      setExtractionQueueDbPathForTests(null);
      setDiscoveryAuditDbPathForTests(null);
      closeChatsDb();
      closeRevisionsDb();
      closeLibraryDb();
      closeDiscoveryAuditDb();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('parseSseStreamEvents handles split CRLF chunks, comments, and trailing events', async () => {
  const stream = makeReadableStreamFromChunks([
    ': keep-alive\r\n\r\nevent: delta\r\n',
    'data: {"part":1}\r\n\r\ndata: {"part":',
    '2}\n\ndata: [DONE]',
  ]);
  const events: Array<{ event?: string; data: string }> = [];
  for await (const ev of parseSseStreamEvents(stream)) {
    events.push(ev);
  }
  assert.equal(events.length, 3);
  assert.deepEqual(events[0], { event: 'delta', data: '{"part":1}' });
  assert.deepEqual(events[1], { data: '{"part":2}' });
  assert.deepEqual(events[2], { data: '[DONE]' });
});

test('streamUniversalLlmCompletion streams OpenAI SSE, suppresses <think>, skips malformed JSON, and falls back cleanly', async () => {
  const keyDir = makeTempDir('council-p3-keys-');
  setProviderKeyStorePathForTests(path.join(keyDir, 'provider_keys.json'));
  try {
    setProviderKey('openai', { apiKey: 'sk-test-openai-stream' });
    setProviderKey('anthropic', { apiKey: 'sk-ant-test-stream' });
    const deltas: string[] = [];
    const thoughts: string[] = [];

    const mockStreamFetch: typeof fetch = async () =>
      new Response(
        makeReadableStreamFromChunks([
          'data: {"model":"gpt-4o-mini","choices":[{"delta":{"content":"<thi"}}]}\n\n',
          'data: {MALFORMED_JSON}\n\n',
          'data: {"choices":[{"delta":{"content":"nk>secret thought</think>Hello "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"world!"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}\n\n',
          'data: [DONE]\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );

    const res = await streamUniversalLlmCompletion({
      model: 'openai:gpt-4o-mini',
      systemInstruction: 'Be concise.',
      contents: 'Say hi.',
      fetchImpl: mockStreamFetch,
      onDelta: (ev) => {
        if (ev.delta) deltas.push(ev.delta);
        if (ev.thoughtDelta) thoughts.push(ev.thoughtDelta);
      },
    });

    assert.equal(res.text, 'Hello world!');
    assert.equal(deltas.join(''), 'Hello world!');
    assert.equal(thoughts.join(''), 'secret thought');
    assert.equal(res.usage?.totalTokens, 13);

    // Anthropic SSE streaming
    const anthDeltas: string[] = [];
    const anthThoughts: string[] = [];
    const mockAnthFetch: typeof fetch = async () =>
      new Response(
        makeReadableStreamFromChunks([
          'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4-5","usage":{"input_tokens":12,"cache_read_input_tokens":4}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Checking facts. "}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Verified "}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"answer."}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":6}}\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    const anthRes = await streamUniversalLlmCompletion({
      model: 'anthropic:claude-sonnet-4-5',
      systemInstruction: 'Be concise.',
      contents: 'Verify.',
      fetchImpl: mockAnthFetch,
      onDelta: (ev) => {
        if (ev.delta) anthDeltas.push(ev.delta);
        if (ev.thoughtDelta) anthThoughts.push(ev.thoughtDelta);
      },
    });
    assert.equal(anthRes.text, 'Verified answer.');
    assert.equal(anthDeltas.join(''), 'Verified answer.');
    assert.equal(anthThoughts.join(''), 'Checking facts. ');
    assert.equal(anthRes.usage?.promptTokens, 16);
    assert.equal(anthRes.usage?.completionTokens, 6);
    assert.equal(anthRes.usage?.cachedTokens, 4);

    // Non-SSE JSON fallback
    const jsonDeltas: string[] = [];
    const mockJsonFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ finish_reason: 'stop', message: { content: 'Fallback JSON response' } }],
          usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const jsonRes = await streamUniversalLlmCompletion({
      model: 'openai:gpt-4o-mini',
      systemInstruction: 'Be concise.',
      contents: 'Test fallback.',
      fetchImpl: mockJsonFetch,
      onDelta: (ev) => {
        if (ev.delta) jsonDeltas.push(ev.delta);
      },
    });
    assert.equal(jsonRes.text, 'Fallback JSON response');
    assert.equal(jsonDeltas.join(''), 'Fallback JSON response');

    // HTTP 400 stream rejection fallback -> non-streaming retry
    let calls = 0;
    const mockRejectStreamFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('{"error":"stream parameter is unsupported"}', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ finish_reason: 'stop', message: { content: 'Non-streaming ok' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const fbRes = await streamUniversalLlmCompletion({
      model: 'openai:gpt-4o-mini',
      systemInstruction: 'Sys',
      contents: 'Hi',
      fetchImpl: mockRejectStreamFetch,
    });
    assert.equal(fbRes.text, 'Non-streaming ok');
    assert.equal(calls, 2);

    // Mid-stream failure preserves partial text in PartialStreamError
    const mockPartialErrorFetch: typeof fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Partial output "}}]}\n\n'));
            controller.enqueue(new TextEncoder().encode('data: {"error":{"message":"upstream dropped"}}\n\n'));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    await assert.rejects(
      () =>
        streamUniversalLlmCompletion({
          model: 'openai:gpt-4o-mini',
          systemInstruction: 'Sys',
          contents: 'Drop me',
          fetchImpl: mockPartialErrorFetch,
        }),
      (err: unknown) => {
        assert.ok(err instanceof PartialStreamError);
        assert.equal(err.partialText, 'Partial output ');
        return true;
      },
    );
  } finally {
    setProviderKeyStorePathForTests(null);
    fs.rmSync(keyDir, { recursive: true, force: true });
  }
});

test('createPartialTextFlusher persists incremental partial_text to chats.db and emits token deltas', async () => {
  const env = setupIsolatedEnv('council-p3-flush-');
  try {
    const session = makeBaseSession('p3-flush-1');
    saveCouncilSessionToDb(session);

    const emitted: Array<{ offset: number; delta: string }> = [];
    const flusher = createPartialTextFlusher({
      councilId: session.id,
      messageId: `${session.id}-a1`,
      runId: 'run-123',
      throttleMs: 60,
      onEmitDelta: (ev) => emitted.push({ offset: ev.offset, delta: ev.delta }),
    });

    flusher.appendDelta('Hello ');
    flusher.appendDelta('streaming ');
    await new Promise((r) => setTimeout(r, 95));
    flusher.appendDelta('world!');
    flusher.flush({ status: 'partial', stage: 'stopped', errorMessage: 'Interrupted mid-stream' });
    flusher.dispose();

    assert.deepEqual(emitted, [
      { offset: 0, delta: 'Hello ' },
      { offset: 6, delta: 'streaming ' },
      { offset: 16, delta: 'world!' },
    ]);

    const messages = getAllChatMessagesForBranch(session.id, 'main');
    const a1 = messages.find((m) => m.id === `${session.id}-a1`);
    assert.ok(a1);
    assert.equal(a1.partialText, 'Hello streaming world!');
    assert.equal(a1.status, 'partial');
    assert.equal(a1.stage, 'stopped');
    assert.equal(a1.runId, 'run-123');
  } finally {
    env.cleanup();
  }
});

test('superseded run abort guard prevents Run A from clobbering Run B state (C-01) and removes auto-verified shortcut', async () => {
  const env = setupIsolatedEnv('council-p3-c01-');
  try {
    const session = makeBaseSession('p3-c01-1');
    saveCouncilSessionToDb(session);

    // Run A is superseded by Run B: isActiveRun() returns false
    const ctrlA = new AbortController();
    let runAAborted = false;
    await handleChatQa({
      session,
      prompt: 'Old question',
      assistantMsgId: `${session.id}-a1`,
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      classification: { intent: 'chat_qa', confidence: 'high', reason: 'test', explicitOverride: false, isMultiTopicPrompt: false },
      signal: ctrlA.signal,
      deps: {
        runId: 'run-A',
        isActiveRun: () => false,
        broadcastSession: () => {
          runAAborted = true;
        },
        callModel: async () => {
          ctrlA.abort();
          throw new DOMException('Aborted', 'AbortError');
        },
      },
    });
    assert.equal(runAAborted, false);
    assert.equal(session.orchestrationStage, 'planning');
    assert.equal(session.members[0].state, 'working');

    // Run A inside executeChatResearchPipeline also must not clobber Run B
    const activeMap = new Map<string, AbortController>();
    const ctrlB = new AbortController();
    activeMap.set(session.id, ctrlB);
    await executeChatResearchPipeline(
      session,
      'Old deep research',
      `${session.id}-a1`,
      'openai:gpt-4o-mini',
      'LOW',
      'fast',
      false,
      ctrlA,
      {
        broadcastSession: () => {},
        addPieceToCouncil: () => [],
        getScopedDocIds: () => undefined,
        activeRunControllers: activeMap,
        isActiveRun: (_cid, rid) => rid === 'run-B',
      },
      undefined,
      { runId: 'run-A' },
    );
    assert.equal(session.orchestrationStage, 'planning');
    assert.equal(session.members[0].state, 'working');
    assert.equal(activeMap.get(session.id), ctrlB);

    // handleTargetedResearchAppend must mark newly added citations as 'unaudited', never hardcoded 'verified'
    session.orchestrationStage = 'planning';
    const meta = await handleTargetedResearchAppend({
      session,
      prompt: 'Research lithium recycling rates and add to the report',
      assistantMsgId: `${session.id}-a1`,
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      classification: {
        intent: 'targeted_research_append',
        confidence: 'high',
        reason: 'test',
        targetedKind: 'append_topic',
        explicitOverride: false,
        isMultiTopicPrompt: false,
      },
      signal: new AbortController().signal,
      deps: {
        runId: 'run-C',
        isActiveRun: () => true,
        broadcastSession: () => {},
        saveRevisionSnapshot: () => ({ id: 'rev-1', councilId: session.id, revision: 2, markdown: '', label: '', author: '', summary: '', wordCount: 0, createdAt: '' }),
        runScoutSearch: async () => [
          { title: 'Recycling Study 2026', url: 'https://example.org/recycling', snippet: '95% recovery rate achieved.' },
        ],
        callModel: async () => ({
          text: '## Lithium Recycling\n\nModern hydrometallurgy reaches 95% recovery [ev-1].',
          usedModel: 'openai:gpt-4o-mini',
          durationMs: 12,
          truncated: false,
        }),
      },
    });
    assert.equal(meta.updatedReport, true);
    assert.ok(session.citations.length >= 1);
    assert.equal(session.citations[0].verdict, 'unaudited');
  } finally {
    env.cleanup();
  }
});

test('startup recovery marks running checkpoints interrupted, preserves partial_text, and resume skips completed stages', async () => {
  const env = setupIsolatedEnv('council-p3-resume-');
  try {
    const session = makeBaseSession('p3-resume-1');
    session.orchestrationStage = 'synthesizing';
    saveCouncilSessionToDb(session);

    upsertChatMessage(session.id, {
      id: 'p3-resume-msg',
      role: 'assistant',
      text: 'Working...',
      partialText: 'Halfway generated monograph paragraph...',
      status: 'streaming',
      stage: 'synthesizing',
      runId: 'run-crash-1',
      timestamp: new Date().toISOString(),
    });
    upsertRunCheckpoint({
      runId: 'run-crash-1',
      councilId: session.id,
      branchId: 'main',
      assistantMsgId: 'p3-resume-msg',
      kind: 'full_deep_research',
      status: 'running',
      currentStage: 'synthesis',
      completedStages: ['planning', 'scout', 'critique_matrix'],
      checkpoint: {
        userPrompt: 'Resume test topic',
        model: 'openai:gpt-4o-mini',
        thinkingLevel: 'LOW',
        researchMode: 'fast',
      },
      model: 'openai:gpt-4o-mini',
    });

    const report = recoverInterruptedRunsOnStartup();
    assert.equal(report.recoveredCheckpoints, 1);
    assert.equal(report.recoveredMessages, 2); // base session assistant message + p3-resume-msg
    assert.equal(report.recoveredSessions, 1);

    const cp = getRunCheckpoint('run-crash-1');
    assert.equal(cp?.status, 'interrupted');
    const msgs = getAllChatMessagesForBranch(session.id, 'main');
    const recoveredMsg = msgs.find((m) => m.id === 'p3-resume-msg');
    assert.equal(recoveredMsg?.status, 'interrupted');
    assert.equal(recoveredMsg?.partialText, 'Halfway generated monograph paragraph...');

    const hydrated = getCouncilSession(session.id);
    assert.equal(hydrated?.orchestrationStage, 'stopped');

    // Promote verified ledger items into pinned_memory
    const promotedCount = promoteResearchLedgerToPinnedMemory(session.id, [
      { title: 'Verified [ev-1]', content: 'Core empirical benchmark: 94.2%', priority: 140 },
      { title: 'Verified [ev-1]', content: 'Core empirical benchmark: 94.2% (updated)', priority: 140 },
    ]);
    assert.equal(promotedCount, 2);
    const pinned = listPinnedMemory(session.id, { activeOnly: true });
    const ledgerPins = pinned.filter((p) => p.kind === 'research_ledger');
    assert.equal(ledgerPins.length, 1);
    assert.ok(ledgerPins[0].content.includes('updated'));

    // resumeInterruptedRun accepts interrupted checkpoint and flips state back to active/planning
    const resumed = resumeInterruptedRun(session.id, 'run-crash-1');
    assert.equal(resumed.runId, 'run-crash-1');
    assert.equal(resumed.session.orchestrationStage, 'planning');
    removeCouncilSession(session.id);
  } finally {
    env.cleanup();
  }
});

test('board tail caps at 200 in RAM while preserving full history in chats.db (C-03)', () => {
  const env = setupIsolatedEnv('council-p3-board-');
  try {
    const session = makeBaseSession('p3-board-1');
    saveCouncilSessionToDb(session);

    for (let i = 0; i < 245; i++) {
      postBoardInternal(session, 'coordinator', `Post number ${i + 1} [done]`, 'main', { skipWake: true });
    }
    rebuildNarratorView(session);
    assert.equal(session.board.length, BOARD_MEMORY_TAIL_LIMIT);
    assert.equal(session.board[0].seq, 46);
    assert.equal(session.board[session.board.length - 1].seq, 245);

    const dbPage = getBoardMessagesPage(session.id, { limit: 300 });
    assert.equal(dbPage.messages.length, 245);
    assert.equal(dbPage.messages[0].seq, 1);
    assert.equal(dbPage.messages[dbPage.messages.length - 1].seq, 245);
  } finally {
    env.cleanup();
  }
});

test('SSE hub enforces windowed payloads, byte budget, chat_token_delta, and backpressure snapshot resync (C-06, C-12)', () => {
  const session = makeBaseSession('p3-sse-1');
  session.chat = Array.from({ length: 90 }, (_, i) => ({
    id: `m-${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${i}`,
    timestamp: '2026-12-20T00:00:00.000Z',
  }));
  session.board = Array.from({ length: 160 }, (_, i) => ({
    seq: i + 1,
    channel: 'main',
    author: 'coordinator',
    text: `Board ${i + 1}`,
    timestamp: '2026-12-20T00:00:00.000Z',
    mentions: [],
    channelMentions: [],
    isAll: false,
    isDone: false,
    isStall: false,
    isQuota: false,
    isFeedback: false,
    isDefaultFeedback: false,
    refs: [],
  }));

  const windowed = buildWindowedWireSession(session);
  assert.equal(windowed.chat.length, SSE_WINDOW_MAX_CHAT_TURNS);
  assert.equal(windowed.board.length, SSE_WINDOW_MAX_BOARD_POSTS);

  const hub = createSseSessionHub({ heartbeatIntervalMs: 0, maxHistoryBytes: 6_000 });
  const emitter = new EventEmitter();
  const written: string[] = [];
  let acceptWrites = true;
  const mockRes = {
    writableEnded: false,
    destroyed: false,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    once: emitter.once.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    write(chunk: string) {
      if (!acceptWrites) return false;
      written.push(chunk);
      return true;
    },
    end() {
      (mockRes as { writableEnded: boolean }).writableEnded = true;
    },
  } as unknown as Response;

  const unsub = hub.registerClient(session, mockRes);
  assert.ok(hub.getHistoryBytes(session.id) <= 6_000 || hub.getHistorySize(session.id) === 1);

  const deltaSeq = hub.emitTokenDelta({
    councilId: session.id,
    messageId: 'm-89',
    runId: 'run-x',
    offset: 0,
    delta: 'abc',
  });
  assert.ok(deltaSeq >= 2);
  assert.ok(written.some((w) => w.includes('event: chat_token_delta') && w.includes('"delta":"abc"')));

  // Simulate backpressure exceeding SSE_MAX_BACKPRESSURE_FRAMES -> triggers snapshot resync on drain
  acceptWrites = false;
  hub.emitTokenDelta({
    councilId: session.id,
    messageId: 'm-89',
    runId: 'run-x',
    offset: 3,
    delta: 'first-bp',
  });
  acceptWrites = true; // Next write returns true only after drain fires
  // Wait — trigger > 200 backpressured deltas by keeping acceptWrites = false while queueing
  acceptWrites = false;
  for (let i = 0; i <= SSE_MAX_BACKPRESSURE_FRAMES + 5; i++) {
    session.updatedAt = `2026-12-20T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`;
    hub.flushBroadcast(session);
  }
  const beforeDrain = written.length;
  acceptWrites = true;
  emitter.emit('drain');
  const afterDrain = written.slice(beforeDrain);
  assert.equal(afterDrain.length, 1);
  assert.ok(afterDrain[0].includes('event: session_snapshot'));
  unsub();
});

test('withSessionLock serializes concurrent mutations (C-20) and waveExecutor catches losing Promise.race (C-16)', async () => {
  const order: string[] = [];
  await Promise.all([
    withSessionLock('s1', async () => {
      order.push('a-start');
      await new Promise((r) => setTimeout(r, 30));
      order.push('a-end');
    }),
    withSessionLock('s1', async () => {
      order.push('b-start');
      order.push('b-end');
    }),
  ]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);

  let unhandled = false;
  const onUnhandled = () => {
    unhandled = true;
  };
  process.once('unhandledRejection', onUnhandled);
  try {
    const summary = await executeBoundedWaves({
      items: ['slow-reject'],
      timeoutMs: 25,
      maxRetries: 0,
      execute: async () => {
        await new Promise((r) => setTimeout(r, 60));
        throw new Error('Late boom after timeout');
      },
    });
    assert.equal(summary.failed.length, 1);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(unhandled, false);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('createAsyncCompressionMiddleware compresses JSON asynchronously and bypasses SSE (C-11)', async () => {
  const mw = createAsyncCompressionMiddleware();

  // Compress >=1024B JSON via gzip
  const payload = JSON.stringify({ data: 'x'.repeat(2048) });
  const headers = new Map<string, string>();
  const outChunks: Buffer[] = [];
  const emitter = new EventEmitter();
  const res = {
    statusCode: 200,
    writableEnded: false,
    destroyed: false,
    headersSent: false,
    setHeader(k: string, v: string) {
      headers.set(k.toLowerCase(), String(v));
    },
    getHeader(k: string) {
      return headers.get(k.toLowerCase());
    },
    removeHeader(k: string) {
      headers.delete(k.toLowerCase());
    },
    vary() {},
    once: emitter.once.bind(emitter),
    on: emitter.on.bind(emitter),
    write(chunk: Buffer | string) {
      outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: Buffer | string | (() => void), cb?: () => void) {
      if (chunk && typeof chunk !== 'function') {
        outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      (this as { writableEnded?: boolean }).writableEnded = true;
      if (typeof chunk === 'function') chunk();
      else if (typeof cb === 'function') cb();
      return this;
    },
  } as unknown as Response;
  res.setHeader('Content-Type', 'application/json');
  const req = { method: 'GET', path: '/api/councils/abc', headers: { 'accept-encoding': 'gzip' } } as unknown as Request;
  await new Promise<void>((resolve) => {
    mw(req, res, () => {
      res.end(payload, () => resolve());
    });
  });
  assert.equal(headers.get('content-encoding'), 'gzip');
  const gunzipped = zlib.gunzipSync(Buffer.concat(outChunks)).toString('utf8');
  assert.equal(gunzipped, payload);

  // Bypass SSE stream
  const sseHeaders = new Map<string, string>();
  const sseRes = {
    statusCode: 200,
    setHeader: (k: string, v: string) => sseHeaders.set(k.toLowerCase(), v),
    getHeader: (k: string) => sseHeaders.get(k.toLowerCase()),
    removeHeader: () => {},
    vary: () => {},
    write: () => true,
    end: () => {},
  } as unknown as Response;
  const sseReq = { method: 'GET', path: '/api/councils/abc/stream', headers: { 'accept-encoding': 'br, gzip' } } as unknown as Request;
  let nextCalled = false;
  mw(sseReq, sseRes, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(sseHeaders.get('content-encoding'), undefined);
});

test('uploadTemp reads and cleans up temp files, caches stay bounded, and removeCouncilSession cleans jobs (C-13, C-18)', async () => {
  const env = setupIsolatedEnv('council-p3-clean-');
  try {
    const tmpFile = path.join(env.root, 'upload-test.txt');
    fs.writeFileSync(tmpFile, 'hello disk upload');
    const mockFile = { path: tmpFile, originalname: 'upload-test.txt' } as Express.Multer.File;
    const buf = await readMulterFileBuffer(mockFile);
    assert.equal(buf.toString('utf8'), 'hello disk upload');
    await cleanupUploadedFiles([mockFile]);
    assert.equal(fs.existsSync(tmpFile), false);

    // modelQuarantineMap cap at 256
    clearModelQuarantine();
    for (let i = 0; i < MAX_MODEL_QUARANTINE_ENTRIES + 40; i++) {
      quarantineModel(`provider:model-${i}`, 'err', 60_000, 'rate_limit');
    }
    assert.ok(getModelQuarantineSize() <= MAX_MODEL_QUARANTINE_ENTRIES);
    clearModelQuarantine();

    // ledgerCache LRU cap at 32
    for (let i = 0; i < MAX_LEDGER_CACHE_ENTRIES + 10; i++) {
      recordSessionLlmUsage({
        councilId: `lru-council-${i}`,
        provider: 'openai',
        model: 'openai:gpt-4o-mini',
        usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0, totalTokens: 15 },
      });
    }
    assert.ok(getLedgerCacheSize() <= MAX_LEDGER_CACHE_ENTRIES);

    // removeCouncilSession cleans extraction jobs without throwing
    const created = createCouncilSession({
      title: 'Cleanup Target',
      researchBrief: 'Test session deletion cleanup',
      autoRun: false,
      skipPresetWorkers: true,
    });
    const store = getExtractionQueueStore();
    store.createJob({
      councilId: created.id,
      evidence: [
        {
          id: 'ev-1',
          provider: 'openalex',
          query: 'test',
          url: 'https://example.org/p1',
          title: 'Paper 1',
          rawSnippet: 'Snippet',
          extractedFacts: [],
          retrievedBy: 'coordinator',
          retrievedAt: new Date().toISOString(),
        },
      ],
      columns: [{ id: 'summary', label: 'Summary', description: 'Summary' }],
      model: 'openai:gpt-4o-mini',
    });
    assert.equal(store.listJobsForCouncil(created.id).length, 1);
    assert.equal(removeCouncilSession(created.id), true);
    assert.equal(store.listJobsForCouncil(created.id).length, 0);
  } finally {
    env.cleanup();
  }
});

test('handleChatQa flushes final partial_text to SQLite when aborted mid-stream (C-08 regression)', async () => {
  const env = setupIsolatedEnv('council-p3-abort-flush-');
  try {
    const cid = 'abort-flush-1';
    const session = makeBaseSession(cid);
    session.orchestrationStage = 'idle';
    session.chat = [
      {
        id: 'af-u1',
        role: 'user',
        text: 'Summarize thermal stability.',
        timestamp: '2026-12-20T12:00:00.000Z',
        seq: 1,
        branchId: 'main',
      },
      {
        id: 'af-a1',
        role: 'assistant',
        text: '',
        timestamp: '2026-12-20T12:00:01.000Z',
        seq: 2,
        branchId: 'main',
        status: 'streaming',
        stage: 'planning',
      },
    ];
    saveCouncilSessionToDb(session);

    const ctrl = new AbortController();
    await handleChatQa({
      session,
      prompt: 'Summarize thermal stability.',
      assistantMsgId: 'af-a1',
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      classification: {
        intent: 'chat_qa',
        confidence: 'high',
        reason: 'test',
        explicitOverride: false,
        isMultiTopicPrompt: false,
      },
      signal: ctrl.signal,
      deps: {
        broadcastSession: () => {},
        runId: 'run-abort-flush',
        isActiveRun: () => true,
        callModel: async (params) => {
          await params.onDelta?.('Partial streamed paragraph preserved on abort.', 0);
          ctrl.abort();
          const err = new Error('Aborted mid-generation');
          err.name = 'AbortError';
          throw err;
        },
      },
    });

    const persisted = getAllChatMessagesForBranch(cid, 'main').find((m) => m.id === 'af-a1');
    assert.ok(persisted);
    assert.equal(persisted.status, 'partial');
    assert.equal(persisted.partialText, 'Partial streamed paragraph preserved on abort.');
  } finally {
    env.cleanup();
  }
});

test('context_overflow retry replaces stale cachedPrefix in both standard and streaming paths (B-02 regression)', async () => {
  const keyDir = makeTempDir('council-p3-ovf-prefix-');
  setProviderKeyStorePathForTests(path.join(keyDir, 'provider_keys.json'));
  try {
    setProviderKey('openai', { apiKey: 'sk-test-overflow-prefix' });
    const seenBodies: string[] = [];

    const runCase = async (withStream: boolean) => {
      seenBodies.length = 0;
      let calls = 0;
      const mockFetch: typeof fetch = async (_url, init) => {
        calls += 1;
        seenBodies.push(String(init?.body ?? ''));
        if (calls === 1) {
          return new Response(
            JSON.stringify({ error: { message: 'maximum context length exceeded (context_length_exceeded)' } }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        if (withStream) {
          return new Response(
            makeReadableStreamFromChunks([
              'data: {"choices":[{"delta":{"content":"Recovered ok"}}]}\n\n',
              'data: [DONE]\n\n',
            ]),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Recovered ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      };

      const res = await callGeminiWithThinkingFallback({
        model: 'openai:gpt-4o-mini',
        thinkingLevel: 'LOW',
        systemInstruction: 'System',
        contents: 'Original huge prompt',
        cachedPrefix: { key: 'old', content: 'STALE_UNCOMPACTED_PREFIX_999', ttlSeconds: 60 },
        bypassCache: true,
        fetchImpl: mockFetch,
        ...(withStream ? { onDelta: () => {} } : {}),
        onContextOverflow: async () => ({
          contents: 'Compact prompt',
          cachedPrefix: { key: 'new', content: 'FRESH_COMPACTED_PREFIX_111', ttlSeconds: 60 },
        }),
      });
      assert.equal(res.overflowRecovered, true);
      assert.equal(calls, 2);
      assert.match(seenBodies[0], /STALE_UNCOMPACTED_PREFIX_999/);
      assert.doesNotMatch(seenBodies[1], /STALE_UNCOMPACTED_PREFIX_999/);
      assert.match(seenBodies[1], /FRESH_COMPACTED_PREFIX_111/);
    };

    await runCase(false);
    await runCase(true);
  } finally {
    setProviderKeyStorePathForTests(null);
    fs.rmSync(keyDir, { recursive: true, force: true });
  }
});
