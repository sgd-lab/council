import path from 'node:path';
import zlib from 'node:zlib';

export interface ZipEntryInput {
  /** POSIX-style relative path inside the archive (e.g. "db/chats.db"). */
  name: string;
  /** Raw bytes or UTF-8 string content. */
  data: Buffer | string;
  /** Optional modification timestamp (defaults to now). */
  mtime?: Date;
  /** Force STORE (method 0) instead of DEFLATE (method 8). */
  store?: boolean;
}

export interface ZipExtractOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export interface ExtractedZipEntry {
  name: string;
  data: Buffer;
}

const DEFAULT_MAX_ENTRIES = 5000;
const DEFAULT_MAX_ENTRY_BYTES = 256 * 1024 * 1024; // 256 MiB
const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024 * 1024; // 512 MiB

const LFH_SIGNATURE = 0x04034b50;
const CDH_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const UTF8_FLAG = 0x0800;

/**
 * Validates and normalizes an archive entry path to strict relative POSIX form.
 * Rejects zip-slip traversal (`..`), absolute paths, drive prefixes, and NUL bytes.
 */
export function normalizeSafeZipEntryPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new Error('Archive entry path must be a non-empty string.');
  }
  if (rawPath.includes('\0')) {
    throw new Error(`Unsafe archive entry path containing NUL byte: "${rawPath}"`);
  }
  const slashNormalized = rawPath.replace(/\\/g, '/');
  if (slashNormalized.startsWith('/') || /^[A-Za-z]:/.test(slashNormalized)) {
    throw new Error(`Unsafe absolute archive entry path: "${rawPath}"`);
  }
  const parts = slashNormalized.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (parts.length === 0) {
    throw new Error(`Archive entry path resolves to empty path: "${rawPath}"`);
  }
  for (const part of parts) {
    if (part === '..') {
      throw new Error(`Unsafe path traversal in archive entry: "${rawPath}"`);
    }
    if (/^[A-Za-z]:$/.test(part)) {
      throw new Error(`Unsafe drive prefix in archive entry: "${rawPath}"`);
    }
  }
  const joined = path.posix.join(...parts);
  if (joined.startsWith('/') || joined.startsWith('..') || joined.includes('/../')) {
    throw new Error(`Unsafe normalized archive entry path: "${rawPath}"`);
  }
  return joined;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    dosTime: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    dosDate: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
  };
}

function shouldSkipCompression(name: string, raw: Buffer, forceStore?: boolean): boolean {
  if (forceStore || raw.length < 64) return true;
  const ext = path.posix.extname(name).toLowerCase();
  if (
    ext === '.zip' ||
    ext === '.gz' ||
    ext === '.png' ||
    ext === '.jpg' ||
    ext === '.jpeg' ||
    ext === '.webp' ||
    ext === '.pdf' ||
    ext === '.enc'
  ) {
    return true;
  }
  // Fast compressibility pre-check for large buffers (>= 32 KiB) to avoid wasting
  // level-6 deflate CPU time on already-compressed or random binary blobs.
  if (raw.length >= 32 * 1024) {
    const sampleSize = 4096;
    const headCompressed = zlib.deflateRawSync(raw.subarray(0, sampleSize), { level: 1 });
    if (headCompressed.length >= sampleSize) {
      const midStart = (raw.length - sampleSize) >>> 1;
      const midCompressed = zlib.deflateRawSync(raw.subarray(midStart, midStart + sampleSize), { level: 1 });
      if (midCompressed.length >= sampleSize) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Builds a standards-compliant PKZIP archive buffer using Node's built-in `node:zlib`.
 * All entry names are normalized to safe relative POSIX paths with UTF-8 flag set.
 */
export function buildZipArchive(entries: readonly ZipEntryInput[]): Buffer {
  const seen = new Set<string>();
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = normalizeSafeZipEntryPath(entry.name);
    if (seen.has(safeName)) {
      throw new Error(`Duplicate entry path in ZIP archive: "${safeName}"`);
    }
    seen.add(safeName);

    const nameBuf = Buffer.from(safeName, 'utf8');
    const uncompressed = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data, 'utf8');
    const crc = zlib.crc32(uncompressed) >>> 0;
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? new Date());

    let method = 0; // STORE
    let payload: Buffer = uncompressed;
    if (!shouldSkipCompression(safeName, uncompressed, entry.store)) {
      const deflated = zlib.deflateRawSync(uncompressed, { level: 6 });
      if (deflated.length < uncompressed.length) {
        method = 8; // DEFLATE
        payload = deflated;
      }
    }

    if (nameBuf.length > 0xffff) {
      throw new Error(`ZIP32 filename exceeds 65535 bytes: ${safeName.slice(0, 64)}`);
    }
    if (payload.length > 0xffffffff || uncompressed.length > 0xffffffff) {
      throw new Error(`ZIP32 entry exceeds 4 GiB limit: ${safeName}`);
    }
    if (offset > 0xffffffff) {
      throw new Error('ZIP32 archive local header offset exceeds 4 GiB limit.');
    }

    // Local file header (30 bytes + name)
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(LFH_SIGNATURE, 0);
    lfh.writeUInt16LE(20, 4); // version needed: 2.0
    lfh.writeUInt16LE(UTF8_FLAG, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(uncompressed.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra length
    nameBuf.copy(lfh, 30);

    localChunks.push(lfh, payload);

    // Central directory header (46 bytes + name)
    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(CDH_SIGNATURE, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(UTF8_FLAG, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(uncompressed.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk number
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42); // relative offset of local header
    nameBuf.copy(cdh, 46);

    centralChunks.push(cdh);
    offset += lfh.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  if (entries.length > 0xffff) {
    throw new Error(`ZIP32 archive entry count (${entries.length}) exceeds 65535 limit.`);
  }
  if (centralBuf.length > 0xffffffff || offset > 0xffffffff) {
    throw new Error('ZIP32 archive central directory size or offset exceeds 4 GiB limit.');
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // cd start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

function findEocdOffset(buf: Buffer): number {
  if (buf.length < 22) {
    throw new Error('Invalid ZIP archive: file is shorter than EOCD header.');
  }
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        return i;
      }
    }
  }
  throw new Error('Invalid ZIP archive: End of Central Directory record not found.');
}

/**
 * Extracts entries from a PKZIP buffer into a Map<safePosixPath, Buffer>.
 * Enforces strict zip-slip path rejection, entry/byte limits, and CRC-32 checks.
 */
export function extractZipArchive(
  zipBuffer: Buffer,
  options: ZipExtractOptions = {},
): Map<string, Buffer> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  const eocdOffset = findEocdOffset(zipBuffer);
  const entryCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (entryCount > maxEntries) {
    throw new Error(`ZIP archive has ${entryCount} entries, exceeding limit of ${maxEntries}.`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: central directory extends past archive end.');
  }

  const files = new Map<string, Buffer>();
  let cursor = cdOffset;
  let totalBytes = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > eocdOffset) {
      throw new Error('Invalid ZIP archive: truncated central directory entry.');
    }
    const sig = zipBuffer.readUInt32LE(cursor);
    if (sig !== CDH_SIGNATURE) {
      throw new Error('Invalid ZIP archive: bad central directory header signature.');
    }

    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const declaredUncompressed = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localOffset = zipBuffer.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > eocdOffset) {
      throw new Error('Invalid ZIP archive: central directory entry overflows archive.');
    }

    const rawName = zipBuffer.subarray(cursor + 46, nameEnd).toString('utf8');
    cursor = nameEnd + extraLen + commentLen;

    // Skip explicit directory entries
    if (rawName.endsWith('/') || rawName.endsWith('\\')) {
      continue;
    }

    if ((flags & 0x01) !== 0) {
      throw new Error(`Unsupported ZIP-level encryption on entry "${rawName}".`);
    }
    if (declaredUncompressed > maxEntryBytes) {
      throw new Error(`ZIP entry "${rawName}" declares ${declaredUncompressed} bytes, exceeding limit.`);
    }

    const safeName = normalizeSafeZipEntryPath(rawName);
    if (files.has(safeName)) {
      throw new Error(`Duplicate entry path in ZIP archive: "${safeName}".`);
    }

    if (localOffset + 30 > zipBuffer.length) {
      throw new Error(`Invalid ZIP archive: local header offset out of bounds for "${safeName}".`);
    }
    if (zipBuffer.readUInt32LE(localOffset) !== LFH_SIGNATURE) {
      throw new Error(`Invalid ZIP archive: bad local file header signature for "${safeName}".`);
    }
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuffer.length) {
      throw new Error(`Invalid ZIP archive: compressed payload out of bounds for "${safeName}".`);
    }

    const remainingBudget = Math.max(0, maxTotalBytes - totalBytes);
    const entryBudget = Math.min(maxEntryBytes, remainingBudget);
    if (declaredUncompressed > entryBudget) {
      throw new Error(`ZIP entry "${safeName}" exceeds remaining archive size budget (${entryBudget} bytes).`);
    }
    const compressed = zipBuffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressed, { maxOutputLength: entryBudget });
      if (data.length > 65_536 && compressed.length > 0 && data.length / compressed.length > 100) {
        throw new Error(`ZIP entry "${safeName}" rejected due to excessive compression ratio.`);
      }
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for "${safeName}".`);
    }

    if (data.length > maxEntryBytes) {
      throw new Error(`Extracted ZIP entry "${safeName}" exceeded ${maxEntryBytes} bytes.`);
    }
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`Extracted ZIP archive exceeded total size limit of ${maxTotalBytes} bytes.`);
    }
    if (data.length !== declaredUncompressed) {
      throw new Error(
        `Size mismatch for ZIP entry "${safeName}": declared ${declaredUncompressed}, extracted ${data.length}.`,
      );
    }
    const actualCrc = zlib.crc32(data) >>> 0;
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `CRC-32 mismatch for ZIP entry "${safeName}": expected ${expectedCrc.toString(16)}, got ${actualCrc.toString(16)}.`,
      );
    }

    files.set(safeName, data);
  }

  return files;
}

/**
 * Lists safe relative POSIX entry paths by scanning ONLY the EOCD and Central Directory
 * Headers (CDH) — without inflating entry payloads or computing CRC-32 checksums.
 * Still enforces zip-slip path rejection, entry count limits, and duplicate path rejection.
 */
export function listZipEntries(
  zipBuffer: Buffer,
  options: Pick<ZipExtractOptions, 'maxEntries'> = {},
): string[] {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const eocdOffset = findEocdOffset(zipBuffer);
  const entryCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (entryCount > maxEntries) {
    throw new Error(`ZIP archive has ${entryCount} entries, exceeding limit of ${maxEntries}.`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: central directory extends past archive end.');
  }

  const seen = new Set<string>();
  const names: string[] = [];
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > eocdOffset) {
      throw new Error('Invalid ZIP archive: truncated central directory entry.');
    }
    const sig = zipBuffer.readUInt32LE(cursor);
    if (sig !== CDH_SIGNATURE) {
      throw new Error('Invalid ZIP archive: bad central directory header signature.');
    }

    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > eocdOffset) {
      throw new Error('Invalid ZIP archive: central directory entry overflows archive.');
    }

    const rawName = zipBuffer.subarray(cursor + 46, nameEnd).toString('utf8');
    cursor = nameEnd + extraLen + commentLen;

    if (rawName.endsWith('/') || rawName.endsWith('\\')) {
      continue;
    }
    if ((flags & 0x01) !== 0) {
      throw new Error(`Unsupported ZIP-level encryption on entry "${rawName}".`);
    }

    const safeName = normalizeSafeZipEntryPath(rawName);
    if (seen.has(safeName)) {
      throw new Error(`Duplicate entry path in ZIP archive: "${safeName}".`);
    }
    seen.add(safeName);
    names.push(safeName);
  }

  return names;
}
