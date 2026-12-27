import express from 'express';
import { z } from 'zod';
import { AirGapViolationError, isAirGapEnabled } from '../airGapGuard';
import {
  buildOrExpandCitationGraph,
  getCitationGraphForCouncil,
  snowballCouncilToPrisma,
} from '../citationGraphService';
import { getCouncilSession } from '../councilEngine';
import {
  exportDiscoveryReplayManifest,
  listDiscoveryRuns,
  replayDiscoveryRun,
} from '../discoveryAuditLog';
import {
  ackResearchAlertHit,
  checkResearchAlertNow,
  createResearchAlert,
  deleteResearchAlert,
  listResearchAlertsSnapshot,
  updateResearchAlert,
} from '../researchAlerts';

const BuildGraphSchema = z.object({
  councilId: z.string().trim().min(1).optional(),
  seedDois: z.array(z.string().trim().min(3)).max(30).optional(),
  seedOpenAlexIds: z.array(z.string().trim().min(3)).max(30).optional(),
  maxSeeds: z.number().int().min(1).max(20).optional(),
  maxHops: z.union([z.literal(1), z.literal(2)]).optional(),
  includeRelated: z.boolean().optional(),
  includeForward: z.boolean().optional(),
  offlineOnly: z.boolean().optional(),
});

const SnowballSchema = z.object({
  direction: z.enum(['backward', 'forward', 'both']).default('both'),
  seedKeys: z.array(z.string().trim().min(1)).max(40).optional(),
  paperKeys: z.array(z.string().trim().min(1)).max(50).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offlineOnly: z.boolean().optional(),
});

const CreateAlertSchema = z.object({
  councilId: z.string().trim().min(1).nullable().optional(),
  query: z.string().trim().min(2).max(240),
  providerScope: z.union([z.array(z.string()), z.string()]).optional(),
  intervalHours: z.number().min(0.5).max(168).optional(),
  enabled: z.boolean().optional(),
});

const UpdateAlertSchema = z.object({
  query: z.string().trim().min(2).max(240).optional(),
  providerScope: z.union([z.array(z.string()), z.string()]).optional(),
  intervalHours: z.number().min(0.5).max(168).optional(),
  enabled: z.boolean().optional(),
});

const AckHitSchema = z.object({
  seen: z.boolean().optional(),
  sendToPrisma: z.boolean().optional(),
  councilId: z.string().trim().min(1).optional(),
});

export interface CitationGraphRouterOptions {
  fetchImpl?: typeof fetch;
}

export function createCitationGraphRouter(options?: CitationGraphRouterOptions): express.Router {
  const router = express.Router();

  router.post('/api/citation-graph/build', async (req, res) => {
    const parsed = BuildGraphSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid citation graph build request.', issues: parsed.error.issues });
      return;
    }
    try {
      const result = await buildOrExpandCitationGraph({
        ...parsed.data,
        fetchImpl: options?.fetchImpl,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AirGapViolationError) {
        res.status(403).json({
          error: err.message,
          code: 'ERR_AIR_GAP_VIOLATION',
          airGapBlocked: true,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build citation graph.',
      });
    }
  });

  router.get('/api/citation-graph/:councilId', (req, res) => {
    const councilId = String(req.params.councilId ?? '').trim();
    if (!councilId) {
      res.status(400).json({ error: 'councilId is required.' });
      return;
    }
    try {
      const payload = getCitationGraphForCouncil(councilId);
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load citation graph.',
      });
    }
  });

  router.post('/api/citation-graph/:councilId/snowball', async (req, res) => {
    const councilId = String(req.params.councilId ?? '').trim();
    const session = getCouncilSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const parsed = SnowballSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid snowball request.', issues: parsed.error.issues });
      return;
    }
    try {
      const result = await snowballCouncilToPrisma({
        councilId,
        direction: parsed.data.direction,
        seedKeys: parsed.data.seedKeys,
        paperKeys: parsed.data.paperKeys,
        limit: parsed.data.limit,
        offlineOnly: parsed.data.offlineOnly ?? isAirGapEnabled(),
        fetchImpl: options?.fetchImpl,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AirGapViolationError) {
        res.status(403).json({
          error: err.message,
          code: 'ERR_AIR_GAP_VIOLATION',
          airGapBlocked: true,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Citation snowballing failed.',
      });
    }
  });

  router.get('/api/research-alerts', (req, res) => {
    const councilId =
      typeof req.query.councilId === 'string' && req.query.councilId.trim()
        ? req.query.councilId.trim()
        : undefined;
    try {
      res.json(listResearchAlertsSnapshot(councilId));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list research alerts.',
      });
    }
  });

  router.post('/api/research-alerts', (req, res) => {
    const parsed = CreateAlertSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid research alert payload.', issues: parsed.error.issues });
      return;
    }
    try {
      const alert = createResearchAlert(parsed.data);
      res.status(201).json({ alert, airGapEnabled: isAirGapEnabled() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to create research alert.',
      });
    }
  });

  router.patch('/api/research-alerts/:id', (req, res) => {
    const parsed = UpdateAlertSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid research alert update payload.', issues: parsed.error.issues });
      return;
    }
    try {
      const updated = updateResearchAlert(req.params.id, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'Research alert not found.' });
        return;
      }
      res.json({ alert: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update research alert.',
      });
    }
  });

  router.delete('/api/research-alerts/:id', (req, res) => {
    try {
      const deleted = deleteResearchAlert(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Research alert not found.' });
        return;
      }
      res.json({ ok: true, id: req.params.id });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete research alert.',
      });
    }
  });

  router.post('/api/research-alerts/:id/check', async (req, res) => {
    try {
      const result = await checkResearchAlertNow(req.params.id, {
        fetchImpl: options?.fetchImpl,
      });
      if (result.blockedByAirGap) {
        res.status(403).json({
          ...result,
          code: 'ERR_AIR_GAP_VIOLATION',
          airGapBlocked: true,
        });
        return;
      }
      res.json(result);
    } catch (err) {
      if (err instanceof AirGapViolationError) {
        res.status(403).json({
          error: err.message,
          code: 'ERR_AIR_GAP_VIOLATION',
          airGapBlocked: true,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Failed to check research alert.';
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  router.post('/api/research-alerts/hits/:hitId/ack', (req, res) => {
    const parsed = AckHitSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid hit acknowledgement payload.', issues: parsed.error.issues });
      return;
    }
    try {
      const result = ackResearchAlertHit(req.params.hitId, parsed.data);
      if (!result.hit) {
        res.status(404).json({ error: 'Research alert hit not found.' });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to acknowledge alert hit.',
      });
    }
  });

  router.get('/api/discovery-audit', (req, res) => {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 50;
    try {
      res.json({ runs: listDiscoveryRuns(limit) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list discovery audit runs.',
      });
    }
  });

  router.get('/api/discovery-audit/:runId/manifest', (req, res) => {
    const runId = String(req.params.runId ?? '').trim();
    if (!runId) {
      res.status(400).json({ error: 'runId is required.' });
      return;
    }
    try {
      res.json({ manifest: exportDiscoveryReplayManifest(runId) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export discovery replay manifest.';
      res.status(msg.toLowerCase().includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  router.post('/api/discovery-audit/:runId/replay', async (req, res) => {
    const runId = String(req.params.runId ?? '').trim();
    if (!runId) {
      res.status(400).json({ error: 'runId is required.' });
      return;
    }
    try {
      const manifest = exportDiscoveryReplayManifest(runId);
      const result = await replayDiscoveryRun(manifest, async (entry) => ({
        paperIds: entry.newlyDiscoveredPaperIds,
        rawHitCount: entry.rawHitCount,
      }));
      res.json({ result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to replay discovery audit run.';
      res.status(msg.toLowerCase().includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  return router;
}
