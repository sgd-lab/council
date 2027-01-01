import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ReportRevisionSnapshot,
  RevisionCompareMeta,
  RevisionCompareResult,
} from '../src/council/types';
import { computeLineDiff } from '../src/council/diffEngine';
import { runMigrations, type SchemaMigration } from './dbMigrations';

function ensureRevisionsPerfIndexes(db: DatabaseSync): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_report_revisions_council_meta
      ON report_revisions (council_id, created_at DESC, revision DESC, id, label, author, word_count, summary);
    CREATE INDEX IF NOT EXISTS idx_report_revisions_council_rev_created
      ON report_revisions (council_id, revision, created_at);
  `);
}

export const REVISIONS_DB_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'baseline_revisions_schema_v1',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS report_revisions (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          markdown TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          author TEXT NOT NULL,
          word_count INTEGER NOT NULL,
          summary TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_report_revisions_council
          ON report_revisions (council_id, created_at DESC, revision DESC);
      `);
      // Idempotent guard if a legacy v0 table existed without label/summary columns.
      const cols = db
        .prepare('PRAGMA table_info(report_revisions)')
        .all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has('label')) {
        db.exec("ALTER TABLE report_revisions ADD COLUMN label TEXT NOT NULL DEFAULT ''");
      }
      if (!colNames.has('summary')) {
        db.exec('ALTER TABLE report_revisions ADD COLUMN summary TEXT');
      }
      ensureRevisionsPerfIndexes(db);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_report_revisions_council_rev_created;
        DROP INDEX IF EXISTS idx_report_revisions_council_meta;
        DROP INDEX IF EXISTS idx_report_revisions_council;
        DROP TABLE IF EXISTS report_revisions;
      `);
    },
  },
];

const DEFAULT_REVISIONS_DB_PATH = path.resolve(
  process.cwd(),
  '.council-workspaces',
  'revisions.db',
);

let customDbPathForTests: string | null = null;
let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;

export function getRevisionsDbPath(): string {
  return customDbPathForTests ?? DEFAULT_REVISIONS_DB_PATH;
}

export function setRevisionsDbPathForTests(dbPath: string | null): void {
  closeRevisionsDb();
  customDbPathForTests = dbPath ? path.resolve(dbPath) : null;
}

export function closeRevisionsDb(): void {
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

export function getRevisionsDb(): DatabaseSync {
  const targetPath = getRevisionsDbPath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }

  closeRevisionsDb();
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const db = new DatabaseSync(targetPath);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -16384;
      PRAGMA mmap_size = 67108864;
    `);
    runMigrations(db, REVISIONS_DB_MIGRATIONS);
    ensureRevisionsPerfIndexes(db);
  } catch (err) {
    try {
      db.close();
    } catch {
      void 0;
    }
    throw err;
  }

  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

function countWords(markdown: string): number {
  const trimmed = markdown.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

interface RevisionRow {
  id: string;
  council_id: string;
  revision: number;
  markdown: string;
  label: string;
  author: string;
  word_count: number;
  summary: string | null;
  created_at: string;
}

function mapRow(row: RevisionRow): ReportRevisionSnapshot {
  return {
    id: row.id,
    councilId: row.council_id,
    revision: row.revision,
    markdown: row.markdown,
    label: row.label,
    author: row.author,
    wordCount: row.word_count,
    summary: row.summary ?? undefined,
    createdAt: row.created_at,
  };
}

/**
 * Persists an immutable Markdown revision snapshot in `.council-workspaces/revisions.db`.
 */
export function saveReportRevisionSnapshot(params: {
  councilId: string;
  revision: number;
  markdown: string;
  label?: string;
  author?: string;
  summary?: string;
}): ReportRevisionSnapshot {
  const db = getRevisionsDb();
  const id = `rev-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = new Date().toISOString();
  const wordCount = countWords(params.markdown);
  const label = (params.label || `Revision ${params.revision}`).trim().slice(0, 120);
  const author = (params.author || 'system').trim().slice(0, 80);
  const summary = params.summary?.trim().slice(0, 300) || null;

  db.prepare(
    `INSERT INTO report_revisions (id, council_id, revision, markdown, label, author, word_count, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.councilId,
    params.revision,
    params.markdown,
    label,
    author,
    wordCount,
    summary,
    createdAt,
  );

  return {
    id,
    councilId: params.councilId,
    revision: params.revision,
    markdown: params.markdown,
    label,
    author,
    wordCount,
    summary: summary ?? undefined,
    createdAt,
  };
}

interface RevisionMetaRow {
  id: string;
  council_id: string;
  revision: number;
  label: string;
  author: string;
  word_count: number;
  summary: string | null;
  created_at: string;
}

export type ReportRevisionMeta = Omit<ReportRevisionSnapshot, 'markdown'>;

function mapMetaRow(row: RevisionMetaRow): ReportRevisionMeta {
  return {
    id: row.id,
    councilId: row.council_id,
    revision: row.revision,
    label: row.label,
    author: row.author,
    wordCount: row.word_count,
    summary: row.summary ?? undefined,
    createdAt: row.created_at,
  };
}

/**
 * Lists metadata-only revision entries for a council session via a covering index
 * without touching inline markdown blobs.
 */
export function listReportRevisionMeta(councilId: string, limit = 100): ReportRevisionMeta[] {
  const db = getRevisionsDb();
  const safeLimit = Math.max(1, Math.min(500, limit));
  const rows = db
    .prepare(
      `SELECT id, council_id, revision, label, author, word_count, summary, created_at
       FROM report_revisions
       WHERE council_id = ?
       ORDER BY created_at DESC, revision DESC, rowid DESC
       LIMIT ?`,
    )
    .all(councilId, safeLimit) as unknown as RevisionMetaRow[];

  return rows.map(mapMetaRow);
}

/**
 * Lists immutable revision snapshots for a council session, newest first.
 * Pass `{ includeMarkdown: false }` to serve purely from the covering metadata index
 * without reading large inline markdown blobs.
 */
export function listReportRevisions(
  councilId: string,
  limit = 100,
  options?: { includeMarkdown?: boolean },
): ReportRevisionSnapshot[] {
  if (options?.includeMarkdown === false) {
    return listReportRevisionMeta(councilId, limit).map((meta) => ({
      ...meta,
      markdown: '',
    }));
  }

  const db = getRevisionsDb();
  const safeLimit = Math.max(1, Math.min(500, limit));
  // Select the top N rowids using the covering metadata index first so SQLite never
  // copies discarded large markdown blobs into a temp B-tree sort.
  const rows = db
    .prepare(
      `WITH top_revs AS (
         SELECT rowid AS rid, created_at, revision
         FROM report_revisions
         WHERE council_id = ?
         ORDER BY created_at DESC, revision DESC, rowid DESC
         LIMIT ?
       )
       SELECT r.id, r.council_id, r.revision, r.markdown, r.label, r.author, r.word_count, r.summary, r.created_at
       FROM top_revs t
       JOIN report_revisions r ON r.rowid = t.rid
       ORDER BY t.created_at DESC, t.revision DESC, t.rid DESC`,
    )
    .all(councilId, safeLimit) as unknown as RevisionRow[];

  return rows.map(mapRow);
}

/**
 * Retrieves a single immutable revision snapshot by councilId and revision snapshot id.
 */
export function getReportRevisionById(
  councilId: string,
  revId: string,
): ReportRevisionSnapshot | null {
  const db = getRevisionsDb();
  const row = db
    .prepare(
      `SELECT id, council_id, revision, markdown, label, author, word_count, summary, created_at
       FROM report_revisions
       WHERE council_id = ? AND id = ?`,
    )
    .get(councilId, revId) as unknown as RevisionRow | undefined;

  return row ? mapRow(row) : null;
}

/**
 * Deletes all revision snapshots belonging to a deleted council session.
 */
export function deleteCouncilRevisions(councilId: string): number {
  const db = getRevisionsDb();
  const res = db
    .prepare(`DELETE FROM report_revisions WHERE council_id = ?`)
    .run(councilId);
  return Number(res.changes ?? 0);
}

/**
 * Resolves a revision snapshot by exact snapshot id first, or latest row matching an integer revision number.
 */
export function resolveRevisionSnapshot(
  councilId: string,
  revisionOrId: string | number,
): ReportRevisionSnapshot | null {
  const cleanCouncil = councilId.trim();
  const rawKey = String(revisionOrId).trim();
  if (!cleanCouncil || !rawKey) return null;

  const byId = getReportRevisionById(cleanCouncil, rawKey);
  if (byId) return byId;

  if (/^\d+$/.test(rawKey)) {
    const revNum = Number(rawKey);
    const db = getRevisionsDb();
    const row = db
      .prepare(
        `SELECT id, council_id, revision, markdown, label, author, word_count, summary, created_at
         FROM report_revisions
         WHERE council_id = ? AND revision = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(cleanCouncil, revNum) as unknown as RevisionRow | undefined;
    return row ? mapRow(row) : null;
  }

  return null;
}

/**
 * Updates the human-readable label on an existing revision snapshot (matched by snapshot id or revision number).
 */
export function labelRevisionSnapshot(
  councilId: string,
  revisionOrId: string | number,
  label: string,
): ReportRevisionSnapshot | null {
  const cleanLabel = label.trim().slice(0, 120);
  if (!cleanLabel) {
    throw new Error('Snapshot label must not be empty.');
  }
  const target = resolveRevisionSnapshot(councilId, revisionOrId);
  if (!target) return null;
  const db = getRevisionsDb();
  db.prepare(`UPDATE report_revisions SET label = ? WHERE council_id = ? AND id = ?`).run(
    cleanLabel,
    councilId.trim(),
    target.id,
  );
  return {
    ...target,
    label: cleanLabel,
  };
}

function toCompareMeta(snap: ReportRevisionSnapshot): RevisionCompareMeta {
  return {
    id: snap.id,
    revision: snap.revision,
    label: snap.label,
    author: snap.author,
    wordCount: snap.wordCount,
    ...(snap.summary ? { summary: snap.summary } : {}),
    createdAt: snap.createdAt,
  };
}

/**
 * Compares two revision snapshots (by id or revision number) using Myers/patience-safe line diffing.
 */
export function compareRevisions(
  councilId: string,
  fromRev: string | number,
  toRev: string | number,
): RevisionCompareResult | null {
  const fromSnap = resolveRevisionSnapshot(councilId, fromRev);
  const toSnap = resolveRevisionSnapshot(councilId, toRev);
  if (!fromSnap || !toSnap) return null;

  const diff = computeLineDiff(fromSnap.markdown, toSnap.markdown);
  return {
    fromMeta: toCompareMeta(fromSnap),
    toMeta: toCompareMeta(toSnap),
    addedLines: diff.addedLines,
    removedLines: diff.removedLines,
    unchangedLines: diff.unchangedLines,
    hunks: diff.hunks,
    lines: diff.lines,
    sectionChanges: diff.sectionChanges,
    algorithm: diff.algorithm,
  };
}
