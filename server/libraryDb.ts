import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  LibraryCollection,
  LibraryDocumentKind,
  LibraryDocumentMetadata,
  PdfBbox,
} from '../src/council/types';
import {
  buildHighlightedSnippet,
  cosineSimilarity,
  tokenizeForBm25,
  type VaultAskMessage,
  type VaultChunk,
  type VaultChunkPublic,
  type VaultDocumentDetail,
  type VaultDocumentKind,
  type VaultDocumentStored,
  type VaultDocumentSummary,
  type VaultExtractedMetric,
  type VaultExtractedTable,
  type VaultOcrPage,
  type VaultProcessingStatus,
  type VaultSearchHit,
} from '../src/council/ragCore';
import { getCouncilDir, resolveSafeChildPath } from './workspaceStore';
import { buildSeedVaultForAiGrid } from './fixtures/aiGridSeed';

export interface LibraryPageRecord extends VaultOcrPage {
  width?: number;
  height?: number;
}

export interface LibraryChunkRecord extends VaultChunk {
  bboxes?: PdfBbox[];
  bbox?: PdfBbox;
}

export interface LibraryChunkPublicRecord extends VaultChunkPublic {
  bboxes?: PdfBbox[];
  bbox?: PdfBbox;
  page?: number;
}

export interface LibraryDocumentFull extends LibraryDocumentMetadata {
  councilId: string;
  uploadedAt: string;
  addedAt: string;
  status: VaultProcessingStatus;
  errorMessage?: string;
  chunkCount: number;
  embeddedChunkCount: number;
  tableCount: number;
  metricCount: number;
  executiveSummary: string;
  entities: string[];
  ocrEngine: string;
  embeddingModel: string;
  filePath?: string | null;
}

export interface LibraryDocumentDetailFull extends LibraryDocumentFull {
  pages: LibraryPageRecord[];
  tables: VaultExtractedTable[];
  metrics: VaultExtractedMetric[];
  chunks: LibraryChunkPublicRecord[];
}

export interface LibrarySearchHit extends VaultSearchHit {
  page: number;
  bboxes?: PdfBbox[];
  bbox?: PdfBbox;
  score: number;
}

export interface UpsertLibraryDocumentInput {
  id?: string;
  sha256: string;
  filename: string;
  filePath?: string | null;
  title: string;
  authors?: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  sourceUrl?: string | null;
  kind: LibraryDocumentKind;
  mimeType: string;
  sizeBytes: number;
  executiveSummary?: string;
  keyPoints?: string[];
  entities?: string[];
  tags?: string[];
  ocrEngine?: string;
  embeddingModel?: string;
  status?: VaultProcessingStatus;
  errorMessage?: string | null;
  pages: LibraryPageRecord[];
  chunks: LibraryChunkRecord[];
  tables?: VaultExtractedTable[];
  metrics?: VaultExtractedMetric[];
  collectionIds?: string[];
  councilId?: string | null;
  createdAt?: string;
}

export interface ListLibraryDocumentsFilter {
  collectionId?: string;
  tag?: string;
  q?: string;
  councilId?: string;
  kind?: string;
}

const DEFAULT_DB_PATH = path.resolve(process.cwd(), '.council-workspaces', 'library.db');
let customDbPathForTests: string | null = null;
let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;

export function getLibraryDbPath(): string {
  return customDbPathForTests ?? DEFAULT_DB_PATH;
}

export function getLibraryFilesDir(): string {
  const dbPath = getLibraryDbPath();
  return path.resolve(path.dirname(dbPath), 'library', 'files');
}

export function setLibraryDbPathForTests(dbPath: string | null): void {
  closeLibraryDb();
  customDbPathForTests = dbPath ? path.resolve(dbPath) : null;
}

export function closeLibraryDb(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors during teardown
    }
    dbInstance = null;
    dbInstancePath = null;
  }
}

function encodeEmbedding(vec: number[] | undefined): Uint8Array | null {
  if (!vec || vec.length === 0) return null;
  const f32 = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    f32[i] = Number.isFinite(vec[i]) ? vec[i] : 0;
  }
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
}

function decodeEmbedding(blob: Uint8Array | Buffer | null | undefined): number[] | undefined {
  if (!blob || blob.byteLength < 4 || blob.byteLength % 4 !== 0) return undefined;
  const f32 = new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
  const out = new Array<number>(f32.length);
  for (let i = 0; i < f32.length; i += 1) {
    out[i] = f32[i];
  }
  return out;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // already rolled back
    }
    throw err;
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 8000;
    PRAGMA temp_store = MEMORY;

    CREATE TABLE IF NOT EXISTS collections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT,
      parent_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      filename TEXT NOT NULL,
      file_path TEXT,
      title TEXT NOT NULL,
      authors_json TEXT NOT NULL DEFAULT '[]',
      year INTEGER,
      venue TEXT,
      doi TEXT,
      arxiv_id TEXT,
      pmid TEXT,
      source_url TEXT,
      kind TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      page_count INTEGER NOT NULL DEFAULT 0,
      word_count INTEGER NOT NULL DEFAULT 0,
      executive_summary TEXT NOT NULL DEFAULT '',
      key_points_json TEXT NOT NULL DEFAULT '[]',
      entities_json TEXT NOT NULL DEFAULT '[]',
      tags_json TEXT NOT NULL DEFAULT '[]',
      ocr_engine TEXT NOT NULL DEFAULT '',
      embedding_model TEXT NOT NULL DEFAULT 'bm25-lexical',
      status TEXT NOT NULL DEFAULT 'ready',
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_documents_sha256 ON documents(sha256);
    CREATE INDEX IF NOT EXISTS idx_documents_doi ON documents(doi);
    CREATE INDEX IF NOT EXISTS idx_documents_arxiv ON documents(arxiv_id);
    CREATE INDEX IF NOT EXISTS idx_documents_pmid ON documents(pmid);
    CREATE INDEX IF NOT EXISTS idx_documents_created_at ON documents(created_at DESC);

    CREATE TABLE IF NOT EXISTS document_pages (
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      heading TEXT,
      text TEXT NOT NULL,
      width REAL,
      height REAL,
      word_count INTEGER NOT NULL DEFAULT 0,
      has_tables INTEGER NOT NULL DEFAULT 0,
      has_figures INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (doc_id, page_number)
    );

    CREATE TABLE IF NOT EXISTS document_chunks (
      id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      section_heading TEXT NOT NULL DEFAULT '',
      chunk_index INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL,
      token_estimate INTEGER NOT NULL DEFAULT 0,
      char_start INTEGER NOT NULL DEFAULT 0,
      char_end INTEGER NOT NULL DEFAULT 0,
      is_table_chunk INTEGER NOT NULL DEFAULT 0,
      bbox_json TEXT,
      embedding_blob BLOB,
      embedding_dim INTEGER NOT NULL DEFAULT 0,
      embedding_model TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_doc_id ON document_chunks(doc_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(
      chunk_id UNINDEXED,
      doc_id UNINDEXED,
      doc_title,
      section_heading,
      text,
      tokenize='porter unicode61'
    );

    CREATE TABLE IF NOT EXISTS document_tables (
      id TEXT NOT NULL,
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      headers_json TEXT NOT NULL,
      rows_json TEXT NOT NULL,
      PRIMARY KEY (doc_id, id)
    );

    CREATE TABLE IF NOT EXISTS document_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      value TEXT NOT NULL,
      unit TEXT,
      page_number INTEGER,
      context TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_metrics_doc_id ON document_metrics(doc_id);

    CREATE TABLE IF NOT EXISTS document_collections (
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
      added_at TEXT NOT NULL,
      PRIMARY KEY (doc_id, collection_id)
    );

    CREATE TABLE IF NOT EXISTS council_documents (
      council_id TEXT NOT NULL,
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      linked_at TEXT NOT NULL,
      PRIMARY KEY (council_id, doc_id)
    );

    CREATE INDEX IF NOT EXISTS idx_council_docs_council ON council_documents(council_id);
    CREATE INDEX IF NOT EXISTS idx_council_docs_doc ON council_documents(doc_id);

    CREATE TABLE IF NOT EXISTS vault_queries (
      id TEXT PRIMARY KEY,
      council_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_vault_queries_council ON vault_queries(council_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS migrated_legacy_vaults (
      council_id TEXT PRIMARY KEY,
      migrated_at TEXT NOT NULL
    );
  `);
}

export function getLibraryDb(): DatabaseSync {
  const targetPath = getLibraryDbPath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }
  closeLibraryDb();
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const db = new DatabaseSync(targetPath);
  initSchema(db);
  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

export function computeSha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function storeRawLibraryFile(
  buffer: Buffer,
  filenameOrExt: string,
): { sha256: string; filePath: string; relativePath: string } {
  const sha256 = computeSha256(buffer);
  const rawExt = path.extname(filenameOrExt).toLowerCase().replace(/[^a-z0-9.]/g, '');
  const ext = rawExt && rawExt.length <= 12 ? rawExt : '.bin';
  const filesDir = getLibraryFilesDir();
  fs.mkdirSync(filesDir, { recursive: true });
  const storedName = `${sha256}${ext}`;
  const absPath = resolveSafeChildPath(filesDir, storedName);
  if (!fs.existsSync(absPath)) {
    const tmpPath = `${absPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    try {
      fs.renameSync(tmpPath, absPath);
    } catch {
      if (!fs.existsSync(absPath)) {
        fs.writeFileSync(absPath, buffer);
      }
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  }
  return {
    sha256,
    filePath: absPath,
    relativePath: storedName,
  };
}

export function resolveLibraryFilePath(storedFilePath: string | null | undefined): string | null {
  if (!storedFilePath) return null;
  const filesDir = getLibraryFilesDir();
  try {
    const candidate = path.isAbsolute(storedFilePath)
      ? resolveSafeChildPath(filesDir, path.basename(storedFilePath))
      : resolveSafeChildPath(filesDir, storedFilePath);
    return fs.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

interface DocumentRow {
  id: string;
  sha256: string;
  filename: string;
  file_path: string | null;
  title: string;
  authors_json: string;
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  pmid: string | null;
  source_url: string | null;
  kind: string;
  mime_type: string;
  size_bytes: number;
  page_count: number;
  word_count: number;
  executive_summary: string;
  key_points_json: string;
  entities_json: string;
  tags_json: string;
  ocr_engine: string;
  embedding_model: string;
  status: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

function hydrateDocumentRows(
  db: DatabaseSync,
  rows: DocumentRow[],
  preferredCouncilId = 'global',
): LibraryDocumentFull[] {
  if (rows.length === 0) return [];
  const docIds = rows.map((r) => r.id);
  const placeholders = docIds.map(() => '?').join(',');

  const chunkCounts = new Map<string, { total: number; embedded: number }>();
  const chunkRows = db
    .prepare(
      `SELECT doc_id, COUNT(*) AS total, SUM(CASE WHEN embedding_dim > 0 THEN 1 ELSE 0 END) AS embedded
       FROM document_chunks WHERE doc_id IN (${placeholders}) GROUP BY doc_id`,
    )
    .all(...docIds) as Array<{ doc_id: string; total: number; embedded: number }>;
  for (const r of chunkRows) {
    chunkCounts.set(r.doc_id, { total: Number(r.total) || 0, embedded: Number(r.embedded) || 0 });
  }

  const tableCounts = new Map<string, number>();
  const tableRows = db
    .prepare(`SELECT doc_id, COUNT(*) AS cnt FROM document_tables WHERE doc_id IN (${placeholders}) GROUP BY doc_id`)
    .all(...docIds) as Array<{ doc_id: string; cnt: number }>;
  for (const r of tableRows) tableCounts.set(r.doc_id, Number(r.cnt) || 0);

  const metricCounts = new Map<string, number>();
  const metricRows = db
    .prepare(`SELECT doc_id, COUNT(*) AS cnt FROM document_metrics WHERE doc_id IN (${placeholders}) GROUP BY doc_id`)
    .all(...docIds) as Array<{ doc_id: string; cnt: number }>;
  for (const r of metricRows) metricCounts.set(r.doc_id, Number(r.cnt) || 0);

  const collMap = new Map<string, string[]>();
  const collRows = db
    .prepare(`SELECT doc_id, collection_id FROM document_collections WHERE doc_id IN (${placeholders})`)
    .all(...docIds) as Array<{ doc_id: string; collection_id: string }>;
  for (const r of collRows) {
    const arr = collMap.get(r.doc_id) ?? [];
    arr.push(r.collection_id);
    collMap.set(r.doc_id, arr);
  }

  const councilMap = new Map<string, string[]>();
  const councilRows = db
    .prepare(`SELECT doc_id, council_id FROM council_documents WHERE doc_id IN (${placeholders})`)
    .all(...docIds) as Array<{ doc_id: string; council_id: string }>;
  for (const r of councilRows) {
    const arr = councilMap.get(r.doc_id) ?? [];
    arr.push(r.council_id);
    councilMap.set(r.doc_id, arr);
  }

  return rows.map((row) => {
    const cc = chunkCounts.get(row.id) ?? { total: 0, embedded: 0 };
    const linkedCouncilIds = councilMap.get(row.id) ?? [];
    const hasFile = Boolean(resolveLibraryFilePath(row.file_path));
    return {
      id: row.id,
      councilId: linkedCouncilIds.includes(preferredCouncilId)
        ? preferredCouncilId
        : linkedCouncilIds[0] ?? preferredCouncilId,
      sha256: row.sha256,
      filename: row.filename,
      filePath: row.file_path,
      title: row.title,
      authors: safeJsonParse<string[]>(row.authors_json, []),
      year: row.year ?? undefined,
      venue: row.venue ?? undefined,
      doi: row.doi ?? undefined,
      arxivId: row.arxiv_id ?? undefined,
      pmid: row.pmid ?? undefined,
      sourceUrl: row.source_url ?? undefined,
      kind: (row.kind as LibraryDocumentKind) || 'other',
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes) || 0,
      pageCount: Number(row.page_count) || 0,
      wordCount: Number(row.word_count) || 0,
      chunkCount: cc.total,
      embeddedChunkCount: cc.embedded,
      tableCount: tableCounts.get(row.id) ?? 0,
      metricCount: metricCounts.get(row.id) ?? 0,
      executiveSummary: row.executive_summary || '',
      keyPoints: safeJsonParse<string[]>(row.key_points_json, []),
      entities: safeJsonParse<string[]>(row.entities_json, []),
      tags: safeJsonParse<string[]>(row.tags_json, []),
      collectionIds: collMap.get(row.id) ?? [],
      linkedCouncilIds,
      ocrEngine: row.ocr_engine || 'local-parser',
      embeddingModel: row.embedding_model || 'bm25-lexical',
      status: (row.status as VaultProcessingStatus) || 'ready',
      errorMessage: row.error_message ?? undefined,
      hasFile,
      uploadedAt: row.created_at,
      addedAt: row.created_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export function normalizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = String(raw ?? '').trim().toLowerCase().slice(0, 48);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function findLibraryDocumentBySha256(sha256: string): LibraryDocumentFull | null {
  const db = getLibraryDb();
  const row = db.prepare('SELECT * FROM documents WHERE sha256 = ? LIMIT 1').get(sha256) as
    | DocumentRow
    | undefined;
  if (!row) return null;
  return hydrateDocumentRows(db, [row])[0] ?? null;
}

export function findLibraryDocumentByDoi(doi: string): LibraryDocumentFull | null {
  const clean = doi.trim().toLowerCase();
  if (!clean) return null;
  const db = getLibraryDb();
  const row = db.prepare('SELECT * FROM documents WHERE LOWER(doi) = ? LIMIT 1').get(clean) as
    | DocumentRow
    | undefined;
  if (!row) return null;
  return hydrateDocumentRows(db, [row])[0] ?? null;
}

export function upsertLibraryDocument(input: UpsertLibraryDocumentInput): LibraryDocumentDetailFull {
  const db = getLibraryDb();
  const now = new Date().toISOString();
  const createdAt = input.createdAt || now;
  const docId = input.id || `doc-${crypto.randomBytes(5).toString('hex')}`;
  const pages = input.pages ?? [];
  const chunks = input.chunks ?? [];
  const tables = input.tables ?? [];
  const metrics = input.metrics ?? [];
  const wordCount = pages.reduce((sum, p) => sum + (Number(p.wordCount) || 0), 0);
  const embeddedCount = chunks.filter((c) => Array.isArray(c.embedding) && c.embedding.length > 0).length;
  const embeddingModel =
    input.embeddingModel ||
    (embeddedCount > 0
      ? chunks.find((c) => c.embeddingModel)?.embeddingModel || 'vector-embedded'
      : 'bm25-lexical');
  const tags = normalizeTags(input.tags);
  const authors = (input.authors ?? []).map((a) => String(a).trim()).filter(Boolean);
  const keyPoints = (input.keyPoints ?? []).map((k) => String(k).trim()).filter(Boolean);
  const entities = (input.entities ?? []).map((e) => String(e).trim()).filter(Boolean);

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO documents (
        id, sha256, filename, file_path, title, authors_json, year, venue, doi, arxiv_id, pmid, source_url,
        kind, mime_type, size_bytes, page_count, word_count, executive_summary, key_points_json,
        entities_json, tags_json, ocr_engine, embedding_model, status, error_message, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        sha256 = excluded.sha256,
        filename = excluded.filename,
        file_path = COALESCE(excluded.file_path, documents.file_path),
        title = excluded.title,
        authors_json = excluded.authors_json,
        year = excluded.year,
        venue = excluded.venue,
        doi = excluded.doi,
        arxiv_id = excluded.arxiv_id,
        pmid = excluded.pmid,
        source_url = excluded.source_url,
        kind = excluded.kind,
        mime_type = excluded.mime_type,
        size_bytes = excluded.size_bytes,
        page_count = excluded.page_count,
        word_count = excluded.word_count,
        executive_summary = excluded.executive_summary,
        key_points_json = excluded.key_points_json,
        entities_json = excluded.entities_json,
        tags_json = excluded.tags_json,
        ocr_engine = excluded.ocr_engine,
        embedding_model = excluded.embedding_model,
        status = excluded.status,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at`,
    ).run(
      docId,
      input.sha256,
      input.filename,
      input.filePath ?? null,
      input.title,
      JSON.stringify(authors),
      input.year ?? null,
      input.venue ?? null,
      input.doi ?? null,
      input.arxivId ?? null,
      input.pmid ?? null,
      input.sourceUrl ?? null,
      input.kind,
      input.mimeType,
      input.sizeBytes,
      pages.length,
      wordCount,
      input.executiveSummary ?? '',
      JSON.stringify(keyPoints),
      JSON.stringify(entities),
      JSON.stringify(tags),
      input.ocrEngine ?? 'local-parser',
      embeddingModel,
      input.status ?? 'ready',
      input.errorMessage ?? null,
      createdAt,
      now,
    );

    db.prepare('DELETE FROM document_pages WHERE doc_id = ?').run(docId);
    const insertPage = db.prepare(
      `INSERT INTO document_pages (doc_id, page_number, heading, text, width, height, word_count, has_tables, has_figures)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const p of pages) {
      insertPage.run(
        docId,
        p.pageNumber,
        p.heading ?? null,
        p.text,
        p.width ?? null,
        p.height ?? null,
        p.wordCount ?? 0,
        p.hasTables ? 1 : 0,
        p.hasFigures ? 1 : 0,
      );
    }

    db.prepare('DELETE FROM document_chunks_fts WHERE doc_id = ?').run(docId);
    db.prepare('DELETE FROM document_chunks WHERE doc_id = ?').run(docId);
    const insertChunk = db.prepare(
      `INSERT INTO document_chunks (
        id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
        char_start, char_end, is_table_chunk, bbox_json, embedding_blob, embedding_dim, embedding_model
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = db.prepare(
      `INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < chunks.length; i += 1) {
      const c = chunks[i];
      const chunkId = c.id.startsWith(`${docId}#`) ? c.id : `${docId}#c${String(i + 1).padStart(2, '0')}`;
      const bboxes: PdfBbox[] | undefined =
        c.bboxes && c.bboxes.length > 0 ? c.bboxes : c.bbox ? [c.bbox] : undefined;
      const embBlob = encodeEmbedding(c.embedding);
      const embDim = c.embedding?.length ?? 0;
      insertChunk.run(
        chunkId,
        docId,
        c.pageNumber,
        c.sectionHeading || input.title,
        Number.isFinite(c.chunkIndex) ? c.chunkIndex : i,
        c.text,
        c.tokenEstimate ?? 0,
        c.charStart ?? 0,
        c.charEnd ?? c.text.length,
        c.isTableChunk ? 1 : 0,
        bboxes ? JSON.stringify(bboxes) : null,
        embBlob,
        embDim,
        c.embeddingModel ?? (embDim > 0 ? embeddingModel : null),
      );
      insertFts.run(chunkId, docId, input.title, c.sectionHeading || input.title, c.text);
    }

    db.prepare('DELETE FROM document_tables WHERE doc_id = ?').run(docId);
    const insertTable = db.prepare(
      `INSERT INTO document_tables (id, doc_id, title, page_number, headers_json, rows_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < tables.length; i += 1) {
      const t = tables[i];
      insertTable.run(
        t.id || `tbl-${i + 1}`,
        docId,
        t.title,
        t.pageNumber,
        JSON.stringify(t.headers),
        JSON.stringify(t.rows),
      );
    }

    db.prepare('DELETE FROM document_metrics WHERE doc_id = ?').run(docId);
    const insertMetric = db.prepare(
      `INSERT INTO document_metrics (doc_id, label, value, unit, page_number, context)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const m of metrics) {
      insertMetric.run(docId, m.label, m.value, m.unit ?? null, m.pageNumber ?? null, m.context ?? null);
    }

    if (input.collectionIds && input.collectionIds.length > 0) {
      const insertColl = db.prepare(
        `INSERT OR IGNORE INTO document_collections (doc_id, collection_id, added_at) VALUES (?, ?, ?)`,
      );
      const checkColl = db.prepare('SELECT id FROM collections WHERE id = ?');
      for (const cid of input.collectionIds) {
        if (cid && checkColl.get(cid)) {
          insertColl.run(docId, cid, now);
        }
      }
    }

    if (input.councilId) {
      db.prepare(
        `INSERT OR IGNORE INTO council_documents (council_id, doc_id, linked_at) VALUES (?, ?, ?)`,
      ).run(input.councilId, docId, now);
    }
  });

  const detail = getLibraryDocumentDetail(docId, input.councilId ?? undefined);
  if (!detail) {
    throw new Error(`Failed to read back inserted library document ${docId}`);
  }
  return detail;
}

export function listLibraryDocuments(filter: ListLibraryDocumentsFilter = {}): LibraryDocumentFull[] {
  const db = getLibraryDb();
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (filter.councilId) {
    where.push('d.id IN (SELECT doc_id FROM council_documents WHERE council_id = ?)');
    params.push(filter.councilId);
  }
  if (filter.collectionId === '__unfiled__') {
    where.push('d.id NOT IN (SELECT doc_id FROM document_collections)');
  } else if (filter.collectionId) {
    where.push('d.id IN (SELECT doc_id FROM document_collections WHERE collection_id = ?)');
    params.push(filter.collectionId);
  }
  if (filter.kind) {
    where.push('LOWER(d.kind) = ?');
    params.push(filter.kind.trim().toLowerCase());
  }
  if (filter.q && filter.q.trim()) {
    const q = `%${filter.q.trim().toLowerCase()}%`;
    where.push(
      '(LOWER(d.title) LIKE ? OR LOWER(d.filename) LIKE ? OR LOWER(COALESCE(d.doi, \'\')) LIKE ? OR LOWER(d.authors_json) LIKE ? OR LOWER(d.tags_json) LIKE ?)',
    );
    params.push(q, q, q, q, q);
  }

  const sql = `SELECT d.* FROM documents d ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY d.created_at DESC`;
  const rows = db.prepare(sql).all(...params) as unknown as DocumentRow[];
  let hydrated = hydrateDocumentRows(db, rows, filter.councilId ?? 'global');

  if (filter.tag && filter.tag.trim()) {
    const targetTag = filter.tag.trim().toLowerCase();
    hydrated = hydrated.filter((doc) => doc.tags.includes(targetTag));
  }

  return hydrated;
}

export function listAllLibraryTags(): string[] {
  const db = getLibraryDb();
  const rows = db.prepare('SELECT tags_json FROM documents').all() as Array<{ tags_json: string }>;
  const tagSet = new Set<string>();
  for (const r of rows) {
    for (const t of safeJsonParse<string[]>(r.tags_json, [])) {
      const clean = String(t).trim().toLowerCase();
      if (clean) tagSet.add(clean);
    }
  }
  return Array.from(tagSet).sort();
}

export function getLibraryDocumentDetail(
  docId: string,
  preferredCouncilId?: string,
): LibraryDocumentDetailFull | null {
  const db = getLibraryDb();
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  if (!row) return null;

  const base = hydrateDocumentRows(db, [row], preferredCouncilId ?? 'global')[0];
  const pageRows = db
    .prepare(
      `SELECT page_number, heading, text, width, height, word_count, has_tables, has_figures
       FROM document_pages WHERE doc_id = ? ORDER BY page_number ASC`,
    )
    .all(docId) as Array<{
    page_number: number;
    heading: string | null;
    text: string;
    width: number | null;
    height: number | null;
    word_count: number;
    has_tables: number;
    has_figures: number;
  }>;

  const pages: LibraryPageRecord[] = pageRows.map((p) => ({
    pageNumber: p.page_number,
    heading: p.heading ?? undefined,
    text: p.text,
    width: p.width ?? undefined,
    height: p.height ?? undefined,
    wordCount: p.word_count,
    hasTables: Boolean(p.has_tables),
    hasFigures: Boolean(p.has_figures),
  }));

  const tableRows = db
    .prepare(`SELECT id, title, page_number, headers_json, rows_json FROM document_tables WHERE doc_id = ?`)
    .all(docId) as Array<{
    id: string;
    title: string;
    page_number: number;
    headers_json: string;
    rows_json: string;
  }>;
  const tables: VaultExtractedTable[] = tableRows.map((t) => ({
    id: t.id,
    title: t.title,
    pageNumber: t.page_number,
    headers: safeJsonParse<string[]>(t.headers_json, []),
    rows: safeJsonParse<string[][]>(t.rows_json, []),
  }));

  const metricRows = db
    .prepare(`SELECT label, value, unit, page_number, context FROM document_metrics WHERE doc_id = ? ORDER BY id ASC`)
    .all(docId) as Array<{
    label: string;
    value: string;
    unit: string | null;
    page_number: number | null;
    context: string | null;
  }>;
  const metrics: VaultExtractedMetric[] = metricRows.map((m) => ({
    label: m.label,
    value: m.value,
    unit: m.unit ?? undefined,
    pageNumber: m.page_number ?? undefined,
    context: m.context ?? undefined,
  }));

  const chunkRows = db
    .prepare(
      `SELECT id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
              char_start, char_end, is_table_chunk, bbox_json, embedding_dim, embedding_model
       FROM document_chunks WHERE doc_id = ? ORDER BY chunk_index ASC`,
    )
    .all(docId) as Array<{
    id: string;
    doc_id: string;
    page_number: number;
    section_heading: string;
    chunk_index: number;
    text: string;
    token_estimate: number;
    char_start: number;
    char_end: number;
    is_table_chunk: number;
    bbox_json: string | null;
    embedding_dim: number;
    embedding_model: string | null;
  }>;

  const chunks: LibraryChunkPublicRecord[] = chunkRows.map((c) => {
    const bboxes = safeJsonParse<PdfBbox[] | undefined>(c.bbox_json, undefined);
    const primaryBbox = bboxes && bboxes.length > 0 ? bboxes[0] : undefined;
    return {
      id: c.id,
      docId: c.doc_id,
      docTitle: base.title,
      pageNumber: c.page_number,
      page: c.page_number,
      sectionHeading: c.section_heading,
      chunkIndex: c.chunk_index,
      text: c.text,
      tokenEstimate: c.token_estimate,
      charStart: c.char_start,
      charEnd: c.char_end,
      isTableChunk: Boolean(c.is_table_chunk),
      bboxes,
      bbox: primaryBbox,
      hasEmbedding: c.embedding_dim > 0,
      embeddingDim: c.embedding_dim,
      embeddingModel: c.embedding_model ?? undefined,
    };
  });

  return {
    ...base,
    pages,
    tables,
    metrics,
    chunks,
  };
}

export function getLibraryDocumentFile(
  docId: string,
): { filePath: string; filename: string; mimeType: string; sizeBytes: number } | null {
  const db = getLibraryDb();
  const row = db
    .prepare('SELECT file_path, filename, mime_type, size_bytes FROM documents WHERE id = ?')
    .get(docId) as
    | { file_path: string | null; filename: string; mime_type: string; size_bytes: number }
    | undefined;
  if (!row || !row.file_path) return null;
  const resolved = resolveLibraryFilePath(row.file_path);
  if (!resolved) return null;
  return {
    filePath: resolved,
    filename: row.filename,
    mimeType: row.mime_type || 'application/octet-stream',
    sizeBytes: Number(row.size_bytes) || fs.statSync(resolved).size,
  };
}

export function updateLibraryDocumentMetadata(
  docId: string,
  patch: {
    title?: string;
    tags?: string[];
    collectionIds?: string[];
    authors?: string[];
    year?: number | null;
    venue?: string | null;
    doi?: string | null;
  },
): LibraryDocumentFull | null {
  const db = getLibraryDb();
  const existing = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextTitle = patch.title !== undefined && patch.title.trim() ? patch.title.trim() : existing.title;
  const nextTagsJson =
    patch.tags !== undefined ? JSON.stringify(normalizeTags(patch.tags)) : existing.tags_json;
  const nextAuthorsJson =
    patch.authors !== undefined
      ? JSON.stringify(patch.authors.map((a) => String(a).trim()).filter(Boolean))
      : existing.authors_json;
  const nextYear = patch.year !== undefined ? patch.year : existing.year;
  const nextVenue = patch.venue !== undefined ? patch.venue : existing.venue;
  const nextDoi = patch.doi !== undefined ? patch.doi : existing.doi;

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE documents
       SET title = ?, tags_json = ?, authors_json = ?, year = ?, venue = ?, doi = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nextTitle, nextTagsJson, nextAuthorsJson, nextYear, nextVenue, nextDoi, now, docId);

    if (nextTitle !== existing.title) {
      const existingChunks = db
        .prepare('SELECT id, section_heading, text FROM document_chunks WHERE doc_id = ?')
        .all(docId) as Array<{ id: string; section_heading: string; text: string }>;
      db.prepare('DELETE FROM document_chunks_fts WHERE doc_id = ?').run(docId);
      const ins = db.prepare(
        `INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const c of existingChunks) {
        ins.run(c.id, docId, nextTitle, c.section_heading, c.text);
      }
    }

    if (patch.collectionIds !== undefined) {
      db.prepare('DELETE FROM document_collections WHERE doc_id = ?').run(docId);
      const checkColl = db.prepare('SELECT id FROM collections WHERE id = ?');
      const insColl = db.prepare(
        'INSERT OR IGNORE INTO document_collections (doc_id, collection_id, added_at) VALUES (?, ?, ?)',
      );
      for (const cid of patch.collectionIds) {
        if (cid && checkColl.get(cid)) {
          insColl.run(docId, cid, now);
        }
      }
    }
  });

  const updatedRow = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  return updatedRow ? hydrateDocumentRows(db, [updatedRow])[0] : null;
}

export function deleteLibraryDocument(docId: string): boolean {
  const db = getLibraryDb();
  const row = db.prepare('SELECT sha256, file_path FROM documents WHERE id = ?').get(docId) as
    | { sha256: string; file_path: string | null }
    | undefined;
  if (!row) return false;

  let remainingSameFile = 0;
  runInTransaction(db, () => {
    db.prepare('DELETE FROM document_chunks_fts WHERE doc_id = ?').run(docId);
    db.prepare('DELETE FROM documents WHERE id = ?').run(docId);
    if (row.file_path) {
      const cntRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM documents WHERE file_path = ?')
        .get(row.file_path) as { cnt: number };
      remainingSameFile = Number(cntRow?.cnt) || 0;
    }
  });

  if (row.file_path && remainingSameFile === 0) {
    const abs = resolveLibraryFilePath(row.file_path);
    if (abs) {
      try {
        fs.unlinkSync(abs);
      } catch {
        // non-fatal cleanup error
      }
    }
  }
  return true;
}

export function batchDeleteLibraryDocuments(docIds: string[]): number {
  let deleted = 0;
  for (const id of new Set(docIds.filter(Boolean))) {
    if (deleteLibraryDocument(id)) deleted += 1;
  }
  return deleted;
}

export function setDocumentCouncilLink(
  docId: string,
  councilId: string,
  linked: boolean,
): LibraryDocumentFull | null {
  const db = getLibraryDb();
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  if (!row) return null;

  const now = new Date().toISOString();
  runInTransaction(db, () => {
    if (linked) {
      db.prepare('INSERT OR IGNORE INTO council_documents (council_id, doc_id, linked_at) VALUES (?, ?, ?)').run(
        councilId,
        docId,
        now,
      );
    } else {
      db.prepare('DELETE FROM council_documents WHERE council_id = ? AND doc_id = ?').run(councilId, docId);
    }
  });

  const fresh = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as unknown as DocumentRow | undefined;
  return fresh ? hydrateDocumentRows(db, [fresh], councilId)[0] ?? null : null;
}

export function unlinkOrDeleteCouncilDocument(councilId: string, docId: string): boolean {
  const db = getLibraryDb();
  const link = db
    .prepare('SELECT 1 FROM council_documents WHERE council_id = ? AND doc_id = ?')
    .get(councilId, docId);
  if (!link) return false;
  db.prepare('DELETE FROM council_documents WHERE council_id = ? AND doc_id = ?').run(councilId, docId);
  return true;
}

// ── Collections CRUD ──────────────────────────────────────────────────────────

export function listLibraryCollections(): LibraryCollection[] {
  const db = getLibraryDb();
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.color, c.parent_id, c.created_at,
              COUNT(dc.doc_id) AS document_count
       FROM collections c
       LEFT JOIN document_collections dc ON dc.collection_id = c.id
       GROUP BY c.id
       ORDER BY c.name COLLATE NOCASE ASC`,
    )
    .all() as Array<{
    id: string;
    name: string;
    color: string | null;
    parent_id: string | null;
    created_at: string;
    document_count: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color ?? undefined,
    parentId: r.parent_id ?? null,
    createdAt: r.created_at,
    documentCount: Number(r.document_count) || 0,
  }));
}

export function createLibraryCollection(params: {
  name: string;
  color?: string;
  parentId?: string | null;
}): LibraryCollection {
  const name = params.name.trim();
  if (!name) {
    throw new Error('Collection name is required.');
  }
  const db = getLibraryDb();
  const id = `col-${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const parentId =
    params.parentId && db.prepare('SELECT id FROM collections WHERE id = ?').get(params.parentId)
      ? params.parentId
      : null;

  db.prepare(
    `INSERT INTO collections (id, name, color, parent_id, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(id, name.slice(0, 80), params.color?.trim() || null, parentId, now);

  return {
    id,
    name: name.slice(0, 80),
    color: params.color?.trim() || undefined,
    parentId,
    createdAt: now,
    documentCount: 0,
  };
}

export function findOrCreateLibraryCollectionByName(name: string, parentId?: string | null): LibraryCollection {
  const clean = name.trim();
  const db = getLibraryDb();
  const existing = db
    .prepare('SELECT id, name, color, parent_id, created_at FROM collections WHERE LOWER(name) = LOWER(?) LIMIT 1')
    .get(clean) as
    | { id: string; name: string; color: string | null; parent_id: string | null; created_at: string }
    | undefined;
  if (existing) {
    const cnt = db
      .prepare('SELECT COUNT(*) AS cnt FROM document_collections WHERE collection_id = ?')
      .get(existing.id) as { cnt: number };
    return {
      id: existing.id,
      name: existing.name,
      color: existing.color ?? undefined,
      parentId: existing.parent_id ?? null,
      createdAt: existing.created_at,
      documentCount: Number(cnt?.cnt) || 0,
    };
  }
  return createLibraryCollection({ name: clean, parentId });
}

export function updateLibraryCollection(
  id: string,
  patch: { name?: string; color?: string | null; parentId?: string | null },
): LibraryCollection | null {
  const db = getLibraryDb();
  const existing = db
    .prepare('SELECT id, name, color, parent_id, created_at FROM collections WHERE id = ?')
    .get(id) as
    | { id: string; name: string; color: string | null; parent_id: string | null; created_at: string }
    | undefined;
  if (!existing) return null;

  const nextName = patch.name !== undefined && patch.name.trim() ? patch.name.trim().slice(0, 80) : existing.name;
  const nextColor = patch.color !== undefined ? patch.color : existing.color;
  const nextParentId =
    patch.parentId !== undefined && patch.parentId !== id ? patch.parentId : existing.parent_id;

  db.prepare('UPDATE collections SET name = ?, color = ?, parent_id = ? WHERE id = ?').run(
    nextName,
    nextColor,
    nextParentId,
    id,
  );

  const cnt = db
    .prepare('SELECT COUNT(*) AS cnt FROM document_collections WHERE collection_id = ?')
    .get(id) as { cnt: number };

  return {
    id,
    name: nextName,
    color: nextColor ?? undefined,
    parentId: nextParentId ?? null,
    createdAt: existing.created_at,
    documentCount: Number(cnt?.cnt) || 0,
  };
}

export function deleteLibraryCollection(id: string): boolean {
  const db = getLibraryDb();
  const res = db.prepare('DELETE FROM collections WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

// ── Chunk Embedding Maintenance ───────────────────────────────────────────────

export interface MissingEmbeddingChunk {
  chunkId: string;
  docId: string;
  docTitle: string;
  sectionHeading: string;
  text: string;
}

export function findChunksMissingEmbeddings(opts: {
  councilId?: string;
  scopedDocIds?: string[];
  limit?: number;
}): MissingEmbeddingChunk[] {
  const db = getLibraryDb();
  const where: string[] = ['c.embedding_dim = 0', "d.status = 'ready'"];
  const params: Array<string | number> = [];

  if (opts.scopedDocIds && opts.scopedDocIds.length > 0) {
    where.push(`c.doc_id IN (${opts.scopedDocIds.map(() => '?').join(',')})`);
    params.push(...opts.scopedDocIds);
  } else if (opts.councilId) {
    where.push('c.doc_id IN (SELECT doc_id FROM council_documents WHERE council_id = ?)');
    params.push(opts.councilId);
  }

  const limit = Math.max(1, Math.min(200, opts.limit ?? 36));
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT c.id AS chunk_id, c.doc_id, d.title AS doc_title, c.section_heading, c.text
       FROM document_chunks c
       JOIN documents d ON d.id = c.doc_id
       WHERE ${where.join(' AND ')}
       ORDER BY d.created_at DESC, c.chunk_index ASC
       LIMIT ?`,
    )
    .all(...params) as Array<{
    chunk_id: string;
    doc_id: string;
    doc_title: string;
    section_heading: string;
    text: string;
  }>;

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    docId: r.doc_id,
    docTitle: r.doc_title,
    sectionHeading: r.section_heading,
    text: r.text,
  }));
}

export function saveChunkEmbeddings(
  updates: Array<{ chunkId: string; docId: string; embedding: number[]; model: string }>,
): void {
  if (updates.length === 0) return;
  const db = getLibraryDb();
  runInTransaction(db, () => {
    const updChunk = db.prepare(
      `UPDATE document_chunks SET embedding_blob = ?, embedding_dim = ?, embedding_model = ? WHERE id = ?`,
    );
    const touchedDocs = new Map<string, string>();
    for (const u of updates) {
      const blob = encodeEmbedding(u.embedding);
      if (!blob) continue;
      updChunk.run(blob, u.embedding.length, u.model, u.chunkId);
      touchedDocs.set(u.docId, u.model);
    }
    const updDoc = db.prepare(`UPDATE documents SET embedding_model = ?, updated_at = ? WHERE id = ?`);
    const now = new Date().toISOString();
    for (const [docId, model] of touchedDocs.entries()) {
      updDoc.run(model, now, docId);
    }
  });
}

// ── Hybrid Retrieval (FTS5 BM25 + Float32 Vector Cosine + RRF) ───────────────

function buildFts5Query(rawQuery: string): string {
  const tokens = tokenizeForBm25(rawQuery);
  const fallbackTokens =
    tokens.length > 0
      ? tokens
      : rawQuery
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 2);
  const unique = Array.from(new Set(fallbackTokens)).slice(0, 14);
  if (unique.length === 0) return '';
  return unique.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

export interface HybridSearchLibraryParams {
  query: string;
  queryEmbedding?: number[];
  topK?: number;
  councilId?: string;
  scopedDocIds?: string[];
  collectionId?: string;
  tag?: string;
  minScore?: number;
}

export function hybridSearchLibrary(params: HybridSearchLibraryParams): {
  hits: LibrarySearchHit[];
  usedVectorSearch: boolean;
  totalIndexedChunks: number;
} {
  const db = getLibraryDb();
  const query = params.query.trim();
  const topK = Math.max(1, Math.min(30, params.topK ?? 8));
  const minScore = params.minScore ?? 0.04;

  // Determine allowed docIds based on filters
  let allowedDocIds: string[] | null = null;
  if (params.scopedDocIds && params.scopedDocIds.length > 0) {
    allowedDocIds = Array.from(new Set(params.scopedDocIds.filter(Boolean)));
  } else if (params.councilId || params.collectionId || params.tag) {
    const docs = listLibraryDocuments({
      councilId: params.councilId,
      collectionId: params.collectionId,
      tag: params.tag,
    });
    allowedDocIds = docs.map((d) => d.id);
  }

  if (allowedDocIds && allowedDocIds.length === 0) {
    return { hits: [], usedVectorSearch: false, totalIndexedChunks: 0 };
  }

  const countSql = allowedDocIds
    ? `SELECT COUNT(*) AS cnt FROM document_chunks WHERE doc_id IN (${allowedDocIds.map(() => '?').join(',')})`
    : 'SELECT COUNT(*) AS cnt FROM document_chunks';
  const totalRow = db.prepare(countSql).get(...(allowedDocIds ?? [])) as { cnt: number };
  const totalIndexedChunks = Number(totalRow?.cnt) || 0;

  if (!query || totalIndexedChunks === 0) {
    return { hits: [], usedVectorSearch: false, totalIndexedChunks };
  }

  const queryTerms = tokenizeForBm25(query);
  const queryLower = query.toLowerCase();

  // 1. Sub-10ms FTS5 BM25 retrieval
  const ftsQuery = buildFts5Query(query);
  const ftsScoreMap = new Map<string, number>();
  const ftsOrder: string[] = [];

  if (ftsQuery) {
    try {
      const ftsSql = allowedDocIds
        ? `SELECT chunk_id, bm25(document_chunks_fts, 1.8, 1.3, 1.0) AS score
           FROM document_chunks_fts
           WHERE document_chunks_fts MATCH ? AND doc_id IN (${allowedDocIds.map(() => '?').join(',')})
           ORDER BY score ASC
           LIMIT 80`
        : `SELECT chunk_id, bm25(document_chunks_fts, 1.8, 1.3, 1.0) AS score
           FROM document_chunks_fts
           WHERE document_chunks_fts MATCH ?
           ORDER BY score ASC
           LIMIT 80`;
      const ftsRows = db.prepare(ftsSql).all(ftsQuery, ...(allowedDocIds ?? [])) as Array<{
        chunk_id: string;
        score: number;
      }>;
      let maxPositive = 0;
      const rawPositives: Array<{ id: string; pos: number }> = [];
      for (const r of ftsRows) {
        const pos = Math.max(0.0001, -Number(r.score || 0));
        if (pos > maxPositive) maxPositive = pos;
        rawPositives.push({ id: r.chunk_id, pos });
      }
      for (const item of rawPositives) {
        const norm = maxPositive > 0 ? item.pos / maxPositive : 0;
        ftsScoreMap.set(item.id, norm);
        ftsOrder.push(item.id);
      }
    } catch {
      // Malformed FTS query fallback handled below
    }
  }

  // Fallback substring scan if FTS5 yielded 0 results (e.g. exact numeric/symbol token)
  if (ftsOrder.length === 0) {
    const likePattern = `%${queryLower.slice(0, 64)}%`;
    const likeSql = allowedDocIds
      ? `SELECT id FROM document_chunks WHERE LOWER(text) LIKE ? AND doc_id IN (${allowedDocIds.map(() => '?').join(',')}) LIMIT 40`
      : `SELECT id FROM document_chunks WHERE LOWER(text) LIKE ? LIMIT 40`;
    const likeRows = db.prepare(likeSql).all(likePattern, ...(allowedDocIds ?? [])) as Array<{ id: string }>;
    for (const r of likeRows) {
      ftsScoreMap.set(r.id, 0.55);
      ftsOrder.push(r.id);
    }
  }

  // 2. Vector cosine similarity scan over embedded chunks in scope
  const vecScoreMap = new Map<string, number>();
  const vecCandidates: Array<{ id: string; score: number }> = [];
  let usedVectorSearch = false;

  if (params.queryEmbedding && params.queryEmbedding.length > 0) {
    const embSql = allowedDocIds
      ? `SELECT id, embedding_blob FROM document_chunks WHERE embedding_dim = ? AND doc_id IN (${allowedDocIds.map(() => '?').join(',')})`
      : `SELECT id, embedding_blob FROM document_chunks WHERE embedding_dim = ?`;
    const embRows = db
      .prepare(embSql)
      .all(params.queryEmbedding.length, ...(allowedDocIds ?? [])) as Array<{
      id: string;
      embedding_blob: Uint8Array | null;
    }>;

    for (const r of embRows) {
      const vec = decodeEmbedding(r.embedding_blob);
      if (!vec) continue;
      const cos = Math.max(0, cosineSimilarity(params.queryEmbedding, vec));
      if (cos > 0.05) {
        vecScoreMap.set(r.id, cos);
        vecCandidates.push({ id: r.id, score: cos });
      }
    }
    vecCandidates.sort((a, b) => b.score - a.score);
    if (vecCandidates.length > 0) usedVectorSearch = true;
  }

  // 3. Reciprocal Rank Fusion (RRF)
  const candidateIds = new Set<string>([
    ...ftsOrder.slice(0, 60),
    ...vecCandidates.slice(0, 60).map((v) => v.id),
  ]);

  if (candidateIds.size === 0) {
    return { hits: [], usedVectorSearch: false, totalIndexedChunks };
  }

  const ftsRankMap = new Map<string, number>();
  ftsOrder.forEach((id, idx) => ftsRankMap.set(id, idx + 1));

  const vecRankMap = new Map<string, number>();
  vecCandidates.forEach((item, idx) => vecRankMap.set(item.id, idx + 1));

  const idList = Array.from(candidateIds);
  const chunkRows = db
    .prepare(
      `SELECT c.id, c.doc_id, c.page_number, c.section_heading, c.text, c.token_estimate,
              c.is_table_chunk, c.bbox_json,
              d.title AS doc_title, d.filename, d.kind
       FROM document_chunks c
       JOIN documents d ON d.id = c.doc_id
       WHERE c.id IN (${idList.map(() => '?').join(',')})`,
    )
    .all(...idList) as Array<{
    id: string;
    doc_id: string;
    page_number: number;
    section_heading: string;
    text: string;
    token_estimate: number;
    is_table_chunk: number;
    bbox_json: string | null;
    doc_title: string;
    filename: string;
    kind: string;
  }>;

  const K = 45;
  const maxRrf = (usedVectorSearch ? 1 / (K + 1) : 0) + 1 / (K + 1);

  const scored: LibrarySearchHit[] = [];
  for (const row of chunkRows) {
    const lexicalScore = ftsScoreMap.get(row.id) ?? 0;
    const vectorScore = vecScoreMap.get(row.id) ?? 0;
    const ftsRank = ftsRankMap.get(row.id);
    const vecRank = vecRankMap.get(row.id);

    const rrfLex = ftsRank ? 1 / (K + ftsRank) : 0;
    const rrfVec = vecRank ? 1 / (K + vecRank) : 0;
    const rrfCombined = maxRrf > 0 ? (rrfLex + rrfVec) / maxRrf : 0;

    const textLower = row.text.toLowerCase();
    const matchedTerms = Array.from(
      new Set(queryTerms.filter((t) => textLower.includes(t))),
    ).slice(0, 8);
    const phraseBoost = queryLower.length >= 6 && textLower.includes(queryLower) ? 0.14 : 0;
    const tableBoost = row.is_table_chunk && /\b(table|metric|cost|rate|percent|%|gw|mw|usd|\$|\d)\b/i.test(query) ? 0.05 : 0;

    const rawHybrid = usedVectorSearch
      ? Math.min(1, 0.45 * vectorScore + 0.35 * lexicalScore + 0.2 * rrfCombined + phraseBoost + tableBoost)
      : Math.min(1, 0.72 * lexicalScore + 0.28 * rrfCombined + phraseBoost + tableBoost);

    if (rawHybrid < minScore) continue;

    const bboxes = safeJsonParse<PdfBbox[] | undefined>(row.bbox_json, undefined);
    const primaryBbox = bboxes && bboxes.length > 0 ? bboxes[0] : undefined;

    scored.push({
      chunkId: row.id,
      docId: row.doc_id,
      docTitle: row.doc_title,
      filename: row.filename,
      kind: (row.kind as VaultDocumentKind) || 'text',
      pageNumber: row.page_number,
      page: row.page_number,
      sectionHeading: row.section_heading,
      text: row.text,
      snippet: buildHighlightedSnippet(row.text, matchedTerms, 300),
      hybridScore: Number(rawHybrid.toFixed(4)),
      score: Number(rawHybrid.toFixed(4)),
      vectorScore: Number(vectorScore.toFixed(4)),
      lexicalScore: Number(lexicalScore.toFixed(4)),
      rrfRank: 0,
      matchedTerms,
      tokenEstimate: row.token_estimate,
      isTableChunk: Boolean(row.is_table_chunk),
      bboxes,
      bbox: primaryBbox,
    });
  }

  scored.sort((a, b) => b.hybridScore - a.hybridScore);
  const top = scored.slice(0, topK).map((h, idx) => ({ ...h, rrfRank: idx + 1 }));

  return {
    hits: top,
    usedVectorSearch: Boolean(usedVectorSearch && top.some((h) => h.vectorScore > 0)),
    totalIndexedChunks,
  };
}

// ── Query History Persistence ─────────────────────────────────────────────────

export function saveVaultQueryMessage(councilId: string, message: VaultAskMessage): void {
  const db = getLibraryDb();
  const scope = councilId || '__global__';
  runInTransaction(db, () => {
    db.prepare(
      `INSERT OR REPLACE INTO vault_queries (id, council_id, payload_json, created_at) VALUES (?, ?, ?, ?)`,
    ).run(message.id, scope, JSON.stringify(message), message.createdAt);

    // Keep latest 25 queries per scope
    db.prepare(
      `DELETE FROM vault_queries
       WHERE council_id = ? AND id NOT IN (
         SELECT id FROM vault_queries WHERE council_id = ? ORDER BY created_at DESC LIMIT 25
       )`,
    ).run(scope, scope);
  });
}

export function listVaultQueryMessages(councilId: string, limit = 15): VaultAskMessage[] {
  const db = getLibraryDb();
  const scope = councilId || '__global__';
  const rows = db
    .prepare(
      `SELECT payload_json FROM vault_queries WHERE council_id = ? ORDER BY created_at DESC LIMIT ?`,
    )
    .all(scope, Math.max(1, Math.min(50, limit))) as Array<{ payload_json: string }>;

  const out: VaultAskMessage[] = [];
  for (const r of rows) {
    const parsed = safeJsonParse<VaultAskMessage | null>(r.payload_json, null);
    if (parsed) out.push(parsed);
  }
  return out;
}

// ── Seamless Migration of Legacy vault/index.json into SQLite ─────────────────

interface LegacyVaultIndex {
  version?: number;
  councilId?: string;
  updatedAt?: string;
  documents?: VaultDocumentStored[];
  recentQueries?: VaultAskMessage[];
}

export function migrateLegacyCouncilVaultIfNeeded(councilId: string): void {
  if (!councilId || councilId === '__global__' || customDbPathForTests) return;
  const db = getLibraryDb();

  const already = db
    .prepare('SELECT 1 FROM migrated_legacy_vaults WHERE council_id = ?')
    .get(councilId);
  if (already) return;

  let indexPath: string | null = null;
  try {
    const councilDir = getCouncilDir(councilId);
    indexPath = resolveSafeChildPath(councilDir, 'vault', 'index.json');
  } catch {
    return;
  }

  let legacy: LegacyVaultIndex | null = null;
  if (indexPath && fs.existsSync(indexPath)) {
    try {
      legacy = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as LegacyVaultIndex;
    } catch {
      legacy = null;
    }
  } else if (councilId === 'ai-grid-2026') {
    legacy = buildSeedVaultForAiGrid(councilId, {
      ocrModel: 'gemini-4-hydrogen',
      embeddingModel: 'gemini-embedding-2',
    });
  }

  if (legacy && Array.isArray(legacy.documents)) {
    for (const doc of legacy.documents) {
      if (!doc || !doc.id) continue;
      const existing = db.prepare('SELECT id FROM documents WHERE id = ?').get(doc.id);
      if (existing) {
        setDocumentCouncilLink(doc.id, councilId, true);
        continue;
      }
      const textFingerprint = (doc.pages ?? []).map((p) => p.text).join('\n');
      const sha256 = computeSha256(`${doc.filename}:${textFingerprint || doc.id}`);
      upsertLibraryDocument({
        id: doc.id,
        sha256,
        filename: doc.filename,
        filePath: null,
        title: doc.title,
        kind: (doc.kind as LibraryDocumentKind) || 'text',
        mimeType: doc.mimeType || 'text/plain',
        sizeBytes: doc.sizeBytes || 0,
        executiveSummary: doc.executiveSummary || '',
        keyPoints: doc.keyPoints ?? [],
        entities: doc.entities ?? [],
        tags: doc.tags ?? [],
        ocrEngine: doc.ocrEngine || 'legacy-vault',
        embeddingModel: doc.embeddingModel || 'bm25-lexical',
        status: doc.status || 'ready',
        errorMessage: doc.errorMessage ?? null,
        pages: doc.pages ?? [],
        chunks: (doc.chunks ?? []) as LibraryChunkRecord[],
        tables: doc.tables ?? [],
        metrics: doc.metrics ?? [],
        councilId,
        createdAt: doc.uploadedAt || new Date().toISOString(),
      });
    }

    for (const q of (legacy.recentQueries ?? []).slice(0, 20)) {
      if (q && q.id) {
        saveVaultQueryMessage(councilId, q);
      }
    }
  }

  db.prepare(
    'INSERT OR IGNORE INTO migrated_legacy_vaults (council_id, migrated_at) VALUES (?, ?)',
  ).run(councilId, new Date().toISOString());
}

export function migrateAllLegacyVaultsOnStartup(): void {
  if (customDbPathForTests) return;
  const root = path.resolve(process.cwd(), '.council-workspaces');
  if (!fs.existsSync(root)) return;
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'library') continue;
      const vaultFile = path.join(root, entry.name, 'vault', 'index.json');
      if (fs.existsSync(vaultFile) || entry.name === 'ai-grid-2026') {
        migrateLegacyCouncilVaultIfNeeded(entry.name);
      }
    }
  } catch {
    // non-fatal
  }
}

export function toVaultDocumentSummary(doc: LibraryDocumentFull, councilId: string): VaultDocumentSummary {
  return {
    id: doc.id,
    councilId,
    filename: doc.filename,
    title: doc.title,
    kind: (doc.kind as VaultDocumentKind) || 'text',
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    uploadedAt: doc.createdAt,
    status: doc.status,
    ocrEngine: doc.ocrEngine,
    embeddingModel: doc.embeddingModel,
    pageCount: doc.pageCount,
    wordCount: doc.wordCount,
    chunkCount: doc.chunkCount,
    embeddedChunkCount: doc.embeddedChunkCount,
    tableCount: doc.tableCount,
    metricCount: doc.metricCount,
    executiveSummary: doc.executiveSummary,
    keyPoints: doc.keyPoints,
    entities: doc.entities,
    tags: doc.tags,
    errorMessage: doc.errorMessage,
  };
}

export function toVaultDocumentDetail(
  doc: LibraryDocumentDetailFull,
  councilId: string,
): VaultDocumentDetail {
  return {
    ...toVaultDocumentSummary(doc, councilId),
    pages: doc.pages,
    tables: doc.tables,
    metrics: doc.metrics,
    chunks: doc.chunks,
  };
}
