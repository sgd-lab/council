import fs from 'node:fs';
import path from 'node:path';
import express, { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { getWorkspacesRoot } from '../workspaceStore';
import { z } from 'zod';
import { getBackupRunById, listBackupRuns, listSyncTargets } from '../chatsDb';
import {
  createFullBackup,
  getBackupScheduleConfig,
  restoreFullBackup,
  updateBackupScheduleConfig,
  verifyFullBackup,
} from '../backupService';
import { exportProjectBundleZip, importCouncilPack, importProjectBundle } from '../projectBundle';
import type { CouncilPackBundle } from '../councilPack';
import { buildOverleafZipBundle } from '../sync/overleafGitBridge';
import { getCouncilSession } from '../councilEngine';
import { normalizeCslStyle } from '../../src/council/cslFormatter';
import {
  formatProtocolSummaryMarkdown,
  resolveLatestProtocolSafe,
  toProtocolManifestEntry,
} from '../engine/researchProtocol';

const CreateBackupSchema = z.object({
  passphrase: z.string().optional(),
  includeKeys: z.boolean().optional(),
  includeSensitiveAudio: z.boolean().optional(),
  targetDir: z.string().trim().min(1).optional(),
  archiveFilename: z.string().trim().min(1).optional(),
});

const VerifyBackupSchema = z.object({
  archivePath: z.string().trim().min(1).optional(),
  runId: z.string().trim().min(1).optional(),
  passphrase: z.string().optional(),
});

const RestoreBackupSchema = z.object({
  archivePath: z.string().trim().min(1).optional(),
  runId: z.string().trim().min(1).optional(),
  passphrase: z.string().optional(),
  restoreKeys: z.boolean().optional(),
});

const UpdateScheduleSchema = z.object({
  scheduleEnabled: z.boolean().optional(),
  intervalHours: z.number().int().min(1).max(168).optional(),
  retentionCount: z.number().int().min(1).max(100).optional(),
  targetDir: z.string().trim().min(1).optional(),
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
});

function parseBooleanQuery(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'off') return false;
    if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 'on') return true;
  }
  return fallback;
}

function isPathWithinDirectory(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }
  if (fs.existsSync(resolvedRoot) && fs.existsSync(resolvedCandidate)) {
    try {
      const realRoot = fs.realpathSync(resolvedRoot);
      const realCandidate = fs.realpathSync(resolvedCandidate);
      const realRel = path.relative(realRoot, realCandidate);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function resolveArchivePath(body: { archivePath?: string; runId?: string }): {
  archivePath: string;
  runId?: string;
} {
  if (body.runId) {
    const run = getBackupRunById(body.runId);
    if (!run) {
      throw new Error(`Backup run "${body.runId}" not found.`);
    }
    const validated = resolveArchivePath({ archivePath: run.archivePath });
    return { archivePath: validated.archivePath, runId: run.id };
  }
  if (body.archivePath) {
    const allowedRoots = Array.from(
      new Set([
        path.resolve(getBackupScheduleConfig().targetDir),
        path.resolve(getWorkspacesRoot(), '.backups'),
      ]),
    );
    const trimmed = body.archivePath.trim();
    const candidate = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(allowedRoots[0], trimmed);
    const allowedLexical = allowedRoots.some((root) => isPathWithinDirectory(root, candidate));
    if (!allowedLexical) {
      throw new Error('Archive path must reside within the configured backups directory.');
    }
    // Resolve symlinks on existing target (or nearest existing ancestor) so a symlink inside the backups directory cannot escape allowedRoots
    let realCandidate = candidate;
    try {
      let lstat: fs.Stats | null = null;
      try {
        lstat = fs.lstatSync(candidate);
      } catch {
        lstat = null;
      }
      if (lstat?.isSymbolicLink()) {
        // Reject dangling symlinks and resolve live symlinks via realpathSync so targets outside allowedRoots cannot escape
        realCandidate = fs.realpathSync(candidate);
      } else if (fs.existsSync(candidate)) {
        realCandidate = fs.realpathSync(candidate);
      } else {
        const parentDir = path.dirname(candidate);
        if (fs.existsSync(parentDir)) {
          realCandidate = path.join(fs.realpathSync(parentDir), path.basename(candidate));
        }
      }
    } catch {
      throw new Error('Archive path could not be resolved safely.');
    }
    const realAllowedRoots = allowedRoots.map((root) => {
      try {
        return fs.existsSync(root) ? fs.realpathSync(root) : root;
      } catch {
        return root;
      }
    });
    const allowedReal = realAllowedRoots.some((root) => isPathWithinDirectory(root, realCandidate));
    if (!allowedReal) {
      throw new Error('Archive path must reside within the configured backups directory.');
    }
    return { archivePath: realCandidate };
  }
  throw new Error('Either archivePath or runId is required.');
}

export function createBackupRouter(): Router {
  const router = Router();

  router.get('/api/backups', (_req: Request, res: Response) => {
    try {
      const runs = listBackupRuns({ limit: 100 });
      const schedule = getBackupScheduleConfig();
      const syncTargets = listSyncTargets();
      res.json({ ok: true, runs, schedule, syncTargets });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list backups.',
      });
    }
  });

  router.post('/api/backups/create', (req: Request, res: Response) => {
    const parsed = CreateBackupSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid backup request.', details: parsed.error.issues });
      return;
    }
    const { passphrase, includeKeys, includeSensitiveAudio, targetDir, archiveFilename } = parsed.data;
    if (includeKeys && (!passphrase || passphrase.length === 0)) {
      res.status(400).json({
        error: 'Including API keys (provider_keys.json) in a backup requires an encryption passphrase.',
      });
      return;
    }
    if (includeSensitiveAudio && (!passphrase || passphrase.length === 0)) {
      res.status(400).json({
        error: 'Including raw interview audio or off-record segments in a backup requires an encryption passphrase.',
      });
      return;
    }
    try {
      const result = createFullBackup({
        kind: 'manual',
        passphrase: passphrase || undefined,
        includeKeys: Boolean(includeKeys),
        includeSensitiveAudio: Boolean(includeSensitiveAudio),
        targetDir,
        archiveFilename,
      });
      res.status(201).json({
        ok: true,
        run: result.run,
        manifest: result.manifest,
        prunedPaths: result.prunedPaths,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to create full backup.',
      });
    }
  });

  router.post('/api/backups/verify', (req: Request, res: Response) => {
    const parsed = VerifyBackupSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid verify request.', details: parsed.error.issues });
      return;
    }
    try {
      const { archivePath, runId } = resolveArchivePath(parsed.data);
      const result = verifyFullBackup(archivePath, parsed.data.passphrase, runId);
      res.status(result.valid ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({
        valid: false,
        encrypted: false,
        archiveSha256: '',
        errors: [err instanceof Error ? err.message : 'Failed to verify backup.'],
        manifest: null,
      });
    }
  });

  router.post('/api/backups/restore', (req: Request, res: Response) => {
    const parsed = RestoreBackupSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid restore request.', details: parsed.error.issues });
      return;
    }
    try {
      const { archivePath } = resolveArchivePath(parsed.data);
      const receipt = restoreFullBackup(archivePath, {
        passphrase: parsed.data.passphrase,
        restoreKeys: Boolean(parsed.data.restoreKeys),
      });
      res.json(receipt);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to restore backup.',
      });
    }
  });

  router.put('/api/backups/schedule', (req: Request, res: Response) => {
    const parsed = UpdateScheduleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid schedule config.', details: parsed.error.issues });
      return;
    }
    try {
      const schedule = updateBackupScheduleConfig(parsed.data);
      res.json({ ok: true, schedule });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update backup schedule.',
      });
    }
  });

  router.get('/api/councils/:id/bundle/export', (req: Request, res: Response) => {
    try {
      const result = exportProjectBundleZip(req.params.id);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export project bundle.';
      const status = /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  });

  const handleBundleImport = (req: Request, res: Response) => {
    try {
      let bundleBuffer: Buffer | null = null;
      let newTitle: string | undefined;
      let conflictPolicy: 'new_id' | 'skip' = 'new_id';

      const uploadedFile = (req as Request & { file?: Express.Multer.File }).file;
      if (uploadedFile?.buffer) {
        bundleBuffer = uploadedFile.buffer;
        if (typeof req.body?.newTitle === 'string' && req.body.newTitle.trim()) {
          newTitle = req.body.newTitle.trim();
        }
        if (req.body?.conflictPolicy === 'skip') {
          conflictPolicy = 'skip';
        }
      } else if (Buffer.isBuffer(req.body) && req.body.length > 0) {
        bundleBuffer = req.body;
        if (typeof req.query.newTitle === 'string' && req.query.newTitle.trim()) {
          newTitle = req.query.newTitle.trim();
        }
        if (req.query.conflictPolicy === 'skip') {
          conflictPolicy = 'skip';
        }
      } else if (req.body && typeof req.body === 'object' && typeof (req.body as { bundleBase64?: unknown }).bundleBase64 === 'string') {
        const bodyObj = req.body as {
          bundleBase64: string;
          newTitle?: unknown;
          conflictPolicy?: unknown;
        };
        const MAX_BUNDLE_BASE64_CHARS = Math.ceil((128 * 1024 * 1024 * 4) / 3) + 16;
        if (bodyObj.bundleBase64.length > MAX_BUNDLE_BASE64_CHARS) {
          res.status(413).json({ error: 'Project bundle base64 payload exceeds maximum allowed size.' });
          return;
        }
        bundleBuffer = Buffer.from(bodyObj.bundleBase64, 'base64');
        if (typeof bodyObj.newTitle === 'string' && bodyObj.newTitle.trim()) {
          newTitle = bodyObj.newTitle.trim();
        }
        if (bodyObj.conflictPolicy === 'skip') {
          conflictPolicy = 'skip';
        }
      }

      if (!bundleBuffer || bundleBuffer.length === 0) {
        res.status(400).json({ error: 'No project bundle ZIP payload provided.' });
        return;
      }

      const result = importProjectBundle(bundleBuffer, { newTitle, conflictPolicy });
      res.status(result.skipped ? 200 : 201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to import project bundle.',
      });
    }
  };

  router.post('/api/councils/import/councilpack', (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const bundle = (body.bundle ?? body) as CouncilPackBundle;
      if (
        !bundle ||
        typeof bundle !== 'object' ||
        Array.isArray(bundle) ||
        !bundle.files ||
        typeof bundle.files !== 'object' ||
        Array.isArray(bundle.files)
      ) {
        res.status(400).json({ error: 'Invalid .councilpack.json payload: expected RO-Crate bundle with files.' });
        return;
      }
      const newTitle =
        typeof body.newTitle === 'string' && body.newTitle.trim() ? body.newTitle.trim() : undefined;
      const result = importCouncilPack(bundle, { newTitle });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to import CouncilPack bundle.',
      });
    }
  });

  router.post(
    '/api/councils/bundle/import',
    express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '100mb' }),
    (req: Request, res: Response, next) => {
      const ct = String(req.headers['content-type'] ?? '').toLowerCase();
      if (ct.includes('multipart/form-data')) {
        upload.single('file')(req, res, (err) => {
          if (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : 'File upload failed.' });
            return;
          }
          next();
        });
        return;
      }
      next();
    },
    handleBundleImport,
  );

  const handleOverleafZipExport = (req: Request, res: Response) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found.' });
        return;
      }
      const body = (req.body ?? {}) as {
        style?: unknown;
        includeReferences?: unknown;
        figures?: Array<{ filename: string; content: string; caption?: string }>;
      };
      const style = normalizeCslStyle(body.style ?? req.query.style, 'apa');
      const includeReferences = parseBooleanQuery(
        body.includeReferences ?? req.query.includeReferences,
        true,
      );
      const protocolRecord = resolveLatestProtocolSafe(session.id);
      const protocolEntry = protocolRecord ? toProtocolManifestEntry(protocolRecord) : null;
      const protocolMarkdown = protocolRecord ? formatProtocolSummaryMarkdown(protocolRecord) : null;

      const bundle = buildOverleafZipBundle({
        session,
        style,
        includeReferences,
        protocol: protocolEntry,
        protocolMarkdown,
        figures: Array.isArray(body.figures) ? body.figures : undefined,
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${bundle.filename}"`);
      res.send(bundle.buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build Overleaf LaTeX ZIP bundle.',
      });
    }
  };

  router.get('/api/councils/:id/export/overleaf-zip', handleOverleafZipExport);
  router.post('/api/councils/:id/export/overleaf-zip', handleOverleafZipExport);

  return router;
}
