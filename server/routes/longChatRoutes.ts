import express from 'express';
import {
  createPinnedMemory,
  deletePinnedMemory,
  getAllChatMessagesForBranch,
  getArtifact,
  getBoardMessagesPage,
  getChatMessagesPage,
  getCompactionSummaryMessages,
  getRunCheckpoint,
  getSessionCompactionSettings,
  hasCouncilSessionInDb,
  listArtifacts,
  listBranches,
  listCompactionSummaries,
  listPinnedMemory,
  listRunCheckpoints,
  listRunCheckpointsWithSummary,
  listRunStepTraces,
  loadCouncilSessionFromDb,
  setActiveBranch,
  updatePinnedMemory,
  updateSessionCompactionSettings,
  type PinnedMemoryKind,
  type RunCheckpointKind,
  type RunCheckpointStatus,
} from '../chatsDb';
import {
  cancelCouncilRun,
  getCouncilSession,
  getSessionStreamSeq,
  isCouncilRunActive,
  replayCouncilRun,
  RERUNNABLE_PIPELINE_STAGES,
  rerunCouncilRunFromStage,
  resumeInterruptedRun,
  runSessionStormRoundtable,
  withSessionLock,
  type RerunnableStage,
} from '../councilEngine';
import { buildReplayFromTraces } from '../engine/runObserver';
import { getWorkspacesRoot } from '../workspaceStore';
import { migrateSingleLegacyWorkspace } from '../legacySessionMigrator';
import { runSessionCompaction } from '../engine/compactionEngine';
import { executeReadArtifactTool, hybridRecallChatContext, type RecallScope } from '../engine/chatRecall';
import { computeContextBudget, estimateMessagesTokens, estimateTextTokens } from '../engine/tokenCounter';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';

const VALID_PINNED_KINDS = new Set<PinnedMemoryKind>([
  'goal',
  'constraint',
  'decision',
  'definition',
  'source',
  'todo',
  'pref',
  'question',
  'research_ledger',
]);

const VALID_CHECKPOINT_STATUSES = new Set<RunCheckpointStatus>([
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);

const VALID_CHECKPOINT_KINDS = new Set<RunCheckpointKind>([
  'full_deep_research',
  'targeted_research_append',
  'chat_qa',
  'report_edit',
  'member_turn',
  'storm',
  'compaction',
]);

const VALID_RERUNNABLE_STAGES = new Set<RerunnableStage>([
  ...RERUNNABLE_PIPELINE_STAGES,
  'storm',
]);

function ensureCouncilExists(councilId: string): boolean {
  if (hasCouncilSessionInDb(councilId)) return true;
  const migrated = migrateSingleLegacyWorkspace(getWorkspacesRoot(), councilId);
  if (migrated.migrated && hasCouncilSessionInDb(migrated.councilId)) return true;
  return Boolean(getCouncilSession(councilId));
}

function parseOptionalInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

export function createLongChatRouter(): express.Router {
  const router = express.Router();

  // Paginated chat message window (does not conflict with POST /api/councils/:id/messages board post)
  router.get('/api/councils/:id/messages', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const limit = parseOptionalInt(req.query.limit) ?? 60;
    const beforeSeq = parseOptionalInt(req.query.beforeSeq);
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId.trim()
      ? req.query.branchId.trim()
      : undefined;
    const page = getChatMessagesPage(councilId, { limit, beforeSeq, branchId });
    res.json(page);
  });

  // Paginated board history
  router.get('/api/councils/:id/board', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const limit = parseOptionalInt(req.query.limit) ?? 100;
    const beforeSeq = parseOptionalInt(req.query.beforeSeq);
    const channel = typeof req.query.channel === 'string' && req.query.channel.trim()
      ? req.query.channel.trim()
      : undefined;
    const page = getBoardMessagesPage(councilId, { limit, beforeSeq, channel });
    res.json(page);
  });

  // List artifacts metadata
  router.get('/api/councils/:id/artifacts', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const limit = parseOptionalInt(req.query.limit) ?? 100;
    res.json({ artifacts: listArtifacts(councilId, limit) });
  });

  // Lazy artifact fetch (supports optional slice via offsetChars / limitChars or metadata-only)
  router.get('/api/councils/:id/artifacts/:artifactId', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const includeContent = req.query.includeContent !== 'false';
    const offsetChars = parseOptionalInt(req.query.offsetChars);
    const limitChars = parseOptionalInt(req.query.limitChars);
    const artifact = getArtifact(councilId, req.params.artifactId, {
      includeContent,
      offsetChars,
      limitChars,
    });
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found.' });
      return;
    }
    res.json({ artifact });
  });

  // Pinned memory CRUD
  router.get('/api/councils/:id/pinned-memory', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const activeOnly = req.query.activeOnly === 'true';
    const items = listPinnedMemory(councilId, { activeOnly });
    const totalTokens = items.filter((i) => i.active).reduce((sum, i) => sum + i.tokenEstimate, 0);
    res.json({ items, totalTokens });
  });

  router.post('/api/councils/:id/pinned-memory', async (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawKind = String(req.body?.kind ?? '').trim() as PinnedMemoryKind;
    if (!VALID_PINNED_KINDS.has(rawKind)) {
      res.status(400).json({
        error: `Invalid pinned memory kind "${rawKind}". Expected one of: ${Array.from(VALID_PINNED_KINDS).join(', ')}.`,
      });
      return;
    }
    const title = String(req.body?.title ?? '').trim();
    const content = String(req.body?.content ?? '').trim();
    if (!title || !content) {
      res.status(400).json({ error: 'title and content are required.' });
      return;
    }
    try {
      const item = await withSessionLock(councilId, () =>
        createPinnedMemory({
          councilId,
          kind: rawKind,
          title,
          content,
          priority: parseOptionalInt(req.body?.priority),
          pinnedBy: typeof req.body?.pinnedBy === 'string' && req.body.pinnedBy.trim() ? req.body.pinnedBy.trim() : 'user',
          sourceSeqStart: parseOptionalInt(req.body?.sourceSeqStart) ?? null,
          sourceSeqEnd: parseOptionalInt(req.body?.sourceSeqEnd) ?? null,
          sourceMessageId: typeof req.body?.sourceMessageId === 'string' ? req.body.sourceMessageId : null,
          active: req.body?.active !== undefined ? Boolean(req.body.active) : true,
        }),
      );
      res.setHeader('X-Council-Stream-Seq', String(getSessionStreamSeq(councilId)));
      res.status(201).json({ item, streamSeq: getSessionStreamSeq(councilId) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to create pinned memory item.',
      });
    }
  });

  router.patch('/api/councils/:id/pinned-memory/:itemId', async (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const patch: Parameters<typeof updatePinnedMemory>[2] = {};
    if (req.body?.kind !== undefined) {
      const rawKind = String(req.body.kind).trim() as PinnedMemoryKind;
      if (!VALID_PINNED_KINDS.has(rawKind)) {
        res.status(400).json({ error: `Invalid pinned memory kind "${rawKind}".` });
        return;
      }
      patch.kind = rawKind;
    }
    if (req.body?.title !== undefined) {
      const nextTitle = String(req.body.title).trim();
      if (!nextTitle) {
        res.status(400).json({ error: 'title cannot be empty.' });
        return;
      }
      patch.title = nextTitle;
    }
    if (req.body?.content !== undefined) {
      const nextContent = String(req.body.content).trim();
      if (!nextContent) {
        res.status(400).json({ error: 'content cannot be empty.' });
        return;
      }
      patch.content = nextContent;
    }
    if (req.body?.priority !== undefined) {
      const pr = parseOptionalInt(req.body.priority);
      if (pr !== undefined) patch.priority = pr;
    }
    if (req.body?.active !== undefined) {
      patch.active = Boolean(req.body.active);
    }

    try {
      const updated = await withSessionLock(councilId, () =>
        updatePinnedMemory(councilId, req.params.itemId, patch),
      );
      if (!updated) {
        res.status(404).json({ error: 'Pinned memory item not found.' });
        return;
      }
      res.setHeader('X-Council-Stream-Seq', String(getSessionStreamSeq(councilId)));
      res.json({ item: updated, streamSeq: getSessionStreamSeq(councilId) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to update pinned memory item.',
      });
    }
  });

  router.delete('/api/councils/:id/pinned-memory/:itemId', async (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const ok = await withSessionLock(councilId, () =>
        deletePinnedMemory(councilId, req.params.itemId),
      );
      if (!ok) {
        res.status(404).json({ error: 'Pinned memory item not found.' });
        return;
      }
      res.setHeader('X-Council-Stream-Seq', String(getSessionStreamSeq(councilId)));
      res.json({ ok: true, id: req.params.itemId, streamSeq: getSessionStreamSeq(councilId) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to delete pinned memory item.',
      });
    }
  });

  // Branch listing
  router.get('/api/councils/:id/branches', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const branches = listBranches(councilId);
    res.json({ branches });
  });

  // Branch switching
  router.post('/api/councils/:id/branches/:branchId/switch', async (req, res) => {
    const councilId = req.params.id;
    const branchId = req.params.branchId?.trim();
    if (!branchId) {
      res.status(400).json({ error: 'Branch ID is required.' });
      return;
    }
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const result = await withSessionLock(councilId, () => {
        const branches = listBranches(councilId);
        const target = branches.find((b) => b.branchId === branchId);
        if (!target) {
          return null;
        }
        setActiveBranch(councilId, branchId);
        const updatedSession = getCouncilSession(councilId);
        if (updatedSession) {
          updatedSession.activeBranchId = branchId;
        }
        const streamSeq = getSessionStreamSeq(councilId);
        return {
          ok: true,
          councilId,
          activeBranchId: branchId,
          branch: target,
          branches,
          session: updatedSession ?? loadCouncilSessionFromDb(councilId),
          streamSeq,
        };
      });
      if (!result) {
        res.status(404).json({ error: `Branch "${branchId}" not found.` });
        return;
      }
      res.setHeader('X-Council-Stream-Seq', String(result.streamSeq));
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to switch branch.',
      });
    }
  });

  // Compaction summaries & range expansion
  router.get('/api/councils/:id/compactions', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId.trim()
      ? req.query.branchId.trim()
      : undefined;
    const rawScope = typeof req.query.scope === 'string' ? req.query.scope.trim() : '';
    const scope = rawScope === 'chat' || rawScope === 'board' ? rawScope : undefined;
    const includeSuperseded = req.query.includeSuperseded === 'true';
    const summaries = listCompactionSummaries(councilId, { branchId, scope, includeSuperseded });
    res.json({ summaries });
  });

  router.get('/api/councils/:id/compactions/:summaryId/messages', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const expanded = getCompactionSummaryMessages(councilId, req.params.summaryId);
    if (!expanded) {
      res.status(404).json({ error: 'Compaction summary not found.' });
      return;
    }
    res.json(expanded);
  });

  // Run checkpoints
  router.get('/api/councils/:id/checkpoints', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const status = VALID_CHECKPOINT_STATUSES.has(rawStatus as RunCheckpointStatus)
      ? (rawStatus as RunCheckpointStatus)
      : undefined;
    const limit = parseOptionalInt(req.query.limit) ?? 50;
    const checkpoints = listRunCheckpoints(councilId, { status, limit });
    res.json({ checkpoints });
  });

  // Resume an interrupted/paused/failed deep-research or STORM run checkpoint (C-07, C-08, WS2)
  router.post('/api/councils/:id/runs/:runId/resume', async (req, res) => {
    const councilId = req.params.id;
    const runId = req.params.runId;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const existingCp = getRunCheckpoint(runId);
      if (existingCp && existingCp.councilId === councilId && existingCp.kind === 'storm') {
        const session = getCouncilSession(councilId);
        if (!session) {
          res.status(404).json({ error: 'Council session not found.' });
          return;
        }
        const focusPrompt =
          typeof existingCp.checkpoint?.focusPrompt === 'string' && existingCp.checkpoint.focusPrompt.trim()
            ? existingCp.checkpoint.focusPrompt.trim()
            : undefined;
        const savedCustomPersonas = Array.isArray(existingCp.checkpoint?.customPersonas)
          ? (existingCp.checkpoint.customPersonas as Parameters<typeof runSessionStormRoundtable>[2])
          : undefined;
        const result = await withSessionLock(councilId, () =>
          runSessionStormRoundtable(session, focusPrompt, savedCustomPersonas, undefined, { resumeRunId: runId }),
        );
        const streamSeq = getSessionStreamSeq(councilId);
        res.setHeader('X-Council-Stream-Seq', String(streamSeq));
        res.json({ ok: true, runId: result.runId, kind: 'storm', streamSeq, roundtable: result.roundtable, session: { ...result.session, streamSeq } });
        return;
      }

      const resumed = await withSessionLock(councilId, () => resumeInterruptedRun(councilId, runId));
      const streamSeq = getSessionStreamSeq(councilId);
      res.setHeader('X-Council-Stream-Seq', String(streamSeq));
      res.json({ ok: true, runId: resumed.runId, streamSeq, session: { ...resumed.session, streamSeq } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to resume run checkpoint.';
      const status = /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ ok: false, error: msg });
    }
  });

  // WS2: List all runs/checkpoints with aggregate tokens, cost, latency, retries & status
  router.get('/api/councils/:id/runs', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const status = VALID_CHECKPOINT_STATUSES.has(rawStatus as RunCheckpointStatus)
      ? (rawStatus as RunCheckpointStatus)
      : undefined;
    const rawKind = typeof req.query.kind === 'string' ? req.query.kind.trim() : '';
    const kind = VALID_CHECKPOINT_KINDS.has(rawKind as RunCheckpointKind)
      ? (rawKind as RunCheckpointKind)
      : undefined;
    const limit = parseOptionalInt(req.query.limit) ?? 50;
    const runs = listRunCheckpointsWithSummary(councilId, { status, kind, limit }).map((run) => ({
      ...run,
      isActive: isCouncilRunActive(councilId, run.runId),
      replayableStages:
        run.kind === 'storm' ? ['storm'] : [...RERUNNABLE_PIPELINE_STAGES, 'storm'],
    }));
    res.json({ runs });
  });

  // WS2: Ordered step-trace timeline + checkpoint snapshot + offline replay preview
  router.get('/api/councils/:id/runs/:runId/timeline', (req, res) => {
    const councilId = req.params.id;
    const runId = req.params.runId;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const checkpoint = getRunCheckpoint(runId);
    if (!checkpoint || checkpoint.councilId !== councilId) {
      res.status(404).json({ error: `Run "${runId}" not found for council "${councilId}".` });
      return;
    }
    const limit = parseOptionalInt(req.query.limit) ?? 500;
    const steps = listRunStepTraces(runId, { councilId, limit });
    const summary = steps.reduce(
      (acc, st) => {
        acc.stepCount += 1;
        acc.totalPromptTokens += st.promptTokens;
        acc.totalCompletionTokens += st.completionTokens;
        acc.totalCachedTokens += st.cachedTokens;
        acc.totalCostUsd += st.costUsd;
        acc.totalLatencyMs += st.latencyMs;
        acc.totalRetries += st.retries;
        if (st.status === 'error') acc.errorCount += 1;
        if (st.status === 'cached') acc.cacheHitCount += 1;
        return acc;
      },
      {
        stepCount: 0,
        totalPromptTokens: 0,
        totalCompletionTokens: 0,
        totalCachedTokens: 0,
        totalCostUsd: 0,
        totalLatencyMs: 0,
        totalRetries: 0,
        errorCount: 0,
        cacheHitCount: 0,
      },
    );
    const replayableStages =
      checkpoint.kind === 'storm' ? ['storm'] : [...RERUNNABLE_PIPELINE_STAGES, 'storm'];
    res.json({
      checkpoint,
      steps,
      summary,
      replayableStages,
      replayPreview: buildReplayFromTraces(runId),
      isActive: isCouncilRunActive(councilId, runId),
    });
  });

  // WS2: Cancel an active run cleanly
  router.post('/api/councils/:id/runs/:runId/cancel', async (req, res) => {
    const councilId = req.params.id;
    const runId = req.params.runId;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const result = await withSessionLock(councilId, () => cancelCouncilRun(councilId, runId));
      const streamSeq = getSessionStreamSeq(councilId);
      res.setHeader('X-Council-Stream-Seq', String(streamSeq));
      res.json({ ...result, streamSeq, session: { ...result.session, streamSeq } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to cancel run.';
      const status = /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ ok: false, error: msg });
    }
  });

  // WS2: Replay a run with same prompt/mode/config under a fresh runId
  router.post('/api/councils/:id/runs/:runId/replay', async (req, res) => {
    const councilId = req.params.id;
    const runId = req.params.runId;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const replayed = await withSessionLock(councilId, () => replayCouncilRun(councilId, runId));
      const streamSeq = getSessionStreamSeq(councilId);
      res.setHeader('X-Council-Stream-Seq', String(streamSeq));
      res.json({
        ok: true,
        runId: replayed.runId,
        replayedFromRunId: replayed.replayedFromRunId,
        kind: replayed.kind,
        streamSeq,
        session: { ...replayed.session, streamSeq },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to replay run.';
      const status = /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ ok: false, error: msg });
    }
  });

  // WS2: Fork checkpoint keeping stages strictly prior to `stage` and re-execute downstream
  router.post('/api/councils/:id/runs/:runId/rerun-from', async (req, res) => {
    const councilId = req.params.id;
    const runId = req.params.runId;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawStage = String(req.body?.stage ?? '').trim() as RerunnableStage;
    if (!VALID_RERUNNABLE_STAGES.has(rawStage)) {
      res.status(400).json({
        ok: false,
        error: `Invalid stage "${rawStage}". Expected one of: ${Array.from(VALID_RERUNNABLE_STAGES).join(', ')}.`,
      });
      return;
    }
    try {
      const rerun = await withSessionLock(councilId, () =>
        rerunCouncilRunFromStage(councilId, runId, rawStage),
      );
      const streamSeq = getSessionStreamSeq(councilId);
      res.setHeader('X-Council-Stream-Seq', String(streamSeq));
      res.json({
        ok: true,
        runId: rerun.runId,
        rerunFromRunId: rerun.rerunFromRunId,
        stage: rerun.stage,
        kind: rerun.kind,
        streamSeq,
        session: { ...rerun.session, streamSeq },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to re-run from stage.';
      const status = /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ ok: false, error: msg });
    }
  });

  // Manual 4-layer compaction trigger
  router.post('/api/councils/:id/compact', async (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const dbSession = getCouncilSession(councilId) ?? loadCouncilSessionFromDb(councilId);
    const activeModel =
      typeof req.body?.model === 'string' && req.body.model.trim()
        ? req.body.model.trim()
        : dbSession?.defaultModel || 'gemini-4-hydrogen';
    const branchId =
      typeof req.body?.branchId === 'string' && req.body.branchId.trim()
        ? req.body.branchId.trim()
        : dbSession?.activeBranchId || 'main';
    const rawScope = typeof req.body?.scope === 'string' ? req.body.scope.trim() : 'chat';
    const scope: 'chat' | 'board' = rawScope === 'board' ? 'board' : 'chat';
    const targetRatio =
      typeof req.body?.targetRatio === 'number' && Number.isFinite(req.body.targetRatio)
        ? req.body.targetRatio
        : undefined;
    const minVerbatimTailTurns = parseOptionalInt(req.body?.minVerbatimTailTurns);
    const summarizerModel =
      typeof req.body?.summarizerModel === 'string' && req.body.summarizerModel.trim()
        ? req.body.summarizerModel.trim()
        : undefined;
    const force = req.body?.force !== false;

    try {
      const result = await withSessionLock(councilId, () =>
        runSessionCompaction({
          councilId,
          branchId,
          scope,
          activeModel,
          summarizerModel,
          targetRatio,
          minVerbatimTailTurns,
          force,
        }),
      );
      const streamSeq = getSessionStreamSeq(councilId);
      res.setHeader('X-Council-Stream-Seq', String(streamSeq));
      res.json({ ok: result.status !== 'failed', streamSeq, ...result });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Compaction failed unexpectedly.',
      });
    }
  });

  // Live 4-layer context budget breakdown for the UI Context Meter
  router.get('/api/councils/:id/context-budget', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const dbSession = getCouncilSession(councilId) ?? loadCouncilSessionFromDb(councilId);
    const model =
      typeof req.query.model === 'string' && req.query.model.trim()
        ? req.query.model.trim()
        : dbSession?.defaultModel || 'gemini-4-hydrogen';
    const branchId =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? req.query.branchId.trim()
        : dbSession?.activeBranchId || 'main';
    const requestedMaxOutputTokens = parseOptionalInt(req.query.requestedMaxOutputTokens);
    const provider = getProviderFromModelId(model);
    const settings = getSessionCompactionSettings(councilId);
    const pinned = listPinnedMemory(councilId, { activeOnly: true });
    const summaries = listCompactionSummaries(councilId, { branchId, scope: 'chat', includeSuperseded: false });
    const maxCompactedSeq = summaries.reduce((mx, s) => Math.max(mx, s.endSeq), 0);
    const uncompacted = getAllChatMessagesForBranch(councilId, branchId).filter(
      (m) => (m.seq ?? 0) > maxCompactedSeq,
    );
    const systemTokens = estimateTextTokens(dbSession?.researchBrief || '', provider) + 250;
    const pinnedTokens = pinned.reduce((sum, p) => sum + p.tokenEstimate, 0);
    const summaryTokens = summaries.reduce((sum, s) => sum + s.tokenEstimate, 0);
    const recentTokens = uncompacted.reduce(
      (sum, m) =>
        sum +
        estimateMessagesTokens(
          [{ role: m.role === 'user' ? 'user' : 'assistant', content: m.text || m.partialText || '' }],
          provider,
        ),
      0,
    );
    const budget = computeContextBudget({
      model,
      requestedMaxOutputTokens,
      tokenBudgetRatio: settings.tokenBudgetRatio,
      systemTokens,
      pinnedTokens,
      summaryTokens,
      recentTokens,
    });
    res.json({
      budget,
      counts: {
        pinnedItems: pinned.length,
        summaryBlocks: summaries.length,
        uncompactedTurns: uncompacted.length,
        compactedThroughSeq: maxCompactedSeq,
      },
      summarizerModel: settings.summarizerModel,
      lastCompactedAt: settings.lastCompactedAt,
    });
  });

  // Update persisted compaction trigger threshold (tokenBudgetRatio) / optional summarizerModel
  router.patch('/api/councils/:id/context-budget', async (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const patch: { tokenBudgetRatio?: number; summarizerModel?: string | null } = {};
    if (req.body?.tokenBudgetRatio !== undefined) {
      const ratio = Number(req.body.tokenBudgetRatio);
      if (!Number.isFinite(ratio) || ratio < 0.45 || ratio > 0.9) {
        res.status(400).json({ error: 'tokenBudgetRatio must be a number between 0.45 and 0.90.' });
        return;
      }
      patch.tokenBudgetRatio = ratio;
    }
    if (req.body?.summarizerModel !== undefined) {
      patch.summarizerModel =
        typeof req.body.summarizerModel === 'string' && req.body.summarizerModel.trim()
          ? req.body.summarizerModel.trim()
          : null;
    }
    try {
      await withSessionLock(councilId, () => updateSessionCompactionSettings(councilId, patch));
      const settings = getSessionCompactionSettings(councilId);
      const streamSeq = getSessionStreamSeq(councilId);
      res.setHeader('X-Council-Stream-Seq', String(streamSeq));
      res.json({
        ok: true,
        tokenBudgetRatio: settings.tokenBudgetRatio,
        summarizerModel: settings.summarizerModel,
        streamSeq,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to update context budget settings.',
      });
    }
  });

  // Hybrid retrieval recall endpoint for inspection / testing
  router.get('/api/councils/:id/recall', async (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const artifactId =
      typeof req.query.artifactId === 'string' && req.query.artifactId.trim()
        ? req.query.artifactId.trim()
        : undefined;
    if (artifactId) {
      try {
        const result = executeReadArtifactTool(councilId, {
          artifactId,
          offsetChars: parseOptionalInt(req.query.offsetChars) ?? 0,
          limitChars: parseOptionalInt(req.query.limitChars) ?? 8_000,
        });
        res.status('error' in result ? 404 : 200).json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to read artifact.',
        });
      }
      return;
    }

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
      res.status(400).json({ error: 'Query parameter "q" (or "artifactId") is required.' });
      return;
    }
    const limit = parseOptionalInt(req.query.limit) ?? 6;
    const dbSession = loadCouncilSessionFromDb(councilId);
    const branchId =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? req.query.branchId.trim()
        : dbSession?.activeBranchId || 'main';
    const rawScope = typeof req.query.scope === 'string' ? req.query.scope.trim().toLowerCase() : 'all';
    const validScopes = new Set<RecallScope>(['all', 'chat', 'board', 'artifacts', 'summaries', 'ledger']);
    const scope: RecallScope = validScopes.has(rawScope as RecallScope) ? (rawScope as RecallScope) : 'all';

    try {
      const result = await hybridRecallChatContext({
        councilId,
        branchId,
        query: q,
        scope,
        topK: limit,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Recall query failed.',
      });
    }
  });

  return router;
}
