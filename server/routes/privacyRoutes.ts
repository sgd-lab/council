import express from 'express';
import { z } from 'zod';
import { getAirGapStatus } from '../airGapGuard';
import { clearPiiAuditEvents, listPiiAuditEvents, type PiiAuditAction } from '../chatsDb';
import {
  buildDataInventory,
  formatDataInventoryCsv,
  getProjectWipePreview,
  wipeProject,
} from '../dataInventory';
import { scanTextForPii, validateCustomPiiPattern } from '../engine/piiScanner';
import {
  CustomPiiPatternSchema,
  getPrivacySettings,
  PrivacySettingsPatchSchema,
  PrivacyValidationError,
  updatePrivacySettings,
} from '../privacySettings';

const AirGapPostSchema = z.object({
  enabled: z.boolean(),
  allowedLocalEndpoints: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
});

const PiiScanRequestSchema = z.object({
  text: z.string().max(200_000),
  mode: z.enum(['off', 'warn', 'redact', 'block']).optional(),
  customPatterns: z.array(CustomPiiPatternSchema).max(20).optional(),
});

const WipeProjectSchema = z.object({
  includeExclusiveLibraryDocs: z.boolean().optional(),
  confirmCouncilId: z.string().trim().min(1),
});

export function createPrivacyRouter(): express.Router {
  const router = express.Router();

  router.get('/api/system/air-gap', (_req, res) => {
    res.json(getAirGapStatus());
  });

  router.post('/api/system/air-gap', (req, res) => {
    const parsed = AirGapPostSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Body field "enabled" (boolean) is required.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const { airGapStatus } = updatePrivacySettings({
        airGapEnabled: parsed.data.enabled,
        ...(parsed.data.allowedLocalEndpoints !== undefined
          ? { allowedLocalEndpoints: parsed.data.allowedLocalEndpoints }
          : {}),
      });
      res.json(airGapStatus);
    } catch (err) {
      if (err instanceof PrivacyValidationError) {
        res.status(400).json({
          error: err.message,
          invalidEndpoints: err.invalidEndpoints,
          invalidPatterns: err.invalidPatterns,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update air-gap mode.',
      });
    }
  });

  router.get('/api/settings/privacy', (_req, res) => {
    res.json({
      ...getPrivacySettings(),
      airGapStatus: getAirGapStatus(),
    });
  });

  router.put('/api/settings/privacy', (req, res) => {
    const parsed = PrivacySettingsPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid privacy settings payload.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const result = updatePrivacySettings(parsed.data);
      res.json({
        ...result.settings,
        airGapStatus: result.airGapStatus,
      });
    } catch (err) {
      if (err instanceof PrivacyValidationError) {
        res.status(400).json({
          error: err.message,
          invalidEndpoints: err.invalidEndpoints,
          invalidPatterns: err.invalidPatterns,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update privacy settings.',
      });
    }
  });

  router.post('/api/privacy/scan', (req, res) => {
    const parsed = PiiScanRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid PII scan request payload.',
        issues: parsed.error.issues,
      });
      return;
    }
    if (parsed.data.customPatterns) {
      for (const pat of parsed.data.customPatterns) {
        const check = validateCustomPiiPattern(pat.pattern);
        if (!check.ok) {
          res.status(400).json({
            error: `Invalid custom pattern "${pat.id}": ${check.reason}`,
          });
          return;
        }
      }
    }
    const result = scanTextForPii(parsed.data.text, {
      mode: parsed.data.mode ?? 'redact',
      customPatterns: parsed.data.customPatterns,
    });
    res.json(result);
  });

  router.get('/api/privacy/audit', (req, res) => {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 100;
    const councilId =
      typeof req.query.councilId === 'string' && req.query.councilId.trim()
        ? req.query.councilId.trim()
        : undefined;
    const rawAction = typeof req.query.action === 'string' ? req.query.action.trim().toLowerCase() : '';
    const validActions = new Set(['warn', 'redact', 'block']);
    const action = validActions.has(rawAction) ? (rawAction as PiiAuditAction) : undefined;
    try {
      const events = listPiiAuditEvents({ limit, councilId, action });
      res.json({ events, total: events.length });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load PII audit log.',
      });
    }
  });

  router.delete('/api/privacy/audit', (req, res) => {
    const councilId =
      typeof req.query.councilId === 'string' && req.query.councilId.trim()
        ? req.query.councilId.trim()
        : undefined;
    try {
      const cleared = clearPiiAuditEvents(councilId);
      res.json({ ok: true, cleared });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to clear PII audit log.',
      });
    }
  });

  router.get('/api/system/data-inventory', (req, res) => {
    const format = String(req.query.format ?? 'json').trim().toLowerCase();
    try {
      const report = buildDataInventory();
      if (format === 'csv') {
        const csv = formatDataInventoryCsv(report);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="council-data-inventory.csv"');
        res.send(csv);
        return;
      }
      res.setHeader('Content-Disposition', 'inline; filename="council-data-inventory.json"');
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build data inventory.',
      });
    }
  });

  router.get('/api/councils/:id/wipe-preview', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    try {
      const preview = getProjectWipePreview(councilId);
      if (!preview.exists) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json(preview);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid project ID.',
      });
    }
  });

  router.post('/api/councils/:id/wipe', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const parsed = WipeProjectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Body field "confirmCouncilId" (matching the project ID) is required.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const preview = getProjectWipePreview(councilId);
      if (!preview.exists) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const report = wipeProject(councilId, parsed.data);
      res.json(report);
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode ?? 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to wipe project.',
      });
    }
  });

  return router;
}
