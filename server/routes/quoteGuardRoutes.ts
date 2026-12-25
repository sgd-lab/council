import { Router } from 'express';
import {
  CreateLibraryNoteRequestSchema,
  ListLibraryNotesQuerySchema,
  QuoteGuardReindexRequestSchema,
  QuoteGuardScanRequestSchema,
  UpdateLibraryNoteRequestSchema,
} from '../../src/council/quoteGuardTypes';
import {
  createLibraryNote,
  deleteLibraryNote,
  getLibraryNoteById,
  listLibraryNotes,
  updateLibraryNote,
} from '../quoteGuardDb';
import {
  checkDraftAgainstLibrary,
  getQuoteGuardIndexStats,
  reindexLibraryShingles,
} from '../engine/quoteGuardIndex';

function firstValidationError(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  const first = issues[0];
  if (!first) return 'Invalid request payload.';
  const path = first.path.length > 0 ? `${first.path.map(String).join('.')}: ` : '';
  return `${path}${first.message}`;
}

/**
 * CRUD router for provenance-tagged library notes (`quote` | `paraphrase` | `my_thought`).
 * Mounted at `/api/notes`.
 */
export function createNotesRouter(): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const parsed = ListLibraryNotesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: firstValidationError(parsed.error.issues) });
      return;
    }

    const notes = listLibraryNotes({
      sessionId: parsed.data.sessionId,
      docId: parsed.data.docId,
      tag: parsed.data.tag,
      limit: parsed.data.limit,
    });
    res.json({ ok: true, notes });
  });

  router.post('/', (req, res) => {
    const parsed = CreateLibraryNoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstValidationError(parsed.error.issues) });
      return;
    }

    const note = createLibraryNote(parsed.data);
    res.status(201).json({ ok: true, note });
  });

  router.patch('/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!id || id.length > 200) {
      res.status(400).json({ error: 'Invalid note id.' });
      return;
    }

    const parsed = UpdateLibraryNoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstValidationError(parsed.error.issues) });
      return;
    }

    const updated = updateLibraryNote(id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Library note not found.' });
      return;
    }

    res.json({ ok: true, note: updated });
  });

  router.delete('/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!id || id.length > 200) {
      res.status(400).json({ error: 'Invalid note id.' });
      return;
    }

    const existing = getLibraryNoteById(id);
    if (!existing) {
      res.status(404).json({ error: 'Library note not found.' });
      return;
    }

    deleteLibraryNote(id);
    res.json({ ok: true, deleted: true, id });
  });

  return router;
}

/**
 * Zero-LLM deterministic Quote & Borrowed-Wording Guard router.
 * Mounted at `/api/quote-guard`.
 */
export function createQuoteGuardRouter(): Router {
  const router = Router();

  router.get('/stats', (_req, res) => {
    const stats = getQuoteGuardIndexStats();
    res.json({ ok: true, stats });
  });

  router.post('/scan', (req, res) => {
    const parsed = QuoteGuardScanRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstValidationError(parsed.error.issues) });
      return;
    }

    try {
      const result = checkDraftAgainstLibrary(parsed.data.draftText, parsed.data.scopedDocIds, {
        sessionId: parsed.data.sessionId,
        minBorrowedWords: parsed.data.minBorrowedWords,
        jaccardThreshold: parsed.data.jaccardThreshold,
        maxHits: parsed.data.maxHits,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Quote guard scan failed.';
      res.status(500).json({ error: message });
    }
  });

  router.post('/reindex', (req, res) => {
    const parsed = QuoteGuardReindexRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: firstValidationError(parsed.error.issues) });
      return;
    }

    try {
      const result = reindexLibraryShingles({
        sessionId: parsed.data.sessionId,
        scopedDocIds: parsed.data.scopedDocIds,
        force: parsed.data.force,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Quote guard reindex failed.';
      res.status(500).json({ error: message });
    }
  });

  return router;
}
