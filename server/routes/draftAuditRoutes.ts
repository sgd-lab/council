import express, { type Request, type Response } from 'express';
import path from 'node:path';
import {
  BindDraftAuditSourceDocRequestSchema,
  computeDraftAuditSourceSummary,
  computeDraftAuditSummaryCounts,
  DraftAuditPreflightRequestSchema,
  DraftAuditSourceStatusSchema,
  ExportDraftAuditQuerySchema,
  StartDraftAuditJsonRequestSchema,
  UpdateDraftAuditItemRequestSchema,
  type DraftAuditPreflightStreamEvent,
  type DraftAuditSourceStatus,
  type DraftAuditStreamEvent,
} from '../../src/council/draftAuditTypes';
import { getCouncilSession } from '../councilEngine';
import {
  deleteDraftAudit,
  getDraftAuditById,
  getDraftAuditDetail,
  listDraftAuditSources,
  listDraftAuditsBySession,
  updateDraftAuditItemDecision,
} from '../draftAuditDb';
import {
  exportAuditSheet,
  prepareDraftAudit,
  runOrResumeDraftAudit,
  type DraftAuditEngineDeps,
} from '../engine/draftAuditEngine';
import {
  bindLibraryDocToAuditSource,
  matchAndIngestDroppedPdfs,
  MAX_DROPPED_PDF_BYTES,
  recheckSingleDraftAuditSource,
  runDraftAuditSourcePreflight,
  skipAuditSourceAbstractOnly,
  type DraftAuditPreflightDeps,
} from '../engine/draftAuditPreflight';
import { isAbortError } from '../engine/featureRuntime';
import {
  cleanupUploadedFiles,
  createDiskUploadMiddleware,
  readMulterFileBuffer,
} from '../uploadTemp';

const MAX_DRAFT_FILE_BYTES = 25 * 1024 * 1024; // 25 MB streamed via uploadTemp.ts
const MAX_DROPPED_PDF_FILES = 100;
const ALLOWED_DRAFT_EXTENSIONS = new Set(['.docx', '.pdf', '.md', '.markdown', '.txt']);

export interface DraftAuditRouterOptions {
  engineDeps?: DraftAuditEngineDeps;
  preflightDeps?: DraftAuditPreflightDeps;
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
  const pdfDropUpload = createDiskUploadMiddleware({
    maxFileBytes: MAX_DROPPED_PDF_BYTES,
    maxFiles: MAX_DROPPED_PDF_FILES,
  });

  // Track active streaming runs by auditId so Pause/Delete or duplicate clients coordinate cleanly
  const activeControllers = new Map<string, AbortController>();
  const activePreflightControllers = new Map<string, AbortController>();

  const runSingleUploadMiddleware = (req: Request, res: Response): Promise<void> =>
    new Promise((resolve, reject) => {
      diskUpload.single('file')(req, res, (err: unknown) => {
        if (err) reject(err);
        else resolve();
      });
    });

  const runMultiPdfUploadMiddleware = (req: Request, res: Response): Promise<void> =>
    new Promise((resolve, reject) => {
      pdfDropUpload.array('files', MAX_DROPPED_PDF_FILES)(req, res, (err: unknown) => {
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
          sources: prepared.sources,
          sourceSummary: computeDraftAuditSourceSummary(prepared.sources),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to start draft audit from uploaded file.',
        });
      } finally {
        const fileToClean = uploadedFile ?? req.file;
        if (fileToClean) {
          await cleanupUploadedFiles([fileToClean]);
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
        sources: prepared.sources,
        sourceSummary: computeDraftAuditSourceSummary(prepared.sources),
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

  // ── Source Preflight Endpoints ("Drop a Draft, Get the Sources") ──────────

  // GET /api/draft-audit/:auditId/sources?status=... — list preflight source records & summary
  router.get('/:auditId/sources', (req: Request, res: Response) => {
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

    let statusFilter: DraftAuditSourceStatus | undefined;
    if (typeof req.query.status === 'string' && req.query.status.trim() && req.query.status !== 'all') {
      const parsedStatus = DraftAuditSourceStatusSchema.safeParse(req.query.status.trim());
      if (!parsedStatus.success) {
        res.status(400).json({ error: `Invalid source status filter "${req.query.status}".` });
        return;
      }
      statusFilter = parsedStatus.data;
    }

    try {
      const allSources = listDraftAuditSources(auditId);
      const summary = computeDraftAuditSourceSummary(allSources);
      const sources = statusFilter
        ? allSources.filter((s) => s.status === statusFilter)
        : allSources;
      res.json({ ok: true, auditId, sources, summary });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load draft audit sources.',
      });
    }
  });

  // GET /api/draft-audit/:auditId/preflight/stream — SSE stream for Source Preflight
  router.get('/:auditId/preflight/stream', async (req: Request, res: Response) => {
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

    const offlineOnly =
      req.query.offlineOnly === '1' || req.query.offlineOnly === 'true';
    const autoFetchOa =
      req.query.autoFetchOa !== '0' && req.query.autoFetchOa !== 'false';
    const forceRecheck =
      req.query.forceRecheck === '1' || req.query.forceRecheck === 'true';

    const prev = activePreflightControllers.get(auditId);
    if (prev && !prev.signal.aborted) {
      prev.abort(new Error('Superseded by new preflight stream connection.'));
    }
    const controller = new AbortController();
    activePreflightControllers.set(auditId, controller);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (ev: DraftAuditPreflightStreamEvent) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    };

    const handleDisconnect = () => {
      if (!res.writableEnded && !controller.signal.aborted) {
        controller.abort(new Error('Client disconnected from preflight SSE stream.'));
      }
    };
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);

    try {
      await runDraftAuditSourcePreflight(auditId, {
        offlineOnly,
        autoFetchOa,
        forceRecheck,
        signal: controller.signal,
        onEvent: sendEvent,
        deps: options.preflightDeps,
      });
    } catch (err) {
      if (!isAbortError(err) && !res.writableEnded && !res.destroyed) {
        sendEvent({
          type: 'preflight_error',
          auditId,
          message: err instanceof Error ? err.message : 'Source preflight failed.',
        });
      }
    } finally {
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
      if (activePreflightControllers.get(auditId) === controller) {
        activePreflightControllers.delete(auditId);
      }
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  // POST /api/draft-audit/:auditId/preflight — run/re-run Source Preflight synchronously
  router.post('/:auditId/preflight', async (req: Request, res: Response) => {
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

    const parsed = DraftAuditPreflightRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid preflight request payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    const prev = activePreflightControllers.get(auditId);
    if (prev && !prev.signal.aborted) {
      prev.abort(new Error('Superseded by new preflight request.'));
    }
    const controller = new AbortController();
    activePreflightControllers.set(auditId, controller);

    const handleDisconnect = () => {
      if (!res.writableEnded && !controller.signal.aborted) {
        controller.abort(new Error('Client disconnected during source preflight.'));
      }
    };
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);

    try {
      const result = await runDraftAuditSourcePreflight(auditId, {
        offlineOnly: parsed.data.offlineOnly,
        autoFetchOa: parsed.data.autoFetchOa,
        forceRecheck: parsed.data.forceRecheck,
        signal: controller.signal,
        deps: options.preflightDeps,
      });
      if (res.writableEnded || res.destroyed) return;
      res.json({ ok: true, auditId, ...result });
    } catch (err) {
      if (isAbortError(err) || res.writableEnded || res.destroyed) return;
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to run source preflight.',
      });
    } finally {
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
      if (activePreflightControllers.get(auditId) === controller) {
        activePreflightControllers.delete(auditId);
      }
    }
  });

  // POST /api/draft-audit/:auditId/preflight/pause — abort an in-flight preflight stream
  router.post('/:auditId/preflight/pause', (req: Request, res: Response) => {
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
    const controller = activePreflightControllers.get(auditId);
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error('Source preflight paused by user.'));
    }
    activePreflightControllers.delete(auditId);
    const sources = listDraftAuditSources(auditId);
    const summary = computeDraftAuditSourceSummary(sources);
    res.json({ ok: true, auditId, sources, summary });
  });

  // Shared handler for POST /:auditId/sources/drop and POST /:auditId/sources/match-pdfs
  const handlePdfDropMatch = async (req: Request, res: Response) => {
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

    let uploadedFiles: Express.Multer.File[] = [];
    try {
      await runMultiPdfUploadMiddleware(req, res);
      uploadedFiles = Array.isArray(req.files) ? req.files : [];
      if (uploadedFiles.length === 0) {
        res.status(400).json({
          error: 'No PDF files uploaded (expected multipart form field "files").',
        });
        return;
      }

      const rawBody = (req.body ?? {}) as Record<string, unknown>;
      const targetSourceId =
        typeof rawBody.targetSourceId === 'string' && rawBody.targetSourceId.trim().length > 0
          ? rawBody.targetSourceId.trim().slice(0, 160)
          : undefined;

      const droppedInputs = await Promise.all(
        uploadedFiles.map(async (f) => ({
          originalname: path.basename(f.originalname || 'paper.pdf'),
          mimetype: f.mimetype || 'application/pdf',
          buffer: await readMulterFileBuffer(f),
        })),
      );

      const batchResult = await matchAndIngestDroppedPdfs(auditId, droppedInputs, {
        targetSourceId,
        deps: options.preflightDeps,
      });
      const detail = getDraftAuditDetail(auditId);
      const sourceById = new Map(batchResult.sources.map((s) => [s.id, s]));

      const matched = batchResult.results
        .filter((r) => r.outcome === 'matched' && r.matchedSourceId && r.libraryDocId)
        .map((r) => ({
          filename: r.filename,
          sourceId: r.matchedSourceId!,
          refIndex: sourceById.get(r.matchedSourceId!)?.refIndex ?? 0,
          title: r.matchedTitle ?? r.filename,
          docId: r.libraryDocId!,
          confidence: r.matchScore,
          matchReason: r.matchMethod ?? 'folder_drop',
        }));

      const unmatched = batchResult.results
        .filter((r) => r.outcome === 'unmatched' || r.outcome === 'invalid_file' || r.outcome === 'error')
        .map((r) => ({
          filename: r.filename,
          extractedTitle: r.extractedTitle ?? undefined,
          extractedDoi: r.extractedDoi ?? undefined,
          reason: r.message,
        }));

      res.json({
        ...batchResult,
        matched,
        unmatched,
        audit: detail?.audit,
        summary: detail?.summary,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process dropped PDF files.',
      });
    } finally {
      const filesToClean =
        uploadedFiles.length > 0
          ? uploadedFiles
          : Array.isArray(req.files)
            ? (req.files as Express.Multer.File[])
            : [];
      if (filesToClean.length > 0) {
        await cleanupUploadedFiles(filesToClean);
      }
    }
  };

  // POST /api/draft-audit/:auditId/sources/drop — drop a folder or batch of PDFs to match missing references
  router.post('/:auditId/sources/drop', handlePdfDropMatch);

  // POST /api/draft-audit/:auditId/sources/match-pdfs — spec endpoint alias for folder/batch PDF auto-matching
  router.post('/:auditId/sources/match-pdfs', handlePdfDropMatch);

  // POST /api/draft-audit/:auditId/sources/:sourceId/bind-doc — manually bind an existing Library doc or mark abstract-only
  router.post('/:auditId/sources/:sourceId/bind-doc', (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    const sourceId = String(req.params.sourceId ?? '').trim();
    if (!auditId || auditId.length > 160 || !sourceId || sourceId.length > 160) {
      res.status(400).json({ error: 'Invalid auditId or sourceId parameter.' });
      return;
    }

    const parsed = BindDraftAuditSourceDocRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid bind-doc request payload. Provide { docId } or { action: "skip_abstract_only" }.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      if (parsed.data.action === 'skip_abstract_only') {
        const result = skipAuditSourceAbstractOnly(auditId, sourceId);
        res.json({
          ok: true,
          auditId,
          ...result,
          requeuedItemsCount: 0,
        });
        return;
      }

      const result = bindLibraryDocToAuditSource(
        auditId,
        sourceId,
        parsed.data.docId,
        options.preflightDeps,
      );
      const detail = getDraftAuditDetail(auditId);
      res.json({
        ok: true,
        auditId,
        ...result,
        audit: detail?.audit,
        auditSummary: detail?.summary,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update draft audit source.';
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  // POST /api/draft-audit/:auditId/sources/:sourceId/recheck — re-check one reference & retry OA fetch
  router.post('/:auditId/sources/:sourceId/recheck', async (req: Request, res: Response) => {
    const auditId = String(req.params.auditId ?? '').trim();
    const sourceId = String(req.params.sourceId ?? '').trim();
    if (!auditId || auditId.length > 160 || !sourceId || sourceId.length > 160) {
      res.status(400).json({ error: 'Invalid auditId or sourceId parameter.' });
      return;
    }
    const parsed = DraftAuditPreflightRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid recheck payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const result = await recheckSingleDraftAuditSource(auditId, sourceId, {
        offlineOnly: parsed.data.offlineOnly,
        autoFetchOa: parsed.data.autoFetchOa,
        deps: options.preflightDeps,
      });
      res.json({ ok: true, auditId, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to recheck draft audit source.';
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  });

  // GET /api/draft-audit/:auditId — load full audit record + items + summary counts + sources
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

  // DELETE /api/draft-audit/:auditId — abort if running and delete audit + items + sources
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

    const preflightController = activePreflightControllers.get(auditId);
    if (preflightController && !preflightController.signal.aborted) {
      preflightController.abort(new Error('Audit deleted by user.'));
    }
    activePreflightControllers.delete(auditId);

    const deleted = deleteDraftAudit(auditId);
    if (!deleted) {
      res.status(404).json({ error: `Draft audit "${auditId}" not found.` });
      return;
    }
    res.json({ ok: true, deleted: true, id: auditId });
  });

  return router;
}
