import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import type { ChatMessage, CouncilSession, EvidenceRecord } from '../../src/council/types';
import {
  clearModelQuarantine,
  isModelQuarantined,
} from '../../src/council/modelResilience';
import {
  applyChatTokenDelta,
  applySessionDelta,
  type ChatTokenDeltaPacket,
  type SessionDeltaPacket,
  type SessionSnapshotPacket,
} from '../../src/council/sseDelta';
import {
  allocateSessionEvidenceId,
  closeChatsDb,
  createPinnedMemory,
  forkChatBranchFromMessage,
  getAllChatMessagesForBranch,
  getArtifact,
  getBoardMessagesPage,
  getChatMessagesPage,
  getChatsDb,
  getCompactionSummaryMessages,
  getRunCheckpoint,
  listArtifacts,
  listBranches,
  listCompactionSummaries,
  listPinnedMemory,
  listResearchLedger,
  listRunCheckpoints,
  recoverInterruptedRunsOnStartup,
  saveCouncilSessionToDb,
  searchChatFts,
  setActiveBranch,
  setChatsDbPathForTests,
  storeArtifact,
  updateSessionCompactionSettings,
  upsertChatMessage,
  upsertResearchLedgerEntry,
  upsertRunCheckpoint,
} from '../chatsDb';
import {
  clearSessionUsageCache,
  getSessionUsageSummary,
  setCostLedgerRootDirForTests,
} from '../costLedger';
import { closeLibraryDb } from '../libraryDb';
import { closeRevisionsDb } from '../revisionsDb';
import { closeDiscoveryAuditDb, setDiscoveryAuditDbPathForTests } from '../discoveryAuditLog';
import { setExtractionQueueDbPathForTests } from '../extractionQueue';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import { listCouncilSummaries, setWorkspacesRootForTests } from '../workspaceStore';
import { resolveModelWindowAndPricing } from '../modelCatalog';
import {
  executeRecallTool,
  executeReadArtifactTool,
  hybridRecallChatContext,
  indexChatItemEmbedding,
} from './chatRecall';
import { assembleChatContext, offloadLargeOutputToArtifact } from './contextAssembler';
import { extractCitationIdsFromText } from './compactionEngine';
import { callGeminiWithThinkingFallback, type ModelGenerationParams, type ModelGenerationResult } from './modelGateway';
import {
  BOARD_MEMORY_TAIL_LIMIT,
  postBoardInternal,
  rebuildNarratorView,
} from './narratorAndActivity';
import {
  createSseSessionHub,
  SSE_MAX_BACKPRESSURE_FRAMES,
  SSE_WINDOW_MAX_BOARD_POSTS,
  SSE_WINDOW_MAX_CHAT_TURNS,
} from './sseDiff';
import { createPartialTextFlusher } from './streamingHelper';
import { resetTokenCalibration } from './tokenCounter';

const FACT_A_CODE = 'PROJECT-CONSTRAINT-7741';
const FACT_A_TEXT = `${FACT_A_CODE}: Latency ceiling is 42ms p99; primary dataset is "Boreal-9" [ev-1].`;
const FACT_B_CODE = 'CALIBRATION-TOKEN-9918';
const FACT_B_TEXT = `${FACT_B_CODE}: Cobalt spectrometer drift factor 0.0314 measured on Rig-Delta [ev-2].`;
const BOARD_EARLY_CODE = 'BOARD-ANCHOR-6623';

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round(num: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(num * f) / f;
}

function toMb(bytes: number): number {
  return round(bytes / (1024 * 1024), 2);
}

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'council-soak-520-'));
  setWorkspacesRootForTests(root);
  setChatsDbPathForTests(path.join(root, 'chats.db'));
  setCostLedgerRootDirForTests(root);
  setExtractionQueueDbPathForTests(path.join(root, 'extraction_queue.db'));
  setDiscoveryAuditDbPathForTests(path.join(root, 'discovery-audit.db'));
  setProviderKeyStorePathForTests(path.join(root, 'provider_keys.json'));
  return {
    root,
    cleanup() {
      clearSessionUsageCache();
      clearModelQuarantine();
      resetTokenCalibration();
      setWorkspacesRootForTests(null);
      setChatsDbPathForTests(null);
      setCostLedgerRootDirForTests(null);
      setExtractionQueueDbPathForTests(null);
      setDiscoveryAuditDbPathForTests(null);
      setProviderKeyStorePathForTests(null);
      closeChatsDb();
      closeRevisionsDb();
      closeLibraryDb();
      closeDiscoveryAuditDb();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeSession(id: string, model: string, title = '520-Turn Boreal Spectrometer Soak'): CouncilSession {
  const now = '2026-12-20T10:00:00.000Z';
  const sections = Array.from({ length: 6 }, (_, i) => ({
    slug: `section-${i + 1}`,
    title: `${i + 1}. Analysis Domain ${i + 1}`,
    order: i + 1,
    owner: 'author-1',
    status: 'verified' as const,
    wordCount: 180,
    content: `## ${i + 1}. Analysis Domain ${i + 1}\n\nBaseline longitudinal measurements from the Boreal-9 campaign remain within operating tolerances under multi-stage calibration [ev-${i + 1}].`,
    evidenceIds: [],
    revision: 1,
    updatedAt: now,
  }));
  const reportMarkdown = `# ${title}\n\n${sections.map((s) => s.content).join('\n\n')}`;
  return {
    id,
    title,
    researchBrief: 'Sustained multi-hundred-turn evaluation of Boreal-9 telemetry, spectrometer drift, and rolling memory.',
    status: 'active',
    orchestrationStage: 'idle',
    activeBranchId: 'main',
    createdAt: now,
    updatedAt: now,
    defaultModel: model,
    defaultThinkingLevel: 'LOW',
    researchMode: 'deep',
    boardSeq: 0,
    channels: [
      { name: 'main', topic: 'Main coordination', createdBy: 'coordinator', createdAt: now, archived: false },
      { name: 'sources', topic: 'Evidence feed', createdBy: 'coordinator', createdAt: now, archived: false },
      { name: 'drafting', topic: 'Report sections', createdBy: 'coordinator', createdAt: now, archived: false },
      { name: 'verification', topic: 'Audit log', createdBy: 'coordinator', createdAt: now, archived: false },
    ],
    members: [
      {
        name: 'coordinator',
        chessPiece: 'king',
        role: 'coordinator',
        title: 'Chair',
        brief: 'Orchestrate research and keep pinned invariants verbatim.',
        state: 'waiting',
        model,
        channels: ['main', 'sources', 'drafting', 'verification'],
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
      {
        name: 'scout-1',
        chessPiece: 'knight',
        role: 'scout',
        title: 'Source Scout',
        brief: 'Collect empirical telemetry records.',
        state: 'waiting',
        model,
        channels: ['main', 'sources'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: now,
        turnCount: 0,
        conversation: [],
      },
      {
        name: 'author-1',
        chessPiece: 'rook',
        role: 'author',
        title: 'Section Author',
        brief: 'Synthesize verified sections.',
        state: 'waiting',
        model,
        channels: ['main', 'drafting'],
        ownedSections: sections.map((s) => s.slug),
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: now,
        turnCount: 0,
        conversation: [],
      },
      {
        name: 'auditor-1',
        chessPiece: 'bishop',
        role: 'auditor',
        title: 'Citation Auditor',
        brief: 'Verify grounding of claims.',
        state: 'waiting',
        model,
        channels: ['main', 'verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: now,
        turnCount: 0,
        conversation: [],
      },
    ],
    board: [],
    sections,
    evidence: [],
    citations: [],
    chat: [],
    liveActivities: [],
    report: {
      title,
      markdown: reportMarkdown,
      updatedAt: now,
      revision: 1,
      wordCount: reportMarkdown.split(/\s+/).length,
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: now,
      goal: { title, line: 'Keep Boreal-9 latency <= 42ms p99.' },
      headline: 'Soak session active',
      running_summary: 'Initialized.',
      phase: { label: 'Source Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: ['Prefer concise citations using [ev-N].'],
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

/**
 * Deterministic mock summarizer that parses the compactor prompt contract:
 * preserves active pinned anchors, numeric claims, and required citation IDs
 * while compressing heavily under the 0.7 ratio ceiling.
 */
function makeDeterministicSummarizer(counters: { calls: number; rollups: number; leafCalls: number }) {
  return async (params: ModelGenerationParams): Promise<ModelGenerationResult> => {
    counters.calls += 1;
    const contents = params.contents || '';
    const isRollup = /\[Summary cmp-/i.test(contents);
    if (isRollup) counters.rollups += 1;
    else counters.leafCalls += 1;

    const reqMatch = contents.match(/REQUIRED CITATION \/ ARTIFACT IDs[^:\n]*:\s*([^\n]+)/i);
    const requiredIds = reqMatch?.[1]
      ? reqMatch[1].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : extractCitationIdsFromText(contents, 40);

    const pinnedSection = contents.match(/ACTIVE PINNED MEMORY ANCHORS[^:\n]*:\n([\s\S]*?)(?:\n\n|$)/i)?.[1] ?? '';
    const seqMatches = Array.from(contents.matchAll(/\[#(\d+)\s*\|/g)).map((m) => Number(m[1]));
    const firstSeq = seqMatches.length > 0 ? Math.min(...seqMatches) : 1;
    const lastSeq = seqMatches.length > 0 ? Math.max(...seqMatches) : firstSeq;

    // Extract pinned anchor phrases compactly so post-compaction verification passes strictly.
    const pinnedCompact = pinnedSection
      .split('\n')
      .map((line) => line.replace(/^-\s*\[[^\]]+\]\s*/, '').trim())
      .filter(Boolean)
      .join(' | ');

    const goal = pinnedCompact
      ? `Retain ${pinnedCompact}`
      : 'Preserve Boreal-9 longitudinal research invariants.';

    // Keep source records ultra-compact so hierarchical rollups stay well below the 70% token ceiling.
    const uniqueIds = Array.from(new Set(requiredIds)).slice(0, 40);
    const sources = uniqueIds.map((evId) => ({
      evId,
      title: 'Ref',
      keyFinding: 'kept',
    }));

    const payload = {
      goal,
      decisions: isRollup
        ? []
        : [{ text: `Compacted turns #${firstSeq}-#${lastSeq}.`, seqRefs: [firstSeq, lastSeq] }],
      facts: [],
      sources,
      open_items: [],
      rejected_ideas: [],
      user_prefs: [],
    };

    const text = JSON.stringify(payload);
    return {
      text,
      usedModel: params.model,
      durationMs: 1,
      truncated: false,
      usage: {
        promptTokens: Math.ceil((params.systemInstruction.length + contents.length) / 4),
        completionTokens: Math.ceil(text.length / 4),
        cachedTokens: 0,
        totalTokens: Math.ceil((params.systemInstruction.length + contents.length + text.length) / 4),
        estimated: false,
      },
    };
  };
}

interface RecordedSseFrame {
  id: number;
  event: string;
  data: string;
  bytes: number;
}

function createMockSseClient(options?: { startBackpressured?: boolean }) {
  const emitter = new EventEmitter();
  const frames: RecordedSseFrame[] = [];
  let acceptWrites = !options?.startBackpressured;
  let ended = false;
  const res = {
    writableEnded: false,
    destroyed: false,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    write(chunk: string) {
      if (chunk === ': keep-alive\n\n') return acceptWrites;
      const match = /^id:\s*(\d+)\nevent:\s*([^\n]+)\ndata:\s*([^\n]+)\n\n$/.exec(chunk);
      if (match) {
        frames.push({
          id: Number(match[1]),
          event: match[2].trim(),
          data: match[3],
          bytes: Buffer.byteLength(chunk, 'utf8'),
        });
      }
      return acceptWrites;
    },
    end() {
      ended = true;
      (res as { writableEnded: boolean }).writableEnded = true;
    },
  } as unknown as Response;

  return {
    res,
    frames,
    ended: () => ended,
    setAcceptWrites(val: boolean) {
      acceptWrites = val;
    },
    emitDrain() {
      acceptWrites = true;
      emitter.emit('drain');
    },
    emitClose() {
      emitter.emit('close');
    },
  };
}

function makeTurnTimestamp(turnIndex: number, offsetSec = 0): string {
  const baseMs = Date.parse('2026-12-20T10:00:00.000Z');
  return new Date(baseMs + turnIndex * 30_000 + offsetSec * 1_000).toISOString();
}

function makeRichParagraph(turn: number, extraMarker = ''): string {
  const domainTerms = [
    'thermal-drift',
    'collimator-alignment',
    'cryo-stage',
    'beamline-flux',
    'detector-gain',
    'noise-floor',
    'optical-baffle',
    'adc-linearity',
  ];
  const termA = domainTerms[turn % domainTerms.length];
  const termB = domainTerms[(turn + 3) % domainTerms.length];
  const filler = `Batch ${turn} evaluated ${termA} and ${termB} stability across stepped thermal sweeps with rolling variance checks, baseline subtraction, cross-channel normalization, and residual autocorrelation diagnostics. Observed plateau stability remained tightly bounded across consecutive sampling windows while phase jitter stayed suppressed under closed-loop feedback control. `;
  return `${extraMarker ? `${extraMarker} ` : ''}${filler.repeat(4).trim()}`;
}

test('520-turn long-chat soak: bounded memory, lossless SQLite history, hierarchical compaction, recall, crash recovery, branching, overflow recovery, model switches & SSE hub', async () => {
  const env = makeTempEnv();
  const startedAtMs = Date.now();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    throw new Error(`Unexpected network fetch attempted during soak test: ${String(input)}`);
  }) as typeof fetch;
  try {
    // Configure mock credentials in isolated temp key store (zero real network calls).
    setProviderKey('openai', { apiKey: 'sk-soak-test-openai' });
    setProviderKey('anthropic', { apiKey: 'sk-soak-test-anthropic' });
    setProviderKey('ollama', { baseUrl: 'http://127.0.0.1:11434' });

    const TOTAL_TURNS = 520; // 520 user + 520 assistant = 1,040 messages on main branch
    const TOTAL_BOARD_POSTS = 1_050;
    const TOTAL_EVIDENCE = 210;
    const COUNCIL_ID = 'soak-520-main';

    // Model switch schedule: 1M -> 200k -> 32k -> 128k (3 switches across distinct windows)
    const INITIAL_MODEL = 'gemini-4-hydrogen';
    const SWITCH_1_MODEL = 'anthropic:claude-sonnet-4-5'; // 200k
    const SWITCH_2_MODEL = 'ollama:llama3.2:latest'; // 32k
    const SWITCH_3_MODEL = 'openai:gpt-4o'; // 128k

    const winInit = resolveModelWindowAndPricing(INITIAL_MODEL);
    const win1 = resolveModelWindowAndPricing(SWITCH_1_MODEL);
    const win2 = resolveModelWindowAndPricing(SWITCH_2_MODEL);
    const win3 = resolveModelWindowAndPricing(SWITCH_3_MODEL);

    assert.ok(winInit.inputTokenLimit >= 500_000, `Expected large initial window, got ${winInit.inputTokenLimit}`);
    assert.ok(win1.inputTokenLimit >= 180_000, `Expected ~200k window for switch 1, got ${win1.inputTokenLimit}`);
    assert.ok(win2.inputTokenLimit <= 32_768, `Expected <=32k window for switch 2, got ${win2.inputTokenLimit}`);
    assert.ok(win3.inputTokenLimit >= 128_000, `Expected >=128k window for switch 3, got ${win3.inputTokenLimit}`);

    const session = makeSession(COUNCIL_ID, INITIAL_MODEL);
    saveCouncilSessionToDb(session);
    // Keep compaction ratio realistic (default 0.70).
    updateSessionCompactionSettings(COUNCIL_ID, { tokenBudgetRatio: 0.7 });

    // Seed 10 extra sessions so listCouncilSummaries() exercises a realistic multi-session DB.
    for (let s = 1; s <= 10; s += 1) {
      saveCouncilSessionToDb(makeSession(`soak-bg-${s}`, INITIAL_MODEL, `Background Council ${s}`));
    }

    // ------------------------------------------------------------------
    // 1. Seed 210 evidence records via monotonic SQLite counters
    // ------------------------------------------------------------------
    const seenEvIds = new Set<string>();
    for (let i = 1; i <= TOTAL_EVIDENCE; i += 1) {
      const evId = allocateSessionEvidenceId(session);
      assert.equal(seenEvIds.has(evId), false, `Duplicate evidence ID allocated: ${evId}`);
      seenEvIds.add(evId);
      const ev: EvidenceRecord = {
        id: evId,
        provider: 'google_search',
        query: i === 1 ? 'Boreal-9 latency ceiling' : i === 2 ? 'Rig-Delta cobalt spectrometer' : `telemetry batch ${i}`,
        url: `https://example.org/boreal/${evId}`,
        title:
          i === 1
            ? 'Boreal-9 Latency Specification'
            : i === 2
              ? 'Rig-Delta Cobalt Spectrometer Log'
              : `Boreal-9 Telemetry Study #${i}`,
        rawSnippet:
          i === 1
            ? FACT_A_TEXT
            : i === 2
              ? FACT_B_TEXT
              : `Empirical batch ${i} confirms steady optical baseline and low jitter across window ${i}.`,
        extractedFacts:
          i === 1
            ? ['42ms p99 latency ceiling', 'Boreal-9 primary dataset']
            : i === 2
              ? ['Cobalt spectrometer drift factor 0.0314', 'Rig-Delta']
              : [`Batch ${i} residual noise below threshold.`],
        retrievedBy: i % 2 === 0 ? 'scout-1' : 'coordinator',
        retrievedAt: makeTurnTimestamp(0, i),
      };
      session.evidence.push(ev);
      upsertResearchLedgerEntry(COUNCIL_ID, ev);
    }
    assert.equal(seenEvIds.size, TOTAL_EVIDENCE);
    assert.equal(listResearchLedger(COUNCIL_ID).length, TOTAL_EVIDENCE);

    // ------------------------------------------------------------------
    // 2. Pin Fact A into pinned_memory (Layer 2 verbatim)
    // ------------------------------------------------------------------
    const pinnedA = createPinnedMemory({
      councilId: COUNCIL_ID,
      kind: 'constraint',
      title: FACT_A_CODE,
      content: FACT_A_TEXT,
      priority: 200,
      pinnedBy: 'user',
      sourceSeqStart: 9,
      sourceSeqEnd: 10,
    });
    assert.ok(pinnedA.id);

    // ------------------------------------------------------------------
    // 3. Post 1,050 council board messages (in-memory tail capped <= 200)
    // ------------------------------------------------------------------
    const authors = ['scout-1', 'author-1', 'auditor-1', 'coordinator'];
    const channels = ['main', 'sources', 'drafting', 'verification'];
    let maxInMemoryBoardLen = 0;
    for (let i = 1; i <= TOTAL_BOARD_POSTS; i += 1) {
      const author = authors[i % authors.length];
      const channel = channels[i % channels.length];
      const body =
        i === 12
          ? `${BOARD_EARLY_CODE}: Early optical bench thermal soak verified at 293.15K [ev-2].`
          : `Board status update #${i} from ${author} on #${channel} tracking batch ${(i % 50) + 1}.`;
      postBoardInternal(session, author, body, channel, { skipWake: true });
      if (session.board.length > maxInMemoryBoardLen) maxInMemoryBoardLen = session.board.length;
    }
    assert.ok(
      maxInMemoryBoardLen <= BOARD_MEMORY_TAIL_LIMIT,
      `In-memory board tail exceeded ${BOARD_MEMORY_TAIL_LIMIT}: got ${maxInMemoryBoardLen}`,
    );
    assert.equal(session.board.length, BOARD_MEMORY_TAIL_LIMIT);

    // Walk every board page in SQLite and verify zero missing posts.
    const dbBoardSeqs = new Set<number>();
    let boardCursor: number | null = null;
    while (true) {
      const page = getBoardMessagesPage(COUNCIL_ID, { limit: 200, beforeSeq: boardCursor });
      assert.equal(page.totalCount, TOTAL_BOARD_POSTS);
      for (const b of page.messages) dbBoardSeqs.add(b.seq);
      if (!page.hasMore || page.nextBeforeSeq === null) break;
      boardCursor = page.nextBeforeSeq;
    }
    assert.equal(dbBoardSeqs.size, TOTAL_BOARD_POSTS);

    // Verify FTS5 finds early board post #12 even though it scrolled far out of RAM tail!
    const earlyBoardFts = searchChatFts({
      councilId: COUNCIL_ID,
      query: BOARD_EARLY_CODE,
      itemTypes: ['board'],
      limit: 5,
    });
    assert.ok(
      earlyBoardFts.some((h) => h.seq === 12),
      `Expected FTS5 to find early board post #12 (${BOARD_EARLY_CODE})`,
    );

    // ------------------------------------------------------------------
    // 4. Set up SSE Hub (fast client + slow backpressured client)
    // ------------------------------------------------------------------
    const sseHub = createSseSessionHub({ heartbeatIntervalMs: 0 });
    const fastClient = createMockSseClient();
    const detachFast = sseHub.registerClient(session, fastClient.res);
    let fastWireState: CouncilSession | null = null;
    let fastAppliedDeltas = 0;
    let fastAppliedTokenDeltas = 0;
    const sseDeltaSizes: number[] = [];
    const sseAllFrameSizes: number[] = [];
    let fastFrameIdx = 0;

    const consumeFastFrames = () => {
      for (const frame of fastClient.frames) {
        sseAllFrameSizes.push(frame.bytes);
        if (frame.event === 'session_snapshot') {
          const pkt = JSON.parse(frame.data) as SessionSnapshotPacket;
          fastWireState = pkt.session;
        } else if (frame.event === 'session_delta') {
          sseDeltaSizes.push(frame.bytes);
          const pkt = JSON.parse(frame.data) as SessionDeltaPacket;
          assert.ok(fastWireState, 'Fast client must have baseline before delta');
          fastWireState = applySessionDelta(fastWireState, pkt);
          fastAppliedDeltas += 1;
        } else if (frame.event === 'chat_token_delta') {
          const pkt = JSON.parse(frame.data) as ChatTokenDeltaPacket;
          if (fastWireState) {
            const applied = applyChatTokenDelta(fastWireState, pkt);
            fastWireState = applied.session;
            if (applied.applied) fastAppliedTokenDeltas += 1;
          }
        }
      }
      // Drain mock socket buffer just like a real HTTP client so the test harness doesn't hold all 1,700+ raw JSON frames in RAM.
      fastClient.frames.length = 0;
    };
    consumeFastFrames();
    const initialWireState = fastWireState as CouncilSession | null;
    assert.ok(initialWireState);
    assert.equal(initialWireState.board.length, SSE_WINDOW_MAX_BOARD_POSTS);

    // Slow client backpressure test (>200 pending frames triggers snapshot resync on drain)
    const slowClient = createMockSseClient({ startBackpressured: false });
    const detachSlow = sseHub.registerClient(session, slowClient.res);
    const slowInitialFrames = slowClient.frames.length;
    slowClient.setAcceptWrites(false);
    // Emit one triggering frame that returns false so hub marks client backpressured.
    sseHub.emitTokenDelta({
      councilId: COUNCIL_ID,
      messageId: 'bp-msg',
      runId: 'bp-run',
      offset: 0,
      delta: 'init-',
    });
    // Now queue > SSE_MAX_BACKPRESSURE_FRAMES coalesced/non-coalesced frames.
    for (let k = 0; k < SSE_MAX_BACKPRESSURE_FRAMES + 10; k += 1) {
      session.view.headline = `Backpressure update ${k}`;
      sseHub.flushBroadcast(session);
    }
    const framesWhileBackpressured = slowClient.frames.length;
    assert.equal(framesWhileBackpressured, slowInitialFrames + 1, 'Backpressured client should stop receiving raw frames');
    slowClient.emitDrain();
    const slowAfterDrain = slowClient.frames.slice(slowInitialFrames);
    assert.ok(
      slowAfterDrain.some((f) => f.event === 'session_snapshot'),
      'Slow client lagging >200 frames must receive snapshot resync on drain',
    );
    slowClient.frames.length = 0;
    detachSlow();
    consumeFastFrames();

    // ------------------------------------------------------------------
    // 5. Execute 520-turn simulation with compaction, artifacts, switches,
    //    deep-research checkpoints + 2 crashes/restarts, and 3 branches
    // ------------------------------------------------------------------
    const compactionCounters = { calls: 0, rollups: 0, leafCalls: 0 };
    const mockSummarizer = makeDeterministicSummarizer(compactionCounters);

    const assemblyLatenciesMs: number[] = [];
    const assemblyFullEvLatenciesMs: number[] = [];
    const assemblyCoreLatenciesMs: number[] = [];
    const tokensPerRequest: number[] = [];
    const memorySnapshots: Array<{ turn: number; heapUsedMb: number; rssMb: number; model: string }> = [];
    const offloadedArtifactIds: string[] = [];
    let largeDiskSpilledArtifactId: string | null = null;
    let largeDiskSpilledSha256: string | null = null;
    let factBArtifactId: string | null = null;
    let activeModel = INITIAL_MODEL;
    let activeWindowLimit = winInit.inputTokenLimit;
    let modelSwitchesExecuted = 0;
    let maxPromptUtilizationOverUsable = 0;
    let crashedPartialMsgId1: string | null = null;
    let crashedPartialText1 = '';
    let crashedPartialMsgId2: string | null = null;
    let crashedPartialText2 = '';
    const branchForkIds: string[] = [];

    const SYSTEM_INSTRUCTION =
      'You are the Council Chair. Keep pinned constraints verbatim and cite [ev-N] accurately.';

    // Helper: push a chat message into SQLite and keep only a bounded tail in session.chat for SSE realism.
    const recordChatMsg = (msg: ChatMessage) => {
      const saved = upsertChatMessage(COUNCIL_ID, msg, { branchId: 'main' });
      session.chat.push(saved);
      if (session.chat.length > 80) {
        session.chat.splice(0, session.chat.length - 80);
      }
      return saved;
    };

    for (let turn = 1; turn <= TOTAL_TURNS; turn += 1) {
      // Model switches: 1M -> 200k (Turn 21) -> 32k (Turn 191) -> 128k (Turn 381)
      if (turn === 21) {
        activeModel = SWITCH_1_MODEL;
        activeWindowLimit = win1.inputTokenLimit;
        session.defaultModel = activeModel;
        modelSwitchesExecuted += 1;
      } else if (turn === 191) {
        activeModel = SWITCH_2_MODEL;
        activeWindowLimit = win2.inputTokenLimit;
        session.defaultModel = activeModel;
        modelSwitchesExecuted += 1;
      } else if (turn === 381) {
        activeModel = SWITCH_3_MODEL;
        activeWindowLimit = win3.inputTokenLimit;
        session.defaultModel = activeModel;
        modelSwitchesExecuted += 1;
      }

      const userSeq = turn * 2 - 1;
      const assistantSeq = turn * 2;
      const userMsgId = `soak-u-${turn}`;
      const assistantMsgId = `soak-a-${turn}`;

      // Plant Turn 5 facts (Fact A is also pinned; Fact B is UNPINNED).
      const userText =
        turn === 5
          ? `Turn 5 baseline calibration check. Record constraint: ${FACT_A_TEXT} Also log spectrometer reading.`
          : turn === TOTAL_TURNS
            ? `What was the earlier spectrometer drift factor we discussed for Rig-Delta?`
            : `Turn ${turn}: Summarize batch ${turn} stability metrics and verify alignment against operational limits.`;

      const userMsg = recordChatMsg({
        id: userMsgId,
        role: 'user',
        text: userText,
        timestamp: makeTurnTimestamp(turn, 0),
        seq: userSeq,
        branchId: 'main',
        status: 'complete',
        model: activeModel,
      });

      // Exercise full 210-evidence MMR packing on 56 representative turns (every 10th, Turn 1/5, model switches, Turn 520)
      // because contextPacker.rerankWithMmr is O(K^2 * N) (~230-470ms/call on 210 unfiltered evidence items; reported below).
      const includeFullEvidence =
        turn === 1 ||
        turn === 5 ||
        turn === 21 ||
        turn === 191 ||
        turn === 381 ||
        turn === TOTAL_TURNS ||
        turn % 10 === 0;

      // Assemble 4-layer prompt context on EVERY turn (including auto-compaction & auto-recall).
      const t0 = performance.now();
      const assembled = await assembleChatContext({
        session,
        prompt: userText,
        model: activeModel,
        systemInstruction: SYSTEM_INSTRUCTION,
        excludeMsgId: userMsg.id,
        requestedMaxOutputTokens: 2_048,
        includeReportAndEvidence: includeFullEvidence,
        includeAutoRecall: true,
        autoCompact: true,
        callModelForCompaction: mockSummarizer,
      });
      const elapsedMs = performance.now() - t0;
      assemblyLatenciesMs.push(elapsedMs);
      if (includeFullEvidence) assemblyFullEvLatenciesMs.push(elapsedMs);
      else assemblyCoreLatenciesMs.push(elapsedMs);
      tokensPerRequest.push(assembled.budget.usedInputTokens);
      const util = assembled.budget.usedInputTokens / assembled.budget.usableInputBudget;
      if (util > maxPromptUtilizationOverUsable) maxPromptUtilizationOverUsable = util;

      // Hard bound: assembled context stays strictly under active model's input token limit!
      assert.ok(
        assembled.budget.usedInputTokens < activeWindowLimit,
        `Turn ${turn} (${activeModel}) exceeded inputTokenLimit: ${assembled.budget.usedInputTokens} >= ${activeWindowLimit}`,
      );
      // Verify Fact A (pinned) survives verbatim on every single turn (incl. after switches & compactions).
      assert.ok(
        assembled.contents.includes(FACT_A_CODE) &&
          assembled.contents.includes('42ms') &&
          assembled.contents.includes('Boreal-9') &&
          assembled.contents.includes('[ev-1]'),
        `Turn ${turn} lost pinned Fact A verbatim in Layer 2`,
      );
      // Verify rolling summaries survive model switches (turn 191 -> 32k, turn 381 -> 128k).
      if (turn === 191 || turn === 381) {
        assert.ok(
          assembled.layers.summaryCount >= 1,
          `Turn ${turn} model switch (${activeModel}) lost rolling summaries`,
        );
      }

      // Offload 52 large tool/research outputs (every 10th turn + Turn 5 Fact B artifact + 1 >512 KB disk-spilled artifact).
      let assistantArtifactIds: string[] = [];
      let artifactInlineNote = '';
      if (turn === 5) {
        const factBBlob = `${FACT_B_TEXT}\n\nRig-Delta Raw Spectrometer Sweep Log:\n${'ch=412nm drift=0.0314 temp=293.15K ok\n'.repeat(120)}`;
        const off = offloadLargeOutputToArtifact({
          councilId: COUNCIL_ID,
          kind: 'tool_result',
          title: 'Rig-Delta Cobalt Spectrometer Dump',
          content: factBBlob,
          sourceMsgId: assistantMsgId,
          sourceSeq: assistantSeq,
          createdBy: 'scout-1',
        });
        assert.equal(off.offloaded, true);
        factBArtifactId = off.artifactId!;
        offloadedArtifactIds.push(off.artifactId!);
        assistantArtifactIds.push(off.artifactId!);
        artifactInlineNote = `\n${off.inlineText}`;
      } else if (turn === 250) {
        // >512 KB disk-spilled artifact (~600 KB) with unique start & end markers.
        const body =
          `DISK-SPILL-START-4490 Boreal-9 wide-spectrum dump.\n` +
          `payload-line-0123456789abcdef0123456789abcdef0123456789abcdef\n`.repeat(9_600) +
          `DISK-SPILL-END-4490 terminal integrity checksum marker.`;
        assert.ok(Buffer.byteLength(body, 'utf8') > 512 * 1024, 'Expected >512 KB artifact payload');
        largeDiskSpilledSha256 = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
        const art = storeArtifact({
          councilId: COUNCIL_ID,
          kind: 'search_dump',
          title: '600KB Wide-Spectrum Raw Dump',
          content: body,
          sourceMsgId: assistantMsgId,
          sourceSeq: assistantSeq,
          createdBy: 'scout-1',
        });
        assert.ok(art.externalPath, '>512 KB artifact must spill to disk externalPath');
        largeDiskSpilledArtifactId = art.id;
        offloadedArtifactIds.push(art.id);
        assistantArtifactIds.push(art.id);
        artifactInlineNote = `\n${art.preview}\n... [artifact:${art.id}] (${art.byteLength} bytes)`;
      } else if (turn % 10 === 0) {
        const bigToolDump = `Tool output for turn ${turn} batch analysis.\n${`row=${turn} val=0.9812 ok\n`.repeat(140)}`;
        const off = offloadLargeOutputToArtifact({
          councilId: COUNCIL_ID,
          kind: 'tool_result',
          title: `Batch ${turn} Telemetry Dump`,
          content: bigToolDump,
          sourceMsgId: assistantMsgId,
          sourceSeq: assistantSeq,
          createdBy: 'scout-1',
        });
        assert.equal(off.offloaded, true);
        // Verify inline text keeps only short preview + artifact ID, not the raw >1500 char dump.
        assert.ok(off.inlineText.length < 700);
        assert.ok(off.inlineText.includes(`[artifact:${off.artifactId}]`));
        offloadedArtifactIds.push(off.artifactId!);
        assistantArtifactIds.push(off.artifactId!);
        artifactInlineNote = `\n${off.inlineText}`;
      }

      // Sparse evidence reference per turn (ev-3..ev-210). Keep Turn 5 explicitly referencing [ev-2].
      const evRef =
        turn === 5
          ? '[ev-2]'
          : turn >= 6 && turn <= 213
            ? `[ev-${turn - 3}]`
            : `[ev-${((turn % 40) + 3)}]`;
      const assistantText =
        turn === 5
          ? `Recorded unpinned calibration note: ${FACT_B_TEXT}${artifactInlineNote}`
          : turn === 310
            ? '' // Will be written as crashed partial_text and recovered as 'interrupted'
            : `Assistant analysis for turn ${turn} ${evRef}: ${makeRichParagraph(turn)}${artifactInlineNote}`;

      // Simulated deep-research checkpoints (5 total) including 2 crashes & restarts.
      if (turn === 60) {
        upsertRunCheckpoint({
          runId: 'run-dr-1',
          councilId: COUNCIL_ID,
          branchId: 'main',
          assistantMsgId,
          kind: 'full_deep_research',
          status: 'completed',
          currentStage: 'done',
          completedStages: ['planning', 'scout', 'critique_matrix', 'synthesis', 'audit'],
          checkpoint: { userPrompt: userText, model: activeModel, reportRevision: 2 },
          model: activeModel,
          completedAt: makeTurnTimestamp(turn, 25),
        });
      } else if (turn === 140) {
        // Crash #1 mid-stream during synthesis -> flush partial_text -> DB reopen -> startup recovery -> resume skipping completed stages!
        crashedPartialMsgId1 = assistantMsgId;
        crashedPartialText1 = `CRASH-1-PARTIAL-7712: Synthesis draft paragraph saved before simulated restart at turn 140 [ev-12].`;
        recordChatMsg({
          id: assistantMsgId,
          role: 'assistant',
          text: '',
          partialText: crashedPartialText1,
          timestamp: makeTurnTimestamp(turn, 10),
          seq: assistantSeq,
          branchId: 'main',
          status: 'streaming',
          stage: 'synthesizing',
          runId: 'run-dr-crash-1',
          model: activeModel,
        });
        const flusher1 = createPartialTextFlusher({
          councilId: COUNCIL_ID,
          messageId: assistantMsgId,
          runId: 'run-dr-crash-1',
          throttleMs: 50,
          initialText: crashedPartialText1,
        });
        flusher1.appendDelta(' [flushed-tail-1]');
        crashedPartialText1 = flusher1.getText();
        flusher1.flush({ status: 'streaming', stage: 'synthesizing', force: true });
        flusher1.dispose();

        upsertRunCheckpoint({
          runId: 'run-dr-crash-1',
          councilId: COUNCIL_ID,
          branchId: 'main',
          assistantMsgId,
          kind: 'full_deep_research',
          status: 'running',
          currentStage: 'synthesis',
          completedStages: ['planning', 'scout', 'critique_matrix'],
          checkpoint: { userPrompt: userText, model: activeModel, chaptersDrafted: 3 },
          model: activeModel,
        });
        // Mark session mid-run in SQLite.
        getChatsDb()
          .prepare("UPDATE chat_sessions SET orchestration_stage = 'synthesizing' WHERE id = ?")
          .run(COUNCIL_ID);

        // Simulate real restart: close SQLite and reopen on next call.
        closeChatsDb();
        const recovery1 = recoverInterruptedRunsOnStartup();
        assert.ok(recovery1.recoveredCheckpoints >= 1);
        assert.ok(recovery1.interruptedRunIds.includes('run-dr-crash-1'));
        assert.ok(recovery1.recoveredMessages >= 1);
        assert.ok(recovery1.recoveredSessions >= 1);

        const cpAfter1 = getRunCheckpoint('run-dr-crash-1');
        assert.equal(cpAfter1?.status, 'interrupted');
        assert.deepEqual(cpAfter1?.completedStages, ['planning', 'scout', 'critique_matrix']);

        const msgAfter1 = getAllChatMessagesForBranch(COUNCIL_ID, 'main').find((m) => m.id === assistantMsgId);
        assert.equal(msgAfter1?.status, 'interrupted');
        assert.equal(msgAfter1?.partialText, crashedPartialText1);

        const stageAfter1 = (
          getChatsDb()
            .prepare('SELECT orchestration_stage FROM chat_sessions WHERE id = ?')
            .get(COUNCIL_ID) as { orchestration_stage: string }
        ).orchestration_stage;
        assert.equal(stageAfter1, 'stopped');

        // Resume skips completed stages and finishes cleanly without losing partial text.
        const skippedStages1 = cpAfter1!.completedStages;
        assert.equal(skippedStages1.includes('planning'), true);
        assert.equal(skippedStages1.includes('scout'), true);
        assert.equal(skippedStages1.includes('critique_matrix'), true);
        upsertRunCheckpoint({
          runId: 'run-dr-crash-1',
          councilId: COUNCIL_ID,
          branchId: 'main',
          assistantMsgId,
          kind: 'full_deep_research',
          status: 'completed',
          currentStage: 'done',
          completedStages: [...skippedStages1, 'synthesis', 'audit'],
          checkpoint: { userPrompt: userText, model: activeModel, resumedFrom: 'synthesis' },
          model: activeModel,
          attempts: 2,
          completedAt: makeTurnTimestamp(turn, 28),
        });
        recordChatMsg({
          id: assistantMsgId,
          role: 'assistant',
          text: `${crashedPartialText1} Resumed synthesis & audit complete ${evRef}.`,
          partialText: crashedPartialText1,
          timestamp: makeTurnTimestamp(turn, 10),
          seq: assistantSeq,
          branchId: 'main',
          status: 'complete',
          stage: 'done',
          runId: 'run-dr-crash-1',
          model: activeModel,
        });
      } else if (turn === 220) {
        upsertRunCheckpoint({
          runId: 'run-dr-3',
          councilId: COUNCIL_ID,
          branchId: 'main',
          assistantMsgId,
          kind: 'targeted_research_append',
          status: 'completed',
          currentStage: 'done',
          completedStages: ['planning', 'scout', 'synthesis', 'audit'],
          checkpoint: { userPrompt: userText, model: activeModel },
          model: activeModel,
          completedAt: makeTurnTimestamp(turn, 25),
        });
      } else if (turn === 310) {
        // Crash #2 mid-stream during critique_matrix — leave partial_text preserved as interrupted message!
        crashedPartialMsgId2 = assistantMsgId;
        crashedPartialText2 = `CRASH-2-PARTIAL-8843: Critique matrix partial output preserved across restart at turn 310.`;
        recordChatMsg({
          id: assistantMsgId,
          role: 'assistant',
          text: '',
          partialText: crashedPartialText2,
          timestamp: makeTurnTimestamp(turn, 10),
          seq: assistantSeq,
          branchId: 'main',
          status: 'streaming',
          stage: 'researching',
          runId: 'run-dr-crash-2',
          model: activeModel,
        });
        upsertRunCheckpoint({
          runId: 'run-dr-crash-2',
          councilId: COUNCIL_ID,
          branchId: 'main',
          assistantMsgId,
          kind: 'full_deep_research',
          status: 'running',
          currentStage: 'critique_matrix',
          completedStages: ['planning', 'scout'],
          checkpoint: { userPrompt: userText, model: activeModel, scoutRoundsCompleted: 2 },
          model: activeModel,
        });
        getChatsDb()
          .prepare("UPDATE chat_sessions SET orchestration_stage = 'researching' WHERE id = ?")
          .run(COUNCIL_ID);

        closeChatsDb();
        const recovery2 = recoverInterruptedRunsOnStartup();
        assert.ok(recovery2.recoveredCheckpoints >= 1);
        assert.ok(recovery2.interruptedRunIds.includes('run-dr-crash-2'));
        const cpAfter2 = getRunCheckpoint('run-dr-crash-2');
        assert.equal(cpAfter2?.status, 'interrupted');
        assert.deepEqual(cpAfter2?.completedStages, ['planning', 'scout']);
        // Resume checkpoint skips planning & scout; keep message partial_text preserved verbatim in DB.
        upsertRunCheckpoint({
          runId: 'run-dr-crash-2',
          councilId: COUNCIL_ID,
          branchId: 'main',
          assistantMsgId,
          kind: 'full_deep_research',
          status: 'completed',
          currentStage: 'done',
          completedStages: [...cpAfter2!.completedStages, 'critique_matrix', 'synthesis', 'audit'],
          checkpoint: { userPrompt: userText, model: activeModel, resumedFrom: 'critique_matrix' },
          model: activeModel,
          attempts: 2,
          completedAt: makeTurnTimestamp(turn, 28),
        });
      } else if (turn === 440) {
        upsertRunCheckpoint({
          runId: 'run-dr-5',
          councilId: COUNCIL_ID,
          branchId: 'main',
          assistantMsgId,
          kind: 'full_deep_research',
          status: 'completed',
          currentStage: 'done',
          completedStages: ['planning', 'scout', 'critique_matrix', 'synthesis', 'audit'],
          checkpoint: { userPrompt: userText, model: activeModel },
          model: activeModel,
          completedAt: makeTurnTimestamp(turn, 25),
        });
      }

      // Register assistant message placeholder on fast SSE client BEFORE emitting token deltas.
      if (turn !== 140 && turn !== 310) {
        recordChatMsg({
          id: assistantMsgId,
          role: 'assistant',
          text: '',
          timestamp: makeTurnTimestamp(turn, 15),
          seq: assistantSeq,
          branchId: 'main',
          status: 'streaming',
          stage: 'planning',
          model: activeModel,
          ...(assistantArtifactIds.length > 0 ? { artifactIds: assistantArtifactIds } : {}),
        });
        sseHub.flushBroadcast(session);
        consumeFastFrames();
        sseHub.emitTokenDelta({
          councilId: COUNCIL_ID,
          messageId: assistantMsgId,
          runId: `sse-run-${turn}`,
          offset: 0,
          delta: `Turn ${turn} stream token`,
        });
        consumeFastFrames();
      }

      if (turn !== 140 && turn !== 310) {
        // Record assistant reply (for Turn 520, verify Recall injected Fact B BEFORE finalizing!).
        if (turn === TOTAL_TURNS) {
          assert.ok(
            assembled.layers.recalledCount >= 1,
            `Turn ${TOTAL_TURNS} should auto-recall earlier Fact B snippets`,
          );
          const recalledBlockMatch = assembled.contents.match(
            /=== RECALLED EARLIER CONTEXT ===([\s\S]*?)=== END RECALLED CONTEXT ===/,
          );
          const recalledNormalized = (recalledBlockMatch?.[1] ?? '').replace(/[\[\]]/g, '');
          assert.ok(
            recalledNormalized.includes('0.0314') ||
              recalledNormalized.includes(FACT_B_CODE) ||
              recalledNormalized.toLowerCase().includes('cobalt'),
            `Turn ${TOTAL_TURNS} RECALLED EARLIER CONTEXT block must contain unpinned Fact B (got: ${recalledNormalized.slice(0, 400)})`,
          );
          assert.ok(
            assembled.contents.replace(/[\[\]]/g, '').includes('0.0314'),
            `Turn ${TOTAL_TURNS} assembled context must recover drift factor 0.0314 (not echoed from prompt)`,
          );
        }

        const idx = session.chat.findIndex((m) => m.id === assistantMsgId);
        if (idx >= 0) session.chat.splice(idx, 1);
        recordChatMsg({
          id: assistantMsgId,
          role: 'assistant',
          text: assistantText,
          partialText: `Turn ${turn} stream token`,
          timestamp: makeTurnTimestamp(turn, 15),
          seq: assistantSeq,
          branchId: 'main',
          status: 'complete',
          stage: 'done',
          model: activeModel,
          ...(assistantArtifactIds.length > 0 ? { artifactIds: assistantArtifactIds } : {}),
        });
      }

      // 3 non-destructive edit/retry branches forked off main at turns 40, 180, 340.
      if (turn === 40 || turn === 180 || turn === 340) {
        const forked = forkChatBranchFromMessage({
          councilId: COUNCIL_ID,
          targetMessageId: userMsgId,
          label: `Retry branch at turn ${turn}`,
          updatedUserMsg: {
            id: `fork-u-${turn}`,
            role: 'user',
            text: `Edited turn ${turn}: alternative phrasing for robustness check.`,
            timestamp: makeTurnTimestamp(turn, 20),
          },
          newAssistantMsg: {
            id: `fork-a-${turn}`,
            role: 'assistant',
            text: `Forked branch response at turn ${turn} preserving main branch history.`,
            timestamp: makeTurnTimestamp(turn, 22),
            status: 'complete',
            stage: 'done',
          },
        });
        branchForkIds.push(forked.branch.branchId);
        // Verify original message on main is untouched and active branch returns cleanly to main.
        const mainMsgsNow = getAllChatMessagesForBranch(COUNCIL_ID, 'main');
        assert.ok(
          mainMsgsNow.some((m) => m.id === userMsgId && m.text === userText),
          `Fork at turn ${turn} must not modify main branch message`,
        );
        const branchMsgsNow = getAllChatMessagesForBranch(COUNCIL_ID, forked.branch.branchId);
        assert.ok(branchMsgsNow.some((m) => m.id === `fork-u-${turn}`));
        setActiveBranch(COUNCIL_ID, 'main');
      }

      // Finalize turn broadcast (placeholder + chat_token_delta already emitted above for non-crashed turns).
      session.updatedAt = makeTurnTimestamp(turn, 18);
      rebuildNarratorView(session);
      sseHub.flushBroadcast(session);
      consumeFastFrames();

      // Capture memory checkpoints at turns 50, 150, 300, 520 (invoke GC when --expose-gc is enabled).
      if (turn === 50 || turn === 150 || turn === 300 || turn === TOTAL_TURNS) {
        (globalThis as { gc?: () => void }).gc?.();
        const mem = process.memoryUsage();
        memorySnapshots.push({
          turn,
          heapUsedMb: toMb(mem.heapUsed),
          rssMb: toMb(mem.rss),
          model: activeModel,
        });
      }
    }

    assert.equal(modelSwitchesExecuted, 3, 'Expected exactly 3 model switches');
    assert.equal(listBranches(COUNCIL_ID).length, 4, 'Expected main + 3 forked branches');
    assert.equal(listRunCheckpoints(COUNCIL_ID).length, 5, 'Expected 5 deep-research checkpoints');
    assert.equal(offloadedArtifactIds.length, 53, 'Expected 53 offloaded artifacts (Fact B + 600KB spill + 51 periodic)');
    assert.equal(listArtifacts(COUNCIL_ID, 200).length, 53);

    // ------------------------------------------------------------------
    // 6. Two forced context_overflow recoveries via real modelGateway path
    // ------------------------------------------------------------------
    const overflowModels = [SWITCH_2_MODEL, SWITCH_3_MODEL];
    let overflowRecoveriesSucceeded = 0;
    for (let i = 0; i < overflowModels.length; i += 1) {
      const targetModel = overflowModels[i];
      let attemptCount = 0;
      const mockOverflowFetch: typeof fetch = async () => {
        attemptCount += 1;
        if (attemptCount === 1) {
          return new Response(
            JSON.stringify({
              error: {
                message: "This model's maximum context length is 32768 tokens. context_length_exceeded",
                code: 'context_length_exceeded',
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            id: `chatcmpl-overflow-ok-${i}`,
            model: targetModel.split(':')[1] || targetModel,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: `Recovered after overflow compaction #${i + 1}.` },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1800, completion_tokens: 18, total_tokens: 1818 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      };

      const overflowRes = await callGeminiWithThinkingFallback({
        model: targetModel,
        thinkingLevel: 'LOW',
        systemInstruction: SYSTEM_INSTRUCTION,
        contents: `Forced overflow trigger #${i + 1}`,
        maxOutputTokens: 512,
        bypassCache: true,
        fetchImpl: mockOverflowFetch,
        onContextOverflow: async () => {
          const tighter = await assembleChatContext({
            session,
            prompt: `Forced overflow retry #${i + 1}`,
            model: targetModel,
            systemInstruction: SYSTEM_INSTRUCTION,
            targetRatioOverride: 0.55,
            minVerbatimTailTurns: 2,
            autoCompact: true,
            forceCompact: true,
            callModelForCompaction: mockSummarizer,
          });
          return {
            contents: tighter.contents,
            messages: tighter.messages,
            systemInstruction: tighter.systemInstruction,
          };
        },
      });
      assert.equal(overflowRes.overflowRecovered, true, `Overflow recovery #${i + 1} must set overflowRecovered`);
      assert.equal(attemptCount, 2, `Overflow recovery #${i + 1} should retry once after compacting`);
      assert.equal(isModelQuarantined(targetModel), false, `Model ${targetModel} must NOT be quarantined after context_overflow`);
      overflowRecoveriesSucceeded += 1;
    }
    assert.equal(overflowRecoveriesSucceeded, 2);

    // ------------------------------------------------------------------
    // 7. Verify compaction hierarchy (level >= 2), citations & zero lost messages
    // ------------------------------------------------------------------
    const allMainMessages = getAllChatMessagesForBranch(COUNCIL_ID, 'main');
    const expectedMsgCount = TOTAL_TURNS * 2;
    assert.equal(allMainMessages.length, expectedMsgCount, `Expected exactly ${expectedMsgCount} raw messages on main`);
    const rawDbCountRow = getChatsDb()
      .prepare("SELECT COUNT(*) AS cnt FROM chat_messages WHERE council_id = ? AND branch_id = 'main'")
      .get(COUNCIL_ID) as { cnt: number };
    assert.equal(Number(rawDbCountRow.cnt), expectedMsgCount);

    // Verify crashed partial_text rows remain intact verbatim.
    const recCrash1 = allMainMessages.find((m) => m.id === crashedPartialMsgId1);
    const recCrash2 = allMainMessages.find((m) => m.id === crashedPartialMsgId2);
    assert.equal(recCrash1?.partialText, crashedPartialText1);
    assert.equal(recCrash2?.partialText, crashedPartialText2);
    assert.equal(recCrash2?.status, 'interrupted');

    const allSummaries = listCompactionSummaries(COUNCIL_ID, {
      branchId: 'main',
      scope: 'chat',
      includeSuperseded: true,
    });
    const maxCompactionLevel = allSummaries.reduce((mx, s) => Math.max(mx, s.level), -1);
    assert.ok(allSummaries.length >= 6, `Expected multiple rolling compactions, got ${allSummaries.length}`);
    assert.ok(
      maxCompactionLevel >= 2,
      `Expected hierarchical compaction level >= 2, got ${maxCompactionLevel} (summaries=${allSummaries.length})`,
    );

    let turn5SummaryHasEv2 = false;
    for (const s of allSummaries) {
      assert.ok(
        s.verificationStatus === 'verified' || s.verificationStatus === 'retried_verified',
        `Summary ${s.id} had unexpected verificationStatus=${s.verificationStatus}`,
      );
      const mapped = getCompactionSummaryMessages(COUNCIL_ID, s.id);
      assert.ok(mapped, `Summary ${s.id} must resolve via getCompactionSummaryMessages`);
      const expectedRangeCount = allMainMessages.filter(
        (m) => typeof m.seq === 'number' && m.seq >= s.startSeq && m.seq <= s.endSeq,
      ).length;
      assert.equal(
        mapped.messages.length,
        expectedRangeCount,
        `Summary ${s.id} [#${s.startSeq}-#${s.endSeq}] message mapping mismatch`,
      );
      if (s.startSeq <= 10 && s.endSeq >= 10 && s.renderedMarkdown.toLowerCase().includes('ev-2')) {
        turn5SummaryHasEv2 = true;
      }
    }
    assert.equal(turn5SummaryHasEv2, true, 'Compaction summaries covering Turn 5 must retain [ev-2]');

    // Confirm pinned memory survives verbatim in DB & contains Fact A.
    const activePins = listPinnedMemory(COUNCIL_ID, { activeOnly: true });
    assert.ok(activePins.some((p) => p.content.includes(FACT_A_CODE) && p.content.includes('[ev-1]')));

    // Confirm Fact B recall at Turn 520 via hybridRecallChatContext & executeRecallTool (chat + artifact scopes).
    const recallResult = await hybridRecallChatContext({
      councilId: COUNCIL_ID,
      branchId: 'main',
      query: `${FACT_B_CODE} Rig-Delta cobalt spectrometer drift`,
      scope: 'all',
      topK: 6,
    });
    assert.ok(
      recallResult.snippets.some(
        (s) => s.snippet.includes(FACT_B_CODE) || s.snippet.includes('Rig-Delta') || s.snippet.includes('0.0314'),
      ),
      'hybridRecallChatContext failed to retrieve unpinned Turn 5 Fact B',
    );
    const toolChatRecall = (await executeRecallTool(COUNCIL_ID, {
      query: FACT_B_CODE,
      scope: 'chat',
      topK: 5,
    })) as { count: number; results: Array<{ seq: number | null; snippet: string }> };
    assert.ok(toolChatRecall.count >= 1);
    // Note: SQLite FTS5 snippet() inserts '[' and ']' highlight delimiters around matched tokens.
    const normalizeSnippet = (s: string) => s.replace(/[\[\]]/g, '');
    assert.ok(
      toolChatRecall.results.some((r) => r.seq === 10 && normalizeSnippet(r.snippet).includes(FACT_B_CODE)),
      `Expected executeRecallTool(scope=chat) to return Turn 5 seq=10 with ${FACT_B_CODE}; got: ${JSON.stringify(toolChatRecall.results.slice(0, 3))}`,
    );

    const toolArtRecall = (await executeRecallTool(COUNCIL_ID, {
      artifactId: factBArtifactId,
      offsetChars: 0,
      limitChars: 500,
    })) as { content: string };
    assert.ok(toolArtRecall.content.includes(FACT_B_CODE));

    // Verify >512 KB disk-spilled artifact integrity via full getArtifact() AND end-slice read_artifact tool.
    const fullDiskArt = getArtifact(COUNCIL_ID, largeDiskSpilledArtifactId!, { includeContent: true });
    assert.ok(fullDiskArt?.content);
    const readBackSha = crypto.createHash('sha256').update(fullDiskArt.content, 'utf8').digest('hex');
    assert.equal(readBackSha, largeDiskSpilledSha256, 'Disk-spilled artifact SHA-256 mismatch');
    const tailSlice = executeReadArtifactTool(COUNCIL_ID, {
      artifactId: largeDiskSpilledArtifactId,
      offsetChars: Math.max(0, fullDiskArt.content.length - 120),
      limitChars: 200,
    }) as { content: string };
    assert.ok(tailSlice.content.includes('DISK-SPILL-END-4490'));

    // Probe dense-vector hydration for early board post #12 (>500 posts back) to check chatRecall.ts hydration limit.
    const vecBoard = [0.91, 0.12, 0.33, 0.05];
    await indexChatItemEmbedding({
      itemId: `${COUNCIL_ID}:board:12`,
      councilId: COUNCIL_ID,
      branchId: 'main',
      itemType: 'board',
      seq: 12,
      text: `${BOARD_EARLY_CODE} early optical bench`,
      embedFn: async () => ({ vectors: [vecBoard], model: 'mock-embed' }),
    });
    const denseOnlyBoardRecall = await hybridRecallChatContext({
      councilId: COUNCIL_ID,
      query: 'unrelated thermal probe query',
      scope: 'board',
      queryEmbedding: vecBoard,
      topK: 5,
    });
    const denseHydratedEarlyBoardPost = denseOnlyBoardRecall.snippets.some((s) => s.seq === 12);
    assert.equal(
      denseHydratedEarlyBoardPost,
      true,
      'Dense recall must hydrate early board post #12 even past the 500-post pagination boundary',
    );

    // ------------------------------------------------------------------
    // 8. Latency benchmarks: pagination (<50 ms p95) & summaries (<30 ms p95)
    // ------------------------------------------------------------------
    const paginationLatenciesMs: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const beforeSeq = i % 2 === 0 ? null : Math.max(10, expectedMsgCount - i * 18);
      const t0 = performance.now();
      const page = getChatMessagesPage(COUNCIL_ID, { branchId: 'main', limit: 60, beforeSeq });
      paginationLatenciesMs.push(performance.now() - t0);
      assert.ok(page.messages.length > 0 && page.messages.length <= 60);
      assert.equal(page.totalCount, expectedMsgCount);
    }

    const summaryLatenciesMs: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now();
      const list = listCouncilSummaries();
      summaryLatenciesMs.push(performance.now() - t0);
      assert.ok(list.length >= 11);
    }

    const paginationP95Ms = round(percentile(paginationLatenciesMs, 95), 3);
    const summariesP95Ms = round(percentile(summaryLatenciesMs, 95), 3);
    assert.ok(paginationP95Ms < 50, `getChatMessagesPage(limit=60) p95 too slow: ${paginationP95Ms}ms >= 50ms`);
    assert.ok(summariesP95Ms < 30, `listCouncilSummaries() p95 too slow: ${summariesP95Ms}ms >= 30ms`);

    // ------------------------------------------------------------------
    // 9. SSE frame metrics, fast-client delta consistency & memory bounds
    // ------------------------------------------------------------------
    const finalWireState = fastWireState as CouncilSession | null;
    assert.ok(finalWireState);
    const backpressureUpdates = SSE_MAX_BACKPRESSURE_FRAMES + 10;
    const expectedTokenDeltas = TOTAL_TURNS - 2; // excludes simulated crash turns 140 & 310
    const expectedFastDeltas = TOTAL_TURNS + backpressureUpdates + expectedTokenDeltas;
    assert.equal(
      fastAppliedDeltas,
      expectedFastDeltas,
      `Fast SSE client must apply all ${expectedFastDeltas} deltas cleanly`,
    );
    assert.equal(fastAppliedTokenDeltas, expectedTokenDeltas);
    assert.ok(finalWireState.chat.length <= SSE_WINDOW_MAX_CHAT_TURNS);
    assert.ok(finalWireState.board.length <= SSE_WINDOW_MAX_BOARD_POSTS);
    detachFast();
    sseHub.closeCouncilClients(COUNCIL_ID);
    assert.equal(sseHub.getActiveHeartbeatCount(), 0);

    const sseDeltaP95Bytes = Math.round(percentile(sseDeltaSizes, 95));
    const sseAllP95Bytes = Math.round(percentile(sseAllFrameSizes, 95));
    assert.ok(
      sseDeltaP95Bytes < 25 * 1024,
      `SSE delta frame p95 exceeded 25 KB: ${sseDeltaP95Bytes} bytes`,
    );

    const mem50 = memorySnapshots.find((m) => m.turn === 50)!;
    const mem520 = memorySnapshots.find((m) => m.turn === TOTAL_TURNS)!;
    const heapDeltaMb = round(mem520.heapUsedMb - mem50.heapUsedMb, 2);
    const rssDeltaMb = round(mem520.rssMb - mem50.rssMb, 2);
    assert.ok(
      rssDeltaMb < 150,
      `RSS delta after warm-up (turn 50 -> 520) exceeded 150 MB: ${rssDeltaMb} MB (snapshots=${JSON.stringify(memorySnapshots)})`,
    );
    assert.ok(
      heapDeltaMb < 150,
      `Heap delta after warm-up (turn 50 -> 520) exceeded 150 MB: ${heapDeltaMb} MB (snapshots=${JSON.stringify(memorySnapshots)})`,
    );

    const usage = getSessionUsageSummary(COUNCIL_ID);
    const metrics = {
      durationMs: Date.now() - startedAtMs,
      turns: TOTAL_TURNS,
      totalMessagesOnMain: expectedMsgCount,
      branchesCount: listBranches(COUNCIL_ID).length,
      boardTotal: TOTAL_BOARD_POSTS,
      inMemoryTail: maxInMemoryBoardLen,
      denseEarlyBoardHydrated: denseHydratedEarlyBoardPost,
      evidenceAllocated: seenEvIds.size,
      artifactsOffloaded: offloadedArtifactIds.length,
      diskSpilledArtifactBytes: fullDiskArt.byteLength,
      modelSwitches: modelSwitchesExecuted,
      overflowRecoveries: overflowRecoveriesSucceeded,
      compactionCount: allSummaries.length,
      compactionLlmCalls: compactionCounters.calls,
      compactionLeafCalls: compactionCounters.leafCalls,
      compactionRollups: compactionCounters.rollups,
      maxCompactionLevel,
      compactionCostUsd: usage.totalCostUsd,
      tokensPerRequest: {
        min: Math.min(...tokensPerRequest),
        avg: Math.round(tokensPerRequest.reduce((a, b) => a + b, 0) / tokensPerRequest.length),
        p95: Math.round(percentile(tokensPerRequest, 95)),
        max: Math.max(...tokensPerRequest),
        maxUtilizationOfUsable: round(maxPromptUtilizationOverUsable, 3),
      },
      contextAssemblyMs: {
        p50: round(percentile(assemblyLatenciesMs, 50), 2),
        p95: round(percentile(assemblyLatenciesMs, 95), 2),
        max: round(Math.max(...assemblyLatenciesMs), 2),
      },
      contextAssemblyCoreMs: {
        samples: assemblyCoreLatenciesMs.length,
        p50: round(percentile(assemblyCoreLatenciesMs, 50), 2),
        p95: round(percentile(assemblyCoreLatenciesMs, 95), 2),
        max: round(Math.max(...assemblyCoreLatenciesMs), 2),
      },
      contextAssemblyFull210EvMs: {
        samples: assemblyFullEvLatenciesMs.length,
        p50: round(percentile(assemblyFullEvLatenciesMs, 50), 2),
        p95: round(percentile(assemblyFullEvLatenciesMs, 95), 2),
        max: round(Math.max(...assemblyFullEvLatenciesMs), 2),
      },
      paginationP50Ms: round(percentile(paginationLatenciesMs, 50), 3),
      paginationP95Ms,
      paginationMaxMs: round(Math.max(...paginationLatenciesMs), 3),
      summariesP50Ms: round(percentile(summaryLatenciesMs, 50), 3),
      summariesP95Ms,
      summariesMaxMs: round(Math.max(...summaryLatenciesMs), 3),
      sseFrameP50Bytes: Math.round(percentile(sseDeltaSizes, 50)),
      sseFrameP95Bytes: sseDeltaP95Bytes,
      sseFrameMaxBytes: Math.max(...sseDeltaSizes),
      sseAllFrameP95Bytes: sseAllP95Bytes,
      memorySnapshots,
      heapUsedDeltaAfterWarmupMb: heapDeltaMb,
      rssDeltaAfterWarmupMb: rssDeltaMb,
      turn5RecallVerified: true,
    };

    console.log('\n[SOAK METRICS]\n' + JSON.stringify(metrics, null, 2) + '\n[/SOAK METRICS]\n');
  } finally {
    globalThis.fetch = originalFetch;
    env.cleanup();
  }
});
