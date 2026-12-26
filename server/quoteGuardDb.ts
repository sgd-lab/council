import crypto from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { getProjectsDb } from './projectsDb';
import type {
  CreateLibraryNoteRequest,
  LibraryNoteRecord,
  LibraryNoteTag,
  QuoteGuardIndexStats,
  UpdateLibraryNoteRequest,
} from '../src/council/quoteGuardTypes';

// ── Local Transaction & Composite Index Helper ───────────────────────────────

const ensuredCompositeIndexDbs = new WeakSet<DatabaseSync>();

function getQuoteGuardDb(): DatabaseSync {
  const db = getProjectsDb();
  if (!ensuredCompositeIndexDbs.has(db)) {
    // Idempotent composite index for scoped fingerprint lookups without bumping migration version
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_library_shingle_fp_doc
        ON library_shingle_index (fingerprint, doc_id);
    `);
    ensuredCompositeIndexDbs.add(db);
  }
  return db;
}

function runQuoteGuardTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getQuoteGuardDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

// ── Library Notes CRUD ───────────────────────────────────────────────────────

interface LibraryNoteRow {
  id: string;
  session_id: string;
  doc_id: string | null;
  page: number | null;
  tag: LibraryNoteTag;
  text: string;
  source_verbatim: string;
  created_at: number;
}

function rowToLibraryNote(row: LibraryNoteRow): LibraryNoteRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    docId: row.doc_id ?? null,
    page: typeof row.page === 'number' ? row.page : null,
    tag: row.tag,
    text: row.text,
    sourceVerbatim: row.source_verbatim ?? '',
    createdAt: row.created_at,
  };
}

export interface ListLibraryNotesFilter {
  sessionId?: string;
  docId?: string;
  tag?: LibraryNoteTag;
  limit?: number;
}

export function listLibraryNotes(filter: ListLibraryNotesFilter = {}): LibraryNoteRecord[] {
  const db = getProjectsDb();
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.sessionId) {
    clauses.push('session_id = ?');
    params.push(filter.sessionId);
  }
  if (filter.docId) {
    clauses.push('doc_id = ?');
    params.push(filter.docId);
  }
  if (filter.tag) {
    clauses.push('tag = ?');
    params.push(filter.tag);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(500, filter.limit ?? 200));
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT id, session_id, doc_id, page, tag, text, source_verbatim, created_at
       FROM library_notes
       ${where}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(...params) as unknown as LibraryNoteRow[];

  return rows.map(rowToLibraryNote);
}

export function getLibraryNoteById(id: string): LibraryNoteRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, doc_id, page, tag, text, source_verbatim, created_at
       FROM library_notes
       WHERE id = ?`,
    )
    .get(id) as unknown as LibraryNoteRow | undefined;
  return row ? rowToLibraryNote(row) : null;
}

export function createLibraryNote(input: CreateLibraryNoteRequest): LibraryNoteRecord {
  const db = getProjectsDb();
  const id = `note-${crypto.randomBytes(6).toString('hex')}`;
  const createdAt = Date.now();
  const docId = input.docId ?? null;
  const page = input.page ?? null;
  const sourceVerbatim = input.sourceVerbatim ?? '';

  db.prepare(
    `INSERT INTO library_notes (id, session_id, doc_id, page, tag, text, source_verbatim, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.sessionId, docId, page, input.tag, input.text, sourceVerbatim, createdAt);

  return {
    id,
    sessionId: input.sessionId,
    docId,
    page,
    tag: input.tag,
    text: input.text,
    sourceVerbatim,
    createdAt,
  };
}

export function updateLibraryNote(
  id: string,
  patch: UpdateLibraryNoteRequest,
): LibraryNoteRecord | null {
  const existing = getLibraryNoteById(id);
  if (!existing) return null;

  const nextTag = patch.tag ?? existing.tag;
  const nextText = patch.text !== undefined ? patch.text : existing.text;
  const nextVerbatim =
    patch.sourceVerbatim !== undefined ? patch.sourceVerbatim : existing.sourceVerbatim;
  const nextPage = patch.page !== undefined ? patch.page : existing.page;

  const db = getProjectsDb();
  db.prepare(
    `UPDATE library_notes
     SET tag = ?, text = ?, source_verbatim = ?, page = ?
     WHERE id = ?`,
  ).run(nextTag, nextText, nextVerbatim, nextPage, id);

  return {
    ...existing,
    tag: nextTag,
    text: nextText,
    sourceVerbatim: nextVerbatim,
    page: nextPage,
  };
}

export function deleteLibraryNote(id: string): boolean {
  const db = getProjectsDb();
  const res = db.prepare('DELETE FROM library_notes WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

// ── Library Shingle Index Persistence ────────────────────────────────────────

export interface ShingleDocMetaRecord {
  docId: string;
  contentHash: string;
  chunkCount: number;
  shingleCount: number;
  indexedAt: number;
}

export interface ShingleIndexInsertRow {
  chunkId: string;
  fingerprint: number;
  tokenOffset: number;
}

export interface ShingleMatchRow {
  docId: string;
  chunkId: string;
  fingerprint: number;
  tokenOffset: number;
}

export function getIndexedDocMeta(docId: string): ShingleDocMetaRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT doc_id, content_hash, chunk_count, shingle_count, indexed_at
       FROM library_shingle_meta
       WHERE doc_id = ?`,
    )
    .get(docId) as
    | {
        doc_id: string;
        content_hash: string;
        chunk_count: number;
        shingle_count: number;
        indexed_at: number;
      }
    | undefined;
  if (!row) return null;
  return {
    docId: row.doc_id,
    contentHash: row.content_hash,
    chunkCount: row.chunk_count,
    shingleCount: row.shingle_count,
    indexedAt: row.indexed_at,
  };
}

export function getAllIndexedDocMetaMap(): Map<string, ShingleDocMetaRecord> {
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT doc_id, content_hash, chunk_count, shingle_count, indexed_at
       FROM library_shingle_meta`,
    )
    .all() as Array<{
    doc_id: string;
    content_hash: string;
    chunk_count: number;
    shingle_count: number;
    indexed_at: number;
  }>;

  const map = new Map<string, ShingleDocMetaRecord>();
  for (const row of rows) {
    map.set(row.doc_id, {
      docId: row.doc_id,
      contentHash: row.content_hash,
      chunkCount: row.chunk_count,
      shingleCount: row.shingle_count,
      indexedAt: row.indexed_at,
    });
  }
  return map;
}

/**
 * Atomically replaces all winnowed shingles for a single document and updates its content-hash meta row.
 */
export function replaceDocShingles(
  docId: string,
  contentHash: string,
  chunkCount: number,
  shingles: ReadonlyArray<ShingleIndexInsertRow>,
): void {
  const now = Date.now();
  runQuoteGuardTransaction((db) => {
    db.prepare('DELETE FROM library_shingle_index WHERE doc_id = ?').run(docId);

    if (shingles.length > 0) {
      const insertStmt = db.prepare(
        `INSERT INTO library_shingle_index (doc_id, chunk_id, fingerprint, token_offset)
         VALUES (?, ?, ?, ?)`,
      );
      for (let i = 0; i < shingles.length; i += 1) {
        const s = shingles[i];
        insertStmt.run(docId, s.chunkId, s.fingerprint, s.tokenOffset);
      }
    }

    db.prepare(
      `INSERT INTO library_shingle_meta (doc_id, content_hash, chunk_count, shingle_count, indexed_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(doc_id) DO UPDATE SET
         content_hash = excluded.content_hash,
         chunk_count = excluded.chunk_count,
         shingle_count = excluded.shingle_count,
         indexed_at = excluded.indexed_at`,
    ).run(docId, contentHash, chunkCount, shingles.length, now);
  });
}

export function deleteDocShingles(docId: string): void {
  runQuoteGuardTransaction((db) => {
    db.prepare('DELETE FROM library_shingle_index WHERE doc_id = ?').run(docId);
    db.prepare('DELETE FROM library_shingle_meta WHERE doc_id = ?').run(docId);
  });
}

/**
 * Queries `library_shingle_index` in bounded batches using the composite
 * `idx_library_shingle_fp_doc (fingerprint, doc_id)` index. Pushes `AND doc_id IN (...)`
 * into SQL whenever `scopedDocIds` is provided so unscoped documents are skipped in the B-tree.
 */
export function queryShinglesByFingerprints(
  fingerprints: ReadonlyArray<number>,
  scopedDocIds?: ReadonlyArray<string>,
): ShingleMatchRow[] {
  if (fingerprints.length === 0) return [];
  const db = getQuoteGuardDb();
  const uniqueFps = Array.from(new Set(fingerprints));
  const uniqueDocIds =
    scopedDocIds && scopedDocIds.length > 0 ? Array.from(new Set(scopedDocIds)) : null;

  const results: ShingleMatchRow[] = [];

  if (!uniqueDocIds) {
    const BATCH_SIZE = 450;
    for (let start = 0; start < uniqueFps.length; start += BATCH_SIZE) {
      const slice = uniqueFps.slice(start, start + BATCH_SIZE);
      const placeholders = slice.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT doc_id, chunk_id, fingerprint, token_offset
           FROM library_shingle_index
           WHERE fingerprint IN (${placeholders})`,
        )
        .all(...slice) as Array<{
        doc_id: string;
        chunk_id: string;
        fingerprint: number;
        token_offset: number;
      }>;

      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        results.push({
          docId: r.doc_id,
          chunkId: r.chunk_id,
          fingerprint: r.fingerprint,
          tokenOffset: r.token_offset,
        });
      }
    }
    return results;
  }

  // Push AND doc_id IN (...) into SQL in bounded parameter batches (<= 900 SQL variables per query)
  const DOC_BATCH_SIZE = 200;
  for (let dStart = 0; dStart < uniqueDocIds.length; dStart += DOC_BATCH_SIZE) {
    const docSlice = uniqueDocIds.slice(dStart, dStart + DOC_BATCH_SIZE);
    const docPlaceholders = docSlice.map(() => '?').join(',');
    const fpBatchSize = Math.max(50, Math.min(450, 900 - docSlice.length));

    for (let fStart = 0; fStart < uniqueFps.length; fStart += fpBatchSize) {
      const fpSlice = uniqueFps.slice(fStart, fStart + fpBatchSize);
      const fpPlaceholders = fpSlice.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT doc_id, chunk_id, fingerprint, token_offset
           FROM library_shingle_index
           WHERE fingerprint IN (${fpPlaceholders}) AND doc_id IN (${docPlaceholders})`,
        )
        .all(...fpSlice, ...docSlice) as Array<{
        doc_id: string;
        chunk_id: string;
        fingerprint: number;
        token_offset: number;
      }>;

      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        results.push({
          docId: r.doc_id,
          chunkId: r.chunk_id,
          fingerprint: r.fingerprint,
          tokenOffset: r.token_offset,
        });
      }
    }
  }

  return results;
}

export function getShingleIndexStats(): QuoteGuardIndexStats {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS indexed_docs,
         COALESCE(SUM(shingle_count), 0) AS total_shingles,
         COALESCE(SUM(chunk_count), 0) AS total_chunks,
         MAX(indexed_at) AS last_indexed_at
       FROM library_shingle_meta`,
    )
    .get() as
    | {
        indexed_docs: number;
        total_shingles: number;
        total_chunks: number;
        last_indexed_at: number | null;
      }
    | undefined;

  return {
    indexedDocs: Number(row?.indexed_docs ?? 0),
    totalShingles: Number(row?.total_shingles ?? 0),
    totalChunks: Number(row?.total_chunks ?? 0),
    lastIndexedAt: typeof row?.last_indexed_at === 'number' ? row.last_indexed_at : null,
  };
}
