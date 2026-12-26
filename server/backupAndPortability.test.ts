import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import express from 'express';
import {
  closeChatsDb,
  createPinnedMemory,
  createReportComment,
  getArtifactsDir,
  getChatsDb,
  insertBackupRun,
  insertProtocolRun,
  insertResearchProtocol,
  listBackupRuns,
  listPinnedMemory,
  listReportComments,
  listResearchProtocols,
  listSyncTargets,
  setAppSetting,
  upsertBoardMessage,
  upsertChatMessage,
  upsertClaimReview,
  upsertResearchLedgerEntry,
  upsertSyncTarget,
} from './chatsDb';
import {
  closeLibraryDb,
  getLibraryDb,
  getLibraryFilesDir,
  setLibraryDbPathForTests,
  upsertLibraryDocument,
} from './libraryDb';
import {
  closeRevisionsDb,
  listReportRevisions,
  saveReportRevisionSnapshot,
  setRevisionsDbPathForTests,
} from './revisionsDb';
import {
  closeExtractionQueueStore,
  getExtractionQueueStore,
  setExtractionQueueDbPathForTests,
} from './extractionQueue';
import {
  closeDiscoveryAuditDb,
  createDiscoveryRun,
  getDiscoveryAuditDb,
  setDiscoveryAuditDbPathForTests,
} from './discoveryAuditLog';
import { clearCouncilSessionCache, createCouncilSession, getCouncilSession } from './councilEngine';
import { setWorkspacesRootForTests } from './workspaceStore';
import { setCostLedgerRootDirForTests } from './costLedger';
import { setProviderKeyStorePathForTests } from './providerKeyStore';
import { buildZipArchive, extractZipArchive, listZipEntries, normalizeSafeZipEntryPath } from './zipArchive';
import {
  BACKUP_ENCRYPTED_MAGIC,
  createFullBackup,
  getBackupScheduleConfig,
  isEncryptedBackupBuffer,
  pruneScheduledBackups,
  restoreFullBackup,
  startBackupScheduler,
  stopBackupScheduler,
  updateBackupScheduleConfig,
  verifyFullBackup,
} from './backupService';
import { exportProjectBundleZip, importProjectBundle } from './projectBundle';
import { syncObsidianVault } from './sync/obsidianVaultBridge';
import { buildOverleafZipBundle } from './sync/overleafGitBridge';
import { createBackupRouter } from './routes/backupRoutes';
import { createSyncRouter } from './routes/syncRoutes';
import { buildProtocolSpecFromSession, computeProtocolSha256 } from './engine/researchProtocol';

function createTempEnv(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const wsDir = path.join(dir, 'workspaces');
  const libDbPath = path.join(wsDir, 'library.db');
  const revDbPath = path.join(wsDir, 'revisions.db');
  const extDbPath = path.join(wsDir, 'extraction_queue.db');
  const discDbPath = path.join(wsDir, 'discovery-audit.db');
  const keyVaultPath = path.join(wsDir, 'provider_keys.json');
  fs.mkdirSync(wsDir, { recursive: true });

  clearCouncilSessionCache();
  setWorkspacesRootForTests(wsDir);
  setCostLedgerRootDirForTests(wsDir);
  setLibraryDbPathForTests(libDbPath);
  setRevisionsDbPathForTests(revDbPath);
  setExtractionQueueDbPathForTests(extDbPath);
  setDiscoveryAuditDbPathForTests(discDbPath);
  setProviderKeyStorePathForTests(keyVaultPath);

  return {
    dir,
    wsDir,
    keyVaultPath,
    cleanup() {
      stopBackupScheduler();
      clearCouncilSessionCache();
      closeChatsDb();
      closeLibraryDb();
      closeRevisionsDb();
      closeExtractionQueueStore();
      closeDiscoveryAuditDb();
      setWorkspacesRootForTests(null);
      setCostLedgerRootDirForTests(null);
      setLibraryDbPathForTests(null);
      setRevisionsDbPathForTests(null);
      setExtractionQueueDbPathForTests(null);
      setDiscoveryAuditDbPathForTests(null);
      setProviderKeyStorePathForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('WS8: ZIP helper & zip-slip defense', () => {
  it('round-trips POSIX DEFLATE & STORE entries and rejects traversal / bad CRC', () => {
    const zip = buildZipArchive([
      { name: 'main.tex', data: '\\documentclass{article}\n'.repeat(12) },
      { name: 'figures/chart.svg', data: '<svg><circle r="10"/></svg>' },
      { name: 'tiny.txt', data: 'ok', store: true },
    ]);
    const extracted = extractZipArchive(zip);
    assert.deepEqual(Array.from(extracted.keys()), ['main.tex', 'figures/chart.svg', 'tiny.txt']);
    assert.equal(extracted.get('tiny.txt')!.toString('utf8'), 'ok');
    assert.equal(extracted.get('figures/chart.svg')!.toString('utf8'), '<svg><circle r="10"/></svg>');

    // Adversarial paths rejected
    for (const badPath of ['../escape.txt', 'a/../../escape.txt', '/etc/passwd', 'C:\\Windows\\win.ini', 'foo\0bar']) {
      assert.throws(() => normalizeSafeZipEntryPath(badPath), /Unsafe/i);
    }

    // Tampering payload byte triggers CRC mismatch error on extract, while CDH-only listZipEntries still lists entries without inflating
    const tampered = Buffer.from(zip);
    const lfhNameLen = tampered.readUInt16LE(26);
    const lfhExtraLen = tampered.readUInt16LE(28);
    tampered[30 + lfhNameLen + lfhExtraLen] ^= 0xff;
    assert.deepEqual(listZipEntries(zip), ['main.tex', 'figures/chart.svg', 'tiny.txt']);
    assert.deepEqual(listZipEntries(tampered), ['main.tex', 'figures/chart.svg', 'tiny.txt']);
    assert.throws(() => extractZipArchive(tampered), /CRC-32|inflate|invalid|mismatch/i);
  });
});

describe('WS8: chats.db v8 CRUD & Full Backup / Encryption / Verify / Restore', () => {
  it('creates unencrypted and AES-256-GCM backups, rejects tampering/wrong passphrase, excludes keys by default, restores cleanly, and prunes scheduled retention', () => {
    const env = createTempEnv('council-ws8-bkp-');
    try {
      const session = createCouncilSession({
        title: 'Solid-State Batteries 2026',
        researchBrief: 'Evaluate sulfide vs oxide electrolytes.',
        skipPresetWorkers: true,
      });
      upsertLibraryDocument({
        sha256: 'lib-sha-001',
        title: 'Electrolyte Review',
        filename: 'review.txt',
        kind: 'other',
        mimeType: 'text/plain',
        sizeBytes: 24,
        pages: [{ pageNumber: 1, text: 'Sulfide conductivity data', wordCount: 3 }],
        chunks: [],
        councilId: session.id,
      });
      saveReportRevisionSnapshot({ councilId: session.id, revision: 1, markdown: '# Draft v1', label: 'v1' });
      getExtractionQueueStore();
      createDiscoveryRun({
        initialPrompt: 'Sulfide electrolytes',
        decomposedSubQueries: ['Sulfide electrolytes'],
        providers: ['openalex'],
        config: { councilId: session.id },
      });

      setAppSetting('backup.testMarker', 'original-value');
      fs.writeFileSync(path.join(env.wsDir, 'model_prefs.json'), JSON.stringify({ defaultModel: 'test-model' }));
      fs.writeFileSync(env.keyVaultPath, JSON.stringify({ openai: { apiKey: 'sk-super-secret-backup-test' } }));

      const artDir = getArtifactsDir();
      const libFilesDir = getLibraryFilesDir();
      fs.mkdirSync(artDir, { recursive: true });
      fs.mkdirSync(libFilesDir, { recursive: true });
      fs.writeFileSync(path.join(artDir, 'blob1.blob'), 'artifact-blob-payload');
      fs.writeFileSync(path.join(libFilesDir, 'paper1.bin'), 'library-file-payload');

      // 1. includeKeys without passphrase MUST fail loudly
      assert.throws(() =>
        createFullBackup({ includeKeys: true, keyVaultPath: env.keyVaultPath }),
        /passphrase/i,
      );

      // 2. Unencrypted backup excludes provider_keys.json by default
      const unenc = createFullBackup({ keyVaultPath: env.keyVaultPath });
      assert.equal(unenc.run.encrypted, false);
      assert.equal(unenc.run.includesKeys, false);
      assert.equal(unenc.manifest.formatVersion, 1);
      assert.equal(unenc.manifest.dbVersions['chats.db'], 8);
      assert.equal(Boolean(unenc.manifest.files['secrets/provider_keys.json']), false);
      assert.ok(unenc.manifest.files['db/chats.db']);
      assert.ok(unenc.manifest.files['db/library.db']);
      assert.ok(unenc.manifest.files['db/revisions.db']);
      assert.ok(unenc.manifest.files['db/extraction_queue.db']);
      assert.ok(unenc.manifest.files['db/discovery-audit.db']);
      assert.ok(unenc.manifest.files['artifacts/blob1.blob']);
      assert.ok(unenc.manifest.files['library/files/paper1.bin']);
      assert.ok(unenc.manifest.files['settings/model_prefs.json']);

      const vOk = verifyFullBackup(unenc.run.archivePath, undefined, unenc.run.id);
      assert.equal(vOk.valid, true);
      assert.equal(vOk.errors.length, 0);

      // Tamper unencrypted copy -> verify fails
      const tamperedUnenc = path.join(env.dir, 'tampered.zip');
      const rawUnenc = fs.readFileSync(unenc.run.archivePath);
      rawUnenc[Math.floor(rawUnenc.length / 2)] ^= 0xaa;
      fs.writeFileSync(tamperedUnenc, rawUnenc);
      assert.equal(verifyFullBackup(tamperedUnenc).valid, false);

      // 3. Encrypted backup with includeKeys: true uses CNCLBK01 header
      const passphrase = 'correct-horse-battery-staple';
      const enc = createFullBackup({
        passphrase,
        includeKeys: true,
        keyVaultPath: env.keyVaultPath,
      });
      assert.equal(enc.run.encrypted, true);
      assert.equal(enc.run.includesKeys, true);
      const encBytes = fs.readFileSync(enc.run.archivePath);
      assert.equal(isEncryptedBackupBuffer(encBytes), true);
      assert.equal(encBytes.subarray(0, 8).equals(BACKUP_ENCRYPTED_MAGIC), true);
      assert.equal(encBytes.toString('utf8').includes('sk-super-secret-backup-test'), false);

      // Missing passphrase / wrong passphrase / tampered ciphertext all fail
      assert.equal(verifyFullBackup(enc.run.archivePath).valid, false);
      assert.equal(verifyFullBackup(enc.run.archivePath, 'wrong-pass').valid, false);
      const tamperedEnc = path.join(env.dir, 'tampered.enc');
      const badEncBytes = Buffer.from(encBytes);
      badEncBytes[badEncBytes.length - 1] ^= 0x01;
      fs.writeFileSync(tamperedEnc, badEncBytes);
      assert.equal(verifyFullBackup(tamperedEnc, passphrase).valid, false);
      assert.equal(verifyFullBackup(enc.run.archivePath, passphrase).valid, true);

      // 4. Mutate live state & delete blobs/keys, then restore WITHOUT restoreKeys
      setAppSetting('backup.testMarker', 'mutated-value');
      fs.rmSync(path.join(artDir, 'blob1.blob'), { force: true });
      fs.rmSync(path.join(libFilesDir, 'paper1.bin'), { force: true });
      fs.writeFileSync(env.keyVaultPath, JSON.stringify({ openai: { apiKey: 'sk-current-kept' } }));

      // Tampered restore MUST abort without mutating state or leaving stray safety backups
      const safetyDir = path.join(env.dir, 'safety-check');
      fs.mkdirSync(safetyDir, { recursive: true });
      assert.throws(() => restoreFullBackup(tamperedEnc, { passphrase, safetyBackupDir: safetyDir }));
      assert.equal(
        fs.readdirSync(safetyDir).filter((f) => f.startsWith('pre-restore-')).length,
        0,
        'Failed restore verification must clean up pre-restore safety snapshot',
      );

      const receipt1 = restoreFullBackup(enc.run.archivePath, {
        passphrase,
        restoreKeys: false,
        keyVaultPath: env.keyVaultPath,
      });
      assert.equal(receipt1.ok, true);
      assert.equal(receipt1.keysRestored, false);
      assert.ok(receipt1.safetyBackupPath && fs.existsSync(receipt1.safetyBackupPath));
      assert.equal(receipt1.restoredDatabases.length, 5);
      assert.equal(fs.readFileSync(path.join(artDir, 'blob1.blob'), 'utf8'), 'artifact-blob-payload');
      assert.equal(fs.readFileSync(path.join(libFilesDir, 'paper1.bin'), 'utf8'), 'library-file-payload');
      assert.equal(
        (getChatsDb().prepare('SELECT value_json FROM app_settings WHERE key = ?').get('backup.testMarker') as { value_json: string }).value_json,
        '"original-value"',
      );
      // Keys MUST remain untouched when restoreKeys: false
      assert.ok(fs.readFileSync(env.keyVaultPath, 'utf8').includes('sk-current-kept'));

      // Restore WITH restoreKeys: true restores provider_keys.json
      const receipt2 = restoreFullBackup(enc.run.archivePath, {
        passphrase,
        restoreKeys: true,
        keyVaultPath: env.keyVaultPath,
      });
      assert.equal(receipt2.keysRestored, true);
      assert.ok(fs.readFileSync(env.keyVaultPath, 'utf8').includes('sk-super-secret-backup-test'));

      // 5. Retention policy prunes oldest scheduled backups and preserves manual backups
      const bkpDir = path.join(env.dir, 'retention-bkps');
      updateBackupScheduleConfig({ scheduleEnabled: true, intervalHours: 12, retentionCount: 2, targetDir: bkpDir });
      const cfg = getBackupScheduleConfig();
      assert.equal(cfg.scheduleEnabled, true);
      assert.equal(cfg.intervalHours, 12);
      assert.equal(cfg.retentionCount, 2);

      startBackupScheduler();
      stopBackupScheduler();

      const manualKeep = insertBackupRun({
        kind: 'manual',
        archivePath: path.join(bkpDir, 'manual.zip'),
        sizeBytes: 10,
        sha256: 'm1',
        status: 'completed',
      });
      fs.mkdirSync(bkpDir, { recursive: true });
      for (let i = 1; i <= 4; i += 1) {
        const p = path.join(bkpDir, `sched-${i}.zip`);
        fs.writeFileSync(p, `zip-${i}`);
        insertBackupRun({
          id: `sched-${i}`,
          kind: 'scheduled',
          archivePath: p,
          sizeBytes: 5,
          sha256: `s${i}`,
          status: 'completed',
          createdAt: `2026-01-0${i}T00:00:00.000Z`,
        });
      }
      const pruned = pruneScheduledBackups(2);
      assert.equal(pruned.length, 2);
      const remainingSched = listBackupRuns({ kind: 'scheduled' });
      assert.equal(remainingSched.length, 2);
      assert.ok(listBackupRuns({ kind: 'manual' }).some((r) => r.id === manualKeep.id));
    } finally {
      env.cleanup();
    }
  });
});

describe('WS8: Portable Project Bundle Export/Import, Obsidian, Overleaf ZIP & REST API', () => {
  it('exports and re-imports a lossless .council-project.zip preserving messages, pinned memory, reviews, protocols, threaded comments, revisions, and discovery runs', () => {
    const env = createTempEnv('council-ws8-bundle-');
    try {
      const session = createCouncilSession({
        title: 'Carbon Capture Pathways',
        researchBrief: 'Compare DAC vs point-source capture costs.',
        skipPresetWorkers: true,
      });
      session.report.title = 'Carbon Capture Pathways';
      session.report.markdown = '# Carbon Capture Pathways\n\nDirect air capture costs remain high [ev-1].\n';
      session.evidence.push({
        id: 'ev-1',
        provider: 'openalex',
        query: 'DAC costs',
        url: 'https://example.org/dac',
        title: 'Direct Air Capture 2025',
        authors: ['Jane Doe'],
        doi: '10.1000/dac2025',
        rawSnippet: 'DAC costs range from $400-$600/tCO2.',
        extractedFacts: [],
        retrievedAt: new Date().toISOString(),
        retrievedBy: 'scout-1',
        epistemicTier: 1,
      });

      const nowIso = new Date().toISOString();
      upsertChatMessage(session.id, {
        id: 'msg-src-1',
        role: 'user',
        text: 'Compare DAC costs',
        timestamp: nowIso,
        branchId: 'main',
        seq: 1,
        status: 'complete',
      });
      upsertBoardMessage(session.id, {
        seq: 1,
        channel: 'main',
        author: 'coordinator',
        text: 'Assigned scouts',
        timestamp: nowIso,
        mentions: [],
        channelMentions: [],
        isAll: false,
        isDone: false,
        isStall: false,
        isQuota: false,
        isFeedback: false,
        isDefaultFeedback: false,
        refs: [],
      });
      createPinnedMemory({
        councilId: session.id,
        kind: 'goal',
        title: 'Primary Metric',
        content: 'USD per ton CO2 removed',
      });
      upsertResearchLedgerEntry(session.id, session.evidence[0]);
      upsertClaimReview({
        councilId: session.id,
        claimId: 'clm-1',
        sentenceHash: 'sh-1',
        sentenceText: 'DAC costs remain high.',
        decision: 'approved',
        note: 'Verified against Table 2',
      });
      const protoSpec = buildProtocolSpecFromSession(session, { softwareVersion: '0.3.0' });
      const protoSha = computeProtocolSha256(protoSpec);
      const proto = insertResearchProtocol({
        councilId: session.id,
        version: 1,
        title: protoSpec.title,
        protocol: protoSpec,
        protocolSha256: protoSha,
      });
      insertProtocolRun({
        protocolId: proto.id,
        councilId: session.id,
        status: 'completed',
        snapshot: {
          runId: 'r1',
          protocolId: proto.id,
          protocolVersion: 1,
          capturedAt: new Date().toISOString(),
          evidenceItems: [],
          citations: [],
          claimProvenance: [],
          tierMix: { '1': 1, '2': 0, '3': 0, '4': 0 },
          totalCostUsd: 0.01,
          totalLatencyMs: 100,
          reportSections: [],
        },
      });
      const rootCmt = createReportComment({
        councilId: session.id,
        sectionId: 'intro',
        anchorText: 'costs remain high',
        kind: 'comment',
        body: 'Specify region',
        authorName: 'Alice',
      });
      createReportComment({
        councilId: session.id,
        parentId: rootCmt.id,
        kind: 'comment',
        body: 'North America focus',
        authorName: 'Bob',
      });
      saveReportRevisionSnapshot({
        councilId: session.id,
        revision: 1,
        markdown: session.report.markdown,
        label: 'Initial draft',
      });
      createDiscoveryRun({
        initialPrompt: 'DAC costs',
        decomposedSubQueries: ['DAC costs'],
        providers: ['openalex'],
        config: { councilId: session.id },
      });

      const exported = exportProjectBundleZip(session.id);
      assert.ok(exported.buffer.length > 0);
      assert.ok(exported.filename.endsWith('.council-project.zip'));
      assert.equal(exported.counts.messages, 1);
      assert.equal(exported.counts.comments, 2);
      assert.equal(exported.counts.revisions, 1);
      assert.equal(exported.counts.discoveryRuns, 1);

      const zipEntries = extractZipArchive(exported.buffer);
      assert.ok(zipEntries.has('councilpack/ro-crate-metadata.json'));
      assert.ok(zipEntries.has('bundle-manifest.json'));
      assert.ok(zipEntries.has('project-bundle.json'));

      // Skip policy skips existing source council ID
      const skipped = importProjectBundle(exported.buffer, { conflictPolicy: 'skip' });
      assert.equal(skipped.skipped, true);
      assert.equal(skipped.councilId, session.id);

      // Default new_id policy imports under fresh non-colliding ID
      const imported = importProjectBundle(exported.buffer, {
        newTitle: 'Carbon Capture (Imported Copy)',
        conflictPolicy: 'new_id',
      });
      assert.equal(imported.skipped, false);
      assert.notEqual(imported.councilId, session.id);
      assert.equal(imported.title, 'Carbon Capture (Imported Copy)');
      assert.equal(imported.importedCounts.pinnedMemory, 1);
      assert.equal(imported.importedCounts.claimReviews, 1);
      assert.equal(imported.importedCounts.protocols, 1);
      assert.equal(imported.importedCounts.protocolRuns, 1);
      assert.equal(imported.importedCounts.comments, 2);
      assert.equal(imported.importedCounts.revisions, 1);
      assert.equal(imported.importedCounts.discoveryRuns, 1);

      assert.equal(listPinnedMemory(imported.councilId).length, 1);
      assert.equal(listResearchProtocols(imported.councilId).length, 1);
      const importedComments = listReportComments(imported.councilId);
      assert.equal(importedComments.length, 2);
      const reply = importedComments.find((c) => c.parentId !== null);
      const root = importedComments.find((c) => c.parentId === null);
      assert.ok(reply && root && reply.parentId === root.id);
      assert.equal(listReportRevisions(imported.councilId).length, 1);
      const importedDiscRuns = getDiscoveryAuditDb()
        .prepare("SELECT COUNT(*) AS cnt FROM discovery_runs WHERE json_extract(config_json, '$.councilId') = ?")
        .get(imported.councilId) as { cnt: number };
      assert.equal(importedDiscRuns.cnt, 1);
      // Original untouched
      assert.ok(getCouncilSession(session.id));
    } finally {
      env.cleanup();
    }
  });

  it('syncs Obsidian wikilinks + Sources/ev-N.md, rejects path escape, builds Overleaf POSIX ZIP, and serves REST APIs', async () => {
    const env = createTempEnv('council-ws8-http-');
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(createBackupRouter());
    app.use(createSyncRouter());
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const session = createCouncilSession({
        title: 'Quantum Error Correction',
        researchBrief: 'Surface codes overview.',
        skipPresetWorkers: true,
      });
      session.report.title = 'Quantum Error Correction';
      session.report.markdown = '# Quantum Error Correction\n\nThreshold exceeds 1% [ev-1].\n';
      session.evidence.push({
        id: 'ev-1',
        provider: 'arxiv',
        query: 'surface code',
        url: 'https://arxiv.org/abs/2501.00001',
        title: 'Surface Code Thresholds',
        authors: ['Ada Lovelace'],
        doi: '10.48550/arXiv.2501.00001',
        rawSnippet: 'Error threshold measured at 1.1%.',
        extractedFacts: [],
        retrievedAt: new Date().toISOString(),
        retrievedBy: 'scout-1',
        epistemicTier: 2,
      });

      // Path escape rejected by obsidianVaultBridge
      const vaultDir = path.join(env.dir, 'vault');
      assert.throws(() =>
        syncObsidianVault({ vaultDir, literatureSubdir: '../../outside', direction: 'export' }),
      );

      // Obsidian REST sync persists sync_targets & writes Sources/ev-1.md with [[ev-1]] wikilinks
      const obsRes = await fetch(`${base}/api/sync/obsidian`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vaultDir, direction: 'export', councilId: session.id }),
      });
      assert.equal(obsRes.status, 200);
      const evNotePath = path.join(vaultDir, 'Sources', 'ev-1.md');
      assert.ok(fs.existsSync(evNotePath));
      const evNote = fs.readFileSync(evNotePath, 'utf8');
      assert.ok(evNote.startsWith('---'));
      assert.ok(evNote.includes('[[ev-1]]'));
      assert.equal(listSyncTargets({ provider: 'obsidian' }).length, 1);

      // Overleaf ZIP bundle contains POSIX paths only
      const overleafLocal = buildOverleafZipBundle({
        session,
        style: 'ieee',
        figures: [{ filename: 'threshold.svg', content: '<svg/>' }],
      });
      assert.ok(overleafLocal.entries.includes('figures/threshold.svg'));
      assert.ok(overleafLocal.entries.every((e) => !e.includes('\\')));

      const olRes = await fetch(`${base}/api/councils/${session.id}/export/overleaf-zip?style=apa`);
      assert.equal(olRes.status, 200);
      assert.ok((olRes.headers.get('content-type') ?? '').includes('application/zip'));
      const olBuf = Buffer.from(await olRes.arrayBuffer());
      const olFiles = extractZipArchive(olBuf);
      assert.ok(olFiles.has('main.tex'));
      assert.ok(olFiles.has('references.bib'));
      assert.ok(olFiles.has('README-OVERLEAF.txt'));

      // Backup REST API validation & round-trip
      const badCreate = await fetch(`${base}/api/backups/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeKeys: true }),
      });
      assert.equal(badCreate.status, 400);

      const goodCreate = await fetch(`${base}/api/backups/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'pw-test-123' }),
      });
      assert.equal(goodCreate.status, 201);
      const createdJson = (await goodCreate.json()) as { run: { id: string } };

      const verifyRes = await fetch(`${base}/api/backups/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: createdJson.run.id, passphrase: 'pw-test-123' }),
      });
      assert.equal(verifyRes.status, 200);
      const verifyJson = (await verifyRes.json()) as { valid: boolean };
      assert.equal(verifyJson.valid, true);

      // Export & re-import project bundle via HTTP
      const expRes = await fetch(`${base}/api/councils/${session.id}/bundle/export`);
      assert.equal(expRes.status, 200);
      const expBuf = Buffer.from(await expRes.arrayBuffer());
      const impRes = await fetch(`${base}/api/councils/bundle/import?newTitle=HTTP+Imported`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: expBuf,
      });
      assert.equal(impRes.status, 201);
      const impJson = (await impRes.json()) as { ok: boolean; councilId: string; title: string };
      assert.equal(impJson.ok, true);
      assert.notEqual(impJson.councilId, session.id);
      assert.equal(impJson.title, 'HTTP Imported');

      // syncTargets exposed on /api/backups and /api/sync/status
      const listRes = await fetch(`${base}/api/backups`);
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as { syncTargets: unknown[]; runs: unknown[] };
      assert.ok(listJson.syncTargets.length >= 1);
      assert.ok(listJson.runs.length >= 1);

      const syncStatusRes = await fetch(`${base}/api/sync/status`);
      assert.equal(syncStatusRes.status, 200);
      const syncStatus = (await syncStatusRes.json()) as { syncTargets: unknown[] };
      assert.ok(syncStatus.syncTargets.length >= 1);

      // Clean target helper check
      const t = upsertSyncTarget({ provider: 'overleaf', targetPath: path.join(env.dir, 'ol'), lastStatus: 'ok' });
      assert.equal(t.provider, 'overleaf');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      env.cleanup();
    }
  });
});
