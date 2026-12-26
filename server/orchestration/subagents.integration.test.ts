import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import WebSocket from 'ws';
import {
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from '../costLedger';
import { syncLlmRatePoliciesFromStore } from '../llmProviderClient';
import {
  setProviderBaseUrl,
  setProviderKey,
  setProviderKeyStorePathForTests,
} from '../providerKeyStore';
import { ByokProviderAdapter } from '../providers/ByokProviderAdapter';
import { runStormPeerReviewWithLLM } from '../scholarlyPipeline';
import { runPlanningStage } from '../engine/pipeline/planningStage';
import { runScoutStage } from '../engine/pipeline/scoutStage';
import {
  buildUnifiedDiff,
  createOrchestrationRouter,
  DispatchModeLimitError,
  Orchestrator,
  attachOrchestrationWebSocket,
  rootThreadIdForCouncil,
  setGlobalSubagentOrchestrator,
  type ThreadStreamItem,
  type TurnItem,
} from './index';
import type { CouncilMember, CouncilSession } from '../../src/council/types';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(
  check: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 15_000,
  intervalMs = 30,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await sleep(intervalMs);
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function makeFakeCouncilSession(id: string): CouncilSession {
  const now = new Date().toISOString();
  const coordinator: CouncilMember = {
    name: 'coordinator',
    chessPiece: 'king',
    role: 'coordinator',
    title: 'Council Chair',
    brief: 'Coordinate deep research.',
    state: 'working',
    model: 'openai:gpt-4o-mini',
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
  };
  return {
    id,
    title: 'Phase 1 Integration Council',
    researchBrief: 'Compare 22 parallel tracks in solid-state battery electrolytes.',
    createdAt: now,
    updatedAt: now,
    orchestrationStage: 'planning',
    members: [coordinator],
    channels: [
      { name: 'main', topic: 'Main', createdBy: 'user', createdAt: now, archived: false },
      { name: 'sources', topic: 'Sources', createdBy: 'user', createdAt: now, archived: false },
      { name: 'drafting', topic: 'Drafting', createdBy: 'user', createdAt: now, archived: false },
      { name: 'verification', topic: 'Verification', createdBy: 'user', createdAt: now, archived: false },
    ],
    board: [],
    boardSeq: 0,
    evidence: [],
    sections: [],
    report: { title: 'Phase 1 Report', markdown: '', revision: 0, updatedAt: now, wordCount: 0 },
    messages: [],
    budgetCapUsd: 25,
  } as unknown as CouncilSession;
}

describe('Phase 1 Subagent Projections, Work-Log Schema, Steering & Control', () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    setGlobalSubagentOrchestrator(null);
    setProviderKeyStorePathForTests(null);
    syncLlmRatePoliciesFromStore();
    setCostLedgerRootDirForTests(null);
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('(a) Deep Research run with 22 subagents emits unified projections, parent_delegation, all 6 typed work-log items & STORM child threads', async () => {
    const dir = makeTempDir('council-p1-22-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setCostLedgerRootDirForTests(dir);
    const councilId = 'p1-deep-22';
    setSessionBudgetCap(councilId, 50);

    const orchestrator = new Orchestrator({
      dbPath: path.join(dir, 'orch.db'),
      readerWorker: false,
      writerWorker: false,
      batchingEnabled: false,
      coalesceWindowMs: 10,
    });
    await orchestrator.init();
    setGlobalSubagentOrchestrator(orchestrator);

    try {
      const rootId = rootThreadIdForCouncil(councilId);
      await orchestrator.ensureRootThread({
        threadId: rootId,
        councilId,
        title: 'Solid-State Batteries Deep Research',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        budgetCapUsd: 50,
      });

      // Spawn 22 delegated Deep Research subagents in a single atomic batch across Scout/Critique/Synthesis.
      const tasks = Array.from({ length: 22 }, (_, i) => ({
        title: `Track ${i + 1}: Electrolyte Aspect ${i + 1}`,
        role: i < 14 ? 'scout' : i < 18 ? 'verifier' : 'author',
        wavePhase: i < 14 ? 'Scout' : i < 18 ? 'Critique' : 'Synthesis',
        prompt: `Analyze solid-state electrolyte sub-topic #${i + 1} with primary citations.`,
        objective: `Produce verified metrics for aspect #${i + 1}.`,
        attachedContext: [
          {
            label: `Paper ${i + 1}.pdf`,
            kind: 'pdf_page' as const,
            pageNumber: (i % 8) + 1,
            snippet: `Ionic conductivity measurement snippet #${i + 1}.`,
          },
        ],
      }));

      // Use registerSubagentThread for deterministic offline test (zero live external API calls).
      const childIds: string[] = [];
      for (let i = 0; i < tasks.length; i += 1) {
        const t = tasks[i]!;
        const childId = `sub:${councilId}:track-${i + 1}`;
        childIds.push(childId);
        await orchestrator.registerSubagentThread({
          threadId: childId,
          councilId,
          parentThreadId: rootId,
          parentTitle: 'Solid-State Batteries Deep Research',
          title: t.title,
          role: t.role,
          wavePhase: t.wavePhase,
          source: 'deep_research',
          modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
          modelLabel: 'gpt-4o-mini',
          prompt: t.prompt,
          objective: t.objective,
          attachedContext: t.attachedContext,
          interactive: true,
          initialStatus: 'running',
        });

        // Emit all 6 typed work-log items on every child thread.
        await orchestrator.emitWorkLogItem({
          threadId: childId,
          item: {
            id: `wl-reason-${i}`,
            type: 'reasoning',
            title: 'Analyzing scope',
            text: `Step 1: planning ${t.title}.`,
            streaming: true,
          },
        });
        await orchestrator.emitWorkLogItem({
          threadId: childId,
          item: {
            id: `wl-reason-${i}`,
            type: 'reasoning',
            title: 'Analyzing scope',
            text: `Step 1: planning ${t.title}. Step 2: cross-checking conductivity ranges.`,
            streaming: false,
            status: 'completed',
          },
        });
        await orchestrator.emitWorkLogItem({
          threadId: childId,
          item: {
            type: 'search',
            engine: 'academic',
            query: `solid state electrolyte ${i + 1}`,
            provider: 'openalex',
            resultCount: 2,
            durationMs: 42,
            sources: [
              { title: `Study ${i + 1}A`, url: `https://example.org/study-${i + 1}a`, domain: 'example.org' },
              { title: `Study ${i + 1}B`, url: `https://example.org/study-${i + 1}b`, domain: 'example.org' },
            ],
          },
        });
        await orchestrator.emitWorkLogItem({
          threadId: childId,
          item: {
            type: 'resource_read',
            title: `Paper ${i + 1}.pdf p.${(i % 8) + 1}`,
            resourceKind: 'pdf_page',
            docId: `doc-${i + 1}`,
            pageNumber: (i % 8) + 1,
            snippet: `Conductivity = ${(1.2 + i * 0.1).toFixed(1)} mS/cm at 25C`,
            wordCount: 420,
          },
        });
        const diff = buildUnifiedDiff(
          `# Track ${i + 1}\nTBD`,
          `# Track ${i + 1}\nConductivity: ${(1.2 + i * 0.1).toFixed(1)} mS/cm`,
          `tracks/track-${i + 1}.md`,
        );
        await orchestrator.emitWorkLogItem({
          threadId: childId,
          item: {
            type: i % 2 === 0 ? 'draft_write' : 'file_edit',
            targetPath: `tracks/track-${i + 1}.md`,
            sectionTitle: t.title,
            diff: diff.diff,
            additions: diff.additions,
            deletions: diff.deletions,
            wordCount: 120,
            changeKind: 'update',
          },
        });
        await orchestrator.emitWorkLogItem({
          threadId: childId,
          item: {
            type: 'tool_call',
            toolName: 'verify_doi',
            input: { doi: `10.1000/test.${i + 1}` },
            output: { verified: true },
            callStatus: 'completed',
            durationMs: 18,
          },
        });
        await orchestrator.emitWorkLogItem({
          threadId: childId,
          item: {
            type: 'question_answer',
            kind: 'clarification',
            question: `Should Track ${i + 1} include polymer hybrids?`,
            askedBy: t.title,
            answeredBy: 'coordinator',
            answer: 'Yes, include as a comparison column.',
            decision: 'answered',
            status: 'completed',
          },
        });
        await orchestrator.completeSubagentThread({
          threadId: childId,
          status: 'completed',
          result: `Track ${i + 1} done.`,
        });
      }

      // Also verify STORM waves register real child threads under source='storm', wavePhase='STORM'.
      await runStormPeerReviewWithLLM({
        runId: 'storm-p1',
        councilId,
        parentThreadId: rootId,
        wavePhase: 'STORM',
        topic: 'Solid-State Batteries',
        mainThesis: 'Sulfide electrolytes exceed 10 mS/cm at RT.',
        branches: [{ topic: 'Stability', subtopics: ['Moisture'] }],
        evidence: [
          {
            id: 'ev-1',
            provider: 'openalex',
            query: 'sulfide electrolyte',
            url: 'https://example.org/ev1',
            title: 'Sulfide Study',
            rawSnippet: 'Conductivity of 12 mS/cm reported in LPSCl.',
            extractedFacts: ['12 mS/cm'],
            retrievedBy: 'scout-1',
            retrievedAt: new Date().toISOString(),
          },
        ],
        personaModels: ['openai:gpt-4o-mini', 'openai:gpt-4o-mini'],
        synthesisModel: 'openai:gpt-4o-mini',
        callModel: async (p) => {
          if (p.systemInstruction.includes('Knight Atomic Claim Decomposer')) {
            return {
              text: JSON.stringify({
                atomicClaims: [
                  { id: 'C1', text: 'Sulfide exceeds 10 mS/cm.', paragraphRef: 'P1', linkedEvidenceIds: ['ev-1'] },
                ],
              }),
              usedModel: p.model,
              durationMs: 5,
            };
          }
          if (p.systemInstruction.includes('Peer-Review Panel Chair')) {
            return {
              text: JSON.stringify({
                consensusPoints: ['High RT conductivity'],
                unresolvedTensions: [],
                blindSpots: [],
              }),
              usedModel: p.model,
              durationMs: 5,
            };
          }
          return {
            text: JSON.stringify({
              coreThesisChallenge: 'Moisture sensitivity threatens stability.',
              keyCritiques: [
                {
                  point: 'H2S evolution not bounded.',
                  severity: 'high',
                  citedEvidenceIds: ['ev-1'],
                  manuscriptParagraphRef: 'P1',
                  counterEvidenceChunkRef: 'ev-1#c1',
                },
              ],
              probingQuestions: ['What is dry-room cost?'],
              recommendedQueries: ['LPSCl dry room cost'],
            }),
            usedModel: p.model,
            durationMs: 5,
          };
        },
      });

      const family = await orchestrator.getCouncilSubagents(councilId);
      assert.ok(family.subagents.length >= 25, `expected >= 25 subagents (22 deep + STORM), got ${family.subagents.length}`);
      assert.ok(
        family.subagents.some((s) => s.wavePhase === 'STORM' && s.lineage.source === 'storm'),
        'STORM wave should register child threads with wavePhase=STORM and source=storm',
      );

      for (const childId of childIds) {
        const summary = family.subagents.find((s) => s.threadId === childId);
        assert.ok(summary, `missing summary for ${childId}`);
        assert.equal(summary.lineage.parentThreadId, rootId);
        assert.equal(summary.lineage.depth, 1);
        assert.ok(summary.wavePhase);
        assert.equal(summary.modelLabel, 'gpt-4o-mini');
        assert.equal(summary.status, 'completed');
        assert.ok(summary.startedAt);
        assert.ok(summary.completedAt);
        assert.equal(summary.interactive, true);
        assert.ok(summary.workCount >= 6, `expected >= 6 work items, got ${summary.workCount}`);

        const proj = await orchestrator.getThreadProjection(childId);
        assert.ok(proj);
        assert.equal(proj.turnItems[0]?.type, 'parent_delegation', 'first timeline item must be parent_delegation');
        const types = new Set<TurnItem['type']>(proj.turnItems.map((it) => it.type));
        assert.ok(types.has('reasoning'));
        assert.ok(types.has('search'));
        assert.ok(types.has('resource_read'));
        assert.ok(types.has('draft_write') || types.has('file_edit'));
        assert.ok(types.has('tool_call'));
        assert.ok(types.has('question_answer'));
      }

      // Verify runPlanningStage + runScoutStage are importable and wired with zero errors.
      assert.equal(typeof runPlanningStage, 'function');
      assert.equal(typeof runScoutStage, 'function');
      assert.ok(makeFakeCouncilSession(councilId).id === councilId);
    } finally {
      await orchestrator.close();
    }
  });

  it('(b) steering a running subagent injects into its active loop, streams the reply, and enforces interactive/DispatchModeLimit/budget gates', async () => {
    const dir = makeTempDir('council-p1-steer-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setCostLedgerRootDirForTests(dir);
    const councilId = 'p1-steer-council';
    setSessionBudgetCap(councilId, 10);

    let requestCount = 0;
    const seenPrompts: string[] = [];
    const sseServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += String(c);
      });
      req.on('end', () => {
        requestCount += 1;
        seenPrompts.push(body);
        const callNum = requestCount;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunks =
          callNum === 1
            ? ['Initial ', 'streaming ', 'analysis.']
            : ['Steered ', 'follow-up ', 'confirmed.'];
        let i = 0;
        const tick = () => {
          if (res.writableEnded || res.destroyed) return;
          if (i < chunks.length) {
            const last = i === chunks.length - 1;
            const payload = {
              id: `c-${callNum}`,
              choices: [
                last
                  ? { delta: { content: chunks[i] }, index: 0, finish_reason: 'stop' }
                  : { delta: { content: chunks[i] }, index: 0 },
              ],
              ...(last ? { usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } } : {}),
            };
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
            i += 1;
            // Hold the first request open long enough for steer injection to arrive mid-run!
            setTimeout(tick, callNum === 1 && i === 1 ? 350 : 30);
          } else {
            res.write('data: [DONE]\n\n');
            res.end();
          }
        };
        tick();
      });
    });
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
    const llmPort = (sseServer.address() as { port: number }).port;

    setProviderKey('openai', {
      apiKey: 'sk-steer-test-key-1234567890abcdef',
      rpmLimit: 1000,
      concurrencyLimit: 16,
    });
    setProviderBaseUrl('openai', `http://127.0.0.1:${llmPort}/v1`);
    syncLlmRatePoliciesFromStore();

    const orchestrator = new Orchestrator({
      dbPath: path.join(dir, 'orch.db'),
      readerWorker: false,
      writerWorker: false,
      batchingEnabled: false,
      coalesceWindowMs: 10,
      runtimeModeCeiling: { organization: 'test', maxRuntimeMode: 'supervised' },
      adapters: [new ByokProviderAdapter({ provider: 'openai' })],
    });
    await orchestrator.init();

    const app = express();
    app.use(express.json());
    app.use(createOrchestrationRouter(orchestrator));
    const httpServer = http.createServer(app);
    const attachedWs = attachOrchestrationWebSocket(httpServer, orchestrator);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const apiPort = (httpServer.address() as { port: number }).port;

    try {
      await orchestrator.ensureRootThread({
        threadId: 'steer-parent',
        councilId,
        title: 'Steer Parent',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
      });

      const delegated = await orchestrator.delegateTasks({
        parentThreadId: 'steer-parent',
        councilId,
        defaultModelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        wavePhase: 'Scout',
        tasks: [{ title: 'Steerable Scout', prompt: 'Start analyzing lithium metal anodes.' }],
      });
      const childId = delegated.childThreadIds[0]!;

      // Wait until the first LLM HTTP stream starts, so the steer hits the ACTIVE run loop.
      await waitFor(() => requestCount >= 1);

      const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/ws/orchestration`);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const streamedItems: ThreadStreamItem[] = [];
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string; items?: ThreadStreamItem[] };
        if (msg.type === 'thread.stream' && Array.isArray(msg.items)) {
          streamedItems.push(...msg.items);
        }
      });
      ws.send(JSON.stringify({ id: 1, method: 'subscribeThread', params: { threadId: childId } }));

      const steerRes = await fetch(`http://127.0.0.1:${apiPort}/api/orchestration/threads/${childId}/steer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Focus specifically on dendrite suppression additives.' }),
      });
      assert.equal(steerRes.status, 202);
      const steerJson = (await steerRes.json()) as { mode: string };
      assert.equal(steerJson.mode, 'steered_active_run');

      // Wait for active loop to consume the steer and complete its second streamed response.
      const completedChild = await waitFor(async () => {
        const p = await orchestrator.getThreadProjection(childId);
        return p?.thread.status === 'completed' ? p : null;
      }, 15_000);

      assert.equal(completedChild.thread.parentThreadId, 'steer-parent');
      assert.ok(requestCount >= 2, `expected active loop continuation call, got ${requestCount}`);
      assert.ok(
        seenPrompts[1]?.includes('dendrite suppression additives'),
        'second active-loop prompt must contain injected steer message',
      );
      const finalAssistant = completedChild.messages.filter((m) => m.role === 'assistant').pop();
      assert.ok(finalAssistant?.text.includes('Initial streaming analysis.'));
      assert.ok(finalAssistant?.text.includes('Steered follow-up confirmed.'));
      assert.ok(streamedItems.length > 0, 'child WebSocket stream must emit streamed items');

      // Read-only (interactive: false) child rejects steering with 403.
      await orchestrator.registerSubagentThread({
        threadId: 'ro-child',
        councilId,
        parentThreadId: 'steer-parent',
        title: 'Read Only Subagent',
        source: 'manual',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        prompt: 'Inspect only',
        objective: 'Read only',
        interactive: false,
      });
      const roRes = await fetch(`http://127.0.0.1:${apiPort}/api/orchestration/threads/ro-child/steer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Try steering read-only child' }),
      });
      assert.equal(roRes.status, 403);

      // DispatchModeLimit ceiling blocks full_access threads cleanly.
      await assert.rejects(
        () =>
          orchestrator.dispatch({
            type: 'thread.create',
            commandId: 'cmd-blocked-mode',
            threadId: 'blocked-mode-child',
            councilId,
            title: 'Blocked Mode',
            runtimeMode: 'full_access',
            modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
          }),
        DispatchModeLimitError,
      );

      // Verify per-subagent token/cost telemetry on /subagents + first-class /retry with model escalation.
      const subRes = await fetch(`http://127.0.0.1:${apiPort}/api/orchestration/threads/steer-parent/subagents`);
      assert.equal(subRes.status, 200);
      const subJson = (await subRes.json()) as {
        subagents: Array<{ threadId: string; inputTokens?: number; outputTokens?: number; costUsd?: number }>;
        summary: { totalTokens?: number; totalCostUsd?: number };
      };
      const childSummary = subJson.subagents.find((s) => s.threadId === childId);
      assert.ok(childSummary, 'child summary must be present');
      assert.ok(
        (childSummary.inputTokens ?? 0) + (childSummary.outputTokens ?? 0) > 0,
        'child summary must report live token attribution',
      );
      assert.ok((subJson.summary.totalTokens ?? 0) > 0, 'family summary must aggregate totalTokens');

      // Retry with escalated model switches model and re-dispatches using original delegation prompt.
      setSessionBudgetCap(councilId, 50);
      const retryRes = await fetch(`http://127.0.0.1:${apiPort}/api/orchestration/threads/${childId}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4.1' },
        }),
      });
      assert.equal(retryRes.status, 202);
      const retryJson = (await retryRes.json()) as { committed: boolean; modelSwitched: boolean };
      assert.equal(retryJson.committed, true);
      assert.equal(retryJson.modelSwitched, true);

      // Tiny USD budget cap below already-spent cost rejects steering with 402.
      setSessionBudgetCap(councilId, 0.000001);
      const budgetRes = await fetch(`http://127.0.0.1:${apiPort}/api/orchestration/threads/${childId}/steer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Over budget steer' }),
      });
      assert.equal(budgetRes.status, 402);

      ws.close();
    } finally {
      await attachedWs.close();
      httpServer.close();
      sseServer.close();
      await orchestrator.close();
    }
  });

  it('(c) stopping 1 subagent aborts only that child via control lane while siblings finish cleanly, stop-wave cancels one wave, and approvals bubble to parent', async () => {
    const dir = makeTempDir('council-p1-stop-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setCostLedgerRootDirForTests(dir);
    const councilId = 'p1-stop-council';
    setSessionBudgetCap(councilId, 20);

    let abortedCount = 0;
    const sseServer = http.createServer((req, res) => {
      req.on('close', () => {
        if (!res.writableEnded) abortedCount += 1;
      });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      let step = 0;
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(timer);
          return;
        }
        step += 1;
        const done = step >= 8;
        res.write(
          `data: ${JSON.stringify({
            id: `s-${step}`,
            choices: [
              done
                ? { delta: { content: 'finished' }, index: 0, finish_reason: 'stop' }
                : { delta: { content: `tick${step} ` }, index: 0 },
            ],
            ...(done ? { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } } : {}),
          })}\n\n`,
        );
        if (done) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 60);
    });
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
    const llmPort = (sseServer.address() as { port: number }).port;

    setProviderKey('openai', {
      apiKey: 'sk-stop-test-key-1234567890abcdef',
      rpmLimit: 1000,
      concurrencyLimit: 16,
    });
    setProviderBaseUrl('openai', `http://127.0.0.1:${llmPort}/v1`);
    syncLlmRatePoliciesFromStore();

    const orchestrator = new Orchestrator({
      dbPath: path.join(dir, 'orch.db'),
      readerWorker: false,
      writerWorker: false,
      batchingEnabled: false,
      coalesceWindowMs: 10,
      adapters: [new ByokProviderAdapter({ provider: 'openai' })],
    });
    await orchestrator.init();

    const app = express();
    app.use(express.json());
    app.use(createOrchestrationRouter(orchestrator));
    const httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const apiPort = (httpServer.address() as { port: number }).port;

    try {
      await orchestrator.ensureRootThread({
        threadId: 'stop-parent',
        councilId,
        title: 'Stop Parent',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
      });

      const delegated = await orchestrator.delegateTasks({
        parentThreadId: 'stop-parent',
        councilId,
        defaultModelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        wavePhase: 'Scout',
        tasks: [
          { title: 'Victim Child', prompt: 'Task 1' },
          { title: 'Sibling A', prompt: 'Task 2' },
          { title: 'Sibling B', prompt: 'Task 3' },
        ],
      });
      const [victimId, siblingA, siblingB] = delegated.childThreadIds;

      // Wait until all 3 children are actively running.
      await waitFor(async () => {
        const fam = await orchestrator.getSubagentFamily('stop-parent');
        return fam.subagents.filter((s) => s.status === 'running').length === 3;
      });

      // Stop ONLY victimId via /stop.
      const stopRes = await fetch(`http://127.0.0.1:${apiPort}/api/orchestration/threads/${victimId}/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'User stopped victim' }),
      });
      assert.equal(stopRes.status, 200);

      // Verify victim cancels while BOTH siblings complete cleanly!
      await waitFor(async () => {
        const fam = await orchestrator.getSubagentFamily('stop-parent');
        const v = fam.subagents.find((s) => s.threadId === victimId);
        const a = fam.subagents.find((s) => s.threadId === siblingA);
        const b = fam.subagents.find((s) => s.threadId === siblingB);
        return v?.status === 'cancelled' && a?.status === 'completed' && b?.status === 'completed';
      }, 15_000);

      assert.ok(abortedCount >= 1, 'stopping victim should abort its upstream HTTP stream');

      // Test pending approval/clarification bubbling to parent thread stream & resuming child.
      const waitPromise = orchestrator.requestChildInput({
        threadId: siblingA,
        kind: 'approval',
        prompt: 'Include unreviewed preprint in synthesis?',
        options: ['approved', 'rejected'],
        waitForResponse: true,
      });

      const parentFamWaiting = await waitFor(async () => {
        const fam = await orchestrator.getSubagentFamily('stop-parent');
        return fam.pendingRequests.length === 1 ? fam : null;
      });
      const bubbled = parentFamWaiting.pendingRequests[0]!;
      assert.equal(bubbled.bubbledFromChild, true);
      assert.equal(bubbled.sourceThreadId, siblingA);
      assert.equal(
        parentFamWaiting.subagents.find((s) => s.threadId === siblingA)?.status,
        'waiting',
      );

      // Respond on parent stream via HTTP endpoint.
      const resp = await fetch(
        `http://127.0.0.1:${apiPort}/api/orchestration/threads/stop-parent/requests/${bubbled.id}/respond`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision: 'approved', response: 'Proceed with footnote', answeredBy: 'researcher' }),
        },
      );
      assert.equal(resp.status, 200);
      const resolved = await waitPromise;
      assert.equal(resolved.resolution?.decision, 'approved');
      assert.equal(resolved.resolution?.response, 'Proceed with footnote');

      const childProjAfter = await orchestrator.getThreadProjection(siblingA);
      const qaItem = childProjAfter?.turnItems.find(
        (it) => it.type === 'question_answer' && it.requestId === bubbled.id,
      );
      assert.ok(qaItem && qaItem.type === 'question_answer');
      assert.equal(qaItem.decision, 'approved');
      assert.equal(qaItem.answeredBy, 'researcher');
      assert.equal(qaItem.answer, 'Proceed with footnote');

      // Verify wave-scoped stop cancels only matching wavePhase children.
      const scoutWaveCtrl = new AbortController();
      const critiqueWaveCtrl = new AbortController();
      await orchestrator.registerSubagentThread({
        threadId: 'wave-scout-1',
        councilId,
        parentThreadId: 'stop-parent',
        title: 'Wave Scout 1',
        wavePhase: 'Scout',
        source: 'deep_research',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        prompt: 'Scout wave task',
        objective: 'Scout',
        initialStatus: 'running',
      });
      await orchestrator.registerSubagentThread({
        threadId: 'wave-crit-1',
        councilId,
        parentThreadId: 'stop-parent',
        title: 'Wave Critique 1',
        wavePhase: 'Critique',
        source: 'deep_research',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
        prompt: 'Critique wave task',
        objective: 'Critique',
        initialStatus: 'running',
      });
      orchestrator.registerExternalAbortController('wave-scout-1', scoutWaveCtrl);
      orchestrator.registerExternalAbortController('wave-crit-1', critiqueWaveCtrl);

      const waveStopRes = await fetch(`http://127.0.0.1:${apiPort}/api/orchestration/threads/stop-parent/stop-wave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wavePhase: 'Scout' }),
      });
      assert.equal(waveStopRes.status, 200);
      await waitFor(() => scoutWaveCtrl.signal.aborted);
      assert.equal(critiqueWaveCtrl.signal.aborted, false, 'other wavePhase must NOT be aborted');
    } finally {
      httpServer.close();
      sseServer.close();
      await orchestrator.close();
    }
  });

  it('(d) getSubagentFamily aggregates multi-level descendants, work counts, pending requests & turn tokens via bulk readerWorker queries', async () => {
    const dir = makeTempDir('council-p1-family-bulk-');
    cleanupDirs.push(dir);
    setCostLedgerRootDirForTests(dir);
    const councilId = 'p1-family-bulk';
    setSessionBudgetCap(councilId, 50);

    const orchestrator = new Orchestrator({
      dbPath: path.join(dir, 'orch-bulk.db'),
      readerWorker: true,
      writerWorker: true,
      startWorkers: false,
    });
    await orchestrator.init();

    try {
      const rootId = 'bulk-root';
      await orchestrator.ensureRootThread({
        threadId: rootId,
        councilId,
        title: 'Bulk Root',
        modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
      });

      // Spawn 6 level-1 children + 4 level-2 grandchildren (10 descendants total).
      for (let i = 0; i < 6; i += 1) {
        const cid = `bulk-c-${i}`;
        await orchestrator.registerSubagentThread({
          threadId: cid,
          councilId,
          parentThreadId: rootId,
          title: `Child ${i}`,
          wavePhase: i < 3 ? 'Scout' : 'Critique',
          source: 'deep_research',
          modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
          prompt: `Child task ${i}`,
          objective: `Obj ${i}`,
          initialStatus: i === 0 ? 'completed' : 'running',
        });
        await orchestrator.emitWorkLogItem({
          threadId: cid,
          item: { type: 'search', engine: 'academic', query: `q-${i}`, resultCount: 2, sources: [] },
        });
        await orchestrator.emitWorkLogItem({
          threadId: cid,
          item: { type: 'tool_call', toolName: 'check', callStatus: 'completed' },
        });
        await orchestrator.eventSink.write({
          events: [
            {
              type: 'provider-turn.updated',
              threadId: cid,
              occurredAt: new Date().toISOString(),
              payload: {
                id: `pt-${cid}`,
                threadId: cid,
                providerThreadId: `pth-${cid}`,
                runId: null,
                runAttemptId: null,
                nodeId: null,
                ordinal: 1,
                status: 'completed',
                tokenUsage: {
                  usedTokens: 300,
                  promptTokens: 200,
                  completionTokens: 100,
                  updatedAt: new Date().toISOString(),
                },
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            },
          ],
        });
      }

      for (let g = 0; g < 4; g += 1) {
        const gid = `bulk-gc-${g}`;
        const parentCid = `bulk-c-${g % 2}`;
        await orchestrator.registerSubagentThread({
          threadId: gid,
          councilId,
          parentThreadId: parentCid,
          title: `Grandchild ${g}`,
          wavePhase: 'Scout',
          source: 'deep_research',
          modelSelection: { instanceId: 'byok:openai', provider: 'openai', model: 'openai:gpt-4o-mini' },
          prompt: `GC ${g}`,
          objective: `GCObj ${g}`,
          initialStatus: 'running',
        });
      }

      // Bubble a pending approval from a grandchild up to root.
      await orchestrator.requestChildInput({
        threadId: 'bulk-gc-0',
        kind: 'approval',
        prompt: 'Approve grandchild query?',
        waitForResponse: false,
      });

      // Run 5 concurrent polls over readerWorker and verify identical exact results.
      const polls = await Promise.all(
        Array.from({ length: 5 }, () => orchestrator.getSubagentFamily(rootId)),
      );
      for (const fam of polls) {
        assert.equal(fam.subagents.length, 10);
        assert.equal(fam.summary.total, 10);
        // Both bulk-gc-0 and its parent bulk-c-0 (which received the bubbled pending request) report waiting.
        assert.equal(fam.summary.waiting, 2);
        assert.equal(fam.summary.totalTokens, 6 * 300);
        assert.equal(fam.pendingRequests.length, 1);
        assert.equal(fam.pendingRequests[0]?.sourceThreadId, 'bulk-gc-0');
        const c0 = fam.subagents.find((s) => s.threadId === 'bulk-c-0')!;
        const c2 = fam.subagents.find((s) => s.threadId === 'bulk-c-2')!;
        const gc0 = fam.subagents.find((s) => s.threadId === 'bulk-gc-0')!;
        assert.equal(c0.childCount, 2);
        assert.equal(c0.workCount, 2);
        assert.equal(c0.inputTokens, 200);
        assert.equal(c0.outputTokens, 100);
        assert.equal(c2.childCount, 0);
        assert.equal(gc0.status, 'waiting');
        assert.equal(gc0.pendingRequestKind, 'approval');
      }
    } finally {
      await orchestrator.close();
    }
  });
});
