import fs from 'node:fs';
import path from 'node:path';
import { renameWithRetrySync } from '../fsAtomic';
import {
  getWorkspacesRoot,
  resolveSafeChildPath,
} from '../workspaceStore';

export interface TwoTierCacheOptions {
  namespace: string;
  maxEntries?: number;
  maxBytes?: number;
  defaultTtlMs?: number;
  defaultSwrMs?: number;
  negativeTtlMs?: number;
  persistToDisk?: boolean;
  diskDir?: string;
  maxDiskEntries?: number;
  maxDiskBytes?: number;
  flushDebounceMs?: number;
  registerGlobally?: boolean;
  nowFn?: () => number;
}

export interface CacheEntryRecord<T> {
  key: string;
  value: T;
  createdAt: number;
  expiresAt: number;
  staleUntil: number;
  isNegative: boolean;
  bytes: number;
}

export interface CacheSetOptions {
  ttlMs?: number;
  swrMs?: number;
  isNegative?: boolean;
  negativeTtlMs?: number;
}

export interface CacheLookupResult<T> {
  hit: boolean;
  value?: T;
  tier?: 'L1' | 'L2';
  stale: boolean;
  isNegative: boolean;
  entry?: CacheEntryRecord<T>;
}

export interface SingleflightOptions<T> {
  signal?: AbortSignal;
  bypassCache?: boolean;
  ttlMs?: number;
  swrMs?: number;
  negativeTtlMs?: number;
  shouldCache?: (value: T) => boolean;
  isNegativeValue?: (value: T) => boolean;
}

export interface SingleflightResult<T> {
  value: T;
  source: 'L1' | 'L2' | 'coalesced' | 'upstream' | 'stale';
  isNegative: boolean;
}

export interface UnifiedCacheNamespaceStats {
  namespace: string;
  hits: number;
  l1Hits: number;
  l2Hits: number;
  misses: number;
  coalesced: number;
  staleServed: number;
  evictions: number;
  negativeHits: number;
  entries: number;
  diskEntries: number;
  inFlight: number;
  bytesUsed: number;
  diskBytes: number;
  hitRate: number;
}

export interface UnifiedCacheLike {
  readonly namespace: string;
  getStats: () => UnifiedCacheNamespaceStats;
  clear: () => void;
}

interface SingleflightWaiter<T> {
  resolve: (res: SingleflightResult<T>) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  isLeader: boolean;
  settled: boolean;
}

interface InFlightSlot<T> {
  upstreamController: AbortController;
  waiters: Set<SingleflightWaiter<T>>;
  backgroundOnly: boolean;
}

function createCacheAbortError(message = 'Cache request aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function sanitizeCacheNamespace(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!clean) {
    throw new Error(`Invalid cache namespace: "${raw}"`);
  }
  return clean;
}

interface DiskIndexEntry {
  /** Byte offset of the JSON record line in the NDJSON file, or -1 if only buffered in pendingDiskOps. */
  offset: number;
  /** Exact UTF-8 byte length of the JSON line (excluding trailing '\n'), or 0 when offset === -1. */
  length: number;
  /** Exact on-disk byte length of this record line including line ending. */
  recordBytes: number;
  createdAt: number;
  expiresAt: number;
  staleUntil: number;
  isNegative: boolean;
  bytes: number;
  /** True if this key currently has at least one committed record in the on-disk NDJSON file. */
  onDisk: boolean;
}

type PendingDiskOp =
  | {
      kind: 'set';
      line: string;
      recordBytes: number;
    }
  | {
      kind: 'del';
      recordBytes: number;
    };

const DEFAULT_FLUSH_DEBOUNCE_MS = 2_000;
const DISK_SCAN_CHUNK_BYTES = 256 * 1024;
const COMPACT_DEAD_BYTES_MIN = 256 * 1024;
const COMPACT_DEAD_BYTES_HARD = 4 * 1024 * 1024;
const COMPACT_DEAD_RATIO = 0.4;

let compactTmpSeq = 0;

interface ExitFlushableCache {
  flushForProcessExitSync: () => void;
}

const activePersistentCaches = new Set<WeakRef<ExitFlushableCache>>();
let exitHooksRegistered = false;

function flushAllPersistentCachesOnExit(): void {
  for (const ref of Array.from(activePersistentCaches)) {
    const cache = ref.deref();
    if (!cache) {
      activePersistentCaches.delete(ref);
      continue;
    }
    try {
      cache.flushForProcessExitSync();
    } catch {
      // Best-effort flush on process termination.
    }
  }
}

function registerPersistentCacheExitHooks(cache: ExitFlushableCache): void {
  // Prune dead WeakRefs opportunistically so long-lived processes / test suites never accumulate stale refs.
  if (activePersistentCaches.size > 32) {
    for (const ref of Array.from(activePersistentCaches)) {
      if (!ref.deref()) activePersistentCaches.delete(ref);
    }
  }
  activePersistentCaches.add(new WeakRef(cache));

  if (exitHooksRegistered) return;
  exitHooksRegistered = true;

  process.on('beforeExit', flushAllPersistentCachesOnExit);
  process.on('exit', flushAllPersistentCachesOnExit);

  const makeSignalHandler = (signal: 'SIGINT' | 'SIGTERM', exitCode: number) => {
    const handler = () => {
      flushAllPersistentCachesOnExit();
      // Only terminate if no application-level shutdown handler is registered for this signal.
      if (process.listenerCount(signal) <= 1) {
        process.removeListener(signal, handler);
        process.exit(exitCode);
      }
    };
    return handler;
  };

  process.prependListener('SIGINT', makeSignalHandler('SIGINT', 130));
  process.prependListener('SIGTERM', makeSignalHandler('SIGTERM', 143));
}

function writeAllSync(fd: number, buf: Buffer): void {
  let offset = 0;
  while (offset < buf.byteLength) {
    const written = fs.writeSync(fd, buf, offset, buf.byteLength - offset);
    if (written <= 0) {
      throw new Error('Short write to cache NDJSON file');
    }
    offset += written;
  }
}

function serializeValueForCache(
  key: string,
  value: unknown,
): { bytes: number; serializedValue: string | null } {
  const keyBytes = Buffer.byteLength(key, 'utf8');
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      return { bytes: keyBytes + 4 + 64, serializedValue: null };
    }
    return {
      bytes: keyBytes + Buffer.byteLength(serialized, 'utf8') + 64,
      serializedValue: serialized,
    };
  } catch {
    return { bytes: keyBytes + 256, serializedValue: null };
  }
}

function estimateSerializedBytes(key: string, value: unknown): number {
  return serializeValueForCache(key, value).bytes;
}

export class UnifiedCacheRegistry {
  private readonly caches = new Map<string, UnifiedCacheLike>();

  register(cache: UnifiedCacheLike): void {
    this.caches.set(cache.namespace, cache);
  }

  unregister(namespace: string): void {
    this.caches.delete(namespace);
  }

  has(namespace: string): boolean {
    return this.caches.has(namespace);
  }

  listNamespaces(): string[] {
    return Array.from(this.caches.keys()).sort();
  }

  getStats(namespace?: string): UnifiedCacheNamespaceStats[] {
    if (namespace) {
      const target = this.caches.get(namespace);
      return target ? [target.getStats()] : [];
    }
    return this.listNamespaces()
      .map((ns) => this.caches.get(ns)?.getStats())
      .filter((s): s is UnifiedCacheNamespaceStats => Boolean(s));
  }

  clear(namespace?: string): string[] {
    if (namespace) {
      const target = this.caches.get(namespace);
      if (!target) return [];
      target.clear();
      return [namespace];
    }
    const cleared: string[] = [];
    for (const [ns, cache] of this.caches.entries()) {
      cache.clear();
      cleared.push(ns);
    }
    return cleared;
  }
}

export const unifiedCacheRegistry = new UnifiedCacheRegistry();

/**
 * Unified Two-Tier (L1 in-memory LRU + L2 disk-indexed append-only NDJSON) cache with:
 * - Bounded entry count and byte-size budget (evicted L1 values are NOT pinned in RAM)
 * - Compact in-memory L2 byte-offset index with O(1) incremental appends & debounced compaction
 * - Per-entry TTL, Stale-While-Revalidate (SWR), and negative-entry caching
 * - Abort-aware singleflight request coalescing (cancelling 1 waiter never cancels others;
 *   cancelling ALL waiters immediately aborts the shared upstream AbortController)
 */
export class TwoTierCache<T> implements UnifiedCacheLike {
  readonly namespace: string;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly defaultTtlMs: number;
  private readonly defaultSwrMs: number;
  private readonly negativeTtlMs: number;
  private readonly persistToDisk: boolean;
  private readonly explicitDiskDir: string | null;
  private readonly explicitDiskDirExistedAtInit: boolean;
  private readonly maxDiskEntries: number;
  private readonly maxDiskBytes: number;
  private readonly flushDebounceMs: number;
  private readonly pendingFlushThresholdBytes: number;
  private readonly nowFn: () => number;

  private readonly l1 = new Map<string, CacheEntryRecord<T>>();
  private readonly l2Index = new Map<string, DiskIndexEntry>();
  private readonly pendingDiskOps = new Map<string, PendingDiskOp>();
  private readonly inFlight = new Map<string, InFlightSlot<T>>();

  private l1BytesUsed = 0;
  private l2LiveBytes = 0;
  private l2FileSize = 0;
  private l2DeadBytes = 0;
  private pendingDiskBytes = 0;
  private fileEndsWithNewline = true;
  private dirEnsured = false;
  private diskHydrated = false;
  private generation = 0;
  private keyGenerations = new Map<string, number>();
  private activeFetchCounts = new Map<string, number>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private compactTimer: ReturnType<typeof setTimeout> | null = null;

  private hits = 0;
  private l1Hits = 0;
  private l2Hits = 0;
  private misses = 0;
  private coalesced = 0;
  private staleServed = 0;
  private evictions = 0;
  private negativeHits = 0;

  constructor(options: TwoTierCacheOptions) {
    this.namespace = sanitizeCacheNamespace(options.namespace);
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 500));
    this.maxBytes = Math.max(256, Math.floor(options.maxBytes ?? 32 * 1024 * 1024));
    this.defaultTtlMs = Math.max(1, Math.floor(options.defaultTtlMs ?? 6 * 60 * 60_000));
    this.defaultSwrMs = Math.max(0, Math.floor(options.defaultSwrMs ?? 0));
    this.negativeTtlMs = Math.max(1, Math.floor(options.negativeTtlMs ?? 60 * 60_000));
    this.persistToDisk = options.persistToDisk ?? true;
    this.explicitDiskDir = options.diskDir ? path.resolve(options.diskDir) : null;
    this.explicitDiskDirExistedAtInit = this.explicitDiskDir ? fs.existsSync(this.explicitDiskDir) : false;
    this.maxDiskEntries = Math.max(this.maxEntries, Math.floor(options.maxDiskEntries ?? this.maxEntries * 4));
    this.maxDiskBytes = Math.max(this.maxBytes, Math.floor(options.maxDiskBytes ?? Math.max(this.maxBytes * 4, 64 * 1024 * 1024)));
    this.flushDebounceMs = Math.max(
      0,
      Math.floor(options.flushDebounceMs ?? DEFAULT_FLUSH_DEBOUNCE_MS),
    );
    this.pendingFlushThresholdBytes = Math.min(
      Math.max(256 * 1024, Math.floor(this.maxBytes * 0.5)),
      2 * 1024 * 1024,
    );
    this.nowFn = options.nowFn ?? (() => Date.now());

    if (options.registerGlobally !== false) {
      unifiedCacheRegistry.register(this);
    }
    if (this.persistToDisk) {
      registerPersistentCacheExitHooks(this);
    }
  }

  getDiskFilePath(): string {
    const baseDir = this.explicitDiskDir ?? path.join(getWorkspacesRoot(), '.cache');
    return resolveSafeChildPath(baseDir, `${this.namespace}.ndjson`);
  }

  private removePendingOp(key: string): void {
    const existing = this.pendingDiskOps.get(key);
    if (!existing) return;
    this.pendingDiskBytes = Math.max(0, this.pendingDiskBytes - existing.recordBytes);
    this.pendingDiskOps.delete(key);
  }

  private queuePendingOp(key: string, op: PendingDiskOp): void {
    this.removePendingOp(key);
    this.pendingDiskOps.set(key, op);
    this.pendingDiskBytes += op.recordBytes;
  }

  private queueTombstone(key: string): void {
    const recordBytes = Buffer.byteLength(`{"op":"del","key":${JSON.stringify(key)}}\n`, 'utf8');
    this.queuePendingOp(key, { kind: 'del', recordBytes });
  }

  private ensureDiskLoaded(): void {
    if (!this.persistToDisk || this.diskHydrated) return;
    this.diskHydrated = true;
    const filePath = this.getDiskFilePath();
    if (!fs.existsSync(filePath)) {
      this.l2FileSize = 0;
      this.l2LiveBytes = 0;
      this.l2DeadBytes = 0;
      this.fileEndsWithNewline = true;
      return;
    }

    const now = this.nowFn();
    let corruptedLines = 0;
    let fd: number | null = null;

    const processLine = (lineBuf: Buffer, lineOffset: number, contentLen: number, recordBytes: number) => {
      const trimmed = lineBuf.toString('utf8').trim();
      if (!trimmed) {
        this.l2DeadBytes += recordBytes;
        return;
      }
      try {
        const parsed = JSON.parse(trimmed) as Partial<CacheEntryRecord<T>> & { op?: string };
        if (
          parsed &&
          typeof parsed === 'object' &&
          parsed.op === 'del' &&
          typeof parsed.key === 'string' &&
          parsed.key
        ) {
          const prev = this.l2Index.get(parsed.key);
          if (prev) {
            this.l2LiveBytes = Math.max(0, this.l2LiveBytes - prev.bytes);
            this.l2DeadBytes += prev.recordBytes;
            this.l2Index.delete(parsed.key);
          }
          this.l2DeadBytes += recordBytes;
          return;
        }

        if (
          !parsed ||
          typeof parsed !== 'object' ||
          typeof parsed.key !== 'string' ||
          !parsed.key ||
          typeof parsed.expiresAt !== 'number' ||
          !Number.isFinite(parsed.expiresAt) ||
          !('value' in parsed)
        ) {
          corruptedLines += 1;
          this.l2DeadBytes += recordBytes;
          return;
        }

        const staleUntil =
          typeof parsed.staleUntil === 'number' && Number.isFinite(parsed.staleUntil)
            ? Math.max(parsed.expiresAt, parsed.staleUntil)
            : parsed.expiresAt;

        const prev = this.l2Index.get(parsed.key);
        if (prev) {
          this.l2LiveBytes = Math.max(0, this.l2LiveBytes - prev.bytes);
          this.l2DeadBytes += prev.recordBytes;
          this.l2Index.delete(parsed.key);
        }

        if (now >= staleUntil) {
          this.l2DeadBytes += recordBytes;
          return;
        }

        const bytes =
          typeof parsed.bytes === 'number' && Number.isFinite(parsed.bytes) && parsed.bytes > 0
            ? parsed.bytes
            : estimateSerializedBytes(parsed.key, parsed.value);

        this.l2Index.set(parsed.key, {
          offset: lineOffset,
          length: contentLen,
          recordBytes,
          createdAt:
            typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt)
              ? parsed.createdAt
              : now,
          expiresAt: parsed.expiresAt,
          staleUntil,
          isNegative: Boolean(parsed.isNegative),
          bytes,
          onDisk: true,
        });
        this.l2LiveBytes += bytes;
      } catch {
        corruptedLines += 1;
        this.l2DeadBytes += recordBytes;
      }
    };

    try {
      fd = fs.openSync(filePath, 'r');
      const fileSize = fs.fstatSync(fd).size;
      this.l2FileSize = fileSize;
      this.l2LiveBytes = 0;
      this.l2DeadBytes = 0;

      if (fileSize === 0) {
        this.fileEndsWithNewline = true;
        return;
      }

      const chunkBuf = Buffer.allocUnsafe(Math.min(DISK_SCAN_CHUNK_BYTES, fileSize));
      const carryParts: Buffer[] = [];
      let readPos = 0;
      let lineStartOffset = 0;
      let lastByte = 0x0a;

      while (readPos < fileSize) {
        const toRead = Math.min(chunkBuf.byteLength, fileSize - readPos);
        const bytesRead = fs.readSync(fd, chunkBuf, 0, toRead, readPos);
        if (bytesRead <= 0) break;
        lastByte = chunkBuf[bytesRead - 1];

        let pos = 0;
        while (pos < bytesRead) {
          const nlIdx = chunkBuf.indexOf(0x0a, pos);
          if (nlIdx === -1 || nlIdx >= bytesRead) {
            carryParts.push(Buffer.from(chunkBuf.subarray(pos, bytesRead)));
            break;
          }
          const nextLineStart = readPos + nlIdx + 1;
          let slice: Buffer;
          if (carryParts.length === 0) {
            slice = chunkBuf.subarray(pos, nlIdx);
          } else {
            carryParts.push(chunkBuf.subarray(pos, nlIdx));
            slice = Buffer.concat(carryParts);
            carryParts.length = 0;
          }
          let contentLen = slice.byteLength;
          if (contentLen > 0 && slice[contentLen - 1] === 0x0d) {
            contentLen -= 1;
          }
          const recordBytes = nextLineStart - lineStartOffset;
          processLine(slice.subarray(0, contentLen), lineStartOffset, contentLen, recordBytes);
          lineStartOffset = nextLineStart;
          pos = nlIdx + 1;
        }
        readPos += bytesRead;
      }

      if (carryParts.length > 0) {
        const tail = carryParts.length === 1 ? carryParts[0] : Buffer.concat(carryParts);
        let contentLen = tail.byteLength;
        if (contentLen > 0 && tail[contentLen - 1] === 0x0d) {
          contentLen -= 1;
        }
        const recordBytes = fileSize - lineStartOffset;
        processLine(tail.subarray(0, contentLen), lineStartOffset, contentLen, recordBytes);
      }

      this.fileEndsWithNewline = lastByte === 0x0a;

      fs.closeSync(fd);
      fd = null;

      const trimmed = this.trimL2ToLimit(false);
      if (corruptedLines > 0 || trimmed || !this.fileEndsWithNewline || this.shouldCompactDisk()) {
        this.compactDiskSync();
      }
    } catch {
      this.l2Index.clear();
      this.l2LiveBytes = 0;
      this.l2FileSize = 0;
      this.l2DeadBytes = 0;
      this.fileEndsWithNewline = true;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  }

  private trimL2ToLimit(emitTombstones = true): boolean {
    let trimmed = false;
    while (
      this.l2Index.size > this.maxDiskEntries ||
      (this.l2LiveBytes > this.maxDiskBytes && this.l2Index.size > 1)
    ) {
      const oldestKey = this.l2Index.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.l2Index.get(oldestKey);
      this.l2Index.delete(oldestKey);
      if (oldest) {
        this.l2LiveBytes = Math.max(0, this.l2LiveBytes - oldest.bytes);
        if (oldest.offset >= 0) {
          this.l2DeadBytes += oldest.recordBytes;
        }
        this.removePendingOp(oldestKey);
        if (emitTombstones && oldest.onDisk) {
          this.queueTombstone(oldestKey);
        }
      }
      trimmed = true;
    }
    return trimmed;
  }

  private shouldCompactDisk(): boolean {
    if (!this.persistToDisk || !this.diskHydrated) return false;
    if (this.l2FileSize === 0) return false;
    if (this.l2Index.size === 0 && this.l2FileSize > 0) return true;
    if (this.l2DeadBytes >= COMPACT_DEAD_BYTES_HARD) return true;
    if (
      this.l2DeadBytes >= COMPACT_DEAD_BYTES_MIN &&
      this.l2DeadBytes >= this.l2FileSize * COMPACT_DEAD_RATIO
    ) {
      return true;
    }
    if (this.l2FileSize > Math.floor(this.maxDiskBytes * 1.5)) return true;
    return false;
  }

  private readEntryFromDisk(key: string, meta: DiskIndexEntry): CacheEntryRecord<T> | null {
    if (meta.offset < 0) {
      const pending = this.pendingDiskOps.get(key);
      if (!pending || pending.kind !== 'set') return null;
      try {
        const parsed = JSON.parse(pending.line) as CacheEntryRecord<T>;
        if (!parsed || typeof parsed !== 'object' || parsed.key !== key || !('value' in parsed)) {
          return null;
        }
        return parsed;
      } catch {
        return null;
      }
    }

    if (meta.length <= 0) return null;
    const filePath = this.getDiskFilePath();
    let fd: number | null = null;
    try {
      fd = fs.openSync(filePath, 'r');
      const buf = Buffer.allocUnsafe(meta.length);
      let totalRead = 0;
      while (totalRead < meta.length) {
        const n = fs.readSync(fd, buf, totalRead, meta.length - totalRead, meta.offset + totalRead);
        if (n <= 0) break;
        totalRead += n;
      }
      if (totalRead !== meta.length) return null;
      const parsed = JSON.parse(buf.toString('utf8')) as CacheEntryRecord<T>;
      if (!parsed || typeof parsed !== 'object' || parsed.key !== key || !('value' in parsed)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  }

  private flushPendingAppendSync(): void {
    if (!this.persistToDisk) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pendingDiskOps.size === 0) return;

    const filePath = this.getDiskFilePath();
    const ops = Array.from(this.pendingDiskOps.entries());
    const parts: Buffer[] = [];
    const setRelOffsets: Array<{ key: string; relOffset: number; length: number; recordBytes: number }> = [];
    let chunkBytes = 0;
    let tombstoneBytes = 0;

    if (!this.fileEndsWithNewline && this.l2FileSize > 0) {
      parts.push(Buffer.from('\n', 'utf8'));
      chunkBytes += 1;
      tombstoneBytes += 1;
    }

    for (const [key, op] of ops) {
      if (op.kind === 'set') {
        const lineBuf = Buffer.from(`${op.line}\n`, 'utf8');
        const lineLen = lineBuf.byteLength - 1;
        setRelOffsets.push({
          key,
          relOffset: chunkBytes,
          length: lineLen,
          recordBytes: lineBuf.byteLength,
        });
        parts.push(lineBuf);
        chunkBytes += lineBuf.byteLength;
      } else {
        const delBuf = Buffer.from(`{"op":"del","key":${JSON.stringify(key)}}\n`, 'utf8');
        parts.push(delBuf);
        chunkBytes += delBuf.byteLength;
        tombstoneBytes += delBuf.byteLength;
      }
    }

    if (parts.length === 0) {
      this.pendingDiskOps.clear();
      this.pendingDiskBytes = 0;
      return;
    }

    let fd: number | null = null;
    try {
      if (!this.dirEnsured) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        this.dirEnsured = true;
      }
      const payload = parts.length === 1 ? parts[0] : Buffer.concat(parts, chunkBytes);
      fd = fs.openSync(filePath, 'a');
      const baseOffset = fs.fstatSync(fd).size;
      writeAllSync(fd, payload);
      fs.closeSync(fd);
      fd = null;

      for (const item of setRelOffsets) {
        const meta = this.l2Index.get(item.key);
        if (meta && meta.offset < 0) {
          meta.offset = baseOffset + item.relOffset;
          meta.length = item.length;
          meta.recordBytes = item.recordBytes;
          meta.onDisk = true;
        }
      }

      this.pendingDiskOps.clear();
      this.pendingDiskBytes = 0;
      this.l2FileSize = baseOffset + payload.byteLength;
      this.l2DeadBytes += tombstoneBytes;
      this.fileEndsWithNewline = true;
    } catch {
      // Disk persistence is best-effort; L1 remains fully operational.
      this.dirEnsured = false;
      if (this.pendingDiskBytes > this.pendingFlushThresholdBytes * 2) {
        // Preserve 'del' tombstones so deleted entries cannot resurrect from disk on restart.
        let retainedBytes = 0;
        for (const [key, op] of this.pendingDiskOps.entries()) {
          if (op.kind === 'set') {
            this.pendingDiskOps.delete(key);
          } else {
            retainedBytes += Buffer.byteLength(`{"op":"del","key":${JSON.stringify(key)}}\n`, 'utf8');
          }
        }
        this.pendingDiskBytes = retainedBytes;
      }
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }

    if (this.shouldCompactDisk()) {
      this.scheduleCompaction();
    }
  }

  /**
   * Rewrites the L2 NDJSON file atomically with only live entries by copying raw byte slices
   * directly from the existing file (O(1) peak heap, zero JSON parse/stringify overhead).
   */
  compactDiskSync(): boolean {
    if (!this.persistToDisk || !this.diskHydrated) return false;
    if (this.compactTimer) {
      clearTimeout(this.compactTimer);
      this.compactTimer = null;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const filePath = this.getDiskFilePath();
    const now = this.nowFn();
    const surviving: Array<{ key: string; meta: DiskIndexEntry; pendingLine?: string }> = [];

    for (const [key, meta] of Array.from(this.l2Index.entries())) {
      if (now >= meta.staleUntil) {
        this.l2Index.delete(key);
        this.l2LiveBytes = Math.max(0, this.l2LiveBytes - meta.bytes);
        this.removePendingOp(key);
        continue;
      }
      if (meta.offset < 0) {
        const pending = this.pendingDiskOps.get(key);
        if (pending && pending.kind === 'set') {
          surviving.push({ key, meta, pendingLine: pending.line });
        } else {
          this.l2Index.delete(key);
          this.l2LiveBytes = Math.max(0, this.l2LiveBytes - meta.bytes);
        }
      } else {
        surviving.push({ key, meta });
      }
    }

    let oldFd: number | null = null;
    let tmpFd: number | null = null;
    let tmpPath: string | null = null;
    const updatedOffsets = new Map<string, { offset: number; length: number; recordBytes: number }>();

    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const needsOldFile = surviving.some((item) => item.pendingLine === undefined);
      if (needsOldFile && fs.existsSync(filePath)) {
        oldFd = fs.openSync(filePath, 'r');
      }

      compactTmpSeq = (compactTmpSeq + 1) % 1_000_000;
      tmpPath = `${filePath}.${process.pid}.${Date.now()}.${compactTmpSeq}.compact.tmp`;
      tmpFd = fs.openSync(tmpPath, 'w');

      let writeOffset = 0;
      let readScratch = Buffer.allocUnsafe(64 * 1024);
      const nlBuf = Buffer.from('\n', 'utf8');

      for (const item of surviving) {
        if (item.pendingLine !== undefined) {
          const lineBuf = Buffer.from(item.pendingLine, 'utf8');
          writeAllSync(tmpFd, lineBuf);
          writeAllSync(tmpFd, nlBuf);
          updatedOffsets.set(item.key, {
            offset: writeOffset,
            length: lineBuf.byteLength,
            recordBytes: lineBuf.byteLength + 1,
          });
          writeOffset += lineBuf.byteLength + 1;
        } else if (oldFd !== null && item.meta.length > 0) {
          if (readScratch.byteLength < item.meta.length) {
            readScratch = Buffer.allocUnsafe(item.meta.length);
          }
          let totalRead = 0;
          while (totalRead < item.meta.length) {
            const n = fs.readSync(
              oldFd,
              readScratch,
              totalRead,
              item.meta.length - totalRead,
              item.meta.offset + totalRead,
            );
            if (n <= 0) break;
            totalRead += n;
          }
          if (totalRead !== item.meta.length) {
            this.l2Index.delete(item.key);
            this.l2LiveBytes = Math.max(0, this.l2LiveBytes - item.meta.bytes);
            continue;
          }
          writeAllSync(tmpFd, readScratch.subarray(0, item.meta.length));
          writeAllSync(tmpFd, nlBuf);
          updatedOffsets.set(item.key, {
            offset: writeOffset,
            length: item.meta.length,
            recordBytes: item.meta.length + 1,
          });
          writeOffset += item.meta.length + 1;
        } else {
          // Source file was externally removed or slice metadata is invalid; drop dangling index entry cleanly.
          this.l2Index.delete(item.key);
          this.l2LiveBytes = Math.max(0, this.l2LiveBytes - item.meta.bytes);
        }
      }

      fs.closeSync(tmpFd);
      tmpFd = null;
      if (oldFd !== null) {
        fs.closeSync(oldFd);
        oldFd = null;
      }

      renameWithRetrySync(tmpPath, filePath);
      tmpPath = null;

      for (const [key, loc] of updatedOffsets.entries()) {
        const meta = this.l2Index.get(key);
        if (meta) {
          meta.offset = loc.offset;
          meta.length = loc.length;
          meta.recordBytes = loc.recordBytes;
          meta.onDisk = true;
        }
      }
      this.pendingDiskOps.clear();
      this.pendingDiskBytes = 0;
      this.l2FileSize = writeOffset;
      this.l2DeadBytes = 0;
      this.fileEndsWithNewline = true;
      return true;
    } catch {
      return false;
    } finally {
      if (tmpFd !== null) {
        try {
          fs.closeSync(tmpFd);
        } catch {
          // ignore
        }
      }
      if (oldFd !== null) {
        try {
          fs.closeSync(oldFd);
        } catch {
          // ignore
        }
      }
      if (tmpPath !== null) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    }
  }

  flushToDiskSync(): void {
    if (!this.persistToDisk) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.compactTimer) {
      clearTimeout(this.compactTimer);
      this.compactTimer = null;
    }
    if (!this.diskHydrated && this.pendingDiskOps.size === 0) {
      return;
    }
    this.flushPendingAppendSync();
    if (this.shouldCompactDisk()) {
      this.compactDiskSync();
    }
  }

  /** Internal exit hook: flushes buffered disk ops without recreating already-removed temp dirs. */
  flushForProcessExitSync(): void {
    if (!this.persistToDisk || this.pendingDiskOps.size === 0) return;
    const dir = path.dirname(this.getDiskFilePath());
    if (
      ((this.dirEnsured || this.explicitDiskDirExistedAtInit) && !fs.existsSync(dir)) ||
      (this.explicitDiskDir &&
        !fs.existsSync(this.explicitDiskDir) &&
        !fs.existsSync(path.dirname(this.explicitDiskDir)))
    ) {
      this.pendingDiskOps.clear();
      this.pendingDiskBytes = 0;
      return;
    }
    this.flushPendingAppendSync();
  }

  private scheduleCompaction(): void {
    if (!this.persistToDisk || this.compactTimer) return;
    const delayMs = Math.max(this.flushDebounceMs, 500);
    this.compactTimer = setTimeout(() => {
      this.compactTimer = null;
      if (this.shouldCompactDisk()) {
        this.compactDiskSync();
      }
    }, delayMs);
    this.compactTimer.unref?.();
  }

  private scheduleDiskFlush(): void {
    if (!this.persistToDisk) return;
    if (this.flushDebounceMs <= 0 || this.pendingDiskBytes >= this.pendingFlushThresholdBytes) {
      this.flushPendingAppendSync();
      return;
    }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushPendingAppendSync();
    }, this.flushDebounceMs);
    this.flushTimer.unref?.();
  }

  private insertL1(entry: CacheEntryRecord<T>): void {
    const existing = this.l1.get(entry.key);
    if (existing) {
      this.l1BytesUsed = Math.max(0, this.l1BytesUsed - existing.bytes);
      this.l1.delete(entry.key);
    }

    if (entry.bytes > this.maxBytes) {
      // Entry exceeds the entire L1 byte budget; do not evict everything for an oversized item.
      return;
    }

    while (
      this.l1.size > 0 &&
      (this.l1.size >= this.maxEntries || this.l1BytesUsed + entry.bytes > this.maxBytes)
    ) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.l1.get(oldestKey);
      this.l1.delete(oldestKey);
      if (oldest) {
        this.l1BytesUsed = Math.max(0, this.l1BytesUsed - oldest.bytes);
      }
      this.evictions += 1;
    }

    this.l1.set(entry.key, entry);
    this.l1BytesUsed += entry.bytes;
  }

  private removeL1(key: string): void {
    const existing = this.l1.get(key);
    if (!existing) return;
    this.l1BytesUsed = Math.max(0, this.l1BytesUsed - existing.bytes);
    this.l1.delete(key);
  }

  peek(key: string): CacheLookupResult<T> {
    const now = this.nowFn();
    const fromL1 = this.l1.get(key);
    if (fromL1) {
      if (now < fromL1.expiresAt) {
        this.l1.delete(key);
        this.l1.set(key, fromL1);
        return {
          hit: true,
          value: fromL1.value,
          tier: 'L1',
          stale: false,
          isNegative: fromL1.isNegative,
          entry: fromL1,
        };
      }
      if (now < fromL1.staleUntil) {
        this.l1.delete(key);
        this.l1.set(key, fromL1);
        return {
          hit: true,
          value: fromL1.value,
          tier: 'L1',
          stale: true,
          isNegative: fromL1.isNegative,
          entry: fromL1,
        };
      }
      this.removeL1(key);
    }

    if (this.persistToDisk) {
      this.ensureDiskLoaded();
      const meta = this.l2Index.get(key);
      if (meta) {
        if (now >= meta.staleUntil) {
          this.l2Index.delete(key);
          this.l2LiveBytes = Math.max(0, this.l2LiveBytes - meta.bytes);
          if (meta.offset >= 0) {
            this.l2DeadBytes += meta.recordBytes;
          }
          this.removePendingOp(key);
          if (meta.onDisk) {
            this.queueTombstone(key);
            this.scheduleDiskFlush();
          }
          return { hit: false, stale: false, isNegative: false };
        }

        const fromL2 = this.readEntryFromDisk(key, meta);
        if (!fromL2) {
          this.l2Index.delete(key);
          this.l2LiveBytes = Math.max(0, this.l2LiveBytes - meta.bytes);
          if (meta.offset >= 0) {
            this.l2DeadBytes += meta.recordBytes;
          }
          this.removePendingOp(key);
          return { hit: false, stale: false, isNegative: false };
        }

        const isStale = now >= meta.expiresAt;
        this.l2Index.delete(key);
        this.l2Index.set(key, meta);
        this.insertL1(fromL2);
        return {
          hit: true,
          value: fromL2.value,
          tier: 'L2',
          stale: isStale,
          isNegative: fromL2.isNegative,
          entry: fromL2,
        };
      }
    }

    return { hit: false, stale: false, isNegative: false };
  }

  getWithMeta(key: string): CacheLookupResult<T> {
    const res = this.peek(key);
    if (res.hit) {
      this.hits += 1;
      if (res.tier === 'L1') this.l1Hits += 1;
      else if (res.tier === 'L2') this.l2Hits += 1;
      if (res.stale) this.staleServed += 1;
      if (res.isNegative) this.negativeHits += 1;
    }
    return res;
  }

  get(key: string): T | undefined {
    const res = this.getWithMeta(key);
    return res.hit ? res.value : undefined;
  }

  has(key: string): boolean {
    return this.peek(key).hit;
  }

  set(key: string, value: T, options: CacheSetOptions = {}): CacheEntryRecord<T> {
    if (this.activeFetchCounts.has(key)) {
      this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
    }
    return this.setInternal(key, value, options);
  }

  private setInternal(key: string, value: T, options: CacheSetOptions = {}): CacheEntryRecord<T> {
    const now = this.nowFn();
    const isNegative = Boolean(options.isNegative);
    const ttlMs = isNegative
      ? Math.max(1, Math.floor(options.negativeTtlMs ?? options.ttlMs ?? this.negativeTtlMs))
      : Math.max(1, Math.floor(options.ttlMs ?? this.defaultTtlMs));
    const swrMs = isNegative
      ? 0
      : Math.max(0, Math.floor(options.swrMs ?? this.defaultSwrMs));

    const { bytes, serializedValue } = serializeValueForCache(key, value);
    const expiresAt = now + ttlMs;
    const staleUntil = now + ttlMs + swrMs;

    const entry: CacheEntryRecord<T> = {
      key,
      value,
      createdAt: now,
      expiresAt,
      staleUntil,
      isNegative,
      bytes,
    };

    this.insertL1(entry);

    if (this.persistToDisk && entry.bytes <= this.maxBytes && serializedValue !== null) {
      this.ensureDiskLoaded();
      let wasOnDisk = this.pendingDiskOps.get(key)?.kind === 'del';
      const prev = this.l2Index.get(key);
      if (prev) {
        wasOnDisk = prev.onDisk || wasOnDisk;
        this.l2LiveBytes = Math.max(0, this.l2LiveBytes - prev.bytes);
        if (prev.offset >= 0) {
          this.l2DeadBytes += prev.recordBytes;
        }
        this.l2Index.delete(key);
      }

      const line = `{"key":${JSON.stringify(key)},"value":${serializedValue},"createdAt":${now},"expiresAt":${expiresAt},"staleUntil":${staleUntil},"isNegative":${isNegative},"bytes":${bytes}}`;
      const recordBytes = Buffer.byteLength(line, 'utf8') + 1;

      this.l2Index.set(key, {
        offset: -1,
        length: 0,
        recordBytes,
        createdAt: now,
        expiresAt,
        staleUntil,
        isNegative,
        bytes,
        onDisk: wasOnDisk,
      });
      this.l2LiveBytes += bytes;
      this.queuePendingOp(key, { kind: 'set', line, recordBytes });
      this.trimL2ToLimit(true);
      this.scheduleDiskFlush();
    } else if (this.persistToDisk) {
      this.ensureDiskLoaded();
      const prev = this.l2Index.get(key);
      if (prev) {
        this.l2Index.delete(key);
        this.l2LiveBytes = Math.max(0, this.l2LiveBytes - prev.bytes);
        if (prev.offset >= 0) {
          this.l2DeadBytes += prev.recordBytes;
        }
        this.removePendingOp(key);
        if (prev.onDisk) {
          this.queueTombstone(key);
          this.scheduleDiskFlush();
        }
      }
    }

    return entry;
  }

  delete(key: string): boolean {
    if (this.activeFetchCounts.has(key)) {
      this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
    }
    let removed = false;
    const slot = this.inFlight.get(key);
    if (slot) {
      this.inFlight.delete(key);
      const deleteErr = createCacheAbortError('Cache entry deleted.');
      slot.upstreamController.abort(deleteErr);
      for (const waiter of Array.from(slot.waiters)) {
        if (waiter.settled) continue;
        waiter.settled = true;
        if (waiter.signal && waiter.onAbort) {
          waiter.signal.removeEventListener('abort', waiter.onAbort);
        }
        slot.waiters.delete(waiter);
        waiter.reject(deleteErr);
      }
      removed = true;
    }
    if (this.l1.has(key)) {
      this.removeL1(key);
      removed = true;
    }
    if (this.persistToDisk) {
      this.ensureDiskLoaded();
      const prev = this.l2Index.get(key);
      if (prev) {
        this.l2Index.delete(key);
        this.l2LiveBytes = Math.max(0, this.l2LiveBytes - prev.bytes);
        if (prev.offset >= 0) {
          this.l2DeadBytes += prev.recordBytes;
        }
        this.removePendingOp(key);
        if (prev.onDisk) {
          this.queueTombstone(key);
          this.scheduleDiskFlush();
        }
        removed = true;
      }
    }
    return removed;
  }

  /** Clears only L1 memory & L2 index without touching L2 disk (useful for verifying L2 reload persistence). */
  clearMemoryOnly(): void {
    if (this.persistToDisk && this.pendingDiskOps.size > 0) {
      this.flushPendingAppendSync();
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.compactTimer) {
      clearTimeout(this.compactTimer);
      this.compactTimer = null;
    }
    this.l1.clear();
    this.l1BytesUsed = 0;
    this.l2Index.clear();
    this.l2LiveBytes = 0;
    this.l2DeadBytes = 0;
    this.l2FileSize = 0;
    this.pendingDiskOps.clear();
    this.pendingDiskBytes = 0;
    this.diskHydrated = false;
  }

  clear(): void {
    this.generation += 1;
    this.keyGenerations.clear();
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.compactTimer) {
      clearTimeout(this.compactTimer);
      this.compactTimer = null;
    }
    this.l1.clear();
    this.l1BytesUsed = 0;
    this.l2Index.clear();
    this.l2LiveBytes = 0;
    this.l2FileSize = 0;
    this.l2DeadBytes = 0;
    this.pendingDiskOps.clear();
    this.pendingDiskBytes = 0;
    this.fileEndsWithNewline = true;
    this.dirEnsured = false;
    this.diskHydrated = true;

    const clearErr = createCacheAbortError('Cache cleared.');
    for (const slot of this.inFlight.values()) {
      slot.upstreamController.abort(clearErr);
      for (const waiter of Array.from(slot.waiters)) {
        if (waiter.settled) continue;
        waiter.settled = true;
        if (waiter.signal && waiter.onAbort) {
          waiter.signal.removeEventListener('abort', waiter.onAbort);
        }
        slot.waiters.delete(waiter);
        waiter.reject(clearErr);
      }
    }
    this.inFlight.clear();

    if (this.persistToDisk) {
      const filePath = this.getDiskFilePath();
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch {
        // Fallback for Windows EBUSY/EPERM: truncate in place so cleared records cannot resurrect on reload.
        try {
          if (fs.existsSync(filePath)) {
            fs.truncateSync(filePath, 0);
          }
        } catch {
          // Ignore cleanup errors on already-removed or inaccessible files.
        }
      }
    }
  }

  resetStats(): void {
    this.hits = 0;
    this.l1Hits = 0;
    this.l2Hits = 0;
    this.misses = 0;
    this.coalesced = 0;
    this.staleServed = 0;
    this.evictions = 0;
    this.negativeHits = 0;
  }

  private launchUpstreamSlot(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<T>,
    options: SingleflightOptions<T>,
    registerInFlight: boolean,
    backgroundOnly: boolean,
  ): InFlightSlot<T> {
    const slotGeneration = this.generation;
    const slotKeyGeneration = this.keyGenerations.get(key) ?? 0;
    this.activeFetchCounts.set(key, (this.activeFetchCounts.get(key) ?? 0) + 1);
    const releaseActiveFetch = () => {
      const nextCount = (this.activeFetchCounts.get(key) ?? 1) - 1;
      if (nextCount <= 0) {
        this.activeFetchCounts.delete(key);
        this.keyGenerations.delete(key);
      } else {
        this.activeFetchCounts.set(key, nextCount);
      }
    };
    const upstreamController = new AbortController();
    const slot: InFlightSlot<T> = {
      upstreamController,
      waiters: new Set(),
      backgroundOnly,
    };

    if (registerInFlight) {
      this.inFlight.set(key, slot);
    }

    Promise.resolve()
      .then(() => {
        if (upstreamController.signal.aborted) {
          const reason = upstreamController.signal.reason;
          const msg =
            reason instanceof Error
              ? reason.message
              : typeof reason === 'string' && reason.trim()
                ? reason
                : undefined;
          throw createCacheAbortError(msg);
        }
        return fetcher(upstreamController.signal);
      })
      .then(
        (value) => {
          const isNegative = options.isNegativeValue ? options.isNegativeValue(value) : false;
          const shouldStore =
            slotGeneration === this.generation &&
            slotKeyGeneration === (this.keyGenerations.get(key) ?? 0) &&
            (options.shouldCache ? options.shouldCache(value) : true);
          if (shouldStore) {
            this.setInternal(key, value, {
              ttlMs: options.ttlMs,
              swrMs: options.swrMs,
              isNegative,
              negativeTtlMs: options.negativeTtlMs,
            });
          }
          releaseActiveFetch();
          if (registerInFlight && this.inFlight.get(key) === slot) {
            this.inFlight.delete(key);
          }
          for (const waiter of Array.from(slot.waiters)) {
            if (waiter.settled) continue;
            waiter.settled = true;
            if (waiter.signal && waiter.onAbort) {
              waiter.signal.removeEventListener('abort', waiter.onAbort);
            }
            slot.waiters.delete(waiter);
            waiter.resolve({
              value,
              source: waiter.isLeader ? 'upstream' : 'coalesced',
              isNegative,
            });
          }
        },
        (err) => {
          releaseActiveFetch();
          if (registerInFlight && this.inFlight.get(key) === slot) {
            this.inFlight.delete(key);
          }
          for (const waiter of Array.from(slot.waiters)) {
            if (waiter.settled) continue;
            waiter.settled = true;
            if (waiter.signal && waiter.onAbort) {
              waiter.signal.removeEventListener('abort', waiter.onAbort);
            }
            slot.waiters.delete(waiter);
            waiter.reject(err);
          }
        },
      );

    return slot;
  }

  private attachWaiter(
    key: string,
    slot: InFlightSlot<T>,
    isLeader: boolean,
    signal?: AbortSignal,
  ): Promise<SingleflightResult<T>> {
    if (signal?.aborted) {
      return Promise.reject(createCacheAbortError());
    }
    return new Promise<SingleflightResult<T>>((resolve, reject) => {
      const waiter: SingleflightWaiter<T> = {
        resolve,
        reject,
        signal,
        isLeader,
        settled: false,
      };
      if (signal) {
        const onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          slot.waiters.delete(waiter);
          // Only abort the shared upstream fetch if NO active waiters remain and it is not a background SWR refresh.
          if (slot.waiters.size === 0 && !slot.backgroundOnly) {
            if (this.inFlight.get(key) === slot) {
              this.inFlight.delete(key);
            }
            slot.upstreamController.abort(createCacheAbortError('All singleflight waiters aborted.'));
          }
          reject(createCacheAbortError());
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      slot.waiters.add(waiter);
    });
  }

  async singleflight(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<T>,
    options: SingleflightOptions<T> = {},
  ): Promise<SingleflightResult<T>> {
    if (options.signal?.aborted) {
      throw createCacheAbortError();
    }

    if (!options.bypassCache) {
      const cached = this.getWithMeta(key);
      if (cached.hit && !cached.stale) {
        return {
          value: cached.value as T,
          source: cached.tier ?? 'L1',
          isNegative: cached.isNegative,
        };
      }
      if (cached.hit && cached.stale) {
        if (!this.inFlight.has(key)) {
          this.launchUpstreamSlot(key, fetcher, options, true, true);
        }
        return {
          value: cached.value as T,
          source: 'stale',
          isNegative: cached.isNegative,
        };
      }

      const existingSlot = this.inFlight.get(key);
      if (existingSlot) {
        this.coalesced += 1;
        return this.attachWaiter(key, existingSlot, false, options.signal);
      }
    }

    this.misses += 1;
    const registerInFlight = !options.bypassCache;
    const slot = this.launchUpstreamSlot(key, fetcher, options, registerInFlight, false);
    return this.attachWaiter(key, slot, true, options.signal);
  }

  getStats(): UnifiedCacheNamespaceStats {
    this.ensureDiskLoaded();
    const totalRequests = this.hits + this.misses + this.coalesced;
    return {
      namespace: this.namespace,
      hits: this.hits,
      l1Hits: this.l1Hits,
      l2Hits: this.l2Hits,
      misses: this.misses,
      coalesced: this.coalesced,
      staleServed: this.staleServed,
      evictions: this.evictions,
      negativeHits: this.negativeHits,
      entries: this.l1.size,
      diskEntries: this.persistToDisk ? this.l2Index.size : 0,
      inFlight: this.inFlight.size,
      bytesUsed: this.l1BytesUsed,
      diskBytes: this.persistToDisk ? this.l2FileSize + this.pendingDiskBytes : 0,
      hitRate: totalRequests > 0 ? (this.hits + this.coalesced) / totalRequests : 0,
    };
  }
}
