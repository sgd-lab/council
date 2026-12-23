import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface SchemaMigration {
  version: number;
  name: string;
  up(db: DatabaseSync): void;
  down(db: DatabaseSync): void;
}

export interface AppliedMigrationRecord {
  version: number;
  name: string;
  appliedAt: string;
  checksum: string;
}

export interface MigrationRunResult {
  fromVersion: number;
  toVersion: number;
  applied: number[];
}

export interface MigrationRollbackResult {
  fromVersion: number;
  toVersion: number;
  rolledBack: number[];
}

export function computeMigrationChecksum(migration: SchemaMigration): string {
  return crypto
    .createHash('sha256')
    .update(`${migration.version}:${migration.name}:${migration.up.toString()}:${migration.down.toString()}`)
    .digest('hex');
}

export function ensureMigrationsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      checksum TEXT NOT NULL
    );
  `);
}

export function getSchemaUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

export function setSchemaUserVersion(db: DatabaseSync, version: number): void {
  if (!Number.isInteger(version) || version < 0) {
    throw new Error(`Invalid schema user_version: ${version}`);
  }
  db.exec(`PRAGMA user_version = ${version}`);
}

export function getAppliedMigrations(db: DatabaseSync): AppliedMigrationRecord[] {
  ensureMigrationsTable(db);
  const rows = db
    .prepare(
      `SELECT version, name, applied_at, checksum
       FROM schema_migrations
       ORDER BY version ASC`,
    )
    .all() as Array<{
    version: number;
    name: string;
    applied_at: string;
    checksum: string;
  }>;
  return rows.map((r) => ({
    version: Number(r.version),
    name: r.name,
    appliedAt: r.applied_at,
    checksum: r.checksum,
  }));
}

function validateAndSortMigrations(migrations: readonly SchemaMigration[]): SchemaMigration[] {
  const seen = new Set<number>();
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  for (const m of sorted) {
    if (!Number.isInteger(m.version) || m.version < 1) {
      throw new Error(`Migration version must be a positive integer, got ${m.version} (${m.name}).`);
    }
    if (seen.has(m.version)) {
      throw new Error(`Duplicate migration version detected: ${m.version}.`);
    }
    if (!m.name || !m.name.trim()) {
      throw new Error(`Migration v${m.version} must have a non-empty name.`);
    }
    seen.add(m.version);
  }
  return sorted;
}

function execInImmediateTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure if transaction was already closed by SQLite
    }
    throw err;
  }
}

export function runMigrations(
  db: DatabaseSync,
  migrations: readonly SchemaMigration[],
  targetVersion?: number,
): MigrationRunResult {
  const sorted = validateAndSortMigrations(migrations);
  ensureMigrationsTable(db);

  const fromVersion = getSchemaUserVersion(db);
  const maxAvailable = sorted.length > 0 ? sorted[sorted.length - 1].version : 0;
  const effectiveTarget = targetVersion === undefined ? maxAvailable : targetVersion;

  if (!Number.isInteger(effectiveTarget) || effectiveTarget < 0) {
    throw new Error(`Invalid target migration version: ${effectiveTarget}`);
  }
  if (effectiveTarget < fromVersion) {
    throw new Error(
      `Target version ${effectiveTarget} is lower than current user_version ${fromVersion}; use rollbackMigrations instead.`,
    );
  }

  const pending = sorted.filter((m) => m.version > fromVersion && m.version <= effectiveTarget);
  const applied: number[] = [];

  for (const migration of pending) {
    const checksum = computeMigrationChecksum(migration);
    const expectedPrev = getSchemaUserVersion(db);
    execInImmediateTransaction(db, () => {
      const currentInside = getSchemaUserVersion(db);
      if (currentInside !== expectedPrev) {
        throw new Error(
          `Concurrent schema version change detected before v${migration.version}: expected ${expectedPrev}, got ${currentInside}.`,
        );
      }
      migration.up(db);
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at, checksum)
         VALUES (?, ?, ?, ?)`,
      ).run(migration.version, migration.name.trim(), new Date().toISOString(), checksum);
      setSchemaUserVersion(db, migration.version);
    });
    applied.push(migration.version);
  }

  return {
    fromVersion,
    toVersion: getSchemaUserVersion(db),
    applied,
  };
}

export function rollbackMigrations(
  db: DatabaseSync,
  migrations: readonly SchemaMigration[],
  targetVersion: number,
): MigrationRollbackResult {
  const sorted = validateAndSortMigrations(migrations);
  if (!Number.isInteger(targetVersion) || targetVersion < 0) {
    throw new Error(`Invalid rollback target version: ${targetVersion}`);
  }

  ensureMigrationsTable(db);
  const fromVersion = getSchemaUserVersion(db);
  if (targetVersion > fromVersion) {
    throw new Error(
      `Rollback target version ${targetVersion} is higher than current user_version ${fromVersion}.`,
    );
  }
  if (targetVersion === fromVersion) {
    return { fromVersion, toVersion: fromVersion, rolledBack: [] };
  }

  const toRollback = sorted
    .filter((m) => m.version <= fromVersion && m.version > targetVersion)
    .sort((a, b) => b.version - a.version);

  const migrationMap = new Map(sorted.map((m) => [m.version, m]));
  const appliedVersions = getAppliedMigrations(db)
    .map((m) => m.version)
    .filter((v) => v <= fromVersion && v > targetVersion)
    .sort((a, b) => b - a);

  for (const v of appliedVersions) {
    if (!migrationMap.has(v)) {
      throw new Error(`Cannot rollback applied migration v${v}: definition missing.`);
    }
  }

  const rolledBack: number[] = [];
  for (const migration of toRollback) {
    execInImmediateTransaction(db, () => {
      migration.down(db);
      db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(migration.version);
      const remaining = db
        .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM schema_migrations')
        .get() as { max_ver?: number } | undefined;
      const nextVer = Math.max(0, Number(remaining?.max_ver ?? 0));
      setSchemaUserVersion(db, nextVer);
    });
    rolledBack.push(migration.version);
  }

  // If schema_migrations had no rows left above targetVersion, align user_version cleanly.
  if (getSchemaUserVersion(db) !== targetVersion) {
    const remaining = getAppliedMigrations(db);
    const highest = remaining.length > 0 ? remaining[remaining.length - 1].version : 0;
    if (highest <= targetVersion) {
      setSchemaUserVersion(db, targetVersion);
    }
  }

  return {
    fromVersion,
    toVersion: getSchemaUserVersion(db),
    rolledBack,
  };
}

export const PROJECTS_DB_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'projects_chapters_and_scholarly_feature_cache_v1',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('thesis','book','paper','investigation','systematic_review')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          metadata_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE TABLE IF NOT EXISTS project_chapters (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          order_index INTEGER NOT NULL,
          title TEXT NOT NULL,
          word_count INTEGER NOT NULL DEFAULT 0,
          content_hash TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL,
          FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS scholarly_feature_cache (
          cache_key TEXT PRIMARY KEY,
          feature TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          byte_size INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          last_accessed_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_projects_updated_at
          ON projects (updated_at DESC);

        CREATE INDEX IF NOT EXISTS idx_project_chapters_project_order
          ON project_chapters (project_id, order_index);

        CREATE INDEX IF NOT EXISTS idx_project_chapters_session_id
          ON project_chapters (session_id);

        CREATE INDEX IF NOT EXISTS idx_scholarly_feature_cache_feature_accessed
          ON scholarly_feature_cache (feature, last_accessed_at);

        CREATE INDEX IF NOT EXISTS idx_scholarly_feature_cache_last_accessed
          ON scholarly_feature_cache (last_accessed_at ASC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_scholarly_feature_cache_last_accessed;
        DROP INDEX IF EXISTS idx_scholarly_feature_cache_feature_accessed;
        DROP INDEX IF EXISTS idx_project_chapters_session_id;
        DROP INDEX IF EXISTS idx_project_chapters_project_order;
        DROP INDEX IF EXISTS idx_projects_updated_at;
        DROP TABLE IF EXISTS scholarly_feature_cache;
        DROP TABLE IF EXISTS project_chapters;
        DROP TABLE IF EXISTS projects;
      `);
    },
  },
  {
    version: 2,
    name: 'novelty_analyses_v2',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS novelty_analyses (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          idea_hash TEXT NOT NULL,
          report_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_novelty_analyses_session_created
          ON novelty_analyses (session_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_novelty_analyses_idea_hash
          ON novelty_analyses (idea_hash, created_at DESC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_novelty_analyses_idea_hash;
        DROP INDEX IF EXISTS idx_novelty_analyses_session_created;
        DROP TABLE IF EXISTS novelty_analyses;
      `);
    },
  },
];


