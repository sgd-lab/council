import express from 'express';
import {
  createPinnedMemory,
  deletePinnedMemory,
  getArtifact,
  getBoardMessagesPage,
  getChatMessagesPage,
  getCompactionSummaryMessages,
  hasCouncilSessionInDb,
  listArtifacts,
  listBranches,
  listCompactionSummaries,
  listPinnedMemory,
  listRunCheckpoints,
  updatePinnedMemory,
  type PinnedMemoryKind,
  type RunCheckpointStatus,
} from '../chatsDb';
import { getCouncilSession } from '../councilEngine';
import { getWorkspacesRoot } from '../workspaceStore';
import { migrateSingleLegacyWorkspace } from '../legacySessionMigrator';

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

  router.post('/api/councils/:id/pinned-memory', (req, res) => {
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
    const item = createPinnedMemory({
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
    });
    res.status(201).json({ item });
  });

  router.patch('/api/councils/:id/pinned-memory/:itemId', (req, res) => {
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

    const updated = updatePinnedMemory(councilId, req.params.itemId, patch);
    if (!updated) {
      res.status(404).json({ error: 'Pinned memory item not found.' });
      return;
    }
    res.json({ item: updated });
  });

  router.delete('/api/councils/:id/pinned-memory/:itemId', (req, res) => {
    const councilId = req.params.id;
    if (!ensureCouncilExists(councilId)) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const ok = deletePinnedMemory(councilId, req.params.itemId);
    if (!ok) {
      res.status(404).json({ error: 'Pinned memory item not found.' });
      return;
    }
    res.json({ ok: true, id: req.params.itemId });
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

  return router;
}
