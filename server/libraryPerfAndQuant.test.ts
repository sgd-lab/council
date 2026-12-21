import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  closeLibraryDb,
  getVectorCacheStats,
  hybridSearchLibrary,
  invalidateVectorCache,
  isVectorQuantizationEnabled,
  listLibraryDocumentsPage,
  quantizeVectorToInt8,
  searchVectorsDirect,
  setLibraryDbPathForTests,
  setVectorQuantizationEnabled,
  upsertLibraryDocument,
} from './libraryDb';
import { createLibraryRouter } from './routes/libraryRoutes';

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalize(vec: number[]): number[] {
  let normSq = 0;
  for (const v of vec) normSq += v * v;
  const inv = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
  return vec.map((v) => v * inv);
}

describe('WS12 library performance, int8 quantization & pagination', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-ws12-lib-'));
    dbPath = path.join(tmpDir, 'library.db');
    setLibraryDbPathForTests(dbPath);
    setVectorQuantizationEnabled(true);
  });

  afterEach(() => {
    setVectorQuantizationEnabled(null);
    closeLibraryDb();
    setLibraryDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('quantizes unit vectors with ~4x smaller cache footprint and recall@10 >= 0.95 vs Float32', () => {
    const DIM = 384;
    const DOCS = 240;
    const TOPICS = 6;
    const rng = createSeededRng(424242);

    const centers: number[][] = Array.from({ length: TOPICS }, () =>
      normalize(Array.from({ length: DIM }, () => rng() * 2 - 1)),
    );

    const sampleQ = quantizeVectorToInt8(centers[0]);
    assert.equal(sampleQ.q8.length, DIM);
    assert.ok(sampleQ.scale > 0);

    for (let i = 0; i < DOCS; i += 1) {
      const topic = i % TOPICS;
      const vec = normalize(centers[topic].map((v) => v + (rng() * 2 - 1) * 0.28));
      upsertLibraryDocument({
        id: `qdoc-${String(i).padStart(4, '0')}`,
        sha256: `sha-q-${i}`,
        filename: `q-${i}.pdf`,
        title: `Quant Paper ${i} Topic ${topic}`,
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        tags: [topic % 2 === 0 ? 'even-topic' : 'odd-topic', `t${topic}`],
        pages: [{ pageNumber: 1, text: `Body text for topic ${topic} paper ${i}.`, wordCount: 8 }],
        chunks: [
          {
            id: `qdoc-${String(i).padStart(4, '0')}#c01`,
            docId: `qdoc-${String(i).padStart(4, '0')}`,
            docTitle: `Quant Paper ${i} Topic ${topic}`,
            pageNumber: 1,
            sectionHeading: 'Abstract',
            chunkIndex: 0,
            text: `Experimental results on topic ${topic} sample ${i}.`,
            tokenEstimate: 10,
            charStart: 0,
            charEnd: 48,
            embedding: vec,
            embeddingModel: 'test-384',
          },
        ],
        createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
      });
    }

    // Float32 baseline
    invalidateVectorCache();
    setVectorQuantizationEnabled(false);
    assert.equal(isVectorQuantizationEnabled(), false);

    const queryVecs = Array.from({ length: 12 }, (_, q) =>
      normalize(centers[q % TOPICS].map((v) => v + (rng() * 2 - 1) * 0.18)),
    );
    const exactTop = queryVecs.map((q) =>
      searchVectorsDirect(q, { topK: 10, mode: 'float32' }),
    );
    const f32Stats = getVectorCacheStats();
    assert.equal(f32Stats.totalVectors, DOCS);

    // Int8 quantized + exact Float32 rescore
    invalidateVectorCache();
    setVectorQuantizationEnabled(true);
    assert.equal(isVectorQuantizationEnabled(), true);

    let recallSum = 0;
    for (let i = 0; i < queryVecs.length; i += 1) {
      const approxHits = searchVectorsDirect(queryVecs[i], {
        topK: 10,
        mode: 'int8',
        oversampleFactor: 5,
      });
      const exactSet = new Set(exactTop[i].map((h) => h.id));
      const overlap = approxHits.filter((h) => exactSet.has(h.id)).length;
      recallSum += overlap / Math.max(1, exactSet.size);
    }
    const i8Stats = getVectorCacheStats();
    const meanRecall = recallSum / queryVecs.length;
    const compressionRatio = f32Stats.totalBytes / i8Stats.totalBytes;

    assert.equal(i8Stats.totalVectors, DOCS);
    assert.ok(
      compressionRatio >= 3.9,
      `Expected ~4x vector cache reduction, got ${compressionRatio.toFixed(2)}x`,
    );
    assert.ok(
      meanRecall >= 0.95,
      `Expected recall@10 >= 0.95, got ${meanRecall.toFixed(4)}`,
    );

    // Confirm hybridSearchLibrary uses int8 mode cleanly
    const hybrid = hybridSearchLibrary({
      query: 'experimental results topic 1',
      queryEmbedding: queryVecs[1],
      topK: 5,
    });
    assert.equal(hybrid.usedVectorSearch, true);
    assert.ok(hybrid.hits.length > 0);
  });

  it('paginates and SQL-filters documents via listLibraryDocumentsPage and GET /api/library', async () => {
    for (let i = 0; i < 35; i += 1) {
      upsertLibraryDocument({
        id: `pdoc-${String(i).padStart(3, '0')}`,
        sha256: `sha-p-${i}`,
        filename: `p-${i}.pdf`,
        title: i % 3 === 0 ? `Alpha Battery ${i}` : `Beta Solar ${i}`,
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: 512,
        tags: [i % 2 === 0 ? 'battery' : 'solar', 'reviewed'],
        pages: [{ pageNumber: 1, text: `Doc ${i}`, wordCount: 2 }],
        chunks: [],
        createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      });
    }

    const p1 = listLibraryDocumentsPage({ limit: 10, offset: 0, tag: 'battery' });
    assert.equal(p1.total, 18);
    assert.equal(p1.documents.length, 10);
    assert.equal(p1.hasMore, true);
    assert.ok(p1.documents.every((d) => d.tags.includes('battery')));

    const p2 = listLibraryDocumentsPage({ limit: 10, offset: 10, tag: 'battery' });
    assert.equal(p2.total, 18);
    assert.equal(p2.documents.length, 8);
    assert.equal(p2.hasMore, false);

    const searchFiltered = listLibraryDocumentsPage({ limit: 20, offset: 0, search: 'Alpha' });
    assert.equal(searchFiltered.total, 12);
    assert.ok(searchFiltered.documents.every((d) => d.title.includes('Alpha')));

    // HTTP endpoint check (backward-compatible default + paginated query params)
    const app = express();
    app.use(createLibraryRouter());
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      const defaultRes = await fetch(`${base}/api/library/documents`);
      assert.equal(defaultRes.status, 200);
      const defaultJson = (await defaultRes.json()) as {
        documents: unknown[];
        collections: unknown[];
        tags: string[];
        total?: number;
      };
      assert.equal(defaultJson.documents.length, 35);
      assert.equal(defaultJson.total, undefined);
      assert.ok(Array.isArray(defaultJson.collections));
      assert.ok(defaultJson.tags.includes('battery'));

      const pageRes = await fetch(`${base}/api/library?limit=5&offset=0&tag=solar&search=Beta`);
      assert.equal(pageRes.status, 200);
      const pageJson = (await pageRes.json()) as {
        documents: Array<{ tags: string[]; title: string }>;
        total: number;
        limit: number;
        offset: number;
        hasMore: boolean;
      };
      assert.equal(pageJson.limit, 5);
      assert.equal(pageJson.offset, 0);
      assert.equal(pageJson.documents.length, 5);
      assert.equal(pageJson.hasMore, true);
      assert.ok(pageJson.documents.every((d) => d.tags.includes('solar') && d.title.includes('Beta')));
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});
