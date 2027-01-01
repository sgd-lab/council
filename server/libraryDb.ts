import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations, type SchemaMigration } from './dbMigrations';
import {
  DEFAULT_PAGE_SIZE,
  EncryptedPageStore,
  type EncryptedPageFlushResult,
  type EncryptedPageStoreStats,
  isEncryptedPageStoreFile,
  isLegacyEncryptedFile,
  parseSqliteWalDirtyPages,
  resolveWorkspaceEncryptionKey,
  tryApplySqlCipherPragmas,
} from './encryptedPageStore';
import type {
  LibraryCollection,
  LibraryDocumentKind,
  LibraryDocumentMetadata,
  LibraryReadingStatus,
  PdfBbox,
} from '../src/council/types';
import {
  normalizeDoiInput,
  normalizeReadingStatus,
  pickHighestReadingStatus,
} from '../src/council/libraryReadingStatus';
import {
  buildMergedDocumentPreview,
  clearLibraryDuplicateCache,
  detectLibraryDuplicateClusters,
  type DuplicateCandidateDoc,
  type DuplicateScanResult,
} from './engine/libraryDeduplicator';
import {
  buildHighlightedSnippet,
  tokenizeForBm25,
  type VaultAskMessage,
  type VaultChunk,
  type VaultChunkPublic,
  type VaultDocumentDetail,
  type VaultDocumentKind,
  type VaultDocumentStored,
  type VaultDocumentSummary,
  type VaultExtractedMetric,
  type VaultExtractedTable,
  type VaultOcrPage,
  type VaultProcessingStatus,
  type VaultSearchHit,
} from '../src/council/ragCore';
import { getCouncilDir, resolveSafeChildPath } from './workspaceStore';
import {
  rerankCandidates,
  rerankLocalSync,
  type RerankCandidate,
  type RerankOptions,
  type RerankerProviderId,
} from './reranker';

export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'orange' | string;

export interface PdfAnnotationRecord {
  id: string;
  docId: string;
  page: number;
  rects: PdfBbox[];
  quote: string;
  note: string;
  color: AnnotationColor;
  tags: string[];
  linkedClaimIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreatePdfAnnotationInput {
  page: number;
  rects: PdfBbox[];
  quote?: string;
  note?: string;
  color?: AnnotationColor;
  tags?: string[];
  linkedClaimIds?: string[];
}

export interface UpdatePdfAnnotationInput {
  page?: number;
  rects?: PdfBbox[];
  quote?: string;
  note?: string;
  color?: AnnotationColor;
  tags?: string[];
  linkedClaimIds?: string[];
}

export interface ZoteroAnnotationExportItem {
  key: string;
  itemType: 'annotation';
  annotationType: 'highlight' | 'note';
  annotationText: string;
  annotationComment: string;
  annotationColor: string;
  annotationPageLabel: string;
  annotationSortIndex: string;
  annotationPosition: {
    pageIndex: number;
    rects: Array<[number, number, number, number]>;
  };
  tags: Array<{ tag: string }>;
  dateAdded: string;
  dateModified: string;
  linkedClaimIds?: string[];
}

export interface DocumentAnnotationsExportResult {
  format: 'markdown' | 'zotero' | 'json';
  docId: string;
  docTitle: string;
  filename: string;
  contentType: string;
  content: string;
  items?: ZoteroAnnotationExportItem[];
}

export interface LibraryPageRecord extends VaultOcrPage {
  width?: number;
  height?: number;
}

export interface LibraryChunkRecord extends VaultChunk {
  bboxes?: PdfBbox[];
  bbox?: PdfBbox;
}

export interface LibraryChunkPublicRecord extends VaultChunkPublic {
  bboxes?: PdfBbox[];
  bbox?: PdfBbox;
  page?: number;
}

export interface LibraryDocumentFull extends LibraryDocumentMetadata {
  councilId: string;
  uploadedAt: string;
  addedAt: string;
  status: VaultProcessingStatus;
  errorMessage?: string;
  chunkCount: number;
  embeddedChunkCount: number;
  tableCount: number;
  metricCount: number;
  executiveSummary: string;
  entities: string[];
  ocrEngine: string;
  embeddingModel: string;
  filePath?: string | null;
}

export interface LibraryDocumentDetailFull extends LibraryDocumentFull {
  pages: LibraryPageRecord[];
  tables: VaultExtractedTable[];
  metrics: VaultExtractedMetric[];
  chunks: LibraryChunkPublicRecord[];
}

export interface LibrarySearchHit extends VaultSearchHit {
  page: number;
  bboxes?: PdfBbox[];
  bbox?: PdfBbox;
  score: number;
  rerankScore?: number;
}

export interface UpsertLibraryDocumentInput {
  id?: string;
  sha256: string;
  filename: string;
  filePath?: string | null;
  title: string;
  authors?: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  sourceUrl?: string | null;
  kind: LibraryDocumentKind;
  mimeType: string;
  sizeBytes: number;
  executiveSummary?: string;
  keyPoints?: string[];
  entities?: string[];
  tags?: string[];
  readingStatus?: LibraryReadingStatus;
  ocrEngine?: string;
  embeddingModel?: string;
  status?: VaultProcessingStatus;
  errorMessage?: string | null;
  pages: LibraryPageRecord[];
  chunks: LibraryChunkRecord[];
  tables?: VaultExtractedTable[];
  metrics?: VaultExtractedMetric[];
  collectionIds?: string[];
  councilId?: string | null;
  createdAt?: string;
}

export interface ListLibraryDocumentsFilter {
  collectionId?: string;
  tag?: string;
  q?: string;
  councilId?: string;
  kind?: string;
  readingStatus?: LibraryReadingStatus;
}

const DEFAULT_DB_PATH = path.resolve(process.cwd(), '.council-workspaces', 'library.db');
let customDbPathForTests: string | null = null;
let customEncryptionKeyForTests: Buffer | string | null = null;
let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;
const migratedLegacyStartupRoots = new Set<string>();
const checkedLegacyCouncilKeys = new Set<string>();
let encryptedPageStore: EncryptedPageStore | null = null;
let encryptedWorkingFilePath: string | null = null;
let activeEncryptionMode: 'plaintext' | 'page-store' | 'sqlcipher' = 'plaintext';
let lastFlushedTotalChanges: number | null = null;
let lastFlushedSchemaVersion: number | null = null;
let lastFlushedMainMtimeMs: number | null = null;
let expectedNextWalCheckpointSeq: number | null = null;

function readSqliteTotalChanges(db: DatabaseSync): number | null {
  try {
    const row = prepareCached(db, 'SELECT total_changes() AS cnt').get() as { cnt?: number } | undefined;
    return typeof row?.cnt === 'number' ? row.cnt : null;
  } catch {
    return null;
  }
}

function readSqliteSchemaVersion(db: DatabaseSync): number | null {
  try {
    const row = db.prepare('PRAGMA schema_version').get() as { schema_version?: number } | undefined;
    return typeof row?.schema_version === 'number' ? row.schema_version : null;
  } catch {
    return null;
  }
}

function resetPageStoreWalTracking(): void {
  lastFlushedTotalChanges = null;
  lastFlushedSchemaVersion = null;
  lastFlushedMainMtimeMs = null;
  expectedNextWalCheckpointSeq = null;
}

function recordPageStoreBaseline(db: DatabaseSync, workingPath: string, nextWalCpSeq: number | null): void {
  lastFlushedTotalChanges = readSqliteTotalChanges(db);
  lastFlushedSchemaVersion = readSqliteSchemaVersion(db);
  try {
    lastFlushedMainMtimeMs = fs.existsSync(workingPath) ? fs.statSync(workingPath).mtimeMs : null;
  } catch {
    lastFlushedMainMtimeMs = null;
  }
  expectedNextWalCheckpointSeq = nextWalCpSeq;
}

export function getLibraryDbPath(): string {
  return customDbPathForTests ?? DEFAULT_DB_PATH;
}

export function getLibraryFilesDir(): string {
  const dbPath = getLibraryDbPath();
  return path.resolve(path.dirname(dbPath), 'library', 'files');
}

export function setLibraryDbPathForTests(dbPath: string | null): void {
  closeLibraryDb();
  customDbPathForTests = dbPath ? path.resolve(dbPath) : null;
}

export function setLibraryEncryptionKeyForTests(key: Buffer | string | null): void {
  closeLibraryDb();
  customEncryptionKeyForTests = key;
}

export function getLibraryEncryptionStatus(): {
  encrypted: boolean;
  mode: 'plaintext' | 'page-store' | 'sqlcipher';
  stats: EncryptedPageStoreStats | null;
} {
  return {
    encrypted: activeEncryptionMode !== 'plaintext',
    mode: activeEncryptionMode,
    stats: encryptedPageStore ? encryptedPageStore.getStats() : null,
  };
}

export function flushLibraryDb(): EncryptedPageFlushResult | null {
  if (!dbInstance || !encryptedPageStore || !encryptedWorkingFilePath) {
    return null;
  }

  const db = dbInstance;
  const store = encryptedPageStore;
  const workingPath = encryptedWorkingFilePath;
  const walPath = `${workingPath}-wal`;
  const pageSize = store.getPageSize();
  const prevLogicalSize = store.getLogicalSize();
  const prevPageCount = store.getPageCount();
  const currentTotalChanges = readSqliteTotalChanges(db);
  const currentSchemaVersion = readSqliteSchemaVersion(db);

  // Confirm pre-checkpoint main DB file has not been modified out-of-band since last flush.
  // Note: in SQLite WAL mode, UPDATEs do not increment page 0's file change counter, so we
  // combine main-DB size, mtime, page-0 hash, total_changes(), schema_version, and WAL checkpointSeq.
  let preMainMatchesStore = false;
  if (prevPageCount > 0 && fs.existsSync(workingPath)) {
    try {
      const preStat = fs.statSync(workingPath);
      const mtimeMatches =
        lastFlushedMainMtimeMs !== null && preStat.mtimeMs === lastFlushedMainMtimeMs;
      preMainMatchesStore =
        preStat.size === prevLogicalSize &&
        mtimeMatches &&
        store.isPageUnchangedInFile(workingPath, 0);
    } catch {
      preMainMatchesStore = false;
    }
  }

  const walInfo = preMainMatchesStore
    ? parseSqliteWalDirtyPages(walPath, pageSize)
    : null;

  // Fast-path no-op check: no WAL frames, no DML/DDL changes, main DB untouched.
  const noDbChangesSinceLastFlush =
    lastFlushedTotalChanges !== null &&
    currentTotalChanges === lastFlushedTotalChanges &&
    lastFlushedSchemaVersion !== null &&
    currentSchemaVersion === lastFlushedSchemaVersion;

  if (
    preMainMatchesStore &&
    walInfo &&
    walInfo.valid &&
    (walInfo.empty || walInfo.committedFrames === 0) &&
    noDbChangesSinceLastFlush
  ) {
    if (!walInfo.empty && walInfo.uncommittedFrames > 0) {
      // Truncate rolled-back uncommitted WAL tail if present.
      try {
        db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
      } catch {
        void 0;
      }
      recordPageStoreBaseline(db, workingPath, walInfo.checkpointSeq !== null ? walInfo.checkpointSeq + 1 : null);
    }
    return store.flush();
  }

  // Verify WAL checkpoint sequence continuity so an out-of-band wal_checkpoint(TRUNCATE)
  // followed by a second write is caught and safely falls back to full chunked sync.
  const walCpSeqMatches =
    walInfo !== null &&
    walInfo.valid &&
    !walInfo.empty &&
    walInfo.checkpointSeq !== null &&
    (expectedNextWalCheckpointSeq === null || walInfo.checkpointSeq === expectedNextWalCheckpointSeq);

  let checkpointOk = false;
  try {
    const cpRow = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get() as
      | { busy?: number; log?: number; checkpointed?: number }
      | undefined;
    checkpointOk =
      cpRow !== undefined &&
      Number(cpRow.busy ?? 1) === 0 &&
      Number(cpRow.checkpointed ?? -1) === Number(cpRow.log ?? -2);
  } catch {
    checkpointOk = false;
  }

  let usedWalGuidedSync = false;
  if (
    preMainMatchesStore &&
    checkpointOk &&
    walInfo &&
    walInfo.valid &&
    walCpSeqMatches &&
    walInfo.committedFrames > 0 &&
    fs.existsSync(workingPath)
  ) {
    const postStat = fs.statSync(workingPath);
    const newLogicalSize = postStat.size;
    const newPageCount = Math.ceil(newLogicalSize / pageSize);

    if (
      newLogicalSize >= prevLogicalSize &&
      walInfo.dbSizePages !== null &&
      walInfo.dbSizePages >= prevPageCount &&
      walInfo.dbSizePages * pageSize === newLogicalSize
    ) {
      const dirtySet = new Set<number>(walInfo.dirtyPages);
      dirtySet.add(0);
      for (let p = prevPageCount; p < newPageCount; p += 1) {
        dirtySet.add(p);
      }
      let allInBounds = true;
      for (const p of dirtySet) {
        if (p < 0 || p >= newPageCount) {
          allInBounds = false;
          break;
        }
      }
      if (allInBounds && dirtySet.size <= Math.max(1, Math.floor(newPageCount * 0.25))) {
        store.syncDirtyPagesFromFile(workingPath, dirtySet);
        usedWalGuidedSync = true;
      }
    }
  }

  if (!usedWalGuidedSync) {
    store.syncFromFile(workingPath);
  }

  const flushRes = store.flush();
  const nextExpectedCpSeq =
    checkpointOk && walInfo && walInfo.valid && !walInfo.empty && walInfo.checkpointSeq !== null
      ? walInfo.checkpointSeq + 1
      : null;
  recordPageStoreBaseline(db, workingPath, nextExpectedCpSeq);
  return flushRes;
}

function shouldUseEncryptedLibraryStorage(targetPath: string): boolean {
  if (customEncryptionKeyForTests !== null) return true;
  if (process.env.COUNCIL_ENCRYPT_LIBRARY === '1' || process.env.COUNCIL_ENCRYPT_WORKSPACE === '1') {
    return true;
  }
  if (process.env.COUNCIL_DB_ENCRYPTION_KEY?.trim()) return true;
  if (isEncryptedPageStoreFile(targetPath) || isLegacyEncryptedFile(targetPath)) return true;
  return false;
}

function removeTempWorkingFiles(workingPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${workingPath}${suffix}`);
    } catch {
      void 0;
    }
  }
}

interface VectorDimBucket {
  dim: number;
  count: number;
  mode: 'int8' | 'float32';
  chunkIds: string[];
  docIds: string[];
  vectors: Float32Array;
  q8Vectors: Int8Array;
  q8Scales: Float32Array;
  byteLength: number;
}

export const MAX_VECTOR_CACHE_BYTES = 128 * 1024 * 1024;
const vectorCacheByKey = new Map<string, VectorDimBucket>();
let vectorCacheDbPath: string | null = null;
let vectorQuantizationOverride: boolean | null = null;

export function setVectorQuantizationEnabled(enabled: boolean | null): void {
  if (vectorQuantizationOverride !== enabled) {
    vectorQuantizationOverride = enabled;
    invalidateVectorCache();
  }
}

export function isVectorQuantizationEnabled(): boolean {
  if (vectorQuantizationOverride !== null) return vectorQuantizationOverride;
  const envVal = process.env.COUNCIL_VECTOR_QUANTIZATION?.trim().toLowerCase();
  if (envVal === '0' || envVal === 'false' || envVal === 'off') return false;
  if (envVal === '1' || envVal === 'true' || envVal === 'int8') return true;
  if (persistedVectorQuantizationMode === 'off') return false;
  return true;
}

let persistedVectorQuantizationMode: 'off' | 'int8' | 'auto' = 'auto';

export function setPersistedVectorQuantizationMode(mode: 'off' | 'int8' | 'auto'): void {
  if (persistedVectorQuantizationMode !== mode) {
    persistedVectorQuantizationMode = mode;
    invalidateVectorCache();
  }
}

export function getPersistedVectorQuantizationMode(): 'off' | 'int8' | 'auto' {
  return persistedVectorQuantizationMode;
}

function vectorCacheKey(dim: number, mode: 'int8' | 'float32'): string {
  return `${dim}:${mode}`;
}

export function quantizeVectorToInt8(vec: ArrayLike<number>): {
  q8: Int8Array;
  scale: number;
  blob: Uint8Array;
} {
  const len = vec.length;
  const q8 = new Int8Array(len);
  if (len === 0) {
    return { q8, scale: 0, blob: new Uint8Array(q8.buffer, q8.byteOffset, 0) };
  }
  let normSq = 0;
  for (let j = 0; j < len; j += 1) {
    const raw = Number(vec[j]);
    const v = Number.isFinite(raw) ? raw : 0;
    normSq += v * v;
  }
  if (normSq <= 0) {
    return { q8, scale: 0, blob: new Uint8Array(q8.buffer, q8.byteOffset, q8.byteLength) };
  }
  const invNorm = 1 / Math.sqrt(normSq);
  let maxAbs = 0;
  for (let j = 0; j < len; j += 1) {
    const raw = Number(vec[j]);
    const nv = (Number.isFinite(raw) ? raw : 0) * invNorm;
    const abs = nv < 0 ? -nv : nv;
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs <= 0) {
    return { q8, scale: 0, blob: new Uint8Array(q8.buffer, q8.byteOffset, q8.byteLength) };
  }
  const scale = maxAbs / 127;
  const invScale = 127 / maxAbs;
  for (let j = 0; j < len; j += 1) {
    const raw = Number(vec[j]);
    const nv = (Number.isFinite(raw) ? raw : 0) * invNorm;
    let q = Math.round(nv * invScale);
    if (q > 127) q = 127;
    else if (q < -127) q = -127;
    q8[j] = q;
  }
  return { q8, scale, blob: new Uint8Array(q8.buffer, q8.byteOffset, q8.byteLength) };
}

function getTotalVectorCacheBytes(): number {
  let total = 0;
  for (const bucket of vectorCacheByKey.values()) {
    total += bucket.byteLength;
  }
  return total;
}

function storeVectorBucketWithCap(key: string, bucket: VectorDimBucket): void {
  const newBytes = bucket.byteLength;
  if (vectorCacheByKey.has(key)) {
    vectorCacheByKey.delete(key);
  }
  if (newBytes > MAX_VECTOR_CACHE_BYTES) {
    // Do not retain a single bucket larger than the global byte cap in memory.
    return;
  }
  while (
    vectorCacheByKey.size > 0 &&
    getTotalVectorCacheBytes() + newBytes > MAX_VECTOR_CACHE_BYTES
  ) {
    const oldestKey = vectorCacheByKey.keys().next().value;
    if (oldestKey === undefined) break;
    vectorCacheByKey.delete(oldestKey);
  }
  vectorCacheByKey.set(key, bucket);
}

export function invalidateVectorCache(): void {
  vectorCacheByKey.clear();
  vectorCacheDbPath = null;
  clearLibraryDuplicateCache();
}

export function getVectorCacheStats(): {
  dbPath: string | null;
  dimensions: number[];
  totalVectors: number;
  totalBytes: number;
  quantizedEnabled: boolean;
  modes: Array<'int8' | 'float32'>;
} {
  const dimSet = new Set<number>();
  const modeSet = new Set<'int8' | 'float32'>();
  let totalVectors = 0;
  let totalBytes = 0;
  for (const bucket of vectorCacheByKey.values()) {
    dimSet.add(bucket.dim);
    modeSet.add(bucket.mode);
    totalVectors += bucket.count;
    totalBytes += bucket.byteLength;
  }
  return {
    dbPath: vectorCacheDbPath,
    dimensions: Array.from(dimSet),
    totalVectors,
    totalBytes,
    quantizedEnabled: isVectorQuantizationEnabled(),
    modes: Array.from(modeSet),
  };
}

function tableHasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === column);
}

function getOrLoadVectorBucket(
  db: DatabaseSync,
  dim: number,
  mode: 'int8' | 'float32' = isVectorQuantizationEnabled() ? 'int8' : 'float32',
): VectorDimBucket {
  const currentPath = getLibraryDbPath();
  if (vectorCacheDbPath !== currentPath) {
    vectorCacheByKey.clear();
    vectorCacheDbPath = currentPath;
  }
  const key = vectorCacheKey(dim, mode);
  const existing = vectorCacheByKey.get(key);
  if (existing) {
    // Refresh LRU order
    vectorCacheByKey.delete(key);
    vectorCacheByKey.set(key, existing);
    return existing;
  }

  const countRow = prepareCached(
    db,
    'SELECT COUNT(*) AS cnt FROM document_chunks WHERE embedding_dim = ? AND embedding_blob IS NOT NULL',
  ).get(dim) as { cnt: number };
  const expectedCount = Number(countRow?.cnt) || 0;
  if (expectedCount === 0) {
    const empty: VectorDimBucket = {
      dim,
      count: 0,
      mode,
      chunkIds: [],
      docIds: [],
      vectors: new Float32Array(0),
      q8Vectors: new Int8Array(0),
      q8Scales: new Float32Array(0),
      byteLength: 0,
    };
    vectorCacheByKey.set(key, empty);
    return empty;
  }

  const chunkIds = new Array<string>(expectedCount);
  const docIds = new Array<string>(expectedCount);
  const expectedBytes = dim * 4;
  let written = 0;

  if (mode === 'int8') {
    const cols = db.prepare('PRAGMA table_info(document_chunks)').all() as Array<{ name: string }>;
    const colSet = new Set(cols.map((c) => c.name));
    const hasI8Cols = colSet.has('embedding_i8_blob') && colSet.has('embedding_i8_scale');
    const q8Vectors = new Int8Array(expectedCount * dim);
    const q8Scales = new Float32Array(expectedCount);

    if (hasI8Cols) {
      // Fast path: select ONLY compact int8 blobs + scales — avoids reading/allocating 4x larger float32 blobs.
      const fastStmt = prepareCached(
        db,
        'SELECT id, doc_id, embedding_i8_blob, embedding_i8_scale FROM document_chunks WHERE embedding_dim = ? AND embedding_i8_blob IS NOT NULL AND embedding_i8_scale IS NOT NULL',
      );
      for (const rawRow of fastStmt.iterate(dim)) {
        const row = rawRow as {
          id: string;
          doc_id: string;
          embedding_i8_blob: Uint8Array | null;
          embedding_i8_scale: number | null;
        };
        if (written >= expectedCount) break;
        const i8Blob = row.embedding_i8_blob;
        if (
          !i8Blob ||
          i8Blob.byteLength !== dim ||
          typeof row.embedding_i8_scale !== 'number' ||
          !Number.isFinite(row.embedding_i8_scale)
        ) {
          continue;
        }
        const srcQ8 = new Int8Array(i8Blob.buffer, i8Blob.byteOffset, dim);
        q8Vectors.set(srcQ8, written * dim);
        q8Scales[written] = row.embedding_i8_scale;
        chunkIds[written] = row.id;
        docIds[written] = row.doc_id;
        written += 1;
      }
    }

    // Fallback ONLY for legacy/raw-SQL rows missing pre-quantized int8 columns.
    if (written < expectedCount) {
      const fallbackStmt = prepareCached(
        db,
        hasI8Cols
          ? 'SELECT id, doc_id, embedding_blob FROM document_chunks WHERE embedding_dim = ? AND embedding_blob IS NOT NULL AND (embedding_i8_blob IS NULL OR embedding_i8_scale IS NULL)'
          : 'SELECT id, doc_id, embedding_blob FROM document_chunks WHERE embedding_dim = ? AND embedding_blob IS NOT NULL',
      );
      const scratch = new Float32Array(dim);
      for (const rawRow of fallbackStmt.iterate(dim)) {
        const row = rawRow as {
          id: string;
          doc_id: string;
          embedding_blob: Uint8Array | null;
        };
        if (written >= expectedCount) break;
        const blob = row.embedding_blob;
        if (!blob || blob.byteLength !== expectedBytes) continue;
        const offset = written * dim;
        let normSq = 0;
        if (blob.byteOffset % 4 === 0) {
          const src = new Float32Array(blob.buffer, blob.byteOffset, dim);
          for (let j = 0; j < dim; j += 1) {
            const v = src[j];
            scratch[j] = v;
            normSq += v * v;
          }
        } else {
          const dv = new DataView(blob.buffer, blob.byteOffset, expectedBytes);
          for (let j = 0; j < dim; j += 1) {
            const v = dv.getFloat32(j * 4, true);
            scratch[j] = v;
            normSq += v * v;
          }
        }
        if (normSq > 0) {
          const invNorm = 1 / Math.sqrt(normSq);
          let maxAbs = 0;
          for (let j = 0; j < dim; j += 1) {
            const nv = scratch[j] * invNorm;
            scratch[j] = nv;
            const abs = nv < 0 ? -nv : nv;
            if (abs > maxAbs) maxAbs = abs;
          }
          if (maxAbs > 0) {
            q8Scales[written] = maxAbs / 127;
            const invScale = 127 / maxAbs;
            for (let j = 0; j < dim; j += 1) {
              let q = Math.round(scratch[j] * invScale);
              if (q > 127) q = 127;
              else if (q < -127) q = -127;
              q8Vectors[offset + j] = q;
            }
          }
        }
        chunkIds[written] = row.id;
        docIds[written] = row.doc_id;
        written += 1;
      }
    }

    const finalQ8 = written === expectedCount ? q8Vectors : q8Vectors.subarray(0, written * dim);
    const finalScales = written === expectedCount ? q8Scales : q8Scales.subarray(0, written);
    const finalBucket: VectorDimBucket = {
      dim,
      count: written,
      mode: 'int8',
      chunkIds: written === expectedCount ? chunkIds : chunkIds.slice(0, written),
      docIds: written === expectedCount ? docIds : docIds.slice(0, written),
      vectors: new Float32Array(0),
      q8Vectors: finalQ8,
      q8Scales: finalScales,
      byteLength: finalQ8.byteLength + finalScales.byteLength,
    };
    storeVectorBucketWithCap(key, finalBucket);
    return finalBucket;
  }

  const vectors = new Float32Array(expectedCount * dim);
  const stmt = prepareCached(
    db,
    'SELECT id, doc_id, embedding_blob FROM document_chunks WHERE embedding_dim = ? AND embedding_blob IS NOT NULL',
  );

  for (const rawRow of stmt.iterate(dim)) {
    const row = rawRow as { id: string; doc_id: string; embedding_blob: Uint8Array | null };
    const blob = row.embedding_blob;
    if (!blob || blob.byteLength !== expectedBytes) continue;
    if (written >= expectedCount) break;
    const offset = written * dim;
    let normSq = 0;
    if (blob.byteOffset % 4 === 0) {
      const src = new Float32Array(blob.buffer, blob.byteOffset, dim);
      for (let j = 0; j < dim; j += 1) {
        const v = src[j];
        normSq += v * v;
      }
      if (normSq > 0) {
        const invNorm = 1 / Math.sqrt(normSq);
        for (let j = 0; j < dim; j += 1) {
          vectors[offset + j] = src[j] * invNorm;
        }
      }
    } else {
      const dv = new DataView(blob.buffer, blob.byteOffset, expectedBytes);
      for (let j = 0; j < dim; j += 1) {
        const v = dv.getFloat32(j * 4, true);
        vectors[offset + j] = v;
        normSq += v * v;
      }
      if (normSq > 0) {
        const invNorm = 1 / Math.sqrt(normSq);
        for (let j = 0; j < dim; j += 1) {
          vectors[offset + j] *= invNorm;
        }
      }
    }
    chunkIds[written] = row.id;
    docIds[written] = row.doc_id;
    written += 1;
  }

  const finalVecs = written === expectedCount ? vectors : vectors.subarray(0, written * dim);
  const finalBucket: VectorDimBucket = {
    dim,
    count: written,
    mode: 'float32',
    chunkIds: written === expectedCount ? chunkIds : chunkIds.slice(0, written),
    docIds: written === expectedCount ? docIds : docIds.slice(0, written),
    vectors: finalVecs,
    q8Vectors: new Int8Array(0),
    q8Scales: new Float32Array(0),
    byteLength: finalVecs.byteLength,
  };
  storeVectorBucketWithCap(key, finalBucket);
  return finalBucket;
}

function scanTopKVectorsInt8WithRescore(
  db: DatabaseSync,
  bucket: VectorDimBucket,
  queryEmbedding: number[],
  allowedDocSet: Set<string> | null,
  topK: number,
  minCosine: number,
  oversampleFactor = 5,
): Array<{ id: string; score: number }> {
  const { dim, count, chunkIds, docIds, q8Vectors, q8Scales } = bucket;
  if (count === 0 || dim === 0 || queryEmbedding.length !== dim) return [];

  const qNorm = new Float32Array(dim);
  let qNormSq = 0;
  for (let j = 0; j < dim; j += 1) {
    const v = Number.isFinite(queryEmbedding[j]) ? queryEmbedding[j] : 0;
    qNorm[j] = v;
    qNormSq += v * v;
  }
  if (qNormSq <= 0) return [];
  const invQNorm = 1 / Math.sqrt(qNormSq);
  let qMaxAbs = 0;
  for (let j = 0; j < dim; j += 1) {
    const nv = qNorm[j] * invQNorm;
    qNorm[j] = nv;
    const abs = nv < 0 ? -nv : nv;
    if (abs > qMaxAbs) qMaxAbs = abs;
  }
  if (qMaxAbs <= 0) return [];

  const qScale = qMaxAbs / 127;
  const invQScale = 127 / qMaxAbs;
  const qInt8 = new Int8Array(dim);
  for (let j = 0; j < dim; j += 1) {
    let q = Math.round(qNorm[j] * invQScale);
    if (q > 127) q = 127;
    else if (q < -127) q = -127;
    qInt8[j] = q;
  }

  const oversampleK = Math.min(count, Math.max(topK * oversampleFactor, topK));
  // Binary min-heap of size oversampleK for O(log oversampleK) top-K maintenance.
  const heapScores = new Float64Array(oversampleK);
  const heapIndices = new Int32Array(oversampleK);
  let heapSize = 0;
  // Slightly relax the quantized pre-filter floor so exact rescore catches boundary hits.
  let minVal = Math.max(-1, minCosine - 0.08);
  const dim8 = dim - (dim & 7);

  for (let i = 0; i < count; i += 1) {
    if (allowedDocSet && !allowedDocSet.has(docIds[i])) continue;
    const base = i * dim;
    let idot = 0;
    let j = 0;
    for (; j < dim8; j += 8) {
      const b = base + j;
      idot =
        (idot +
          q8Vectors[b] * qInt8[j] +
          q8Vectors[b + 1] * qInt8[j + 1] +
          q8Vectors[b + 2] * qInt8[j + 2] +
          q8Vectors[b + 3] * qInt8[j + 3] +
          q8Vectors[b + 4] * qInt8[j + 4] +
          q8Vectors[b + 5] * qInt8[j + 5] +
          q8Vectors[b + 6] * qInt8[j + 6] +
          q8Vectors[b + 7] * qInt8[j + 7]) |
        0;
    }
    for (; j < dim; j += 1) {
      idot = (idot + q8Vectors[base + j] * qInt8[j]) | 0;
    }
    const approx = idot * q8Scales[i] * qScale;
    if (approx <= minVal) continue;

    if (heapSize < oversampleK) {
      let pos = heapSize;
      heapSize += 1;
      while (pos > 0) {
        const parent = (pos - 1) >> 1;
        if (heapScores[parent] <= approx) break;
        heapScores[pos] = heapScores[parent];
        heapIndices[pos] = heapIndices[parent];
        pos = parent;
      }
      heapScores[pos] = approx;
      heapIndices[pos] = i;
      if (heapSize === oversampleK) {
        minVal = heapScores[0];
      }
    } else {
      let pos = 0;
      const half = heapSize >> 1;
      while (pos < half) {
        let child = (pos << 1) + 1;
        const right = child + 1;
        if (right < heapSize && heapScores[right] < heapScores[child]) {
          child = right;
        }
        if (approx <= heapScores[child]) break;
        heapScores[pos] = heapScores[child];
        heapIndices[pos] = heapIndices[child];
        pos = child;
      }
      heapScores[pos] = approx;
      heapIndices[pos] = i;
      minVal = heapScores[0];
    }
  }

  if (heapSize === 0) return [];

  const candidateIds: string[] = new Array(heapSize);
  for (let k = 0; k < heapSize; k += 1) {
    candidateIds[k] = chunkIds[heapIndices[k]];
  }

  // Exact Float32 rescore against stored SQLite blobs for high recall@k.
  const expectedBytes = dim * 4;
  const rescored: Array<{ id: string; score: number }> = [];
  const BATCH_SIZE = 400;
  for (let start = 0; start < candidateIds.length; start += BATCH_SIZE) {
    const batch = candidateIds.slice(start, start + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT id, embedding_blob FROM document_chunks WHERE id IN (${placeholders})`)
      .all(...batch) as Array<{ id: string; embedding_blob: Uint8Array | null }>;
    for (const row of rows) {
      const blob = row.embedding_blob;
      if (!blob || blob.byteLength !== expectedBytes) continue;
      let dot = 0;
      let normSq = 0;
      if (blob.byteOffset % 4 === 0) {
        const src = new Float32Array(blob.buffer, blob.byteOffset, dim);
        for (let j = 0; j < dim; j += 1) {
          const v = src[j];
          dot += v * qNorm[j];
          normSq += v * v;
        }
      } else {
        const dv = new DataView(blob.buffer, blob.byteOffset, expectedBytes);
        for (let j = 0; j < dim; j += 1) {
          const v = dv.getFloat32(j * 4, true);
          dot += v * qNorm[j];
          normSq += v * v;
        }
      }
      if (normSq <= 0) continue;
      const exactCosine = dot / Math.sqrt(normSq);
      if (exactCosine > minCosine) {
        rescored.push({ id: row.id, score: Math.min(1, Math.max(0, exactCosine)) });
      }
    }
  }

  rescored.sort((a, b) => b.score - a.score);
  return rescored.slice(0, topK);
}

export function searchVectorsDirect(
  queryEmbedding: number[],
  opts: {
    topK?: number;
    minCosine?: number;
    allowedDocIds?: string[] | null;
    mode?: 'int8' | 'float32';
    oversampleFactor?: number;
    bypassCache?: boolean;
  } = {},
): Array<{ id: string; score: number }> {
  const db = getLibraryDb();
  if (!queryEmbedding || queryEmbedding.length === 0) return [];
  const mode = opts.mode ?? (isVectorQuantizationEnabled() ? 'int8' : 'float32');
  const topK = Math.max(1, opts.topK ?? 10);
  const minCosine = opts.minCosine ?? 0.05;
  const allowedDocSet = opts.allowedDocIds ? new Set(opts.allowedDocIds) : null;
  if (opts.bypassCache) {
    vectorCacheByKey.delete(vectorCacheKey(queryEmbedding.length, mode));
  }
  const bucket = getOrLoadVectorBucket(db, queryEmbedding.length, mode);
  if (mode === 'int8') {
    return scanTopKVectorsInt8WithRescore(
      db,
      bucket,
      queryEmbedding,
      allowedDocSet,
      topK,
      minCosine,
      opts.oversampleFactor ?? 5,
    );
  }
  return scanTopKVectors(bucket, queryEmbedding, allowedDocSet, topK, minCosine);
}

function scanTopKVectors(
  bucket: VectorDimBucket,
  queryEmbedding: number[],
  allowedDocSet: Set<string> | null,
  topK: number,
  minCosine: number,
): Array<{ id: string; score: number }> {
  const { dim, count, chunkIds, docIds, vectors } = bucket;
  if (count === 0 || dim === 0 || queryEmbedding.length !== dim) return [];

  const qNorm = new Float32Array(dim);
  let qNormSq = 0;
  for (let j = 0; j < dim; j += 1) {
    const v = Number.isFinite(queryEmbedding[j]) ? queryEmbedding[j] : 0;
    qNorm[j] = v;
    qNormSq += v * v;
  }
  if (qNormSq <= 0) return [];
  const invQNorm = 1 / Math.sqrt(qNormSq);
  for (let j = 0; j < dim; j += 1) {
    qNorm[j] *= invQNorm;
  }

  const topScores = new Float64Array(topK);
  const topIndices = new Int32Array(topK);
  let filled = 0;
  let minIdx = 0;
  let minVal = minCosine;

  const dim4 = dim - (dim & 3);

  for (let i = 0; i < count; i += 1) {
    if (allowedDocSet && !allowedDocSet.has(docIds[i])) continue;
    const base = i * dim;
    let dot = 0;
    let j = 0;
    for (; j < dim4; j += 4) {
      dot +=
        vectors[base + j] * qNorm[j] +
        vectors[base + j + 1] * qNorm[j + 1] +
        vectors[base + j + 2] * qNorm[j + 2] +
        vectors[base + j + 3] * qNorm[j + 3];
    }
    for (; j < dim; j += 1) {
      dot += vectors[base + j] * qNorm[j];
    }

    if (dot <= minVal) continue;

    if (filled < topK) {
      topScores[filled] = dot;
      topIndices[filled] = i;
      filled += 1;
      if (filled === topK) {
        let localMin = topScores[0];
        let localMinIdx = 0;
        for (let k = 1; k < topK; k += 1) {
          if (topScores[k] < localMin) {
            localMin = topScores[k];
            localMinIdx = k;
          }
        }
        minVal = localMin;
        minIdx = localMinIdx;
      }
    } else {
      topScores[minIdx] = dot;
      topIndices[minIdx] = i;
      let localMin = topScores[0];
      let localMinIdx = 0;
      for (let k = 1; k < topK; k += 1) {
        if (topScores[k] < localMin) {
          localMin = topScores[k];
          localMinIdx = k;
        }
      }
      minVal = localMin;
      minIdx = localMinIdx;
    }
  }

  const out: Array<{ id: string; score: number }> = new Array(filled);
  for (let k = 0; k < filled; k += 1) {
    out[k] = {
      id: chunkIds[topIndices[k]],
      score: Math.min(1, Math.max(0, topScores[k])),
    };
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export function closeLibraryDb(): void {
  invalidateVectorCache();
  migratedLegacyStartupRoots.clear();
  checkedLegacyCouncilKeys.clear();
  if (dbInstance && encryptedPageStore && encryptedWorkingFilePath) {
    try {
      flushLibraryDb();
    } catch {
      void 0;
    }
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      void 0;
    }
    dbInstance = null;
    dbInstancePath = null;
  }
  if (encryptedPageStore) {
    try {
      encryptedPageStore.close();
    } catch {
      void 0;
    }
    encryptedPageStore = null;
  }
  if (encryptedWorkingFilePath) {
    removeTempWorkingFiles(encryptedWorkingFilePath);
    encryptedWorkingFilePath = null;
  }
  resetPageStoreWalTracking();
  activeEncryptionMode = 'plaintext';
}

function encodeEmbedding(vec: number[] | undefined): Uint8Array | null {
  if (!vec || vec.length === 0) return null;
  const f32 = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    f32[i] = Number.isFinite(vec[i]) ? vec[i] : 0;
  }
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function runLibraryDbTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getLibraryDb();
  return runInTransaction(db, () => fn(db));
}

function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    if (encryptedPageStore) {
      flushLibraryDb();
    }
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      void 0;
    }
    throw err;
  }
}

type PreparedStmt = ReturnType<DatabaseSync['prepare']>;
const stmtCacheByDb = new WeakMap<DatabaseSync, Map<string, PreparedStmt>>();

function prepareCached(db: DatabaseSync, sql: string): PreparedStmt {
  let cache = stmtCacheByDb.get(db);
  if (!cache) {
    cache = new Map();
    stmtCacheByDb.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    if (cache.size < 256) {
      cache.set(sql, stmt);
    }
  }
  return stmt;
}

function applyPerformancePragmas(
  db: DatabaseSync,
  isMemory = false,
  isDisposablePageStore = false,
): void {
  const pragmas = isMemory
    ? [
        'PRAGMA foreign_keys = ON;',
        'PRAGMA temp_store = MEMORY;',
        'PRAGMA cache_size = -65536;',
      ]
    : isDisposablePageStore
      ? [
          // Disposable os.tmpdir() working file for page-store encryption: real durability
          // is enforced by EncryptedPageStore.flush() fsyncSync on the encrypted store file.
          'PRAGMA journal_mode = WAL;',
          'PRAGMA synchronous = OFF;',
          'PRAGMA foreign_keys = ON;',
          'PRAGMA busy_timeout = 8000;',
          'PRAGMA temp_store = MEMORY;',
          'PRAGMA cache_size = -65536;',
          'PRAGMA mmap_size = 268435456;',
          'PRAGMA wal_autocheckpoint = 0;',
        ]
      : [
          'PRAGMA journal_mode = WAL;',
          'PRAGMA synchronous = NORMAL;',
          'PRAGMA foreign_keys = ON;',
          'PRAGMA busy_timeout = 8000;',
          'PRAGMA temp_store = MEMORY;',
          'PRAGMA cache_size = -65536;',
          'PRAGMA mmap_size = 268435456;',
          'PRAGMA wal_autocheckpoint = 2000;',
        ];
  for (const pragma of pragmas) {
    try {
      db.exec(pragma);
    } catch {
      void 0;
    }
  }
}

export const LIBRARY_DB_MIGRATIONS: SchemaMigration[] = [
  {
    version: 1,
    name: 'baseline_library_schema_v1',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS collections (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          color TEXT,
          parent_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS documents (
          id TEXT PRIMARY KEY,
          sha256 TEXT NOT NULL,
          filename TEXT NOT NULL,
          file_path TEXT,
          title TEXT NOT NULL,
          authors_json TEXT NOT NULL DEFAULT '[]',
          year INTEGER,
          venue TEXT,
          doi TEXT,
          arxiv_id TEXT,
          pmid TEXT,
          source_url TEXT,
          kind TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          page_count INTEGER NOT NULL DEFAULT 0,
          word_count INTEGER NOT NULL DEFAULT 0,
          executive_summary TEXT NOT NULL DEFAULT '',
          key_points_json TEXT NOT NULL DEFAULT '[]',
          entities_json TEXT NOT NULL DEFAULT '[]',
          tags_json TEXT NOT NULL DEFAULT '[]',
          ocr_engine TEXT NOT NULL DEFAULT '',
          embedding_model TEXT NOT NULL DEFAULT 'bm25-lexical',
          status TEXT NOT NULL DEFAULT 'ready',
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_documents_sha256 ON documents(sha256);
        CREATE INDEX IF NOT EXISTS idx_documents_doi ON documents(doi);
        CREATE INDEX IF NOT EXISTS idx_documents_arxiv ON documents(arxiv_id);
        CREATE INDEX IF NOT EXISTS idx_documents_pmid ON documents(pmid);
        CREATE INDEX IF NOT EXISTS idx_documents_created_at ON documents(created_at DESC);

        CREATE TABLE IF NOT EXISTS document_pages (
          doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          page_number INTEGER NOT NULL,
          heading TEXT,
          text TEXT NOT NULL,
          width REAL,
          height REAL,
          word_count INTEGER NOT NULL DEFAULT 0,
          has_tables INTEGER NOT NULL DEFAULT 0,
          has_figures INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (doc_id, page_number)
        );

        CREATE TABLE IF NOT EXISTS document_chunks (
          id TEXT PRIMARY KEY,
          doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          page_number INTEGER NOT NULL,
          section_heading TEXT NOT NULL DEFAULT '',
          chunk_index INTEGER NOT NULL DEFAULT 0,
          text TEXT NOT NULL,
          token_estimate INTEGER NOT NULL DEFAULT 0,
          char_start INTEGER NOT NULL DEFAULT 0,
          char_end INTEGER NOT NULL DEFAULT 0,
          is_table_chunk INTEGER NOT NULL DEFAULT 0,
          bbox_json TEXT,
          embedding_blob BLOB,
          embedding_dim INTEGER NOT NULL DEFAULT 0,
          embedding_model TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_chunks_doc_id ON document_chunks(doc_id);

        CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(
          chunk_id UNINDEXED,
          doc_id UNINDEXED,
          doc_title,
          section_heading,
          text,
          tokenize='porter unicode61'
        );

        CREATE TABLE IF NOT EXISTS document_tables (
          id TEXT NOT NULL,
          doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          page_number INTEGER NOT NULL,
          headers_json TEXT NOT NULL,
          rows_json TEXT NOT NULL,
          PRIMARY KEY (doc_id, id)
        );

        CREATE TABLE IF NOT EXISTS document_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          label TEXT NOT NULL,
          value TEXT NOT NULL,
          unit TEXT,
          page_number INTEGER,
          context TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_metrics_doc_id ON document_metrics(doc_id);

        CREATE TABLE IF NOT EXISTS document_collections (
          doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
          added_at TEXT NOT NULL,
          PRIMARY KEY (doc_id, collection_id)
        );

        CREATE TABLE IF NOT EXISTS council_documents (
          council_id TEXT NOT NULL,
          doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          linked_at TEXT NOT NULL,
          PRIMARY KEY (council_id, doc_id)
        );

        CREATE INDEX IF NOT EXISTS idx_council_docs_council ON council_documents(council_id);
        CREATE INDEX IF NOT EXISTS idx_council_docs_doc ON council_documents(doc_id);

        CREATE TABLE IF NOT EXISTS vault_queries (
          id TEXT PRIMARY KEY,
          council_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_vault_queries_council ON vault_queries(council_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS migrated_legacy_vaults (
          council_id TEXT PRIMARY KEY,
          migrated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS annotations (
          id TEXT PRIMARY KEY,
          doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          page INTEGER NOT NULL,
          rects_json TEXT NOT NULL DEFAULT '[]',
          quote TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT 'yellow',
          tags_json TEXT NOT NULL DEFAULT '[]',
          linked_claim_ids_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_annotations_doc_id ON annotations(doc_id);
      `);
    },
    down(db) {
      // Safety guard: never wipe populated library documents on baseline rollback.
      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'documents'")
        .get() as { name?: string } | undefined;
      if (row?.name) {
        const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM documents').get() as
          | { cnt?: number }
          | undefined;
        if (Number(countRow?.cnt ?? 0) > 0) {
          throw new Error(
            'Refusing to rollback baseline_library_schema_v1 while documents table is non-empty.',
          );
        }
      }
      db.exec(`
        DROP TABLE IF EXISTS annotations;
        DROP TABLE IF EXISTS migrated_legacy_vaults;
        DROP TABLE IF EXISTS vault_queries;
        DROP TABLE IF EXISTS council_documents;
        DROP TABLE IF EXISTS document_collections;
        DROP TABLE IF EXISTS document_metrics;
        DROP TABLE IF EXISTS document_tables;
        DROP TABLE IF EXISTS document_chunks_fts;
        DROP TABLE IF EXISTS document_chunks;
        DROP TABLE IF EXISTS document_pages;
        DROP TABLE IF EXISTS documents;
        DROP TABLE IF EXISTS collections;
      `);
    },
  },
  {
    version: 2,
    name: 'citation_graph_and_alerts_v2',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS citation_graph_nodes (
          paper_key TEXT PRIMARY KEY,
          doi TEXT,
          openalex_id TEXT,
          title TEXT NOT NULL,
          authors_json TEXT NOT NULL DEFAULT '[]',
          year INTEGER,
          venue TEXT,
          citation_count INTEGER NOT NULL DEFAULT 0,
          influential_score REAL NOT NULL DEFAULT 0,
          is_seminal INTEGER NOT NULL DEFAULT 0,
          cluster_id INTEGER,
          in_library_doc_id TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_citation_nodes_doi ON citation_graph_nodes(doi);
        CREATE INDEX IF NOT EXISTS idx_citation_nodes_openalex ON citation_graph_nodes(openalex_id);
        CREATE INDEX IF NOT EXISTS idx_citation_nodes_cluster ON citation_graph_nodes(cluster_id);

        CREATE TABLE IF NOT EXISTS citation_graph_edges (
          source_key TEXT NOT NULL,
          target_key TEXT NOT NULL,
          relation TEXT NOT NULL CHECK(relation IN ('cites','cited_by','related','co_cited')),
          weight REAL NOT NULL DEFAULT 1.0,
          provider TEXT NOT NULL DEFAULT 'openalex',
          created_at TEXT NOT NULL,
          PRIMARY KEY (source_key, target_key, relation)
        );

        CREATE INDEX IF NOT EXISTS idx_citation_edges_source ON citation_graph_edges(source_key);
        CREATE INDEX IF NOT EXISTS idx_citation_edges_target ON citation_graph_edges(target_key);
        CREATE INDEX IF NOT EXISTS idx_citation_edges_relation ON citation_graph_edges(relation);

        CREATE TABLE IF NOT EXISTS research_alerts (
          id TEXT PRIMARY KEY,
          council_id TEXT,
          query TEXT NOT NULL,
          provider_scope TEXT NOT NULL DEFAULT 'openalex,crossref',
          interval_hours REAL NOT NULL DEFAULT 24,
          enabled INTEGER NOT NULL DEFAULT 0,
          last_checked_at TEXT,
          last_seen_keys_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_research_alerts_council ON research_alerts(council_id);

        CREATE TABLE IF NOT EXISTS research_alert_hits (
          id TEXT PRIMARY KEY,
          alert_id TEXT NOT NULL REFERENCES research_alerts(id) ON DELETE CASCADE,
          paper_key TEXT NOT NULL,
          doi TEXT,
          title TEXT NOT NULL,
          year INTEGER,
          venue TEXT,
          url TEXT,
          summary TEXT NOT NULL DEFAULT '',
          seen INTEGER NOT NULL DEFAULT 0,
          imported_to_prisma INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          UNIQUE(alert_id, paper_key)
        );

        CREATE INDEX IF NOT EXISTS idx_alert_hits_alert ON research_alert_hits(alert_id, seen, created_at DESC);
      `);
    },
    down(db) {
      db.exec(`
        DROP TABLE IF EXISTS research_alert_hits;
        DROP TABLE IF EXISTS research_alerts;
        DROP TABLE IF EXISTS citation_graph_edges;
        DROP TABLE IF EXISTS citation_graph_nodes;
      `);
    },
  },
  {
    version: 3,
    name: 'vector_quantization_and_pagination_v3',
    up(db) {
      const cols = db.prepare('PRAGMA table_info(document_chunks)').all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has('embedding_i8_blob')) {
        db.exec('ALTER TABLE document_chunks ADD COLUMN embedding_i8_blob BLOB;');
      }
      if (!colNames.has('embedding_i8_scale')) {
        db.exec('ALTER TABLE document_chunks ADD COLUMN embedding_i8_scale REAL;');
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_documents_created_id ON documents(created_at DESC, id);
        CREATE INDEX IF NOT EXISTS idx_chunks_doc_chunk_idx ON document_chunks(doc_id, chunk_index);
      `);
    },
    down(db) {
      db.exec(`
        DROP INDEX IF EXISTS idx_chunks_doc_chunk_idx;
        DROP INDEX IF EXISTS idx_documents_created_id;
      `);
      const cols = db.prepare('PRAGMA table_info(document_chunks)').all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (colNames.has('embedding_i8_scale')) {
        db.exec('ALTER TABLE document_chunks DROP COLUMN embedding_i8_scale;');
      }
      if (colNames.has('embedding_i8_blob')) {
        db.exec('ALTER TABLE document_chunks DROP COLUMN embedding_i8_blob;');
      }
    },
  },
  {
    version: 4,
    name: 'library_reading_status_v4',
    up(db) {
      const cols = db.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has('reading_status')) {
        db.exec("ALTER TABLE documents ADD COLUMN reading_status TEXT NOT NULL DEFAULT 'to_read';");
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_documents_reading_status ON documents(reading_status);
      `);
    },
    down(db) {
      db.exec('DROP INDEX IF EXISTS idx_documents_reading_status;');
      const cols = db.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (colNames.has('reading_status')) {
        db.exec('ALTER TABLE documents DROP COLUMN reading_status;');
      }
    },
  },
];

export function runLibraryTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getLibraryDb();
  return runInTransaction(db, () => fn(db));
}

function ensureLibraryPerfIndexes(db: DatabaseSync): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_chunks_missing_embedding
      ON document_chunks(doc_id, chunk_index)
      WHERE embedding_dim = 0;

    CREATE INDEX IF NOT EXISTS idx_documents_doi_lower
      ON documents(LOWER(doi))
      WHERE doi IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_chunks_embedding_dim
      ON document_chunks(embedding_dim)
      WHERE embedding_blob IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_chunks_i8_cover
      ON document_chunks(embedding_dim, id, doc_id, embedding_i8_scale, embedding_i8_blob)
      WHERE embedding_i8_blob IS NOT NULL AND embedding_i8_scale IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_chunks_doc_emb_dim
      ON document_chunks(doc_id, embedding_dim);

    CREATE INDEX IF NOT EXISTS idx_doc_collections_coll
      ON document_collections(collection_id);

    CREATE INDEX IF NOT EXISTS idx_documents_file_path
      ON documents(file_path)
      WHERE file_path IS NOT NULL;

    CREATE TABLE IF NOT EXISTS document_chunks_fts_map (
      fts_rowid INTEGER PRIMARY KEY,
      doc_id TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_fts_map_doc
      ON document_chunks_fts_map(doc_id);
  `);

  // One-time backfill of fts_rowid -> doc_id mapping for existing databases.
  const mapHasRow = db
    .prepare('SELECT 1 AS ok FROM document_chunks_fts_map LIMIT 1')
    .get() as { ok?: number } | undefined;
  if (!mapHasRow?.ok) {
    const ftsHasRow = db
      .prepare('SELECT 1 AS ok FROM document_chunks_fts LIMIT 1')
      .get() as { ok?: number } | undefined;
    if (ftsHasRow?.ok) {
      runInTransaction(db, () => {
        db.exec(
          `INSERT OR IGNORE INTO document_chunks_fts_map (fts_rowid, doc_id)
           SELECT rowid, doc_id FROM document_chunks_fts`,
        );
      });
    }
  }
}

function deleteFtsChunksForDocs(db: DatabaseSync, docIds: string[]): void {
  if (docIds.length === 0) return;
  const selectMappedRowids = prepareCached(
    db,
    'SELECT fts_rowid FROM document_chunks_fts_map WHERE doc_id = ?',
  );
  const deleteFtsByRowid = prepareCached(db, 'DELETE FROM document_chunks_fts WHERE rowid = ?');
  const deleteMapByDoc = prepareCached(
    db,
    'DELETE FROM document_chunks_fts_map WHERE doc_id = ?',
  );
  const hasChunksStmt = prepareCached(
    db,
    'SELECT 1 AS ok FROM document_chunks WHERE doc_id = ? LIMIT 1',
  );
  const fallbackDeleteFts = prepareCached(
    db,
    'DELETE FROM document_chunks_fts WHERE doc_id = ?',
  );

  for (const docId of docIds) {
    const mapped = selectMappedRowids.all(docId) as Array<{ fts_rowid: number }>;
    if (mapped.length > 0) {
      for (const r of mapped) {
        deleteFtsByRowid.run(r.fts_rowid);
      }
      deleteMapByDoc.run(docId);
    } else {
      // Only fall back to FTS scan if chunks actually exist for this doc (e.g. raw SQL insert).
      const hasChunks = hasChunksStmt.get(docId) as { ok?: number } | undefined;
      if (hasChunks?.ok) {
        fallbackDeleteFts.run(docId);
      }
    }
  }
}

function initSchema(db: DatabaseSync, isMemory = false, isDisposablePageStore = false): void {
  applyPerformancePragmas(db, isMemory, isDisposablePageStore);
  runMigrations(db, LIBRARY_DB_MIGRATIONS);
  ensureLibraryPerfIndexes(db);
}

export function getLibraryDb(): DatabaseSync {
  const targetPath = getLibraryDbPath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }
  closeLibraryDb();
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  if (!shouldUseEncryptedLibraryStorage(targetPath)) {
    const db = new DatabaseSync(targetPath);
    initSchema(db, targetPath === ':memory:');
    dbInstance = db;
    dbInstancePath = targetPath;
    activeEncryptionMode = 'plaintext';
    return db;
  }

  const masterKey = resolveWorkspaceEncryptionKey(path.dirname(targetPath), customEncryptionKeyForTests);
  const existingPageOrLegacy = isEncryptedPageStoreFile(targetPath) || isLegacyEncryptedFile(targetPath);

  if (!existingPageOrLegacy) {
    const probeDb = new DatabaseSync(':memory:');
    const sqlCipherProbe = tryApplySqlCipherPragmas(probeDb, masterKey, DEFAULT_PAGE_SIZE);
    probeDb.close();
    if (sqlCipherProbe.active) {
      const db = new DatabaseSync(targetPath);
      tryApplySqlCipherPragmas(db, masterKey, DEFAULT_PAGE_SIZE);
      initSchema(db);
      dbInstance = db;
      dbInstancePath = targetPath;
      activeEncryptionMode = 'sqlcipher';
      return db;
    }
  }

  const store = new EncryptedPageStore({
    filePath: targetPath,
    masterKey,
    pageSize: DEFAULT_PAGE_SIZE,
  });

  const workingPath = path.join(
    os.tmpdir(),
    `council-libdb-${process.pid}-${crypto.randomBytes(8).toString('hex')}.db`,
  );

  try {
    const isFreshStore = store.getLogicalSize() === 0;
    if (!isFreshStore) {
      store.materializeToFile(workingPath, { fsync: false });
    }
    const db = new DatabaseSync(workingPath);
    dbInstance = db;
    if (isFreshStore) {
      db.exec(`PRAGMA page_size = ${store.getPageSize()};`);
    }
    initSchema(db, false, true);
    dbInstance = db;
    dbInstancePath = targetPath;
    encryptedPageStore = store;
    encryptedWorkingFilePath = workingPath;
    activeEncryptionMode = 'page-store';
    const walPath = `${workingPath}-wal`;
    const hasPendingInitWal = fs.existsSync(walPath) && fs.statSync(walPath).size > 0;
    if (isFreshStore || hasPendingInitWal) {
      flushLibraryDb();
    } else {
      recordPageStoreBaseline(db, workingPath, 0);
    }
    return db;
  } catch (err) {
    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {
        void 0;
      }
      dbInstance = null;
      dbInstancePath = null;
      encryptedPageStore = null;
      encryptedWorkingFilePath = null;
      activeEncryptionMode = 'plaintext';
    }
    try {
      store.close();
    } catch {
      void 0;
    }
    removeTempWorkingFiles(workingPath);
    throw err;
  }
}

export function computeSha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function storeRawLibraryFile(
  buffer: Buffer,
  filenameOrExt: string,
): { sha256: string; filePath: string; relativePath: string } {
  const sha256 = computeSha256(buffer);
  const rawExt = path.extname(filenameOrExt).toLowerCase().replace(/[^a-z0-9.]/g, '');
  const ext = rawExt && rawExt.length <= 12 ? rawExt : '.bin';
  const filesDir = getLibraryFilesDir();
  fs.mkdirSync(filesDir, { recursive: true });
  const storedName = `${sha256}${ext}`;
  const absPath = resolveSafeChildPath(filesDir, storedName);
  if (!fs.existsSync(absPath)) {
    const tmpPath = `${absPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    try {
      fs.renameSync(tmpPath, absPath);
    } catch {
      if (!fs.existsSync(absPath)) {
        fs.writeFileSync(absPath, buffer);
      }
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        void 0;
      }
    }
  }
  return {
    sha256,
    filePath: absPath,
    relativePath: storedName,
  };
}

export function resolveLibraryFilePath(storedFilePath: string | null | undefined): string | null {
  if (!storedFilePath) return null;
  const filesDir = getLibraryFilesDir();
  try {
    const candidate = path.isAbsolute(storedFilePath)
      ? resolveSafeChildPath(filesDir, path.basename(storedFilePath))
      : resolveSafeChildPath(filesDir, storedFilePath);
    return fs.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

interface DocumentRow {
  id: string;
  sha256: string;
  filename: string;
  file_path: string | null;
  title: string;
  authors_json: string;
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  pmid: string | null;
  source_url: string | null;
  kind: string;
  mime_type: string;
  size_bytes: number;
  page_count: number;
  word_count: number;
  executive_summary: string;
  key_points_json: string;
  entities_json: string;
  tags_json: string;
  reading_status?: string | null;
  ocr_engine: string;
  embedding_model: string;
  status: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

const FLAT_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

function hydrateDocumentRows(
  db: DatabaseSync,
  rows: DocumentRow[],
  preferredCouncilId = 'global',
): LibraryDocumentFull[] {
  if (rows.length === 0) return [];

  // Single-row fast path: reuse cached prepared statements (zero SQL recompilation).
  if (rows.length === 1) {
    const row = rows[0];
    const counts = prepareCached(
      db,
      `SELECT
        (SELECT COUNT(*) FROM document_chunks WHERE doc_id = ?) AS chunk_total,
        (SELECT COUNT(*) FROM document_chunks WHERE doc_id = ? AND embedding_dim > 0) AS chunk_embedded,
        (SELECT COUNT(*) FROM document_tables WHERE doc_id = ?) AS table_cnt,
        (SELECT COUNT(*) FROM document_metrics WHERE doc_id = ?) AS metric_cnt`,
    ).get(row.id, row.id, row.id, row.id) as {
      chunk_total: number;
      chunk_embedded: number;
      table_cnt: number;
      metric_cnt: number;
    };
    const collRows = prepareCached(
      db,
      'SELECT collection_id FROM document_collections WHERE doc_id = ?',
    ).all(row.id) as Array<{ collection_id: string }>;
    const councilRows = prepareCached(
      db,
      'SELECT council_id FROM council_documents WHERE doc_id = ?',
    ).all(row.id) as Array<{ council_id: string }>;

    const linkedCouncilIds = councilRows.map((r) => r.council_id);
    const hasFile = Boolean(resolveLibraryFilePath(row.file_path));
    return [
      {
        id: row.id,
        councilId: linkedCouncilIds.includes(preferredCouncilId)
          ? preferredCouncilId
          : linkedCouncilIds[0] ?? preferredCouncilId,
        sha256: row.sha256,
        filename: row.filename,
        filePath: row.file_path,
        title: row.title,
        authors: safeJsonParse<string[]>(row.authors_json, []),
        year: row.year ?? undefined,
        venue: row.venue ?? undefined,
        doi: row.doi ?? undefined,
        arxivId: row.arxiv_id ?? undefined,
        pmid: row.pmid ?? undefined,
        sourceUrl: row.source_url ?? undefined,
        kind: (row.kind as LibraryDocumentKind) || 'other',
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes) || 0,
        pageCount: Number(row.page_count) || 0,
        wordCount: Number(row.word_count) || 0,
        chunkCount: Number(counts?.chunk_total) || 0,
        embeddedChunkCount: Number(counts?.chunk_embedded) || 0,
        tableCount: Number(counts?.table_cnt) || 0,
        metricCount: Number(counts?.metric_cnt) || 0,
        executiveSummary: row.executive_summary || '',
        keyPoints: safeJsonParse<string[]>(row.key_points_json, []),
        entities: safeJsonParse<string[]>(row.entities_json, []),
        tags: safeJsonParse<string[]>(row.tags_json, []),
        readingStatus: normalizeReadingStatus(row.reading_status),
        collectionIds: collRows.map((r) => r.collection_id),
        linkedCouncilIds,
        ocrEngine: row.ocr_engine || 'local-parser',
        embeddingModel: row.embedding_model || 'bm25-lexical',
        status: (row.status as VaultProcessingStatus) || 'ready',
        errorMessage: row.error_message ?? undefined,
        hasFile,
        uploadedAt: row.created_at,
        addedAt: row.created_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    ];
  }

  const docIds = rows.map((r) => r.id);
  const chunkCounts = new Map<string, { total: number; embedded: number }>();
  const tableCounts = new Map<string, number>();
  const metricCounts = new Map<string, number>();
  const collMap = new Map<string, string[]>();
  const councilMap = new Map<string, string[]>();

  const BATCH_SIZE = 400;
  for (let start = 0; start < docIds.length; start += BATCH_SIZE) {
    const batch = docIds.slice(start, start + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');

    const chunkRows = db
      .prepare(
        `SELECT doc_id, COUNT(*) AS total, SUM(CASE WHEN embedding_dim > 0 THEN 1 ELSE 0 END) AS embedded
         FROM document_chunks WHERE doc_id IN (${placeholders}) GROUP BY doc_id`,
      )
      .all(...batch) as Array<{ doc_id: string; total: number; embedded: number }>;
    for (const r of chunkRows) {
      chunkCounts.set(r.doc_id, { total: Number(r.total) || 0, embedded: Number(r.embedded) || 0 });
    }

    const tableRows = db
      .prepare(`SELECT doc_id, COUNT(*) AS cnt FROM document_tables WHERE doc_id IN (${placeholders}) GROUP BY doc_id`)
      .all(...batch) as Array<{ doc_id: string; cnt: number }>;
    for (const r of tableRows) tableCounts.set(r.doc_id, Number(r.cnt) || 0);

    const metricRows = db
      .prepare(`SELECT doc_id, COUNT(*) AS cnt FROM document_metrics WHERE doc_id IN (${placeholders}) GROUP BY doc_id`)
      .all(...batch) as Array<{ doc_id: string; cnt: number }>;
    for (const r of metricRows) metricCounts.set(r.doc_id, Number(r.cnt) || 0);

    const collRows = db
      .prepare(`SELECT doc_id, collection_id FROM document_collections WHERE doc_id IN (${placeholders})`)
      .all(...batch) as Array<{ doc_id: string; collection_id: string }>;
    for (const r of collRows) {
      const arr = collMap.get(r.doc_id) ?? [];
      arr.push(r.collection_id);
      collMap.set(r.doc_id, arr);
    }

    const councilRows = db
      .prepare(`SELECT doc_id, council_id FROM council_documents WHERE doc_id IN (${placeholders})`)
      .all(...batch) as Array<{ doc_id: string; council_id: string }>;
    for (const r of councilRows) {
      const arr = councilMap.get(r.doc_id) ?? [];
      arr.push(r.council_id);
      councilMap.set(r.doc_id, arr);
    }
  }

  // Read library files directory ONCE instead of N synchronous fs.existsSync syscalls.
  let existingFiles: Set<string> | null = null;
  if (rows.some((r) => Boolean(r.file_path))) {
    try {
      existingFiles = new Set(fs.readdirSync(getLibraryFilesDir()));
    } catch {
      existingFiles = new Set();
    }
  }

  const checkHasFile = (storedFilePath: string | null | undefined): boolean => {
    if (!storedFilePath || !existingFiles) return false;
    if (FLAT_FILENAME_RE.test(storedFilePath) && storedFilePath !== '.' && storedFilePath !== '..') {
      return existingFiles.has(storedFilePath);
    }
    if (path.isAbsolute(storedFilePath)) {
      const base = path.basename(storedFilePath);
      if (FLAT_FILENAME_RE.test(base) && base !== '.' && base !== '..') {
        return existingFiles.has(base);
      }
    }
    return Boolean(resolveLibraryFilePath(storedFilePath));
  };

  return rows.map((row) => {
    const cc = chunkCounts.get(row.id) ?? { total: 0, embedded: 0 };
    const linkedCouncilIds = councilMap.get(row.id) ?? [];
    const hasFile = checkHasFile(row.file_path);
    return {
      id: row.id,
      councilId: linkedCouncilIds.includes(preferredCouncilId)
        ? preferredCouncilId
        : linkedCouncilIds[0] ?? preferredCouncilId,
      sha256: row.sha256,
      filename: row.filename,
      filePath: row.file_path,
      title: row.title,
      authors: safeJsonParse<string[]>(row.authors_json, []),
      year: row.year ?? undefined,
      venue: row.venue ?? undefined,
      doi: row.doi ?? undefined,
      arxivId: row.arxiv_id ?? undefined,
      pmid: row.pmid ?? undefined,
      sourceUrl: row.source_url ?? undefined,
      kind: (row.kind as LibraryDocumentKind) || 'other',
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes) || 0,
      pageCount: Number(row.page_count) || 0,
      wordCount: Number(row.word_count) || 0,
      chunkCount: cc.total,
      embeddedChunkCount: cc.embedded,
      tableCount: tableCounts.get(row.id) ?? 0,
      metricCount: metricCounts.get(row.id) ?? 0,
      executiveSummary: row.executive_summary || '',
      keyPoints: safeJsonParse<string[]>(row.key_points_json, []),
      entities: safeJsonParse<string[]>(row.entities_json, []),
      tags: safeJsonParse<string[]>(row.tags_json, []),
      readingStatus: normalizeReadingStatus(row.reading_status),
      collectionIds: collMap.get(row.id) ?? [],
      linkedCouncilIds,
      ocrEngine: row.ocr_engine || 'local-parser',
      embeddingModel: row.embedding_model || 'bm25-lexical',
      status: (row.status as VaultProcessingStatus) || 'ready',
      errorMessage: row.error_message ?? undefined,
      hasFile,
      uploadedAt: row.created_at,
      addedAt: row.created_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export function normalizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = String(raw ?? '').trim().toLowerCase().slice(0, 48);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function findLibraryDocumentBySha256(sha256: string): LibraryDocumentFull | null {
  const db = getLibraryDb();
  const row = prepareCached(db, 'SELECT * FROM documents WHERE sha256 = ? LIMIT 1').get(sha256) as
    | DocumentRow
    | undefined;
  if (!row) return null;
  return hydrateDocumentRows(db, [row])[0] ?? null;
}

export function findLibraryDocumentByDoi(doi: string): LibraryDocumentFull | null {
  const clean = doi.trim().toLowerCase();
  if (!clean) return null;
  const db = getLibraryDb();
  const row = prepareCached(
    db,
    'SELECT * FROM documents WHERE doi IS NOT NULL AND LOWER(doi) = ? LIMIT 1',
  ).get(clean) as DocumentRow | undefined;
  if (!row) return null;
  return hydrateDocumentRows(db, [row])[0] ?? null;
}

export function upsertLibraryDocument(input: UpsertLibraryDocumentInput): LibraryDocumentDetailFull {
  const db = getLibraryDb();
  const now = new Date().toISOString();
  const createdAt = input.createdAt || now;
  const docId = input.id || `doc-${crypto.randomBytes(5).toString('hex')}`;
  const pages = input.pages ?? [];
  const chunks = input.chunks ?? [];
  const tables = input.tables ?? [];
  const metrics = input.metrics ?? [];
  const wordCount = pages.reduce((sum, p) => sum + (Number(p.wordCount) || 0), 0);
  const embeddedCount = chunks.filter((c) => Array.isArray(c.embedding) && c.embedding.length > 0).length;
  const embeddingModel =
    input.embeddingModel ||
    (embeddedCount > 0
      ? chunks.find((c) => c.embeddingModel)?.embeddingModel || 'vector-embedded'
      : 'bm25-lexical');
  const tags = normalizeTags(input.tags);
  const readingStatus = normalizeReadingStatus(input.readingStatus);
  const authors = (input.authors ?? []).map((a) => String(a).trim()).filter(Boolean);
  const keyPoints = (input.keyPoints ?? []).map((k) => String(k).trim()).filter(Boolean);
  const entities = (input.entities ?? []).map((e) => String(e).trim()).filter(Boolean);

  runInTransaction(db, () => {
    const existed = Boolean(
      prepareCached(db, 'SELECT 1 AS ok FROM documents WHERE id = ? LIMIT 1').get(docId),
    );
    prepareCached(
      db,
      `INSERT INTO documents (
        id, sha256, filename, file_path, title, authors_json, year, venue, doi, arxiv_id, pmid, source_url,
        kind, mime_type, size_bytes, page_count, word_count, executive_summary, key_points_json,
        entities_json, tags_json, reading_status, ocr_engine, embedding_model, status, error_message, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        sha256 = excluded.sha256,
        filename = excluded.filename,
        file_path = COALESCE(excluded.file_path, documents.file_path),
        title = excluded.title,
        authors_json = excluded.authors_json,
        year = excluded.year,
        venue = excluded.venue,
        doi = excluded.doi,
        arxiv_id = excluded.arxiv_id,
        pmid = excluded.pmid,
        source_url = excluded.source_url,
        kind = excluded.kind,
        mime_type = excluded.mime_type,
        size_bytes = excluded.size_bytes,
        page_count = excluded.page_count,
        word_count = excluded.word_count,
        executive_summary = excluded.executive_summary,
        key_points_json = excluded.key_points_json,
        entities_json = excluded.entities_json,
        tags_json = excluded.tags_json,
        reading_status = CASE WHEN documents.reading_status != 'to_read' THEN documents.reading_status ELSE excluded.reading_status END,
        ocr_engine = excluded.ocr_engine,
        embedding_model = excluded.embedding_model,
        status = excluded.status,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at`,
    ).run(
      docId,
      input.sha256,
      input.filename,
      input.filePath ?? null,
      input.title,
      JSON.stringify(authors),
      input.year ?? null,
      input.venue ?? null,
      input.doi ?? null,
      input.arxivId ?? null,
      input.pmid ?? null,
      input.sourceUrl ?? null,
      input.kind,
      input.mimeType,
      input.sizeBytes,
      pages.length,
      wordCount,
      input.executiveSummary ?? '',
      JSON.stringify(keyPoints),
      JSON.stringify(entities),
      JSON.stringify(tags),
      readingStatus,
      input.ocrEngine ?? 'local-parser',
      embeddingModel,
      input.status ?? 'ready',
      input.errorMessage ?? null,
      createdAt,
      now,
    );

    if (existed) {
      prepareCached(db, 'DELETE FROM document_pages WHERE doc_id = ?').run(docId);
      deleteFtsChunksForDocs(db, [docId]);
      prepareCached(db, 'DELETE FROM document_chunks WHERE doc_id = ?').run(docId);
      prepareCached(db, 'DELETE FROM document_tables WHERE doc_id = ?').run(docId);
      prepareCached(db, 'DELETE FROM document_metrics WHERE doc_id = ?').run(docId);
    }

    const insertPage = prepareCached(
      db,
      `INSERT INTO document_pages (doc_id, page_number, heading, text, width, height, word_count, has_tables, has_figures)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const p of pages) {
      insertPage.run(
        docId,
        p.pageNumber,
        p.heading ?? null,
        p.text,
        p.width ?? null,
        p.height ?? null,
        p.wordCount ?? 0,
        p.hasTables ? 1 : 0,
        p.hasFigures ? 1 : 0,
      );
    }

    const cols = db.prepare('PRAGMA table_info(document_chunks)').all() as Array<{ name: string }>;
    const colSet = new Set(cols.map((c) => c.name));
    const hasI8Cols = colSet.has('embedding_i8_blob') && colSet.has('embedding_i8_scale');
    const insertChunk = prepareCached(
      db,
      hasI8Cols
        ? `INSERT INTO document_chunks (
            id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
            char_start, char_end, is_table_chunk, bbox_json, embedding_blob, embedding_dim, embedding_model,
            embedding_i8_blob, embedding_i8_scale
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        : `INSERT INTO document_chunks (
            id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
            char_start, char_end, is_table_chunk, bbox_json, embedding_blob, embedding_dim, embedding_model
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = prepareCached(
      db,
      `INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const insertFtsMap = prepareCached(
      db,
      'INSERT OR REPLACE INTO document_chunks_fts_map (fts_rowid, doc_id) VALUES (?, ?)',
    );
    for (let i = 0; i < chunks.length; i += 1) {
      const c = chunks[i];
      const chunkId = c.id.startsWith(`${docId}#`) ? c.id : `${docId}#c${String(i + 1).padStart(2, '0')}`;
      const bboxes: PdfBbox[] | undefined =
        c.bboxes && c.bboxes.length > 0 ? c.bboxes : c.bbox ? [c.bbox] : undefined;
      const embBlob = encodeEmbedding(c.embedding);
      const embDim = c.embedding?.length ?? 0;
      const quant = embBlob && c.embedding && embDim > 0 ? quantizeVectorToInt8(c.embedding) : null;
      if (hasI8Cols) {
        insertChunk.run(
          chunkId,
          docId,
          c.pageNumber,
          c.sectionHeading || input.title,
          Number.isFinite(c.chunkIndex) ? c.chunkIndex : i,
          c.text,
          c.tokenEstimate ?? 0,
          c.charStart ?? 0,
          c.charEnd ?? c.text.length,
          c.isTableChunk ? 1 : 0,
          bboxes ? JSON.stringify(bboxes) : null,
          embBlob,
          embDim,
          c.embeddingModel ?? (embDim > 0 ? embeddingModel : null),
          quant ? quant.blob : null,
          quant ? quant.scale : null,
        );
      } else {
        insertChunk.run(
          chunkId,
          docId,
          c.pageNumber,
          c.sectionHeading || input.title,
          Number.isFinite(c.chunkIndex) ? c.chunkIndex : i,
          c.text,
          c.tokenEstimate ?? 0,
          c.charStart ?? 0,
          c.charEnd ?? c.text.length,
          c.isTableChunk ? 1 : 0,
          bboxes ? JSON.stringify(bboxes) : null,
          embBlob,
          embDim,
          c.embeddingModel ?? (embDim > 0 ? embeddingModel : null),
        );
      }
      const ftsRes = insertFts.run(chunkId, docId, input.title, c.sectionHeading || input.title, c.text);
      insertFtsMap.run(Number(ftsRes.lastInsertRowid), docId);
    }

    if (tables.length > 0) {
      const insertTable = prepareCached(
        db,
        `INSERT INTO document_tables (id, doc_id, title, page_number, headers_json, rows_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (let i = 0; i < tables.length; i += 1) {
        const t = tables[i];
        insertTable.run(
          t.id || `tbl-${i + 1}`,
          docId,
          t.title,
          t.pageNumber,
          JSON.stringify(t.headers),
          JSON.stringify(t.rows),
        );
      }
    }

    if (metrics.length > 0) {
      const insertMetric = prepareCached(
        db,
        `INSERT INTO document_metrics (doc_id, label, value, unit, page_number, context)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const m of metrics) {
        insertMetric.run(docId, m.label, m.value, m.unit ?? null, m.pageNumber ?? null, m.context ?? null);
      }
    }

    if (input.collectionIds && input.collectionIds.length > 0) {
      const insertColl = prepareCached(
        db,
        `INSERT OR IGNORE INTO document_collections (doc_id, collection_id, added_at) VALUES (?, ?, ?)`,
      );
      const checkColl = prepareCached(db, 'SELECT id FROM collections WHERE id = ?');
      for (const cid of input.collectionIds) {
        if (cid && checkColl.get(cid)) {
          insertColl.run(docId, cid, now);
        }
      }
    }

    if (input.councilId) {
      prepareCached(
        db,
        `INSERT OR IGNORE INTO council_documents (council_id, doc_id, linked_at) VALUES (?, ?, ?)`,
      ).run(input.councilId, docId, now);
    }
  });

  invalidateVectorCache();

  const detail = getLibraryDocumentDetail(docId, input.councilId ?? undefined);
  if (!detail) {
    throw new Error(`Failed to read back inserted library document ${docId}`);
  }
  return detail;
}

function buildDocumentsWhereClause(filter: {
  councilId?: string;
  collectionId?: string;
  kind?: string;
  tag?: string;
  readingStatus?: LibraryReadingStatus;
  search?: string;
  q?: string;
}): { whereSql: string; params: Array<string | number> } {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (filter.councilId) {
    where.push('d.id IN (SELECT doc_id FROM council_documents WHERE council_id = ?)');
    params.push(filter.councilId);
  }
  if (filter.collectionId === '__unfiled__') {
    where.push('d.id NOT IN (SELECT doc_id FROM document_collections)');
  } else if (filter.collectionId) {
    where.push('d.id IN (SELECT doc_id FROM document_collections WHERE collection_id = ?)');
    params.push(filter.collectionId);
  }
  if (filter.kind) {
    where.push('LOWER(d.kind) = ?');
    params.push(filter.kind.trim().toLowerCase());
  }
  if (filter.readingStatus) {
    where.push('d.reading_status = ?');
    params.push(normalizeReadingStatus(filter.readingStatus));
  }
  if (filter.tag && filter.tag.trim()) {
    where.push('EXISTS (SELECT 1 FROM json_each(d.tags_json) WHERE LOWER(value) = ?)');
    params.push(filter.tag.trim().toLowerCase());
  }
  const searchRaw = (filter.search ?? filter.q ?? '').trim();
  if (searchRaw) {
    const escapedSearch = searchRaw.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const q = `%${escapedSearch}%`;
    where.push(
      "(LOWER(d.title) LIKE ? ESCAPE '\\' OR LOWER(d.filename) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(d.doi, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(d.venue, '')) LIKE ? ESCAPE '\\' OR LOWER(d.authors_json) LIKE ? ESCAPE '\\' OR LOWER(d.tags_json) LIKE ? ESCAPE '\\')",
    );
    params.push(q, q, q, q, q, q);
  }

  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
  };
}

export interface ListLibraryDocumentsPageParams {
  limit?: number;
  offset?: number;
  tag?: string;
  readingStatus?: LibraryReadingStatus;
  search?: string;
  q?: string;
  collectionId?: string;
  councilId?: string;
  kind?: string;
}

export interface ListLibraryDocumentsPageResult {
  documents: LibraryDocumentFull[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export function listLibraryDocumentsPage(
  params: ListLibraryDocumentsPageParams = {},
): ListLibraryDocumentsPageResult {
  const db = getLibraryDb();
  const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 50)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const { whereSql, params: whereParams } = buildDocumentsWhereClause(params);

  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM documents d ${whereSql}`)
    .get(...whereParams) as { cnt: number };
  const total = Number(countRow?.cnt) || 0;

  if (total === 0 || offset >= total) {
    return { documents: [], total, limit, offset, hasMore: false };
  }

  const rows = db
    .prepare(
      `SELECT d.* FROM documents d ${whereSql} ORDER BY d.created_at DESC, d.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...whereParams, limit, offset) as unknown as DocumentRow[];
  const documents = hydrateDocumentRows(db, rows, params.councilId ?? 'global');
  return {
    documents,
    total,
    limit,
    offset,
    hasMore: offset + documents.length < total,
  };
}

export function listLibraryDocumentIds(filter: ListLibraryDocumentsFilter = {}): string[] {
  const db = getLibraryDb();
  const { whereSql, params } = buildDocumentsWhereClause(filter);
  const sql = `SELECT d.id FROM documents d ${whereSql} ORDER BY d.created_at DESC, d.id DESC`;
  const rows = (params.length <= 4 ? prepareCached(db, sql) : db.prepare(sql)).all(...params) as Array<{
    id: string;
  }>;
  return rows.map((r) => r.id);
}

export function listLibraryDocuments(filter: ListLibraryDocumentsFilter = {}): LibraryDocumentFull[] {
  const db = getLibraryDb();
  const { whereSql, params } = buildDocumentsWhereClause(filter);
  const sql = `SELECT d.* FROM documents d ${whereSql} ORDER BY d.created_at DESC, d.id DESC`;
  const rows = db.prepare(sql).all(...params) as unknown as DocumentRow[];
  return hydrateDocumentRows(db, rows, filter.councilId ?? 'global');
}

export function listAllLibraryTags(): string[] {
  const db = getLibraryDb();
  try {
    const rows = prepareCached(
      db,
      `SELECT DISTINCT LOWER(TRIM(je.value)) AS tag
       FROM documents d, json_each(d.tags_json) je
       WHERE d.tags_json != '[]' AND TRIM(je.value) != ''
       ORDER BY tag ASC`,
    ).all() as Array<{ tag: string }>;
    return rows.map((r) => r.tag);
  } catch {
    const rows = db.prepare('SELECT tags_json FROM documents').all() as Array<{ tags_json: string }>;
    const tagSet = new Set<string>();
    for (const r of rows) {
      for (const t of safeJsonParse<string[]>(r.tags_json, [])) {
        const clean = String(t).trim().toLowerCase();
        if (clean) tagSet.add(clean);
      }
    }
    return Array.from(tagSet).sort();
  }
}

export function getLibraryDocumentDetail(
  docId: string,
  preferredCouncilId?: string,
): LibraryDocumentDetailFull | null {
  const db = getLibraryDb();
  const row = prepareCached(db, 'SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  if (!row) return null;

  const base = hydrateDocumentRows(db, [row], preferredCouncilId ?? 'global')[0];
  const pageRows = prepareCached(
    db,
    `SELECT page_number, heading, text, width, height, word_count, has_tables, has_figures
     FROM document_pages WHERE doc_id = ? ORDER BY page_number ASC`,
  ).all(docId) as Array<{
    page_number: number;
    heading: string | null;
    text: string;
    width: number | null;
    height: number | null;
    word_count: number;
    has_tables: number;
    has_figures: number;
  }>;

  const pages: LibraryPageRecord[] = pageRows.map((p) => ({
    pageNumber: p.page_number,
    heading: p.heading ?? undefined,
    text: p.text,
    width: p.width ?? undefined,
    height: p.height ?? undefined,
    wordCount: p.word_count,
    hasTables: Boolean(p.has_tables),
    hasFigures: Boolean(p.has_figures),
  }));

  const tableRows = prepareCached(
    db,
    `SELECT id, title, page_number, headers_json, rows_json FROM document_tables WHERE doc_id = ?`,
  ).all(docId) as Array<{
    id: string;
    title: string;
    page_number: number;
    headers_json: string;
    rows_json: string;
  }>;
  const tables: VaultExtractedTable[] = tableRows.map((t) => ({
    id: t.id,
    title: t.title,
    pageNumber: t.page_number,
    headers: safeJsonParse<string[]>(t.headers_json, []),
    rows: safeJsonParse<string[][]>(t.rows_json, []),
  }));

  const metricRows = prepareCached(
    db,
    `SELECT label, value, unit, page_number, context FROM document_metrics WHERE doc_id = ? ORDER BY id ASC`,
  ).all(docId) as Array<{
    label: string;
    value: string;
    unit: string | null;
    page_number: number | null;
    context: string | null;
  }>;
  const metrics: VaultExtractedMetric[] = metricRows.map((m) => ({
    label: m.label,
    value: m.value,
    unit: m.unit ?? undefined,
    pageNumber: m.page_number ?? undefined,
    context: m.context ?? undefined,
  }));

  const chunkRows = prepareCached(
    db,
    `SELECT id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
            char_start, char_end, is_table_chunk, bbox_json, embedding_dim, embedding_model
     FROM document_chunks WHERE doc_id = ? ORDER BY chunk_index ASC`,
  ).all(docId) as Array<{
    id: string;
    doc_id: string;
    page_number: number;
    section_heading: string;
    chunk_index: number;
    text: string;
    token_estimate: number;
    char_start: number;
    char_end: number;
    is_table_chunk: number;
    bbox_json: string | null;
    embedding_dim: number;
    embedding_model: string | null;
  }>;

  const chunks: LibraryChunkPublicRecord[] = chunkRows.map((c) => {
    const bboxes = safeJsonParse<PdfBbox[] | undefined>(c.bbox_json, undefined);
    const primaryBbox = bboxes && bboxes.length > 0 ? bboxes[0] : undefined;
    return {
      id: c.id,
      docId: c.doc_id,
      docTitle: base.title,
      pageNumber: c.page_number,
      page: c.page_number,
      sectionHeading: c.section_heading,
      chunkIndex: c.chunk_index,
      text: c.text,
      tokenEstimate: c.token_estimate,
      charStart: c.char_start,
      charEnd: c.char_end,
      isTableChunk: Boolean(c.is_table_chunk),
      bboxes,
      bbox: primaryBbox,
      hasEmbedding: c.embedding_dim > 0,
      embeddingDim: c.embedding_dim,
      embeddingModel: c.embedding_model ?? undefined,
    };
  });

  return {
    ...base,
    pages,
    tables,
    metrics,
    chunks,
  };
}

export function getLibraryDocumentFile(
  docId: string,
): { filePath: string; filename: string; mimeType: string; sizeBytes: number } | null {
  const db = getLibraryDb();
  const row = prepareCached(
    db,
    'SELECT file_path, filename, mime_type, size_bytes FROM documents WHERE id = ?',
  ).get(docId) as
    | { file_path: string | null; filename: string; mime_type: string; size_bytes: number }
    | undefined;
  if (!row || !row.file_path) return null;
  const resolved = resolveLibraryFilePath(row.file_path);
  if (!resolved) return null;
  return {
    filePath: resolved,
    filename: row.filename,
    mimeType: row.mime_type || 'application/octet-stream',
    sizeBytes: Number(row.size_bytes) || fs.statSync(resolved).size,
  };
}

export interface UpdateLibraryDocumentPatch {
  title?: string;
  tags?: string[];
  readingStatus?: LibraryReadingStatus;
  collectionIds?: string[];
  authors?: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  sourceUrl?: string | null;
  executiveSummary?: string | null;
}

export function getLibraryReadingStatusCounts(): Record<LibraryReadingStatus, number> {
  const db = getLibraryDb();
  const counts: Record<LibraryReadingStatus, number> = {
    to_read: 0,
    reading: 0,
    read: 0,
    key_paper: 0,
  };
  const rows = prepareCached(
    db,
    'SELECT reading_status, COUNT(*) AS cnt FROM documents GROUP BY reading_status',
  ).all() as Array<{ reading_status: string | null; cnt: number }>;
  for (const r of rows) {
    const key = normalizeReadingStatus(r.reading_status);
    counts[key] += Number(r.cnt) || 0;
  }
  return counts;
}

export function updateLibraryDocumentMetadata(
  docId: string,
  patch: UpdateLibraryDocumentPatch,
): LibraryDocumentFull | null {
  const db = getLibraryDb();
  const existing = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextTitle = patch.title !== undefined && patch.title.trim() ? patch.title.trim().slice(0, 320) : existing.title;
  const nextTagsJson =
    patch.tags !== undefined ? JSON.stringify(normalizeTags(patch.tags)) : existing.tags_json;
  const nextReadingStatus =
    patch.readingStatus !== undefined
      ? normalizeReadingStatus(patch.readingStatus)
      : normalizeReadingStatus(existing.reading_status);
  const nextAuthorsJson =
    patch.authors !== undefined
      ? JSON.stringify(patch.authors.map((a) => String(a).trim()).filter(Boolean).slice(0, 40))
      : existing.authors_json;
  const nextYear = patch.year !== undefined ? patch.year : existing.year;
  const nextVenue =
    patch.venue !== undefined
      ? patch.venue === null
        ? null
        : patch.venue.trim() || null
      : existing.venue;
  const nextDoi =
    patch.doi !== undefined
      ? patch.doi === null
        ? null
        : normalizeDoiInput(patch.doi) || null
      : existing.doi;
  const nextArxivId =
    patch.arxivId !== undefined
      ? patch.arxivId === null
        ? null
        : patch.arxivId.trim() || null
      : existing.arxiv_id;
  const nextPmid =
    patch.pmid !== undefined
      ? patch.pmid === null
        ? null
        : patch.pmid.trim() || null
      : existing.pmid;
  const nextSourceUrl =
    patch.sourceUrl !== undefined
      ? patch.sourceUrl === null
        ? null
        : patch.sourceUrl.trim() || null
      : existing.source_url;
  const nextExecutiveSummary =
    patch.executiveSummary !== undefined
      ? (patch.executiveSummary ?? '').trim()
      : existing.executive_summary;

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE documents
       SET title = ?, tags_json = ?, reading_status = ?, authors_json = ?, year = ?, venue = ?,
           doi = ?, arxiv_id = ?, pmid = ?, source_url = ?, executive_summary = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextTitle,
      nextTagsJson,
      nextReadingStatus,
      nextAuthorsJson,
      nextYear,
      nextVenue,
      nextDoi,
      nextArxivId,
      nextPmid,
      nextSourceUrl,
      nextExecutiveSummary,
      now,
      docId,
    );

    if (nextTitle !== existing.title) {
      const existingChunks = prepareCached(
        db,
        'SELECT id, section_heading, text FROM document_chunks WHERE doc_id = ?',
      ).all(docId) as Array<{ id: string; section_heading: string; text: string }>;
      deleteFtsChunksForDocs(db, [docId]);
      const ins = prepareCached(
        db,
        `INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text) VALUES (?, ?, ?, ?, ?)`,
      );
      const insMap = prepareCached(
        db,
        'INSERT OR REPLACE INTO document_chunks_fts_map (fts_rowid, doc_id) VALUES (?, ?)',
      );
      for (const c of existingChunks) {
        const ftsRes = ins.run(c.id, docId, nextTitle, c.section_heading, c.text);
        insMap.run(Number(ftsRes.lastInsertRowid), docId);
      }
    }

    if (patch.collectionIds !== undefined) {
      db.prepare('DELETE FROM document_collections WHERE doc_id = ?').run(docId);
      const checkColl = db.prepare('SELECT id FROM collections WHERE id = ?');
      const insColl = db.prepare(
        'INSERT OR IGNORE INTO document_collections (doc_id, collection_id, added_at) VALUES (?, ?, ?)',
      );
      for (const cid of patch.collectionIds) {
        if (cid && checkColl.get(cid)) {
          insColl.run(docId, cid, now);
        }
      }
    }
  });

  clearLibraryDuplicateCache();
  const updatedRow = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  return updatedRow ? hydrateDocumentRows(db, [updatedRow])[0] : null;
}

export function batchUpdateLibraryDocuments(
  docIds: readonly string[],
  patch: {
    readingStatus?: LibraryReadingStatus;
    addTags?: string[];
    removeTags?: string[];
  },
): LibraryDocumentFull[] {
  const uniqueIds = Array.from(new Set(docIds.filter(Boolean)));
  if (uniqueIds.length === 0) return [];
  const db = getLibraryDb();
  const now = new Date().toISOString();
  const addClean = normalizeTags(patch.addTags);
  const removeSet = new Set(normalizeTags(patch.removeTags));
  const nextStatus = patch.readingStatus ? normalizeReadingStatus(patch.readingStatus) : null;

  const updatedIds: string[] = [];
  runInTransaction(db, () => {
    const selectStmt = prepareCached(db, 'SELECT id, tags_json, reading_status FROM documents WHERE id = ?');
    const updateStmt = prepareCached(
      db,
      'UPDATE documents SET tags_json = ?, reading_status = ?, updated_at = ? WHERE id = ?',
    );
    for (const id of uniqueIds) {
      const row = selectStmt.get(id) as { id: string; tags_json: string; reading_status: string | null } | undefined;
      if (!row) continue;
      const currentTags = safeJsonParse<string[]>(row.tags_json, []);
      let nextTags = currentTags;
      if (addClean.length > 0 || removeSet.size > 0) {
        const merged = new Set(normalizeTags(currentTags));
        for (const t of addClean) merged.add(t);
        for (const t of removeSet) merged.delete(t);
        nextTags = Array.from(merged);
      }
      const statusToStore = nextStatus ?? normalizeReadingStatus(row.reading_status);
      updateStmt.run(JSON.stringify(nextTags), statusToStore, now, id);
      updatedIds.push(id);
    }
  });

  if (updatedIds.length === 0) return [];
  clearLibraryDuplicateCache();
  const placeholders = updatedIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM documents WHERE id IN (${placeholders})`)
    .all(...updatedIds) as unknown as DocumentRow[];
  return hydrateDocumentRows(db, rows);
}

export function getLibraryAnnotationCountsByDoc(): Map<string, number> {
  const db = getLibraryDb();
  const rows = prepareCached(
    db,
    'SELECT doc_id, COUNT(*) AS cnt FROM annotations GROUP BY doc_id',
  ).all() as Array<{ doc_id: string; cnt: number }>;
  const map = new Map<string, number>();
  for (const r of rows) {
    map.set(r.doc_id, Number(r.cnt) || 0);
  }
  return map;
}

export function scanLibraryDuplicates(opts?: { bypassCache?: boolean }): DuplicateScanResult {
  const docs = listLibraryDocuments();
  const annCounts = getLibraryAnnotationCountsByDoc();
  const candidates: DuplicateCandidateDoc[] = docs.map((d) => ({
    id: d.id,
    sha256: d.sha256,
    filename: d.filename,
    title: d.title,
    authors: d.authors ?? [],
    year: d.year ?? null,
    venue: d.venue ?? null,
    doi: d.doi ?? null,
    arxivId: d.arxivId ?? null,
    pmid: d.pmid ?? null,
    sourceUrl: d.sourceUrl ?? null,
    executiveSummary: d.executiveSummary ?? '',
    tags: d.tags ?? [],
    readingStatus: normalizeReadingStatus(d.readingStatus),
    collectionIds: d.collectionIds ?? [],
    linkedCouncilIds: d.linkedCouncilIds ?? [],
    hasFile: Boolean(d.hasFile),
    pageCount: d.pageCount ?? 0,
    wordCount: d.wordCount ?? 0,
    chunkCount: d.chunkCount ?? 0,
    annotationCount: annCounts.get(d.id) ?? 0,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  }));
  return detectLibraryDuplicateClusters(candidates, opts);
}

export interface MergeLibraryDocumentsInput {
  primaryId: string;
  duplicateIds: string[];
  resolved?: {
    title?: string;
    authors?: string[];
    year?: number | null;
    venue?: string | null;
    doi?: string | null;
    arxivId?: string | null;
    pmid?: string | null;
    sourceUrl?: string | null;
    executiveSummary?: string;
    readingStatus?: LibraryReadingStatus;
    tags?: string[];
    collectionIds?: string[];
  };
}

export interface MergeLibraryDocumentsResult {
  document: LibraryDocumentFull;
  removedIds: string[];
  mergedCount: number;
  transferredAnnotations: number;
  adoptedContentFromId: string | null;
}

export function mergeLibraryDocuments(input: MergeLibraryDocumentsInput): MergeLibraryDocumentsResult {
  const primaryId = input.primaryId.trim();
  const duplicateIds = Array.from(
    new Set(input.duplicateIds.map((id) => id.trim()).filter((id) => id && id !== primaryId)),
  );
  if (!primaryId || duplicateIds.length === 0) {
    throw new Error('Select a primary paper and at least one duplicate paper to merge.');
  }

  const db = getLibraryDb();
  const allIds = [primaryId, ...duplicateIds];
  const placeholders = allIds.map(() => '?').join(',');
  const rawRows = db
    .prepare(`SELECT * FROM documents WHERE id IN (${placeholders})`)
    .all(...allIds) as unknown as DocumentRow[];

  const rowById = new Map(rawRows.map((r) => [r.id, r]));
  const primaryRow = rowById.get(primaryId);
  if (!primaryRow) {
    throw new Error(`Primary library document "${primaryId}" not found.`);
  }
  const missingDup = duplicateIds.find((id) => !rowById.has(id));
  if (missingDup) {
    throw new Error(`Duplicate library document "${missingDup}" not found.`);
  }

  const hydratedAll = hydrateDocumentRows(db, rawRows);
  const annCounts = getLibraryAnnotationCountsByDoc();
  const candidates: DuplicateCandidateDoc[] = hydratedAll.map((d) => ({
    id: d.id,
    sha256: d.sha256,
    filename: d.filename,
    title: d.title,
    authors: d.authors ?? [],
    year: d.year ?? null,
    venue: d.venue ?? null,
    doi: d.doi ?? null,
    arxivId: d.arxivId ?? null,
    pmid: d.pmid ?? null,
    sourceUrl: d.sourceUrl ?? null,
    executiveSummary: d.executiveSummary ?? '',
    tags: d.tags ?? [],
    readingStatus: normalizeReadingStatus(d.readingStatus),
    collectionIds: d.collectionIds ?? [],
    linkedCouncilIds: d.linkedCouncilIds ?? [],
    hasFile: Boolean(d.hasFile),
    pageCount: d.pageCount ?? 0,
    wordCount: d.wordCount ?? 0,
    chunkCount: d.chunkCount ?? 0,
    annotationCount: annCounts.get(d.id) ?? 0,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  }));

  const { suggestedMerged } = buildMergedDocumentPreview(candidates, primaryId);
  const res = input.resolved ?? {};

  const finalTitle = (res.title !== undefined && res.title.trim() ? res.title.trim() : suggestedMerged.title).slice(0, 320);
  const finalAuthors =
    res.authors !== undefined
      ? res.authors.map((a) => a.trim()).filter(Boolean).slice(0, 40)
      : suggestedMerged.authors;
  const finalYear = res.year !== undefined ? res.year : suggestedMerged.year;
  const finalVenue =
    res.venue !== undefined ? (res.venue === null ? null : res.venue.trim() || null) : suggestedMerged.venue;
  const finalDoi =
    res.doi !== undefined
      ? res.doi === null
        ? null
        : normalizeDoiInput(res.doi) || null
      : suggestedMerged.doi;
  const finalArxivId =
    res.arxivId !== undefined ? (res.arxivId === null ? null : res.arxivId.trim() || null) : suggestedMerged.arxivId;
  const finalPmid =
    res.pmid !== undefined ? (res.pmid === null ? null : res.pmid.trim() || null) : suggestedMerged.pmid;
  const finalSourceUrl =
    res.sourceUrl !== undefined
      ? res.sourceUrl === null
        ? null
        : res.sourceUrl.trim() || null
      : suggestedMerged.sourceUrl;
  const finalExecutiveSummary =
    res.executiveSummary !== undefined ? res.executiveSummary.trim() : suggestedMerged.executiveSummary;
  const finalReadingStatus =
    res.readingStatus !== undefined
      ? normalizeReadingStatus(res.readingStatus)
      : pickHighestReadingStatus(candidates.map((c) => c.readingStatus));
  const finalTags = normalizeTags(res.tags ?? suggestedMerged.tags);
  const finalCollectionIds = Array.from(
    new Set((res.collectionIds ?? suggestedMerged.collectionIds).filter(Boolean)),
  );

  // Determine whether a duplicate has a better binary file / extracted pages if the primary lacks them.
  const primaryHasFile = Boolean(resolveLibraryFilePath(primaryRow.file_path));
  let contentDonorRow: DocumentRow | null = null;
  if (!primaryHasFile) {
    const donorsWithFile = duplicateIds
      .map((id) => rowById.get(id)!)
      .filter((r) => Boolean(resolveLibraryFilePath(r.file_path)))
      .sort((a, b) => (b.page_count - a.page_count) || (b.word_count - a.word_count));
    if (donorsWithFile.length > 0) {
      contentDonorRow = donorsWithFile[0]!;
    }
  }
  if (!contentDonorRow && primaryRow.page_count === 0) {
    const donorsWithPages = duplicateIds
      .map((id) => rowById.get(id)!)
      .filter((r) => r.page_count > 0)
      .sort((a, b) => (b.page_count - a.page_count) || (b.word_count - a.word_count));
    if (donorsWithPages.length > 0) {
      contentDonorRow = donorsWithPages[0]!;
    }
  }

  const candidateFilesToCheck = new Set<string>();
  for (const dupId of duplicateIds) {
    const fp = rowById.get(dupId)?.file_path;
    if (fp) candidateFilesToCheck.add(fp);
  }

  const now = new Date().toISOString();
  let transferredAnnotations = 0;
  const stillReferencedFiles = new Set<string>();

  runInTransaction(db, () => {
    // 1. Update canonical primary document metadata (and adopt donor file/metrics if primary lacked content)
    const nextFilePath = contentDonorRow?.file_path ?? primaryRow.file_path;
    const nextFilename = contentDonorRow ? contentDonorRow.filename : primaryRow.filename;
    const nextSha256 = contentDonorRow ? contentDonorRow.sha256 : primaryRow.sha256;
    const nextKind = contentDonorRow ? contentDonorRow.kind : primaryRow.kind;
    const nextMimeType = contentDonorRow ? contentDonorRow.mime_type : primaryRow.mime_type;
    const nextSizeBytes = contentDonorRow ? contentDonorRow.size_bytes : primaryRow.size_bytes;
    const nextPageCount = contentDonorRow ? contentDonorRow.page_count : primaryRow.page_count;
    const nextWordCount = contentDonorRow ? contentDonorRow.word_count : primaryRow.word_count;

    db.prepare(
      `UPDATE documents
       SET sha256 = ?, filename = ?, file_path = ?, title = ?, authors_json = ?, year = ?, venue = ?,
           doi = ?, arxiv_id = ?, pmid = ?, source_url = ?, kind = ?, mime_type = ?, size_bytes = ?,
           page_count = ?, word_count = ?, executive_summary = ?, tags_json = ?, reading_status = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      nextSha256,
      nextFilename,
      nextFilePath,
      finalTitle,
      JSON.stringify(finalAuthors),
      finalYear,
      finalVenue,
      finalDoi,
      finalArxivId,
      finalPmid,
      finalSourceUrl,
      nextKind,
      nextMimeType,
      nextSizeBytes,
      nextPageCount,
      nextWordCount,
      finalExecutiveSummary,
      JSON.stringify(finalTags),
      finalReadingStatus,
      now,
      primaryId,
    );

    // 2. If adopting content from a donor duplicate, move its pages, chunks, tables, and metrics cleanly
    if (contentDonorRow) {
      deleteFtsChunksForDocs(db, [primaryId, contentDonorRow.id]);
      db.prepare('DELETE FROM document_pages WHERE doc_id = ?').run(primaryId);
      db.prepare('DELETE FROM document_chunks WHERE doc_id = ?').run(primaryId);
      db.prepare('DELETE FROM document_tables WHERE doc_id = ?').run(primaryId);
      db.prepare('DELETE FROM document_metrics WHERE doc_id = ?').run(primaryId);

      db.prepare('UPDATE document_pages SET doc_id = ? WHERE doc_id = ?').run(primaryId, contentDonorRow.id);
      db.prepare('UPDATE document_chunks SET doc_id = ? WHERE doc_id = ?').run(primaryId, contentDonorRow.id);
      db.prepare('UPDATE document_tables SET doc_id = ? WHERE doc_id = ?').run(primaryId, contentDonorRow.id);
      db.prepare('UPDATE document_metrics SET doc_id = ? WHERE doc_id = ?').run(primaryId, contentDonorRow.id);
    }

    // 3. Transfer all annotations from duplicate docs to primaryId
    const dupPlaceholders = duplicateIds.map(() => '?').join(',');
    const annRes = db
      .prepare(`UPDATE annotations SET doc_id = ?, updated_at = ? WHERE doc_id IN (${dupPlaceholders})`)
      .run(primaryId, now, ...duplicateIds);
    transferredAnnotations = Number(annRes.changes) || 0;

    // 4. Union collections onto primaryId
    db.prepare('DELETE FROM document_collections WHERE doc_id = ?').run(primaryId);
    const checkColl = db.prepare('SELECT id FROM collections WHERE id = ?');
    const insColl = db.prepare(
      'INSERT OR IGNORE INTO document_collections (doc_id, collection_id, added_at) VALUES (?, ?, ?)',
    );
    for (const cid of finalCollectionIds) {
      if (checkColl.get(cid)) {
        insColl.run(primaryId, cid, now);
      }
    }

    // 5. Union council links onto primaryId
    const insCouncil = db.prepare(
      'INSERT OR IGNORE INTO council_documents (council_id, doc_id, linked_at) VALUES (?, ?, ?)',
    );
    for (const cid of suggestedMerged.linkedCouncilIds) {
      insCouncil.run(cid, primaryId, now);
    }

    // 6. Remap citation_graph_nodes.in_library_doc_id references
    db.prepare(
      `UPDATE citation_graph_nodes SET in_library_doc_id = ?, updated_at = ? WHERE in_library_doc_id IN (${dupPlaceholders})`,
    ).run(primaryId, now, ...duplicateIds);

    // 7. Delete duplicate documents (and their FTS entries)
    deleteFtsChunksForDocs(db, duplicateIds);
    db.prepare(`DELETE FROM documents WHERE id IN (${dupPlaceholders})`).run(...duplicateIds);

    // 8. Rebuild FTS entries for primaryId so search immediately reflects finalTitle & adopted chunks
    const primaryChunks = db
      .prepare('SELECT id, section_heading, text FROM document_chunks WHERE doc_id = ?')
      .all(primaryId) as Array<{ id: string; section_heading: string; text: string }>;
    deleteFtsChunksForDocs(db, [primaryId]);
    if (primaryChunks.length > 0) {
      const insFts = prepareCached(
        db,
        'INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text) VALUES (?, ?, ?, ?, ?)',
      );
      const insFtsMap = prepareCached(
        db,
        'INSERT OR REPLACE INTO document_chunks_fts_map (fts_rowid, doc_id) VALUES (?, ?)',
      );
      for (const c of primaryChunks) {
        const ftsRes = insFts.run(c.id, primaryId, finalTitle, c.section_heading, c.text);
        insFtsMap.run(Number(ftsRes.lastInsertRowid), primaryId);
      }
    }

    // 9. Check which duplicate files are still referenced by any surviving document
    if (candidateFilesToCheck.size > 0) {
      const fileList = Array.from(candidateFilesToCheck);
      const fpPlaceholders = fileList.map(() => '?').join(',');
      const refRows = db
        .prepare(`SELECT DISTINCT file_path FROM documents WHERE file_path IN (${fpPlaceholders})`)
        .all(...fileList) as Array<{ file_path: string }>;
      for (const r of refRows) stillReferencedFiles.add(r.file_path);
    }
  });

  invalidateVectorCache();
  clearLibraryDuplicateCache();

  // Safely delete unreferenced duplicate binary files on disk
  for (const fp of candidateFilesToCheck) {
    if (stillReferencedFiles.has(fp)) continue;
    const abs = resolveLibraryFilePath(fp);
    if (abs) {
      try {
        fs.unlinkSync(abs);
      } catch {
        void 0;
      }
    }
  }

  const finalRow = db.prepare('SELECT * FROM documents WHERE id = ?').get(primaryId) as DocumentRow | undefined;
  if (!finalRow) {
    throw new Error(`Merged primary document "${primaryId}" could not be reloaded.`);
  }
  const hydratedFinal = hydrateDocumentRows(db, [finalRow])[0]!;

  return {
    document: hydratedFinal,
    removedIds: duplicateIds,
    mergedCount: duplicateIds.length,
    transferredAnnotations,
    adoptedContentFromId: contentDonorRow?.id ?? null,
  };
}

export function deleteLibraryDocument(docId: string): boolean {
  const db = getLibraryDb();
  const row = prepareCached(db, 'SELECT sha256, file_path FROM documents WHERE id = ?').get(docId) as
    | { sha256: string; file_path: string | null }
    | undefined;
  if (!row) return false;

  let remainingSameFile = 0;
  runInTransaction(db, () => {
    deleteFtsChunksForDocs(db, [docId]);
    prepareCached(db, 'DELETE FROM documents WHERE id = ?').run(docId);
    if (row.file_path) {
      const cntRow = prepareCached(
        db,
        'SELECT COUNT(*) AS cnt FROM documents WHERE file_path = ?',
      ).get(row.file_path) as { cnt: number };
      remainingSameFile = Number(cntRow?.cnt) || 0;
    }
  });

  invalidateVectorCache();

  if (row.file_path && remainingSameFile === 0) {
    const abs = resolveLibraryFilePath(row.file_path);
    if (abs) {
      try {
        fs.unlinkSync(abs);
      } catch {
        void 0;
      }
    }
  }
  return true;
}

export function batchDeleteLibraryDocuments(docIds: string[]): number {
  const uniqueIds = Array.from(new Set(docIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  const db = getLibraryDb();
  const candidateFilePaths = new Set<string>();
  const existingIds: string[] = [];
  const BATCH_SIZE = 400;

  for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
    const slice = uniqueIds.slice(i, i + BATCH_SIZE);
    const placeholders = slice.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT id, file_path FROM documents WHERE id IN (${placeholders})`)
      .all(...slice) as Array<{ id: string; file_path: string | null }>;
    for (const r of rows) {
      existingIds.push(r.id);
      if (r.file_path) candidateFilePaths.add(r.file_path);
    }
  }

  if (existingIds.length === 0) return 0;

  const stillReferencedFiles = new Set<string>();
  runInTransaction(db, () => {
    deleteFtsChunksForDocs(db, existingIds);
    for (let i = 0; i < existingIds.length; i += BATCH_SIZE) {
      const slice = existingIds.slice(i, i + BATCH_SIZE);
      const placeholders = slice.map(() => '?').join(',');
      db.prepare(`DELETE FROM documents WHERE id IN (${placeholders})`).run(...slice);
    }
    if (candidateFilePaths.size > 0) {
      const fileList = Array.from(candidateFilePaths);
      for (let i = 0; i < fileList.length; i += BATCH_SIZE) {
        const slice = fileList.slice(i, i + BATCH_SIZE);
        const placeholders = slice.map(() => '?').join(',');
        const refRows = db
          .prepare(`SELECT DISTINCT file_path FROM documents WHERE file_path IN (${placeholders})`)
          .all(...slice) as Array<{ file_path: string }>;
        for (const r of refRows) stillReferencedFiles.add(r.file_path);
      }
    }
  });

  invalidateVectorCache();

  for (const fp of candidateFilePaths) {
    if (stillReferencedFiles.has(fp)) continue;
    const abs = resolveLibraryFilePath(fp);
    if (abs) {
      try {
        fs.unlinkSync(abs);
      } catch {
        void 0;
      }
    }
  }
  return existingIds.length;
}

export function setDocumentCouncilLink(
  docId: string,
  councilId: string,
  linked: boolean,
): LibraryDocumentFull | null {
  const db = getLibraryDb();
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as DocumentRow | undefined;
  if (!row) return null;

  const now = new Date().toISOString();
  runInTransaction(db, () => {
    if (linked) {
      db.prepare('INSERT OR IGNORE INTO council_documents (council_id, doc_id, linked_at) VALUES (?, ?, ?)').run(
        councilId,
        docId,
        now,
      );
    } else {
      db.prepare('DELETE FROM council_documents WHERE council_id = ? AND doc_id = ?').run(councilId, docId);
    }
  });

  const fresh = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as unknown as DocumentRow | undefined;
  return fresh ? hydrateDocumentRows(db, [fresh], councilId)[0] ?? null : null;
}

export function unlinkOrDeleteCouncilDocument(councilId: string, docId: string): boolean {
  const db = getLibraryDb();
  const link = db
    .prepare('SELECT 1 FROM council_documents WHERE council_id = ? AND doc_id = ?')
    .get(councilId, docId);
  if (!link) return false;
  runInTransaction(db, () => {
    db.prepare('DELETE FROM council_documents WHERE council_id = ? AND doc_id = ?').run(councilId, docId);
  });
  return true;
}

export function listLibraryCollections(): LibraryCollection[] {
  const db = getLibraryDb();
  const rows = prepareCached(
    db,
    `SELECT c.id, c.name, c.color, c.parent_id, c.created_at,
            COUNT(dc.doc_id) AS document_count
     FROM collections c
     LEFT JOIN document_collections dc ON dc.collection_id = c.id
     GROUP BY c.id
     ORDER BY c.name COLLATE NOCASE ASC`,
  ).all() as Array<{
    id: string;
    name: string;
    color: string | null;
    parent_id: string | null;
    created_at: string;
    document_count: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color ?? undefined,
    parentId: r.parent_id ?? null,
    createdAt: r.created_at,
    documentCount: Number(r.document_count) || 0,
  }));
}

export function createLibraryCollection(params: {
  name: string;
  color?: string;
  parentId?: string | null;
}): LibraryCollection {
  const name = params.name.trim();
  if (!name) {
    throw new Error('Collection name is required.');
  }
  const db = getLibraryDb();
  const id = `col-${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const parentId =
    params.parentId && db.prepare('SELECT id FROM collections WHERE id = ?').get(params.parentId)
      ? params.parentId
      : null;

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO collections (id, name, color, parent_id, created_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, name.slice(0, 80), params.color?.trim() || null, parentId, now);
  });

  return {
    id,
    name: name.slice(0, 80),
    color: params.color?.trim() || undefined,
    parentId,
    createdAt: now,
    documentCount: 0,
  };
}

export function findOrCreateLibraryCollectionByName(name: string, parentId?: string | null): LibraryCollection {
  const clean = name.trim();
  const db = getLibraryDb();
  const existing = db
    .prepare('SELECT id, name, color, parent_id, created_at FROM collections WHERE LOWER(name) = LOWER(?) LIMIT 1')
    .get(clean) as
    | { id: string; name: string; color: string | null; parent_id: string | null; created_at: string }
    | undefined;
  if (existing) {
    const cnt = db
      .prepare('SELECT COUNT(*) AS cnt FROM document_collections WHERE collection_id = ?')
      .get(existing.id) as { cnt: number };
    return {
      id: existing.id,
      name: existing.name,
      color: existing.color ?? undefined,
      parentId: existing.parent_id ?? null,
      createdAt: existing.created_at,
      documentCount: Number(cnt?.cnt) || 0,
    };
  }
  return createLibraryCollection({ name: clean, parentId });
}

export function updateLibraryCollection(
  id: string,
  patch: { name?: string; color?: string | null; parentId?: string | null },
): LibraryCollection | null {
  const db = getLibraryDb();
  const existing = db
    .prepare('SELECT id, name, color, parent_id, created_at FROM collections WHERE id = ?')
    .get(id) as
    | { id: string; name: string; color: string | null; parent_id: string | null; created_at: string }
    | undefined;
  if (!existing) return null;

  const nextName = patch.name !== undefined && patch.name.trim() ? patch.name.trim().slice(0, 80) : existing.name;
  const nextColor = patch.color !== undefined ? patch.color : existing.color;
  let nextParentId = existing.parent_id;
  if (patch.parentId !== undefined) {
    if (patch.parentId === null || patch.parentId === '') {
      nextParentId = null;
    } else if (patch.parentId !== id) {
      const parentExists = db.prepare('SELECT id FROM collections WHERE id = ?').get(patch.parentId);
      if (parentExists) {
        // Walk ancestors of candidate parent to prevent cycles.
        let cursor: string | null = patch.parentId;
        let createsCycle = false;
        const seen = new Set<string>([id]);
        while (cursor) {
          if (seen.has(cursor)) {
            createsCycle = true;
            break;
          }
          seen.add(cursor);
          const row = db
            .prepare('SELECT parent_id FROM collections WHERE id = ?')
            .get(cursor) as { parent_id: string | null } | undefined;
          cursor = row?.parent_id ?? null;
        }
        if (!createsCycle) {
          nextParentId = patch.parentId;
        }
      }
    }
  }

  runInTransaction(db, () => {
    db.prepare('UPDATE collections SET name = ?, color = ?, parent_id = ? WHERE id = ?').run(
      nextName,
      nextColor,
      nextParentId,
      id,
    );
  });

  const cnt = db
    .prepare('SELECT COUNT(*) AS cnt FROM document_collections WHERE collection_id = ?')
    .get(id) as { cnt: number };

  return {
    id,
    name: nextName,
    color: nextColor ?? undefined,
    parentId: nextParentId ?? null,
    createdAt: existing.created_at,
    documentCount: Number(cnt?.cnt) || 0,
  };
}

export function deleteLibraryCollection(id: string): boolean {
  const db = getLibraryDb();
  const res = runInTransaction(db, () => db.prepare('DELETE FROM collections WHERE id = ?').run(id));
  return Number(res.changes) > 0;
}

export interface MissingEmbeddingChunk {
  chunkId: string;
  docId: string;
  docTitle: string;
  sectionHeading: string;
  text: string;
}

export function findChunksMissingEmbeddings(opts: {
  councilId?: string;
  scopedDocIds?: string[];
  limit?: number;
}): MissingEmbeddingChunk[] {
  const db = getLibraryDb();
  const where: string[] = ['c.embedding_dim = 0', "d.status = 'ready'"];
  const params: Array<string | number> = [];

  if (opts.scopedDocIds && opts.scopedDocIds.length > 0) {
    where.push(`c.doc_id IN (${opts.scopedDocIds.map(() => '?').join(',')})`);
    params.push(...opts.scopedDocIds);
  } else if (opts.councilId) {
    where.push('c.doc_id IN (SELECT doc_id FROM council_documents WHERE council_id = ?)');
    params.push(opts.councilId);
  }

  const limit = Math.max(1, Math.min(200, opts.limit ?? 36));
  params.push(limit);

  const sql = `SELECT c.id AS chunk_id, c.doc_id, d.title AS doc_title, c.section_heading, c.text
       FROM document_chunks c
       CROSS JOIN documents d ON d.id = c.doc_id
       WHERE ${where.join(' AND ')}
       ORDER BY d.created_at DESC, c.chunk_index ASC
       LIMIT ?`;
  const rows = (
    !opts.scopedDocIds?.length ? prepareCached(db, sql) : db.prepare(sql)
  ).all(...params) as Array<{
    chunk_id: string;
    doc_id: string;
    doc_title: string;
    section_heading: string;
    text: string;
  }>;

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    docId: r.doc_id,
    docTitle: r.doc_title,
    sectionHeading: r.section_heading,
    text: r.text,
  }));
}

export function saveChunkEmbeddings(
  updates: Array<{ chunkId: string; docId: string; embedding: number[]; model: string }>,
): void {
  if (updates.length === 0) return;
  const db = getLibraryDb();
  runInTransaction(db, () => {
    const cols = db.prepare('PRAGMA table_info(document_chunks)').all() as Array<{ name: string }>;
    const colSet = new Set(cols.map((c) => c.name));
    const hasI8Cols = colSet.has('embedding_i8_blob') && colSet.has('embedding_i8_scale');
    const updChunk = db.prepare(
      hasI8Cols
        ? `UPDATE document_chunks SET embedding_blob = ?, embedding_dim = ?, embedding_model = ?, embedding_i8_blob = ?, embedding_i8_scale = ? WHERE id = ?`
        : `UPDATE document_chunks SET embedding_blob = ?, embedding_dim = ?, embedding_model = ? WHERE id = ?`,
    );
    const touchedDocs = new Map<string, string>();
    for (const u of updates) {
      const blob = encodeEmbedding(u.embedding);
      if (!blob) continue;
      if (hasI8Cols) {
        const quant = quantizeVectorToInt8(u.embedding);
        updChunk.run(blob, u.embedding.length, u.model, quant.blob, quant.scale, u.chunkId);
      } else {
        updChunk.run(blob, u.embedding.length, u.model, u.chunkId);
      }
      touchedDocs.set(u.docId, u.model);
    }
    const updDoc = db.prepare(`UPDATE documents SET embedding_model = ?, updated_at = ? WHERE id = ?`);
    const now = new Date().toISOString();
    for (const [docId, model] of touchedDocs.entries()) {
      updDoc.run(model, now, docId);
    }
  });
  invalidateVectorCache();
}

function buildFts5Query(rawQuery: string): string {
  const tokens = tokenizeForBm25(rawQuery);
  const fallbackTokens =
    tokens.length > 0
      ? tokens
      : rawQuery
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 2);
  const unique = Array.from(new Set(fallbackTokens)).slice(0, 14);
  if (unique.length === 0) return '';
  return unique.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

export interface HybridSearchLibraryParams {
  query: string;
  queryEmbedding?: number[];
  topK?: number;
  councilId?: string;
  scopedDocIds?: string[];
  collectionId?: string;
  tag?: string;
  minScore?: number;
  rerank?: boolean;
  rerankBlendWeight?: number;
}

export interface HybridSearchLibraryResult {
  hits: LibrarySearchHit[];
  usedVectorSearch: boolean;
  totalIndexedChunks: number;
  reranked?: boolean;
}

export function hybridSearchLibrary(params: HybridSearchLibraryParams): HybridSearchLibraryResult {
  const db = getLibraryDb();
  const query = params.query.trim();
  const topK = Math.max(1, Math.min(30, params.topK ?? 8));
  const minScore = params.minScore ?? 0.04;

  let allowedDocIds: string[] | null = null;
  if (params.scopedDocIds && params.scopedDocIds.length > 0) {
    allowedDocIds = Array.from(new Set(params.scopedDocIds.filter(Boolean)));
  } else if (params.councilId || params.collectionId || params.tag) {
    allowedDocIds = listLibraryDocumentIds({
      councilId: params.councilId,
      collectionId: params.collectionId,
      tag: params.tag,
    });
  }

  if (allowedDocIds && allowedDocIds.length === 0) {
    return { hits: [], usedVectorSearch: false, totalIndexedChunks: 0, reranked: false };
  }

  const countSql = allowedDocIds
    ? `SELECT COUNT(*) AS cnt FROM document_chunks WHERE doc_id IN (${allowedDocIds.map(() => '?').join(',')})`
    : 'SELECT COUNT(*) AS cnt FROM document_chunks';
  const totalRow = (allowedDocIds ? db.prepare(countSql) : prepareCached(db, countSql)).get(
    ...(allowedDocIds ?? []),
  ) as { cnt: number };
  const totalIndexedChunks = Number(totalRow?.cnt) || 0;

  if (!query || totalIndexedChunks === 0) {
    return { hits: [], usedVectorSearch: false, totalIndexedChunks, reranked: false };
  }

  const queryTerms = tokenizeForBm25(query);
  const queryLower = query.toLowerCase();

  const ftsQuery = buildFts5Query(query);
  const ftsScoreMap = new Map<string, number>();
  const ftsOrder: string[] = [];

  if (ftsQuery) {
    try {
      const ftsSql = allowedDocIds
        ? `SELECT chunk_id, bm25(document_chunks_fts, 1.8, 1.3, 1.0) AS score
           FROM document_chunks_fts
           WHERE document_chunks_fts MATCH ? AND doc_id IN (${allowedDocIds.map(() => '?').join(',')})
           ORDER BY score ASC
           LIMIT 80`
        : `SELECT chunk_id, bm25(document_chunks_fts, 1.8, 1.3, 1.0) AS score
           FROM document_chunks_fts
           WHERE document_chunks_fts MATCH ?
           ORDER BY score ASC
           LIMIT 80`;
      const ftsRows = (allowedDocIds ? db.prepare(ftsSql) : prepareCached(db, ftsSql)).all(
        ftsQuery,
        ...(allowedDocIds ?? []),
      ) as Array<{
        chunk_id: string;
        score: number;
      }>;
      let maxPositive = 0;
      const rawPositives: Array<{ id: string; pos: number }> = [];
      for (const r of ftsRows) {
        const pos = Math.max(0.0001, -Number(r.score || 0));
        if (pos > maxPositive) maxPositive = pos;
        rawPositives.push({ id: r.chunk_id, pos });
      }
      for (const item of rawPositives) {
        const norm = maxPositive > 0 ? item.pos / maxPositive : 0;
        ftsScoreMap.set(item.id, norm);
        ftsOrder.push(item.id);
      }
    } catch {
      void 0;
    }
  }

  if (ftsOrder.length === 0) {
    const escapedLike = queryLower.slice(0, 64).replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const likePattern = `%${escapedLike}%`;
    const likeSql = allowedDocIds
      ? `SELECT id FROM document_chunks WHERE LOWER(text) LIKE ? ESCAPE '\\' AND doc_id IN (${allowedDocIds.map(() => '?').join(',')}) LIMIT 40`
      : `SELECT id FROM document_chunks WHERE LOWER(text) LIKE ? ESCAPE '\\' LIMIT 40`;
    const likeRows = (allowedDocIds ? db.prepare(likeSql) : prepareCached(db, likeSql)).all(
      likePattern,
      ...(allowedDocIds ?? []),
    ) as Array<{ id: string }>;
    for (const r of likeRows) {
      ftsScoreMap.set(r.id, 0.55);
      ftsOrder.push(r.id);
    }
  }

  const vecScoreMap = new Map<string, number>();
  let vecCandidates: Array<{ id: string; score: number }> = [];
  let usedVectorSearch = false;

  if (params.queryEmbedding && params.queryEmbedding.length > 0) {
    const mode = isVectorQuantizationEnabled() ? 'int8' : 'float32';
    const bucket = getOrLoadVectorBucket(db, params.queryEmbedding.length, mode);
    const allowedDocSet = allowedDocIds ? new Set(allowedDocIds) : null;
    const vecTopK = Math.min(60, Math.max(topK * 4, 24));
    vecCandidates =
      mode === 'int8'
        ? scanTopKVectorsInt8WithRescore(db, bucket, params.queryEmbedding, allowedDocSet, vecTopK, 0.05, 3)
        : scanTopKVectors(bucket, params.queryEmbedding, allowedDocSet, vecTopK, 0.05);
    for (const item of vecCandidates) {
      vecScoreMap.set(item.id, item.score);
    }
    if (vecCandidates.length > 0) usedVectorSearch = true;
  }

  const candidateIds = new Set<string>([
    ...ftsOrder.slice(0, 60),
    ...vecCandidates.slice(0, 60).map((v) => v.id),
  ]);

  if (candidateIds.size === 0) {
    return { hits: [], usedVectorSearch: false, totalIndexedChunks, reranked: false };
  }

  const ftsRankMap = new Map<string, number>();
  ftsOrder.forEach((id, idx) => ftsRankMap.set(id, idx + 1));

  const vecRankMap = new Map<string, number>();
  vecCandidates.forEach((item, idx) => vecRankMap.set(item.id, idx + 1));

  const idList = Array.from(candidateIds);
  const chunkRows = db
    .prepare(
      `SELECT c.id, c.doc_id, c.page_number, c.section_heading, c.text, c.token_estimate,
              c.is_table_chunk, c.bbox_json,
              d.title AS doc_title, d.filename, d.kind
       FROM document_chunks c
       JOIN documents d ON d.id = c.doc_id
       WHERE c.id IN (${idList.map(() => '?').join(',')})`,
    )
    .all(...idList) as Array<{
    id: string;
    doc_id: string;
    page_number: number;
    section_heading: string;
    text: string;
    token_estimate: number;
    is_table_chunk: number;
    bbox_json: string | null;
    doc_title: string;
    filename: string;
    kind: string;
  }>;

  const K = 45;
  const maxRrf = (usedVectorSearch ? 1 / (K + 1) : 0) + 1 / (K + 1);

  const scored: LibrarySearchHit[] = [];
  for (const row of chunkRows) {
    const lexicalScore = ftsScoreMap.get(row.id) ?? 0;
    const vectorScore = vecScoreMap.get(row.id) ?? 0;
    const ftsRank = ftsRankMap.get(row.id);
    const vecRank = vecRankMap.get(row.id);

    const rrfLex = ftsRank ? 1 / (K + ftsRank) : 0;
    const rrfVec = vecRank ? 1 / (K + vecRank) : 0;
    const rrfCombined = maxRrf > 0 ? (rrfLex + rrfVec) / maxRrf : 0;

    const textLower = row.text.toLowerCase();
    const matchedTerms = Array.from(
      new Set(queryTerms.filter((t) => textLower.includes(t))),
    ).slice(0, 8);
    const phraseBoost = queryLower.length >= 6 && textLower.includes(queryLower) ? 0.14 : 0;
    const tableBoost =
      row.is_table_chunk && /\b(table|metric|cost|rate|percent|%|gw|mw|usd|\$|\d)\b/i.test(query) ? 0.05 : 0;

    const rawHybrid = usedVectorSearch
      ? Math.min(1, 0.45 * vectorScore + 0.35 * lexicalScore + 0.2 * rrfCombined + phraseBoost + tableBoost)
      : Math.min(1, 0.72 * lexicalScore + 0.28 * rrfCombined + phraseBoost + tableBoost);

    if (rawHybrid < minScore) continue;

    const bboxes = safeJsonParse<PdfBbox[] | undefined>(row.bbox_json, undefined);
    const primaryBbox = bboxes && bboxes.length > 0 ? bboxes[0] : undefined;

    scored.push({
      chunkId: row.id,
      docId: row.doc_id,
      docTitle: row.doc_title,
      filename: row.filename,
      kind: (row.kind as VaultDocumentKind) || 'text',
      pageNumber: row.page_number,
      page: row.page_number,
      sectionHeading: row.section_heading,
      text: row.text,
      snippet: buildHighlightedSnippet(row.text, matchedTerms, 300),
      hybridScore: Number(rawHybrid.toFixed(4)),
      score: Number(rawHybrid.toFixed(4)),
      vectorScore: Number(vectorScore.toFixed(4)),
      lexicalScore: Number(lexicalScore.toFixed(4)),
      rrfRank: 0,
      matchedTerms,
      tokenEstimate: row.token_estimate,
      isTableChunk: Boolean(row.is_table_chunk),
      bboxes,
      bbox: primaryBbox,
    });
  }

  scored.sort((a, b) => b.hybridScore - a.hybridScore);

  const shouldRerank = params.rerank !== false && scored.length > 1;
  let finalOrdered = scored;
  if (shouldRerank) {
    const poolSize = Math.min(scored.length, Math.max(topK * 3, 30));
    const pool = scored.slice(0, poolSize);
    const rerankInput: RerankCandidate[] = pool.map((h) => ({
      id: h.chunkId,
      text: h.text,
      title: h.docTitle,
      sectionHeading: h.sectionHeading,
      baseScore: h.hybridScore,
      vectorScore: h.vectorScore,
      lexicalScore: h.lexicalScore,
    }));
    const reranked = rerankLocalSync(query, rerankInput, {
      topK,
      blendWeight: params.rerankBlendWeight ?? 0.45,
    });
    const byId = new Map(pool.map((h) => [h.chunkId, h]));
    const rerankedHits: LibrarySearchHit[] = [];
    for (const item of reranked.items) {
      const hit = byId.get(item.id);
      if (!hit) continue;
      rerankedHits.push({
        ...hit,
        rerankScore: item.rerankScore,
        hybridScore: item.finalScore,
        score: item.finalScore,
      });
    }
    finalOrdered = rerankedHits;
  }

  const top = finalOrdered.slice(0, topK).map((h, idx) => ({ ...h, rrfRank: idx + 1 }));

  return {
    hits: top,
    usedVectorSearch: Boolean(usedVectorSearch && top.some((h) => h.vectorScore > 0)),
    totalIndexedChunks,
    reranked: shouldRerank,
  };
}

export async function hybridSearchLibraryAsync(
  params: HybridSearchLibraryParams & { rerankOptions?: RerankOptions },
): Promise<
  HybridSearchLibraryResult & {
    rerankerProvider: Exclude<RerankerProviderId, 'auto'>;
    rerankerModel: string;
  }
> {
  const topK = Math.max(1, Math.min(30, params.topK ?? 8));
  const shouldRerank = params.rerank !== false;
  const base = hybridSearchLibrary({
    ...params,
    topK: shouldRerank ? Math.min(30, Math.max(topK * 3, 24)) : topK,
    rerank: false,
  });

  if (!shouldRerank || base.hits.length <= 1) {
    return {
      ...base,
      hits: base.hits.slice(0, topK),
      reranked: false,
      rerankerProvider: 'local',
      rerankerModel: 'local-cross-feature-v1',
    };
  }

  const candidates: RerankCandidate[] = base.hits.map((h) => ({
    id: h.chunkId,
    text: h.text,
    title: h.docTitle,
    sectionHeading: h.sectionHeading,
    baseScore: h.hybridScore,
    vectorScore: h.vectorScore,
    lexicalScore: h.lexicalScore,
  }));

  const reranked = await rerankCandidates(params.query.trim(), candidates, {
    ...params.rerankOptions,
    topK,
    blendWeight: params.rerankOptions?.blendWeight ?? params.rerankBlendWeight ?? 0.5,
  });

  const byId = new Map(base.hits.map((h) => [h.chunkId, h]));
  const ordered: LibrarySearchHit[] = [];
  for (const item of reranked.items) {
    const hit = byId.get(item.id);
    if (!hit) continue;
    ordered.push({
      ...hit,
      rerankScore: item.rerankScore,
      hybridScore: item.finalScore,
      score: item.finalScore,
      rrfRank: ordered.length + 1,
    });
  }

  return {
    hits: ordered,
    usedVectorSearch: Boolean(base.usedVectorSearch && ordered.some((h) => h.vectorScore > 0)),
    totalIndexedChunks: base.totalIndexedChunks,
    reranked: true,
    rerankerProvider: reranked.provider,
    rerankerModel: reranked.model,
  };
}

interface AnnotationRow {
  id: string;
  doc_id: string;
  page: number;
  rects_json: string;
  quote: string;
  note: string;
  color: string;
  tags_json: string;
  linked_claim_ids_json: string;
  created_at: string;
  updated_at: string;
}

function hydrateAnnotationRow(row: AnnotationRow): PdfAnnotationRecord {
  return {
    id: row.id,
    docId: row.doc_id,
    page: Number(row.page) || 1,
    rects: safeJsonParse<PdfBbox[]>(row.rects_json, []),
    quote: row.quote || '',
    note: row.note || '',
    color: row.color || 'yellow',
    tags: safeJsonParse<string[]>(row.tags_json, []),
    linkedClaimIds: safeJsonParse<string[]>(row.linked_claim_ids_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sanitizeRects(rects: PdfBbox[] | undefined): PdfBbox[] {
  if (!Array.isArray(rects)) return [];
  const out: PdfBbox[] = [];
  for (const r of rects) {
    if (!r || typeof r !== 'object') continue;
    const x = Number(r.x);
    const y = Number(r.y);
    const w = Number(r.w);
    const h = Number(r.h);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    const item: PdfBbox = {
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      w: Math.min(1, Math.max(0, w)),
      h: Math.min(1, Math.max(0, h)),
    };
    if (typeof r.page === 'number' && Number.isFinite(r.page) && r.page >= 1) {
      item.page = Math.floor(r.page);
    }
    out.push(item);
  }
  return out;
}

function normalizeStringList(items: string[] | undefined, maxLen = 64): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = String(raw ?? '').trim().slice(0, maxLen);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function hasLibraryDocument(docId: string): boolean {
  const db = getLibraryDb();
  const row = prepareCached(db, 'SELECT 1 AS ok FROM documents WHERE id = ? LIMIT 1').get(docId) as
    | { ok: number }
    | undefined;
  return Boolean(row?.ok);
}

export function listDocumentAnnotations(docId: string): PdfAnnotationRecord[] {
  const db = getLibraryDb();
  const rows = prepareCached(
    db,
    `SELECT id, doc_id, page, rects_json, quote, note, color, tags_json, linked_claim_ids_json, created_at, updated_at
     FROM annotations
     WHERE doc_id = ?
     ORDER BY page ASC, created_at ASC`,
  ).all(docId) as unknown as AnnotationRow[];
  return rows.map(hydrateAnnotationRow);
}

export function createDocumentAnnotation(
  docId: string,
  input: CreatePdfAnnotationInput,
): PdfAnnotationRecord {
  const db = getLibraryDb();
  if (!hasLibraryDocument(docId)) {
    throw new Error(`Library document ${docId} not found.`);
  }
  const page = Number.isFinite(input.page) && input.page >= 1 ? Math.floor(input.page) : 1;
  const rects = sanitizeRects(input.rects);
  const quote = typeof input.quote === 'string' ? input.quote.trim() : '';
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  const color = typeof input.color === 'string' && input.color.trim() ? input.color.trim().slice(0, 32) : 'yellow';
  const tags = normalizeTags(input.tags);
  const linkedClaimIds = normalizeStringList(input.linkedClaimIds);
  const id = `ann-${crypto.randomBytes(5).toString('hex')}`;
  const now = new Date().toISOString();

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO annotations (
        id, doc_id, page, rects_json, quote, note, color, tags_json, linked_claim_ids_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      docId,
      page,
      JSON.stringify(rects),
      quote,
      note,
      color,
      JSON.stringify(tags),
      JSON.stringify(linkedClaimIds),
      now,
      now,
    );
  });

  return {
    id,
    docId,
    page,
    rects,
    quote,
    note,
    color,
    tags,
    linkedClaimIds,
    createdAt: now,
    updatedAt: now,
  };
}

export function updateDocumentAnnotation(
  docId: string,
  annotationId: string,
  patch: UpdatePdfAnnotationInput,
): PdfAnnotationRecord | null {
  const db = getLibraryDb();
  const existing = db
    .prepare(
      `SELECT id, doc_id, page, rects_json, quote, note, color, tags_json, linked_claim_ids_json, created_at, updated_at
       FROM annotations
       WHERE id = ? AND doc_id = ?`,
    )
    .get(annotationId, docId) as unknown as AnnotationRow | undefined;
  if (!existing) return null;

  const current = hydrateAnnotationRow(existing);
  const nextPage =
    patch.page !== undefined && Number.isFinite(patch.page) && patch.page >= 1
      ? Math.floor(patch.page)
      : current.page;
  const nextRects = patch.rects !== undefined ? sanitizeRects(patch.rects) : current.rects;
  const nextQuote = patch.quote !== undefined ? patch.quote.trim() : current.quote;
  const nextNote = patch.note !== undefined ? patch.note.trim() : current.note;
  const nextColor =
    patch.color !== undefined && patch.color.trim() ? patch.color.trim().slice(0, 32) : current.color;
  const nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags;
  const nextLinkedClaimIds =
    patch.linkedClaimIds !== undefined ? normalizeStringList(patch.linkedClaimIds) : current.linkedClaimIds;
  const updatedAt = new Date().toISOString();

  runInTransaction(db, () => {
    db.prepare(
      `UPDATE annotations
       SET page = ?, rects_json = ?, quote = ?, note = ?, color = ?, tags_json = ?, linked_claim_ids_json = ?, updated_at = ?
       WHERE id = ? AND doc_id = ?`,
    ).run(
      nextPage,
      JSON.stringify(nextRects),
      nextQuote,
      nextNote,
      nextColor,
      JSON.stringify(nextTags),
      JSON.stringify(nextLinkedClaimIds),
      updatedAt,
      annotationId,
      docId,
    );
  });

  return {
    id: annotationId,
    docId,
    page: nextPage,
    rects: nextRects,
    quote: nextQuote,
    note: nextNote,
    color: nextColor,
    tags: nextTags,
    linkedClaimIds: nextLinkedClaimIds,
    createdAt: current.createdAt,
    updatedAt,
  };
}

export function deleteDocumentAnnotation(docId: string, annotationId: string): boolean {
  const db = getLibraryDb();
  const res = runInTransaction(db, () =>
    db.prepare('DELETE FROM annotations WHERE id = ? AND doc_id = ?').run(annotationId, docId),
  );
  return Number(res.changes) > 0;
}

const ZOTERO_COLOR_HEX: Record<string, string> = {
  yellow: '#ffd400',
  green: '#5fb236',
  blue: '#2ea8e5',
  pink: '#e56eee',
  purple: '#a28ae5',
  orange: '#f19837',
  red: '#ff6666',
};

function toZoteroHexColor(color: string): string {
  const clean = color.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/i.test(clean)) return clean;
  return ZOTERO_COLOR_HEX[clean] ?? '#ffd400';
}

export function exportDocumentAnnotations(
  docId: string,
  format: 'markdown' | 'zotero' | 'json' = 'markdown',
): DocumentAnnotationsExportResult | null {
  const db = getLibraryDb();
  const docRow = db
    .prepare('SELECT id, title, authors_json, year, doi FROM documents WHERE id = ?')
    .get(docId) as
    | { id: string; title: string; authors_json: string; year: number | null; doi: string | null }
    | undefined;
  if (!docRow) return null;

  const annotations = listDocumentAnnotations(docId);
  const safeBase = docRow.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || docId;

  if (format === 'json') {
    const authors = safeJsonParse<string[]>(docRow.authors_json, []);
    const payload = {
      docId: docRow.id,
      docTitle: docRow.title,
      authors,
      year: docRow.year,
      doi: docRow.doi,
      format: 'json' as const,
      annotations,
    };

    return {
      format: 'json',
      docId: docRow.id,
      docTitle: docRow.title,
      filename: `${safeBase}-annotations.json`,
      contentType: 'application/json; charset=utf-8',
      content: JSON.stringify(payload, null, 2),
    };
  }

  if (format === 'zotero') {
    const items: ZoteroAnnotationExportItem[] = annotations.map((ann, idx) => ({
      key: ann.id.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8) || `ANN${idx + 1}`,
      itemType: 'annotation',
      annotationType: ann.rects.length > 0 || ann.quote ? 'highlight' : 'note',
      annotationText: ann.quote,
      annotationComment: ann.note,
      annotationColor: toZoteroHexColor(ann.color),
      annotationPageLabel: String(ann.page),
      annotationSortIndex: `${String(Math.max(0, ann.page - 1)).padStart(5, '0')}|${String(idx).padStart(6, '0')}|00000`,
      annotationPosition: {
        pageIndex: Math.max(0, ann.page - 1),
        rects: ann.rects.map((r) => [r.x, r.y, r.x + r.w, r.y + r.h]),
      },
      tags: ann.tags.map((tag) => ({ tag })),
      dateAdded: ann.createdAt,
      dateModified: ann.updatedAt,
      linkedClaimIds: ann.linkedClaimIds.length > 0 ? ann.linkedClaimIds : undefined,
    }));

    const payload = {
      docId: docRow.id,
      docTitle: docRow.title,
      format: 'zotero' as const,
      items,
    };

    return {
      format: 'zotero',
      docId: docRow.id,
      docTitle: docRow.title,
      filename: `${safeBase}-annotations.zotero.json`,
      contentType: 'application/json; charset=utf-8',
      content: JSON.stringify(payload, null, 2),
      items,
    };
  }

  const authors = safeJsonParse<string[]>(docRow.authors_json, []);
  const lines: string[] = [`# Annotations: ${docRow.title}`, ''];
  if (authors.length > 0) lines.push(`- **Authors:** ${authors.join(', ')}`);
  if (docRow.year) lines.push(`- **Year:** ${docRow.year}`);
  if (docRow.doi) lines.push(`- **DOI:** ${docRow.doi}`);
  lines.push(`- **Total Annotations:** ${annotations.length}`);
  lines.push('');

  for (const ann of annotations) {
    lines.push(`## Page ${ann.page} (${ann.color})`);
    lines.push('');
    if (ann.quote) {
      lines.push(`> ${ann.quote.replace(/\n+/g, '\n> ')}`);
      lines.push('');
    }
    if (ann.note) {
      lines.push(ann.note);
      lines.push('');
    }
    if (ann.tags.length > 0) {
      lines.push(`**Tags:** ${ann.tags.map((t) => `\`#${t}\``).join(' ')}`);
    }
    if (ann.linkedClaimIds.length > 0) {
      lines.push(`**Linked Claims:** ${ann.linkedClaimIds.map((c) => `\`${c}\``).join(', ')}`);
    }
    lines.push(`*Created:* ${ann.createdAt}`);
    lines.push('');
  }

  return {
    format: 'markdown',
    docId: docRow.id,
    docTitle: docRow.title,
    filename: `${safeBase}-annotations.md`,
    contentType: 'text/markdown; charset=utf-8',
    content: lines.join('\n').trim() + '\n',
  };
}

export function saveVaultQueryMessage(councilId: string, message: VaultAskMessage): void {
  const db = getLibraryDb();
  const scope = councilId || '__global__';
  runInTransaction(db, () => {
    prepareCached(
      db,
      `INSERT OR REPLACE INTO vault_queries (id, council_id, payload_json, created_at) VALUES (?, ?, ?, ?)`,
    ).run(message.id, scope, JSON.stringify(message), message.createdAt);

    prepareCached(
      db,
      `DELETE FROM vault_queries
       WHERE council_id = ? AND id NOT IN (
         SELECT id FROM vault_queries WHERE council_id = ? ORDER BY created_at DESC LIMIT 25
       )`,
    ).run(scope, scope);
  });
}

export function listVaultQueryMessages(councilId: string, limit = 15): VaultAskMessage[] {
  const db = getLibraryDb();
  const scope = councilId || '__global__';
  const rows = prepareCached(
    db,
    `SELECT payload_json FROM vault_queries WHERE council_id = ? ORDER BY created_at DESC LIMIT ?`,
  ).all(scope, Math.max(1, Math.min(50, limit))) as Array<{ payload_json: string }>;

  const out: VaultAskMessage[] = [];
  for (const r of rows) {
    const parsed = safeJsonParse<VaultAskMessage | null>(r.payload_json, null);
    if (parsed) out.push(parsed);
  }
  return out;
}

interface LegacyVaultIndex {
  version?: number;
  councilId?: string;
  updatedAt?: string;
  documents?: VaultDocumentStored[];
  recentQueries?: VaultAskMessage[];
}

export function importLegacyVaultRecords(councilId: string, legacy: LegacyVaultIndex): number {
  const db = getLibraryDb();
  let importedCount = 0;

  if (Array.isArray(legacy.documents)) {
    for (const doc of legacy.documents) {
      if (!doc || !doc.id) continue;
      const existing = db.prepare('SELECT id FROM documents WHERE id = ?').get(doc.id);
      if (existing) {
        setDocumentCouncilLink(doc.id, councilId, true);
        continue;
      }
      const textFingerprint = (doc.pages ?? []).map((p) => p.text).join('\n');
      const sha256 = computeSha256(`${doc.filename}:${textFingerprint || doc.id}`);
      upsertLibraryDocument({
        id: doc.id,
        sha256,
        filename: doc.filename,
        filePath: null,
        title: doc.title,
        kind: (doc.kind as LibraryDocumentKind) || 'text',
        mimeType: doc.mimeType || 'text/plain',
        sizeBytes: doc.sizeBytes || 0,
        executiveSummary: doc.executiveSummary || '',
        keyPoints: doc.keyPoints ?? [],
        entities: doc.entities ?? [],
        tags: doc.tags ?? [],
        ocrEngine: doc.ocrEngine || 'legacy-vault',
        embeddingModel: doc.embeddingModel || 'bm25-lexical',
        status: doc.status || 'ready',
        errorMessage: doc.errorMessage ?? null,
        pages: doc.pages ?? [],
        chunks: (doc.chunks ?? []) as LibraryChunkRecord[],
        tables: doc.tables ?? [],
        metrics: doc.metrics ?? [],
        councilId,
        createdAt: doc.uploadedAt || new Date().toISOString(),
      });
      importedCount += 1;
    }

    for (const q of (legacy.recentQueries ?? []).slice(0, 20)) {
      if (q && q.id) {
        saveVaultQueryMessage(councilId, q);
      }
    }
  }

  return importedCount;
}

export function migrateLegacyCouncilVaultIfNeeded(councilId: string): void {
  if (!councilId || councilId === '__global__' || customDbPathForTests) return;
  const cacheKey = `${getLibraryDbPath()}:${councilId}`;
  if (checkedLegacyCouncilKeys.has(cacheKey)) return;

  const db = getLibraryDb();

  const already = prepareCached(
    db,
    'SELECT 1 FROM migrated_legacy_vaults WHERE council_id = ?',
  ).get(councilId);
  if (already) {
    checkedLegacyCouncilKeys.add(cacheKey);
    return;
  }

  let indexPath: string | null = null;
  try {
    const councilDir = getCouncilDir(councilId);
    indexPath = resolveSafeChildPath(councilDir, 'vault', 'index.json');
  } catch {
    checkedLegacyCouncilKeys.add(cacheKey);
    return;
  }

  let legacy: LegacyVaultIndex | null = null;
  if (indexPath && fs.existsSync(indexPath)) {
    try {
      legacy = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as LegacyVaultIndex;
    } catch {
      legacy = null;
    }
  }

  if (legacy) {
    importLegacyVaultRecords(councilId, legacy);
  }

  runInTransaction(db, () => {
    prepareCached(
      db,
      'INSERT OR IGNORE INTO migrated_legacy_vaults (council_id, migrated_at) VALUES (?, ?)',
    ).run(councilId, new Date().toISOString());
  });
  checkedLegacyCouncilKeys.add(cacheKey);
}

export function migrateAllLegacyVaultsOnStartup(): void {
  if (customDbPathForTests) return;
  const root = path.resolve(process.cwd(), '.council-workspaces');
  if (migratedLegacyStartupRoots.has(root)) return;
  migratedLegacyStartupRoots.add(root);
  if (!fs.existsSync(root)) return;
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'library') continue;
      const vaultFile = path.join(root, entry.name, 'vault', 'index.json');
      if (fs.existsSync(vaultFile)) {
        migrateLegacyCouncilVaultIfNeeded(entry.name);
      }
    }
  } catch {
    return;
  }
}

export function toVaultDocumentSummary(doc: LibraryDocumentFull, councilId: string): VaultDocumentSummary {
  return {
    id: doc.id,
    councilId,
    filename: doc.filename,
    title: doc.title,
    kind: (doc.kind as VaultDocumentKind) || 'text',
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    uploadedAt: doc.createdAt,
    status: doc.status,
    ocrEngine: doc.ocrEngine,
    embeddingModel: doc.embeddingModel,
    pageCount: doc.pageCount,
    wordCount: doc.wordCount,
    chunkCount: doc.chunkCount,
    embeddedChunkCount: doc.embeddedChunkCount,
    tableCount: doc.tableCount,
    metricCount: doc.metricCount,
    executiveSummary: doc.executiveSummary,
    keyPoints: doc.keyPoints,
    entities: doc.entities,
    tags: doc.tags,
    errorMessage: doc.errorMessage,
  };
}

export function toVaultDocumentDetail(
  doc: LibraryDocumentDetailFull,
  councilId: string,
): VaultDocumentDetail {
  return {
    ...toVaultDocumentSummary(doc, councilId),
    pages: doc.pages,
    tables: doc.tables,
    metrics: doc.metrics,
    chunks: doc.chunks,
  };
}
