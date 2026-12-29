import express from 'express';
import fs from 'node:fs';
import {
  cleanupUploadedFiles,
  createDiskUploadMiddleware,
  readMulterFileBuffer,
} from '../uploadTemp';
import {
  MAX_VAULT_BATCH_FILES,
  MAX_VAULT_FILE_BYTES,
} from '../../src/council/ragCore';
import {
  batchDeleteLibraryDocuments,
  createDocumentAnnotation,
  createLibraryCollection,
  deleteDocumentAnnotation,
  deleteLibraryCollection,
  deleteLibraryDocument,
  exportDocumentAnnotations,
  getLibraryDocumentDetail,
  getLibraryDocumentFile,
  hasLibraryDocument,
  listAllLibraryTags,
  listDocumentAnnotations,
  listLibraryCollections,
  listLibraryDocuments,
  listLibraryDocumentsPage,
  migrateAllLegacyVaultsOnStartup,
  setDocumentCouncilLink,
  updateDocumentAnnotation,
  updateLibraryCollection,
  updateLibraryDocumentMetadata,
} from '../libraryDb';
import {
  askLibraryQuestion,
  ingestLibraryDocument,
  searchLibraryChunks,
} from '../ragVault';
import {
  importFromZotero,
  importIdentifiersIntoLibrary,
  importReferencesIntoLibrary,
} from '../importers';

export function createLibraryRouter(): express.Router {
  const router = express.Router();

  const libraryUpload = createDiskUploadMiddleware({
    maxFileBytes: MAX_VAULT_FILE_BYTES,
    maxFiles: Math.max(MAX_VAULT_BATCH_FILES, 12),
  });

  // Run legacy vault migration at most once on router initialization (memoized in libraryDb)
  // rather than scanning the filesystem synchronously on every GET /api/library/documents request.
  migrateAllLegacyVaultsOnStartup();

  // ── Library Documents ───────────────────────────────────────────────────────

  const handleListLibraryDocuments = (req: express.Request, res: express.Response) => {
    try {
      const collectionId =
        typeof req.query.collectionId === 'string' && req.query.collectionId.trim()
          ? req.query.collectionId.trim()
          : undefined;
      const tag =
        typeof req.query.tag === 'string' && req.query.tag.trim()
          ? req.query.tag.trim()
          : undefined;
      const q =
        typeof req.query.q === 'string' && req.query.q.trim()
          ? req.query.q.trim()
          : typeof req.query.search === 'string' && req.query.search.trim()
            ? req.query.search.trim()
            : undefined;
      const councilId =
        typeof req.query.councilId === 'string' && req.query.councilId.trim()
          ? req.query.councilId.trim()
          : undefined;
      const kind =
        typeof req.query.kind === 'string' && req.query.kind.trim()
          ? req.query.kind.trim()
          : undefined;

      const hasPagination =
        req.query.limit !== undefined || req.query.offset !== undefined;

      const collections = listLibraryCollections();
      const tags = listAllLibraryTags();

      if (hasPagination) {
        const parsedLimit = Number(req.query.limit);
        const parsedOffset = Number(req.query.offset);
        const page = listLibraryDocumentsPage({
          limit: Number.isFinite(parsedLimit) ? parsedLimit : 50,
          offset: Number.isFinite(parsedOffset) ? parsedOffset : 0,
          collectionId,
          tag,
          search: q,
          councilId,
          kind,
        });
        res.json({
          documents: page.documents,
          collections,
          tags,
          total: page.total,
          limit: page.limit,
          offset: page.offset,
          hasMore: page.hasMore,
        });
        return;
      }

      const documents = listLibraryDocuments({ collectionId, tag, q, councilId, kind });
      res.json({ documents, collections, tags });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load Library documents.',
      });
    }
  };

  router.get('/api/library', handleListLibraryDocuments);
  router.get('/api/library/documents', handleListLibraryDocuments);

  router.get('/api/library/documents/:docId', (req, res) => {
    try {
      const detail = getLibraryDocumentDetail(req.params.docId);
      if (!detail) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      res.json(detail);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load document detail.',
      });
    }
  });

  router.get('/api/library/documents/:docId/file', (req, res) => {
    try {
      const fileInfo = getLibraryDocumentFile(req.params.docId);
      if (!fileInfo) {
        res.status(404).json({ error: 'Original file not available for this document.' });
        return;
      }
      const safeHeaderName = fileInfo.filename.replace(/["\\\r\n]/g, '_');
      const normalizedMime = (fileInfo.mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      const SAFE_INLINE_MIMES = new Set([
        'application/pdf',
        'text/plain',
        'image/png',
        'image/jpeg',
        'image/gif',
        'image/webp',
        'image/avif',
      ]);
      const allowInline =
        SAFE_INLINE_MIMES.has(normalizedMime) ||
        normalizedMime.startsWith('audio/') ||
        normalizedMime.startsWith('video/');
      res.setHeader('Content-Type', fileInfo.mimeType);
      res.setHeader(
        'Content-Disposition',
        `${allowInline ? 'inline' : 'attachment'}; filename="${safeHeaderName}"`,
      );
      if (!allowInline) {
        res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'none'; script-src 'none'");
      }
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (fileInfo.sizeBytes > 0) {
        res.setHeader('Content-Length', String(fileInfo.sizeBytes));
      }
      const stream = fs.createReadStream(fileInfo.filePath);
      res.on('close', () => {
        if (!res.writableEnded) {
          stream.destroy();
        }
      });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to stream library file.' });
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to serve document file.',
      });
    }
  });

  router.post('/api/library/upload', (req, res) => {
    libraryUpload.array('files', 12)(req, res, async (uploadErr) => {
      if (uploadErr) {
        await cleanupUploadedFiles(req.files as Express.Multer.File[] | undefined);
        const status =
          (uploadErr as { code?: string })?.code === 'LIMIT_FILE_SIZE'
            ? 413
            : 400;
        res.status(status).json({
          error:
            (uploadErr as { code?: string })?.code === 'LIMIT_FILE_SIZE'
              ? 'File exceeds the 25 MB upload limit.'
              : uploadErr instanceof Error
                ? uploadErr.message
                : 'File upload rejected.',
        });
        return;
      }

      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Attach at least one document to upload.' });
        return;
      }

      const councilId =
        typeof req.body?.councilId === 'string' && req.body.councilId.trim()
          ? req.body.councilId.trim()
          : undefined;
      const collectionId =
        typeof req.body?.collectionId === 'string' && req.body.collectionId.trim()
          ? req.body.collectionId.trim()
          : undefined;

      const documents = [];
      const errors: Array<{ filename: string; error: string }> = [];

      try {
        const concurrency = 3;
        for (let i = 0; i < files.length; i += concurrency) {
          const batch = files.slice(i, i + concurrency);
          const settled = await Promise.all(
            batch.map(async (f) => {
              try {
                const buffer = await readMulterFileBuffer(f);
                const doc = await ingestLibraryDocument(
                  {
                    originalname: f.originalname,
                    mimetype: f.mimetype,
                    size: f.size,
                    buffer,
                  },
                  {
                    councilId,
                    collectionIds: collectionId ? [collectionId] : undefined,
                  },
                );
                return { ok: true as const, doc };
              } catch (err) {
                return {
                  ok: false as const,
                  filename: f.originalname,
                  error: err instanceof Error ? err.message : 'Document parsing/indexing failed.',
                };
              }
            }),
          );
          for (const item of settled) {
            if (item.ok) documents.push(item.doc);
            else errors.push({ filename: item.filename, error: item.error });
          }
        }
      } finally {
        await cleanupUploadedFiles(files);
      }

      if (documents.length === 0 && errors.length > 0) {
        res.status(400).json({ error: errors[0].error, documents, errors });
        return;
      }
      res.status(201).json({ documents, errors });
    });
  });

  router.patch('/api/library/documents/:docId', (req, res) => {
    try {
      const body = req.body ?? {};
      const patch: {
        title?: string;
        tags?: string[];
        collectionIds?: string[];
        authors?: string[];
        year?: number | null;
        venue?: string | null;
        doi?: string | null;
      } = {};
      if (typeof body.title === 'string') patch.title = body.title;
      if (Array.isArray(body.tags)) patch.tags = body.tags.map(String);
      if (Array.isArray(body.collectionIds)) patch.collectionIds = body.collectionIds.map(String);
      if (Array.isArray(body.authors)) patch.authors = body.authors.map(String);
      if (body.year === null || typeof body.year === 'number') patch.year = body.year;
      if (body.venue === null || typeof body.venue === 'string') patch.venue = body.venue;
      if (body.doi === null || typeof body.doi === 'string') patch.doi = body.doi;

      const updated = updateLibraryDocumentMetadata(req.params.docId, patch);
      if (!updated) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      res.json({ document: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update document metadata.',
      });
    }
  });

  router.delete('/api/library/documents/:docId', async (req, res) => {
    try {
      const deleted = deleteLibraryDocument(req.params.docId);
      if (!deleted) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      try {
        const { removeLibraryDocumentShingles } = await import('../engine/quoteGuardIndex');
        removeLibraryDocumentShingles(req.params.docId);
      } catch (shingleErr) {
        console.warn('[libraryRoutes] Failed to remove quoteGuard shingles for deleted document:', req.params.docId, shingleErr);
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete document.',
      });
    }
  });

  router.post('/api/library/documents/batch-delete', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : [];
      if (ids.length === 0) {
        res.status(400).json({ error: 'Provide at least one document id to delete.' });
        return;
      }
      const existingIds = Array.from(new Set(ids.filter(Boolean))).filter((id) => hasLibraryDocument(id));
      const deleted = batchDeleteLibraryDocuments(ids);
      if (deleted > 0 && existingIds.length > 0) {
        try {
          const { removeLibraryDocumentShingles } = await import('../engine/quoteGuardIndex');
          for (const id of existingIds) {
            removeLibraryDocumentShingles(id);
          }
        } catch (shingleErr) {
          console.warn('[libraryRoutes] Failed to remove quoteGuard shingles during batch delete:', shingleErr);
        }
      }
      res.json({ ok: true, deleted });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Batch delete failed.',
      });
    }
  });

  router.post('/api/library/documents/:docId/link', (req, res) => {
    try {
      const councilId = String(req.body?.councilId ?? '').trim();
      const linked = Boolean(req.body?.linked);
      if (!councilId) {
        res.status(400).json({ error: 'councilId is required.' });
        return;
      }
      const updated = setDocumentCouncilLink(req.params.docId, councilId, linked);
      if (!updated) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      res.json({ document: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update council link.',
      });
    }
  });

  router.get('/api/library/documents/:docId/annotations', (req, res) => {
    try {
      const docId = req.params.docId;
      if (!hasLibraryDocument(docId)) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      const annotations = listDocumentAnnotations(docId);
      res.json({ annotations });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list annotations.',
      });
    }
  });

  router.get('/api/library/documents/:docId/annotations/export', (req, res) => {
    try {
      const docId = req.params.docId;
      const rawFmt = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'markdown';
      const format = rawFmt === 'zotero' ? 'zotero' : rawFmt === 'json' ? 'json' : 'markdown';
      const exported = exportDocumentAnnotations(docId, format);
      if (!exported) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      const safeName = exported.filename.replace(/["\\\r\n]/g, '_');
      res.setHeader('Content-Type', exported.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.status(200).send(exported.content);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to export annotations.',
      });
    }
  });

  router.post('/api/library/documents/:docId/annotations', (req, res) => {
    try {
      const docId = req.params.docId;
      if (!hasLibraryDocument(docId)) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      const body = req.body ?? {};
      const page = Number(body.page);
      if (!Number.isFinite(page) || page < 1) {
        res.status(400).json({ error: 'Valid 1-based page number is required.' });
        return;
      }
      const rects = Array.isArray(body.rects) ? body.rects : [];
      const annotation = createDocumentAnnotation(docId, {
        page,
        rects,
        quote: typeof body.quote === 'string' ? body.quote : '',
        note: typeof body.note === 'string' ? body.note : '',
        color: typeof body.color === 'string' ? body.color : 'yellow',
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
        linkedClaimIds: Array.isArray(body.linkedClaimIds) ? body.linkedClaimIds.map(String) : [],
      });
      res.status(201).json({ annotation });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to create annotation.',
      });
    }
  });

  router.patch('/api/library/documents/:docId/annotations/:annotationId', (req, res) => {
    try {
      const { docId, annotationId } = req.params;
      const body = req.body ?? {};
      const patch: {
        page?: number;
        rects?: Array<{ x: number; y: number; w: number; h: number; page?: number }>;
        quote?: string;
        note?: string;
        color?: string;
        tags?: string[];
        linkedClaimIds?: string[];
      } = {};
      if (typeof body.page === 'number') patch.page = body.page;
      if (Array.isArray(body.rects)) patch.rects = body.rects;
      if (typeof body.quote === 'string') patch.quote = body.quote;
      if (typeof body.note === 'string') patch.note = body.note;
      if (typeof body.color === 'string') patch.color = body.color;
      if (Array.isArray(body.tags)) patch.tags = body.tags.map(String);
      if (Array.isArray(body.linkedClaimIds)) patch.linkedClaimIds = body.linkedClaimIds.map(String);

      const updated = updateDocumentAnnotation(docId, annotationId, patch);
      if (!updated) {
        res.status(404).json({ error: 'Annotation not found.' });
        return;
      }
      res.json({ annotation: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update annotation.',
      });
    }
  });

  router.delete('/api/library/documents/:docId/annotations/:annotationId', (req, res) => {
    try {
      const ok = deleteDocumentAnnotation(req.params.docId, req.params.annotationId);
      if (!ok) {
        res.status(404).json({ error: 'Annotation not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete annotation.',
      });
    }
  });

  // ── Library Collections ─────────────────────────────────────────────────────

  router.get('/api/library/collections', (_req, res) => {
    try {
      res.json({ collections: listLibraryCollections() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list collections.',
      });
    }
  });

  router.post('/api/library/collections', (req, res) => {
    try {
      const name = String(req.body?.name ?? '').trim();
      if (!name) {
        res.status(400).json({ error: 'Collection name is required.' });
        return;
      }
      const color = typeof req.body?.color === 'string' ? req.body.color.trim() : undefined;
      const parentId =
        typeof req.body?.parentId === 'string' && req.body.parentId.trim()
          ? req.body.parentId.trim()
          : null;
      const collection = createLibraryCollection({ name, color, parentId });
      res.status(201).json({ collection });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to create collection.',
      });
    }
  });

  router.patch('/api/library/collections/:id', (req, res) => {
    try {
      const patch: { name?: string; color?: string | null; parentId?: string | null } = {};
      if (typeof req.body?.name === 'string') patch.name = req.body.name;
      if (req.body?.color === null || typeof req.body?.color === 'string') patch.color = req.body.color;
      if (req.body?.parentId === null || typeof req.body?.parentId === 'string') {
        patch.parentId = req.body.parentId;
      }
      const collection = updateLibraryCollection(req.params.id, patch);
      if (!collection) {
        res.status(404).json({ error: 'Collection not found.' });
        return;
      }
      res.json({ collection });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update collection.',
      });
    }
  });

  router.delete('/api/library/collections/:id', (req, res) => {
    try {
      const ok = deleteLibraryCollection(req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Collection not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete collection.',
      });
    }
  });

  // ── Library Search & Q&A ────────────────────────────────────────────────────

  router.post('/api/library/search', async (req, res) => {
    try {
      const query = String(req.body?.query ?? '').trim();
      const rawTopK = Number(req.body?.topK);
      const topK = Number.isFinite(rawTopK) ? Math.min(25, Math.max(1, Math.floor(rawTopK))) : 8;
      const scopedDocIds = Array.isArray(req.body?.scopedDocIds)
        ? (req.body.scopedDocIds as unknown[]).map(String).filter(Boolean)
        : undefined;
      const councilId =
        typeof req.body?.councilId === 'string' && req.body.councilId.trim()
          ? req.body.councilId.trim()
          : undefined;
      const collectionId =
        typeof req.body?.collectionId === 'string' && req.body.collectionId.trim()
          ? req.body.collectionId.trim()
          : undefined;
      const tag =
        typeof req.body?.tag === 'string' && req.body.tag.trim()
          ? req.body.tag.trim()
          : undefined;

      const result = await searchLibraryChunks({
        query,
        topK,
        scopedDocIds,
        councilId,
        collectionId,
        tag,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Library search failed.',
      });
    }
  });

  router.post('/api/library/ask', async (req, res) => {
    try {
      const question = String(req.body?.question ?? '').trim();
      const rawTopK = Number(req.body?.topK);
      const topK = Number.isFinite(rawTopK) ? Math.min(16, Math.max(2, Math.floor(rawTopK))) : 10;
      const scopedDocIds = Array.isArray(req.body?.scopedDocIds)
        ? (req.body.scopedDocIds as unknown[]).map(String).filter(Boolean)
        : undefined;
      const councilId =
        typeof req.body?.councilId === 'string' && req.body.councilId.trim()
          ? req.body.councilId.trim()
          : undefined;

      const message = await askLibraryQuestion({ question, scopedDocIds, councilId, topK });
      res.json({ message });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Library Q&A failed.',
      });
    }
  });

  // ── Scholarly Importers (DOI / arXiv / PMID / URL / BibTeX / RIS / Zotero) ──

  router.post('/api/import/identifiers', async (req, res) => {
    try {
      const text = String(req.body?.text ?? '').trim();
      if (!text) {
        res.status(400).json({ error: 'Provide one or more DOIs, arXiv IDs, PMIDs, or URLs.' });
        return;
      }
      const councilId =
        typeof req.body?.councilId === 'string' && req.body.councilId.trim()
          ? req.body.councilId.trim()
          : undefined;
      const collectionId =
        typeof req.body?.collectionId === 'string' && req.body.collectionId.trim()
          ? req.body.collectionId.trim()
          : undefined;

      const result = await importIdentifiersIntoLibrary({ text, councilId, collectionId });
      res.status(result.documents.length > 0 ? 201 : 200).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Identifier import failed.',
      });
    }
  });

  router.post('/api/import/references', async (req, res) => {
    try {
      const content = String(req.body?.content ?? '').trim();
      if (!content) {
        res.status(400).json({ error: 'BibTeX or RIS content is required.' });
        return;
      }
      const rawFmt = typeof req.body?.format === 'string' ? req.body.format.toLowerCase() : undefined;
      const format = rawFmt === 'bibtex' || rawFmt === 'ris' ? rawFmt : undefined;
      const councilId =
        typeof req.body?.councilId === 'string' && req.body.councilId.trim()
          ? req.body.councilId.trim()
          : undefined;
      const collectionId =
        typeof req.body?.collectionId === 'string' && req.body.collectionId.trim()
          ? req.body.collectionId.trim()
          : undefined;

      const result = await importReferencesIntoLibrary({ content, format, councilId, collectionId });
      res.status(result.documents.length > 0 ? 201 : 200).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Reference import failed.',
      });
    }
  });

  router.post('/api/import/zotero', async (req, res) => {
    try {
      const mode = req.body?.mode === 'web' ? 'web' : 'local';
      const sqlitePath = typeof req.body?.sqlitePath === 'string' ? req.body.sqlitePath.trim() : undefined;
      const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined;
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
      const councilId =
        typeof req.body?.councilId === 'string' && req.body.councilId.trim()
          ? req.body.councilId.trim()
          : undefined;
      const collectionId =
        typeof req.body?.collectionId === 'string' && req.body.collectionId.trim()
          ? req.body.collectionId.trim()
          : undefined;

      const result = await importFromZotero({
        mode,
        sqlitePath,
        userId,
        apiKey,
        councilId,
        collectionId,
      });
      res.status(result.documents.length > 0 ? 201 : 200).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Zotero sync failed.',
      });
    }
  });

  return router;
}
