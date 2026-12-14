import test from 'node:test';
import assert from 'node:assert/strict';
import type { Response } from 'express';
import { createSseSessionHub } from './sseDiff';
import {
  applySessionDelta,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../src/council/sseDelta';
import type { CouncilSession } from '../../src/council/types';

interface RecordedFrame {
  event: string;
  data: string;
  bytes: number;
}

function createMockSseResponse(): { res: Response; frames: RecordedFrame[]; ended: () => boolean } {
  const frames: RecordedFrame[] = [];
  let isEnded = false;
  const res = {
    writableEnded: false,
    destroyed: false,
    write(chunk: string) {
      const match = /^event:\s*([^\n]+)\ndata:\s*([^\n]+)\n\n$/.exec(chunk);
      if (match) {
        frames.push({
          event: match[1].trim(),
          data: match[2],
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
  return { res, frames, ended: () => isEnded };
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

test('SseSessionHub streams initial session_snapshot and lossless monotonic session_delta updates', () => {
  const hub = createSseSessionHub();
  const session = makeSession(120);
  const clientA = createMockSseResponse();

  const unsubA = hub.registerClient(session, clientA.res);
  assert.equal(clientA.frames.length, 1);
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
  assert.equal(clientA.frames[1].event, 'session_delta');

  const delta1 = JSON.parse(clientA.frames[1].data) as SessionDeltaPacket;
  assert.equal(delta1.prevSeq, 1);
  assert.equal(delta1.seq, 2);
  stateA = applySessionDelta(stateA, delta1);
  assert.deepEqual(stateA, JSON.parse(JSON.stringify(session)));

  const clientB = createMockSseResponse();
  const unsubB = hub.registerClient(session, clientB.res);
  assert.equal(clientB.frames.length, 1);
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

  const delta2A = JSON.parse(clientA.frames[2].data) as SessionDeltaPacket;
  const delta2B = JSON.parse(clientB.frames[1].data) as SessionDeltaPacket;
  stateA = applySessionDelta(stateA, delta2A);
  stateB = applySessionDelta(stateB, delta2B);
  assert.deepEqual(stateA, JSON.parse(JSON.stringify(session)));
  assert.deepEqual(stateB, JSON.parse(JSON.stringify(session)));

  const legacyClient = createMockSseResponse();
  const unsubLegacy = hub.registerClient(session, legacyClient.res, { legacy: true });
  assert.equal(legacyClient.frames[0].event, 'state');

  unsubA();
  unsubB();
  unsubLegacy();
  hub.closeCouncilClients(session.id);
});

test('SseSessionHub sustained 8-flush/sec active updates stay well under 10 KB/s wire bandwidth', () => {
  const hub = createSseSessionHub();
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
    wireDeltaBytes += client.frames[client.frames.length - 1].bytes;
  }

  assert.ok(initialSnapshotBytes > 120_000);
  assert.ok(
    wireDeltaBytes < 10_240,
    `Expected < 10 KB/s wire SSE bandwidth, got ${(wireDeltaBytes / 1024).toFixed(2)} KB/s`,
  );

  unsub();
  hub.closeCouncilClients(session.id);
});
