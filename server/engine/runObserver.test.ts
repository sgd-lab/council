import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import {
  closeChatsDb,
  getRunCheckpoint,
  listRunCheckpointsWithSummary,
  listRunStepTraces,
  saveCouncilSessionToDb,
  setChatsDbPathForTests,
  upsertRunCheckpoint,
} from '../chatsDb';
import {
  buildReplayFromTraces,
  pruneExpiredStepTraces,
  recordRunStepTrace,
  updateDebugTraceSettings,
} from './runObserver';
import {
  formatLogLine,
  MAX_LOG_RING_ENTRIES,
  redactSecrets,
  redactValue,
  StructuredLogger,
} from '../structuredLogger';
import {
  runStormStateMachine,
  type StormCheckpointSnapshot,
} from './stormStateMachine';
import {
  pruneCheckpointForRerunFrom,
  removeCouncilSession,
} from '../councilEngine';
import { createLongChatRouter } from '../routes/longChatRoutes';
import { buildLivenessHealth, buildSystemDiagnostics } from '../systemDiagnostics';
import { setWorkspacesRootForTests } from '../workspaceStore';
import { closeLibraryDb } from '../libraryDb';
import { closeRevisionsDb } from '../revisionsDb';
import { closeDiscoveryAuditDb } from '../discoveryAuditLog';
import {
  closeExtractionQueueStore,
  setExtractionQueueDbPathForTests,
} from '../extractionQueue';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTestSession(id: string): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'WS2 Observability Test',
    researchBrief: 'Verify step traces, redaction, replay, and STORM checkpointing.',
    status: 'active',
    orchestrationStage: 'idle',
    createdAt: now,
    updatedAt: now,
    activeBranchId: 'main',
    defaultModel: 'gemini-2.5-flash',
    defaultThinkingLevel: 'LOW',
    researchMode: 'fast',
    providerPolicy: { mode: 'auto', enabledProviders: ['openalex'], fallbackToGoogleSearch: true },
    members: [],
    channels: [{ name: 'main', topic: 'Main channel', createdBy: 'coordinator', createdAt: now, archived: false }],
    board: [],
    chat: [],
    sections: [],
    citations: [],
    evidence: [],
    liveActivities: [],
    report: {
      title: 'WS2 Report',
      markdown: '',
      revision: 0,
      wordCount: 0,
      updatedAt: now,
      editedByUser: false,
    },
    monitor: {
      cronActive: false,
      dormant: false,
      intervalSeconds: 30,
      tickCount: 0,
      quietTicks: 0,
      ticksSinceLastAlert: 0,
      alertsForCurrentStall: 0,
      lastTickAt: null,
      lastStallSignature: null,
      repingedMembers: [],
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: now,
      goal: { title: 'Test WS2', line: 'Test WS2' },
      headline: 'Test WS2',
      running_summary: '',
      phase: { label: 'Init', index: 0, total: 1 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    boardSeq: 0,
    prefs: [],
  };
}

function makeEvidence(): EvidenceRecord[] {
  return [
    {
      id: 'ev-1',
      provider: 'openalex',
      query: 'observability',
      url: 'https://example.org/paper1',
      title: 'Deterministic Research Pipelines',
      rawSnippet: 'Checkpointing every DAG node cuts recovery cost by 72% across interrupted runs.',
      extractedFacts: [],
      retrievedAt: new Date().toISOString(),
      retrievedBy: 'scout-1',
    },
    {
      id: 'ev-2',
      provider: 'arxiv',
      query: 'redaction',
      url: 'https://example.org/paper2',
      title: 'Secret Redaction in LLM Traces',
      rawSnippet: 'Regex and key-based scrubbing removes 99.9% of bearer tokens before disk persistence.',
      extractedFacts: [],
      retrievedAt: new Date().toISOString(),
      retrievedBy: 'scout-1',
    },
  ];
}

function listenApp(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('WS2 structuredLogger secret redaction & ring buffer', () => {
  it('redacts API keys, Bearer headers, cookies, PEM keys, and sensitive object fields', () => {
    const raw = [
      'OpenAI sk-proj-ABCDEFGHIJKLMNOP123456',
      'Gemini AIzaSyDummyKeyValue1234567890abcdef',
      'GitHub ghp_1234567890ABCDEFGHIJKLMNOPQRST',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
      'Cookie: session_id=supersecretcookie123',
      'api_key="my-secret-value-999"',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    ].join(' | ');

    const scrubbed = redactSecrets(raw);
    assert.doesNotMatch(scrubbed, /sk-proj-/);
    assert.doesNotMatch(scrubbed, /AIzaSy/);
    assert.doesNotMatch(scrubbed, /ghp_/);
    assert.doesNotMatch(scrubbed, /eyJhbGci/);
    assert.doesNotMatch(scrubbed, /supersecretcookie123/);
    assert.doesNotMatch(scrubbed, /my-secret-value-999/);
    assert.doesNotMatch(scrubbed, /MIIEowIBAAKCAQEA/);
    assert.match(scrubbed, /\[REDACTED/);

    const obj = redactValue({
      provider: 'openai',
      apiKey: 'sk-1234567890abcdef123456',
      headers: { Authorization: 'Bearer abcdef1234567890', 'x-api-key': 'secret-xyz' },
      note: 'safe value',
    }) as Record<string, unknown>;
    assert.equal(obj.apiKey, '[REDACTED]');
    assert.equal((obj.headers as Record<string, unknown>).Authorization, '[REDACTED]');
    assert.equal((obj.headers as Record<string, unknown>)['x-api-key'], '[REDACTED]');
    assert.equal(obj.note, 'safe value');
  });

  it('caps ring buffer at 500 entries, filters by level/search, and formats JSON when requested', () => {
    const logger = new StructuredLogger(MAX_LOG_RING_ENTRIES);
    for (let i = 0; i < 540; i += 1) {
      logger.info('worker', `tick ${i} token=sk-secret1234567890abcdef`, {
        runId: i % 2 === 0 ? 'run-even' : 'run-odd',
        emitConsole: false,
      });
    }
    logger.warn('breaker', 'Provider cooldown triggered', { emitConsole: false });
    logger.error('pipeline', 'Stage failed badly', { emitConsole: false });

    const stats = logger.getStats();
    assert.equal(stats.bufferedCount, MAX_LOG_RING_ENTRIES);
    assert.equal(stats.totalDropped, 42);

    const errs = logger.getRecent({ level: 'error', limit: 20 });
    assert.equal(errs.length, 1);
    assert.equal(errs[0].scope, 'pipeline');

    const warnsOrHigher = logger.getRecent({ level: 'warn', limit: 20 });
    assert.equal(warnsOrHigher.length, 2);

    const searched = logger.getRecent({ search: 'cooldown', limit: 10 });
    assert.equal(searched.length, 1);

    const latestInfo = logger.getRecent({ runId: 'run-even', limit: 1 })[0];
    assert.doesNotMatch(latestInfo.message, /sk-secret/);

    const jsonLine = formatLogLine(errs[0], 'json');
    const parsed = JSON.parse(jsonLine) as { level: string; scope: string };
    assert.equal(parsed.level, 'error');
    assert.equal(parsed.scope, 'pipeline');
  });
});

describe('WS2 runObserver, STORM checkpoints, lifecycle APIs & diagnostics', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = makeTempDir('council-ws2-');
    setWorkspacesRootForTests(tmpDir);
    setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
    setExtractionQueueDbPathForTests(path.join(tmpDir, 'extraction_queue.db'));
  });

  afterEach(() => {
    closeChatsDb();
    closeLibraryDb();
    closeRevisionsDb();
    closeDiscoveryAuditDb();
    closeExtractionQueueStore();
    setExtractionQueueDbPathForTests(null);
    setChatsDbPathForTests(null);
    setWorkspacesRootForTests(null);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows handle release delays in temp dir cleanup
    }
  });

  it('persists redacted step traces, aggregates run summaries, prunes old rows, and builds offline replay', () => {
    const sess = makeTestSession('c-ws2-trace');
    saveCouncilSessionToDb(sess);
    upsertRunCheckpoint({
      runId: 'run-ws2-1',
      councilId: sess.id,
      kind: 'full_deep_research',
      status: 'completed',
      currentStage: 'done',
      completedStages: ['planning', 'scout', 'critique_matrix', 'synthesis', 'audit'],
      checkpoint: { userPrompt: 'Test observability' },
      model: 'gemini-2.5-flash',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    });

    updateDebugTraceSettings({ traceRetentionDays: 7, captureRedactedPrompts: false });

    const oversizedPrompt = `Authorization: Bearer supersecretbearer123456789\n${'A'.repeat(4000)}`;
    const step1 = recordRunStepTrace({
      runId: 'run-ws2-1',
      councilId: sess.id,
      stage: 'planning',
      agentName: 'coordinator',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      prompt: oversizedPrompt,
      response: 'Plan output with sk-proj-99999999999999999999',
      promptTokens: 500,
      completionTokens: 200,
      cachedTokens: 100,
      costUsd: 0.0025,
      latencyMs: 420,
      retries: 1,
      status: 'ok',
      fallbackFromModel: 'openai:gpt-5',
      circuitState: 'CLOSED',
    });

    assert.equal(step1.promptRedacted, '');
    assert.ok(typeof step1.metadata.promptSha256 === 'string' && step1.metadata.promptSha256.length === 64);
    assert.doesNotMatch(step1.responseRedacted, /sk-proj-/);
    assert.equal(step1.metadata.fallbackFromModel, 'openai:gpt-5');

    // When captureRedactedPrompts is explicitly enabled, prompt is captured redacted and truncated
    updateDebugTraceSettings({ captureRedactedPrompts: true });
    const capturedStep = recordRunStepTrace({
      runId: 'run-ws2-capture-only',
      councilId: sess.id,
      stage: 'planning',
      agentName: 'coordinator',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      prompt: `Authorization: Bearer supersecretbearer123456789\n${'B'.repeat(9000)}`,
      response: 'ok',
      status: 'ok',
    });
    assert.doesNotMatch(capturedStep.promptRedacted, /supersecretbearer/);
    assert.match(capturedStep.promptRedacted, /truncated/);
    updateDebugTraceSettings({ captureRedactedPrompts: false });

    // Old trace beyond retention window
    recordRunStepTrace({
      runId: 'run-ws2-1',
      councilId: sess.id,
      stage: 'scout',
      agentName: 'scout-1',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      prompt: 'old step',
      response: 'old reply',
      promptTokens: 100,
      completionTokens: 50,
      costUsd: 0,
      latencyMs: 100,
      retries: 0,
      status: 'cached',
      cacheHit: true,
      startedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(),
    });

    const summaries = listRunCheckpointsWithSummary(sess.id);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].stepCount, 2);
    assert.equal(summaries[0].totalPromptTokens, 600);
    assert.equal(summaries[0].totalCompletionTokens, 250);
    assert.equal(summaries[0].totalRetries, 1);
    assert.equal(summaries[0].cacheHitCount, 1);
    assert.ok(Math.abs(summaries[0].totalCostUsd - 0.0025) < 1e-6);

    const replay = buildReplayFromTraces('run-ws2-1');
    assert.equal(replay.mode, 'offline_trace_replay');
    assert.equal(replay.totalSteps, 2);

    const pruned = pruneExpiredStepTraces(7);
    assert.equal(pruned, 1);
    assert.equal(listRunStepTraces('run-ws2-1').length, 1);
  });

  it('saves STORM DAG checkpoints and skips completed Knight/Rook nodes on resume', async () => {
    const evidence = makeEvidence();
    const customPersonas = [
      {
        id: 'p-methods',
        personaName: 'Dr. Methods',
        disciplineLens: 'Experimental rigor',
        mandate: 'Check reproducibility.',
      },
      {
        id: 'p-security',
        personaName: 'Dr. Security',
        disciplineLens: 'Security & privacy',
        mandate: 'Check secret handling.',
      },
    ];
    const standardResolver = {
      assignStandard: () => 'PRISMA' as const,
      standards: {
        PRISMA: {
          id: 'PRISMA' as const,
          title: 'PRISMA',
          focus: 'Evidence synthesis',
          requiredChecks: ['Check evidence IDs'],
        },
        CONSORT: { id: 'CONSORT' as const, title: 'CONSORT', focus: '', requiredChecks: [] },
        STROBE: { id: 'STROBE' as const, title: 'STROBE', focus: '', requiredChecks: [] },
        TRIPOD_AI: { id: 'TRIPOD_AI' as const, title: 'TRIPOD-AI', focus: '', requiredChecks: [] },
        ARRIVE: { id: 'ARRIVE' as const, title: 'ARRIVE', focus: '', requiredChecks: [] },
        NEURIPS_REPRODUCIBILITY: { id: 'NEURIPS_REPRODUCIBILITY' as const, title: 'NeurIPS', focus: '', requiredChecks: [] },
      },
    };

    const snapshots: StormCheckpointSnapshot[] = [];
    let callCount1 = 0;
    const firstAbort = new AbortController();

    const firstResult = await runStormStateMachine({
      runId: 'storm-ckpt-1',
      topic: 'Observable Pipelines',
      mainThesis: 'Checkpoints ensure resilient research synthesis.',
      branches: [{ topic: 'Recovery', subtopics: ['DAG resume'] }],
      reportExcerpt: 'Checkpointing every DAG node cuts recovery cost by 72% [ev-1]. Secret scrubbing protects logs [ev-2].',
      evidence,
      personaModels: ['gemini-2.5-flash'],
      synthesisModel: 'gemini-2.5-flash',
      customPersonas,
      concurrency: 1,
      standardResolver,
      signal: firstAbort.signal,
      onCheckpoint: (snap) => {
        snapshots.push(snap);
        // Simulate crash/abort right after first Rook completes!
        if (snap.completedPersonas.length === 1 && !firstAbort.signal.aborted) {
          firstAbort.abort();
        }
      },
      callModel: async (p) => {
        callCount1 += 1;
        if (/Knight Atomic Claim/.test(p.systemInstruction)) {
          return {
            text: JSON.stringify({
              atomicClaims: [
                {
                  id: 'C1',
                  text: 'Checkpointing cuts recovery cost by 72%.',
                  paragraphRef: 'P1',
                  linkedEvidenceIds: ['ev-1'],
                  requiresEvidence: true,
                },
              ],
            }),
            usedModel: p.model,
            durationMs: 10,
          };
        }
        if (/Peer-Review Panel Chair/.test(p.systemInstruction)) {
          return {
            text: JSON.stringify({
              consensusPoints: ['Checkpointing and redaction improve reliability.'],
              unresolvedTensions: [],
              blindSpots: [],
              targetedFollowUpQueries: [],
            }),
            usedModel: p.model,
            durationMs: 10,
          };
        }
        return {
          text: JSON.stringify({
            coreThesisChallenge: 'Check edge cases on partial state.',
            keyCritiques: [
              {
                point: 'Verify idempotency keys.',
                severity: 'medium',
                citedEvidenceIds: ['ev-1'],
                manuscriptParagraphRef: 'P1',
                counterEvidenceChunkRef: 'ev-1#c1',
              },
            ],
            probingQuestions: ['How are secrets scrubbed?'],
            recommendedQueries: ['DAG checkpoint recovery benchmark'],
          }),
          usedModel: p.model,
          durationMs: 10,
        };
      },
    });

    assert.equal(firstResult.stateMachineState, 'ABORTED');
    const savedSnap = snapshots[snapshots.length - 1];
    assert.ok(savedSnap);
    assert.equal(savedSnap.completedPersonas.length, 1);
    assert.equal(callCount1, 2); // Knight + first Rook only

    // Resume from saved snapshot: Knight and first Rook MUST be skipped!
    let callCount2 = 0;
    const resumedResult = await runStormStateMachine({
      runId: 'storm-ckpt-1',
      topic: 'Observable Pipelines',
      mainThesis: 'Checkpoints ensure resilient research synthesis.',
      branches: [{ topic: 'Recovery', subtopics: ['DAG resume'] }],
      reportExcerpt: 'Checkpointing every DAG node cuts recovery cost by 72% [ev-1]. Secret scrubbing protects logs [ev-2].',
      evidence,
      personaModels: ['gemini-2.5-flash'],
      synthesisModel: 'gemini-2.5-flash',
      customPersonas,
      concurrency: 1,
      standardResolver,
      resumeFromCheckpoint: savedSnap,
      callModel: async (p) => {
        callCount2 += 1;
        if (/Peer-Review Panel Chair/.test(p.systemInstruction)) {
          return {
            text: JSON.stringify({
              consensusPoints: ['All nodes verified after resume.'],
              unresolvedTensions: [],
              blindSpots: [],
              targetedFollowUpQueries: [],
            }),
            usedModel: p.model,
            durationMs: 10,
          };
        }
        return {
          text: JSON.stringify({
            coreThesisChallenge: 'Verify redaction completeness.',
            keyCritiques: [
              {
                point: 'Scrub PEM private keys too.',
                severity: 'high',
                citedEvidenceIds: ['ev-2'],
                manuscriptParagraphRef: 'P1',
                counterEvidenceChunkRef: 'ev-2#c1',
              },
            ],
            probingQuestions: ['Any leaks on error paths?'],
            recommendedQueries: ['LLM trace secret redaction'],
          }),
          usedModel: p.model,
          durationMs: 10,
        };
      },
    });

    assert.equal(resumedResult.status, 'completed');
    assert.equal(resumedResult.personas.length, 2);
    assert.equal(callCount2, 2); // Only second Rook + Bishop synthesis!
  });

  it('prunes downstream stages accurately on rerun-from', () => {
    const completed = ['planning', 'scout', 'critique_matrix', 'synthesis', 'audit'];
    const data = {
      planning: { ok: true },
      scout: { ok: true },
      scoutRoundsCompleted: 2,
      gapFillRuns: 1,
      chapterWaves: { w1: true },
      chaptersDrafted: 3,
      reportRevision: 4,
      remediationApplied: true,
      userPrompt: 'keep me',
    };

    const fromScout = pruneCheckpointForRerunFrom(completed, data, 'scout');
    assert.deepEqual(fromScout.completedStages, ['planning']);
    assert.ok(fromScout.checkpointData.planning);
    assert.equal(fromScout.checkpointData.scout, undefined);
    assert.equal(fromScout.checkpointData.chapterWaves, undefined);
    assert.equal(fromScout.checkpointData.userPrompt, 'keep me');

    const fromAudit = pruneCheckpointForRerunFrom(completed, data, 'audit');
    assert.deepEqual(fromAudit.completedStages, ['planning', 'scout', 'critique_matrix', 'synthesis']);
    assert.equal(fromAudit.checkpointData.remediationApplied, undefined);
    assert.ok(fromAudit.checkpointData.planning);
    assert.ok(fromAudit.checkpointData.scout);

    const fromPlanning = pruneCheckpointForRerunFrom(completed, data, 'planning');
    assert.deepEqual(fromPlanning.completedStages, []);
    assert.equal(fromPlanning.checkpointData.planning, undefined);
    assert.equal(fromPlanning.checkpointData.userPrompt, 'keep me');
  });

  it('serves /runs, /timeline, /cancel, /replay, /rerun-from, /health, and /api/system/diagnostics', async () => {
    const sess = makeTestSession('c-ws2-api');
    saveCouncilSessionToDb(sess);
    upsertRunCheckpoint({
      runId: 'run-api-src',
      councilId: sess.id,
      kind: 'full_deep_research',
      status: 'interrupted',
      currentStage: 'scout',
      completedStages: ['planning'],
      checkpoint: {
        userPrompt: 'API test prompt',
        model: 'gemini-2.5-flash',
        thinkingLevel: 'LOW',
        researchMode: 'fast',
        planning: {
          plan: { mainThesis: 'Test thesis', branches: [] },
          planRes: { text: '{}', usedModel: 'gemini-2.5-flash', durationMs: 5 },
          validBranches: [],
          polishedTitle: 'API Test',
          topicBranches: [],
          plannedAuthorName: 'author',
          plannedAuditorName: 'auditor',
          useChapterAuthors: false,
          chapterAuthorSpecList: [],
          vaultInjectedCount: 0,
          branchCollectedEntries: [],
          round1Tasks: [],
          scoutMemberNamesByBranchId: [],
        },
      },
      model: 'gemini-2.5-flash',
    });
    recordRunStepTrace({
      runId: 'run-api-src',
      councilId: sess.id,
      stage: 'planning',
      agentName: 'coordinator',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      prompt: 'Bearer secret-token-1234567890',
      response: 'done',
      promptTokens: 200,
      completionTokens: 80,
      costUsd: 0.001,
      latencyMs: 120,
      retries: 0,
      status: 'ok',
    });

    const app = express();
    app.use(express.json());
    app.get('/health', (_req, res) => res.json(buildLivenessHealth()));
    app.get('/api/system/diagnostics', (_req, res) => res.json(buildSystemDiagnostics()));
    app.use(createLongChatRouter());

    const { server, baseUrl } = await listenApp(app);
    try {
      // /health
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as {
        ok: boolean;
        status: string;
        dbStatuses: Array<{ name: string; userVersion: number }>;
      };
      assert.equal(health.ok, true);
      assert.equal(health.status, 'ok');
      const chatsStatus = health.dbStatuses.find((d) => d.name === 'chats.db');
      assert.ok(
        typeof chatsStatus?.userVersion === 'number' && chatsStatus.userVersion >= 3,
        `Expected chats.db userVersion >= 3, got ${chatsStatus?.userVersion}`,
      );

      // /api/system/diagnostics
      const diagRes = await fetch(`${baseUrl}/api/system/diagnostics`);
      assert.equal(diagRes.status, 200);
      const diag = (await diagRes.json()) as {
        databases: Array<{ name: string }>;
        process: { memory: { rssBytes: number } };
        providers: { providers: unknown[] };
        cache: { llmHits: number };
        logs: { entries: unknown[] };
      };
      assert.equal(diag.databases.length, 5);
      assert.ok(diag.process.memory.rssBytes > 0);
      assert.ok(Array.isArray(diag.providers.providers));
      assert.equal(typeof diag.cache.llmHits, 'number');
      assert.ok(Array.isArray(diag.logs.entries));

      // GET /api/councils/:id/runs
      const runsRes = await fetch(`${baseUrl}/api/councils/${sess.id}/runs`);
      assert.equal(runsRes.status, 200);
      const runsJson = (await runsRes.json()) as { runs: Array<{ runId: string; stepCount: number }> };
      assert.equal(runsJson.runs.length, 1);
      assert.equal(runsJson.runs[0].runId, 'run-api-src');
      assert.equal(runsJson.runs[0].stepCount, 1);

      // GET /api/councils/:id/runs/:runId/timeline
      const tlRes = await fetch(`${baseUrl}/api/councils/${sess.id}/runs/run-api-src/timeline`);
      assert.equal(tlRes.status, 200);
      const tl = (await tlRes.json()) as {
        steps: Array<{ promptRedacted: string }>;
        replayableStages: string[];
        replayPreview: { mode: string };
      };
      assert.equal(tl.steps.length, 1);
      assert.doesNotMatch(tl.steps[0].promptRedacted, /secret-token-1234567890/);
      assert.ok(tl.replayableStages.includes('scout'));
      assert.equal(tl.replayPreview.mode, 'offline_trace_replay');

      // POST /cancel
      const cancelRes = await fetch(`${baseUrl}/api/councils/${sess.id}/runs/run-api-src/cancel`, {
        method: 'POST',
      });
      assert.equal(cancelRes.status, 200);
      const cancelJson = (await cancelRes.json()) as { ok: boolean; status: string };
      assert.equal(cancelJson.ok, true);
      assert.equal(cancelJson.status, 'cancelled');
      assert.equal(getRunCheckpoint('run-api-src')?.status, 'cancelled');

      // POST /replay
      const replayRes = await fetch(`${baseUrl}/api/councils/${sess.id}/runs/run-api-src/replay`, {
        method: 'POST',
      });
      assert.equal(replayRes.status, 200);
      const replayJson = (await replayRes.json()) as { ok: boolean; runId: string; replayedFromRunId: string };
      assert.equal(replayJson.ok, true);
      assert.equal(replayJson.replayedFromRunId, 'run-api-src');
      assert.notEqual(replayJson.runId, 'run-api-src');
      assert.equal(
        getRunCheckpoint(replayJson.runId)?.checkpoint?.replayedFromRunId,
        'run-api-src',
      );

      // POST /rerun-from invalid stage -> 400
      const badRerun = await fetch(`${baseUrl}/api/councils/${sess.id}/runs/run-api-src/rerun-from`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage: 'bogus_stage' }),
      });
      assert.equal(badRerun.status, 400);

      // POST /rerun-from valid stage ('scout' keeps 'planning')
      const rerunRes = await fetch(`${baseUrl}/api/councils/${sess.id}/runs/run-api-src/rerun-from`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage: 'scout' }),
      });
      assert.equal(rerunRes.status, 200);
      const rerunJson = (await rerunRes.json()) as { ok: boolean; runId: string; stage: string };
      assert.equal(rerunJson.ok, true);
      assert.equal(rerunJson.stage, 'scout');
      const forkedCp = getRunCheckpoint(rerunJson.runId);
      assert.ok(forkedCp);
      assert.deepEqual(forkedCp.completedStages, ['planning']);
      assert.equal(forkedCp.checkpoint?.rerunFromRunId, 'run-api-src');
      assert.equal(forkedCp.checkpoint?.rerunFromStage, 'scout');

      // Clean up background timers from replayed/rerun sessions
      removeCouncilSession(sess.id);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
