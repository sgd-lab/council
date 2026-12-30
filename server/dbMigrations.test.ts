import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  getAppliedMigrations,
  getSchemaUserVersion,
  rollbackMigrations,
  runMigrations,
  type SchemaMigration,
} from './dbMigrations';
import { CHATS_DB_MIGRATIONS } from './chatsDb';
import { DISCOVERY_AUDIT_DB_MIGRATIONS } from './discoveryAuditLog';
import { LIBRARY_DB_MIGRATIONS } from './libraryDb';
import { REVISIONS_DB_MIGRATIONS } from './revisionsDb';

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

describe('dbMigrations runner', () => {
  it('applies migrations sequentially, records schema_migrations checksums, and rolls back cleanly', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');

    const migrations: SchemaMigration[] = [
      {
        version: 1,
        name: 'create_alpha',
        up(conn) {
          conn.exec('CREATE TABLE alpha (id INTEGER PRIMARY KEY, label TEXT NOT NULL);');
        },
        down(conn) {
          conn.exec('DROP TABLE IF EXISTS alpha;');
        },
      },
      {
        version: 2,
        name: 'create_beta_with_fk',
        up(conn) {
          conn.exec(
            'CREATE TABLE beta (id INTEGER PRIMARY KEY, alpha_id INTEGER NOT NULL REFERENCES alpha(id) ON DELETE CASCADE);',
          );
        },
        down(conn) {
          conn.exec('DROP TABLE IF EXISTS beta;');
        },
      },
    ];

    try {
      const up1 = runMigrations(db, migrations, 1);
      assert.equal(up1.fromVersion, 0);
      assert.equal(up1.toVersion, 1);
      assert.deepEqual(up1.applied, [1]);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'alpha'), true);
      assert.equal(tableExists(db, 'beta'), false);

      // Re-running to same version is idempotent.
      const noop = runMigrations(db, migrations, 1);
      assert.deepEqual(noop.applied, []);

      // Apply v2.
      const up2 = runMigrations(db, migrations);
      assert.equal(up2.fromVersion, 1);
      assert.equal(up2.toVersion, 2);
      assert.deepEqual(up2.applied, [2]);
      assert.equal(tableExists(db, 'beta'), true);

      const applied = getAppliedMigrations(db);
      assert.equal(applied.length, 2);
      assert.equal(applied[0].name, 'create_alpha');
      assert.equal(applied[1].name, 'create_beta_with_fk');
      assert.equal(applied[0].checksum.length, 64);

      // Roll back to v1.
      const rb1 = rollbackMigrations(db, migrations, 1);
      assert.equal(rb1.fromVersion, 2);
      assert.equal(rb1.toVersion, 1);
      assert.deepEqual(rb1.rolledBack, [2]);
      assert.equal(tableExists(db, 'alpha'), true);
      assert.equal(tableExists(db, 'beta'), false);
      assert.equal(getAppliedMigrations(db).length, 1);

      // Roll back to v0.
      const rb0 = rollbackMigrations(db, migrations, 0);
      assert.equal(rb0.toVersion, 0);
      assert.deepEqual(rb0.rolledBack, [1]);
      assert.equal(tableExists(db, 'alpha'), false);
      assert.equal(getAppliedMigrations(db).length, 0);
    } finally {
      db.close();
    }
  });

  it('rolls back atomically when an up() migration throws mid-way', () => {
    const db = new DatabaseSync(':memory:');
    const migrations: SchemaMigration[] = [
      {
        version: 1,
        name: 'good_step',
        up(conn) {
          conn.exec('CREATE TABLE good_tbl (id INTEGER PRIMARY KEY);');
        },
        down(conn) {
          conn.exec('DROP TABLE IF EXISTS good_tbl;');
        },
      },
      {
        version: 2,
        name: 'failing_step',
        up(conn) {
          conn.exec('CREATE TABLE half_created (id INTEGER PRIMARY KEY);');
          throw new Error('Synthetic migration failure');
        },
        down(conn) {
          conn.exec('DROP TABLE IF EXISTS half_created;');
        },
      },
    ];

    try {
      assert.throws(() => runMigrations(db, migrations), /Synthetic migration failure/);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'good_tbl'), true);
      assert.equal(tableExists(db, 'half_created'), false);
      assert.deepEqual(
        getAppliedMigrations(db).map((m) => m.version),
        [1],
      );
    } finally {
      db.close();
    }
  });

  it('round-trips CHATS_DB_MIGRATIONS v0 -> v8 -> v0 -> v8 and v7 -> v8 -> v7 preserving rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    const v1Tables = [
      'chat_sessions',
      'chat_branches',
      'chat_messages',
      'chat_board_messages',
      'chat_artifacts',
      'pinned_memory',
      'compaction_summaries',
      'run_checkpoints',
      'research_ledger',
      'chat_fts',
      'chat_embeddings',
    ];
    const indexExists = (name: string) => {
      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(name) as { name?: string } | undefined;
      return Boolean(row?.name);
    };
    try {
      // Incremental v0 -> v2 -> insert rows -> v3 -> insert trace -> v4 -> rollback v3 preserves rows
      runMigrations(db, CHATS_DB_MIGRATIONS, 2);
      assert.equal(getSchemaUserVersion(db), 2);
      assert.equal(tableExists(db, 'app_settings'), true);
      assert.equal(tableExists(db, 'run_step_traces'), false);
      assert.equal(tableExists(db, 'pii_audit_events'), false);

      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO chat_sessions (
          id, title, research_brief, default_model, provider_policy_json, monitor_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('sess-v2', 'Preserved Session', 'Test brief', 'gemini-2.5-flash', '{}', '{}', now, now);
      db.prepare(
        'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
      ).run('reliability.autoFallbackEnabled', 'true', now);

      // Apply v2 -> v3
      runMigrations(db, CHATS_DB_MIGRATIONS, 3);
      assert.equal(getSchemaUserVersion(db), 3);
      for (const tbl of [...v1Tables, 'app_settings', 'run_step_traces']) {
        assert.equal(tableExists(db, tbl), true, `Expected table ${tbl} to exist after v3 up`);
      }
      assert.equal(tableExists(db, 'pii_audit_events'), false);
      assert.equal(indexExists('idx_run_step_traces_run_started'), true);
      assert.equal(indexExists('idx_run_step_traces_council_started'), true);
      assert.equal(indexExists('idx_run_checkpoints_council_kind'), true);

      // Insert a trace row linked to sess-v2
      db.prepare(
        `INSERT INTO run_step_traces (
          id, run_id, council_id, stage, agent_name, provider, model, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('step-1', 'run-1', 'sess-v2', 'planning', 'coordinator', 'gemini', 'gemini-2.5-flash', now);

      // Apply v3 -> v4
      runMigrations(db, CHATS_DB_MIGRATIONS, 4);
      assert.equal(getSchemaUserVersion(db), 4);
      assert.equal(tableExists(db, 'pii_audit_events'), true);
      assert.equal(tableExists(db, 'claim_reviews'), false);
      assert.equal(indexExists('idx_pii_audit_events_created'), true);
      assert.equal(indexExists('idx_pii_audit_events_council_created'), true);

      // Verify CHECK constraint on action ('warn','redact','block')
      db.prepare(
        `INSERT INTO pii_audit_events (
          id, council_id, provider, model, action, categories_json, finding_count, preview_redacted, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('pii-1', 'sess-v2', 'openai', 'gpt-4o', 'redact', '{"email":1}', 1, 'Contact [REDACTED:EMAIL_1]', now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO pii_audit_events (
            id, council_id, provider, model, action, categories_json, finding_count, preview_redacted, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('pii-bad', 'sess-v2', 'openai', 'gpt-4o', 'ignore', '{}', 0, '', now);
      });

      // Apply v4 -> v5
      runMigrations(db, CHATS_DB_MIGRATIONS, 5);
      assert.equal(getSchemaUserVersion(db), 5);
      assert.equal(tableExists(db, 'claim_reviews'), true);
      assert.equal(tableExists(db, 'research_protocols'), false);
      assert.equal(tableExists(db, 'protocol_runs'), false);
      assert.equal(indexExists('idx_claim_reviews_council_updated'), true);
      assert.equal(indexExists('idx_claim_reviews_council_decision'), true);

      // Verify CHECK constraint & UNIQUE(council_id, claim_id) on claim_reviews
      db.prepare(
        `INSERT INTO claim_reviews (
          id, council_id, claim_id, sentence_hash, sentence_text, decision, note, reviewer, evidence_ids_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('crev-1', 'sess-v2', 'clm-abc123', 'hash1234', 'Battery efficiency hit 92%.', 'approved', 'Matches p.4 table', 'local-user', '["ev-1"]', now, now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO claim_reviews (
            id, council_id, claim_id, sentence_hash, sentence_text, decision, note, reviewer, evidence_ids_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('crev-bad', 'sess-v2', 'clm-bad', 'hashbad', 'Text', 'invalid_decision', null, 'local-user', '[]', now, now);
      });
      assert.throws(() => {
        db.prepare(
          `INSERT INTO claim_reviews (
            id, council_id, claim_id, sentence_hash, sentence_text, decision, note, reviewer, evidence_ids_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('crev-dup', 'sess-v2', 'clm-abc123', 'hash1234', 'Dup', 'rejected', null, 'local-user', '[]', now, now);
      });

      // Apply v5 -> v6
      runMigrations(db, CHATS_DB_MIGRATIONS, 6);
      assert.equal(getSchemaUserVersion(db), 6);
      assert.equal(tableExists(db, 'research_protocols'), true);
      assert.equal(tableExists(db, 'protocol_runs'), true);
      assert.equal(tableExists(db, 'report_comments'), false);
      assert.equal(indexExists('idx_research_protocols_council_version'), true);
      assert.equal(indexExists('idx_protocol_runs_council_started'), true);
      assert.equal(indexExists('idx_protocol_runs_protocol_started'), true);

      // Verify UNIQUE(council_id, version) and CHECK(status) on v6 tables
      db.prepare(
        `INSERT INTO research_protocols (
          id, council_id, version, title, protocol_json, protocol_sha256, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('proto-1', 'sess-v2', 1, 'Protocol v1', '{}', 'abc123', now, now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO research_protocols (
            id, council_id, version, title, protocol_json, protocol_sha256, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('proto-dup', 'sess-v2', 1, 'Dup v1', '{}', 'def456', now, now);
      });
      db.prepare(
        `INSERT INTO protocol_runs (
          id, protocol_id, council_id, run_id, baseline_run_id, status, snapshot_json, diff_json, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('prun-1', 'proto-1', 'sess-v2', 'run-p1', null, 'completed', '{}', null, now, now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO protocol_runs (
            id, protocol_id, council_id, run_id, baseline_run_id, status, snapshot_json, diff_json, started_at, finished_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('prun-bad', 'proto-1', 'sess-v2', 'run-bad', null, 'invalid_status', '{}', null, now, null);
      });

      // Apply v6 -> v7
      runMigrations(db, CHATS_DB_MIGRATIONS, 7);
      assert.equal(getSchemaUserVersion(db), 7);
      assert.equal(tableExists(db, 'report_comments'), true);
      assert.equal(tableExists(db, 'backup_runs'), false);
      assert.equal(tableExists(db, 'sync_targets'), false);
      assert.equal(indexExists('idx_report_comments_council_status_created'), true);
      assert.equal(indexExists('idx_report_comments_council_section'), true);

      // Verify CHECK constraints on report_comments kind & status
      db.prepare(
        `INSERT INTO report_comments (
          id, council_id, parent_id, section_id, anchor_text, kind, body, suggested_text,
          author_name, status, resolved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('cmt-1', 'sess-v2', null, 'sec-1', 'anchor', 'suggestion', 'Fix typo', 'new text', 'Alice', 'open', null, now, now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO report_comments (
            id, council_id, parent_id, section_id, anchor_text, kind, body, suggested_text,
            author_name, status, resolved_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('cmt-bad-kind', 'sess-v2', null, null, '', 'invalid_kind', 'Body', null, 'Alice', 'open', null, now, now);
      });
      assert.throws(() => {
        db.prepare(
          `INSERT INTO report_comments (
            id, council_id, parent_id, section_id, anchor_text, kind, body, suggested_text,
            author_name, status, resolved_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('cmt-bad-status', 'sess-v2', null, null, '', 'comment', 'Body', null, 'Alice', 'bogus_status', null, now, now);
      });

      // Apply v7 -> v8
      runMigrations(db, CHATS_DB_MIGRATIONS);
      assert.equal(getSchemaUserVersion(db), 8);
      assert.equal(tableExists(db, 'backup_runs'), true);
      assert.equal(tableExists(db, 'sync_targets'), true);
      assert.equal(indexExists('idx_backup_runs_created'), true);
      assert.equal(indexExists('idx_sync_targets_provider_updated'), true);

      // Verify CHECK constraints on backup_runs and sync_targets
      db.prepare(
        `INSERT INTO backup_runs (
          id, kind, archive_path, encrypted, includes_keys, size_bytes, sha256, status, manifest_json, error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('bkp-1', 'manual', '/tmp/a.zip', 0, 0, 128, 'abc', 'completed', '{}', null, now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO backup_runs (
            id, kind, archive_path, encrypted, includes_keys, size_bytes, sha256, status, manifest_json, error_message, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('bkp-bad-kind', 'invalid', '/tmp/b.zip', 0, 0, 0, '', 'completed', '{}', null, now);
      });
      assert.throws(() => {
        db.prepare(
          `INSERT INTO backup_runs (
            id, kind, archive_path, encrypted, includes_keys, size_bytes, sha256, status, manifest_json, error_message, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('bkp-bad-status', 'manual', '/tmp/b.zip', 0, 0, 0, '', 'invalid', '{}', null, now);
      });
      db.prepare(
        `INSERT INTO sync_targets (
          id, council_id, provider, target_path, config_json, last_synced_at, last_status, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('sync-1', 'sess-v2', 'obsidian', '/tmp/vault', '{}', now, 'ok', null, now, now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO sync_targets (
            id, council_id, provider, target_path, config_json, last_synced_at, last_status, last_error, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('sync-bad', 'sess-v2', 'dropbox', '/tmp/bad', '{}', now, 'ok', null, now, now);
      });

      // Roll back v8 -> v7 preserving report_comments & earlier rows
      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 7);
      assert.equal(getSchemaUserVersion(db), 7);
      assert.equal(tableExists(db, 'backup_runs'), false);
      assert.equal(tableExists(db, 'sync_targets'), false);
      assert.equal(indexExists('idx_backup_runs_created'), false);
      assert.equal(indexExists('idx_sync_targets_provider_updated'), false);
      const preservedComment = db
        .prepare('SELECT id FROM report_comments WHERE id = ?')
        .get('cmt-1') as { id?: string } | undefined;
      assert.equal(preservedComment?.id, 'cmt-1');

      // Roll back v7 -> v6 preserving research_protocols & earlier rows
      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 6);
      assert.equal(getSchemaUserVersion(db), 6);
      assert.equal(tableExists(db, 'report_comments'), false);
      assert.equal(indexExists('idx_report_comments_council_status_created'), false);
      assert.equal(indexExists('idx_report_comments_council_section'), false);
      const preservedProto = db
        .prepare('SELECT id FROM research_protocols WHERE id = ?')
        .get('proto-1') as { id?: string } | undefined;
      assert.equal(preservedProto?.id, 'proto-1');

      // Roll back v6 -> v5 preserving claim_reviews and earlier rows
      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 5);
      assert.equal(getSchemaUserVersion(db), 5);
      assert.equal(tableExists(db, 'research_protocols'), false);
      assert.equal(tableExists(db, 'protocol_runs'), false);
      assert.equal(indexExists('idx_research_protocols_council_version'), false);
      assert.equal(indexExists('idx_protocol_runs_council_started'), false);
      assert.equal(indexExists('idx_protocol_runs_protocol_started'), false);
      const preservedReview = db
        .prepare('SELECT id FROM claim_reviews WHERE id = ?')
        .get('crev-1') as { id?: string } | undefined;
      assert.equal(preservedReview?.id, 'crev-1');

      // Roll back v5 -> v4 preserving chat_sessions, app_settings, run_step_traces, and pii_audit_events
      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 4);
      assert.equal(getSchemaUserVersion(db), 4);
      assert.equal(tableExists(db, 'claim_reviews'), false);
      assert.equal(indexExists('idx_claim_reviews_council_updated'), false);
      assert.equal(indexExists('idx_claim_reviews_council_decision'), false);
      assert.equal(tableExists(db, 'pii_audit_events'), true);
      const preservedPii = db
        .prepare('SELECT id FROM pii_audit_events WHERE id = ?')
        .get('pii-1') as { id?: string } | undefined;
      assert.equal(preservedPii?.id, 'pii-1');

      // Roll back v4 -> v3 preserving chat_sessions, app_settings, and run_step_traces
      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 3);
      assert.equal(getSchemaUserVersion(db), 3);
      assert.equal(tableExists(db, 'pii_audit_events'), false);
      assert.equal(indexExists('idx_pii_audit_events_created'), false);
      assert.equal(indexExists('idx_pii_audit_events_council_created'), false);
      assert.equal(tableExists(db, 'run_step_traces'), true);
      const preservedTrace = db
        .prepare('SELECT id FROM run_step_traces WHERE id = ?')
        .get('step-1') as { id?: string } | undefined;
      assert.equal(preservedTrace?.id, 'step-1');

      // Roll back v3 -> v2 preserving chat_sessions & app_settings
      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 2);
      assert.equal(getSchemaUserVersion(db), 2);
      assert.equal(tableExists(db, 'run_step_traces'), false);
      assert.equal(indexExists('idx_run_step_traces_run_started'), false);
      assert.equal(indexExists('idx_run_step_traces_council_started'), false);
      assert.equal(indexExists('idx_run_checkpoints_council_kind'), false);
      assert.equal(tableExists(db, 'app_settings'), true);
      const preservedSession = db
        .prepare('SELECT title FROM chat_sessions WHERE id = ?')
        .get('sess-v2') as { title?: string } | undefined;
      assert.equal(preservedSession?.title, 'Preserved Session');
      const preservedSetting = db
        .prepare('SELECT value_json FROM app_settings WHERE key = ?')
        .get('reliability.autoFallbackEnabled') as { value_json?: string } | undefined;
      assert.equal(preservedSetting?.value_json, 'true');

      // Roll back v2 -> v0
      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 0);
      assert.equal(getSchemaUserVersion(db), 0);
      for (const tbl of [...v1Tables, 'app_settings', 'run_step_traces', 'pii_audit_events', 'claim_reviews', 'research_protocols', 'protocol_runs', 'report_comments', 'backup_runs', 'sync_targets']) {
        assert.equal(tableExists(db, tbl), false, `Expected table ${tbl} to be dropped after v0 down`);
      }

      // Re-apply cleanly v0 -> v8 and confirm cascade delete works
      runMigrations(db, CHATS_DB_MIGRATIONS);
      assert.equal(getSchemaUserVersion(db), 8);
      assert.equal(tableExists(db, 'chat_sessions'), true);
      assert.equal(tableExists(db, 'chat_fts'), true);
      assert.equal(tableExists(db, 'app_settings'), true);
      assert.equal(tableExists(db, 'run_step_traces'), true);
      assert.equal(tableExists(db, 'pii_audit_events'), true);
      assert.equal(tableExists(db, 'claim_reviews'), true);
      assert.equal(tableExists(db, 'research_protocols'), true);
      assert.equal(tableExists(db, 'protocol_runs'), true);
      assert.equal(tableExists(db, 'report_comments'), true);
      assert.equal(tableExists(db, 'backup_runs'), true);
      assert.equal(tableExists(db, 'sync_targets'), true);

      db.prepare(
        `INSERT INTO chat_sessions (
          id, title, research_brief, default_model, provider_policy_json, monitor_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('sess-cascade', 'Cascade Test', 'Brief', 'gemini-2.5-flash', '{}', '{}', now, now);
      db.prepare(
        `INSERT INTO run_step_traces (
          id, run_id, council_id, stage, agent_name, provider, model, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('step-casc', 'run-casc', 'sess-cascade', 'scout', 'scout-1', 'openai', 'gpt-4o-mini', now);
      db.prepare(
        `INSERT INTO claim_reviews (
          id, council_id, claim_id, sentence_hash, sentence_text, decision, note, reviewer, evidence_ids_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('crev-casc', 'sess-cascade', 'clm-casc', 'hash-casc', 'Test sentence.', 'needs_revision', 'Check source', 'local-user', '["ev-1"]', now, now);
      db.prepare(
        `INSERT INTO research_protocols (
          id, council_id, version, title, protocol_json, protocol_sha256, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('proto-casc', 'sess-cascade', 1, 'Cascade Protocol', '{}', 'hash-proto', now, now);
      db.prepare(
        `INSERT INTO protocol_runs (
          id, protocol_id, council_id, run_id, baseline_run_id, status, snapshot_json, diff_json, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('prun-casc', 'proto-casc', 'sess-cascade', 'run-casc', null, 'completed', '{}', null, now, now);
      db.prepare(
        `INSERT INTO report_comments (
          id, council_id, parent_id, section_id, anchor_text, kind, body, suggested_text,
          author_name, status, resolved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('cmt-casc', 'sess-cascade', null, 'intro', 'old', 'comment', 'Root note', null, 'Reviewer', 'open', null, now, now);
      db.prepare(
        `INSERT INTO report_comments (
          id, council_id, parent_id, section_id, anchor_text, kind, body, suggested_text,
          author_name, status, resolved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('cmt-casc-reply', 'sess-cascade', 'cmt-casc', 'intro', '', 'comment', 'Reply note', null, 'Reviewer', 'open', null, now, now);
      db.prepare('DELETE FROM chat_sessions WHERE id = ?').run('sess-cascade');
      const afterCascade = db
        .prepare('SELECT id FROM run_step_traces WHERE id = ?')
        .get('step-casc') as { id?: string } | undefined;
      assert.equal(afterCascade, undefined, 'Expected ON DELETE CASCADE to remove run_step_traces row');
      const afterReviewCascade = db
        .prepare('SELECT id FROM claim_reviews WHERE id = ?')
        .get('crev-casc') as { id?: string } | undefined;
      assert.equal(afterReviewCascade, undefined, 'Expected ON DELETE CASCADE to remove claim_reviews row');
      const afterProtoCascade = db
        .prepare('SELECT id FROM research_protocols WHERE id = ?')
        .get('proto-casc') as { id?: string } | undefined;
      assert.equal(afterProtoCascade, undefined, 'Expected ON DELETE CASCADE to remove research_protocols row');
      const afterProtoRunCascade = db
        .prepare('SELECT id FROM protocol_runs WHERE id = ?')
        .get('prun-casc') as { id?: string } | undefined;
      assert.equal(afterProtoRunCascade, undefined, 'Expected ON DELETE CASCADE to remove protocol_runs row');
      const afterCommentCascade = db
        .prepare('SELECT COUNT(*) AS cnt FROM report_comments WHERE council_id = ?')
        .get('sess-cascade') as { cnt: number };
      assert.equal(afterCommentCascade.cnt, 0, 'Expected ON DELETE CASCADE to remove report_comments rows');
    } finally {
      db.close();
    }
  });

  it('wraps DISCOVERY_AUDIT_DB_MIGRATIONS v1 baseline cleanly on fresh and existing v0 databases', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    try {
      // Simulate a pre-existing v0 discovery-audit.db with legacy data already present
      db.exec(`
        CREATE TABLE discovery_runs (
          run_id TEXT PRIMARY KEY,
          initial_prompt TEXT NOT NULL,
          decomposed_sub_queries_json TEXT NOT NULL,
          providers_json TEXT NOT NULL,
          config_json TEXT NOT NULL,
          status TEXT NOT NULL,
          total_queries INTEGER NOT NULL DEFAULT 0,
          total_raw_hits INTEGER NOT NULL DEFAULT 0,
          total_unique_papers INTEGER NOT NULL DEFAULT 0,
          saturation_metrics_json TEXT NOT NULL,
          replay_manifest_sha256 TEXT,
          started_at TEXT NOT NULL,
          completed_at TEXT
        );
      `);
      db.prepare(
        `INSERT INTO discovery_runs (
          run_id, initial_prompt, decomposed_sub_queries_json, providers_json, config_json, status, saturation_metrics_json, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('disc-legacy', 'Legacy query', '["q1"]', '["openalex"]', '{}', 'completed', '{}', '2026-01-01T00:00:00.000Z');

      const up = runMigrations(db, DISCOVERY_AUDIT_DB_MIGRATIONS);
      assert.equal(up.fromVersion, 0);
      assert.equal(up.toVersion, 1);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'discovery_runs'), true);
      assert.equal(tableExists(db, 'discovery_query_log'), true);
      const preserved = db
        .prepare('SELECT run_id FROM discovery_runs WHERE run_id = ?')
        .get('disc-legacy') as { run_id?: string } | undefined;
      assert.equal(preserved?.run_id, 'disc-legacy');

      // Verify clean rollback to v0 and re-apply to v1
      const down = rollbackMigrations(db, DISCOVERY_AUDIT_DB_MIGRATIONS, 0);
      assert.equal(down.toVersion, 0);
      assert.equal(tableExists(db, 'discovery_query_log'), false);
      assert.equal(tableExists(db, 'discovery_runs'), false);

      runMigrations(db, DISCOVERY_AUDIT_DB_MIGRATIONS);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'discovery_runs'), true);
      assert.equal(tableExists(db, 'discovery_query_log'), true);
    } finally {
      db.close();
    }
  });

  it('wraps REVISIONS_DB_MIGRATIONS v1 baseline cleanly on existing v0 databases (including missing label/summary)', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    try {
      // Simulate a legacy v0 report_revisions table without label/summary columns.
      db.exec(`
        CREATE TABLE report_revisions (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          markdown TEXT NOT NULL,
          author TEXT NOT NULL,
          word_count INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      db.prepare(
        `INSERT INTO report_revisions (id, council_id, revision, markdown, author, word_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run('rev-legacy', 'c-legacy', 1, '# Legacy Draft', 'user', 2, '2026-01-01T00:00:00.000Z');

      const up = runMigrations(db, REVISIONS_DB_MIGRATIONS);
      assert.equal(up.fromVersion, 0);
      assert.equal(up.toVersion, 1);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'report_revisions'), true);

      const cols = db
        .prepare('PRAGMA table_info(report_revisions)')
        .all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      assert.equal(colNames.has('label'), true);
      assert.equal(colNames.has('summary'), true);

      const preserved = db
        .prepare('SELECT id, label, markdown FROM report_revisions WHERE id = ?')
        .get('rev-legacy') as { id?: string; label?: string; markdown?: string } | undefined;
      assert.equal(preserved?.id, 'rev-legacy');
      assert.equal(preserved?.markdown, '# Legacy Draft');
      assert.equal(preserved?.label, '');

      // Verify clean rollback to v0 and re-apply to v1
      const down = rollbackMigrations(db, REVISIONS_DB_MIGRATIONS, 0);
      assert.equal(down.toVersion, 0);
      assert.equal(tableExists(db, 'report_revisions'), false);

      runMigrations(db, REVISIONS_DB_MIGRATIONS);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'report_revisions'), true);
    } finally {
      db.close();
    }
  });

  it('round-trips LIBRARY_DB_MIGRATIONS v2 -> v3 -> v2 preserving documents and chunks', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    const colNames = (table: string) =>
      new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
          (c) => c.name,
        ),
      );
    const indexExists = (name: string) => {
      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(name) as { name?: string } | undefined;
      return Boolean(row?.name);
    };

    try {
      const up2 = runMigrations(db, LIBRARY_DB_MIGRATIONS, 2);
      assert.equal(up2.toVersion, 2);
      assert.equal(getSchemaUserVersion(db), 2);
      assert.equal(colNames('document_chunks').has('embedding_i8_blob'), false);
      assert.equal(colNames('document_chunks').has('embedding_i8_scale'), false);
      assert.equal(indexExists('idx_documents_created_id'), false);
      assert.equal(indexExists('idx_chunks_doc_chunk_idx'), false);

      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO documents (id, sha256, filename, title, kind, mime_type, tags_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('doc-v2', 'sha-v2', 'v2.pdf', 'Preserved V2 Doc', 'pdf', 'application/pdf', '["energy"]', now, now);
      db.prepare(
        `INSERT INTO document_chunks (id, doc_id, page_number, section_heading, chunk_index, text, embedding_dim)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run('doc-v2#c01', 'doc-v2', 1, 'Intro', 0, 'Preserved chunk text', 0);

      // Upgrade v2 -> v3
      const up3 = runMigrations(db, LIBRARY_DB_MIGRATIONS, 3);
      assert.equal(up3.fromVersion, 2);
      assert.equal(up3.toVersion, 3);
      assert.deepEqual(up3.applied, [3]);
      assert.equal(getSchemaUserVersion(db), 3);
      assert.equal(colNames('document_chunks').has('embedding_i8_blob'), true);
      assert.equal(colNames('document_chunks').has('embedding_i8_scale'), true);
      assert.equal(indexExists('idx_documents_created_id'), true);
      assert.equal(indexExists('idx_chunks_doc_chunk_idx'), true);

      // Populate nullable int8 columns on v3 row
      db.prepare(
        `UPDATE document_chunks SET embedding_i8_blob = ?, embedding_i8_scale = ? WHERE id = ?`,
      ).run(new Uint8Array([1, -2, 3]), 0.01, 'doc-v2#c01');

      // Rollback v3 -> v2
      const rb2 = rollbackMigrations(db, LIBRARY_DB_MIGRATIONS, 2);
      assert.equal(rb2.fromVersion, 3);
      assert.equal(rb2.toVersion, 2);
      assert.deepEqual(rb2.rolledBack, [3]);
      assert.equal(getSchemaUserVersion(db), 2);
      assert.equal(colNames('document_chunks').has('embedding_i8_blob'), false);
      assert.equal(colNames('document_chunks').has('embedding_i8_scale'), false);
      assert.equal(indexExists('idx_documents_created_id'), false);
      assert.equal(indexExists('idx_chunks_doc_chunk_idx'), false);

      // Existing rows preserved intact
      const doc = db.prepare('SELECT title FROM documents WHERE id = ?').get('doc-v2') as
        | { title?: string }
        | undefined;
      const chunk = db.prepare('SELECT text FROM document_chunks WHERE id = ?').get('doc-v2#c01') as
        | { text?: string }
        | undefined;
      assert.equal(doc?.title, 'Preserved V2 Doc');
      assert.equal(chunk?.text, 'Preserved chunk text');

      // Re-apply v2 -> v3 cleanly
      const reUp3 = runMigrations(db, LIBRARY_DB_MIGRATIONS, 3);
      assert.equal(reUp3.toVersion, 3);
      assert.equal(colNames('document_chunks').has('embedding_i8_blob'), true);
      assert.equal(colNames('document_chunks').has('embedding_i8_scale'), true);
      assert.equal(indexExists('idx_documents_created_id'), true);
      assert.equal(indexExists('idx_chunks_doc_chunk_idx'), true);
    } finally {
      db.close();
    }
  });
});
