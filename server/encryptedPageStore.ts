import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export const PAGE_STORE_MAGIC = Buffer.from('CNCLPG01', 'ascii');
export const LEGACY_BLOB_MAGIC = Buffer.from('CNCLENC1', 'ascii');
export const SQLITE_HEADER_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
export const PAGE_STORE_VERSION = 1;
export const PAGE_STORE_HEADER_SIZE = 64;
export const PAGE_IV_SIZE = 12;
export const PAGE_AUTH_TAG_SIZE = 16;
export const PAGE_OVERHEAD_SIZE = PAGE_IV_SIZE + PAGE_AUTH_TAG_SIZE;
export const DEFAULT_PAGE_SIZE = 4096;
export const DEFAULT_MAX_CACHE_PAGES = 256;

const HEADER_MAC_SIZE = 16;
const SALT_SIZE = 16;
const HKDF_INFO_PAGES = Buffer.from('council-page-store-v1-pages', 'utf8');
const HKDF_INFO_HEADER = Buffer.from('council-page-store-v1-header', 'utf8');

export class EncryptedPageStoreIntegrityError extends Error {
  public readonly code = 'ERR_ENCRYPTED_PAGE_STORE_INTEGRITY';
  public readonly pageIndex?: number;

  constructor(message: string, pageIndex?: number) {
    super(message);
    this.name = 'EncryptedPageStoreIntegrityError';
    this.pageIndex = pageIndex;
  }
}

export interface EncryptedPageStoreOptions {
  filePath: string;
  masterKey: Buffer | string;
  pageSize?: number;
  maxCachePages?: number;
}

export interface EncryptedPageFlushResult {
  pagesWritten: number;
  bytesWritten: number;
  generation: number;
  logicalSize: number;
}

export interface EncryptedPageSyncResult {
  changedPages: number;
  totalPages: number;
  logicalSize: number;
}

export interface ParsedSqliteWalResult {
  valid: boolean;
  empty: boolean;
  reason?: string;
  checkpointSeq: number | null;
  dirtyPages: number[];
  dbSizePages: number | null;
  committedFrames: number;
  uncommittedFrames: number;
}

const SQLITE_WAL_HEADER_SIZE = 32;
const SQLITE_WAL_FRAME_HEADER_SIZE = 24;
const SQLITE_WAL_MAGIC_LE = 0x377f0682;
const SQLITE_WAL_MAGIC_BE = 0x377f0683;
const SQLITE_WAL_FORMAT_VERSION = 3007000;
const IO_CHUNK_TARGET_BYTES = 1024 * 1024;

function readFullSync(fd: number, buf: Buffer, offset: number, length: number, position: number): number {
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buf, offset + total, length - total, position + total);
    if (n <= 0) break;
    total += n;
  }
  return total;
}

function writeFullSync(fd: number, buf: Buffer, offset: number, length: number, position: number): number {
  let total = 0;
  while (total < length) {
    const n = fs.writeSync(fd, buf, offset + total, length - total, position + total);
    if (n <= 0) break;
    total += n;
  }
  return total;
}

function updateSqliteWalChecksum(
  buf: Buffer,
  offset: number,
  length: number,
  s0Init: number,
  s1Init: number,
  bigEndian: boolean,
): [number, number] {
  let s0 = s0Init >>> 0;
  let s1 = s1Init >>> 0;
  const end = offset + length;
  if (bigEndian) {
    for (let i = offset; i < end; i += 8) {
      s0 = (s0 + buf.readUInt32BE(i) + s1) >>> 0;
      s1 = (s1 + buf.readUInt32BE(i + 4) + s0) >>> 0;
    }
  } else {
    for (let i = offset; i < end; i += 8) {
      s0 = (s0 + buf.readUInt32LE(i) + s1) >>> 0;
      s1 = (s1 + buf.readUInt32LE(i + 4) + s0) >>> 0;
    }
  }
  return [s0, s1];
}

export function parseSqliteWalDirtyPages(
  walPath: string,
  expectedPageSize: number = DEFAULT_PAGE_SIZE,
): ParsedSqliteWalResult {
  const validPageSize = validatePageSize(expectedPageSize);
  const emptyResult = (): ParsedSqliteWalResult => ({
    valid: true,
    empty: true,
    checkpointSeq: null,
    dirtyPages: [],
    dbSizePages: null,
    committedFrames: 0,
    uncommittedFrames: 0,
  });
  const invalidResult = (reason: string): ParsedSqliteWalResult => ({
    valid: false,
    empty: false,
    reason,
    checkpointSeq: null,
    dirtyPages: [],
    dbSizePages: null,
    committedFrames: 0,
    uncommittedFrames: 0,
  });

  if (!fs.existsSync(walPath)) {
    return emptyResult();
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(walPath);
  } catch {
    return invalidResult('wal_stat_failed');
  }

  if (stat.size === 0) {
    return emptyResult();
  }

  if (stat.size < SQLITE_WAL_HEADER_SIZE) {
    return invalidResult('wal_header_truncated');
  }

  const fd = fs.openSync(walPath, 'r');
  try {
    const header = Buffer.allocUnsafe(SQLITE_WAL_HEADER_SIZE);
    const headerRead = readFullSync(fd, header, 0, SQLITE_WAL_HEADER_SIZE, 0);
    if (headerRead !== SQLITE_WAL_HEADER_SIZE) {
      return invalidResult('wal_header_short_read');
    }

    const magic = header.readUInt32BE(0);
    let bigEndianChecksum: boolean;
    if (magic === SQLITE_WAL_MAGIC_LE) {
      bigEndianChecksum = false;
    } else if (magic === SQLITE_WAL_MAGIC_BE) {
      bigEndianChecksum = true;
    } else {
      return invalidResult('invalid_wal_magic');
    }

    const formatVersion = header.readUInt32BE(4);
    if (formatVersion !== SQLITE_WAL_FORMAT_VERSION) {
      return invalidResult('unsupported_wal_version');
    }

    const walPageSize = header.readUInt32BE(8);
    if (walPageSize !== validPageSize) {
      return invalidResult('wal_page_size_mismatch');
    }

    const checkpointSeq = header.readUInt32BE(12);
    const salt1 = header.readUInt32BE(16);
    const salt2 = header.readUInt32BE(20);
    const headerCksum1 = header.readUInt32BE(24);
    const headerCksum2 = header.readUInt32BE(28);
    const [calcHdr0, calcHdr1] = updateSqliteWalChecksum(header, 0, 24, 0, 0, bigEndianChecksum);
    if (calcHdr0 !== headerCksum1 || calcHdr1 !== headerCksum2) {
      return invalidResult('invalid_wal_header_checksum');
    }

    const frameSize = SQLITE_WAL_FRAME_HEADER_SIZE + walPageSize;
    const framesPerChunk = Math.max(1, Math.floor(IO_CHUNK_TARGET_BYTES / frameSize));
    const chunkBuf = Buffer.allocUnsafe(framesPerChunk * frameSize);

    let s0 = headerCksum1;
    let s1 = headerCksum2;
    const committedSet = new Set<number>();
    const pendingPages: number[] = [];
    let lastCommittedDbSizePages: number | null = null;
    let committedFrames = 0;
    let pos = SQLITE_WAL_HEADER_SIZE;
    let stoppedOnSaltMismatch = false;

    while (pos + frameSize <= stat.size) {
      const remainingBytes = stat.size - pos;
      const framesAvailable = Math.floor(remainingBytes / frameSize);
      const framesToRead = Math.min(framesPerChunk, framesAvailable);
      const bytesToRead = framesToRead * frameSize;
      const bytesRead = readFullSync(fd, chunkBuf, 0, bytesToRead, pos);
      const fullFramesRead = Math.floor(bytesRead / frameSize);
      if (fullFramesRead === 0) {
        return invalidResult('wal_frame_short_read');
      }

      for (let f = 0; f < fullFramesRead; f += 1) {
        const frameOff = f * frameSize;
        const frameSalt1 = chunkBuf.readUInt32BE(frameOff + 8);
        const frameSalt2 = chunkBuf.readUInt32BE(frameOff + 12);
        if (frameSalt1 !== salt1 || frameSalt2 !== salt2) {
          stoppedOnSaltMismatch = true;
          break;
        }

        const pageNumber = chunkBuf.readUInt32BE(frameOff);
        if (pageNumber === 0) {
          return invalidResult('invalid_wal_page_number');
        }
        const dbSizeAfterCommit = chunkBuf.readUInt32BE(frameOff + 4);
        const frameCksum1 = chunkBuf.readUInt32BE(frameOff + 16);
        const frameCksum2 = chunkBuf.readUInt32BE(frameOff + 20);

        [s0, s1] = updateSqliteWalChecksum(chunkBuf, frameOff, 8, s0, s1, bigEndianChecksum);
        [s0, s1] = updateSqliteWalChecksum(
          chunkBuf,
          frameOff + SQLITE_WAL_FRAME_HEADER_SIZE,
          walPageSize,
          s0,
          s1,
          bigEndianChecksum,
        );
        if (s0 !== frameCksum1 || s1 !== frameCksum2) {
          return invalidResult('wal_frame_checksum_mismatch');
        }

        pendingPages.push(pageNumber - 1);
        if (dbSizeAfterCommit > 0) {
          for (let i = 0; i < pendingPages.length; i += 1) {
            committedSet.add(pendingPages[i]);
          }
          committedFrames += pendingPages.length;
          pendingPages.length = 0;
          lastCommittedDbSizePages = dbSizeAfterCommit;
        }
        pos += frameSize;
      }

      if (stoppedOnSaltMismatch) {
        break;
      }
    }

    if (!stoppedOnSaltMismatch && pos < stat.size) {
      return invalidResult('wal_trailing_partial_frame');
    }

    return {
      valid: true,
      empty: false,
      checkpointSeq,
      dirtyPages: Array.from(committedSet).sort((a, b) => a - b),
      dbSizePages: lastCommittedDbSizePages,
      committedFrames,
      uncommittedFrames: pendingPages.length,
    };
  } finally {
    fs.closeSync(fd);
  }
}

export interface EncryptedPageStoreStats {
  filePath: string;
  pageSize: number;
  slotSize: number;
  logicalSize: number;
  pageCount: number;
  generation: number;
  cachedPages: number;
  maxCachePages: number;
  dirtyPages: number;
  flushCount: number;
  totalPagesWritten: number;
  lastFlushPagesWritten: number;
  lastFlushBytesWritten: number;
  migratedFromLegacy: boolean;
}

export interface SqlCipherActivationResult {
  active: boolean;
  cipherVersion: string | null;
}

interface LegacyJsonEnvelope {
  encrypted: true;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

export function normalizeMasterKey(key: Buffer | string): Buffer {
  if (Buffer.isBuffer(key)) {
    if (key.length === 32) {
      return Buffer.from(key);
    }
    return crypto.createHash('sha256').update(key).digest();
  }
  const trimmed = key.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function resolveWorkspaceEncryptionKey(
  workspaceDir: string,
  explicitKey?: Buffer | string | null,
): Buffer {
  if (explicitKey) {
    return normalizeMasterKey(explicitKey);
  }
  const dbEnvKey = process.env.COUNCIL_DB_ENCRYPTION_KEY?.trim();
  if (dbEnvKey) {
    return normalizeMasterKey(dbEnvKey);
  }
  const masterEnvKey = process.env.COUNCIL_MASTER_KEY?.trim();
  if (masterEnvKey) {
    return normalizeMasterKey(masterEnvKey);
  }
  const keyPath = path.join(workspaceDir, '.vault_key');
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (raw.length > 0) {
      return normalizeMasterKey(raw);
    }
  }
  fs.mkdirSync(workspaceDir, { recursive: true });
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, generated.toString('hex') + '\n', { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(keyPath, 0o600);
  } catch {
    void 0;
  }
  return generated;
}

function validatePageSize(pageSize: number): number {
  const valid =
    Number.isInteger(pageSize) &&
    pageSize >= 4096 &&
    pageSize <= 65536 &&
    (pageSize & (pageSize - 1)) === 0;
  if (!valid) {
    throw new RangeError(`Invalid pageSize ${pageSize}: must be a power of two between 4096 and 65536`);
  }
  return pageSize;
}

function deriveSubkeys(masterKey: Buffer, salt: Buffer): { pageKey: Buffer; headerKey: Buffer } {
  const pageKey = Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, HKDF_INFO_PAGES, 32));
  const headerKey = Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, HKDF_INFO_HEADER, 32));
  return { pageKey, headerKey };
}

function computeHeaderMac(headerPrefix: Buffer, headerKey: Buffer): Buffer {
  return crypto.createHmac('sha256', headerKey).update(headerPrefix).digest().subarray(0, HEADER_MAC_SIZE);
}

function buildPageAad(salt: Buffer, pageIndex: number): Buffer {
  const aad = Buffer.allocUnsafe(SALT_SIZE + 8);
  salt.copy(aad, 0, 0, SALT_SIZE);
  aad.writeBigUInt64LE(BigInt(pageIndex), SALT_SIZE);
  return aad;
}

function hashPage(buf: Buffer): Buffer {
  return crypto.createHash('sha256').update(buf).digest();
}

function isLegacyJsonEnvelope(value: unknown): value is LegacyJsonEnvelope {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.encrypted === true &&
    obj.alg === 'aes-256-gcm' &&
    typeof obj.iv === 'string' &&
    typeof obj.tag === 'string' &&
    typeof obj.ciphertext === 'string'
  );
}

export function isEncryptedPageStoreHeader(buf: Buffer): boolean {
  return buf.length >= PAGE_STORE_MAGIC.length && buf.subarray(0, PAGE_STORE_MAGIC.length).equals(PAGE_STORE_MAGIC);
}

export function isEncryptedPageStoreFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (stat.size < PAGE_STORE_MAGIC.length) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const magic = Buffer.allocUnsafe(PAGE_STORE_MAGIC.length);
    const bytesRead = fs.readSync(fd, magic, 0, magic.length, 0);
    return bytesRead === PAGE_STORE_MAGIC.length && magic.equals(PAGE_STORE_MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

export function isLegacyEncryptedFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return false;
  const probeLen = Math.min(stat.size, 256);
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.allocUnsafe(probeLen);
    fs.readSync(fd, head, 0, probeLen, 0);
    if (head.length >= LEGACY_BLOB_MAGIC.length && head.subarray(0, LEGACY_BLOB_MAGIC.length).equals(LEGACY_BLOB_MAGIC)) {
      return true;
    }
    const textHead = head.toString('utf8').trimStart();
    if (textHead.startsWith('{') && textHead.includes('"encrypted"') && textHead.includes('"aes-256-gcm"')) {
      return true;
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

export function encryptLegacySingleBlob(plaintext: Buffer, masterKey: Buffer | string): Buffer {
  const key = normalizeMasterKey(masterKey);
  const iv = crypto.randomBytes(PAGE_IV_SIZE);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([LEGACY_BLOB_MAGIC, iv, tag, ciphertext]);
}

function decryptLegacyPayload(raw: Buffer, masterKey: Buffer): Buffer | null {
  if (
    raw.length >= LEGACY_BLOB_MAGIC.length + PAGE_IV_SIZE + PAGE_AUTH_TAG_SIZE &&
    raw.subarray(0, LEGACY_BLOB_MAGIC.length).equals(LEGACY_BLOB_MAGIC)
  ) {
    const ivStart = LEGACY_BLOB_MAGIC.length;
    const tagStart = ivStart + PAGE_IV_SIZE;
    const ctStart = tagStart + PAGE_AUTH_TAG_SIZE;
    const iv = raw.subarray(ivStart, tagStart);
    const tag = raw.subarray(tagStart, ctStart);
    const ciphertext = raw.subarray(ctStart);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new EncryptedPageStoreIntegrityError('Failed to authenticate legacy binary encrypted database');
    }
  }

  const trimmed = raw.toString('utf8').trimStart();
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
    if (isLegacyJsonEnvelope(parsed)) {
      try {
        const iv = Buffer.from(parsed.iv, 'base64');
        const tag = Buffer.from(parsed.tag, 'base64');
        const ciphertext = Buffer.from(parsed.ciphertext, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch {
        throw new EncryptedPageStoreIntegrityError('Failed to authenticate legacy JSON encrypted database');
      }
    }
  }

  if (
    raw.length >= SQLITE_HEADER_MAGIC.length &&
    raw.subarray(0, SQLITE_HEADER_MAGIC.length).equals(SQLITE_HEADER_MAGIC)
  ) {
    return raw;
  }

  return null;
}

export function tryApplySqlCipherPragmas(
  db: DatabaseSync,
  masterKey: Buffer | string,
  pageSize: number = DEFAULT_PAGE_SIZE,
): SqlCipherActivationResult {
  try {
    const row = db.prepare('PRAGMA cipher_version').get() as { cipher_version?: string } | undefined;
    const cipherVersion = typeof row?.cipher_version === 'string' ? row.cipher_version.trim() : '';
    if (!cipherVersion) {
      return { active: false, cipherVersion: null };
    }
    const keyHex = normalizeMasterKey(masterKey).toString('hex');
    const validPageSize = validatePageSize(pageSize);
    db.exec(`
      PRAGMA key = "x'${keyHex}'";
      PRAGMA cipher_page_size = ${validPageSize};
      PRAGMA kdf_iter = 256000;
      PRAGMA cipher_hmac_algorithm = HMAC_SHA512;
      PRAGMA cipher_kdf_algorithm = PBKDF2_HMAC_SHA512;
    `);
    return { active: true, cipherVersion };
  } catch {
    return { active: false, cipherVersion: null };
  }
}

export class EncryptedPageStore {
  public readonly filePath: string;
  private readonly masterKey: Buffer;
  private pageSize: number;
  private slotSize: number;
  private readonly maxCachePages: number;
  private fd: number;
  private salt: Buffer;
  private pageKey: Buffer;
  private headerKey: Buffer;
  private logicalSize: number;
  private generation: number;
  private closed = false;
  private migratedFromLegacy = false;

  private readonly cache = new Map<number, Buffer>();
  private readonly dirtyPages = new Set<number>();
  private readonly pageHashes = new Map<number, Buffer>();

  private headerDirty = false;
  private flushCount = 0;
  private totalPagesWritten = 0;
  private lastFlushPagesWritten = 0;
  private lastFlushBytesWritten = 0;

  constructor(options: EncryptedPageStoreOptions) {
    this.filePath = path.resolve(options.filePath);
    this.masterKey = normalizeMasterKey(options.masterKey);
    this.pageSize = validatePageSize(options.pageSize ?? DEFAULT_PAGE_SIZE);
    this.slotSize = this.pageSize + PAGE_OVERHEAD_SIZE;
    this.maxCachePages = Math.max(4, Math.floor(options.maxCachePages ?? DEFAULT_MAX_CACHE_PAGES));
    this.salt = crypto.randomBytes(SALT_SIZE);
    const derived = deriveSubkeys(this.masterKey, this.salt);
    this.pageKey = derived.pageKey;
    this.headerKey = derived.headerKey;
    this.logicalSize = 0;
    this.generation = 0;

    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });

    const exists = fs.existsSync(this.filePath);
    const stat = exists ? fs.statSync(this.filePath) : null;

    if (!exists || !stat || stat.size === 0) {
      this.fd = fs.openSync(this.filePath, 'w+', 0o600);
      try {
        this.writeHeaderToDisk();
        fs.fsyncSync(this.fd);
      } catch (err) {
        try {
          fs.closeSync(this.fd);
        } catch {
          void 0;
        }
        this.closed = true;
        throw err;
      }
      return;
    }

    const headProbe = Buffer.allocUnsafe(Math.min(stat.size, PAGE_STORE_HEADER_SIZE));
    const probeFd = fs.openSync(this.filePath, 'r');
    try {
      fs.readSync(probeFd, headProbe, 0, headProbe.length, 0);
    } finally {
      fs.closeSync(probeFd);
    }

    if (isEncryptedPageStoreHeader(headProbe)) {
      this.fd = fs.openSync(this.filePath, 'r+');
      try {
        this.readAndVerifyHeader();
      } catch (err) {
        fs.closeSync(this.fd);
        this.closed = true;
        throw err;
      }
      return;
    }

    const rawLegacy = fs.readFileSync(this.filePath);
    const legacyPlaintext = decryptLegacyPayload(rawLegacy, this.masterKey);
    if (legacyPlaintext === null) {
      throw new EncryptedPageStoreIntegrityError('Unrecognized or corrupted encrypted page store header');
    }

    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.migrate.tmp`;
    this.fd = fs.openSync(tmpPath, 'w+', 0o600);
    try {
      this.writeHeaderToDisk();
      this.writeAll(legacyPlaintext);
      this.flush();
      fs.closeSync(this.fd);
      fs.renameSync(tmpPath, this.filePath);
      this.fd = fs.openSync(this.filePath, 'r+');
      this.migratedFromLegacy = true;
    } catch (err) {
      try {
        fs.closeSync(this.fd);
      } catch {
        void 0;
      }
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        void 0;
      }
      this.closed = true;
      throw err;
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('EncryptedPageStore is closed');
    }
  }

  private encodeHeader(): Buffer {
    const header = Buffer.alloc(PAGE_STORE_HEADER_SIZE);
    PAGE_STORE_MAGIC.copy(header, 0);
    header.writeUInt32LE(PAGE_STORE_VERSION, 8);
    header.writeUInt32LE(this.pageSize, 12);
    header.writeBigUInt64LE(BigInt(this.logicalSize), 16);
    this.salt.copy(header, 24, 0, SALT_SIZE);
    header.writeBigUInt64LE(BigInt(this.generation), 40);
    const mac = computeHeaderMac(header.subarray(0, 48), this.headerKey);
    mac.copy(header, 48, 0, HEADER_MAC_SIZE);
    return header;
  }

  private writeHeaderToDisk(): void {
    const header = this.encodeHeader();
    fs.writeSync(this.fd, header, 0, PAGE_STORE_HEADER_SIZE, 0);
  }

  private readAndVerifyHeader(): void {
    const stat = fs.fstatSync(this.fd);
    if (stat.size < PAGE_STORE_HEADER_SIZE) {
      throw new EncryptedPageStoreIntegrityError('Encrypted page store file truncated before header end');
    }
    const header = Buffer.allocUnsafe(PAGE_STORE_HEADER_SIZE);
    const bytesRead = fs.readSync(this.fd, header, 0, PAGE_STORE_HEADER_SIZE, 0);
    if (bytesRead !== PAGE_STORE_HEADER_SIZE) {
      throw new EncryptedPageStoreIntegrityError('Incomplete encrypted page store header read');
    }
    if (!header.subarray(0, 8).equals(PAGE_STORE_MAGIC)) {
      throw new EncryptedPageStoreIntegrityError('Invalid encrypted page store magic bytes');
    }
    const version = header.readUInt32LE(8);
    if (version !== PAGE_STORE_VERSION) {
      throw new EncryptedPageStoreIntegrityError(`Unsupported encrypted page store version ${version}`);
    }
    const rawPageSize = header.readUInt32LE(12);
    const storedLogicalSize = Number(header.readBigUInt64LE(16));
    const storedSalt = Buffer.from(header.subarray(24, 40));
    const storedGeneration = Number(header.readBigUInt64LE(40));
    const storedMac = header.subarray(48, 64);

    const derived = deriveSubkeys(this.masterKey, storedSalt);
    const expectedMac = computeHeaderMac(header.subarray(0, 48), derived.headerKey);
    if (!crypto.timingSafeEqual(storedMac, expectedMac)) {
      throw new EncryptedPageStoreIntegrityError('Encrypted page store header MAC verification failed');
    }
    const storedPageSize = validatePageSize(rawPageSize);

    this.pageSize = storedPageSize;
    this.slotSize = storedPageSize + PAGE_OVERHEAD_SIZE;
    this.logicalSize = storedLogicalSize;
    this.salt = storedSalt;
    this.generation = storedGeneration;
    this.pageKey = derived.pageKey;
    this.headerKey = derived.headerKey;
  }

  private pageOffset(pageIndex: number): number {
    return PAGE_STORE_HEADER_SIZE + pageIndex * this.slotSize;
  }

  private encryptPageSlot(pageIndex: number, plainPage: Buffer): Buffer {
    const iv = crypto.randomBytes(PAGE_IV_SIZE);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.pageKey, iv);
    cipher.setAAD(buildPageAad(this.salt, pageIndex));
    const ciphertext = Buffer.concat([cipher.update(plainPage), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const slot = Buffer.allocUnsafe(this.slotSize);
    iv.copy(slot, 0, 0, PAGE_IV_SIZE);
    ciphertext.copy(slot, PAGE_IV_SIZE, 0, this.pageSize);
    authTag.copy(slot, PAGE_IV_SIZE + this.pageSize, 0, PAGE_AUTH_TAG_SIZE);
    return slot;
  }

  private decryptPageSlot(pageIndex: number, slot: Buffer): Buffer {
    if (slot.length !== this.slotSize) {
      throw new EncryptedPageStoreIntegrityError(
        `Truncated encrypted page slot at page ${pageIndex}`,
        pageIndex,
      );
    }
    const iv = slot.subarray(0, PAGE_IV_SIZE);
    const ciphertext = slot.subarray(PAGE_IV_SIZE, PAGE_IV_SIZE + this.pageSize);
    const authTag = slot.subarray(PAGE_IV_SIZE + this.pageSize, this.slotSize);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.pageKey, iv);
      decipher.setAAD(buildPageAad(this.salt, pageIndex));
      decipher.setAuthTag(authTag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new EncryptedPageStoreIntegrityError(
        `GCM authentication failed for encrypted page ${pageIndex}`,
        pageIndex,
      );
    }
  }

  private writeSingleDirtyPageToDisk(pageIndex: number, plainPage: Buffer): number {
    const slot = this.encryptPageSlot(pageIndex, plainPage);
    const offset = this.pageOffset(pageIndex);
    fs.writeSync(this.fd, slot, 0, slot.length, offset);
    this.dirtyPages.delete(pageIndex);
    return slot.length;
  }

  private putInCache(pageIndex: number, pageBuf: Buffer): void {
    if (this.cache.has(pageIndex)) {
      this.cache.delete(pageIndex);
    }
    this.cache.set(pageIndex, pageBuf);

    while (this.cache.size > this.maxCachePages) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestBuf = this.cache.get(oldestKey);
      if (this.dirtyPages.has(oldestKey) && oldestBuf) {
        this.writeSingleDirtyPageToDisk(oldestKey, oldestBuf);
        this.totalPagesWritten += 1;
        this.headerDirty = true;
      }
      this.cache.delete(oldestKey);
    }
  }

  public getPageCount(): number {
    return Math.ceil(this.logicalSize / this.pageSize);
  }

  public getPageSize(): number {
    return this.pageSize;
  }

  public getLogicalSize(): number {
    return this.logicalSize;
  }

  public getSlotSize(): number {
    return this.slotSize;
  }

  public readPage(pageIndex: number): Buffer {
    this.assertOpen();
    if (!Number.isInteger(pageIndex) || pageIndex < 0) {
      throw new RangeError(`Invalid pageIndex ${pageIndex}`);
    }

    const cached = this.cache.get(pageIndex);
    if (cached) {
      this.cache.delete(pageIndex);
      this.cache.set(pageIndex, cached);
      return Buffer.from(cached);
    }

    const totalPages = this.getPageCount();
    if (pageIndex >= totalPages) {
      return Buffer.alloc(this.pageSize);
    }

    const slot = Buffer.allocUnsafe(this.slotSize);
    const offset = this.pageOffset(pageIndex);
    const bytesRead = fs.readSync(this.fd, slot, 0, this.slotSize, offset);
    if (bytesRead !== this.slotSize) {
      throw new EncryptedPageStoreIntegrityError(
        `Short read on encrypted page ${pageIndex}: expected ${this.slotSize} bytes, got ${bytesRead}`,
        pageIndex,
      );
    }

    const plain = this.decryptPageSlot(pageIndex, slot);
    this.pageHashes.set(pageIndex, hashPage(plain));
    this.putInCache(pageIndex, plain);
    return Buffer.from(plain);
  }

  public writePage(pageIndex: number, data: Buffer): void {
    this.assertOpen();
    if (!Number.isInteger(pageIndex) || pageIndex < 0) {
      throw new RangeError(`Invalid pageIndex ${pageIndex}`);
    }
    if (data.length > this.pageSize) {
      throw new RangeError(`Page data length ${data.length} exceeds pageSize ${this.pageSize}`);
    }

    const normalized = Buffer.alloc(this.pageSize);
    data.copy(normalized, 0, 0, data.length);

    this.dirtyPages.add(pageIndex);
    this.pageHashes.set(pageIndex, hashPage(normalized));
    this.putInCache(pageIndex, normalized);

    const minLogicalSize = pageIndex * this.pageSize + data.length;
    if (minLogicalSize > this.logicalSize) {
      this.logicalSize = minLogicalSize;
      this.headerDirty = true;
    }
  }

  public truncate(newLogicalSize: number): void {
    this.assertOpen();
    if (!Number.isInteger(newLogicalSize) || newLogicalSize < 0) {
      throw new RangeError(`Invalid logical size ${newLogicalSize}`);
    }
    const newPageCount = Math.ceil(newLogicalSize / this.pageSize);
    for (const pageIdx of Array.from(this.cache.keys())) {
      if (pageIdx >= newPageCount) {
        this.cache.delete(pageIdx);
      }
    }
    for (const pageIdx of Array.from(this.dirtyPages)) {
      if (pageIdx >= newPageCount) {
        this.dirtyPages.delete(pageIdx);
      }
    }
    for (const pageIdx of Array.from(this.pageHashes.keys())) {
      if (pageIdx >= newPageCount) {
        this.pageHashes.delete(pageIdx);
      }
    }
    if (this.logicalSize !== newLogicalSize) {
      this.logicalSize = newLogicalSize;
      this.headerDirty = true;
    }
  }

  public readAll(): Buffer {
    this.assertOpen();
    if (this.logicalSize === 0) {
      return Buffer.alloc(0);
    }
    const out = Buffer.allocUnsafe(this.logicalSize);
    const pageCount = this.getPageCount();
    for (let i = 0; i < pageCount; i += 1) {
      const page = this.readPage(i);
      const destOffset = i * this.pageSize;
      const copyLen = Math.min(this.pageSize, this.logicalSize - destOffset);
      page.copy(out, destOffset, 0, copyLen);
    }
    return out;
  }

  public writeAll(data: Buffer): EncryptedPageSyncResult {
    this.assertOpen();
    const newLogicalSize = data.length;
    const newPageCount = Math.ceil(newLogicalSize / this.pageSize);
    const oldPageCount = this.getPageCount();
    let changedPages = 0;

    for (let i = 0; i < newPageCount; i += 1) {
      const start = i * this.pageSize;
      const end = Math.min(start + this.pageSize, newLogicalSize);
      const pageBuf = Buffer.alloc(this.pageSize);
      data.copy(pageBuf, 0, start, end);
      const nextHash = hashPage(pageBuf);
      const prevHash = this.pageHashes.get(i);
      if (prevHash && prevHash.equals(nextHash)) {
        continue;
      }
      this.dirtyPages.add(i);
      this.pageHashes.set(i, nextHash);
      this.putInCache(i, pageBuf);
      changedPages += 1;
    }

    if (newPageCount < oldPageCount) {
      for (let i = newPageCount; i < oldPageCount; i += 1) {
        this.cache.delete(i);
        this.dirtyPages.delete(i);
        this.pageHashes.delete(i);
      }
    }

    if (this.logicalSize !== newLogicalSize) {
      this.logicalSize = newLogicalSize;
      this.headerDirty = true;
    }
    return {
      changedPages,
      totalPages: newPageCount,
      logicalSize: newLogicalSize,
    };
  }

  public isPageUnchangedInFile(plainFilePath: string, pageIndex: number): boolean {
    this.assertOpen();
    if (!Number.isInteger(pageIndex) || pageIndex < 0) return false;
    const prevHash = this.pageHashes.get(pageIndex);
    if (!prevHash) return false;
    if (!fs.existsSync(plainFilePath)) return false;

    const stat = fs.statSync(plainFilePath);
    const offset = pageIndex * this.pageSize;
    if (offset >= stat.size) return false;

    const expectedLen = Math.min(this.pageSize, stat.size - offset);
    const scratch = Buffer.alloc(this.pageSize);
    const srcFd = fs.openSync(plainFilePath, 'r');
    try {
      const bytesRead = readFullSync(srcFd, scratch, 0, expectedLen, offset);
      if (bytesRead < expectedLen) {
        scratch.fill(0, bytesRead);
      }
    } finally {
      fs.closeSync(srcFd);
    }
    return hashPage(scratch).equals(prevHash);
  }

  public materializeToFile(destFilePath: string, options?: { fsync?: boolean }): void {
    this.assertOpen();
    fs.mkdirSync(path.dirname(destFilePath), { recursive: true });
    const outFd = fs.openSync(destFilePath, 'w', 0o600);
    try {
      const pageCount = this.getPageCount();
      if (pageCount > 0) {
        const pagesPerChunk = Math.max(1, Math.floor(IO_CHUNK_TARGET_BYTES / this.pageSize));
        const encChunk = Buffer.allocUnsafe(pagesPerChunk * this.slotSize);
        const plainChunk = Buffer.allocUnsafe(pagesPerChunk * this.pageSize);

        for (let startPage = 0; startPage < pageCount; startPage += pagesPerChunk) {
          const count = Math.min(pagesPerChunk, pageCount - startPage);

          let needsDiskRead = false;
          for (let k = 0; k < count; k += 1) {
            if (!this.cache.has(startPage + k)) {
              needsDiskRead = true;
              break;
            }
          }

          if (needsDiskRead) {
            const expectedEncBytes = count * this.slotSize;
            const bytesRead = readFullSync(
              this.fd,
              encChunk,
              0,
              expectedEncBytes,
              this.pageOffset(startPage),
            );
            if (bytesRead !== expectedEncBytes) {
              const failedPage = startPage + Math.floor(bytesRead / this.slotSize);
              throw new EncryptedPageStoreIntegrityError(
                `Short read on encrypted page ${failedPage}: expected ${this.slotSize} bytes`,
                failedPage,
              );
            }
          }

          for (let k = 0; k < count; k += 1) {
            const pageIdx = startPage + k;
            const destOff = k * this.pageSize;
            const cached = this.cache.get(pageIdx);
            if (cached) {
              cached.copy(plainChunk, destOff, 0, this.pageSize);
              if (!this.pageHashes.has(pageIdx)) {
                this.pageHashes.set(pageIdx, hashPage(cached));
              }
            } else {
              const slotOff = k * this.slotSize;
              const plain = this.decryptPageSlot(
                pageIdx,
                encChunk.subarray(slotOff, slotOff + this.slotSize),
              );
              plain.copy(plainChunk, destOff, 0, this.pageSize);
              this.pageHashes.set(pageIdx, hashPage(plain));
            }
          }

          const fileOffset = startPage * this.pageSize;
          const writeLen = Math.min(count * this.pageSize, this.logicalSize - fileOffset);
          if (writeLen > 0) {
            writeFullSync(outFd, plainChunk, 0, writeLen, fileOffset);
          }
        }
      }
      if (options?.fsync !== false) {
        fs.fsyncSync(outFd);
      }
    } finally {
      fs.closeSync(outFd);
    }
  }

  public syncDirtyPagesFromFile(
    plainFilePath: string,
    dirtyPageIndices: Iterable<number>,
  ): EncryptedPageSyncResult {
    this.assertOpen();
    if (!fs.existsSync(plainFilePath)) {
      this.truncate(0);
      return { changedPages: 0, totalPages: 0, logicalSize: 0 };
    }
    const stat = fs.statSync(plainFilePath);
    const newLogicalSize = stat.size;
    const newPageCount = Math.ceil(newLogicalSize / this.pageSize);
    const oldPageCount = this.getPageCount();
    let changedPages = 0;

    const uniqueIndices = new Set<number>();
    for (const idx of dirtyPageIndices) {
      if (Number.isInteger(idx) && idx >= 0 && idx < newPageCount) {
        uniqueIndices.add(idx);
      }
    }
    const ordered = Array.from(uniqueIndices).sort((a, b) => a - b);

    if (ordered.length > 0) {
      const srcFd = fs.openSync(plainFilePath, 'r');
      try {
        const scratch = Buffer.allocUnsafe(this.pageSize);
        for (const pageIndex of ordered) {
          const offset = pageIndex * this.pageSize;
          const expectedLen = Math.min(this.pageSize, newLogicalSize - offset);
          const bytesRead = readFullSync(srcFd, scratch, 0, expectedLen, offset);
          if (bytesRead < this.pageSize) {
            scratch.fill(0, bytesRead);
          }
          const nextHash = hashPage(scratch);
          const prevHash = this.pageHashes.get(pageIndex);
          if (prevHash && prevHash.equals(nextHash)) {
            continue;
          }
          const pageCopy = Buffer.from(scratch);
          this.dirtyPages.add(pageIndex);
          this.pageHashes.set(pageIndex, nextHash);
          this.putInCache(pageIndex, pageCopy);
          changedPages += 1;
        }
      } finally {
        fs.closeSync(srcFd);
      }
    }

    if (newPageCount < oldPageCount) {
      for (let i = newPageCount; i < oldPageCount; i += 1) {
        this.cache.delete(i);
        this.dirtyPages.delete(i);
        this.pageHashes.delete(i);
      }
    }

    if (this.logicalSize !== newLogicalSize) {
      this.logicalSize = newLogicalSize;
      this.headerDirty = true;
    }
    return {
      changedPages,
      totalPages: newPageCount,
      logicalSize: newLogicalSize,
    };
  }

  public syncFromFile(plainFilePath: string): EncryptedPageSyncResult {
    this.assertOpen();
    if (!fs.existsSync(plainFilePath)) {
      this.truncate(0);
      return { changedPages: 0, totalPages: 0, logicalSize: 0 };
    }
    const stat = fs.statSync(plainFilePath);
    const newLogicalSize = stat.size;
    const newPageCount = Math.ceil(newLogicalSize / this.pageSize);
    const oldPageCount = this.getPageCount();
    let changedPages = 0;

    if (newPageCount > 0) {
      const pagesPerChunk = Math.max(1, Math.floor(IO_CHUNK_TARGET_BYTES / this.pageSize));
      const chunkBuf = Buffer.allocUnsafe(pagesPerChunk * this.pageSize);
      const partialScratch = Buffer.alloc(this.pageSize);

      const srcFd = fs.openSync(plainFilePath, 'r');
      try {
        for (let startPage = 0; startPage < newPageCount; startPage += pagesPerChunk) {
          const count = Math.min(pagesPerChunk, newPageCount - startPage);
          const chunkOffset = startPage * this.pageSize;
          const bytesToRead = Math.min(count * this.pageSize, newLogicalSize - chunkOffset);
          const bytesRead = readFullSync(srcFd, chunkBuf, 0, bytesToRead, chunkOffset);

          for (let k = 0; k < count; k += 1) {
            const pageIndex = startPage + k;
            const localStart = k * this.pageSize;
            const available = Math.max(0, Math.min(this.pageSize, bytesRead - localStart));
            let pageView: Buffer;
            if (available === this.pageSize) {
              pageView = chunkBuf.subarray(localStart, localStart + this.pageSize);
            } else {
              partialScratch.fill(0);
              if (available > 0) {
                chunkBuf.copy(partialScratch, 0, localStart, localStart + available);
              }
              pageView = partialScratch;
            }
            const nextHash = hashPage(pageView);
            const prevHash = this.pageHashes.get(pageIndex);
            if (prevHash && prevHash.equals(nextHash)) {
              continue;
            }
            const pageCopy = Buffer.from(pageView);
            this.dirtyPages.add(pageIndex);
            this.pageHashes.set(pageIndex, nextHash);
            this.putInCache(pageIndex, pageCopy);
            changedPages += 1;
          }
        }
      } finally {
        fs.closeSync(srcFd);
      }
    }

    if (newPageCount < oldPageCount) {
      for (let i = newPageCount; i < oldPageCount; i += 1) {
        this.cache.delete(i);
        this.dirtyPages.delete(i);
        this.pageHashes.delete(i);
      }
    }

    if (this.logicalSize !== newLogicalSize) {
      this.logicalSize = newLogicalSize;
      this.headerDirty = true;
    }
    return {
      changedPages,
      totalPages: newPageCount,
      logicalSize: newLogicalSize,
    };
  }

  public flush(): EncryptedPageFlushResult {
    this.assertOpen();
    const orderedDirty = Array.from(this.dirtyPages).sort((a, b) => a - b);
    let pagesWritten = 0;
    let bytesWritten = 0;

    for (const pageIndex of orderedDirty) {
      const pageBuf = this.cache.get(pageIndex);
      if (!pageBuf) {
        this.dirtyPages.delete(pageIndex);
        continue;
      }
      bytesWritten += this.writeSingleDirtyPageToDisk(pageIndex, pageBuf);
      pagesWritten += 1;
    }

    const expectedFileSize = PAGE_STORE_HEADER_SIZE + this.getPageCount() * this.slotSize;
    const currentFileSize = fs.fstatSync(this.fd).size;
    if (currentFileSize > expectedFileSize) {
      fs.ftruncateSync(this.fd, expectedFileSize);
    }

    if (pagesWritten > 0 || currentFileSize !== expectedFileSize || this.headerDirty) {
      this.generation += 1;
      this.writeHeaderToDisk();
      bytesWritten += PAGE_STORE_HEADER_SIZE;
      fs.fsyncSync(this.fd);
      this.headerDirty = false;
    }

    this.flushCount += 1;
    this.totalPagesWritten += pagesWritten;
    this.lastFlushPagesWritten = pagesWritten;
    this.lastFlushBytesWritten = bytesWritten;

    return {
      pagesWritten,
      bytesWritten,
      generation: this.generation,
      logicalSize: this.logicalSize,
    };
  }

  public getStats(): EncryptedPageStoreStats {
    return {
      filePath: this.filePath,
      pageSize: this.pageSize,
      slotSize: this.slotSize,
      logicalSize: this.logicalSize,
      pageCount: this.getPageCount(),
      generation: this.generation,
      cachedPages: this.cache.size,
      maxCachePages: this.maxCachePages,
      dirtyPages: this.dirtyPages.size,
      flushCount: this.flushCount,
      totalPagesWritten: this.totalPagesWritten,
      lastFlushPagesWritten: this.lastFlushPagesWritten,
      lastFlushBytesWritten: this.lastFlushBytesWritten,
      migratedFromLegacy: this.migratedFromLegacy,
    };
  }

  public close(): void {
    if (this.closed) return;
    try {
      if (this.dirtyPages.size > 0 || this.headerDirty) {
        this.flush();
      }
    } finally {
      this.closed = true;
      this.cache.clear();
      this.dirtyPages.clear();
      this.pageHashes.clear();
      fs.closeSync(this.fd);
    }
  }
}
