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
  {
    version: 3,
    name: 'disagreement_analyses_v3',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS disagreement_analyses (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          claim_hash TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_disagreement_analyses_session_created
          ON disagreement_analyses (session_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_disagreement_analyses_claim_hash
          ON disagreement_analyses (claim_hash, created_at DESC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_disagreement_analyses_claim_hash;
        DROP INDEX IF EXISTS idx_disagreement_analyses_session_created;
        DROP TABLE IF EXISTS disagreement_analyses;
      `);
    },
  },
  {
    version: 4,
    name: 'term_drift_guard_v4',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tracked_terms (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          term TEXT NOT NULL,
          canonical_definition TEXT NOT NULL DEFAULT '',
          canonical_measure TEXT NOT NULL DEFAULT '',
          locked_source_doc_id TEXT,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS term_source_definitions (
          id TEXT PRIMARY KEY,
          term_id TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          citation_label TEXT NOT NULL,
          definition_text TEXT NOT NULL DEFAULT '',
          measurement_instrument TEXT NOT NULL DEFAULT '',
          compatibility TEXT NOT NULL DEFAULT 'unclear' CHECK(compatibility IN ('aligned','narrower','broader','incompatible','unclear')),
          quote TEXT NOT NULL DEFAULT '',
          page INTEGER,
          FOREIGN KEY(term_id) REFERENCES tracked_terms(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_tracked_terms_session_term
          ON tracked_terms (session_id, term);

        CREATE INDEX IF NOT EXISTS idx_term_source_definitions_term_doc
          ON term_source_definitions (term_id, doc_id);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_term_source_definitions_term_doc;
        DROP INDEX IF EXISTS idx_tracked_terms_session_term;
        DROP TABLE IF EXISTS term_source_definitions;
        DROP TABLE IF EXISTS tracked_terms;
      `);
    },
  },
  {
    version: 5,
    name: 'draft_audit_v5',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS draft_audits (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          filename TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          total_citations INTEGER NOT NULL DEFAULT 0,
          completed_citations INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','paused','completed','failed')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS draft_audit_items (
          id TEXT PRIMARY KEY,
          audit_id TEXT NOT NULL,
          order_index INTEGER NOT NULL,
          location_label TEXT NOT NULL,
          draft_sentence TEXT NOT NULL,
          raw_citation_text TEXT NOT NULL,
          resolved_doc_id TEXT,
          resolved_title TEXT,
          resolved_url TEXT,
          resolved_doi TEXT,
          resolution_source TEXT NOT NULL DEFAULT 'unresolved',
          resolution_confidence REAL NOT NULL DEFAULT 0,
          metadata_diffs_json TEXT NOT NULL DEFAULT '[]',
          verdict TEXT NOT NULL DEFAULT 'source_unavailable' CHECK(verdict IN ('supported','stretched','not_supported','cites_review_not_original','source_unavailable')),
          source_passage TEXT NOT NULL DEFAULT '',
          source_page INTEGER,
          mismatch_explanation TEXT NOT NULL DEFAULT '',
          original_source_hint TEXT,
          user_decision TEXT NOT NULL DEFAULT 'pending' CHECK(user_decision IN ('pending','confirmed_issue','dismissed','fixed')),
          user_note TEXT NOT NULL DEFAULT '',
          processed INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY(audit_id) REFERENCES draft_audits(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_draft_audits_session_updated
          ON draft_audits (session_id, updated_at DESC);

        CREATE INDEX IF NOT EXISTS idx_draft_audit_items_audit_verdict
          ON draft_audit_items (audit_id, verdict);

        CREATE INDEX IF NOT EXISTS idx_draft_audit_items_audit_order
          ON draft_audit_items (audit_id, order_index);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_draft_audit_items_audit_order;
        DROP INDEX IF EXISTS idx_draft_audit_items_audit_verdict;
        DROP INDEX IF EXISTS idx_draft_audits_session_updated;
        DROP TABLE IF EXISTS draft_audit_items;
        DROP TABLE IF EXISTS draft_audits;
      `);
    },
  },
  {
    version: 6,
    name: 'quote_guard_v6',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS library_notes (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          doc_id TEXT,
          page INTEGER,
          tag TEXT NOT NULL CHECK(tag IN ('quote','paraphrase','my_thought')),
          text TEXT NOT NULL,
          source_verbatim TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS library_shingle_index (
          doc_id TEXT NOT NULL,
          chunk_id TEXT NOT NULL,
          fingerprint INTEGER NOT NULL,
          token_offset INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS library_shingle_meta (
          doc_id TEXT PRIMARY KEY,
          content_hash TEXT NOT NULL,
          chunk_count INTEGER NOT NULL DEFAULT 0,
          shingle_count INTEGER NOT NULL DEFAULT 0,
          indexed_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_library_shingle_fingerprint
          ON library_shingle_index (fingerprint);

        CREATE INDEX IF NOT EXISTS idx_library_shingle_doc
          ON library_shingle_index (doc_id, chunk_id);

        CREATE INDEX IF NOT EXISTS idx_library_notes_session_created
          ON library_notes (session_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_library_notes_doc_page
          ON library_notes (doc_id, page);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_library_notes_doc_page;
        DROP INDEX IF EXISTS idx_library_notes_session_created;
        DROP INDEX IF EXISTS idx_library_shingle_doc;
        DROP INDEX IF EXISTS idx_library_shingle_fingerprint;
        DROP TABLE IF EXISTS library_shingle_meta;
        DROP TABLE IF EXISTS library_shingle_index;
        DROP TABLE IF EXISTS library_notes;
      `);
    },
  },
  {
    version: 7,
    name: 'project_coherence_v7',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_coherence_runs (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          chapters_hash TEXT NOT NULL,
          graph_json TEXT NOT NULL,
          issues_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_project_coherence_runs_project_created
          ON project_coherence_runs (project_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_project_coherence_runs_project_hash
          ON project_coherence_runs (project_id, chapters_hash);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_project_coherence_runs_project_hash;
        DROP INDEX IF EXISTS idx_project_coherence_runs_project_created;
        DROP TABLE IF EXISTS project_coherence_runs;
      `);
    },
  },
  {
    version: 8,
    name: 'supervisor_roundtrip_v8',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS roundtrip_imports (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          filename TEXT NOT NULL,
          reviewer_name TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          summary_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE TABLE IF NOT EXISTS roundtrip_items (
          id TEXT PRIMARY KEY,
          import_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('comment','insertion','deletion')),
          author TEXT NOT NULL DEFAULT '',
          item_date TEXT NOT NULL DEFAULT '',
          page_ref TEXT NOT NULL DEFAULT '',
          paragraph_index INTEGER NOT NULL DEFAULT 0,
          section_heading TEXT NOT NULL DEFAULT '',
          anchor_text TEXT NOT NULL DEFAULT '',
          comment_text TEXT NOT NULL DEFAULT '',
          proposed_text TEXT NOT NULL DEFAULT '',
          preserved_citations_json TEXT NOT NULL DEFAULT '[]',
          action_type TEXT NOT NULL CHECK(action_type IN ('accept','reject','answer','find_evidence')),
          triage_reason TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','accepted','rejected','answered','resolved','applied')),
          response_text TEXT NOT NULL DEFAULT '',
          linked_evidence_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY(import_id) REFERENCES roundtrip_imports(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_roundtrip_imports_session_created
          ON roundtrip_imports (session_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_roundtrip_items_import_status
          ON roundtrip_items (import_id, status);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_roundtrip_items_import_status;
        DROP INDEX IF EXISTS idx_roundtrip_imports_session_created;
        DROP TABLE IF EXISTS roundtrip_items;
        DROP TABLE IF EXISTS roundtrip_imports;
      `);
    },
  },
  {
    version: 9,
    name: 'writing_record_v9',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS writing_record_events (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          origin TEXT NOT NULL CHECK(origin IN ('typed','pasted','ai_drafted','ai_edited','imported')),
          words_added INTEGER NOT NULL DEFAULT 0,
          words_deleted INTEGER NOT NULL DEFAULT 0,
          chars_added INTEGER NOT NULL DEFAULT 0,
          section_heading TEXT NOT NULL DEFAULT '',
          model_id TEXT NOT NULL DEFAULT '',
          prompt_summary TEXT NOT NULL DEFAULT '',
          content_sha256 TEXT NOT NULL DEFAULT '',
          prev_hash TEXT NOT NULL DEFAULT '',
          chain_hash TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_writing_record_events_session_created
          ON writing_record_events (session_id, created_at ASC);

        CREATE INDEX IF NOT EXISTS idx_writing_record_events_session_origin
          ON writing_record_events (session_id, origin, created_at ASC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_writing_record_events_session_origin;
        DROP INDEX IF EXISTS idx_writing_record_events_session_created;
        DROP TABLE IF EXISTS writing_record_events;
      `);
    },
  },
  {
    version: 10,
    name: 'meta_analysis_v10',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS meta_analysis_studies (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          analysis_name TEXT NOT NULL DEFAULT 'Primary Outcome',
          effect_metric TEXT NOT NULL DEFAULT 'SMD' CHECK(effect_metric IN ('MD','SMD','logOR','logRR','precomputed')),
          doc_id TEXT,
          study_label TEXT NOT NULL,
          year INTEGER,
          raw_inputs_json TEXT NOT NULL DEFAULT '{}',
          pdf_page INTEGER,
          pdf_bbox_json TEXT,
          source_table_cell_text TEXT NOT NULL DEFAULT '',
          confirmed INTEGER NOT NULL DEFAULT 0,
          confirmed_at INTEGER,
          excluded_reason TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_meta_analysis_studies_session_analysis
          ON meta_analysis_studies (session_id, analysis_name, year ASC);

        CREATE INDEX IF NOT EXISTS idx_meta_analysis_studies_session_confirmed
          ON meta_analysis_studies (session_id, confirmed);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_meta_analysis_studies_session_confirmed;
        DROP INDEX IF EXISTS idx_meta_analysis_studies_session_analysis;
        DROP TABLE IF EXISTS meta_analysis_studies;
      `);
    },
  },
  {
    version: 11,
    name: 'draft_audit_sources_v11',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS draft_audit_sources (
          id TEXT PRIMARY KEY,
          audit_id TEXT NOT NULL,
          ref_index INTEGER NOT NULL,
          ref_key TEXT NOT NULL,
          raw_reference TEXT NOT NULL,
          parsed_title TEXT,
          parsed_authors_json TEXT NOT NULL DEFAULT '[]',
          parsed_year INTEGER,
          parsed_doi TEXT,
          parsed_pmid TEXT,
          parsed_arxiv_id TEXT,
          status TEXT NOT NULL,
          existence_verdict TEXT NOT NULL,
          existence_reason TEXT NOT NULL DEFAULT '',
          library_doc_id TEXT,
          matched_via TEXT,
          oa_source TEXT,
          oa_pdf_url TEXT,
          canonical_title TEXT,
          canonical_authors_json TEXT NOT NULL DEFAULT '[]',
          canonical_year INTEGER,
          canonical_venue TEXT,
          canonical_doi TEXT,
          citation_count_in_draft INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(audit_id) REFERENCES draft_audits(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_draft_audit_sources_audit_status
          ON draft_audit_sources (audit_id, status);

        CREATE INDEX IF NOT EXISTS idx_draft_audit_sources_audit_ref_index
          ON draft_audit_sources (audit_id, ref_index ASC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_draft_audit_sources_audit_ref_index;
        DROP INDEX IF EXISTS idx_draft_audit_sources_audit_status;
        DROP TABLE IF EXISTS draft_audit_sources;
      `);
    },
  },
  {
    version: 12,
    name: 'draft_audit_preflight_status_v12',
    up(db: DatabaseSync): void {
      const cols = db.prepare(`PRAGMA table_info(draft_audits)`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'preflight_status')) {
        db.exec(`
          ALTER TABLE draft_audits
          ADD COLUMN preflight_status TEXT NOT NULL DEFAULT 'idle';
        `);
      }
    },
    down(db: DatabaseSync): void {
      const cols = db.prepare(`PRAGMA table_info(draft_audits)`).all() as Array<{ name: string }>;
      if (cols.some((c) => c.name === 'preflight_status')) {
        db.exec(`
          ALTER TABLE draft_audits
          DROP COLUMN preflight_status;
        `);
      }
    },
  },
  {
    version: 13,
    name: 'custom_csl_styles_and_word_goals_v13',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS custom_csl_styles (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          short_title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'custom',
          citation_mode TEXT NOT NULL DEFAULT 'author-date',
          csl_xml TEXT NOT NULL,
          parsed_rules_json TEXT NOT NULL DEFAULT '{}',
          content_hash TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_custom_csl_styles_hash
          ON custom_csl_styles (content_hash);

        CREATE INDEX IF NOT EXISTS idx_custom_csl_styles_created
          ON custom_csl_styles (created_at DESC);

        CREATE TABLE IF NOT EXISTS session_writing_goals (
          session_id TEXT PRIMARY KEY,
          target_words INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP TABLE IF EXISTS session_writing_goals;
        DROP INDEX IF EXISTS idx_custom_csl_styles_created;
        DROP INDEX IF EXISTS idx_custom_csl_styles_hash;
        DROP TABLE IF EXISTS custom_csl_styles;
      `);
    },
  },
];






