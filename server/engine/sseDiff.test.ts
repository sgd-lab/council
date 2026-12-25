import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import express, { type Response } from 'express';
import {
  createSseSessionHub,
  DEFAULT_SSE_HISTORY_LIMIT,
  parseLastEventId,
} from './sseDiff';
import {
  applyChatTokenDelta,
  applySessionDelta,
  type ChatTokenDeltaPacket,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../src/council/sseDelta';
import type { CouncilSession } from '../../src/council/types';
import { closeChatsDb, saveCouncilSessionToDb, setChatsDbPathForTests } from '../chatsDb';
import { setWorkspacesRootForTests } from '../workspaceStore';
import { clearCouncilSessionCache, getCouncilSession } from '../councilEngine';
import { createCollabRouter } from '../routes/collabRoutes';
import { createProvenanceRouter } from '../routes/provenanceRoutes';
import { createProtocolRouter } from '../routes/protocolRoutes';
import { createExportRouter } from '../routes/exportRoutes';

interface RecordedFrame {
  id: number;
  event: string;
  data: string;
  bytes: number;
}

function createMockSseResponse(): {
  res: Response;
  frames: RecordedFrame[];
  heartbeats: string[];
  ended: () => boolean;
  emitClose: () => void;
  closeListenerCount: () => number;
} {
  const emitter = new EventEmitter();
  const frames: RecordedFrame[] = [];
  const heartbeats: string[] = [];
  let isEnded = false;
  const res = {
    writableEnded: false,
    destroyed: false,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    write(chunk: string) {
      if (chunk === ': keep-alive\n\n') {
        heartbeats.push(chunk);
        return true;
      }
      const match = /^id:\s*(\d+)\nevent:\s*([^\n]+)\ndata:\s*([^\n]+)\n\n$/.exec(chunk);
      if (match) {
        frames.push({
          id: Number(match[1]),
          event: match[2].trim(),
          data: match[3],
          bytes: Buffer.byteLength(chunk, 'utf8'),
        });
      }
      return true;
    },
    end() {
      isEnded = true;
      (res as { writableEnded: boolean }).writableEnded = true;
    },
  } as unknown as Response;
  return {
    res,
    frames,
    heartbeats,
    ended: () => isEnded,
    emitClose: () => {
      emitter.emit('close');
    },
    closeListenerCount: () => emitter.listenerCount('close'),
  };
}

function makeSession(evidenceCount = 120): CouncilSession {
  return {
    id: 'hub-test-1',
    title: 'Hub Test Council',
    researchBrief: 'Test SSE hub delta streaming',
    status: 'active',
    orchestrationStage: 'researching',
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'MEDIUM',
    boardSeq: 1,
    channels: [],
    members: [
      {
        name: 'coordinator',
        role: 'coordinator',
        chessPiece: 'king',
        title: 'Council Chair',
        model: 'gemini-4-hydrogen',
        state: 'working',
        channels: ['main'],
        ownedSections: [],
        wakeMode: 'mentions',
        workspace: 'inherit',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'user',
        addedAt: '2026-12-13T10:00:00.000Z',
        turnCount: 1,
        currentAction: 'Starting',
        brief: 'Lead research',
        conversation: [],
      },
    ],
    board: [],
    sections: [],
    evidence: Array.from({ length: evidenceCount }, (_, i) => ({
      id: `ev-${i + 1}`,
      provider: 'openalex' as const,
      query: `q-${i + 1}`,
      url: `https://example.org/${i + 1}`,
      title: `Source Paper ${i + 1}`,
      rawSnippet: 'Evidence abstract text with empirical metrics. '.repeat(15),
      extractedFacts: [`Metric ${i + 1}: 94.2%`],
      retrievedBy: 'coordinator',
      retrievedAt: '2026-12-13T10:00:00.000Z',
    })),
    citations: [],
    chat: [],
    liveActivities: [],
    report: {
      title: 'Hub Test Council',
      markdown: '# Report\n\n' + 'Long scholarly manuscript paragraph with verified facts [ev-1]. '.repeat(900),
      wordCount: 9000,
      revision: 1,
      updatedAt: '2026-12-13T10:00:00.000Z',
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 1,
      updated_at: '2026-12-13T10:00:00.000Z',
      goal: { title: 'Hub Test Council', line: 'Working' },
      headline: 'Active',
      running_summary: 'Working',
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
      lastTickAt: '2026-12-13T10:00:00.000Z',
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: {
      mode: 'auto',
      enabledProviders: ['openalex'],
      fallbackToGoogleSearch: true,
    },
  };
}

test('parseLastEventId parses valid non-negative integer cursors and rejects invalid values', () => {
  assert.equal(parseLastEventId(0), 0);
  assert.equal(parseLastEventId(42), 42);
  assert.equal(parseLastEventId('0'), 0);
  assert.equal(parseLastEventId(' 128 '), 128);
  assert.equal(parseLastEventId(-1), null);
  assert.equal(parseLastEventId(1.5), null);
  assert.equal(parseLastEventId(''), null);
  assert.equal(parseLastEventId('abc'), null);
  assert.equal(parseLastEventId('12px'), null);
  assert.equal(parseLastEventId(null), null);
  assert.equal(parseLastEventId(undefined), null);
});

test('SseSessionHub streams initial session_snapshot and lossless monotonic session_delta updates with monotonic id frames', () => {
  const hub = createSseSessionHub({ heartbeatIntervalMs: 0 });
  const session = makeSession(120);
  const clientA = createMockSseResponse();

  const unsubA = hub.registerClient(session, clientA.res);
  assert.equal(clientA.frames.length, 1);
  assert.equal(clientA.frames[0].id, 1);
  assert.equal(clientA.frames[0].event, 'session_snapshot');

  const snapA = JSON.parse(clientA.frames[0].data) as SessionSnapshotPacket;
  assert.equal(snapA.seq, 1);
  let stateA: CouncilSession = snapA.session;

  const noopStats = hub.flushBroadcast(session);
  assert.equal(noopStats?.skipped, true);
  assert.equal(clientA.frames.length, 1);

  session.members[0].currentAction = 'Synthesizing section 1';
  session.updatedAt = '2026-12-13T10:00:02.000Z';
  const stats1 = hub.flushBroadcast(session);
  assert.equal(stats1?.skipped, false);
  assert.equal(stats1?.seq, 2);
  assert.equal(clientA.frames.length, 2);
  assert.equal(clientA.frames[1].id, 2);
  assert.equal(clientA.frames[1].event, 'session_delta');

  const delta1 = JSON.parse(clientA.frames[1].data) as SessionDeltaPacket;
  assert.equal(delta1.prevSeq, 1);
  assert.equal(delta1.seq, 2);
  stateA = applySessionDelta(stateA, delta1);
  assert.deepEqual(stateA, JSON.parse(JSON.stringify(session)));

  const clientB = createMockSseResponse();
  const unsubB = hub.registerClient(session, clientB.res);
  assert.equal(clientB.frames.length, 1);
  assert.equal(clientB.frames[0].id, 2);
  assert.equal(clientB.frames[0].event, 'session_snapshot');
  const snapB = JSON.parse(clientB.frames[0].data) as SessionSnapshotPacket;
  assert.equal(snapB.seq, 2);
  let stateB: CouncilSession = snapB.session;

  session.report.markdown += '\n\n## Final Verdict\nConfirmed [ev-120].';
  session.report.revision = 2;
  session.updatedAt = '2026-12-13T10:00:05.000Z';
  const stats2 = hub.flushBroadcast(session);
  assert.equal(stats2?.seq, 3);
  assert.ok((stats2?.deltaBytes ?? 99999) < 1024, `Expected compact delta < 1KB, got ${stats2?.deltaBytes}`);

  assert.equal(clientA.frames[2].id, 3);
  assert.equal(clientB.frames[1].id, 3);
  const delta2A = JSON.parse(clientA.frames[2].data) as SessionDeltaPacket;
  const delta2B = JSON.parse(clientB.frames[1].data) as SessionDeltaPacket;
  stateA = applySessionDelta(stateA, delta2A);
  stateB = applySessionDelta(stateB, delta2B);
  assert.deepEqual(stateA, JSON.parse(JSON.stringify(session)));
  assert.deepEqual(stateB, JSON.parse(JSON.stringify(session)));

  const legacyClient = createMockSseResponse();
  const unsubLegacy = hub.registerClient(session, legacyClient.res, { legacy: true });
  assert.equal(legacyClient.frames[0].id, 3);
  assert.equal(legacyClient.frames[0].event, 'state');

  unsubA();
  unsubB();
  unsubLegacy();
  hub.closeCouncilClients(session.id);
});

test('SseSessionHub replays exact missed frames on reconnect with Last-Event-ID and streams live updates without drift', () => {
  const hub = createSseSessionHub({ historyLimit: DEFAULT_SSE_HISTORY_LIMIT, heartbeatIntervalMs: 0 });
  const session = makeSession(8);
  const initialClient = createMockSseResponse();

  const unsubInitial = hub.registerClient(session, initialClient.res);
  assert.equal(initialClient.frames.length, 1);
  assert.equal(initialClient.frames[0].id, 1);
  let reconstructed = (JSON.parse(initialClient.frames[0].data) as SessionSnapshotPacket).session;

  // seq 2 while connected
  session.members[0].currentAction = 'Step 2';
  session.updatedAt = '2026-12-13T10:00:02.000Z';
  hub.flushBroadcast(session);
  assert.equal(initialClient.frames.length, 2);
  assert.equal(initialClient.frames[1].id, 2);
  reconstructed = applySessionDelta(
    reconstructed,
    JSON.parse(initialClient.frames[1].data) as SessionDeltaPacket,
  );

  // Client disconnects transiently at cursor id=2
  unsubInitial();
  assert.equal(hub.hasClients(session.id), false);

  // Three updates occur while disconnected (seq 3, 4, 5)
  for (let step = 3; step <= 5; step++) {
    session.members[0].currentAction = `Step ${step}`;
    session.view.as_of_seq = step;
    session.updatedAt = `2026-12-13T10:00:0${step}.000Z`;
    const stats = hub.flushBroadcast(session);
    assert.equal(stats?.seq, step);
    assert.equal(stats?.clientCount, 0);
  }

  // Client reconnects with Last-Event-ID: "2" -> must replay ONLY 3, 4, 5 in strict order (no snapshot)
  const resumedClient = createMockSseResponse();
  const unsubResumed = hub.registerClient(session, resumedClient.res, { lastEventId: '2' });

  assert.deepEqual(
    resumedClient.frames.map((f) => ({ id: f.id, event: f.event })),
    [
      { id: 3, event: 'session_delta' },
      { id: 4, event: 'session_delta' },
      { id: 5, event: 'session_delta' },
    ],
  );
  for (const frame of resumedClient.frames) {
    reconstructed = applySessionDelta(
      reconstructed,
      JSON.parse(frame.data) as SessionDeltaPacket,
    );
  }
  assert.deepEqual(reconstructed, JSON.parse(JSON.stringify(session)));

  // Reconnecting when already caught up at seq 5 emits 0 catch-up frames, then receives live seq 6
  const upToDateClient = createMockSseResponse();
  const unsubUpToDate = hub.registerClient(session, upToDateClient.res, { lastEventId: 5 });
  assert.equal(upToDateClient.frames.length, 0);

  session.members[0].currentAction = 'Step 6 live';
  session.updatedAt = '2026-12-13T10:00:06.000Z';
  hub.flushBroadcast(session);

  assert.equal(resumedClient.frames.length, 4);
  assert.equal(resumedClient.frames[3].id, 6);
  assert.equal(upToDateClient.frames.length, 1);
  assert.equal(upToDateClient.frames[0].id, 6);
  assert.equal(upToDateClient.frames[0].event, 'session_delta');

  reconstructed = applySessionDelta(
    reconstructed,
    JSON.parse(resumedClient.frames[3].data) as SessionDeltaPacket,
  );
  assert.deepEqual(reconstructed, JSON.parse(JSON.stringify(session)));

  unsubResumed();
  unsubUpToDate();
  hub.closeCouncilClients(session.id);
});

test('SseSessionHub falls back to clean full session_snapshot when cursor is evicted or stale', () => {
  const hub = createSseSessionHub({ historyLimit: 3, heartbeatIntervalMs: 0 });
  const session = makeSession(4);
  const clientA = createMockSseResponse();
  const unsubA = hub.registerClient(session, clientA.res);

  // Produce seq 2..6 (buffer retains only [4, 5, 6] with historyLimit=3)
  for (let step = 2; step <= 6; step++) {
    session.members[0].currentAction = `Action ${step}`;
    session.updatedAt = `2026-12-13T10:00:0${step}.000Z`;
    hub.flushBroadcast(session);
  }
  assert.equal(hub.getSeq(session.id), 6);
  assert.equal(hub.getHistorySize(session.id), 3);

  // Cursor=3 is exactly oldestSeq - 1 (4 - 1 = 3) -> still contiguous, replays [4, 5, 6]
  const edgeClient = createMockSseResponse();
  const unsubEdge = hub.registerClient(session, edgeClient.res, { lastEventId: 3 });
  assert.deepEqual(
    edgeClient.frames.map((f) => ({ id: f.id, event: f.event })),
    [
      { id: 4, event: 'session_delta' },
      { id: 5, event: 'session_delta' },
      { id: 6, event: 'session_delta' },
    ],
  );

  // Cursor=2 was evicted (seq 3 missing) -> must emit full session_snapshot at id=6
  const evictedClient = createMockSseResponse();
  const unsubEvicted = hub.registerClient(session, evictedClient.res, { lastEventId: '2' });
  assert.equal(evictedClient.frames.length, 1);
  assert.equal(evictedClient.frames[0].id, 6);
  assert.equal(evictedClient.frames[0].event, 'session_snapshot');
  const evictedSnap = JSON.parse(evictedClient.frames[0].data) as SessionSnapshotPacket;
  assert.equal(evictedSnap.seq, 6);
  assert.deepEqual(evictedSnap.session, JSON.parse(JSON.stringify(session)));

  // Future/stale cursor (e.g., from previous server process) -> must emit full session_snapshot at id=6
  const staleFutureClient = createMockSseResponse();
  const unsubFuture = hub.registerClient(session, staleFutureClient.res, { lastEventId: '999' });
  assert.equal(staleFutureClient.frames.length, 1);
  assert.equal(staleFutureClient.frames[0].id, 6);
  assert.equal(staleFutureClient.frames[0].event, 'session_snapshot');

  unsubA();
  unsubEdge();
  unsubEvicted();
  unsubFuture();
  hub.closeCouncilClients(session.id);
});

test('SseSessionHub emits keep-alive heartbeat comments and guarantees zero timer leaks on close or unsubscribe', async () => {
  const hub = createSseSessionHub({ heartbeatIntervalMs: 20 });
  const session = makeSession(2);

  const clientByClose = createMockSseResponse();
  hub.registerClient(session, clientByClose.res);
  const clientByUnsub = createMockSseResponse();
  const unsub = hub.registerClient(session, clientByUnsub.res);

  assert.equal(hub.getActiveHeartbeatCount(), 2);
  assert.equal(clientByClose.closeListenerCount(), 1);

  await new Promise((resolve) => setTimeout(resolve, 65));
  assert.ok(
    clientByClose.heartbeats.length >= 1,
    `Expected at least 1 heartbeat comment, got ${clientByClose.heartbeats.length}`,
  );
  assert.equal(clientByClose.heartbeats[0], ': keep-alive\n\n');

  // Disconnect first client via socket close event (without calling unsubscribe)
  clientByClose.emitClose();
  assert.equal(hub.getActiveHeartbeatCount(), 1);
  assert.equal(clientByClose.closeListenerCount(), 0);

  const countAfterClose = clientByClose.heartbeats.length;
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(
    clientByClose.heartbeats.length,
    countAfterClose,
    'Closed socket must receive zero further heartbeats',
  );

  // Disconnect second client via explicit unsubscribe
  unsub();
  assert.equal(hub.getActiveHeartbeatCount(), 0);

  // Verify closeCouncilClients also clears active heartbeats cleanly
  const client3 = createMockSseResponse();
  hub.registerClient(session, client3.res);
  assert.equal(hub.getActiveHeartbeatCount(), 1);
  hub.closeCouncilClients(session.id);
  assert.equal(hub.getActiveHeartbeatCount(), 0);
  assert.equal(client3.ended(), true);
});

test('SseSessionHub sustained 8-flush/sec active updates stay well under 10 KB/s wire bandwidth', () => {
  const hub = createSseSessionHub({ heartbeatIntervalMs: 0 });
  const session = makeSession(120);
  const client = createMockSseResponse();
  const unsub = hub.registerClient(session, client.res);

  const initialSnapshotBytes = client.frames[0].bytes;
  let wireDeltaBytes = 0;

  for (let i = 1; i <= 8; i++) {
    session.updatedAt = `2026-12-13T10:00:0${i}.000Z`;
    session.members[0].currentAction = `Active step ${i}`;
    session.view.as_of_seq = i;
    if (i % 2 === 0) {
      session.boardSeq += 1;
      session.board.push({
        seq: session.boardSeq,
        channel: 'main',
        author: 'coordinator',
        text: `Milestone ${i} reached.`,
        mentions: [],
        channelMentions: [],
        isAll: false,
        isDone: false,
        isFeedback: false,
        isDefaultFeedback: false,
        isStall: false,
        isQuota: false,
        refs: [],
        timestamp: session.updatedAt,
      });
    }
    hub.flushBroadcast(session);
    const lastFrame = client.frames[client.frames.length - 1];
    assert.equal(lastFrame.id, i + 1);
    wireDeltaBytes += lastFrame.bytes;
  }

  assert.ok(initialSnapshotBytes > 120_000);
  assert.ok(
    wireDeltaBytes < 10_240,
    `Expected < 10 KB/s wire SSE bandwidth, got ${(wireDeltaBytes / 1024).toFixed(2)} KB/s`,
  );

  unsub();
  hub.closeCouncilClients(session.id);
});

test('SseSessionHub coalesces rapid token deltas, defers onSeqAdvance SQLite writes, and replays missed tokens cleanly on dropped reconnect', async () => {
  const persistedSeqs: Array<{ id: string; seq: number }> = [];
  const hub = createSseSessionHub({
    heartbeatIntervalMs: 0,
    tokenCoalesceMs: 35,
    seqPersistDebounceMs: 200,
    onSeqAdvance: (id, seq) => {
      persistedSeqs.push({ id, seq });
    },
  });
  const session = makeSession(10);
  session.chat.push({
    id: 'stream-msg-1',
    role: 'assistant',
    text: '',
    partialText: '',
    status: 'streaming',
    timestamp: '2026-12-25T00:00:00.000Z',
  });

  const peerClient = createMockSseResponse();
  const unsubPeer = hub.registerClient(session, peerClient.res);
  const clientA = createMockSseResponse();
  const unsubA = hub.registerClient(session, clientA.res);
  let stateA = (JSON.parse(clientA.frames[0].data) as SessionSnapshotPacket).session;
  const cursorBeforeDrop = clientA.frames[0].id;

  // Initial snapshot persisted once; reset counter before token burst
  persistedSeqs.length = 0;

  // Client A drops right before a 50-token streaming burst
  unsubA();

  let offset = 0;
  let expectedText = '';
  for (let i = 0; i < 50; i++) {
    const chunk = `t${i} `;
    hub.emitTokenDelta({
      councilId: session.id,
      messageId: 'stream-msg-1',
      runId: 'run-coalesce',
      offset,
      delta: chunk,
    });
    offset += chunk.length;
    expectedText += chunk;
  }

  // Zero synchronous SQLite onSeqAdvance writes during burst, and rapid tokens coalesced (leading-edge = 1 frame)
  assert.equal(persistedSeqs.length, 0);
  const peerTokenFramesBeforeFlush = peerClient.frames.filter((f) => f.event === 'chat_token_delta');
  assert.equal(peerTokenFramesBeforeFlush.length, 1);

  // Client A reconnects with Last-Event-ID -> hub flushes coalesced tokens and replays ONLY token deltas (zero full snapshot)
  const resumedA = createMockSseResponse();
  const unsubResumed = hub.registerClient(session, resumedA.res, { lastEventId: cursorBeforeDrop });
  assert.ok(resumedA.frames.length >= 2);
  assert.ok(resumedA.frames.every((f) => f.event === 'chat_token_delta'));
  for (const frame of resumedA.frames) {
    const pkt = JSON.parse(frame.data) as ChatTokenDeltaPacket;
    const applied = applyChatTokenDelta(stateA, pkt);
    assert.equal(applied.needsResync, false);
    stateA = applied.session;
  }
  assert.equal(stateA.chat[0].partialText, expectedText);

  // Terminal state flush immediately persists latest stream_seq once
  session.orchestrationStage = 'done';
  session.updatedAt = '2026-12-25T00:00:10.000Z';
  hub.flushBroadcast(session);
  assert.equal(persistedSeqs.length, 1);
  assert.equal(persistedSeqs[0].seq, hub.getSeq(session.id));

  unsubPeer();
  unsubResumed();

  // Single-client transient drop (0 connected clients during idle retention) still replays missed tokens via Last-Event-ID
  const soloCursor = hub.getSeq(session.id);
  hub.emitTokenDelta({
    councilId: session.id,
    messageId: 'stream-msg-1',
    runId: 'run-solo-drop',
    offset,
    delta: 'solo1 ',
  });
  offset += 'solo1 '.length;
  hub.emitTokenDelta({
    councilId: session.id,
    messageId: 'stream-msg-1',
    runId: 'run-solo-drop',
    offset,
    delta: 'solo2',
  });
  const soloResumed = createMockSseResponse();
  const unsubSolo = hub.registerClient(session, soloResumed.res, { lastEventId: soloCursor });
  assert.ok(soloResumed.frames.length >= 2);
  assert.ok(soloResumed.frames.every((f) => f.event === 'chat_token_delta'));
  assert.equal(
    soloResumed.frames.map((f) => (JSON.parse(f.data) as ChatTokenDeltaPacket).delta).join(''),
    'solo1 solo2',
  );
  unsubSolo();
  hub.closeCouncilClients(session.id);
});

test('SseSessionHub detects deep in-place mutations accurately despite structural sharing across unchanged slices', () => {
  const hub = createSseSessionHub({ heartbeatIntervalMs: 0 });
  const session = makeSession(25);
  const client = createMockSseResponse();
  const unsub = hub.registerClient(session, client.res);
  let state = (JSON.parse(client.frames[0].data) as SessionSnapshotPacket).session;

  // Deep in-place mutation inside evidence[12] + deleted optional field + report mutation
  session.evidence[12].title = 'In-Place Mutated Title';
  session.evidence[12].extractedFacts.push('New deep nested fact');
  session.evidence.push({
    id: 'ev-26',
    provider: 'openalex',
    query: 'q-26',
    url: 'https://example.org/26',
    title: 'Appended Paper 26',
    rawSnippet: 'Snippet 26',
    extractedFacts: ['Metric 26'],
    retrievedBy: 'coordinator',
    retrievedAt: '2026-12-25T00:01:00.000Z',
  });
  session.lastFailedPrompt = 'temporary';
  const s1 = hub.flushBroadcast(session);
  assert.equal(s1?.skipped, false);
  state = applySessionDelta(state, JSON.parse(client.frames[1].data) as SessionDeltaPacket);
  assert.deepEqual(state, JSON.parse(JSON.stringify(session)));

  // Delete top-level optional field in place
  delete session.lastFailedPrompt;
  const s2 = hub.flushBroadcast(session);
  assert.equal(s2?.skipped, false);
  state = applySessionDelta(state, JSON.parse(client.frames[2].data) as SessionDeltaPacket);
  assert.deepEqual(state, JSON.parse(JSON.stringify(session)));

  // Repeated no-op tick must skip cleanly
  const s3 = hub.flushBroadcast(session);
  assert.equal(s3?.skipped, true);

  unsub();
  hub.closeCouncilClients(session.id);
});

test('SseSessionHub enforces bounded LRU cap and idle TTL for disconnected councils', async () => {
  const hub = createSseSessionHub({
    heartbeatIntervalMs: 0,
    maxDisconnectedCouncils: 2,
    idleRetentionMs: 60,
  });

  for (const id of ['lru-1', 'lru-2', 'lru-3']) {
    const sess = makeSession(2);
    sess.id = id;
    const client = createMockSseResponse();
    const unsub = hub.registerClient(sess, client.res);
    unsub();
  }

  // LRU cap of 2 evicts lru-1 immediately
  assert.equal(hub.getRetainedCouncilCount(), 2);
  assert.equal(hub.getHistorySize('lru-1'), 0);
  assert.ok(hub.getHistorySize('lru-2') > 0);
  assert.ok(hub.getHistorySize('lru-3') > 0);

  // After idleRetentionMs, remaining disconnected councils are evicted cleanly
  await new Promise((r) => setTimeout(r, 110));
  assert.equal(hub.getRetainedCouncilCount(), 0);
});

test('collab/provenance/protocol/export routers resolve hot in-memory sessions first without DB re-hydration', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-mem-first-'));
  setWorkspacesRootForTests(tmpDir);
  setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
  clearCouncilSessionCache();

  const session = makeSession(4);
  session.id = 'mem-first-route-1';
  saveCouncilSessionToDb(session);

  // Hydrate into councilEngine in-memory cache, then mutate in-memory title/report without touching DB
  const cached = getCouncilSession(session.id);
  assert.ok(cached);
  cached.title = 'In-Memory Updated Title';
  cached.report.markdown = '# In-Memory Fresh Report\n\nLive unpersisted insight [ev-1].';

  const app = express();
  app.use(express.json());
  app.use(createCollabRouter());
  app.use(createProvenanceRouter());
  app.use(createProtocolRouter());
  app.use(createExportRouter());

  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const [collabRes, provRes, protoRes, shareRes] = await Promise.all([
      fetch(`${base}/api/councils/${session.id}/comments`),
      fetch(`${base}/api/councils/${session.id}/provenance`),
      fetch(`${base}/api/councils/${session.id}/protocol`),
      fetch(`${base}/api/councils/${session.id}/export/share-html`),
    ]);
    assert.equal(collabRes.status, 200);
    assert.equal(provRes.status, 200);
    assert.equal(protoRes.status, 200);
    assert.equal(shareRes.status, 200);

    const shareHtml = await shareRes.text();
    assert.ok(
      shareHtml.includes('Live unpersisted insight'),
      'share-html export must resolve fresh in-memory session instead of stale DB copy',
    );

    // Cache miss still falls back to SQLite seamlessly
    clearCouncilSessionCache();
    const coldRes = await fetch(`${base}/api/councils/${session.id}/comments`);
    assert.equal(coldRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    clearCouncilSessionCache();
    closeChatsDb();
    setWorkspacesRootForTests(null);
    setChatsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
