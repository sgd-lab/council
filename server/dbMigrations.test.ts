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

  it('round-trips CHATS_DB_MIGRATIONS v0 -> v2 -> v0 -> v2 and v1 -> v2 -> v1 preserving rows', () => {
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
    try {
      // Incremental v0 -> v1 -> insert row -> v2 -> rollback v1 preserves row
      runMigrations(db, CHATS_DB_MIGRATIONS, 1);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'app_settings'), false);

      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO chat_sessions (
          id, title, research_brief, default_model, provider_policy_json, monitor_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('sess-v1', 'Preserved Session', 'Test brief', 'gemini-2.5-flash', '{}', '{}', now, now);

      runMigrations(db, CHATS_DB_MIGRATIONS);
      assert.equal(getSchemaUserVersion(db), 2);
      for (const tbl of [...v1Tables, 'app_settings']) {
        assert.equal(tableExists(db, tbl), true, `Expected table ${tbl} to exist after v2 up`);
      }

      db.prepare(
        'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
      ).run('reliability.autoFallbackEnabled', 'true', now);
      const settingRow = db
        .prepare('SELECT value_json FROM app_settings WHERE key = ?')
        .get('reliability.autoFallbackEnabled') as { value_json?: string } | undefined;
      assert.equal(settingRow?.value_json, 'true');

      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 1);
      assert.equal(getSchemaUserVersion(db), 1);
      assert.equal(tableExists(db, 'app_settings'), false);
      const preserved = db
        .prepare('SELECT id, title FROM chat_sessions WHERE id = ?')
        .get('sess-v1') as { id?: string; title?: string } | undefined;
      assert.equal(preserved?.title, 'Preserved Session');

      rollbackMigrations(db, CHATS_DB_MIGRATIONS, 0);
      assert.equal(getSchemaUserVersion(db), 0);
      for (const tbl of [...v1Tables, 'app_settings']) {
        assert.equal(tableExists(db, tbl), false, `Expected table ${tbl} to be dropped after v0 down`);
      }

      // Re-apply cleanly v0 -> v2.
      runMigrations(db, CHATS_DB_MIGRATIONS);
      assert.equal(getSchemaUserVersion(db), 2);
      assert.equal(tableExists(db, 'chat_sessions'), true);
      assert.equal(tableExists(db, 'chat_fts'), true);
      assert.equal(tableExists(db, 'app_settings'), true);
    } finally {
      db.close();
    }
  });
});
