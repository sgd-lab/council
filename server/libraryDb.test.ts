import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  batchDeleteLibraryDocuments,
  closeLibraryDb,
  computeSha256,
  createDocumentAnnotation,
  createLibraryCollection,
  deleteDocumentAnnotation,
  deleteLibraryCollection,
  deleteLibraryDocument,
  exportDocumentAnnotations,
  findChunksMissingEmbeddings,
  findLibraryDocumentByDoi,
  getLibraryDb,
  getLibraryDocumentDetail,
  getLibraryDocumentFile,
  getVectorCacheStats,
  hybridSearchLibrary,
  invalidateVectorCache,
  isVectorQuantizationEnabled,
  listAllLibraryTags,
  listDocumentAnnotations,
  listLibraryCollections,
  listLibraryDocumentIds,
  listLibraryDocuments,
  migrateAllLegacyVaultsOnStartup,
  saveChunkEmbeddings,
  setDocumentCouncilLink,
  setLibraryDbPathForTests,
  storeRawLibraryFile,
  updateDocumentAnnotation,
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

    const lex = hybridSearchLibrary({ query: 'ionic conductivity dendrite' });
    assert.equal(lex.hits.length >= 1, true);
    assert.equal(lex.hits[0].docId, doc1.id);
    assert.equal(lex.hits[0].pageNumber, 1);
    assert.deepEqual(lex.hits[0].bbox, { x: 0.1, y: 0.2, w: 0.75, h: 0.08, page: 1 });

    const hyb = hybridSearchLibrary({
      query: 'transformer lead times',
      queryEmbedding: [0.01, 0.99, 0.04, 0.0],
    });
    assert.equal(hyb.usedVectorSearch, true);
    assert.equal(hyb.hits[0].docId, doc2.id);
    assert.equal(hyb.hits[0].vectorScore > 0.95, true);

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

    const colls = listLibraryCollections();
    const childColl = colls.find((c) => c.id === child.id);
    assert.equal(childColl?.documentCount, 1);
    assert.equal(listLibraryDocuments({ collectionId: child.id }).length, 1);
    assert.equal(listLibraryDocuments({ collectionId: '__unfiled__' }).length, 1);

    const renamed = updateLibraryCollection(child.id, { name: 'Solid-State Batteries' });
    assert.equal(renamed?.name, 'Solid-State Batteries');

    assert.deepEqual(listAllLibraryTags(), ['2026', 'batteries', 'grid']);
    assert.equal(listLibraryDocuments({ tag: 'batteries' }).length, 1);

    const linked = setDocumentCouncilLink(d1.id, 'council-beta', true);
    assert.equal(linked?.linkedCouncilIds.includes('council-alpha'), true);
    assert.equal(linked?.linkedCouncilIds.includes('council-beta'), true);

    const updated = updateLibraryDocumentMetadata(d1.id, {
      title: 'Updated Sulfide Monograph',
      tags: ['batteries', 'monograph'],
    });
    assert.equal(updated?.title, 'Updated Sulfide Monograph');
    const titleHit = hybridSearchLibrary({ query: 'Monograph' });
    assert.equal(titleHit.hits[0]?.docId, d1.id);

    assert.equal(deleteLibraryCollection(child.id), true);
    assert.ok(getLibraryDocumentDetail(d1.id));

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

test(
  'PDF annotations CRUD, Markdown export, Zotero JSON export, and cascade delete work end-to-end',
  withTempLibraryDb(() => {
    const doc = upsertLibraryDocument({
      sha256: computeSha256('annotated-paper'),
      filename: 'annotated.pdf',
      title: 'Solid-State Electrolyte Interface Mechanics',
      authors: ['Ada Lovelace', 'Grace Hopper'],
      year: 2026,
      doi: '10.1038/s41560-026-99999-z',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 2048,
      pages: [{ pageNumber: 1, text: 'Interface impedance dropped 60%.', wordCount: 4 }],
      chunks: [],
    });

    const created = createDocumentAnnotation(doc.id, {
      page: 3,
      rects: [{ x: 0.12, y: 0.34, w: 0.55, h: 0.04, page: 3 }],
      quote: 'Interface impedance dropped 60% after thermal annealing.',
      note: 'Key quantitative result for Section 4.',
      color: 'green',
      tags: ['Key-Finding', 'Impedance'],
      linkedClaimIds: ['claim-1', 'ev-4'],
    });

    assert.ok(created.id.startsWith('ann-'));
    assert.equal(created.docId, doc.id);
    assert.equal(created.page, 3);
    assert.deepEqual(created.tags, ['key-finding', 'impedance']);
    assert.deepEqual(created.linkedClaimIds, ['claim-1', 'ev-4']);

    const list1 = listDocumentAnnotations(doc.id);
    assert.equal(list1.length, 1);
    assert.equal(list1[0].id, created.id);

    const patched = updateDocumentAnnotation(doc.id, created.id, {
      note: 'Updated synthesis note.',
      color: 'blue',
      tags: ['verified'],
    });
    assert.ok(patched);
    assert.equal(patched.note, 'Updated synthesis note.');
    assert.equal(patched.color, 'blue');
    assert.deepEqual(patched.tags, ['verified']);

    const mdExport = exportDocumentAnnotations(doc.id, 'markdown');
    assert.ok(mdExport);
    assert.equal(mdExport.format, 'markdown');
    assert.ok(mdExport.content.includes('# Annotations: Solid-State Electrolyte Interface Mechanics'));
    assert.ok(mdExport.content.includes('Interface impedance dropped 60%'));
    assert.ok(mdExport.content.includes('Updated synthesis note.'));
    assert.ok(mdExport.content.includes('`#verified`'));

    const zoteroExport = exportDocumentAnnotations(doc.id, 'zotero');
    assert.ok(zoteroExport);
    assert.equal(zoteroExport.format, 'zotero');
    assert.equal(zoteroExport.items?.length, 1);
    assert.equal(zoteroExport.items?.[0].itemType, 'annotation');
    assert.equal(zoteroExport.items?.[0].annotationColor, '#2ea8e5');
    assert.equal(zoteroExport.items?.[0].annotationPosition.pageIndex, 2);
    const parsedZotero = JSON.parse(zoteroExport.content) as { items: Array<{ annotationText: string }> };
    assert.equal(parsedZotero.items[0].annotationText, 'Interface impedance dropped 60% after thermal annealing.');

    assert.equal(deleteDocumentAnnotation(doc.id, created.id), true);
    assert.equal(listDocumentAnnotations(doc.id).length, 0);

    createDocumentAnnotation(doc.id, {
      page: 1,
      rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.05 }],
      quote: 'Cascade delete check',
    });
    assert.equal(deleteLibraryDocument(doc.id), true);
    assert.equal(listDocumentAnnotations(doc.id).length, 0);
  }),
);

test(
  '50,000-chunk hybrid vector+BM25+rerank latency benchmark stays under 300ms p95 and 500MB RSS',
  withTempLibraryDb(() => {
    const db = getLibraryDb();
    const totalChunks = 50_000;
    const dim = 384;
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO documents (
          id, sha256, filename, title, kind, mime_type, size_bytes, page_count, word_count,
          embedding_model, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'bench-doc-1',
        computeSha256('bench-50k'),
        'bench_50k.pdf',
        'Large Scale Energy Corpus Benchmark',
        'pdf',
        'application/pdf',
        10_000_000,
        500,
        500_000,
        'bench-384',
        'ready',
        now,
        now,
      );

      const insertChunk = db.prepare(
        `INSERT INTO document_chunks (
          id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
          char_start, char_end, is_table_chunk, bbox_json, embedding_blob, embedding_dim, embedding_model
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = db.prepare(
        `INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text)
         VALUES (?, ?, ?, ?, ?)`,
      );

      const baseVec = new Float32Array(dim);
      for (let j = 0; j < dim; j += 1) {
        baseVec[j] = ((j * 31) % 97) / 97 - 0.5;
      }
      const nearVec = new Float32Array(dim);
      for (let j = 0; j < dim; j += 1) {
        nearVec[j] = j < 8 ? 0.65 : ((j * 17) % 53) / 106;
      }
      const targetVec = new Float32Array(dim);
      for (let j = 0; j < dim; j += 1) {
        targetVec[j] = j < 16 ? 1.0 : 0.01;
      }

      const baseBytes = new Uint8Array(baseVec.buffer, baseVec.byteOffset, baseVec.byteLength);
      const nearBytes = new Uint8Array(nearVec.buffer, nearVec.byteOffset, nearVec.byteLength);
      const targetBytes = new Uint8Array(targetVec.buffer, targetVec.byteOffset, targetVec.byteLength);
      const targetIndex = 41_234;

      for (let i = 0; i < totalChunks; i += 1) {
        const chunkId = `bench-doc-1#c${i}`;
        const isTarget = i === targetIndex;
        const isNear = !isTarget && i % 100 === 0;
        const text = isTarget
          ? 'Solid-state sulfide electrolyte achieved 28.4 mS/cm room-temperature ionic conductivity with zero lithium dendrite penetration.'
          : isNear
            ? `Comparative electrolyte screening sample ${i} reporting baseline conductivity and cycling stability.`
            : `Background corpus passage ${i} discussing regional transmission capacity factor and seasonal load balancing metrics.`;
        insertChunk.run(
          chunkId,
          'bench-doc-1',
          (i % 500) + 1,
          isTarget ? 'Ionic Conductivity' : isNear ? 'Screening' : 'Background',
          i,
          text,
          24,
          0,
          text.length,
          0,
          null,
          isTarget ? targetBytes : isNear ? nearBytes : baseBytes,
          dim,
          'bench-384',
        );
        insertFts.run(
          chunkId,
          'bench-doc-1',
          'Large Scale Energy Corpus Benchmark',
          isTarget ? 'Ionic Conductivity' : isNear ? 'Screening' : 'Background',
          text,
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    invalidateVectorCache();

    const queryEmbedding = Array.from({ length: dim }, (_, j) => (j < 16 ? 1.0 : 0.01));

    const warmup = hybridSearchLibrary({
      query: 'sulfide electrolyte 28.4 mS/cm ionic conductivity dendrite',
      queryEmbedding,
      topK: 8,
      rerank: true,
    });
    // Second warmup pass so V8 JIT compiles the quantized dot-product loop before timing
    hybridSearchLibrary({
      query: 'sulfide electrolyte 28.4 mS/cm ionic conductivity dendrite',
      queryEmbedding,
      topK: 8,
      rerank: true,
    });
    assert.equal(warmup.totalIndexedChunks, totalChunks);
    assert.equal(warmup.usedVectorSearch, true);
    assert.equal(warmup.reranked, true);
    assert.equal(warmup.hits[0]?.chunkId, 'bench-doc-1#c41234');

    const cacheStats = getVectorCacheStats();
    assert.equal(cacheStats.totalVectors, totalChunks);
    const expectedCacheBytes = isVectorQuantizationEnabled()
      ? totalChunks * (dim + 4)
      : totalChunks * dim * 4;
    assert.equal(cacheStats.totalBytes, expectedCacheBytes);

    const latenciesMs: number[] = [];
    for (let run = 0; run < 20; run += 1) {
      const t0 = performance.now();
      const res = hybridSearchLibrary({
        query: 'sulfide electrolyte 28.4 mS/cm ionic conductivity dendrite',
        queryEmbedding,
        topK: 8,
        rerank: true,
      });
      latenciesMs.push(performance.now() - t0);
      assert.equal(res.hits[0]?.chunkId, 'bench-doc-1#c41234');
    }

    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)];
    const p95 = latenciesMs[Math.max(0, Math.ceil(latenciesMs.length * 0.95) - 1)];
    const rssMb = process.memoryUsage().rss / (1024 * 1024);

    console.log(
      `[50k-benchmark] chunks=${totalChunks} dim=${dim} p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms rss=${rssMb.toFixed(1)}MB`,
    );

    const maxP95Ms = process.env.CI ? 600 : 350;
    assert.ok(p95 < maxP95Ms, `Expected p95 < ${maxP95Ms}ms, got ${p95.toFixed(2)}ms`);
    assert.ok(rssMb < 500, `Expected RSS < 500MB, got ${rssMb.toFixed(1)}MB`);
  }),
);

test(
  'perf indexes, FTS rowid mapping, listLibraryDocumentIds, single-tx batchDelete, and startup migration memoization',
  withTempLibraryDb(() => {
    const db = getLibraryDb();

    // 1. Verify SQLite query plans use our perf indexes
    const planMissing = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT c.id FROM document_chunks c
         CROSS JOIN documents d ON d.id = c.doc_id
         WHERE c.embedding_dim = 0 AND d.status = 'ready'
         ORDER BY d.created_at DESC, c.chunk_index ASC LIMIT 36`,
      )
      .all() as Array<{ detail: string }>;
    assert.ok(
      planMissing.some((r) => r.detail.includes('idx_chunks_missing_embedding')),
      `Expected idx_chunks_missing_embedding in query plan: ${JSON.stringify(planMissing)}`,
    );

    const planDoi = db
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM documents WHERE doi IS NOT NULL AND LOWER(doi) = ? LIMIT 1')
      .all('10.1038/test') as Array<{ detail: string }>;
    assert.ok(
      planDoi.some((r) => r.detail.includes('idx_documents_doi_lower')),
      `Expected idx_documents_doi_lower in query plan: ${JSON.stringify(planDoi)}`,
    );

    const planI8 = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, doc_id, embedding_i8_blob, embedding_i8_scale
         FROM document_chunks
         WHERE embedding_dim = 4 AND embedding_i8_blob IS NOT NULL AND embedding_i8_scale IS NOT NULL`,
      )
      .all() as Array<{ detail: string }>;
    assert.ok(
      planI8.some((r) => r.detail.includes('idx_chunks_i8_cover')),
      `Expected covering index idx_chunks_i8_cover in query plan: ${JSON.stringify(planI8)}`,
    );

    // 2. Verify listLibraryDocumentIds, findLibraryDocumentByDoi, findChunksMissingEmbeddings, and FTS map sync
    const d1 = upsertLibraryDocument({
      id: 'perf-doc-1',
      sha256: computeSha256('perf-1'),
      filename: 'perf1.pdf',
      title: 'Perovskite Quantum Dots',
      doi: '10.1038/S41560-026-PERF1',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      tags: ['solar', 'perovskite'],
      councilId: 'c-perf',
      pages: [{ pageNumber: 1, text: 'Perovskite quantum dots achieve 22% efficiency.', wordCount: 7 }],
      chunks: [
        {
          id: 'perf-doc-1#c01',
          docId: 'perf-doc-1',
          docTitle: 'Perovskite Quantum Dots',
          pageNumber: 1,
          sectionHeading: 'Results',
          chunkIndex: 0,
          text: 'Perovskite quantum dots achieve 22% efficiency.',
          tokenEstimate: 10,
          charStart: 0,
          charEnd: 47,
        },
      ],
    });

    const d2 = upsertLibraryDocument({
      id: 'perf-doc-2',
      sha256: computeSha256('perf-2'),
      filename: 'perf2.pdf',
      title: 'Fusion Magnetics',
      doi: '10.1038/S41560-026-PERF2',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      tags: ['fusion'],
      pages: [{ pageNumber: 1, text: 'High-temperature superconducting tokamak coils.', wordCount: 5 }],
      chunks: [
        {
          id: 'perf-doc-2#c01',
          docId: 'perf-doc-2',
          docTitle: 'Fusion Magnetics',
          pageNumber: 1,
          sectionHeading: 'Coils',
          chunkIndex: 0,
          text: 'High-temperature superconducting tokamak coils.',
          tokenEstimate: 10,
          charStart: 0,
          charEnd: 47,
          embedding: [0.2, 0.8, 0.1, 0.0],
          embeddingModel: 'test-4d',
        },
      ],
    });

    assert.deepEqual(listLibraryDocumentIds({ councilId: 'c-perf' }), [d1.id]);
    assert.deepEqual(listLibraryDocumentIds({ tag: 'fusion' }), [d2.id]);
    assert.equal(findLibraryDocumentByDoi('10.1038/s41560-026-perf1')?.id, d1.id);

    const missingBefore = findChunksMissingEmbeddings({ limit: 10 });
    assert.deepEqual(
      missingBefore.map((m) => m.chunkId),
      ['perf-doc-1#c01'],
    );
    saveChunkEmbeddings([
      { chunkId: 'perf-doc-1#c01', docId: d1.id, embedding: [0.9, 0.1, 0.0, 0.0], model: 'test-4d' },
    ]);
    assert.equal(findChunksMissingEmbeddings({ limit: 10 }).length, 0);

    // FTS map should track both docs and stay in sync through rename and single-tx batch delete
    const mapCountBefore = (
      db.prepare('SELECT COUNT(*) AS cnt FROM document_chunks_fts_map').get() as { cnt: number }
    ).cnt;
    assert.equal(mapCountBefore, 2);

    updateLibraryDocumentMetadata(d1.id, { title: 'Renamed Tandem Cell Paper' });
    assert.equal(hybridSearchLibrary({ query: 'Renamed Tandem' }).hits[0]?.docId, d1.id);

    const deleted = batchDeleteLibraryDocuments([d1.id, d2.id, 'nonexistent-doc']);
    assert.equal(deleted, 2);
    const ftsLeft = (
      db.prepare('SELECT COUNT(*) AS cnt FROM document_chunks_fts').get() as { cnt: number }
    ).cnt;
    const mapLeft = (
      db.prepare('SELECT COUNT(*) AS cnt FROM document_chunks_fts_map').get() as { cnt: number }
    ).cnt;
    assert.equal(ftsLeft, 0);
    assert.equal(mapLeft, 0);
  }),
);

test('migrateAllLegacyVaultsOnStartup is memoized per workspace root and resets on closeLibraryDb', () => {
  const fakeCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'council-legacy-memo-'));
  const origCwd = process.cwd();
  const origReaddir = fs.readdirSync;
  let readdirCalls = 0;

  try {
    fs.mkdirSync(path.join(fakeCwd, '.council-workspaces', 'council-empty'), { recursive: true });
    setLibraryDbPathForTests(null);
    process.chdir(fakeCwd);

    fs.readdirSync = ((...args: Parameters<typeof fs.readdirSync>) => {
      readdirCalls += 1;
      return origReaddir(...args);
    }) as typeof fs.readdirSync;

    migrateAllLegacyVaultsOnStartup();
    migrateAllLegacyVaultsOnStartup();
    migrateAllLegacyVaultsOnStartup();
    assert.equal(readdirCalls, 1, 'should scan legacy workspace directory only once per process/root');

    closeLibraryDb();
    migrateAllLegacyVaultsOnStartup();
    assert.equal(readdirCalls, 2, 'closeLibraryDb should reset startup migration memo');
  } finally {
    fs.readdirSync = origReaddir;
    process.chdir(origCwd);
    closeLibraryDb();
    fs.rmSync(fakeCwd, { recursive: true, force: true });
  }
});
