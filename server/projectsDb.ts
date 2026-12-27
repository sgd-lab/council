import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { PROJECTS_DB_MIGRATIONS, runMigrations } from './dbMigrations';
import { getWorkspacesRoot } from './workspaceStore';

export const PROJECT_KINDS = [
  'thesis',
  'book',
  'paper',
  'investigation',
  'systematic_review',
] as const;

export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const DEFAULT_FEATURE_CACHE_MAX_BYTES = 150 * 1024 * 1024; // 150 MB

export interface ProjectMetadata {
  description?: string;
  targetWordCount?: number;
  authors?: string[];
  tags?: string[];
  cslStyle?: string;
  activeChapterId?: string | null;
  [key: string]: unknown;
}

export interface ProjectRecord {
  id: string;
  title: string;
  kind: ProjectKind;
  createdAt: number;
  updatedAt: number;
  metadata: ProjectMetadata;
}

export interface ProjectChapterRecord {
  id: string;
  projectId: string;
  sessionId: string;
  orderIndex: number;
  title: string;
  wordCount: number;
  contentHash: string;
  updatedAt: number;
}

export interface ProjectWithChaptersRecord extends ProjectRecord {
  chapters: ProjectChapterRecord[];
  chapterCount: number;
  totalWordCount: number;
}

export interface ScholarlyFeatureCacheEntry {
  cacheKey: string;
  feature: string;
  contentHash: string;
  payloadJson: string;
  byteSize: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface FeatureCachePruneResult {
  evictedCount: number;
  evictedBytes: number;
  remainingEntries: number;
  remainingBytes: number;
  maxBytes: number;
}

export interface FeatureCacheFeatureBreakdown {
  entries: number;
  bytes: number;
  oldestAccess: number | null;
  newestAccess: number | null;
}

export interface FeatureCacheDbStats {
  totalEntries: number;
  totalBytes: number;
  byFeature: Record<string, FeatureCacheFeatureBreakdown>;
}

export interface CreateProjectInput {
  id?: string;
  title: string;
  kind: ProjectKind;
  metadata?: ProjectMetadata;
  nowMs?: number;
}

export interface UpdateProjectInput {
  title?: string;
  kind?: ProjectKind;
  metadata?: ProjectMetadata;
  replaceMetadata?: boolean;
  nowMs?: number;
}

export interface ListProjectsOptions {
  kind?: ProjectKind;
  search?: string;
  sessionId?: string;
  limit?: number;
  offset?: number;
}

export interface AddProjectChapterInput {
  id?: string;
  sessionId: string;
  title: string;
  orderIndex?: number;
  wordCount?: number;
  content?: string;
  contentHash?: string;
  nowMs?: number;
}

export interface UpdateProjectChapterInput {
  title?: string;
  sessionId?: string;
  wordCount?: number;
  content?: string;
  contentHash?: string;
  nowMs?: number;
}

export interface AtomicContentHashUpdateInput {
  projectId?: string;
  sessionId?: string;
  content?: string;
  contentHash?: string;
  wordCount?: number;
  title?: string;
  expectedPrevHash?: string;
  nowMs?: number;
}

export interface AtomicContentHashUpdateResult {
  chapter: ProjectChapterRecord;
  changed: boolean;
  previousHash: string;
}

export class ChapterHashConflictError extends Error {
  readonly chapterId: string;
  readonly expectedHash: string;
  readonly actualHash: string;

  constructor(chapterId: string, expectedHash: string, actualHash: string) {
    super(
      `Content hash conflict on chapter "${chapterId}": expected "${expectedHash}", found "${actualHash}".`,
    );
    this.name = 'ChapterHashConflictError';
    this.chapterId = chapterId;
    this.expectedHash = expectedHash;
    this.actualHash = actualHash;
  }
}

interface ProjectRow {
  id: string;
  title: string;
  kind: ProjectKind;
  created_at: number;
  updated_at: number;
  metadata_json: string;
}

interface ChapterRow {
  id: string;
  project_id: string;
  session_id: string;
  order_index: number;
  title: string;
  word_count: number;
  content_hash: string;
  updated_at: number;
}

interface CacheRow {
  cache_key: string;
  feature: string;
  content_hash: string;
  payload_json: string;
  byte_size: number;
  created_at: number;
  last_accessed_at: number;
}

let customDbPathForTests: string | null = null;
let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;

export function getProjectsDbPath(): string {
  if (customDbPathForTests) {
    return customDbPathForTests;
  }
  return path.join(getWorkspacesRoot(), 'projects.db');
}

export function setProjectsDbPathForTests(dbPath: string | null): void {
  closeProjectsDb();
  customDbPathForTests = dbPath ? path.resolve(dbPath) : null;
}

const FEATURE_CACHE_TOUCH_THROTTLE_MS = 60_000;
const FEATURE_CACHE_MAX_PENDING_TOUCHES = 4_096;
const FEATURE_CACHE_PRUNE_BATCH_SIZE = 256;

interface FeatureCacheDbState {
  totalBytes: number;
  totalEntries: number;
  dataVersion: number;
  valid: boolean;
  pendingTouches: Map<string, number>;
  stmts: {
    getEntry: StatementSync;
    touchAccess: StatementSync;
    touchAccessMax: StatementSync;
    getByteSize: StatementSync;
    upsertEntry: StatementSync;
    deleteEntry: StatementSync;
    deleteByFeature: StatementSync;
    clearAll: StatementSync;
    sumBytes: StatementSync;
    selectLruBatch: StatementSync;
    dataVersion: StatementSync;
  };
  deleteBatchStmts: Map<number, StatementSync>;
}

const featureCacheStateByDb = new WeakMap<DatabaseSync, FeatureCacheDbState>();

function getFeatureCacheState(db: DatabaseSync): FeatureCacheDbState {
  let state = featureCacheStateByDb.get(db);
  if (!state) {
    state = {
      totalBytes: 0,
      totalEntries: 0,
      dataVersion: -1,
      valid: false,
      pendingTouches: new Map<string, number>(),
      stmts: {
        getEntry: db.prepare(
          `SELECT cache_key, feature, content_hash, payload_json, byte_size, created_at, last_accessed_at
           FROM scholarly_feature_cache
           WHERE cache_key = ?`,
        ),
        touchAccess: db.prepare(
          `UPDATE scholarly_feature_cache
           SET last_accessed_at = ?
           WHERE cache_key = ?`,
        ),
        touchAccessMax: db.prepare(
          `UPDATE scholarly_feature_cache
           SET last_accessed_at = CASE WHEN last_accessed_at < ? THEN ? ELSE last_accessed_at END
           WHERE cache_key = ?`,
        ),
        getByteSize: db.prepare(
          `SELECT byte_size FROM scholarly_feature_cache WHERE cache_key = ?`,
        ),
        upsertEntry: db.prepare(
          `INSERT INTO scholarly_feature_cache (
             cache_key, feature, content_hash, payload_json, byte_size, created_at, last_accessed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET
             feature = excluded.feature,
             content_hash = excluded.content_hash,
             payload_json = excluded.payload_json,
             byte_size = excluded.byte_size,
             created_at = excluded.created_at,
             last_accessed_at = excluded.last_accessed_at`,
        ),
        deleteEntry: db.prepare('DELETE FROM scholarly_feature_cache WHERE cache_key = ?'),
        deleteByFeature: db.prepare('DELETE FROM scholarly_feature_cache WHERE feature = ?'),
        clearAll: db.prepare('DELETE FROM scholarly_feature_cache'),
        sumBytes: db.prepare(
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total_bytes
           FROM scholarly_feature_cache`,
        ),
        selectLruBatch: db.prepare(
          `SELECT cache_key, byte_size
           FROM scholarly_feature_cache
           ORDER BY last_accessed_at ASC, created_at ASC, rowid ASC
           LIMIT ${FEATURE_CACHE_PRUNE_BATCH_SIZE}`,
        ),
        dataVersion: db.prepare('PRAGMA data_version'),
      },
      deleteBatchStmts: new Map<number, StatementSync>(),
    };
    featureCacheStateByDb.set(db, state);
  }
  return state;
}

function readDbDataVersion(state: FeatureCacheDbState): number {
  const row = state.stmts.dataVersion.get() as { data_version?: number } | undefined;
  return Number(row?.data_version ?? 0);
}

function syncFeatureCacheCountersIfNeeded(state: FeatureCacheDbState): void {
  const currentDv = readDbDataVersion(state);
  if (state.valid && state.dataVersion === currentDv) {
    return;
  }
  const agg = state.stmts.sumBytes.get() as { cnt: number; total_bytes: number } | undefined;
  state.totalEntries = Math.max(0, Number(agg?.cnt ?? 0));
  state.totalBytes = Math.max(0, Number(agg?.total_bytes ?? 0));
  state.dataVersion = currentDv;
  state.valid = true;
}

function flushPendingFeatureCacheTouchesInTx(state: FeatureCacheDbState): void {
  if (state.pendingTouches.size === 0) return;
  for (const [key, ts] of state.pendingTouches) {
    state.stmts.touchAccessMax.run(ts, ts, key);
  }
  state.pendingTouches.clear();
}

function flushPendingFeatureCacheTouches(db: DatabaseSync, state: FeatureCacheDbState): void {
  if (state.pendingTouches.size === 0) return;
  runImmediateTransaction(db, () => {
    flushPendingFeatureCacheTouchesInTx(state);
  });
}

function getBatchDeleteStmt(
  db: DatabaseSync,
  state: FeatureCacheDbState,
  count: number,
): StatementSync {
  let stmt = state.deleteBatchStmts.get(count);
  if (!stmt) {
    const placeholders = new Array<string>(count).fill('?').join(', ');
    stmt = db.prepare(`DELETE FROM scholarly_feature_cache WHERE cache_key IN (${placeholders})`);
    state.deleteBatchStmts.set(count, stmt);
  }
  return stmt;
}

export function closeProjectsDb(): void {
  if (dbInstance) {
    try {
      const state = featureCacheStateByDb.get(dbInstance);
      if (state && state.pendingTouches.size > 0) {
        flushPendingFeatureCacheTouches(dbInstance, state);
      }
    } catch {
      // ignore flush errors during teardown
    }
    try {
      dbInstance.close();
    } catch {
      // ignore close errors during teardown
    }
    dbInstance = null;
    dbInstancePath = null;
  }
}

export function getProjectsDb(): DatabaseSync {
  const targetPath = getProjectsDbPath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }

  closeProjectsDb();
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  runMigrations(db, PROJECTS_DB_MIGRATIONS);
  // Idempotent covering index for O(index-only) SUM(byte_size) and LRU eviction without reading inline payload_json blobs.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_scholarly_feature_cache_lru_cover
      ON scholarly_feature_cache (last_accessed_at ASC, created_at ASC, byte_size, cache_key);
  `);

  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

export function isValidProjectKind(value: unknown): value is ProjectKind {
  return typeof value === 'string' && (PROJECT_KINDS as readonly string[]).includes(value);
}

export function computeContentSha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function countTextWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function runImmediateTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors if SQLite already rolled back
    }
    throw err;
  }
}

function safeParseMetadata(raw: string | null | undefined): ProjectMetadata {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ProjectMetadata;
    }
  } catch {
    // fallback to empty object
  }
  return {};
}

function mapProjectRow(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    metadata: safeParseMetadata(row.metadata_json),
  };
}

function mapChapterRow(row: ChapterRow): ProjectChapterRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    orderIndex: Number(row.order_index),
    title: row.title,
    wordCount: Number(row.word_count),
    contentHash: row.content_hash,
    updatedAt: Number(row.updated_at),
  };
}

function mapCacheRow(row: CacheRow): ScholarlyFeatureCacheEntry {
  return {
    cacheKey: row.cache_key,
    feature: row.feature,
    contentHash: row.content_hash,
    payloadJson: row.payload_json,
    byteSize: Number(row.byte_size),
    createdAt: Number(row.created_at),
    lastAccessedAt: Number(row.last_accessed_at),
  };
}

function generateProjectId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return `proj-${slug || 'work'}-${crypto.randomBytes(4).toString('hex')}`;
}

function generateChapterId(): string {
  return `chap-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function sanitizeId(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120 || !/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    throw new Error(`Invalid ${label}: "${raw}".`);
  }
  return trimmed;
}

export function createProject(input: CreateProjectInput): ProjectRecord {
  const title = input.title.trim().slice(0, 240);
  if (!title) {
    throw new Error('Project title must not be empty.');
  }
  if (!isValidProjectKind(input.kind)) {
    throw new Error(
      `Invalid project kind "${String(input.kind)}". Expected one of: ${PROJECT_KINDS.join(', ')}.`,
    );
  }

  const db = getProjectsDb();
  const id = input.id ? sanitizeId(input.id, 'project id') : generateProjectId(title);
  const now = Number.isFinite(input.nowMs) ? Math.floor(input.nowMs as number) : Date.now();
  const metadata: ProjectMetadata = input.metadata ? { ...input.metadata } : {};
  const metadataJson = JSON.stringify(metadata);

  db.prepare(
    `INSERT INTO projects (id, title, kind, created_at, updated_at, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, title, input.kind, now, now, metadataJson);

  return {
    id,
    title,
    kind: input.kind,
    createdAt: now,
    updatedAt: now,
    metadata,
  };
}

export function getProjectById(projectId: string): ProjectRecord | null {
  const cleanId = projectId.trim();
  if (!cleanId) return null;
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, title, kind, created_at, updated_at, metadata_json
       FROM projects
       WHERE id = ?`,
    )
    .get(cleanId) as unknown as ProjectRow | undefined;
  return row ? mapProjectRow(row) : null;
}

export function listProjectChapters(projectId: string): ProjectChapterRecord[] {
  const cleanId = projectId.trim();
  if (!cleanId) return [];
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
       FROM project_chapters
       WHERE project_id = ?
       ORDER BY order_index ASC, updated_at ASC, id ASC`,
    )
    .all(cleanId) as unknown as ChapterRow[];
  return rows.map(mapChapterRow);
}

export function getProjectWithChapters(projectId: string): ProjectWithChaptersRecord | null {
  const project = getProjectById(projectId);
  if (!project) return null;
  const chapters = listProjectChapters(project.id);
  const totalWordCount = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
  return {
    ...project,
    chapters,
    chapterCount: chapters.length,
    totalWordCount,
  };
}

export function listProjects(options: ListProjectsOptions = {}): ProjectWithChaptersRecord[] {
  const db = getProjectsDb();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.kind) {
    if (!isValidProjectKind(options.kind)) {
      throw new Error(`Invalid project kind filter: "${String(options.kind)}".`);
    }
    clauses.push('p.kind = ?');
    params.push(options.kind);
  }

  if (options.search && options.search.trim()) {
    const escapedSearch = options.search.trim().toLowerCase().replace(/[\\%_]/g, '\\$&');
    clauses.push("LOWER(p.title) LIKE ? ESCAPE '\\'");
    params.push(`%${escapedSearch}%`);
  }

  if (options.sessionId && options.sessionId.trim()) {
    clauses.push('EXISTS (SELECT 1 FROM project_chapters c WHERE c.project_id = p.id AND c.session_id = ?)');
    params.push(options.sessionId.trim());
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 100)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));

  const projectRows = db
    .prepare(
      `SELECT p.id, p.title, p.kind, p.created_at, p.updated_at, p.metadata_json
       FROM projects p
       ${whereSql}
       ORDER BY p.updated_at DESC, p.created_at DESC, p.id ASC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as unknown as ProjectRow[];

  if (projectRows.length === 0) return [];

  const projectIds = projectRows.map((p) => p.id);
  const placeholders = projectIds.map(() => '?').join(', ');
  const chapterRows = db
    .prepare(
      `SELECT id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
       FROM project_chapters
       WHERE project_id IN (${placeholders})
       ORDER BY project_id ASC, order_index ASC, updated_at ASC, id ASC`,
    )
    .all(...projectIds) as unknown as ChapterRow[];

  const chaptersByProject = new Map<string, ProjectChapterRecord[]>();
  for (const row of chapterRows) {
    const mapped = mapChapterRow(row);
    const list = chaptersByProject.get(mapped.projectId);
    if (list) list.push(mapped);
    else chaptersByProject.set(mapped.projectId, [mapped]);
  }

  return projectRows.map((row) => {
    const project = mapProjectRow(row);
    const chapters = chaptersByProject.get(project.id) ?? [];
    const totalWordCount = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
    return {
      ...project,
      chapters,
      chapterCount: chapters.length,
      totalWordCount,
    };
  });
}

export function updateProject(
  projectId: string,
  patch: UpdateProjectInput,
): ProjectRecord | null {
  const cleanId = projectId.trim();
  if (!cleanId) return null;
  const db = getProjectsDb();

  return runImmediateTransaction(db, () => {
    const existingRow = db
      .prepare(
        `SELECT id, title, kind, created_at, updated_at, metadata_json
         FROM projects
         WHERE id = ?`,
      )
      .get(cleanId) as unknown as ProjectRow | undefined;
    if (!existingRow) return null;

    const existing = mapProjectRow(existingRow);
    let nextTitle = existing.title;
    if (patch.title !== undefined) {
      const trimmed = patch.title.trim().slice(0, 240);
      if (!trimmed) {
        throw new Error('Project title must not be empty.');
      }
      nextTitle = trimmed;
    }

    let nextKind = existing.kind;
    if (patch.kind !== undefined) {
      if (!isValidProjectKind(patch.kind)) {
        throw new Error(`Invalid project kind "${String(patch.kind)}".`);
      }
      nextKind = patch.kind;
    }

    const nextMetadata: ProjectMetadata =
      patch.metadata !== undefined
        ? patch.replaceMetadata
          ? { ...patch.metadata }
          : { ...existing.metadata, ...patch.metadata }
        : existing.metadata;

    const now = Number.isFinite(patch.nowMs) ? Math.floor(patch.nowMs as number) : Date.now();
    db.prepare(
      `UPDATE projects
       SET title = ?, kind = ?, updated_at = ?, metadata_json = ?
       WHERE id = ?`,
    ).run(nextTitle, nextKind, now, JSON.stringify(nextMetadata), cleanId);

    return {
      id: existing.id,
      title: nextTitle,
      kind: nextKind,
      createdAt: existing.createdAt,
      updatedAt: now,
      metadata: nextMetadata,
    };
  });
}

export function deleteProject(projectId: string): boolean {
  const cleanId = projectId.trim();
  if (!cleanId) return false;
  const db = getProjectsDb();
  const res = db.prepare('DELETE FROM projects WHERE id = ?').run(cleanId);
  return Number(res.changes ?? 0) > 0;
}

export function addProjectChapter(
  projectId: string,
  input: AddProjectChapterInput,
): ProjectChapterRecord {
  const cleanProjectId = projectId.trim();
  const cleanSessionId = input.sessionId.trim();
  const title = input.title.trim().slice(0, 240);

  if (!cleanProjectId) {
    throw new Error('Project ID is required.');
  }
  if (!cleanSessionId) {
    throw new Error('Chapter sessionId is required.');
  }
  if (!title) {
    throw new Error('Chapter title must not be empty.');
  }

  const db = getProjectsDb();
  const chapterId = input.id ? sanitizeId(input.id, 'chapter id') : generateChapterId();
  const now = Number.isFinite(input.nowMs) ? Math.floor(input.nowMs as number) : Date.now();
  const contentHash =
    input.contentHash !== undefined
      ? input.contentHash.trim()
      : input.content !== undefined
        ? computeContentSha256(input.content)
        : '';
  const wordCount =
    input.wordCount !== undefined
      ? Math.max(0, Math.floor(input.wordCount))
      : input.content !== undefined
        ? countTextWords(input.content)
        : 0;

  return runImmediateTransaction(db, () => {
    const projectExists = db
      .prepare('SELECT id FROM projects WHERE id = ?')
      .get(cleanProjectId) as { id?: string } | undefined;
    if (!projectExists?.id) {
      throw new Error(`Project "${cleanProjectId}" not found.`);
    }

    const existingCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM project_chapters WHERE project_id = ?')
      .get(cleanProjectId) as { cnt: number };
    const existingCount = Number(existingCountRow?.cnt ?? 0);

    let targetIndex: number;
    if (input.orderIndex !== undefined && Number.isFinite(input.orderIndex)) {
      targetIndex = Math.max(0, Math.min(existingCount, Math.floor(input.orderIndex)));
      if (targetIndex < existingCount) {
        db.prepare(
          `UPDATE project_chapters
           SET order_index = order_index + 1
           WHERE project_id = ? AND order_index >= ?`,
        ).run(cleanProjectId, targetIndex);
      }
    } else {
      targetIndex = existingCount;
    }

    db.prepare(
      `INSERT INTO project_chapters (
         id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(chapterId, cleanProjectId, cleanSessionId, targetIndex, title, wordCount, contentHash, now);

    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, cleanProjectId);

    return {
      id: chapterId,
      projectId: cleanProjectId,
      sessionId: cleanSessionId,
      orderIndex: targetIndex,
      title,
      wordCount,
      contentHash,
      updatedAt: now,
    };
  });
}

export function getProjectChapterById(chapterId: string): ProjectChapterRecord | null {
  const cleanId = chapterId.trim();
  if (!cleanId) return null;
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
       FROM project_chapters
       WHERE id = ?`,
    )
    .get(cleanId) as unknown as ChapterRow | undefined;
  return row ? mapChapterRow(row) : null;
}

export function findProjectsBySessionId(sessionId: string): ProjectWithChaptersRecord[] {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) return [];
  return listProjects({ sessionId: cleanSessionId, limit: 50 });
}

export function updateProjectChapter(
  projectId: string,
  chapterId: string,
  patch: UpdateProjectChapterInput,
): ProjectChapterRecord | null {
  const cleanProjectId = projectId.trim();
  const cleanChapterId = chapterId.trim();
  if (!cleanProjectId || !cleanChapterId) return null;

  const db = getProjectsDb();
  return runImmediateTransaction(db, () => {
    const existingRow = db
      .prepare(
        `SELECT id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
         FROM project_chapters
         WHERE id = ? AND project_id = ?`,
      )
      .get(cleanChapterId, cleanProjectId) as unknown as ChapterRow | undefined;
    if (!existingRow) return null;

    const existing = mapChapterRow(existingRow);
    let nextTitle = existing.title;
    if (patch.title !== undefined) {
      const trimmed = patch.title.trim().slice(0, 240);
      if (!trimmed) {
        throw new Error('Chapter title must not be empty.');
      }
      nextTitle = trimmed;
    }

    let nextSessionId = existing.sessionId;
    if (patch.sessionId !== undefined) {
      const trimmed = patch.sessionId.trim();
      if (!trimmed) {
        throw new Error('Chapter sessionId must not be empty.');
      }
      nextSessionId = trimmed;
    }

    const nextContentHash =
      patch.contentHash !== undefined
        ? patch.contentHash.trim()
        : patch.content !== undefined
          ? computeContentSha256(patch.content)
          : existing.contentHash;

    const nextWordCount =
      patch.wordCount !== undefined
        ? Math.max(0, Math.floor(patch.wordCount))
        : patch.content !== undefined
          ? countTextWords(patch.content)
          : existing.wordCount;

    const now = Number.isFinite(patch.nowMs) ? Math.floor(patch.nowMs as number) : Date.now();
    db.prepare(
      `UPDATE project_chapters
       SET title = ?, session_id = ?, word_count = ?, content_hash = ?, updated_at = ?
       WHERE id = ? AND project_id = ?`,
    ).run(nextTitle, nextSessionId, nextWordCount, nextContentHash, now, cleanChapterId, cleanProjectId);

    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, cleanProjectId);

    return {
      ...existing,
      title: nextTitle,
      sessionId: nextSessionId,
      wordCount: nextWordCount,
      contentHash: nextContentHash,
      updatedAt: now,
    };
  });
}

/**
 * Atomically updates a chapter's content SHA-256 hash and word count.
 * Supports optimistic concurrency checking via `expectedPrevHash` and skips redundant writes
 * when the resulting content hash, word count, and title are unchanged.
 */
export function updateChapterContentHashAtomic(
  chapterId: string,
  input: AtomicContentHashUpdateInput,
): AtomicContentHashUpdateResult | null {
  const cleanChapterId = chapterId.trim();
  if (!cleanChapterId) return null;

  const db = getProjectsDb();
  const cleanProjectId = input.projectId?.trim();
  return runImmediateTransaction(db, () => {
    const existingRow = (
      cleanProjectId
        ? db
            .prepare(
              `SELECT id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
               FROM project_chapters
               WHERE id = ? AND project_id = ?`,
            )
            .get(cleanChapterId, cleanProjectId)
        : db
            .prepare(
              `SELECT id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
               FROM project_chapters
               WHERE id = ?`,
            )
            .get(cleanChapterId)
    ) as unknown as ChapterRow | undefined;
    if (!existingRow) return null;

    const existing = mapChapterRow(existingRow);
    if (
      input.expectedPrevHash !== undefined &&
      existing.contentHash !== input.expectedPrevHash
    ) {
      throw new ChapterHashConflictError(
        cleanChapterId,
        input.expectedPrevHash,
        existing.contentHash,
      );
    }

    const nextHash =
      input.contentHash !== undefined
        ? input.contentHash.trim()
        : input.content !== undefined
          ? computeContentSha256(input.content)
          : existing.contentHash;

    const nextWordCount =
      input.wordCount !== undefined
        ? Math.max(0, Math.floor(input.wordCount))
        : input.content !== undefined
          ? countTextWords(input.content)
          : existing.wordCount;

    let nextTitle = existing.title;
    if (input.title !== undefined) {
      const trimmed = input.title.trim().slice(0, 240);
      if (!trimmed) {
        throw new Error('Chapter title must not be empty.');
      }
      nextTitle = trimmed;
    }

    let nextSessionId = existing.sessionId;
    if (input.sessionId !== undefined) {
      const trimmedSession = input.sessionId.trim();
      if (!trimmedSession) {
        throw new Error('Chapter sessionId must not be empty.');
      }
      nextSessionId = trimmedSession;
    }

    if (
      nextHash === existing.contentHash &&
      nextWordCount === existing.wordCount &&
      nextTitle === existing.title &&
      nextSessionId === existing.sessionId
    ) {
      return {
        chapter: existing,
        changed: false,
        previousHash: existing.contentHash,
      };
    }

    const now = Number.isFinite(input.nowMs) ? Math.floor(input.nowMs as number) : Date.now();
    db.prepare(
      `UPDATE project_chapters
       SET title = ?, session_id = ?, word_count = ?, content_hash = ?, updated_at = ?
       WHERE id = ? AND project_id = ?`,
    ).run(nextTitle, nextSessionId, nextWordCount, nextHash, now, cleanChapterId, existing.projectId);

    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, existing.projectId);

    return {
      chapter: {
        ...existing,
        title: nextTitle,
        sessionId: nextSessionId,
        wordCount: nextWordCount,
        contentHash: nextHash,
        updatedAt: now,
      },
      changed: true,
      previousHash: existing.contentHash,
    };
  });
}

/**
 * Atomically reorders all chapters of a project according to `orderedChapterIds`.
 * Validates that `orderedChapterIds` is an exact, duplicate-free permutation of the project's chapters.
 */
export function reorderProjectChapters(
  projectId: string,
  orderedChapterIds: readonly string[],
  nowMs?: number,
): ProjectChapterRecord[] {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId) {
    throw new Error('Project ID is required.');
  }

  const db = getProjectsDb();
  return runImmediateTransaction(db, () => {
    const projectExists = db
      .prepare('SELECT id FROM projects WHERE id = ?')
      .get(cleanProjectId) as { id?: string } | undefined;
    if (!projectExists?.id) {
      throw new Error(`Project "${cleanProjectId}" not found.`);
    }

    const currentRows = db
      .prepare(
        `SELECT id, project_id, session_id, order_index, title, word_count, content_hash, updated_at
         FROM project_chapters
         WHERE project_id = ?
         ORDER BY order_index ASC, id ASC`,
      )
      .all(cleanProjectId) as unknown as ChapterRow[];

    const existingMap = new Map(currentRows.map((row) => [row.id, mapChapterRow(row)]));
    if (orderedChapterIds.length !== existingMap.size) {
      throw new Error(
        `Chapter reorder requires all ${existingMap.size} chapter IDs, received ${orderedChapterIds.length}.`,
      );
    }

    const seen = new Set<string>();
    for (const id of orderedChapterIds) {
      if (seen.has(id)) {
        throw new Error(`Duplicate chapter ID "${id}" in reorder payload.`);
      }
      if (!existingMap.has(id)) {
        throw new Error(`Chapter "${id}" does not belong to project "${cleanProjectId}".`);
      }
      seen.add(id);
    }

    const now = Number.isFinite(nowMs) ? Math.floor(nowMs as number) : Date.now();
    const updateStmt = db.prepare(
      `UPDATE project_chapters
       SET order_index = ?, updated_at = ?
       WHERE id = ? AND project_id = ?`,
    );

    const reordered: ProjectChapterRecord[] = [];
    for (let idx = 0; idx < orderedChapterIds.length; idx += 1) {
      const id = orderedChapterIds[idx];
      updateStmt.run(idx, now, id, cleanProjectId);
      const prev = existingMap.get(id)!;
      reordered.push({
        ...prev,
        orderIndex: idx,
        updatedAt: now,
      });
    }

    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, cleanProjectId);
    return reordered;
  });
}

export function deleteProjectChapter(
  projectId: string,
  chapterId: string,
  nowMs?: number,
): boolean {
  const cleanProjectId = projectId.trim();
  const cleanChapterId = chapterId.trim();
  if (!cleanProjectId || !cleanChapterId) return false;

  const db = getProjectsDb();
  return runImmediateTransaction(db, () => {
    const res = db
      .prepare('DELETE FROM project_chapters WHERE id = ? AND project_id = ?')
      .run(cleanChapterId, cleanProjectId);
    if (Number(res.changes ?? 0) === 0) return false;

    const remaining = db
      .prepare(
        `SELECT id
         FROM project_chapters
         WHERE project_id = ?
         ORDER BY order_index ASC, id ASC`,
      )
      .all(cleanProjectId) as Array<{ id: string }>;

    const reindexStmt = db.prepare(
      'UPDATE project_chapters SET order_index = ? WHERE id = ? AND project_id = ?',
    );
    for (let i = 0; i < remaining.length; i += 1) {
      reindexStmt.run(i, remaining[i].id, cleanProjectId);
    }

    const now = Number.isFinite(nowMs) ? Math.floor(nowMs as number) : Date.now();
    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, cleanProjectId);
    return true;
  });
}

// ---------------------------------------------------------------------------
// L2 SQLite Scholarly Feature Cache & LRU Pruner
// ---------------------------------------------------------------------------

export function getFeatureCacheEntry(
  cacheKey: string,
  nowMs: number = Date.now(),
): ScholarlyFeatureCacheEntry | null {
  const cleanKey = cacheKey.trim();
  if (!cleanKey) return null;
  const db = getProjectsDb();
  const state = getFeatureCacheState(db);
  const now = Math.floor(nowMs);

  const row = state.stmts.getEntry.get(cleanKey) as unknown as CacheRow | undefined;
  if (!row) return null;

  const persistedAccess = Number(row.last_accessed_at);
  if (now - persistedAccess >= FEATURE_CACHE_TOUCH_THROTTLE_MS) {
    // Stale hit (>60s since last persisted access): persist fresh LRU timestamp without opening BEGIN IMMEDIATE.
    state.stmts.touchAccess.run(now, cleanKey);
    state.pendingTouches.delete(cleanKey);
  } else if (now > persistedAccess) {
    // Hot hit within 60s throttle window: skip write-lock UPDATE and defer timestamp in memory
    // so LRU eviction still preserves exact access ordering if pruneFeatureCache runs.
    const prevPending = state.pendingTouches.get(cleanKey) ?? 0;
    if (now > prevPending) {
      state.pendingTouches.set(cleanKey, now);
      if (state.pendingTouches.size > FEATURE_CACHE_MAX_PENDING_TOUCHES) {
        flushPendingFeatureCacheTouches(db, state);
      }
    }
  }

  return {
    ...mapCacheRow(row),
    lastAccessedAt: now,
  };
}

export function putFeatureCacheEntry(input: {
  cacheKey: string;
  feature: string;
  contentHash: string;
  payloadJson: string;
  byteSize?: number;
  nowMs?: number;
  maxBytes?: number;
  skipAutoPrune?: boolean;
}): { entry: ScholarlyFeatureCacheEntry; pruneResult?: FeatureCachePruneResult } {
  const cacheKey = input.cacheKey.trim();
  const feature = input.feature.trim();
  const contentHash = input.contentHash.trim();
  if (!cacheKey || !feature) {
    throw new Error('cacheKey and feature are required for scholarly_feature_cache.');
  }

  const now = Number.isFinite(input.nowMs) ? Math.floor(input.nowMs as number) : Date.now();
  const byteSize =
    input.byteSize !== undefined && Number.isFinite(input.byteSize) && input.byteSize >= 0
      ? Math.floor(input.byteSize)
      : Buffer.byteLength(input.payloadJson, 'utf8') + Buffer.byteLength(cacheKey, 'utf8');

  const db = getProjectsDb();
  const state = getFeatureCacheState(db);
  syncFeatureCacheCountersIfNeeded(state);

  const prevRow = state.stmts.getByteSize.get(cacheKey) as { byte_size?: number } | undefined;
  state.stmts.upsertEntry.run(cacheKey, feature, contentHash, input.payloadJson, byteSize, now, now);
  state.pendingTouches.delete(cacheKey);

  if (prevRow && prevRow.byte_size !== undefined) {
    const prevSize = Math.max(0, Number(prevRow.byte_size));
    state.totalBytes = Math.max(0, state.totalBytes - prevSize + byteSize);
  } else {
    state.totalBytes += byteSize;
    state.totalEntries += 1;
  }

  const entry: ScholarlyFeatureCacheEntry = {
    cacheKey,
    feature,
    contentHash,
    payloadJson: input.payloadJson,
    byteSize,
    createdAt: now,
    lastAccessedAt: now,
  };

  if (input.skipAutoPrune) {
    return { entry };
  }

  const maxBytes = Math.max(0, Math.floor(input.maxBytes ?? DEFAULT_FEATURE_CACHE_MAX_BYTES));
  if (state.valid && state.totalBytes <= maxBytes) {
    return {
      entry,
      pruneResult: {
        evictedCount: 0,
        evictedBytes: 0,
        remainingEntries: state.totalEntries,
        remainingBytes: state.totalBytes,
        maxBytes,
      },
    };
  }

  const pruneResult = pruneFeatureCache(maxBytes);
  return { entry, pruneResult };
}

export function deleteFeatureCacheEntry(cacheKey: string): boolean {
  const cleanKey = cacheKey.trim();
  if (!cleanKey) return false;
  const db = getProjectsDb();
  const state = getFeatureCacheState(db);
  state.pendingTouches.delete(cleanKey);
  const res = state.stmts.deleteEntry.run(cleanKey);
  const changed = Number(res.changes ?? 0) > 0;
  if (changed) {
    state.valid = false;
  }
  return changed;
}

export function clearFeatureCache(feature?: string): number {
  const db = getProjectsDb();
  const state = getFeatureCacheState(db);
  if (feature && feature.trim()) {
    const res = state.stmts.deleteByFeature.run(feature.trim());
    const changes = Number(res.changes ?? 0);
    if (changes > 0) {
      state.valid = false;
    }
    return changes;
  }
  const res = state.stmts.clearAll.run();
  state.pendingTouches.clear();
  state.totalBytes = 0;
  state.totalEntries = 0;
  state.dataVersion = readDbDataVersion(state);
  state.valid = true;
  return Number(res.changes ?? 0);
}

/**
 * Evicts least-recently-accessed rows from `scholarly_feature_cache` until total
 * stored `byte_size` fits within `maxBytes` (default 150 MB).
 */
export function pruneFeatureCache(
  maxBytes: number = DEFAULT_FEATURE_CACHE_MAX_BYTES,
): FeatureCachePruneResult {
  const budget = Math.max(0, Math.floor(maxBytes));
  const db = getProjectsDb();
  const state = getFeatureCacheState(db);

  syncFeatureCacheCountersIfNeeded(state);
  if (state.valid && state.totalBytes <= budget) {
    return {
      evictedCount: 0,
      evictedBytes: 0,
      remainingEntries: state.totalEntries,
      remainingBytes: state.totalBytes,
      maxBytes: budget,
    };
  }

  try {
    return runImmediateTransaction(db, () => {
      const agg = state.stmts.sumBytes.get() as { cnt: number; total_bytes: number };

      let remainingEntries = Math.max(0, Number(agg?.cnt ?? 0));
      let remainingBytes = Math.max(0, Number(agg?.total_bytes ?? 0));

      if (remainingBytes <= budget) {
        state.totalEntries = remainingEntries;
        state.totalBytes = remainingBytes;
        state.dataVersion = readDbDataVersion(state);
        state.valid = true;
        return {
          evictedCount: 0,
          evictedBytes: 0,
          remainingEntries,
          remainingBytes,
          maxBytes: budget,
        };
      }

      // Flush deferred hot-read touches inside the eviction tx so LRU order is exact.
      flushPendingFeatureCacheTouchesInTx(state);

      let evictedCount = 0;
      let evictedBytes = 0;

      while (remainingBytes > budget && remainingEntries > 0) {
        const candidates = state.stmts.selectLruBatch.all() as Array<{
          cache_key: string;
          byte_size: number;
        }>;
        if (candidates.length === 0) break;

        const keysToDelete: string[] = [];
        for (const row of candidates) {
          if (remainingBytes <= budget) break;
          keysToDelete.push(row.cache_key);
          const sz = Math.max(0, Number(row.byte_size ?? 0));
          remainingBytes = Math.max(0, remainingBytes - sz);
          remainingEntries = Math.max(0, remainingEntries - 1);
          evictedCount += 1;
          evictedBytes += sz;
        }

        if (keysToDelete.length === 0) break;
        const batchDelete = getBatchDeleteStmt(db, state, keysToDelete.length);
        batchDelete.run(...keysToDelete);
      }

      state.totalEntries = remainingEntries;
      state.totalBytes = remainingBytes;
      state.dataVersion = readDbDataVersion(state);
      state.valid = true;

      return {
        evictedCount,
        evictedBytes,
        remainingEntries,
        remainingBytes,
        maxBytes: budget,
      };
    });
  } catch (err) {
    state.valid = false;
    throw err;
  }
}

export function getFeatureCacheStats(): FeatureCacheDbStats {
  const db = getProjectsDb();
  const state = getFeatureCacheState(db);
  if (state.pendingTouches.size > 0) {
    flushPendingFeatureCacheTouches(db, state);
  }
  const rows = db
    .prepare(
      `SELECT
         feature,
         COUNT(*) AS cnt,
         COALESCE(SUM(byte_size), 0) AS total_bytes,
         MIN(last_accessed_at) AS oldest_access,
         MAX(last_accessed_at) AS newest_access
       FROM scholarly_feature_cache
       GROUP BY feature
       ORDER BY feature ASC`,
    )
    .all() as Array<{
    feature: string;
    cnt: number;
    total_bytes: number;
    oldest_access: number | null;
    newest_access: number | null;
  }>;

  let totalEntries = 0;
  let totalBytes = 0;
  const byFeature: Record<string, FeatureCacheFeatureBreakdown> = {};

  for (const row of rows) {
    const entries = Number(row.cnt ?? 0);
    const bytes = Number(row.total_bytes ?? 0);
    totalEntries += entries;
    totalBytes += bytes;
    byFeature[row.feature] = {
      entries,
      bytes,
      oldestAccess: row.oldest_access !== null ? Number(row.oldest_access) : null,
      newestAccess: row.newest_access !== null ? Number(row.newest_access) : null,
    };
  }

  state.totalEntries = totalEntries;
  state.totalBytes = totalBytes;
  state.dataVersion = readDbDataVersion(state);
  state.valid = true;

  return {
    totalEntries,
    totalBytes,
    byFeature,
  };
}
