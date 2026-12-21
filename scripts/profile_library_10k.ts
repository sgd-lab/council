import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  closeLibraryDb,
  getLibraryDb,
  getVectorCacheStats,
  invalidateVectorCache,
  listLibraryDocuments,
  listLibraryDocumentsPage,
  quantizeVectorToInt8,
  searchVectorsDirect,
  setLibraryDbPathForTests,
  setVectorQuantizationEnabled,
  upsertLibraryDocument,
} from '../server/libraryDb';

const DOC_COUNT = Number(process.env.COUNCIL_PROFILE_DOCS ?? 10_000);
const CHUNKS_PER_DOC = Number(process.env.COUNCIL_PROFILE_CHUNKS_PER_DOC ?? 2);
const DIM = Number(process.env.COUNCIL_PROFILE_DIM ?? 384);
const QUERIES = 20;
const TOP_K = 10;

const TOPICS = [
  'perovskite solar photovoltaic efficiency stability',
  'solid-state lithium battery electrolyte conductivity',
  'carbon capture direct air sorbent regeneration',
  'hydrogen electrolyzer catalyst membrane durability',
  'transformer attention sparse quantization inference',
  'grid-scale thermal energy storage phase change',
  'biochar soil carbon sequestration agricultural yield',
  'crispr base editing off-target genomic specificity',
  'offshore wind turbine wake modeling turbulence',
  'superconducting magnet tokamak fusion plasma confinement',
];

const TAG_POOL = [
  'energy',
  'materials',
  'climate',
  'ml',
  'biology',
  'physics',
  'review',
  'benchmark',
  'grid',
  'policy',
];

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTopicCenters(count: number, dim: number, rng: () => number): Float32Array[] {
  const centers: Float32Array[] = [];
  for (let c = 0; c < count; c += 1) {
    const v = new Float32Array(dim);
    let normSq = 0;
    for (let j = 0; j < dim; j += 1) {
      const val = rng() * 2 - 1;
      v[j] = val;
      normSq += val * val;
    }
    const inv = 1 / Math.sqrt(normSq);
    for (let j = 0; j < dim; j += 1) v[j] *= inv;
    centers.push(v);
  }
  return centers;
}

function makePerturbedVector(
  center: Float32Array,
  noiseScale: number,
  rng: () => number,
): Float32Array {
  const dim = center.length;
  const v = new Float32Array(dim);
  let normSq = 0;
  for (let j = 0; j < dim; j += 1) {
    const n = (rng() * 2 - 1) * noiseScale;
    const val = center[j] + n;
    v[j] = val;
    normSq += val * val;
  }
  const inv = 1 / Math.sqrt(normSq);
  for (let j = 0; j < dim; j += 1) v[j] *= inv;
  return v;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function memSnapshotMb(): { rssMb: number; heapUsedMb: number } {
  const m = process.memoryUsage();
  return {
    rssMb: round(m.rss / (1024 * 1024)),
    heapUsedMb: round(m.heapUsed / (1024 * 1024)),
  };
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-lib-10k-'));
  const dbPath = path.join(tmpDir, 'library.db');
  const rng = createSeededRng(20261221);
  const topicCenters = makeTopicCenters(TOPICS.length, DIM, rng);

  try {
    setLibraryDbPathForTests(dbPath);
    const db = getLibraryDb();

    // 1. Measure realistic upsertLibraryDocument ingestion throughput (sample 100 docs)
    const sampleCount = 100;
    const sampleStart = performance.now();
    for (let i = 0; i < sampleCount; i += 1) {
      const topicIdx = i % TOPICS.length;
      const vec = Array.from(makePerturbedVector(topicCenters[topicIdx], 0.35, rng));
      const tag = TAG_POOL[topicIdx % TAG_POOL.length];
      upsertLibraryDocument({
        id: `doc-${String(i).padStart(5, '0')}`,
        sha256: `sha-sample-${i}`,
        filename: `paper-${i}.pdf`,
        title: `Study ${i}: ${TOPICS[topicIdx]}`,
        authors: [`Researcher ${i % 50}`],
        year: 2018 + (i % 9),
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: 120_000,
        tags: [tag, i % 2 === 0 ? 'peer-reviewed' : 'preprint'],
        pages: [{ pageNumber: 1, text: `Findings on ${TOPICS[topicIdx]} in trial ${i}.`, wordCount: 8 }],
        chunks: Array.from({ length: CHUNKS_PER_DOC }, (_, c) => ({
          id: `doc-${String(i).padStart(5, '0')}#c${c}`,
          docId: `doc-${String(i).padStart(5, '0')}`,
          docTitle: `Study ${i}: ${TOPICS[topicIdx]}`,
          pageNumber: c + 1,
          sectionHeading: c === 0 ? 'Abstract' : 'Results',
          chunkIndex: c,
          text: `Empirical benchmark ${i}.${c} investigating ${TOPICS[topicIdx]} with reported gain ${round(5 + (i % 30) * 0.4, 1)}%.`,
          tokenEstimate: 22,
          charStart: 0,
          charEnd: 110,
          embedding: c === 0 ? vec : Array.from(makePerturbedVector(topicCenters[topicIdx], 0.45, rng)),
          embeddingModel: 'synthetic-384',
        })),
        createdAt: new Date(Date.UTC(2025, 0, 1) + i * 60_000).toISOString(),
      });
    }
    const sampleMs = performance.now() - sampleStart;
    const upsertDocsPerSec = round((sampleCount / sampleMs) * 1000, 1);

    // 2. Bulk seed remaining docs up to DOC_COUNT in batched transactions
    const seedStart = performance.now();
    const insertDoc = db.prepare(`
      INSERT INTO documents (
        id, sha256, filename, title, authors_json, year, kind, mime_type, size_bytes,
        page_count, word_count, tags_json, embedding_model, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pdf', 'application/pdf', 120000, 2, 160, ?, 'synthetic-384', 'ready', ?, ?)
    `);
    const insertChunk = db.prepare(`
      INSERT INTO document_chunks (
        id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
        char_start, char_end, embedding_blob, embedding_dim, embedding_model,
        embedding_i8_blob, embedding_i8_scale
      ) VALUES (?, ?, ?, ?, ?, ?, 22, 0, 110, ?, ?, 'synthetic-384', ?, ?)
    `);
    const insertFts = db.prepare(`
      INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text)
      VALUES (?, ?, ?, ?, ?)
    `);

    const BATCH = 500;
    const baseTime = Date.UTC(2025, 0, 1);
    for (let start = sampleCount; start < DOC_COUNT; start += BATCH) {
      const end = Math.min(DOC_COUNT, start + BATCH);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (let i = start; i < end; i += 1) {
          const docId = `doc-${String(i).padStart(5, '0')}`;
          const topicIdx = i % TOPICS.length;
          const topic = TOPICS[topicIdx];
          const title = `Study ${i}: ${topic}`;
          const tag = TAG_POOL[topicIdx % TAG_POOL.length];
          const iso = new Date(baseTime + i * 60_000).toISOString();
          insertDoc.run(
            docId,
            `sha-${i}`,
            `paper-${i}.pdf`,
            title,
            JSON.stringify([`Researcher ${i % 100}`]),
            2015 + (i % 12),
            JSON.stringify([tag, i % 2 === 0 ? 'peer-reviewed' : 'preprint']),
            iso,
            iso,
          );
          for (let c = 0; c < CHUNKS_PER_DOC; c += 1) {
            const chunkId = `${docId}#c${c}`;
            const vec = makePerturbedVector(topicCenters[topicIdx], c === 0 ? 0.35 : 0.45, rng);
            const f32Blob = new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
            const q = quantizeVectorToInt8(vec);
            const section = c === 0 ? 'Abstract' : 'Results';
            const text = `Empirical benchmark ${i}.${c} investigating ${topic} with reported gain ${round(5 + (i % 30) * 0.4, 1)}%.`;
            insertChunk.run(chunkId, docId, c + 1, section, c, text, f32Blob, DIM, q.blob, q.scale);
            insertFts.run(chunkId, docId, title, section, text);
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    const bulkSeedMs = performance.now() - seedStart;
    const bulkDocsPerSec = round(((DOC_COUNT - sampleCount) / bulkSeedMs) * 1000, 1);
    const dbBytes = fs.statSync(dbPath).size;

    // Build deterministic query vectors + FTS queries
    const queryVecs: number[][] = [];
    for (let q = 0; q < QUERIES; q += 1) {
      const center = topicCenters[q % topicCenters.length];
      queryVecs.push(Array.from(makePerturbedVector(center, 0.25, rng)));
    }

    // 3. FTS5 search p50 / p95
    const ftsStmt = db.prepare(`
      SELECT chunk_id, bm25(document_chunks_fts, 1.8, 1.3, 1.0) AS score
      FROM document_chunks_fts
      WHERE document_chunks_fts MATCH ?
      ORDER BY score ASC
      LIMIT 40
    `);
    const ftsTimes: number[] = [];
    for (let q = 0; q < QUERIES; q += 1) {
      const words = TOPICS[q % TOPICS.length].split(' ').slice(0, 3);
      const matchExpr = words.map((w) => `"${w}"*`).join(' AND ');
      const t0 = performance.now();
      ftsStmt.all(matchExpr);
      ftsTimes.push(performance.now() - t0);
    }

    // 4. BEFORE: Float32 uncached reload simulation (3 queries) & cached Float32 scan
    invalidateVectorCache();
    setVectorQuantizationEnabled(false);
    const f32UncachedTimes: number[] = [];
    for (let q = 0; q < 3; q += 1) {
      const t0 = performance.now();
      searchVectorsDirect(queryVecs[q], { topK: TOP_K, mode: 'float32', bypassCache: true });
      f32UncachedTimes.push(performance.now() - t0);
    }
    // Now warm cache for exact reference results & Float32 cached latency
    const exactResults: Array<Array<{ id: string; score: number }>> = [];
    const f32CachedTimes: number[] = [];
    for (let q = 0; q < QUERIES; q += 1) {
      const t0 = performance.now();
      const hits = searchVectorsDirect(queryVecs[q], { topK: TOP_K, mode: 'float32' });
      f32CachedTimes.push(performance.now() - t0);
      exactResults.push(hits);
    }
    const f32CacheStats = getVectorCacheStats();
    const f32Mem = memSnapshotMb();

    // 5. AFTER: Int8 quantized contiguous cache + exact Float32 rescore
    invalidateVectorCache();
    setVectorQuantizationEnabled(true);
    // Warm Int8 bucket once
    searchVectorsDirect(queryVecs[0], { topK: TOP_K, mode: 'int8' });
    const i8CacheStats = getVectorCacheStats();
    const i8CachedTimes: number[] = [];
    let recallSum = 0;
    for (let q = 0; q < QUERIES; q += 1) {
      const t0 = performance.now();
      const hits = searchVectorsDirect(queryVecs[q], { topK: TOP_K, mode: 'int8', oversampleFactor: 5 });
      i8CachedTimes.push(performance.now() - t0);
      const exactSet = new Set(exactResults[q].map((h) => h.id));
      let overlap = 0;
      for (const h of hits) {
        if (exactSet.has(h.id)) overlap += 1;
      }
      recallSum += exactSet.size > 0 ? overlap / exactSet.size : 1;
    }
    const meanRecallAt10 = recallSum / QUERIES;
    const i8Mem = memSnapshotMb();

    // 6. Pagination BEFORE (unpaginated listLibraryDocuments) vs AFTER (SQL listLibraryDocumentsPage)
    const unpagTimes: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const t0 = performance.now();
      listLibraryDocuments({ tag: 'energy' });
      unpagTimes.push(performance.now() - t0);
    }

    const pageTimes: number[] = [];
    let pageTotal = 0;
    for (let i = 0; i < QUERIES; i += 1) {
      const tag = TAG_POOL[i % TAG_POOL.length];
      const t0 = performance.now();
      const page = listLibraryDocumentsPage({ limit: 50, offset: (i % 5) * 50, tag, search: 'Study' });
      pageTimes.push(performance.now() - t0);
      pageTotal = page.total;
    }

    const report = {
      config: { docs: DOC_COUNT, chunks: DOC_COUNT * CHUNKS_PER_DOC, dim: DIM, queries: QUERIES, topK: TOP_K },
      dbSizeMb: round(dbBytes / (1024 * 1024)),
      indexing: {
        upsertDocsPerSec,
        bulkSeedDocsPerSec: bulkDocsPerSec,
      },
      fts5: {
        p50Ms: round(percentile(ftsTimes, 50)),
        p95Ms: round(percentile(ftsTimes, 95)),
      },
      vectorBeforeFloat32: {
        cacheBytesMb: round(f32CacheStats.totalBytes / (1024 * 1024)),
        uncachedP50Ms: round(percentile(f32UncachedTimes, 50)),
        uncachedP95Ms: round(percentile(f32UncachedTimes, 95)),
        cachedP50Ms: round(percentile(f32CachedTimes, 50)),
        cachedP95Ms: round(percentile(f32CachedTimes, 95)),
        memory: f32Mem,
      },
      vectorAfterInt8Rescore: {
        cacheBytesMb: round(i8CacheStats.totalBytes / (1024 * 1024)),
        compressionRatio: round(f32CacheStats.totalBytes / Math.max(1, i8CacheStats.totalBytes)),
        cachedP50Ms: round(percentile(i8CachedTimes, 50)),
        cachedP95Ms: round(percentile(i8CachedTimes, 95)),
        recallAt10: round(meanRecallAt10, 4),
        memory: i8Mem,
      },
      pagination: {
        beforeUnpaginatedP95Ms: round(percentile(unpagTimes, 95)),
        afterSqlPageP50Ms: round(percentile(pageTimes, 50)),
        afterSqlPageP95Ms: round(percentile(pageTimes, 95)),
        sampleMatchedTotal: pageTotal,
      },
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    setVectorQuantizationEnabled(null);
    closeLibraryDb();
    setLibraryDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
