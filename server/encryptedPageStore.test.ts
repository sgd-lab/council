import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PAGE_SIZE,
  EncryptedPageStore,
  EncryptedPageStoreIntegrityError,
  PAGE_STORE_HEADER_SIZE,
  encryptLegacySingleBlob,
  isEncryptedPageStoreFile,
} from './encryptedPageStore';
import {
  closeLibraryDb,
  computeSha256,
  flushLibraryDb,
  getLibraryDb,
  getLibraryEncryptionStatus,
  hybridSearchLibrary,
  listLibraryDocuments,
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
