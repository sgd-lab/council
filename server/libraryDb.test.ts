import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  batchDeleteLibraryDocuments,
  closeLibraryDb,
  computeSha256,
  createLibraryCollection,
  deleteLibraryCollection,
  deleteLibraryDocument,
  getLibraryDb,
  getLibraryDocumentDetail,
  getLibraryDocumentFile,
  hybridSearchLibrary,
  listAllLibraryTags,
  listLibraryCollections,
  listLibraryDocuments,
  setDocumentCouncilLink,
  setLibraryDbPathForTests,
  storeRawLibraryFile,
  updateLibraryCollection,
  updateLibraryDocumentMetadata,
  upsertLibraryDocument,
} from './libraryDb';

function withTempLibraryDb(fn: (tmpDir: string) => Promise<void> | void) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-libdb-test-'));
    const dbPath = path.join(tmpDir, 'library.db');
    setLibraryDbPathForTests(dbPath);
    try {
      await fn(tmpDir);
    } finally {
      closeLibraryDb();
      setLibraryDbPathForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test(
  'SQLite initializes in WAL mode with FTS5 + Float32 vector hybrid retrieval',
  withTempLibraryDb(() => {
    const db = getLibraryDb();
    const mode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    assert.equal(mode.journal_mode.toLowerCase(), 'wal');

    const stored = storeRawLibraryFile(Buffer.from('Solid-state battery electrolyte data', 'utf8'), 'battery.txt');
    const doc1 = upsertLibraryDocument({
      sha256: stored.sha256,
      filename: 'battery.txt',
      filePath: stored.relativePath,
      title: 'Sulfide Solid-State Electrolytes 2026',
      authors: ['Ada Lovelace', 'Grace Hopper'],
      year: 2026,
      venue: 'Nature Energy',
      doi: '10.1038/s41560-026-00001-x',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 34,
      tags: ['solid-state', 'batteries'],
      pages: [
        {
          pageNumber: 1,
          heading: 'Ionic Conductivity',
          text: 'Sulfide electrolytes achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite penetration.',
          wordCount: 13,
          width: 612,
          height: 792,
        },
      ],
      chunks: [
        {
          id: 'c1',
          docId: 'pending',
          docTitle: 'Sulfide Solid-State Electrolytes 2026',
          pageNumber: 1,
          sectionHeading: 'Ionic Conductivity',
          chunkIndex: 0,
          text: 'Sulfide electrolytes achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite penetration.',
          tokenEstimate: 22,
          charStart: 0,
          charEnd: 103,
          bboxes: [{ x: 0.1, y: 0.2, w: 0.75, h: 0.08, page: 1 }],
          embedding: [0.95, 0.05, 0.0, 0.1],
          embeddingModel: 'test-embed',
        },
      ],
    });

    const doc2 = upsertLibraryDocument({
      sha256: computeSha256('Grid transformer supply chain delays'),
      filename: 'grid.md',
      title: 'HVDC Transformer Supply Bottlenecks',
      kind: 'markdown',
      mimeType: 'text/markdown',
      sizeBytes: 120,
      tags: ['grid', 'transformers'],
      pages: [
        {
          pageNumber: 1,
          heading: 'Lead Times',
          text: 'Large power transformer lead times extended to 180 weeks due to grain-oriented electrical steel shortages.',
          wordCount: 15,
        },
      ],
      chunks: [
        {
          id: 'c1',
          docId: 'pending',
          docTitle: 'HVDC Transformer Supply Bottlenecks',
          pageNumber: 1,
          sectionHeading: 'Lead Times',
          chunkIndex: 0,
          text: 'Large power transformer lead times extended to 180 weeks due to grain-oriented electrical steel shortages.',
          tokenEstimate: 24,
          charStart: 0,
          charEnd: 105,
          embedding: [0.02, 0.98, 0.05, 0.0],
          embeddingModel: 'test-embed',
        },
      ],
    });

    // Lexical FTS5 search
    const lex = hybridSearchLibrary({ query: 'ionic conductivity dendrite' });
    assert.equal(lex.hits.length >= 1, true);
    assert.equal(lex.hits[0].docId, doc1.id);
    assert.equal(lex.hits[0].pageNumber, 1);
    assert.deepEqual(lex.hits[0].bbox, { x: 0.1, y: 0.2, w: 0.75, h: 0.08, page: 1 });

    // Hybrid FTS5 + Float32 Vector search
    const hyb = hybridSearchLibrary({
      query: 'transformer lead times',
      queryEmbedding: [0.01, 0.99, 0.04, 0.0],
    });
    assert.equal(hyb.usedVectorSearch, true);
    assert.equal(hyb.hits[0].docId, doc2.id);
    assert.equal(hyb.hits[0].vectorScore > 0.95, true);

    // File resolution check
    const fileInfo = getLibraryDocumentFile(doc1.id);
    assert.ok(fileInfo);
    assert.equal(fs.existsSync(fileInfo.filePath), true);
  }),
);

test(
  'collections, tags, council many-to-many linking, and batch delete work cleanly',
  withTempLibraryDb(() => {
    const parent = createLibraryCollection({ name: 'Energy Storage', color: '#c45d2c' });
    const child = createLibraryCollection({ name: 'Solid State', parentId: parent.id });

    const d1 = upsertLibraryDocument({
      sha256: computeSha256('doc-one'),
      filename: 'one.md',
      title: 'Paper One',
      kind: 'markdown',
      mimeType: 'text/markdown',
      sizeBytes: 10,
      tags: ['Batteries', '2026'],
      collectionIds: [child.id],
      councilId: 'council-alpha',
      pages: [{ pageNumber: 1, text: 'Alpha content on batteries.', wordCount: 4 }],
      chunks: [
        {
          id: 'c1',
          docId: 'x',
          docTitle: 'Paper One',
          pageNumber: 1,
          sectionHeading: 'Intro',
          chunkIndex: 0,
          text: 'Alpha content on batteries.',
          tokenEstimate: 6,
          charStart: 0,
          charEnd: 27,
        },
      ],
    });

    const d2 = upsertLibraryDocument({
      sha256: computeSha256('doc-two'),
      filename: 'two.md',
      title: 'Paper Two',
      kind: 'markdown',
      mimeType: 'text/markdown',
      sizeBytes: 10,
      tags: ['grid'],
      pages: [{ pageNumber: 1, text: 'Unfiled grid paper.', wordCount: 3 }],
      chunks: [],
    });

    // Collections filter + counts
    const colls = listLibraryCollections();
    const childColl = colls.find((c) => c.id === child.id);
    assert.equal(childColl?.documentCount, 1);
    assert.equal(listLibraryDocuments({ collectionId: child.id }).length, 1);
    assert.equal(listLibraryDocuments({ collectionId: '__unfiled__' }).length, 1);

    // Rename collection
    const renamed = updateLibraryCollection(child.id, { name: 'Solid-State Batteries' });
    assert.equal(renamed?.name, 'Solid-State Batteries');

    // Tags list + filter
    assert.deepEqual(listAllLibraryTags(), ['2026', 'batteries', 'grid']);
    assert.equal(listLibraryDocuments({ tag: 'batteries' }).length, 1);

    // Link d1 to second council too
    const linked = setDocumentCouncilLink(d1.id, 'council-beta', true);
    assert.equal(linked?.linkedCouncilIds.includes('council-alpha'), true);
    assert.equal(linked?.linkedCouncilIds.includes('council-beta'), true);

    // Update metadata & title re-indexes FTS5
    const updated = updateLibraryDocumentMetadata(d1.id, {
      title: 'Updated Sulfide Monograph',
      tags: ['batteries', 'monograph'],
    });
    assert.equal(updated?.title, 'Updated Sulfide Monograph');
    const titleHit = hybridSearchLibrary({ query: 'Monograph' });
    assert.equal(titleHit.hits[0]?.docId, d1.id);

    // Delete collection does not delete doc
    assert.equal(deleteLibraryCollection(child.id), true);
    assert.ok(getLibraryDocumentDetail(d1.id));

    // Batch delete
    const deletedCount = batchDeleteLibraryDocuments([d1.id, d2.id]);
    assert.equal(deletedCount, 2);
    assert.equal(listLibraryDocuments().length, 0);
    assert.equal(deleteLibraryDocument(d1.id), false);
  }),
);

test(
  'concurrent parallel library upserts preserve every document without race loss',
  withTempLibraryDb(async () => {
    const count = 12;
    await Promise.all(
      Array.from({ length: count }, (_, idx) =>
        Promise.resolve().then(() =>
          upsertLibraryDocument({
            sha256: computeSha256(`parallel-doc-${idx}`),
            filename: `parallel_${idx}.md`,
            title: `Parallel Document ${idx}`,
            kind: 'markdown',
            mimeType: 'text/markdown',
            sizeBytes: 64,
            councilId: 'parallel-council',
            pages: [{ pageNumber: 1, text: `Concurrent finding number ${idx} on grid inertia.`, wordCount: 8 }],
            chunks: [
              {
                id: 'c1',
                docId: 'p',
                docTitle: `Parallel Document ${idx}`,
                pageNumber: 1,
                sectionHeading: 'Findings',
                chunkIndex: 0,
                text: `Concurrent finding number ${idx} on grid inertia.`,
                tokenEstimate: 10,
                charStart: 0,
                charEnd: 48,
              },
            ],
          }),
        ),
      ),
    );

    const docs = listLibraryDocuments({ councilId: 'parallel-council' });
    assert.equal(docs.length, count);
    const search = hybridSearchLibrary({ query: 'grid inertia', councilId: 'parallel-council', topK: 15 });
    assert.equal(search.hits.length, count);
  }),
);
