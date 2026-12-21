import express from 'express';
import { z } from 'zod';
import {
  getProtocolRunById,
  getResearchProtocolById,
  hasCouncilSessionInDb,
  listProtocolRuns,
  listResearchProtocols,
  loadCouncilSessionFromDb,
} from '../chatsDb';
import { getCouncilSession } from '../councilEngine';
import {
  captureResearchProtocol,
  computeProtocolRunDiff,
  executeProtocolRerun,
  importResearchProtocolFromYaml,
  serializeProtocolToYaml,
  summarizeDiscoveryRunsForCouncil,
  updateResearchProtocolVersion,
} from '../engine/researchProtocol';
import type { CouncilSession, ResearchProtocolRecord } from '../../src/council/types';

const DateWindowSchema = z.object({
  fromDate: z.string().trim().max(64).nullable().optional(),
  toDate: z.string().trim().max(64).nullable().optional(),
  executedAt: z.string().trim().max(64).optional(),
});

const SettingsPatchSchema = z.object({
  researchMode: z.string().trim().min(1).max(32).optional(),
  thinkingLevel: z.string().trim().min(1).max(32).optional(),
  maxHops: z.number().int().min(0).max(5).optional(),
  compactionRatio: z.number().min(0.1).max(1).optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  blockTier4Sources: z.boolean().optional(),
  airGapEnabled: z.boolean().optional(),
  routingPreset: z.string().trim().min(1).max(32).optional(),
});

const CaptureProtocolSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  includeRedactedPrompts: z.boolean().optional(),
  captureBaselineRun: z.boolean().optional(),
  runId: z.string().trim().min(1).max(128).nullable().optional(),
  latencyMs: z.number().min(0).optional(),
  dateWindow: DateWindowSchema.optional(),
  searchStrings: z.array(z.string().trim().min(1).max(500)).max(200).optional(),
  databases: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  inclusionCriteria: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  exclusionCriteria: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  settings: SettingsPatchSchema.optional(),
});

const UpdateProtocolSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  searchStrings: z.array(z.string().trim().min(1).max(500)).max(200).optional(),
  databases: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  dateWindow: DateWindowSchema.optional(),
  inclusionCriteria: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  exclusionCriteria: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  settings: SettingsPatchSchema.optional(),
  includeRedactedPrompts: z.boolean().optional(),
});

const RerunProtocolSchema = z.object({
  baselineRunId: z.string().trim().min(1).max(128).nullable().optional(),
  mode: z.enum(['deterministic', 'live']).optional(),
});

function resolveSession(id: string): CouncilSession | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  if (hasCouncilSessionInDb(cleanId)) {
    const dbSession = loadCouncilSessionFromDb(cleanId);
    if (dbSession) {
      const mem = getCouncilSession(cleanId);
      if (mem && (mem.report?.revision ?? 0) >= (dbSession.report?.revision ?? 0)) {
        return mem;
      }
      return dbSession;
    }
  }
  return getCouncilSession(cleanId) ?? null;
}

export function createProtocolRouter(options?: {
  sessionResolver?: (id: string) => CouncilSession | null;
  rerunExecutor?: (
    protocol: ResearchProtocolRecord,
    session: CouncilSession,
  ) => Promise<{ session: CouncilSession; runId?: string | null; latencyMs?: number }> | {
    session: CouncilSession;
    runId?: string | null;
    latencyMs?: number;
  };
}): express.Router {
  const router = express.Router();
  const getSession = options?.sessionResolver ?? resolveSession;

  router.get('/api/councils/:id/protocol', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const versions = hasCouncilSessionInDb(councilId) ? listResearchProtocols(councilId) : [];
      const latest = versions.length > 0 ? versions[0] : null;
      const format = String(req.query.format ?? '').trim().toLowerCase();
      if (format === 'yaml') {
        if (!latest) {
          res.status(404).json({ error: 'No research protocol captured yet for this council.' });
          return;
        }
        res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${councilId}-v${latest.version}.council.yaml"`,
        );
        res.send(serializeProtocolToYaml(latest));
        return;
      }

      const runs = hasCouncilSessionInDb(councilId) ? listProtocolRuns(councilId) : [];
      const discoveryRuns = summarizeDiscoveryRunsForCouncil(councilId);
      res.json({
        councilId,
        latest,
        versions,
        runs,
        discoveryRuns,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load research protocol.',
      });
    }
  });

  router.post('/api/councils/:id/protocol/capture', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(409).json({
        error: 'Council session is not persisted in chats.db; cannot capture protocol.',
      });
      return;
    }
    const parsed = CaptureProtocolSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid protocol capture payload.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const captured = captureResearchProtocol(session, {
        ...parsed.data,
        dateWindow: parsed.data.dateWindow
          ? {
              fromDate: parsed.data.dateWindow.fromDate,
              toDate: parsed.data.dateWindow.toDate,
              executedAt: parsed.data.dateWindow.executedAt,
            }
          : undefined,
      });
      res.status(201).json(captured);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to capture research protocol.',
      });
    }
  });

  router.put('/api/councils/:id/protocol', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(409).json({
        error: 'Council session is not persisted in chats.db; cannot update protocol.',
      });
      return;
    }
    const parsed = UpdateProtocolSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid protocol update payload.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const protocol = updateResearchProtocolVersion(session, parsed.data);
      res.json({ protocol });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update research protocol.',
      });
    }
  });

  router.post(
    '/api/councils/:id/protocol/import',
    express.text({ type: ['application/yaml', 'text/yaml', 'text/plain'], limit: '1mb' }),
    (req, res) => {
      const councilId = String(req.params.id ?? '').trim();
      const session = getSession(councilId);
      if (!session) {
        res.status(404).json({ error: 'Council session not found.' });
        return;
      }
      if (!hasCouncilSessionInDb(councilId)) {
        res.status(409).json({
          error: 'Council session is not persisted in chats.db; cannot import protocol.',
        });
        return;
      }
      const yamlText =
        typeof req.body === 'string'
          ? req.body
          : typeof req.body?.yaml === 'string'
            ? req.body.yaml
            : '';
      if (!yamlText.trim()) {
        res.status(400).json({ error: 'Missing .council.yaml content in request body.' });
        return;
      }
      try {
        const protocol = importResearchProtocolFromYaml(session, yamlText);
        res.status(201).json({ protocol });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to parse .council.yaml protocol.',
        });
      }
    },
  );

  router.post('/api/councils/:id/protocol/:protocolId/rerun', async (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const protocolId = String(req.params.protocolId ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(409).json({
        error: 'Council session is not persisted in chats.db; cannot re-run protocol.',
      });
      return;
    }
    const protocolRecord = getResearchProtocolById(councilId, protocolId);
    if (!protocolRecord) {
      res.status(404).json({ error: `Protocol "${protocolId}" not found for council.` });
      return;
    }
    const parsed = RerunProtocolSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid protocol re-run payload.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const result = await executeProtocolRerun({
        session,
        protocolRecord,
        baselineRunId: parsed.data.baselineRunId ?? undefined,
        mode: parsed.data.mode ?? 'deterministic',
        rerunExecutor: options?.rerunExecutor
          ? (proto) => options.rerunExecutor!(proto, session)
          : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to re-run research protocol.',
      });
    }
  });

  router.get('/api/councils/:id/protocol/runs/:runId/diff', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const runId = String(req.params.runId ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(404).json({ error: 'No persisted protocol runs found.' });
      return;
    }
    try {
      const allRuns = listProtocolRuns(councilId);
      const protocolRun =
        getProtocolRunById(councilId, runId) ??
        allRuns.find((r) => r.runId === runId) ??
        null;
      if (!protocolRun) {
        res.status(404).json({ error: `Protocol run "${runId}" not found.` });
        return;
      }

      const baselineParam =
        typeof req.query.baselineRunId === 'string' && req.query.baselineRunId.trim()
          ? req.query.baselineRunId.trim()
          : protocolRun.baselineRunId;

      const baselineRun = baselineParam
        ? allRuns.find((r) => r.id === baselineParam || r.runId === baselineParam) ?? null
        : allRuns.find((r) => r.id !== protocolRun.id && r.status === 'completed') ?? null;

      const diff =
        baselineParam && baselineRun && baselineParam !== protocolRun.baselineRunId
          ? computeProtocolRunDiff(baselineRun.snapshot, protocolRun.snapshot)
          : protocolRun.diff ??
            (baselineRun
              ? computeProtocolRunDiff(baselineRun.snapshot, protocolRun.snapshot)
              : null);

      res.json({
        protocolRun,
        baselineRun,
        diff,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute protocol run diff.',
      });
    }
  });

  return router;
}
