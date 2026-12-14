import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureSeedCouncil,
  listCouncilSummaries,
  loadCouncilSession,
  setWorkspacesRootForTests,
} from './workspaceStore';
import {
  closeLibraryDb,
  listLibraryDocuments,
  setLibraryDbPathForTests,
} from './libraryDb';
import { seedDemoWorkspace } from '../scripts/seed_demo';

function withTempWorkspaceAndLibrary(fn: () => Promise<void> | void) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-ws-test-'));
    const workspacesDir = path.join(tmpDir, 'workspaces');
    const dbPath = path.join(tmpDir, 'library.db');
    setWorkspacesRootForTests(workspacesDir);
    setLibraryDbPathForTests(dbPath);
    try {
      await fn();
    } finally {
      closeLibraryDb();
      setLibraryDbPathForTests(null);
      setWorkspacesRootForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

describe('workspaceStore demo seed decoupling', () => {
  it(
    'does not auto-seed ai-grid-2026 into fresh production workspace storage',
    withTempWorkspaceAndLibrary(() => {
      const result = ensureSeedCouncil();
      assert.equal(result, null);
      assert.equal(listCouncilSummaries().length, 0);
      assert.equal(loadCouncilSession('ai-grid-2026'), null);
      assert.equal(listLibraryDocuments().length, 0);
    }),
  );

  it(
    'explicitly seeds demo council and vault documents via scripts/seed_demo.ts',
    withTempWorkspaceAndLibrary(() => {
      const seeded = seedDemoWorkspace();
      assert.equal(seeded.councilId, 'ai-grid-2026');
      assert.ok(seeded.vaultDocumentsImported > 0);

      const summaries = listCouncilSummaries();
      assert.equal(summaries.length, 1);
      assert.equal(summaries[0].id, 'ai-grid-2026');

      const docs = listLibraryDocuments({ councilId: 'ai-grid-2026' });
      assert.equal(docs.length, seeded.vaultDocumentsImported);
    }),
  );
});
