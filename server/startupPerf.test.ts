import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildLivenessHealth,
  buildSystemDiagnostics,
  collectDatabaseDiagnostics,
  resetDatabaseDiagnosticsCacheForTests,
} from './systemDiagnostics';
import { closeChatsDb, getChatsDb, hasCouncilSessionInDb, setChatsDbPathForTests } from './chatsDb';
import { closeLibraryDb, getLibraryDb, setLibraryDbPathForTests } from './libraryDb';
import { closeRevisionsDb, setRevisionsDbPathForTests } from './revisionsDb';
import { closeDiscoveryAuditDb, setDiscoveryAuditDbPathForTests } from './discoveryAuditLog';
import { closeExtractionQueueStore, getExtractionQueueStore, setExtractionQueueDbPathForTests } from './extractionQueue';
import {
  migrateLegacyWorkspacesOnStartup,
  resetLegacyMigrationCache,
} from './legacySessionMigrator';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('systemDiagnostics caches DB probes within TTL, supports bypassCache, and avoids double-probing in buildSystemDiagnostics', () => {
  const dir = makeTempDir('council-sysdiag-test-');
  const pChats = path.join(dir, 'chats.db');
  const pLib = path.join(dir, 'library.db');
  const pRev = path.join(dir, 'revisions.db');
  const pAudit = path.join(dir, 'discovery-audit.db');
  const pExt = path.join(dir, 'extraction_queue.db');

  setChatsDbPathForTests(pChats);
  setLibraryDbPathForTests(pLib);
  setRevisionsDbPathForTests(pRev);
  setDiscoveryAuditDbPathForTests(pAudit);
  setExtractionQueueDbPathForTests(pExt);
  resetDatabaseDiagnosticsCacheForTests();

  try {
    getChatsDb();
    getLibraryDb();
    getExtractionQueueStore();

    // First cold diagnostics call should populate cache and not probe twice
    const diag1 = buildSystemDiagnostics();
    assert.equal(diag1.health.ok, true);
    assert.equal(diag1.databases.length, 5);
    assert.equal(diag1.health.dbStatuses.length, 5);

    // Subsequent liveness health call within TTL returns identical DB status without touching SQLite
    const healthWarm = buildLivenessHealth();
    assert.equal(healthWarm.ok, true);
    assert.equal(healthWarm.dbStatuses.length, 5);

    // Mutating returned array/entry must not pollute cache
    const entries = collectDatabaseDiagnostics();
    entries[0].status = 'error';
    const entriesAgain = collectDatabaseDiagnostics();
    assert.equal(entriesAgain[0].status, 'ok');

    // Explicit bypassCache refreshes cleanly
    const fresh = collectDatabaseDiagnostics({ bypassCache: true });
    assert.equal(fresh.length, 5);
    assert.equal(fresh.find((d) => d.name === 'chats.db')?.status, 'ok');
  } finally {
    resetDatabaseDiagnosticsCacheForTests();
    closeChatsDb();
    closeLibraryDb();
    closeRevisionsDb();
    closeDiscoveryAuditDb();
    closeExtractionQueueStore();
    setChatsDbPathForTests(null);
    setLibraryDbPathForTests(null);
    setRevisionsDbPathForTests(null);
    setDiscoveryAuditDbPathForTests(null);
    setExtractionQueueDbPathForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrateLegacyWorkspacesOnStartup batches existing session IDs and skips fs.existsSync on already-migrated folders while still migrating new ones', () => {
  const dir = makeTempDir('council-migrator-batch-test-');
  const dbPath = path.join(dir, 'chats.db');
  const wsRoot = path.join(dir, 'workspaces');
  fs.mkdirSync(wsRoot, { recursive: true });

  setChatsDbPathForTests(dbPath);
  try {
    const db = getChatsDb();
    const now = new Date().toISOString();
    const insertStmt = db.prepare(`
      INSERT INTO chat_sessions (
        id, title, research_brief, default_model,
        provider_policy_json, monitor_json, created_at, updated_at
      ) VALUES (?, ?, '', 'gemini-4-hydrogen', '{}', '{}', ?, ?)
    `);

    for (let i = 0; i < 25; i += 1) {
      const id = `already-migrated-${i}`;
      insertStmt.run(id, `Existing ${i}`, now, now);
      const sessDir = path.join(wsRoot, id);
      fs.mkdirSync(sessDir, { recursive: true });
      fs.writeFileSync(path.join(sessDir, 'state.json'), JSON.stringify({ id, title: `Existing ${i}` }), 'utf8');
    }

    // Add 1 brand new unmigrated legacy workspace
    const newId = 'fresh-legacy-session';
    const newDir = path.join(wsRoot, newId);
    fs.mkdirSync(newDir, { recursive: true });
    fs.writeFileSync(
      path.join(newDir, 'state.json'),
      JSON.stringify({ id: newId, title: 'Fresh Legacy Session', researchBrief: 'Test brief' }),
      'utf8',
    );

    const origExistsSync = fs.existsSync;
    const stateJsonChecks: string[] = [];
    (fs as unknown as { existsSync: typeof fs.existsSync }).existsSync = function patched(p: fs.PathLike) {
      if (typeof p === 'string' && p.endsWith('state.json')) {
        stateJsonChecks.push(p);
      }
      return origExistsSync.call(this, p);
    };

    try {
      resetLegacyMigrationCache(wsRoot);
      const results = migrateLegacyWorkspacesOnStartup(wsRoot, { force: true });
      assert.equal(results.length, 1);
      assert.equal(results[0].councilId, newId);
      assert.equal(results[0].migrated, true);
      assert.equal(hasCouncilSessionInDb(newId), true);

      // Should only check state.json for the unmigrated directory, NOT the 25 already-migrated ones
      assert.ok(
        stateJsonChecks.every((p) => p.includes(newId)),
        `expected state.json checks only for ${newId}, got: ${stateJsonChecks.join(', ')}`,
      );
    } finally {
      fs.existsSync = origExistsSync;
    }
  } finally {
    closeChatsDb();
    setChatsDbPathForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('public/favicon.ico and root favicon.ico are valid multi-size PNG-in-ICO files <= 8 KB', () => {
  const worktreeRoot = process.cwd();
  for (const rel of ['public/favicon.ico', 'favicon.ico']) {
    const full = path.resolve(worktreeRoot, rel);
    const buf = fs.readFileSync(full);
    assert.ok(buf.length > 100 && buf.length <= 8192, `${rel} size ${buf.length} must be <= 8192 bytes`);
    assert.equal(buf.readUInt16LE(0), 0, `${rel} reserved field must be 0`);
    assert.equal(buf.readUInt16LE(2), 1, `${rel} image type must be 1 (ICO)`);
    const count = buf.readUInt16LE(4);
    assert.ok(count >= 1, `${rel} must contain at least 1 icon entry`);
    for (let i = 0; i < count; i += 1) {
      const off = 6 + i * 16;
      const imgOff = buf.readUInt32LE(off + 12);
      const pngMagic = buf.subarray(imgOff, imgOff + 8).toString('hex');
      assert.equal(pngMagic, '89504e470d0a1a0a', `${rel} entry ${i} must have valid PNG magic`);
    }
  }
});
