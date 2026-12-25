import express, { type Request, type Response } from 'express';
import path from 'node:path';
import {
  computeDraftAuditSummaryCounts,
  ExportDraftAuditQuerySchema,
  StartDraftAuditJsonRequestSchema,
  UpdateDraftAuditItemRequestSchema,
  type DraftAuditStreamEvent,
} from '../../src/council/draftAuditTypes';
import { getCouncilSession } from '../councilEngine';
import {
  deleteDraftAudit,
  getDraftAuditById,
  getDraftAuditDetail,
  listDraftAuditsBySession,
  updateDraftAuditItemDecision,
} from '../draftAuditDb';
import {
  exportAuditSheet,
  prepareDraftAudit,
  runOrResumeDraftAudit,
  type DraftAuditEngineDeps,
} from '../engine/draftAuditEngine';
import { isAbortError } from '../engine/featureRuntime';
import {
  cleanupUploadedFiles,
  createDiskUploadMiddleware,
  readMulterFileBuffer,
} from '../uploadTemp';

const MAX_DRAFT_FILE_BYTES = 25 * 1024 * 1024; // 25 MB streamed via uploadTemp.ts
const ALLOWED_DRAFT_EXTENSIONS = new Set(['.docx', '.pdf', '.md', '.markdown', '.txt']);

export interface DraftAuditRouterOptions {
  engineDeps?: DraftAuditEngineDeps;
}

function sanitizeDownloadFilename(raw: string): string {
  return (
    raw
      .replace(/["\\\r\n]/g, '')
      .replace(/[^a-zA-Z0-9._ -]+/g, '-')
      .trim()
      .slice(0, 120) || 'citation-audit'
  );
}

export function createDraftAuditRouter(options: DraftAuditRouterOptions = {}): express.Router {
  const router = express.Router();
  const diskUpload = createDiskUploadMiddleware({
    maxFileBytes: MAX_DRAFT_FILE_BYTES,
    maxFiles: 1,
  });

  // Track active streaming runs by auditId so Pause/Delete or duplicate clients coordinate cleanly
  const activeControllers = new Map<string, AbortController>();

  const runSingleUploadMiddleware = (req: Request, res: Response): Promise<void> =>
    new Promise((resolve, reject) => {
      diskUpload.single('file')(req, res, (err: unknown) => {
        if (err) reject(err);
        else resolve();
      });
    });

  // POST /api/draft-audit/start — upload manuscript (.docx/.pdf/.md/.txt) OR audit current Studio draft
  router.post('/start', async (req: Request, res: Response) => {
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    const isMultipart = contentType.includes('multipart/form-data');

    if (isMultipart) {
      let uploadedFile: Express.Multer.File | undefined;
      try {
        await runSingleUploadMiddleware(req, res);
        uploadedFile = req.file;
        if (!uploadedFile) {
          res.status(400).json({ error: 'No manuscript file uploaded (expected form field "file").' });
          return;
        }

        const ext = path.extname(uploadedFile.originalname || '').toLowerCase();
        if (!ALLOWED_DRAFT_EXTENSIONS.has(ext)) {
          res.status(400).json({
            error: `Unsupported file type "${ext || 'unknown'}". Upload a .docx, .pdf, .md, or .txt manuscript.`,
          });
          return;
        }

        const rawBody = (req.body ?? {}) as Record<string, unknown>;
        const sessionId = typeof rawBody.sessionId === 'string' ? rawBody.sessionId.trim() : '';
        if (!sessionId || sessionId.length > 160) {
          res.status(400).json({ error: 'Valid sessionId is required.' });
          return;
        }
        const runImmediately = rawBody.runImmediately === 'true' || rawBody.runImmediately === true;
        const offlineOnly = rawBody.offlineOnly === 'true' || rawBody.offlineOnly === true;

        const fileBuffer = await readMulterFileBuffer(uploadedFile);
        const prepared = await prepareDraftAudit({
          sessionId,
          filename: uploadedFile.originalname || `manuscript${ext}`,
          fileBuffer,
          mimeType: uploadedFile.mimetype,
        });

        if (runImmediately) {
          const detail = await runOrResumeDraftAudit(prepared.audit.id, {
            offlineOnly,
            deps: options.engineDeps,
          });
          res.status(201).json({ ok: true, ...detail });
          return;
        }

        res.status(201).json({
          ok: true,
          audit: prepared.audit,
          items: prepared.items,
          summary: computeDraftAuditSummaryCounts(prepared.items, prepared.audit),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to start draft audit from uploaded file.',
        });
      } finally {
        if (uploadedFile) {
          cleanupUploadedFiles([uploadedFile]);
        }
      }
      return;
    }

    // JSON mode: audit current Studio draft or raw markdown body
    const parsed = StartDraftAuditJsonRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid draft audit start request.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const session =
        options.engineDeps?.getSession?.(parsed.data.sessionId) ??
        getCouncilSession(parsed.data.sessionId) ??
        null;

      const text =
        parsed.data.markdown !== undefined
          ? parsed.data.markdown
          : session?.report.markdown ?? '';

      if (!text.trim()) {
        res.status(400).json({
          error:
            'Draft manuscript text is empty. Write or import a draft in Studio, or upload a .docx/.pdf/.md file.',
        });
        return;
      }

      const filename =
        parsed.data.filename ||
        `${(session?.title || 'studio-draft').replace(/[^a-zA-Z0-9._ -]+/g, '').trim() || 'studio-draft'}.md`;

      const prepared = await prepareDraftAudit({
        sessionId: parsed.data.sessionId,
        filename,
        text,
      });

      if (parsed.data.runImmediately) {
        const detail = await runOrResumeDraftAudit(prepared.audit.id, {
          offlineOnly: parsed.data.offlineOnly,
          modelId: parsed.data.modelId,
          deps: options.engineDeps,
        });
        res.status(201).json({ ok: true, ...detail });
        return;
      }

      res.status(201).json({
        ok: true,
        audit: prepared.audit,
        items: prepared.items,
        summary: computeDraftAuditSummaryCounts(prepared.items, prepared.audit),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to prepare draft audit.',
      });
    }
  });

  // GET /api/draft-audit/session/:sessionId — list audits for a Council session
  router.get('/session/:sessionId', (req: Request, res: Response) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }
    try {
      const audits = listDraftAuditsBySession(sessionId, 40);
      res.json({ ok: true, sessionId, audits });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list draft audits.',
      });
    }
  });

  // GET /api/draft-audit/:auditId/stream — SSE live progress stream + cooperative pause on disconnect
  router.get('/:auditId/stream', async (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    if (!auditId || auditId.length > 160) {
      res.status(400).json({ error: 'Invalid auditId parameter.' });
      return;
    }

    const existing = getDraftAuditById(auditId);
    if (!existing) {
      res.status(404).json({ error: `Draft audit "${auditId}" not found.` });
      return;
    }

    // Abort any stale stream controller for this auditId before starting a fresh stream
    const prevController = activeControllers.get(auditId);
    if (prevController && !prevController.signal.aborted) {
      prevController.abort(new Error('Superseded by new stream subscriber.'));
    }

    const controller = new AbortController();
    activeControllers.set(auditId, controller);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let clientClosed = false;

    const handleDisconnect = () => {
      if (res.writableEnded) return;
      clientClosed = true;
      if (!controller.signal.aborted) {
        controller.abort(new Error('Client disconnected from audit stream.'));
      }
    };

    const writeEvent = (event: DraftAuditStreamEvent) => {
      if (clientClosed || res.writableEnded || res.destroyed) return;
      try {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
        (res as Response & { flush?: () => void }).flush?.();
      } catch {
        handleDisconnect();
      }
    };

    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);
    res.on('error', handleDisconnect);

    const heartbeat = setInterval(() => {
      if (clientClosed || res.writableEnded || res.destroyed) return;
      try {
        res.write(': keep-alive\n\n');
      } catch {
        handleDisconnect();
      }
    }, 15_000);
    heartbeat.unref?.();

    const offlineOnly =
      req.query.offlineOnly === '1' || req.query.offlineOnly === 'true';
    const modelId =
      typeof req.query.modelId === 'string' && req.query.modelId.trim()
        ? req.query.modelId.trim()
        : undefined;

    try {
      await runOrResumeDraftAudit(auditId, {
        signal: controller.signal,
        offlineOnly,
        modelId,
        deps: options.engineDeps,
        onEvent: writeEvent,
      });
    } catch (err) {
      if (!clientClosed && !isAbortError(err) && !res.writableEnded && !res.destroyed) {
        writeEvent({
          type: 'error',
          auditId,
          message: err instanceof Error ? err.message : 'Draft audit stream failed.',
        });
      }
    } finally {
      clearInterval(heartbeat);
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
      res.off('error', handleDisconnect);
      if (activeControllers.get(auditId) === controller) {
        activeControllers.delete(auditId);
      }
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  // POST /api/draft-audit/:auditId/pause — cooperatively pause an active streaming audit
  router.post('/:auditId/pause', (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    const controller = activeControllers.get(auditId);
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error('Paused by user.'));
    }
    const detail = getDraftAuditDetail(auditId);
    if (!detail) {
      res.status(404).json({ error: `Draft audit "${auditId}" not found.` });
      return;
    }
    res.json({ ok: true, ...detail });
  });

  // POST /api/draft-audit/:auditId/resume — resume paused/interrupted audit from last SQLite checkpoint
  router.post('/:auditId/resume', async (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    if (!auditId || auditId.length > 160) {
      res.status(400).json({ error: 'Invalid auditId parameter.' });
      return;
    }
    const existing = getDraftAuditById(auditId);
    if (!existing) {
      res.status(404).json({ error: `Draft audit "${auditId}" not found.` });
      return;
    }

    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    const offlineOnly = rawBody.offlineOnly === true;
    const modelId =
      typeof rawBody.modelId === 'string' && rawBody.modelId.trim()
        ? rawBody.modelId.trim()
        : undefined;

    const prior = activeControllers.get(auditId);
    if (prior) {
      prior.abort(new Error('Replaced by a newer draft audit resume request.'));
    }
    const controller = new AbortController();
    activeControllers.set(auditId, controller);
    const handleDisconnect = () => {
      if (!res.writableEnded && !controller.signal.aborted) {
        controller.abort(new Error('Client disconnected during audit resume.'));
      }
    };
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);

    try {
      const detail = await runOrResumeDraftAudit(auditId, {
        signal: controller.signal,
        offlineOnly,
        modelId,
        deps: options.engineDeps,
      });
      if (res.writableEnded || res.destroyed) return;
      res.json({ ok: true, ...detail });
    } catch (err) {
      if (isAbortError(err) || res.writableEnded || res.destroyed) return;
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to resume draft audit.',
      });
    } finally {
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
      if (activeControllers.get(auditId) === controller) {
        activeControllers.delete(auditId);
      }
    }
  });

  // GET /api/draft-audit/:auditId/export?format=xlsx|csv|md — download Fact-Check Sheet
  router.get('/:auditId/export', (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    if (!auditId || auditId.length > 160) {
      res.status(400).json({ error: 'Invalid auditId parameter.' });
      return;
    }
    const parsedQuery = ExportDraftAuditQuerySchema.safeParse(req.query ?? {});
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'Invalid export format. Expected one of: xlsx, csv, md.',
        issues: parsedQuery.error.issues,
      });
      return;
    }

    try {
      const exported = exportAuditSheet(auditId, parsedQuery.data.format);
      const safeFilename = sanitizeDownloadFilename(exported.filename);
      res.setHeader('Content-Type', exported.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(exported.content);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export audit sheet.';
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  // PATCH /api/draft-audit/item/:itemId — update user decision ('confirmed_issue'|'dismissed'|'fixed'|'pending') + note
  router.patch('/item/:itemId', (req: Request, res: Response) => {
    const itemId = String(req.params.itemId ?? '').trim();
    if (!itemId || itemId.length > 160) {
      res.status(400).json({ error: 'Invalid itemId parameter.' });
      return;
    }
    const parsed = UpdateDraftAuditItemRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid item update payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const updated = updateDraftAuditItemDecision(itemId, parsed.data);
      if (!updated) {
        res.status(404).json({ error: `Draft audit item "${itemId}" not found.` });
        return;
      }
      const detail = getDraftAuditDetail(updated.auditId);
      res.json({
        ok: true,
        item: updated,
        summary: detail?.summary,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update audit item decision.',
      });
    }
  });

  // GET /api/draft-audit/:auditId — load full audit record + items + summary counts
  router.get('/:auditId', (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    if (!auditId || auditId.length > 160) {
      res.status(400).json({ error: 'Invalid auditId parameter.' });
      return;
    }
    try {
      const detail = getDraftAuditDetail(auditId);
      if (!detail) {
        res.status(404).json({ error: `Draft audit "${auditId}" not found.` });
        return;
      }
      res.json({ ok: true, ...detail });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load draft audit.',
      });
    }
  });

  // DELETE /api/draft-audit/:auditId — abort if running and delete audit + items
  router.delete('/:auditId', (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    if (!auditId || auditId.length > 160) {
      res.status(400).json({ error: 'Invalid auditId parameter.' });
      return;
    }
    const controller = activeControllers.get(auditId);
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error('Audit deleted by user.'));
    }
    activeControllers.delete(auditId);

    const deleted = deleteDraftAudit(auditId);
    if (!deleted) {
      res.status(404).json({ error: `Draft audit "${auditId}" not found.` });
      return;
    }
    res.json({ ok: true, deleted: true, id: auditId });
  });

  return router;
}
