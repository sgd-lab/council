import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCouncilSession, removeCouncilSession } from './councilEngine';
import {
  deleteVaultDocument,
  getVaultWorkspaceState,
  ingestUploadedDocument,
  withVaultLock,
} from './ragVault';
import { setProviderKeyStorePathForTests } from './providerKeyStore';
import { closeLibraryDb, setLibraryDbPathForTests } from './libraryDb';

test('withVaultLock serializes concurrent mutations for the same councilId', async () => {
  const order: string[] = [];
  await Promise.all([
    withVaultLock('lock-test-1', async () => {
      order.push('start-1');
      await new Promise((r) => setTimeout(r, 35));
      order.push('end-1');
    }),
    withVaultLock('lock-test-1', async () => {
      order.push('start-2');
      await new Promise((r) => setTimeout(r, 10));
      order.push('end-2');
    }),
    withVaultLock('lock-test-1', async () => {
      order.push('start-3');
      order.push('end-3');
    }),
  ]);
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
});

test('concurrent batch ingestUploadedDocument calls never lose documents in vault/index.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-vault-keys-'));
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  setProviderKeyStorePathForTests(path.join(tmpDir, 'provider_keys.json'));
  setLibraryDbPathForTests(path.join(tmpDir, 'library.db'));

  const session = createCouncilSession({
    title: 'Concurrent Vault Upload Test',
    researchBrief: 'Verify per-council vault lock prevents lost concurrent writes.',
    autoRun: false,
  });

  try {
    const filenames = [
      'paper_alpha.md',
      'paper_beta.md',
      'paper_gamma.md',
      'paper_delta.md',
      'paper_epsilon.md',
      'paper_zeta.md',
    ];

    const ingested = await Promise.all(
      filenames.map((name, idx) => {
        const content = `# Document ${idx + 1}\n\nPrimary quantitative finding ${idx + 1}: grid capacity grew by ${(idx + 1) * 12} GW.\n`;
        const buf = Buffer.from(content, 'utf8');
        return ingestUploadedDocument(session.id, {
          originalname: name,
          mimetype: 'text/markdown',
          size: buf.byteLength,
          buffer: buf,
        });
      }),
    );

    assert.equal(ingested.length, filenames.length);
    const state = getVaultWorkspaceState(session.id);
    assert.equal(state.documents.length, filenames.length, 'All 6 concurrent uploads must persist');
    const savedNames = new Set(state.documents.map((d) => d.filename));
    for (const name of filenames) {
      assert.equal(savedNames.has(name), true, `Expected ${name} to be present in vault index`);
    }

    // Delete one document and verify remaining count
    const deleted = await deleteVaultDocument(session.id, ingested[0].id);
    assert.equal(deleted, true);
    assert.equal(getVaultWorkspaceState(session.id).documents.length, filenames.length - 1);
  } finally {
    removeCouncilSession(session.id);
    closeLibraryDb();
    setLibraryDbPathForTests(null);
    setProviderKeyStorePathForTests(null);
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
