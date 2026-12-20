import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { CouncilSession } from '../src/council/types';
import {
  ARTIFACT_INLINE_MAX_BYTES,
  BOARD_SESSION_HYDRATION_TAIL_LIMIT,
  allocateNextCitationId,
  allocateNextEvidenceId,
  allocateSessionEvidenceId,
  closeChatsDb,
  createPinnedMemory,
  deletePinnedMemory,
  generateUniqueCouncilId,
  getArtifact,
  getArtifactsDir,
  getBoardMessagesPage,
  getChatEmbeddings,
  getChatMessagesPage,
  getChatsDb,
  getCompactionSummaryMessages,
  getRunCheckpoint,
  insertCompactionSummary,
  listArtifacts,
  listBranches,
  listCompactionSummaries,
  listPinnedMemory,
  listRunCheckpoints,
  loadCouncilSessionFromDb,
  runInTransaction,
  saveCouncilSessionToDb,
  searchChatFts,
  setChatsDbPathForTests,
  storeArtifact,
  updatePinnedMemory,
  upsertBoardMessage,
  upsertChatEmbedding,
  upsertChatMessage,
  upsertRunCheckpoint,
} from './chatsDb';
import {
  createCouncilSession,
  editChatMessageAndResend,
  evictIdleHotSessions,
  getCouncilSession,
  getHotSessionCacheSize,
  initCouncilEngine,
  removeCouncilSession,
  retryChatMessage,
  setMaxHotSessionsForTests,
  stopChatResearch,
} from './councilEngine';
import {
  ExtractionQueueStore,
  getExtractionQueueStore,
  closeExtractionQueueStore,
  setExtractionQueueDbPathForTests,
} from './extractionQueue';
import { migrateLegacyWorkspacesOnStartup, resetLegacyMigrationCache } from './legacySessionMigrator';
import { createLongChatRouter } from './routes/longChatRoutes';
import { createPhase2Router } from './routes/phase2Routes';
import { setWorkspacesRootForTests, listCouncilSummaries, getWorkspacesRoot } from './workspaceStore';

function withTempEnv(fn: (ctx: { tmpDir: string; workspacesDir: string; exqPath: string }) => Promise<void> | void) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-chatsdb-test-'));
    const workspacesDir = path.join(tmpDir, 'workspaces');
    const exqPath = path.join(tmpDir, 'extraction_queue.db');
    fs.mkdirSync(workspacesDir, { recursive: true });
    setWorkspacesRootForTests(workspacesDir);
    setChatsDbPathForTests(null);
    setExtractionQueueDbPathForTests(exqPath);
    setMaxHotSessionsForTests(null);
    try {
      await fn({ tmpDir, workspacesDir, exqPath });
    } finally {
      setMaxHotSessionsForTests(null);
      closeExtractionQueueStore();
      setExtractionQueueDbPathForTests(null);
      closeChatsDb();
      setChatsDbPathForTests(null);
      setWorkspacesRootForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function makeBaseSession(id: string): CouncilSession {
  const now = '2026-12-20T12:00:00.000Z';
  return {
    id,
    title: `Session ${id}`,
    researchBrief: 'Investigate durable WAL storage reliability.',
    status: 'active',
    orchestrationStage: 'idle',
    createdAt: now,
    updatedAt: now,
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'HIGH',
    researchMode: 'deep',
    boardSeq: 0,
    channels: [
      { name: 'main', topic: 'Main coordination', createdBy: 'coordinator', createdAt: now, archived: false },
    ],
    members: [
      {
        name: 'coordinator',
        chessPiece: 'king',
        role: 'coordinator',
        title: 'Chair',
        brief: 'Lead session',
        state: 'waiting',
        model: 'gemini-4-hydrogen',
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
    chat: [],
    report: {
      title: `Session ${id}`,
      markdown: '# Initial Report\n\nSummary body.',
      updatedAt: now,
      revision: 1,
      wordCount: 4,
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: now,
      goal: { title: id, line: 'Test' },
      headline: 'Init',
      running_summary: 'Ready',
      phase: { label: 'Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: ['Prefer primary sources'],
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
      enabledProviders: ['openalex'],
      fallbackToGoogleSearch: true,
    },
    activeBranchId: 'main',
  };
}

async function startTestServer(routers: express.Router[]): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json());
  for (const r of routers) app.use(r);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('chatsDb — durable WAL store, migrations, artifacts, branching, recovery & routes', () => {
  it(
    'rolls back failed transactions atomically and deduplicates idempotency_key inserts',
    withTempEnv(() => {
      const s = makeBaseSession('txn-idem-1');
      saveCouncilSessionToDb(s);

      assert.throws(() => {
        runInTransaction((db) => {
          upsertChatMessage(
            s.id,
            {
              id: 'm-rolled-back',
              role: 'user',
              text: 'Should disappear on rollback',
              timestamp: '2026-12-20T12:01:00.000Z',
            },
            { db },
          );
          throw new Error('Abort txn');
        });
      }, /Abort txn/);

      assert.equal(getChatMessagesPage(s.id).totalCount, 0);

      const first = upsertChatMessage(s.id, {
        id: 'm-idem-1',
        role: 'user',
        text: 'Original prompt',
        timestamp: '2026-12-20T12:02:00.000Z',
        idempotencyKey: 'client-req-42',
      });
      const dup = upsertChatMessage(s.id, {
        id: 'm-idem-2',
        role: 'user',
        text: 'Duplicate retry',
        timestamp: '2026-12-20T12:02:01.000Z',
        idempotencyKey: 'client-req-42',
      });
      assert.equal(dup.id, first.id);
      assert.equal(dup.text, 'Original prompt');
      assert.equal(getChatMessagesPage(s.id).totalCount, 1);
    }),
  );

  it(
    'allocates strictly monotonic ev-N and cit-N IDs even after pruning (C-19) and strong council IDs (C-22)',
    withTempEnv(() => {
      const idA = generateUniqueCouncilId('Quantum Storage Review');
      const idB = generateUniqueCouncilId('Quantum Storage Review');
      assert.notEqual(idA, idB);
      assert.match(idA, /-[0-9a-f]{6}$/);
      assert.match(idB, /-[0-9a-f]{6}$/);

      const s = makeBaseSession(idA);
      s.evidence = [
        {
          id: 'ev-1',
          provider: 'openalex',
          query: 'q',
          url: 'https://example.org/1',
          title: 'P1',
          rawSnippet: 'Snippet 1',
          extractedFacts: [],
          retrievedBy: 'scout',
          retrievedAt: s.createdAt,
        },
        {
          id: 'ev-7',
          provider: 'openalex',
          query: 'q',
          url: 'https://example.org/7',
          title: 'P7',
          rawSnippet: 'Snippet 7',
          extractedFacts: [],
          retrievedBy: 'scout',
          retrievedAt: s.createdAt,
        },
      ];
      s.citations = [
        {
          id: 'cit-5',
          sectionSlug: 'intro',
          claimText: 'claim',
          evidenceId: 'ev-7',
          verdict: 'verified',
          auditor: 'auditor',
          auditorNote: 'ok',
          checkedAt: s.createdAt,
          boardSeq: 1,
        },
      ];
      saveCouncilSessionToDb(s);

      // Prune arrays in memory to length 0 — counters MUST NOT reset!
      s.evidence = [];
      s.citations = [];
      assert.equal(allocateNextEvidenceId(s.id), 'ev-8');
      assert.equal(allocateSessionEvidenceId(s), 'ev-9');
      assert.equal(allocateNextCitationId(s.id), 'cit-6');
      assert.equal(allocateNextCitationId(s.id), 'cit-7');
    }),
  );

  it(
    'migrates legacy flat-file workspace non-destructively and salvages valid board.jsonl lines around corruption (C-10)',
    withTempEnv(({ workspacesDir }) => {
      const id = 'legacy-salvage-1';
      const dir = path.join(workspacesDir, id);
      fs.mkdirSync(path.join(dir, 'sections'), { recursive: true });
      const now = '2026-12-19T10:00:00.000Z';

      fs.writeFileSync(
        path.join(dir, 'state.json'),
        JSON.stringify({
          id,
          title: 'Legacy Salvage Council',
          researchBrief: 'Preserve legacy history safely.',
          status: 'active',
          orchestrationStage: 'done',
          createdAt: now,
          updatedAt: now,
          defaultModel: 'gemini-4-hydrogen',
          defaultThinkingLevel: 'HIGH',
          boardSeq: 3,
          channels: [{ name: 'main', topic: 'Main', createdBy: 'coordinator', createdAt: now, archived: false }],
          members: [],
          sectionsMeta: [{ slug: 'intro', title: 'Intro', owner: 'coordinator', order: 1, status: 'verified', wordCount: 5, evidenceIds: ['ev-4'], updatedAt: now, revision: 1 }],
          reportMeta: { title: 'Legacy Salvage Council', revision: 1, wordCount: 5, editedByUser: false },
          monitor: { cronActive: false, dormant: true, intervalSeconds: 180, tickCount: 0, quietTicks: 0, lastTickAt: null, lastStallSignature: null, alertsForCurrentStall: 0, ticksSinceLastAlert: 0, repingedMembers: [] },
          providerPolicy: { mode: 'auto', enabledProviders: ['openalex'], fallbackToGoogleSearch: true },
        }),
      );
      fs.writeFileSync(
        path.join(dir, 'board.jsonl'),
        [
          JSON.stringify({ seq: 1, channel: 'main', author: 'coordinator', text: 'First valid post', timestamp: now, mentions: [], channelMentions: [], isAll: false, isDone: false, isStall: false, isQuota: false, isFeedback: false, isDefaultFeedback: false, refs: [] }),
          '{"seq": 2, "truncated_corrupt_json": [1, 2',
          JSON.stringify({ seq: 3, channel: 'main', author: 'scout-1', text: 'Third valid post salvaged', timestamp: now, mentions: [], channelMentions: [], isAll: false, isDone: true, isStall: false, isQuota: false, isFeedback: false, isDefaultFeedback: false, refs: [] }),
        ].join('\n'),
      );
      fs.writeFileSync(path.join(dir, 'chat.json'), JSON.stringify([
        { id: 'leg-u1', role: 'user', text: 'What happened with fusion?', timestamp: now },
        { id: 'leg-a1', role: 'assistant', text: 'Fusion milestone summary.', timestamp: now, stage: 'done' },
      ]));
      fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify([
        { id: 'ev-4', provider: 'openalex', query: 'fusion', url: 'https://example.org/fusion', title: 'Fusion Paper', rawSnippet: 'Q > 1.5 gain', extractedFacts: ['Gain 1.5'], retrievedBy: 'scout-1', retrievedAt: now },
      ]));
      fs.writeFileSync(path.join(dir, 'citations.json'), JSON.stringify([
        { id: 'cit-3', sectionSlug: 'intro', claimText: 'Gain 1.5', evidenceId: 'ev-4', verdict: 'verified', auditor: 'auditor', auditorNote: 'ok', checkedAt: now, boardSeq: 3 },
      ]));
      fs.writeFileSync(path.join(dir, 'prefs.md'), '- Use SI units\n- Cite DOIs\n');
      fs.writeFileSync(path.join(dir, 'sections', 'intro.md'), '# Intro\n\nLegacy section content.');
      fs.writeFileSync(path.join(dir, 'report.md'), '# Legacy Salvage Council\n\nFinal report [ev-4].');
      fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify({ budgetCapUsd: 4.5 }));

      const results = migrateLegacyWorkspacesOnStartup(workspacesDir);
      assert.equal(results.length, 1);
      assert.equal(results[0].migrated, true);
      assert.equal(results[0].boardLinesSalvaged, 2);
      assert.equal(results[0].corruptBoardLines, 1);
      assert.ok(results[0].diagnosticArtifactId);

      // Idempotent second run.
      assert.equal(migrateLegacyWorkspacesOnStartup(workspacesDir).length, 0);

      // Original legacy files remain intact alongside marker.
      assert.equal(fs.existsSync(path.join(dir, 'state.json')), true);
      assert.equal(fs.existsSync(path.join(dir, 'board.jsonl')), true);
      assert.equal(fs.existsSync(path.join(dir, '.legacy-migrated.bak')), true);

      // Verify salvaged board, diagnostic artifact, pinned seeds, budget cap, and monotonic counters.
      const boardPage = getBoardMessagesPage(id);
      assert.equal(boardPage.totalCount, 2);
      assert.deepEqual(boardPage.messages.map((m) => m.seq), [1, 3]);

      const diag = getArtifact(id, results[0].diagnosticArtifactId!);
      assert.ok(diag && diag.kind === 'diagnostic');
      assert.ok(diag.content?.includes('truncated_corrupt_json'));

      const pins = listPinnedMemory(id);
      assert.ok(pins.some((p) => p.kind === 'goal' && p.content.includes('Preserve legacy history')));
      assert.ok(pins.some((p) => p.kind === 'pref' && p.content === 'Use SI units'));
      assert.ok(pins.some((p) => p.kind === 'pref' && p.content === 'Cite DOIs'));

      const summaries = listCouncilSummaries();
      const sum = summaries.find((s) => s.id === id);
      assert.ok(sum);
      assert.equal(sum.budgetCapUsd, 4.5);
      assert.equal(sum.verifiedCitations, 1);
      assert.equal(sum.sectionCount, 1);

      assert.equal(allocateNextEvidenceId(id), 'ev-5');
      assert.equal(allocateNextCitationId(id), 'cit-4');
    }),
  );

  it(
    'stores inline artifacts and disk-spills >512 KB artifacts with slice reads, FTS5 search, and orphan blob cleanup',
    withTempEnv(() => {
      const s1 = makeBaseSession('art-s1');
      const s2 = makeBaseSession('art-s2');
      saveCouncilSessionToDb(s1);
      saveCouncilSessionToDb(s2);

      const small = storeArtifact({
        councilId: s1.id,
        kind: 'tool_result',
        title: 'Compact Search Output',
        content: 'Electrolyte conductivity improved by 38% at 25C.',
      });
      assert.equal(small.externalPath, null);
      const smallLoaded = getArtifact(s1.id, small.id);
      assert.equal(smallLoaded?.content, 'Electrolyte conductivity improved by 38% at 25C.');

      const bigContent = `HEAD_MARKER superconducting niobium-tin coil.\n${'X'.repeat(ARTIFACT_INLINE_MAX_BYTES + 20_000)}\nTAIL_MARKER`;
      const big1 = storeArtifact({
        councilId: s1.id,
        kind: 'search_dump',
        title: 'Large Corpus Dump',
        content: bigContent,
      });
      assert.ok(big1.externalPath?.startsWith('.artifacts/'));
      const blobPath = path.join(getWorkspacesRoot(), big1.externalPath!);
      assert.equal(fs.existsSync(blobPath), true);

      // Share identical blob with s2 (content-addressed dedup).
      const big2 = storeArtifact({
        councilId: s2.id,
        kind: 'search_dump',
        title: 'Duplicate Large Dump',
        content: bigContent,
      });
      assert.equal(big2.externalPath, big1.externalPath);

      const slice = getArtifact(s1.id, big1.id, { offsetChars: 0, limitChars: 42 });
      assert.equal(slice?.truncated, true);
      assert.ok(slice?.content?.startsWith('HEAD_MARKER superconducting'));

      // FTS5 finds both inline and disk-spilled artifacts.
      const hitsSmall = searchChatFts({ councilId: s1.id, query: 'conductivity', itemTypes: ['artifact'] });
      assert.equal(hitsSmall.length, 1);
      const hitsBig = searchChatFts({ councilId: s1.id, query: 'niobium', itemTypes: ['artifact'] });
      assert.equal(hitsBig.length, 1);

      // Deleting s1 keeps blob alive because s2 still references it.
      removeCouncilSession(s1.id);
      assert.equal(fs.existsSync(blobPath), true);

      // Deleting s2 removes orphaned blob from disk.
      removeCouncilSession(s2.id);
      assert.equal(fs.existsSync(blobPath), false);
      assert.equal(fs.existsSync(getArtifactsDir()), true);
    }),
  );

  it(
    'supports non-destructive edit/retry branching preserving the original branch (C-02)',
    withTempEnv(() => {
      const session = createCouncilSession({
        title: 'Branching Reliability Test',
        researchBrief: 'Verify edits fork instead of truncating.',
        skipPresetWorkers: true,
        autoRun: false,
      });
      const u1 = { id: 'u-1', role: 'user' as const, text: 'First question about lithium.', timestamp: '2026-12-20T12:00:00.000Z' };
      const a1 = { id: 'a-1', role: 'assistant' as const, text: 'First answer.', timestamp: '2026-12-20T12:00:01.000Z', stage: 'done' as const };
      const u2 = { id: 'u-2', role: 'user' as const, text: 'Second question about sodium.', timestamp: '2026-12-20T12:00:02.000Z' };
      const a2 = { id: 'a-2', role: 'assistant' as const, text: 'Second answer.', timestamp: '2026-12-20T12:00:03.000Z', stage: 'done' as const };
      session.chat = [u1, a1, u2, a2];
      saveCouncilSessionToDb(session);

      const depsOverride = {
        broadcastSession: () => {},
        callModel: async () => ({
          text: 'Mocked branch reply.',
          usedModel: 'mock-model',
          durationMs: 5,
          truncated: false,
        }),
      };

      editChatMessageAndResend(session, u2.id, {
        prompt: 'What about iron-air batteries instead?',
        chatMode: 'chat',
        depsOverride,
      });
      const branch1 = session.activeBranchId!;
      assert.notEqual(branch1, 'main');
      assert.equal(session.chat.length, 4);
      assert.equal(session.chat[0].id, 'u-1');
      assert.equal(session.chat[2].text, 'What about iron-air batteries instead?');

      // Original main branch remains completely intact.
      const mainPage = getChatMessagesPage(session.id, { branchId: 'main' });
      assert.equal(mainPage.totalCount, 4);
      assert.equal(mainPage.messages[2].text, 'Second question about sodium.');

      // Retry creates a second child branch without destroying branch1 or main.
      const editedUserId = session.chat[2].id;
      retryChatMessage(session, editedUserId, { chatMode: 'chat', depsOverride });
      const branch2 = session.activeBranchId!;
      assert.notEqual(branch2, branch1);
      assert.notEqual(branch2, 'main');

      const allBranches = listBranches(session.id);
      assert.equal(allBranches.length, 3);
      assert.equal(getChatMessagesPage(session.id, { branchId: 'main' }).totalCount, 4);
      assert.equal(getChatMessagesPage(session.id, { branchId: branch1 }).totalCount, 4);
      assert.equal(getChatMessagesPage(session.id, { branchId: branch2 }).totalCount, 4);

      stopChatResearch(session);
      removeCouncilSession(session.id);
    }),
  );

  it(
    'supports pinned memory CRUD, FTS5 search with punctuation safety, embeddings, and compaction expansion',
    withTempEnv(() => {
      const s = makeBaseSession('mem-fts-1');
      saveCouncilSessionToDb(s);

      // Pinned memory CRUD.
      const pin = createPinnedMemory({
        councilId: s.id,
        kind: 'constraint',
        title: 'Strict Grounding',
        content: 'Never extrapolate beyond 2026 benchmarks.',
        priority: 180,
      });
      assert.equal(pin.version, 1);
      const updated = updatePinnedMemory(s.id, pin.id, {
        content: 'Never extrapolate beyond peer-reviewed 2026 benchmarks.',
        active: false,
      });
      assert.equal(updated?.version, 2);
      assert.equal(updated?.active, false);
      assert.equal(listPinnedMemory(s.id, { activeOnly: true }).length, 0);
      assert.equal(listPinnedMemory(s.id).length, 1);
      assert.equal(deletePinnedMemory(s.id, pin.id), true);
      assert.equal(listPinnedMemory(s.id).length, 0);

      // Messages + FTS5 + compaction range expansion.
      for (let i = 1; i <= 4; i += 1) {
        upsertChatMessage(s.id, {
          id: `msg-${i}`,
          role: i % 2 === 1 ? 'user' : 'assistant',
          text: i === 2 ? 'Perovskite tandem efficiency reached 33.9% in lab trials.' : `Turn number ${i} note.`,
          timestamp: `2026-12-20T12:0${i}:00.000Z`,
          seq: i,
          status: 'complete',
        });
      }

      const ftsHits = searchChatFts({ councilId: s.id, query: 'perovskite (tandem) efficiency!' });
      assert.equal(ftsHits.length, 1);
      assert.equal(ftsHits[0].itemId, 'msg-2');
      assert.equal(ftsHits[0].seq, 2);

      // Compaction summary + raw turn expansion.
      const summary = insertCompactionSummary({
        councilId: s.id,
        scope: 'chat',
        level: 0,
        startSeq: 1,
        endSeq: 3,
        structured: { goal: 'Track solar efficiency', decisions: [], facts: [], sources: [], open_items: [], rejected_ideas: [], user_prefs: [] },
        renderedMarkdown: 'Summary of turns #1-#3: perovskite reached 33.9%.',
        tokenEstimate: 24,
        rawTokensReplaced: 120,
        summarizerModel: 'gemini-3.1-flash-lite',
        verificationStatus: 'verified',
        verification: { missingPinned: [], missingCitations: [] },
        costUsd: 0.0012,
        promptTokens: 150,
        completionTokens: 30,
      });
      assert.equal(listCompactionSummaries(s.id).length, 1);
      const expanded = getCompactionSummaryMessages(s.id, summary.id);
      assert.ok(expanded);
      assert.deepEqual(
        expanded.messages.map((m) => m.seq),
        [1, 2, 3],
      );

      // Float32 embeddings round-trip.
      const vec = new Float32Array([0.1, -0.5, 0.9, 1.25]);
      upsertChatEmbedding({
        itemId: 'msg-2',
        councilId: s.id,
        itemType: 'message',
        seq: 2,
        vector: vec,
        embeddingModel: 'test-embed-v1',
      });
      const loaded = getChatEmbeddings(s.id, 4);
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0].embeddingDim, 4);
      assert.ok(Math.abs(loaded[0].vector[1] - -0.5) < 1e-6);
    }),
  );

  it(
    'bounds hot session LRU cache and never evicts active runs (C-04)',
    withTempEnv(() => {
      setMaxHotSessionsForTests(3);
      const s1 = createCouncilSession({ title: 'Active One', researchBrief: 'Stay pinned', skipPresetWorkers: true });
      const s2 = createCouncilSession({ title: 'Idle Two', researchBrief: 'Evict me first', skipPresetWorkers: true });
      const s3 = createCouncilSession({ title: 'Idle Three', researchBrief: 'Evict later', skipPresetWorkers: true });
      const s4 = createCouncilSession({ title: 'Idle Four', researchBrief: 'Newest', skipPresetWorkers: true });

      // Mark s1 active (simulated running orchestration stage).
      s1.orchestrationStage = 'researching';
      // Re-create LRU pressure with s1 oldest: touch s2, s3, s4 then add s5.
      assert.equal(getHotSessionCacheSize(), 3);
      getCouncilSession(s1.id);
      const s5 = createCouncilSession({ title: 'Idle Five', researchBrief: 'Push LRU', skipPresetWorkers: true });
      const s6 = createCouncilSession({ title: 'Idle Six', researchBrief: 'Push LRU again', skipPresetWorkers: true });
      evictIdleHotSessions();

      assert.equal(getHotSessionCacheSize(), 3);
      // s1 (active) must remain persisted and loadable; s2-s6 all remain in DB summaries.
      assert.equal(listCouncilSummaries().length, 6);
      assert.ok(getCouncilSession(s2.id));
      assert.ok(getCouncilSession(s3.id));
      assert.ok(getCouncilSession(s4.id));
      assert.ok(getCouncilSession(s5.id));
      assert.ok(getCouncilSession(s6.id));

      s1.orchestrationStage = 'idle';
      for (const s of [s1, s2, s3, s4, s5, s6]) removeCouncilSession(s.id);
    }),
  );

  it(
    'recovers stale checkpoints, streaming messages preserving partial_text, sessions, members, and extraction cells on startup (C-07)',
    withTempEnv(({ exqPath }) => {
      const s = makeBaseSession('crash-rec-1');
      s.orchestrationStage = 'synthesizing';
      s.members[0].state = 'working';
      saveCouncilSessionToDb(s);

      upsertChatMessage(s.id, {
        id: 'stream-interrupted-1',
        role: 'assistant',
        text: '',
        partialText: 'Half-written synthesis paragraph preserved before crash.',
        status: 'streaming',
        stage: 'synthesizing',
        timestamp: '2026-12-20T12:10:00.000Z',
        seq: 1,
      });

      upsertRunCheckpoint({
        runId: 'run-stale-1',
        councilId: s.id,
        assistantMsgId: 'stream-interrupted-1',
        kind: 'full_deep_research',
        status: 'running',
        currentStage: 'synthesis',
        completedStages: ['planning', 'scout_r1'],
        checkpoint: { waveCompleted: 2 },
        model: 'gemini-4-hydrogen',
      });

      // Seed a stale running extraction job + cell in extraction_queue.db.
      const exq = new ExtractionQueueStore(exqPath);
      const job = exq.createJob({
        councilId: s.id,
        evidence: [
          {
            id: 'ev-1',
            provider: 'openalex',
            query: 'q',
            url: 'https://example.org/p1',
            title: 'Paper 1',
            rawSnippet: 'Snippet',
            extractedFacts: [],
            retrievedBy: 'scout',
            retrievedAt: s.createdAt,
          },
        ],
        columns: [{ id: 'col_1', label: 'Metric', description: 'Extract metric' }],
        model: 'gemini-4-hydrogen',
      });
      exq.setJobState(job.id, 'running', null);
      exq.getDb().prepare("UPDATE extraction_cells SET status = 'running' WHERE job_id = ?").run(job.id);
      exq.close();

      // Run startup recovery.
      const report = initCouncilEngine();
      assert.equal(report.recoveredCheckpoints, 1);
      assert.equal(report.recoveredMessages, 1);
      assert.equal(report.recoveredSessions, 1);
      assert.equal(report.recoveredMembers, 1);
      assert.equal(report.recoveredExtractionCells, 1);
      assert.deepEqual(report.interruptedRunIds, ['run-stale-1']);

      const cp = getRunCheckpoint('run-stale-1');
      assert.equal(cp?.status, 'interrupted');
      assert.deepEqual(cp?.completedStages, ['planning', 'scout_r1']);

      const msgPage = getChatMessagesPage(s.id);
      assert.equal(msgPage.messages[0].status, 'interrupted');
      assert.equal(msgPage.messages[0].stage, 'stopped');
      assert.equal(
        msgPage.messages[0].partialText,
        'Half-written synthesis paragraph preserved before crash.',
      );

      const reloadedSession = getCouncilSession(s.id);
      assert.equal(reloadedSession?.orchestrationStage, 'stopped');
      assert.equal(reloadedSession?.members[0].state, 'stopped');

      const exqCheck = getExtractionQueueStore();
      const jobAfter = exqCheck.getJobStatus(job.id);
      assert.equal(jobAfter?.status, 'paused');
      assert.equal(jobAfter?.runningCells, 0);
      assert.equal(jobAfter?.pendingCells, 1);
    }),
  );

  it(
    'serves paginated long-chat REST routes and persists PRISMA 2020 & RoB across router instances (C-05)',
    withTempEnv(async () => {
      const s = makeBaseSession('rest-p1-1');
      s.evidence = [
        {
          id: 'ev-1',
          provider: 'openalex',
          query: 'batteries',
          url: 'https://example.org/b1',
          title: 'Battery Study 1',
          rawSnippet: 'High energy density',
          extractedFacts: ['300 Wh/kg'],
          retrievedBy: 'scout',
          retrievedAt: s.createdAt,
        },
      ];
      saveCouncilSessionToDb(s);
      for (let i = 1; i <= 5; i += 1) {
        upsertChatMessage(s.id, {
          id: `rm-${i}`,
          role: i % 2 === 1 ? 'user' : 'assistant',
          text: `Message ${i}`,
          timestamp: `2026-12-20T12:0${i}:00.000Z`,
          seq: i,
          status: 'complete',
        });
      }
      const art = storeArtifact({
        councilId: s.id,
        kind: 'pasted_note',
        title: 'User Note',
        content: 'Detailed note contents for lazy inspection.',
      });
      const cmp = insertCompactionSummary({
        councilId: s.id,
        scope: 'chat',
        startSeq: 1,
        endSeq: 2,
        structured: { goal: 'g', decisions: [], facts: [], sources: [], open_items: [], rejected_ideas: [], user_prefs: [] },
        renderedMarkdown: 'Compacted 1-2',
        tokenEstimate: 10,
        rawTokensReplaced: 40,
        summarizerModel: 'fast',
        verificationStatus: 'verified',
        verification: {},
      });
      upsertRunCheckpoint({
        runId: 'cp-rest-1',
        councilId: s.id,
        kind: 'chat_qa',
        status: 'completed',
        currentStage: 'done',
        model: 'gemini-4-hydrogen',
      });

      const srv1 = await startTestServer([createLongChatRouter(), createPhase2Router()]);
      try {
        // Paginated messages.
        const msgRes = await fetch(`${srv1.baseUrl}/api/councils/${s.id}/messages?limit=2`);
        assert.equal(msgRes.status, 200);
        const msgPage1 = (await msgRes.json()) as any;
        assert.equal(msgPage1.messages.length, 2);
        assert.deepEqual(msgPage1.messages.map((m: any) => m.seq), [4, 5]);
        assert.equal(msgPage1.hasMore, true);
        assert.equal(msgPage1.nextBeforeSeq, 4);

        const msgRes2 = await fetch(`${srv1.baseUrl}/api/councils/${s.id}/messages?limit=2&beforeSeq=4`);
        const msgPage2 = (await msgRes2.json()) as any;
        assert.deepEqual(msgPage2.messages.map((m: any) => m.seq), [2, 3]);

        // Board & artifacts.
        assert.equal((await fetch(`${srv1.baseUrl}/api/councils/${s.id}/board?limit=100`)).status, 200);
        const artJson = (await (await fetch(`${srv1.baseUrl}/api/councils/${s.id}/artifacts/${art.id}`)).json()) as any;
        assert.equal(artJson.artifact.content, 'Detailed note contents for lazy inspection.');

        // Pinned memory CRUD.
        const createPin = await fetch(`${srv1.baseUrl}/api/councils/${s.id}/pinned-memory`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'decision', title: 'Unit Standard', content: 'Always use Wh/kg' }),
        });
        assert.equal(createPin.status, 201);
        const createdPin = ((await createPin.json()) as any).item;

        const patchPin = await fetch(`${srv1.baseUrl}/api/councils/${s.id}/pinned-memory/${createdPin.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Updated Unit Standard' }),
        });
        assert.equal(patchPin.status, 200);
        assert.equal(((await patchPin.json()) as any).item.title, 'Updated Unit Standard');

        const listPins = (await (await fetch(`${srv1.baseUrl}/api/councils/${s.id}/pinned-memory`)).json()) as any;
        assert.equal(listPins.items.length, 1);

        const delPin = await fetch(`${srv1.baseUrl}/api/councils/${s.id}/pinned-memory/${createdPin.id}`, { method: 'DELETE' });
        assert.equal(delPin.status, 200);

        // Branches, compactions + range expansion, checkpoints.
        const branches = (await (await fetch(`${srv1.baseUrl}/api/councils/${s.id}/branches`)).json()) as any;
        assert.equal(branches.branches.length, 1);
        const compactions = (await (await fetch(`${srv1.baseUrl}/api/councils/${s.id}/compactions`)).json()) as any;
        assert.equal(compactions.summaries.length, 1);
        const expanded = (await (await fetch(`${srv1.baseUrl}/api/councils/${s.id}/compactions/${cmp.id}/messages`)).json()) as any;
        assert.deepEqual(expanded.messages.map((m: any) => m.seq), [1, 2]);
        const checkpoints = (await (await fetch(`${srv1.baseUrl}/api/councils/${s.id}/checkpoints`)).json()) as any;
        assert.equal(checkpoints.checkpoints.length, 1);

        // Write PRISMA 2020 & RoB assessments via router instance #1.
        const prismaRes = await fetch(`${srv1.baseUrl}/api/councils/${s.id}/prisma/stage-decision`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ evidenceId: 'ev-1', stage: 'title_abstract', decision: 'include', reviewerId: 'model' }),
        });
        assert.equal(prismaRes.status, 200);

        const robRes = await fetch(`${srv1.baseUrl}/api/councils/${s.id}/rob/ev-1`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tool: 'rob2',
            domains: { randomization: { judgment: 'low', rationale: 'Computer generated' } },
          }),
        });
        assert.equal(robRes.status, 200);
      } finally {
        await srv1.close();
      }

      // Spin up a brand new Phase 2 router instance (simulating server restart) and verify persistence!
      const srv2 = await startTestServer([createPhase2Router()]);
      try {
        const prismaCounts = (await (await fetch(`${srv2.baseUrl}/api/councils/${s.id}/prisma/counts`)).json()) as any;
        assert.equal(prismaCounts.state.records['ev-1'].titleAbstract.decision, 'include');

        const robLoaded = (await (await fetch(`${srv2.baseUrl}/api/councils/${s.id}/rob?tool=rob2`)).json()) as any;
        assert.equal(robLoaded.assessments.length, 1);
        assert.equal(robLoaded.assessments[0].evidenceId, 'ev-1');
      } finally {
        await srv2.close();
      }

      // Quick sanity check on DB listing helper.
      assert.equal(listArtifacts(s.id).length, 1);
      assert.ok(getChatsDb());
    }),
  );

  it(
    'caps loadCouncilSessionFromDb board hydration to latest 200 posts while keeping full history in SQLite (C-03)',
    withTempEnv(() => {
      const s = makeBaseSession('board-cap-hydrate');
      saveCouncilSessionToDb(s);
      for (let seq = 1; seq <= 260; seq += 1) {
        upsertBoardMessage(s.id, {
          seq,
          channel: 'main',
          author: 'scout-1',
          text: `Board entry #${seq}`,
          timestamp: '2026-12-20T12:00:00.000Z',
          mentions: [],
          channelMentions: [],
          isAll: false,
          isDone: false,
          isStall: false,
          isQuota: false,
          isFeedback: false,
          isDefaultFeedback: false,
          refs: [],
        });
      }
      const hydrated = loadCouncilSessionFromDb(s.id);
      assert.ok(hydrated);
      assert.equal(hydrated.board.length, BOARD_SESSION_HYDRATION_TAIL_LIMIT);
      assert.equal(hydrated.board[0].seq, 61);
      assert.equal(hydrated.board[hydrated.board.length - 1].seq, 260);
      assert.equal(hydrated.boardSeq, 260);
      assert.equal(getBoardMessagesPage(s.id, { limit: 300 }).totalCount, 260);
    }),
  );

  it(
    'memoizes migrateLegacyWorkspacesOnStartup per workspaces root until force or cache reset (A-04)',
    withTempEnv(({ workspacesDir }) => {
      // First scan caches empty root.
      assert.deepEqual(migrateLegacyWorkspacesOnStartup(workspacesDir), []);

      // Drop a legacy workspace after initial scan.
      const id = 'legacy-after-scan';
      const dir = path.join(workspacesDir, id);
      const now = '2026-12-20T12:00:00.000Z';
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'state.json'),
        JSON.stringify({
          id,
          title: 'Late Legacy',
          researchBrief: 'Memo test',
          status: 'active',
          orchestrationStage: 'done',
          createdAt: now,
          updatedAt: now,
          defaultModel: 'gemini-4-hydrogen',
          defaultThinkingLevel: 'HIGH',
          boardSeq: 0,
          channels: [],
          members: [],
          sectionsMeta: [],
          reportMeta: { title: 'Late Legacy', revision: 1, wordCount: 0, editedByUser: false },
          monitor: { cronActive: false, dormant: true, intervalSeconds: 180, tickCount: 0, quietTicks: 0, lastTickAt: null, lastStallSignature: null, alertsForCurrentStall: 0, ticksSinceLastAlert: 0, repingedMembers: [] },
          providerPolicy: { mode: 'auto', enabledProviders: [], fallbackToGoogleSearch: true },
        }),
      );

      // Memoized call skips re-scanning filesystem.
      assert.equal(migrateLegacyWorkspacesOnStartup(workspacesDir).length, 0);
      // Explicit cache reset or force:true re-scans and migrates.
      resetLegacyMigrationCache(workspacesDir);
      const migrated = migrateLegacyWorkspacesOnStartup(workspacesDir);
      assert.equal(migrated.length, 1);
      assert.equal(migrated[0].migrated, true);
    }),
  );
});
