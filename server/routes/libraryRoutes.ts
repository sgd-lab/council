import express from 'express';
import fs from 'node:fs';
import multer from 'multer';
import {
  MAX_VAULT_BATCH_FILES,
  MAX_VAULT_FILE_BYTES,
} from '../../src/council/ragCore';
import {
  batchDeleteLibraryDocuments,
  createLibraryCollection,
  deleteLibraryCollection,
  deleteLibraryDocument,
  getLibraryDocumentDetail,
  getLibraryDocumentFile,
  listAllLibraryTags,
  listLibraryCollections,
  listLibraryDocuments,
  migrateAllLegacyVaultsOnStartup,
  setDocumentCouncilLink,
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

  const libraryUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_VAULT_FILE_BYTES,
      files: Math.max(MAX_VAULT_BATCH_FILES, 12),
    },
  });

  // ── Library Documents ───────────────────────────────────────────────────────

  router.get('/api/library/documents', (req, res) => {
    try {
      migrateAllLegacyVaultsOnStartup();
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
          : undefined;
      const councilId =
        typeof req.query.councilId === 'string' && req.query.councilId.trim()
          ? req.query.councilId.trim()
          : undefined;
      const kind =
        typeof req.query.kind === 'string' && req.query.kind.trim()
          ? req.query.kind.trim()
          : undefined;

      const documents = listLibraryDocuments({ collectionId, tag, q, councilId, kind });
      const collections = listLibraryCollections();
      const tags = listAllLibraryTags();

      res.json({ documents, collections, tags });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load Library documents.',
      });
    }
  });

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
      res.setHeader('Content-Type', fileInfo.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${safeHeaderName}"`);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (fileInfo.sizeBytes > 0) {
        res.setHeader('Content-Length', String(fileInfo.sizeBytes));
      }
      const stream = fs.createReadStream(fileInfo.filePath);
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
        const status =
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? 413
            : 400;
        res.status(status).json({
          error:
            uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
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

      const concurrency = 3;
      for (let i = 0; i < files.length; i += concurrency) {
        const batch = files.slice(i, i + concurrency);
        const settled = await Promise.all(
          batch.map(async (f) => {
            try {
              const doc = await ingestLibraryDocument(
                {
                  originalname: f.originalname,
                  mimetype: f.mimetype,
                  size: f.size,
                  buffer: f.buffer,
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

  router.delete('/api/library/documents/:docId', (req, res) => {
    try {
      const deleted = deleteLibraryDocument(req.params.docId);
      if (!deleted) {
        res.status(404).json({ error: 'Library document not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete document.',
      });
    }
  });

  router.post('/api/library/documents/batch-delete', (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : [];
      if (ids.length === 0) {
        res.status(400).json({ error: 'Provide at least one document id to delete.' });
        return;
      }
      const deleted = batchDeleteLibraryDocuments(ids);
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
