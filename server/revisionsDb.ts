import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ReportRevisionSnapshot } from '../src/council/types';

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
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS report_revisions (
      id TEXT PRIMARY KEY,
      council_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      markdown TEXT NOT NULL,
      label TEXT NOT NULL,
      author TEXT NOT NULL,
      word_count INTEGER NOT NULL,
      summary TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_report_revisions_council
      ON report_revisions (council_id, created_at DESC, revision DESC);
  `);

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

/**
 * Lists immutable revision snapshots for a council session, newest first.
 */
export function listReportRevisions(councilId: string, limit = 100): ReportRevisionSnapshot[] {
  const db = getRevisionsDb();
  const safeLimit = Math.max(1, Math.min(500, limit));
  const rows = db
    .prepare(
      `SELECT id, council_id, revision, markdown, label, author, word_count, summary, created_at
       FROM report_revisions
       WHERE council_id = ?
       ORDER BY created_at DESC, revision DESC, rowid DESC
       LIMIT ?`,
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
