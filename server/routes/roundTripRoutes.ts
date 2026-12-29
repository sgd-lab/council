import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import {
  ResponseLetterRequestSchema,
  UpdateRoundTripItemRequestSchema,
} from '../../src/council/roundTripTypes';
import {
  getCouncilSession,
  persistAndBroadcastSession,
  updateReportMarkdown,
  withSessionLock,
} from '../councilEngine';
import {
  applyAcceptedEditsToMarkdown,
  generateResponseLetterDocxBuffer,
  generateResponseLetterMarkdown,
  importSupervisorDocx,
} from '../engine/roundTripTasks';
import {
  deleteRoundTripImport,
  getRoundTripImportById,
  listRoundTripImportsBySession,
  listRoundTripItemsByImport,
  markRoundTripItemsApplied,
  updateRoundTripItem,
} from '../roundTripDb';
import {
  cleanupUploadedFiles,
  createDiskUploadMiddleware,
  readMulterFileBuffer,
} from '../uploadTemp';

const MAX_DOCX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB

const ImportFieldsSchema = z.object({
  sessionId: z.string().trim().min(1, 'sessionId is required.').max(200),
  reviewerName: z.string().trim().max(200).optional(),
});

function sanitizeDownloadFilename(raw: string, ext: '.md' | '.docx'): string {
  const base = raw
    .replace(/[/\\?%*:|"<>]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  const safeBase = base || 'response-letter';
  return safeBase.endsWith(ext) ? safeBase : `${safeBase}${ext}`;
}

function sendZodError(res: Response, err: z.ZodError): void {
  const first = err.issues[0];
  res.status(400).json({
    error: first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid request payload.',
    issues: err.issues,
  });
}

export function createRoundTripRouter(): express.Router {
  const router = express.Router();

  const docxUpload = createDiskUploadMiddleware({
    maxFileBytes: MAX_DOCX_UPLOAD_BYTES,
    maxFiles: 1,
  });

  // 1. POST /api/roundtrip/import — Disk-streamed .docx upload & OOXML round-trip parse
  router.post(
    '/import',
    (req: Request, res: Response, next) => {
      docxUpload.single('file')(req, res, async (err) => {
        if (err) {
          if (req.file) {
            await cleanupUploadedFiles([req.file]);
          }
          const message = err instanceof Error ? err.message : 'File upload failed.';
          res.status(400).json({ error: message });
          return;
        }
        next();
      });
    },
    async (req: Request, res: Response) => {
      const uploadedFile = req.file;
      try {
        const parsedFields = ImportFieldsSchema.safeParse({
          sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : '',
          reviewerName:
            typeof req.body?.reviewerName === 'string' ? req.body.reviewerName : undefined,
        });
        if (!parsedFields.success) {
          sendZodError(res, parsedFields.error);
          return;
        }

        if (!uploadedFile) {
          res.status(400).json({ error: 'Please attach a Word (.docx) file in field "file".' });
          return;
        }

        const originalName = path.basename(uploadedFile.originalname || 'supervisor-review.docx');
        if (!originalName.toLowerCase().endsWith('.docx')) {
          res.status(400).json({ error: 'Supervisor Round Trip only supports .docx Word files.' });
          return;
        }

        const session = getCouncilSession(parsedFields.data.sessionId);
        if (!session) {
          res.status(404).json({ error: 'Council session not found.' });
          return;
        }
        const buffer = await readMulterFileBuffer(uploadedFile);

        const { importRecord, items } = importSupervisorDocx({
          sessionId: parsedFields.data.sessionId,
          filename: originalName,
          buffer,
          reviewerNameOverride: parsedFields.data.reviewerName,
          evidence: session.evidence ?? [],
        });

        res.status(201).json({
          ok: true,
          importRecord,
          items,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to parse supervisor Word document.';
        res.status(400).json({ error: message });
      } finally {
        await cleanupUploadedFiles(uploadedFile ? [uploadedFile] : undefined);
      }
    },
  );

  // 2. GET /api/roundtrip/:sessionId — List imports & items for a Council session
  router.get('/:sessionId', (req: Request, res: Response) => {
    const sessionId = String(req.params.sessionId || '').trim();
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required.' });
      return;
    }

    const requestedImportId =
      typeof req.query.importId === 'string' && req.query.importId.trim()
        ? req.query.importId.trim()
        : null;

    const imports = listRoundTripImportsBySession(sessionId);
    const activeImport = requestedImportId
      ? imports.find((imp) => imp.id === requestedImportId) ?? imports[0] ?? null
      : imports[0] ?? null;
    const items = activeImport ? listRoundTripItemsByImport(activeImport.id) : [];

    res.json({
      ok: true,
      sessionId,
      imports,
      activeImport,
      items,
    });
  });

  // 3. PATCH /api/roundtrip/item/:itemId — Update item decision, reply, or attached Vault evidence
  router.patch('/item/:itemId', (req: Request, res: Response) => {
    const itemId = String(req.params.itemId || '').trim();
    if (!itemId) {
      res.status(400).json({ error: 'itemId is required.' });
      return;
    }

    const parsed = UpdateRoundTripItemRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendZodError(res, parsed.error);
      return;
    }

    const updated = updateRoundTripItem(itemId, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Round-trip item not found.' });
      return;
    }

    res.json({
      ok: true,
      item: updated.item,
      summary: updated.summary,
    });
  });

  // 4. POST /api/roundtrip/:importId/apply-accepted — Apply accepted edits cleanly while preserving citation nodes
  router.post('/:importId/apply-accepted', async (req: Request, res: Response) => {
    const importId = String(req.params.importId || '').trim();
    if (!importId) {
      res.status(400).json({ error: 'importId is required.' });
      return;
    }

    const importRecord = getRoundTripImportById(importId);
    if (!importRecord) {
      res.status(404).json({ error: 'Round-trip import not found.' });
      return;
    }

    try {
      const items = listRoundTripItemsByImport(importId);
      const acceptedCount = items.filter((item) => item.status === 'accepted').length;
      if (acceptedCount === 0) {
        res.status(400).json({
          error: 'No items are currently marked Accepted. Accept at least one edit first.',
        });
        return;
      }

      const result = await withSessionLock(importRecord.sessionId, () => {
        const session = getCouncilSession(importRecord.sessionId);
        if (!session) {
          throw new Error('Target Council session not found.');
        }

        const currentMarkdown = session.report?.markdown ?? '';
        const applied = applyAcceptedEditsToMarkdown(currentMarkdown, items);

        if (applied.appliedItemIds.length > 0 && applied.markdown !== currentMarkdown) {
          const nextSession = updateReportMarkdown(session, applied.markdown);
          persistAndBroadcastSession(nextSession, true);
        }

        const persisted = markRoundTripItemsApplied(importId, applied.appliedItemIds);
        return {
          applied,
          items: persisted.items,
          summary: persisted.summary,
        };
      });

      const appliedCount = result.applied.appliedItemIds.length;
      const skippedCount = result.applied.outcomes.length - appliedCount;

      res.json({
        ok: true,
        importId,
        appliedCount,
        skippedCount,
        preservedCitationsRetained: result.applied.preservedCitationsRetained,
        outcomes: result.applied.outcomes,
        markdown: result.applied.markdown,
        items: result.items,
        summary: result.summary,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to apply accepted edits to manuscript.';
      res.status(message.includes('not found') ? 404 : 500).json({ error: message });
    }
  });

  // 5. POST /api/roundtrip/:importId/response-letter — Generate Point-by-Point Response Letter (.md or .docx)
  router.post('/:importId/response-letter', async (req: Request, res: Response) => {
    const importId = String(req.params.importId || '').trim();
    if (!importId) {
      res.status(400).json({ error: 'importId is required.' });
      return;
    }

    const importRecord = getRoundTripImportById(importId);
    if (!importRecord) {
      res.status(404).json({ error: 'Round-trip import not found.' });
      return;
    }

    const parsed = ResponseLetterRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendZodError(res, parsed.error);
      return;
    }

    const session = getCouncilSession(importRecord.sessionId);
    const items = listRoundTripItemsByImport(importId);
    const requestOptions = {
      ...parsed.data,
      manuscriptTitle:
        parsed.data.manuscriptTitle?.trim() ||
        session?.report?.title ||
        session?.title ||
        importRecord.filename.replace(/\.docx$/i, ''),
    };

    try {
      if (requestOptions.format === 'docx') {
        const docxOut = await generateResponseLetterDocxBuffer(
          importRecord,
          items,
          requestOptions,
        );
        const safeName = sanitizeDownloadFilename(docxOut.filename, '.docx');
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.send(docxOut.buffer);
        return;
      }

      const mdOut = generateResponseLetterMarkdown(importRecord, items, requestOptions);
      const safeName = sanitizeDownloadFilename(mdOut.filenameBase, '.md');
      if (req.query.download === '1') {
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.send(mdOut.markdown);
        return;
      }

      res.json({
        ok: true,
        importId,
        filename: safeName,
        markdown: mdOut.markdown,
        itemCount: mdOut.itemCount,
        generatedAt: mdOut.generatedAt,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to generate Response Letter.';
      res.status(500).json({ error: message });
    }
  });

  // 6. DELETE /api/roundtrip/:importId — Remove an obsolete import
  router.delete('/:importId', (req: Request, res: Response) => {
    const importId = String(req.params.importId || '').trim();
    if (!importId) {
      res.status(400).json({ error: 'importId is required.' });
      return;
    }
    const deleted = deleteRoundTripImport(importId);
    if (!deleted) {
      res.status(404).json({ error: 'Round-trip import not found.' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
