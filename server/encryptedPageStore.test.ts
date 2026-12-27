import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_PAGE_SIZE,
  EncryptedPageStore,
  EncryptedPageStoreIntegrityError,
  PAGE_STORE_HEADER_SIZE,
  encryptLegacySingleBlob,
  isEncryptedPageStoreFile,
  parseSqliteWalDirtyPages,
} from './encryptedPageStore';
import {
  closeLibraryDb,
  computeSha256,
  deleteLibraryDocument,
  flushLibraryDb,
  getLibraryDb,
  getLibraryEncryptionStatus,
  hybridSearchLibrary,
  listLibraryDocuments,
  runLibraryDbTransaction,
  setLibraryDbPathForTests,
  setLibraryEncryptionKeyForTests,
  updateLibraryDocumentMetadata,
  upsertLibraryDocument,
} from './libraryDb';

function withTempDir(fn: (tmpDir: string) => Promise<void> | void) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-pagestore-test-'));
    try {
      await fn(tmpDir);
    } finally {
      closeLibraryDb();
      setLibraryEncryptionKeyForTests(null);
      setLibraryDbPathForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test(
  'incremental dirty-page flush only re-encrypts and writes modified page slots without rewriting untouched pages',
  withTempDir((tmpDir) => {
    const filePath = path.join(tmpDir, 'store.enc');
    const masterKey = crypto.randomBytes(32);
    const pageCount = 16;

    const store = new EncryptedPageStore({
      filePath,
      masterKey,
      pageSize: DEFAULT_PAGE_SIZE,
    });

    for (let i = 0; i < pageCount; i += 1) {
      const page = Buffer.alloc(DEFAULT_PAGE_SIZE, i + 1);
      Buffer.from(`SENSITIVE-PAGE-${i}`, 'utf8').copy(page, 0);
      store.writePage(i, page);
    }

    const firstFlush = store.flush();
    assert.equal(firstFlush.pagesWritten, pageCount);
    assert.equal(store.getPageCount(), pageCount);

    const rawBefore = fs.readFileSync(filePath);
    assert.equal(rawBefore.includes(Buffer.from('SENSITIVE-PAGE-0', 'utf8')), false);
    assert.equal(rawBefore.includes(Buffer.from('SENSITIVE-PAGE-7', 'utf8')), false);

    const slotSize = store.getSlotSize();
    const updatedPage7 = Buffer.alloc(DEFAULT_PAGE_SIZE, 0xaa);
    Buffer.from('UPDATED-PAGE-7-ONLY', 'utf8').copy(updatedPage7, 0);
    store.writePage(7, updatedPage7);

    const secondFlush = store.flush();
    assert.equal(secondFlush.pagesWritten, 1);

    const rawAfter = fs.readFileSync(filePath);
    assert.equal(rawAfter.length, rawBefore.length);

    for (let i = 0; i < pageCount; i += 1) {
      const start = PAGE_STORE_HEADER_SIZE + i * slotSize;
      const end = start + slotSize;
      const slotBefore = rawBefore.subarray(start, end);
      const slotAfter = rawAfter.subarray(start, end);
      if (i === 7) {
        assert.equal(slotBefore.equals(slotAfter), false);
      } else {
        assert.equal(slotBefore.equals(slotAfter), true);
      }
    }

    store.close();

    const reopened = new EncryptedPageStore({
      filePath,
      masterKey,
      pageSize: DEFAULT_PAGE_SIZE,
    });
    assert.equal(reopened.readPage(7).subarray(0, 19).toString('utf8'), 'UPDATED-PAGE-7-ONLY');
    assert.equal(reopened.readPage(0).subarray(0, 16).toString('utf8'), 'SENSITIVE-PAGE-0');
    reopened.close();
  }),
);

test(
  'tamper detection fails GCM authentication on flipped ciphertext byte, page swap, header edit, or wrong key',
  withTempDir((tmpDir) => {
    const filePath = path.join(tmpDir, 'tamper.enc');
    const masterKey = crypto.randomBytes(32);

    const store = new EncryptedPageStore({ filePath, masterKey, pageSize: DEFAULT_PAGE_SIZE });
    for (let i = 0; i < 4; i += 1) {
      const buf = Buffer.alloc(DEFAULT_PAGE_SIZE, 0x20 + i);
      Buffer.from(`PAGE-DATA-${i}`, 'utf8').copy(buf, 0);
      store.writePage(i, buf);
    }
    store.flush();
    const slotSize = store.getSlotSize();
    store.close();

    const wrongKey = crypto.randomBytes(32);
    assert.throws(
      () => new EncryptedPageStore({ filePath, masterKey: wrongKey }),
      EncryptedPageStoreIntegrityError,
    );

    const validCopy = fs.readFileSync(filePath);

    const flippedBytePath = path.join(tmpDir, 'flipped-byte.enc');
    const flippedBuf = Buffer.from(validCopy);
    const page2ByteOffset = PAGE_STORE_HEADER_SIZE + 2 * slotSize + 32;
    flippedBuf[page2ByteOffset] ^= 0x01;
    fs.writeFileSync(flippedBytePath, flippedBuf);

    const flippedStore = new EncryptedPageStore({ filePath: flippedBytePath, masterKey });
    assert.equal(flippedStore.readPage(0).subarray(0, 11).toString('utf8'), 'PAGE-DATA-0');
    assert.throws(() => flippedStore.readPage(2), EncryptedPageStoreIntegrityError);
    flippedStore.close();

    const swappedPath = path.join(tmpDir, 'swapped-pages.enc');
    const swappedBuf = Buffer.from(validCopy);
    const p1Start = PAGE_STORE_HEADER_SIZE + 1 * slotSize;
    const p2Start = PAGE_STORE_HEADER_SIZE + 2 * slotSize;
    const p1Slot = Buffer.from(swappedBuf.subarray(p1Start, p1Start + slotSize));
    const p2Slot = Buffer.from(swappedBuf.subarray(p2Start, p2Start + slotSize));
    p2Slot.copy(swappedBuf, p1Start);
    p1Slot.copy(swappedBuf, p2Start);
    fs.writeFileSync(swappedPath, swappedBuf);

    const swappedStore = new EncryptedPageStore({ filePath: swappedPath, masterKey });
    assert.throws(() => swappedStore.readPage(1), EncryptedPageStoreIntegrityError);
    assert.throws(() => swappedStore.readPage(2), EncryptedPageStoreIntegrityError);
    swappedStore.close();

    const headerTamperPath = path.join(tmpDir, 'header-tamper.enc');
    const headerBuf = Buffer.from(validCopy);
    headerBuf[16] ^= 0x80;
    fs.writeFileSync(headerTamperPath, headerBuf);
    assert.throws(
      () => new EncryptedPageStore({ filePath: headerTamperPath, masterKey }),
      EncryptedPageStoreIntegrityError,
    );
  }),
);

test(
  'bounded LRU page cache enforces maxCachePages while preserving 16KB page round-trip integrity',
  withTempDir((tmpDir) => {
    const filePath = path.join(tmpDir, 'lru-16k.enc');
    const masterKey = 'passphrase-for-lru-16kb-store';
    const pageSize = 16384;
    const maxCachePages = 4;

    const store = new EncryptedPageStore({
      filePath,
      masterKey,
      pageSize,
      maxCachePages,
    });

    const expectedPages: Buffer[] = [];
    for (let i = 0; i < 12; i += 1) {
      const buf = crypto.randomBytes(pageSize);
      expectedPages.push(buf);
      store.writePage(i, buf);
      assert.equal(store.getStats().cachedPages <= maxCachePages, true);
    }
    store.flush();
    store.close();

    const reopened = new EncryptedPageStore({
      filePath,
      masterKey,
      pageSize,
      maxCachePages,
    });
    for (let i = 0; i < 12; i += 1) {
      const actual = reopened.readPage(i);
      assert.equal(actual.equals(expectedPages[i]), true);
      assert.equal(reopened.getStats().cachedPages <= maxCachePages, true);
    }
    reopened.close();
  }),
);

test(
  'libraryDb encrypted mode persists SQLite via incremental page-store writes and survives reopen',
  withTempDir((tmpDir) => {
    const dbPath = path.join(tmpDir, 'library.db');
    const keyHex = crypto.randomBytes(32).toString('hex');

    setLibraryDbPathForTests(dbPath);
    setLibraryEncryptionKeyForTests(keyHex);

    getLibraryDb();
    assert.equal(getLibraryEncryptionStatus().encrypted, true);
    assert.equal(getLibraryEncryptionStatus().mode, 'page-store');
    assert.equal(isEncryptedPageStoreFile(dbPath), true);

    for (let i = 0; i < 18; i += 1) {
      upsertLibraryDocument({
        sha256: computeSha256(`encrypted-doc-${i}`),
        filename: `doc-${i}.md`,
        title: `Encrypted Monograph ${i} Quantum Cryogenics`,
        kind: 'markdown',
        mimeType: 'text/markdown',
        sizeBytes: 256,
        tags: ['cryogenics', `batch-${i}`],
        pages: [
          {
            pageNumber: 1,
            heading: 'Findings',
            text: `Dilution refrigerator stage ${i} reached 12 mK with superconducting niobium cavities. `.repeat(6),
            wordCount: 60,
          },
        ],
        chunks: [
          {
            id: `c-${i}`,
            docId: 'pending',
            docTitle: `Encrypted Monograph ${i} Quantum Cryogenics`,
            pageNumber: 1,
            sectionHeading: 'Findings',
            chunkIndex: 0,
            text: `Dilution refrigerator stage ${i} reached 12 mK with superconducting niobium cavities.`,
            tokenEstimate: 20,
            charStart: 0,
            charEnd: 85,
          },
        ],
      });
    }

    const statsAfterBulk = getLibraryEncryptionStatus().stats;
    assert.ok(statsAfterBulk);
    assert.equal(statsAfterBulk.pageCount >= 8, true);

    const rawOnDisk = fs.readFileSync(dbPath);
    assert.equal(rawOnDisk.includes(Buffer.from('Quantum Cryogenics', 'utf8')), false);
    assert.equal(rawOnDisk.includes(Buffer.from('Dilution refrigerator', 'utf8')), false);

    const firstDoc = listLibraryDocuments()[0];
    assert.ok(firstDoc);
    updateLibraryDocumentMetadata(firstDoc.id, {
      title: 'Updated Cryogenic Title',
    });
    const statsAfterSingleUpdate = getLibraryEncryptionStatus().stats;
    assert.ok(statsAfterSingleUpdate);
    assert.equal(statsAfterSingleUpdate.lastFlushPagesWritten > 0, true);
    assert.equal(statsAfterSingleUpdate.lastFlushPagesWritten < statsAfterBulk.pageCount, true);

    const redundantFlush = flushLibraryDb();
    assert.ok(redundantFlush);
    assert.equal(redundantFlush.pagesWritten, 0);

    closeLibraryDb();

    setLibraryDbPathForTests(dbPath);
    setLibraryEncryptionKeyForTests(keyHex);
    const docsAfterReopen = listLibraryDocuments();
    assert.equal(docsAfterReopen.length, 18);
    assert.equal(
      docsAfterReopen.some((d) => d.title === 'Updated Cryogenic Title'),
      true,
    );

    const searchRes = hybridSearchLibrary({ query: 'niobium cavities' });
    assert.equal(searchRes.hits.length >= 1, true);
  }),
);

test(
  'libraryDb auto-migrates legacy single-blob encrypted SQLite database into page-level format',
  withTempDir((tmpDir) => {
    const plainPath = path.join(tmpDir, 'plain.db');
    const legacyEncPath = path.join(tmpDir, 'legacy.db');
    const keyHex = crypto.randomBytes(32).toString('hex');

    setLibraryDbPathForTests(plainPath);
    setLibraryEncryptionKeyForTests(null);
    upsertLibraryDocument({
      sha256: computeSha256('legacy-migration-doc'),
      filename: 'legacy.md',
      title: 'Legacy Encrypted Workspace Paper',
      kind: 'markdown',
      mimeType: 'text/markdown',
      sizeBytes: 64,
      pages: [{ pageNumber: 1, text: 'Legacy single-blob encrypted payload.', wordCount: 5 }],
      chunks: [
        {
          id: 'legacy-c1',
          docId: 'pending',
          docTitle: 'Legacy Encrypted Workspace Paper',
          pageNumber: 1,
          sectionHeading: 'Intro',
          chunkIndex: 0,
          text: 'Legacy single-blob encrypted payload.',
          tokenEstimate: 8,
          charStart: 0,
          charEnd: 37,
        },
      ],
    });
    const plainDb = getLibraryDb();
    plainDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    closeLibraryDb();

    const plainBytes = fs.readFileSync(plainPath);
    const legacyBlob = encryptLegacySingleBlob(plainBytes, keyHex);
    fs.writeFileSync(legacyEncPath, legacyBlob);
    assert.equal(isEncryptedPageStoreFile(legacyEncPath), false);

    setLibraryDbPathForTests(legacyEncPath);
    setLibraryEncryptionKeyForTests(keyHex);

    const migratedDocs = listLibraryDocuments();
    assert.equal(migratedDocs.length, 1);
    assert.equal(migratedDocs[0].title, 'Legacy Encrypted Workspace Paper');
    assert.equal(isEncryptedPageStoreFile(legacyEncPath), true);
    assert.equal(getLibraryEncryptionStatus().stats?.migratedFromLegacy, true);
  }),
);

test(
  'parseSqliteWalDirtyPages validates SQLite WAL headers, committed frames, rollbacks, and corrupt WAL fallback',
  withTempDir((tmpDir) => {
    const dbPath = path.join(tmpDir, 'wal-parse.db');
    const walPath = `${dbPath}-wal`;

    // Missing WAL file => valid empty
    const missing = parseSqliteWalDirtyPages(walPath, DEFAULT_PAGE_SIZE);
    assert.equal(missing.valid, true);
    assert.equal(missing.empty, true);
    assert.deepEqual(missing.dirtyPages, []);

    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA page_size = 4096;');
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = OFF;');
      db.exec('PRAGMA wal_autocheckpoint = 0;');
      db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');

      // Empty 0-byte WAL after TRUNCATE checkpoint
      const empty = parseSqliteWalDirtyPages(walPath, DEFAULT_PAGE_SIZE);
      assert.equal(empty.valid, true);
      assert.equal(empty.empty, true);

      // Committed transaction produces valid dirty pages with dbSizePages > 0
      db.exec('BEGIN IMMEDIATE;');
      for (let i = 0; i < 20; i += 1) {
        db.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run(`k-${i}`, 'payload-'.repeat(60));
      }
      db.exec('COMMIT;');

      const committed = parseSqliteWalDirtyPages(walPath, DEFAULT_PAGE_SIZE);
      assert.equal(committed.valid, true);
      assert.equal(committed.empty, false);
      assert.ok(committed.committedFrames > 0);
      assert.ok(committed.dirtyPages.length > 0);
      assert.ok(committed.dbSizePages !== null && committed.dbSizePages > 0);

      // Corrupted copy: flipped byte in frame payload must fail checksum verification
      const corruptPayloadPath = path.join(tmpDir, 'corrupt-payload-wal');
      const rawWal = fs.readFileSync(walPath);
      const flippedPayload = Buffer.from(rawWal);
      flippedPayload[32 + 24 + 100] ^= 0xff;
      fs.writeFileSync(corruptPayloadPath, flippedPayload);
      const badChecksum = parseSqliteWalDirtyPages(corruptPayloadPath, DEFAULT_PAGE_SIZE);
      assert.equal(badChecksum.valid, false);
      assert.equal(badChecksum.reason, 'wal_frame_checksum_mismatch');

      // Corrupted magic
      const corruptMagicPath = path.join(tmpDir, 'corrupt-magic-wal');
      const badMagicBuf = Buffer.from(rawWal);
      badMagicBuf[0] ^= 0xff;
      fs.writeFileSync(corruptMagicPath, badMagicBuf);
      const badMagic = parseSqliteWalDirtyPages(corruptMagicPath, DEFAULT_PAGE_SIZE);
      assert.equal(badMagic.valid, false);
      assert.equal(badMagic.reason, 'invalid_wal_magic');

      // Wrong page size
      const wrongPageSize = parseSqliteWalDirtyPages(walPath, 8192);
      assert.equal(wrongPageSize.valid, false);
      assert.equal(wrongPageSize.reason, 'wal_page_size_mismatch');

      // Trailing partial frame
      const partialFramePath = path.join(tmpDir, 'partial-frame-wal');
      fs.writeFileSync(partialFramePath, Buffer.concat([rawWal, Buffer.alloc(128, 0xaa)]));
      const partial = parseSqliteWalDirtyPages(partialFramePath, DEFAULT_PAGE_SIZE);
      assert.equal(partial.valid, false);
      assert.equal(partial.reason, 'wal_trailing_partial_frame');

      // Checkpoint and test rolled-back transaction (uncommitted frames only)
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      db.exec('BEGIN IMMEDIATE;');
      for (let i = 0; i < 40; i += 1) {
        db.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run(`rb-${i}`, 'rollback-'.repeat(80));
      }
      db.exec('ROLLBACK;');

      const afterRb = parseSqliteWalDirtyPages(walPath, DEFAULT_PAGE_SIZE);
      assert.equal(afterRb.valid, true);
      assert.equal(afterRb.committedFrames, 0);
      assert.deepEqual(afterRb.dirtyPages, []);
    } finally {
      db.close();
    }
  }),
);

test(
  'WAL-guided libraryDb flush achieves 100% bit-for-bit parity (0 changed pages on full syncFromFile) and survives rollback, out-of-band checkpoint, and VACUUM shrink',
  withTempDir((tmpDir) => {
    const dbPath = path.join(tmpDir, 'parity-library.db');
    const keyHex = crypto.randomBytes(32).toString('hex');

    setLibraryDbPathForTests(dbPath);
    setLibraryEncryptionKeyForTests(keyHex);
    const db = getLibraryDb();

    // Verify disposable working-file PRAGMAs in page-store mode
    const syncMode = db.prepare('PRAGMA synchronous').get() as { synchronous?: number };
    const autoCp = db.prepare('PRAGMA wal_autocheckpoint').get() as { wal_autocheckpoint?: number };
    assert.equal(syncMode.synchronous, 0);
    assert.equal(autoCp.wal_autocheckpoint, 0);

    // Seed enough data (> 80 pages) so 1-row edits stay well below 25% dirty threshold
    const now = new Date().toISOString();
    const bigText = 'Cryogenic niobium superconducting resonator parity test payload. '.repeat(25);
    runLibraryDbTransaction((txDb) => {
      const insDoc = txDb.prepare(
        `INSERT INTO documents (
          id, sha256, filename, title, authors_json, kind, mime_type, size_bytes,
          page_count, word_count, executive_summary, key_points_json, entities_json, tags_json,
          ocr_engine, embedding_model, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, '[]', 'markdown', 'text/markdown', 2048, 1, 200, 'sum', '[]', '[]', '[]', 'native', 'none', 'ready', ?, ?)`,
      );
      const insPage = txDb.prepare(
        'INSERT INTO document_pages (doc_id, page_number, heading, text, word_count) VALUES (?, 1, ?, ?, 200)',
      );
      for (let i = 0; i < 120; i += 1) {
        const id = `parity-doc-${i}`;
        insDoc.run(id, computeSha256(id), `${id}.md`, `Parity Doc ${i}`, now, now);
        insPage.run(id, 'Section', `${bigText} #${i}`);
      }
    });

    const statsAfterSeed = getLibraryEncryptionStatus().stats;
    assert.ok(statsAfterSeed);
    assert.ok(statsAfterSeed.pageCount >= 60, `Expected >= 60 pages, got ${statsAfterSeed.pageCount}`);

    // 1. WAL-guided 1-row metadata update
    updateLibraryDocumentMetadata('parity-doc-0', { title: 'WAL Guided Update 1' });
    updateLibraryDocumentMetadata('parity-doc-5', { title: 'WAL Guided Update 2' });
    const statsAfterEdit = getLibraryEncryptionStatus().stats;
    assert.ok(statsAfterEdit);
    assert.ok(statsAfterEdit.lastFlushPagesWritten > 0);
    assert.ok(
      statsAfterEdit.lastFlushPagesWritten < Math.floor(statsAfterEdit.pageCount * 0.25),
      `Expected WAL-guided flush to touch < 25% of pages, got ${statsAfterEdit.lastFlushPagesWritten}/${statsAfterEdit.pageCount}`,
    );

    // 2. Rollback followed by another commit must keep DB consistent
    assert.throws(() => {
      runLibraryDbTransaction((txDb) => {
        txDb
          .prepare('UPDATE documents SET title = ? WHERE id = ?')
          .run('SHOULD-ROLLBACK-TITLE', 'parity-doc-1');
        throw new Error('simulated crash/rollback');
      });
    }, /simulated crash\/rollback/);
    updateLibraryDocumentMetadata('parity-doc-2', { title: 'Post Rollback Commit' });

    // 3. Out-of-band direct SQLite write + manual checkpoint before flushLibraryDb must safely fallback
    db.prepare('UPDATE documents SET title = ? WHERE id = ?').run('Out Of Band Edit', 'parity-doc-3');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const outOfBandFlush = flushLibraryDb();
    assert.ok(outOfBandFlush);
    assert.ok(outOfBandFlush.pagesWritten > 0);

    // 3b. Out-of-band write + manual checkpoint FOLLOWED by another write (skipped WAL checkpointSeq) must also safely fallback
    db.prepare('UPDATE documents SET title = ? WHERE id = ?').run('Out Of Band Before Second', 'parity-doc-4');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.prepare('UPDATE documents SET title = ? WHERE id = ?').run('Second After Out Of Band', 'parity-doc-115');
    const outOfBandFollowedFlush = flushLibraryDb();
    assert.ok(outOfBandFollowedFlush);
    assert.ok(outOfBandFollowedFlush.pagesWritten >= 1);

    // 4. Verify exact bit-for-bit parity between materialized encrypted store and full syncFromFile
    closeLibraryDb();
    const verifyStore = new EncryptedPageStore({
      filePath: dbPath,
      masterKey: keyHex,
      pageSize: DEFAULT_PAGE_SIZE,
    });
    const materializedPath = path.join(tmpDir, 'verify-parity.db');
    verifyStore.materializeToFile(materializedPath);
    const fullResync = verifyStore.syncFromFile(materializedPath);
    assert.equal(fullResync.changedPages, 0, 'Expected 0 changed pages (100% bit-for-bit parity)');
    verifyStore.close();

    // 5. Reopen via libraryDb and verify integrity + all committed mutations + rollback absence
    setLibraryDbPathForTests(dbPath);
    setLibraryEncryptionKeyForTests(keyHex);
    const reopenedDb = getLibraryDb();
    const integrity = reopenedDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string };
    assert.equal(integrity.integrity_check, 'ok');
    const docs = listLibraryDocuments();
    assert.equal(docs.length, 120);
    assert.equal(docs.find((d) => d.id === 'parity-doc-0')?.title, 'WAL Guided Update 1');
    assert.equal(docs.find((d) => d.id === 'parity-doc-1')?.title, 'Parity Doc 1');
    assert.equal(docs.find((d) => d.id === 'parity-doc-2')?.title, 'Post Rollback Commit');
    assert.equal(docs.find((d) => d.id === 'parity-doc-3')?.title, 'Out Of Band Edit');
    assert.equal(docs.find((d) => d.id === 'parity-doc-4')?.title, 'Out Of Band Before Second');
    assert.equal(docs.find((d) => d.id === 'parity-doc-5')?.title, 'WAL Guided Update 2');
    assert.equal(docs.find((d) => d.id === 'parity-doc-115')?.title, 'Second After Out Of Band');

    // 6. VACUUM shrink fallback test
    const sizeBeforeVacuum = getLibraryEncryptionStatus().stats!.logicalSize;
    for (let i = 10; i < 120; i += 1) {
      deleteLibraryDocument(`parity-doc-${i}`);
    }
    reopenedDb.exec('VACUUM;');
    flushLibraryDb();
    const sizeAfterVacuum = getLibraryEncryptionStatus().stats!.logicalSize;
    assert.ok(
      sizeAfterVacuum < sizeBeforeVacuum,
      `Expected VACUUM to shrink encrypted store (${sizeAfterVacuum} < ${sizeBeforeVacuum})`,
    );

    closeLibraryDb();
    setLibraryDbPathForTests(dbPath);
    setLibraryEncryptionKeyForTests(keyHex);
    const postVacuumDb = getLibraryDb();
    const postVacuumIntegrity = postVacuumDb.prepare('PRAGMA integrity_check').get() as {
      integrity_check?: string;
    };
    assert.equal(postVacuumIntegrity.integrity_check, 'ok');
    assert.equal(listLibraryDocuments().length, 10);
  }),
);

test(
  'chunked syncFromFile and materializeToFile preserve exact byte-for-bit parity across >2MB multi-chunk payloads with non-aligned tail',
  withTempDir((tmpDir) => {
    const encPath = path.join(tmpDir, 'multichunk.enc');
    const srcPath = path.join(tmpDir, 'src.bin');
    const outPath = path.join(tmpDir, 'out.bin');
    const key = crypto.randomBytes(32);

    // 2.5 MB + 333 bytes (non-page-aligned tail, spans 3 x 1MB chunks)
    const original = crypto.randomBytes(2 * 1024 * 1024 + 512 * 1024 + 333);
    fs.writeFileSync(srcPath, original);

    const store = new EncryptedPageStore({ filePath: encPath, masterKey: key, pageSize: DEFAULT_PAGE_SIZE });
    const firstSync = store.syncFromFile(srcPath);
    assert.equal(firstSync.changedPages, Math.ceil(original.length / DEFAULT_PAGE_SIZE));
    store.flush();

    // Second sync with identical file must report 0 changed pages
    const noopSync = store.syncFromFile(srcPath);
    assert.equal(noopSync.changedPages, 0);

    // Mutate 1 page via syncDirtyPagesFromFile
    const mutated = Buffer.from(original);
    mutated[4096 * 300 + 17] ^= 0x55;
    fs.writeFileSync(srcPath, mutated);
    const dirtySync = store.syncDirtyPagesFromFile(srcPath, [0, 300]);
    assert.equal(dirtySync.changedPages, 1);
    store.flush();

    // Full sync after dirty sync must report 0 changed pages
    const parityCheck = store.syncFromFile(srcPath);
    assert.equal(parityCheck.changedPages, 0);
    store.close();

    // Reopen and materialize with chunked I/O
    const reopened = new EncryptedPageStore({ filePath: encPath, masterKey: key, pageSize: DEFAULT_PAGE_SIZE });
    reopened.materializeToFile(outPath);
    reopened.close();

    const materialized = fs.readFileSync(outPath);
    assert.equal(materialized.length, mutated.length);
    assert.equal(materialized.equals(mutated), true);
  }),
);
