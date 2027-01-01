import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  closeChatsDb,
  deleteBackupRun,
  getAppSetting,
  getArtifactsDir,
  getBackupRunById,
  getChatsDb,
  getChatsDbPath,
  insertBackupRun,
  listAppSettings,
  listBackupRuns,
  setAppSetting,
  updateBackupRunStatus,
  type BackupRunKind,
  type BackupRunRecord,
} from './chatsDb';
import {
  closeLibraryDb,
  getLibraryDb,
  getLibraryDbPath,
  getLibraryEncryptionStatus,
  getLibraryFilesDir,
} from './libraryDb';
import { closeRevisionsDb, getRevisionsDb, getRevisionsDbPath } from './revisionsDb';
import {
  closeExtractionQueueStore,
  getExtractionQueueStore,
} from './extractionQueue';
import {
  closeDiscoveryAuditDb,
  getDiscoveryAuditDb,
  getDiscoveryAuditDbPath,
} from './discoveryAuditLog';
import {
  closeProjectsDb,
  getProjectsDb,
  getProjectsDbPath,
} from './projectsDb';
import {
  isRawAudioArtifactPath,
  sanitizeProjectsDbSnapshotForUnencryptedBackup,
} from './embargoExportGate';
import { clearCouncilSessionCache } from './councilEngine';
import { cancelAllPendingWorkspaceSaves, getWorkspacesRoot } from './workspaceStore';
import { atomicWriteFileSyncWithRetry, resolveSafeChildPath } from './fsAtomic';
import { buildZipArchive, extractZipArchive, type ZipEntryInput } from './zipArchive';

export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_MANIFEST_FILENAME = 'backup-manifest.json';
export const BACKUP_ENCRYPTED_MAGIC = Buffer.from('CNCLBK01', 'ascii'); // 8 bytes
const SALT_BYTES = 16;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEADER_BYTES = BACKUP_ENCRYPTED_MAGIC.length + SALT_BYTES + IV_BYTES + AUTH_TAG_BYTES;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_BYTES = 32;

export const BACKUP_SETTING_KEYS = {
  scheduleEnabled: 'backup.scheduleEnabled',
  intervalHours: 'backup.intervalHours',
  retentionCount: 'backup.retentionCount',
  targetDir: 'backup.targetDir',
} as const;

export interface BackupScheduleConfig {
  scheduleEnabled: boolean;
  intervalHours: number;
  retentionCount: number;
  targetDir: string;
}

export interface BackupManifestFileEntry {
  sha256: string;
  bytes: number;
}

export interface BackupManifest {
  formatVersion: 1;
  createdAt: string;
  dbVersions: Record<string, number>;
  includesKeys: boolean;
  includesSensitiveAudio?: boolean;
  includedFeatureTables?: string[];
  excludedSensitiveArtifacts?: string[];
  libraryEncryptionMode: string;
  files: Record<string, BackupManifestFileEntry>;
}

export interface CreateBackupOptions {
  kind?: BackupRunKind;
  targetDir?: string;
  archiveFilename?: string;
  passphrase?: string;
  includeKeys?: boolean;
  /** Opt-in to include raw interview audio and off-record rows (requires `passphrase`). */
  includeSensitiveAudio?: boolean;
  keyVaultPath?: string;
  skipRecord?: boolean;
  pruneAfter?: boolean;
}

export interface CreateBackupResult {
  run: BackupRunRecord;
  manifest: BackupManifest;
  prunedPaths: string[];
}

export interface VerifyBackupResult {
  valid: boolean;
  encrypted: boolean;
  archiveSha256: string;
  errors: string[];
  manifest: BackupManifest | null;
}

export interface RestoreBackupOptions {
  passphrase?: string;
  restoreKeys?: boolean;
  keyVaultPath?: string;
  safetyBackupDir?: string;
  allowSkipSafetyBackup?: boolean;
}

export interface RestoreBackupReceipt {
  ok: true;
  restoredAt: string;
  archivePath: string;
  safetyBackupPath: string | null;
  restoredDatabases: string[];
  restoredFiles: number;
  keysRestored: boolean;
  manifest: BackupManifest;
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function quoteSqliteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function getDefaultBackupTargetDir(): string {
  return path.join(getWorkspacesRoot(), '.backups');
}

function resolveBackupDir(rawDir?: string): string {
  const trimmed = rawDir?.trim();
  if (!trimmed) return getDefaultBackupTargetDir();
  if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
  return resolveSafeChildPath(getWorkspacesRoot(), trimmed);
}

function getExtractionDbPathSafe(): string {
  try {
    return getExtractionQueueStore().getDbPath();
  } catch {
    return path.join(getWorkspacesRoot(), 'extraction_queue.db');
  }
}

function readDbUserVersion(db: DatabaseSync): number {
  try {
    const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    return typeof row?.user_version === 'number' ? row.user_version : 0;
  } catch {
    return 0;
  }
}

function walkFilesRelativePosix(rootDir: string): Array<{ relPosix: string; absPath: string }> {
  if (!rootDir || !fs.existsSync(rootDir)) return [];
  const results: Array<{ relPosix: string; absPath: string }> = [];
  const stack: Array<{ dir: string; prefix: string }> = [{ dir: rootDir, prefix: '' }];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absPath = path.join(current.dir, entry.name);
      const relPosix = current.prefix ? `${current.prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push({ dir: absPath, prefix: relPosix });
      } else if (entry.isFile()) {
        results.push({ relPosix, absPath });
      }
    }
  }
  results.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
  return results;
}

export function isEncryptedBackupBuffer(buf: Buffer): boolean {
  if (buf.length < BACKUP_ENCRYPTED_MAGIC.length) return false;
  return buf.subarray(0, BACKUP_ENCRYPTED_MAGIC.length).equals(BACKUP_ENCRYPTED_MAGIC);
}

export function encryptBackupPayload(plaintextZip: Buffer, passphrase: string): Buffer {
  if (!passphrase || passphrase.length === 0) {
    throw new Error('Passphrase must be non-empty to encrypt a backup archive.');
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const key = crypto.scryptSync(passphrase, salt, KEY_BYTES, SCRYPT_PARAMS);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct1 = cipher.update(plaintextZip);
    const ct2 = cipher.final();
    const authTag = cipher.getAuthTag();
    const out = Buffer.allocUnsafe(HEADER_BYTES + ct1.length + ct2.length);
    let offset = 0;
    BACKUP_ENCRYPTED_MAGIC.copy(out, offset);
    offset += BACKUP_ENCRYPTED_MAGIC.length;
    salt.copy(out, offset);
    offset += SALT_BYTES;
    iv.copy(out, offset);
    offset += IV_BYTES;
    authTag.copy(out, offset);
    offset += AUTH_TAG_BYTES;
    ct1.copy(out, offset);
    if (ct2.length > 0) ct2.copy(out, offset + ct1.length);
    return out;
  } finally {
    key.fill(0);
  }
}

export function decryptBackupPayload(encryptedBuf: Buffer, passphrase: string): Buffer {
  if (!isEncryptedBackupBuffer(encryptedBuf)) {
    throw new Error('Archive does not have a valid CNCLBK01 encrypted backup header.');
  }
  if (encryptedBuf.length < HEADER_BYTES) {
    throw new Error('Encrypted backup archive is truncated or corrupted.');
  }
  if (!passphrase || passphrase.length === 0) {
    throw new Error('Passphrase is required to decrypt this backup archive.');
  }
  const saltStart = BACKUP_ENCRYPTED_MAGIC.length;
  const ivStart = saltStart + SALT_BYTES;
  const tagStart = ivStart + IV_BYTES;
  const dataStart = tagStart + AUTH_TAG_BYTES;

  const salt = encryptedBuf.subarray(saltStart, ivStart);
  const iv = encryptedBuf.subarray(ivStart, tagStart);
  const authTag = encryptedBuf.subarray(tagStart, dataStart);
  const ciphertext = encryptedBuf.subarray(dataStart);

  const key = crypto.scryptSync(passphrase, salt, KEY_BYTES, SCRYPT_PARAMS);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Decryption failed: wrong passphrase or tampered backup archive.');
  } finally {
    key.fill(0);
  }
}

export function getBackupScheduleConfig(): BackupScheduleConfig {
  const rawEnabled = getAppSetting<boolean>(BACKUP_SETTING_KEYS.scheduleEnabled);
  const rawInterval = getAppSetting<number>(BACKUP_SETTING_KEYS.intervalHours);
  const rawRetention = getAppSetting<number>(BACKUP_SETTING_KEYS.retentionCount);
  const rawDir = getAppSetting<string>(BACKUP_SETTING_KEYS.targetDir);

  const intervalHours =
    typeof rawInterval === 'number' && Number.isFinite(rawInterval)
      ? Math.max(1, Math.min(168, Math.round(rawInterval)))
      : 24;
  const retentionCount =
    typeof rawRetention === 'number' && Number.isFinite(rawRetention)
      ? Math.max(1, Math.min(100, Math.round(rawRetention)))
      : 7;

  return {
    scheduleEnabled: rawEnabled === true,
    intervalHours,
    retentionCount,
    targetDir: typeof rawDir === 'string' && rawDir.trim() ? rawDir.trim() : getDefaultBackupTargetDir(),
  };
}

export function updateBackupScheduleConfig(
  patch: Partial<BackupScheduleConfig>,
): BackupScheduleConfig {
  const current = getBackupScheduleConfig();
  const next: BackupScheduleConfig = {
    scheduleEnabled:
      typeof patch.scheduleEnabled === 'boolean'
        ? patch.scheduleEnabled
        : current.scheduleEnabled,
    intervalHours:
      typeof patch.intervalHours === 'number' && Number.isFinite(patch.intervalHours)
        ? Math.max(1, Math.min(168, Math.round(patch.intervalHours)))
        : current.intervalHours,
    retentionCount:
      typeof patch.retentionCount === 'number' && Number.isFinite(patch.retentionCount)
        ? Math.max(1, Math.min(100, Math.round(patch.retentionCount)))
        : current.retentionCount,
    targetDir:
      typeof patch.targetDir === 'string' && patch.targetDir.trim()
        ? resolveBackupDir(patch.targetDir)
        : current.targetDir,
  };

  setAppSetting(BACKUP_SETTING_KEYS.scheduleEnabled, next.scheduleEnabled);
  setAppSetting(BACKUP_SETTING_KEYS.intervalHours, next.intervalHours);
  setAppSetting(BACKUP_SETTING_KEYS.retentionCount, next.retentionCount);
  setAppSetting(BACKUP_SETTING_KEYS.targetDir, next.targetDir);

  if (schedulerActive) {
    rescheduleBackupTimer();
  }
  return next;
}

function makeTimestampSlug(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function snapshotSqliteDb(db: DatabaseSync, destPath: string): Buffer {
  fs.rmSync(destPath, { force: true });
  db.exec(`VACUUM INTO ${quoteSqliteString(destPath)};`);
  return fs.readFileSync(destPath);
}

/**
 * Deletes oldest scheduled backups beyond `retentionCount`, leaving manual backups untouched.
 */
export function pruneScheduledBackups(retentionCount: number): string[] {
  const limit = Math.max(1, Math.min(100, Math.round(retentionCount)));
  const scheduled = listBackupRuns({ kind: 'scheduled', limit: 500 }).filter(
    (r) => r.status !== 'failed',
  );
  if (scheduled.length <= limit) return [];

  const toPrune = scheduled.slice(limit);
  const prunedPaths: string[] = [];
  for (const run of toPrune) {
    if (run.archivePath && fs.existsSync(run.archivePath)) {
      try {
        fs.rmSync(run.archivePath, { force: true });
        prunedPaths.push(run.archivePath);
      } catch {
        // leave file path reported only if removed
      }
    }
    deleteBackupRun(run.id);
  }
  return prunedPaths;
}

/**
 * Creates a full consistent local backup archive of Council's 5 SQLite DBs,
 * artifact blobs, library files, and non-secret settings using `VACUUM INTO`.
 * Excludes API keys (`provider_keys.json`) strictly by default; requires both
 * `includeKeys: true` AND a non-empty `passphrase` to include keys.
 */
export function createFullBackup(options: CreateBackupOptions = {}): CreateBackupResult {
  const kind: BackupRunKind = options.kind ?? 'manual';
  const includeKeys = options.includeKeys === true;
  const includeSensitiveAudio = options.includeSensitiveAudio === true;
  const passphrase = typeof options.passphrase === 'string' && options.passphrase.length > 0
    ? options.passphrase
    : undefined;

  if (includeKeys && !passphrase) {
    throw new Error(
      'Including API keys (provider_keys.json) in a backup requires an encryption passphrase.',
    );
  }
  if (includeSensitiveAudio && !passphrase) {
    throw new Error(
      'Including raw interview audio or off-record segments in a backup requires an encryption passphrase.',
    );
  }

  const scheduleCfg = getBackupScheduleConfig();
  const targetDir = resolveBackupDir(options.targetDir ?? scheduleCfg.targetDir);
  fs.mkdirSync(targetDir, { recursive: true });

  const now = new Date();
  const createdAt = now.toISOString();
  const ext = passphrase ? '.council-backup.enc' : '.council-backup.zip';
  const defaultName = `council-backup-${kind}-${makeTimestampSlug(now)}-${crypto.randomBytes(3).toString('hex')}${ext}`;
  const rawName = options.archiveFilename?.trim() || defaultName;
  const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]+/g, '-');
  const archivePath = resolveSafeChildPath(targetDir, safeName);

  const stageDir = fs.mkdtempSync(path.join(targetDir, '.stage-'));
  const manifestFiles: Record<string, BackupManifestFileEntry> = {};
  const zipEntries: ZipEntryInput[] = [];
  const dbVersions: Record<string, number> = {};
  const includedFeatureTables: string[] = [];
  const excludedSensitiveArtifacts: string[] = [];

  const addEntry = (zipPath: string, raw: Buffer | string, store?: boolean) => {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
    manifestFiles[zipPath] = {
      sha256: sha256Buffer(buf),
      bytes: buf.length,
    };
    zipEntries.push({ name: zipPath, data: buf, mtime: now, store });
  };

  try {
    const libEncStatus = getLibraryEncryptionStatus();

    const dbSpecs: Array<{ name: string; archiveName: string; open: () => DatabaseSync }> = [
      { name: 'chats.db', archiveName: 'db/chats.db', open: () => getChatsDb() },
      { name: 'library.db', archiveName: 'db/library.db', open: () => getLibraryDb() },
      { name: 'revisions.db', archiveName: 'db/revisions.db', open: () => getRevisionsDb() },
      {
        name: 'extraction_queue.db',
        archiveName: 'db/extraction_queue.db',
        open: () => getExtractionQueueStore().getDb(),
      },
      {
        name: 'discovery-audit.db',
        archiveName: 'db/discovery-audit.db',
        open: () => getDiscoveryAuditDb(),
      },
    ];

    for (const spec of dbSpecs) {
      const db = spec.open();
      dbVersions[spec.name] = readDbUserVersion(db);
      const snapPath = path.join(stageDir, spec.name);
      const snapBytes = snapshotSqliteDb(db, snapPath);
      addEntry(spec.archiveName, snapBytes);
    }

    // Include projects.db (all scholarly feature tables) whenever initialized on disk
    const projectsDbPath = getProjectsDbPath();
    if (projectsDbPath && projectsDbPath !== ':memory:' && fs.existsSync(projectsDbPath)) {
      const projectsDb = getProjectsDb();
      dbVersions['projects.db'] = readDbUserVersion(projectsDb);
      const tableRows = projectsDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name ASC",
        )
        .all() as Array<{ name: string }>;
      for (const row of tableRows) {
        includedFeatureTables.push(row.name);
      }
      const projectsSnapPath = path.join(stageDir, 'projects.db');
      snapshotSqliteDb(projectsDb, projectsSnapPath);
      if (!includeSensitiveAudio) {
        const sanitized = sanitizeProjectsDbSnapshotForUnencryptedBackup(projectsSnapPath);
        if (sanitized.removedRows > 0) {
          excludedSensitiveArtifacts.push(
            `projects.db:off_record_rows(${sanitized.removedRows})`,
          );
        }
      }
      addEntry('db/projects.db', fs.readFileSync(projectsSnapPath));
    }

    // Content-addressed .artifacts blobs (excluding raw interview audio unless encrypted opt-in)
    const artifactsDir = getArtifactsDir();
    for (const file of walkFilesRelativePosix(artifactsDir)) {
      if (!includeSensitiveAudio && isRawAudioArtifactPath(file.relPosix)) {
        excludedSensitiveArtifacts.push(`artifacts/${file.relPosix}`);
        continue;
      }
      addEntry(`artifacts/${file.relPosix}`, fs.readFileSync(file.absPath));
    }

    // Uploaded library files (excluding raw interview audio unless encrypted opt-in)
    const libraryFilesDir = getLibraryFilesDir();
    for (const file of walkFilesRelativePosix(libraryFilesDir)) {
      if (!includeSensitiveAudio && isRawAudioArtifactPath(file.relPosix)) {
        excludedSensitiveArtifacts.push(`library/files/${file.relPosix}`);
        continue;
      }
      addEntry(`library/files/${file.relPosix}`, fs.readFileSync(file.absPath));
    }

    // Non-secret settings snapshot
    const appSettings = listAppSettings();
    addEntry(
      'settings/app_settings.json',
      `${JSON.stringify(appSettings, null, 2)}\n`,
    );
    const modelPrefsPath = path.join(getWorkspacesRoot(), 'model_prefs.json');
    if (fs.existsSync(modelPrefsPath)) {
      addEntry('settings/model_prefs.json', fs.readFileSync(modelPrefsPath));
    }

    // Strictly opt-in API key backup (only allowed when encrypted)
    let keysIncluded = false;
    if (includeKeys && passphrase) {
      const keyVaultPath = options.keyVaultPath
        ? path.resolve(options.keyVaultPath)
        : path.join(getWorkspacesRoot(), 'provider_keys.json');
      if (fs.existsSync(keyVaultPath)) {
        addEntry('secrets/provider_keys.json', fs.readFileSync(keyVaultPath));
        keysIncluded = true;
      }
    }

    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt,
      dbVersions,
      includesKeys: keysIncluded,
      ...(includeSensitiveAudio ? { includesSensitiveAudio: true } : {}),
      ...(includedFeatureTables.length > 0 ? { includedFeatureTables } : {}),
      ...(excludedSensitiveArtifacts.length > 0 ? { excludedSensitiveArtifacts } : {}),
      libraryEncryptionMode: libEncStatus.mode,
      files: manifestFiles,
    };

    zipEntries.push({
      name: BACKUP_MANIFEST_FILENAME,
      data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
      mtime: now,
    });

    const zipBuf = buildZipArchive(zipEntries);
    const finalBuf = passphrase ? encryptBackupPayload(zipBuf, passphrase) : zipBuf;
    atomicWriteFileSyncWithRetry(archivePath, finalBuf);

    const archiveSha256 = sha256Buffer(finalBuf);
    const run: BackupRunRecord = options.skipRecord
      ? {
          id: `bkp-unrecorded-${crypto.randomBytes(4).toString('hex')}`,
          kind,
          archivePath,
          encrypted: Boolean(passphrase),
          includesKeys: keysIncluded,
          sizeBytes: finalBuf.length,
          sha256: archiveSha256,
          status: 'completed',
          manifest: manifest as unknown as Record<string, unknown>,
          errorMessage: null,
          createdAt,
        }
      : insertBackupRun({
          kind,
          archivePath,
          encrypted: Boolean(passphrase),
          includesKeys: keysIncluded,
          sizeBytes: finalBuf.length,
          sha256: archiveSha256,
          status: 'completed',
          manifest: manifest as unknown as Record<string, unknown>,
          createdAt,
        });

    const prunedPaths =
      !options.skipRecord && (options.pruneAfter ?? kind === 'scheduled')
        ? pruneScheduledBackups(scheduleCfg.retentionCount)
        : [];

    return { run, manifest, prunedPaths };
  } catch (err) {
    if (!options.skipRecord) {
      const msg = err instanceof Error ? err.message : String(err);
      try {
        insertBackupRun({
          kind,
          archivePath,
          encrypted: Boolean(passphrase),
          includesKeys: false,
          sizeBytes: 0,
          sha256: '',
          status: 'failed',
          manifest: {},
          errorMessage: msg,
          createdAt,
        });
      } catch {
        // ignore secondary DB error
      }
    }
    throw err;
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function parseAndValidateManifest(raw: Buffer): { manifest: BackupManifest | null; errors: string[] } {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    return { manifest: null, errors: ['backup-manifest.json is not valid JSON.'] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { manifest: null, errors: ['backup-manifest.json must be a JSON object.'] };
  }
  const obj = parsed as Partial<BackupManifest>;
  if (obj.formatVersion !== BACKUP_FORMAT_VERSION) {
    errors.push(`Unsupported backup formatVersion: ${String(obj.formatVersion)} (expected ${BACKUP_FORMAT_VERSION}).`);
  }
  if (typeof obj.createdAt !== 'string' || !obj.createdAt.trim()) {
    errors.push('backup-manifest.json is missing createdAt.');
  }
  if (!obj.dbVersions || typeof obj.dbVersions !== 'object' || Array.isArray(obj.dbVersions)) {
    errors.push('backup-manifest.json is missing dbVersions.');
  }
  if (!obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) {
    errors.push('backup-manifest.json is missing files map.');
  }
  if (errors.length > 0) {
    return { manifest: null, errors };
  }
  return {
    manifest: {
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: obj.createdAt!,
      dbVersions: obj.dbVersions!,
      includesKeys: Boolean(obj.includesKeys),
      ...(obj.includesSensitiveAudio === true ? { includesSensitiveAudio: true } : {}),
      ...(Array.isArray(obj.includedFeatureTables)
        ? { includedFeatureTables: obj.includedFeatureTables.filter((t): t is string => typeof t === 'string') }
        : {}),
      ...(Array.isArray(obj.excludedSensitiveArtifacts)
        ? {
            excludedSensitiveArtifacts: obj.excludedSensitiveArtifacts.filter(
              (a): a is string => typeof a === 'string',
            ),
          }
        : {}),
      libraryEncryptionMode:
        typeof obj.libraryEncryptionMode === 'string' ? obj.libraryEncryptionMode : 'plaintext',
      files: obj.files!,
    },
    errors: [],
  };
}

interface VerifiedBackupWithEntries {
  result: VerifyBackupResult;
  entries: Map<string, Buffer> | null;
  archiveSizeBytes: number;
}

function verifyFullBackupInternal(
  archivePath: string,
  passphrase?: string,
  recordRunId?: string,
  retainEntries = false,
): VerifiedBackupWithEntries {
  const resolved = path.resolve(archivePath);
  if (!fs.existsSync(resolved)) {
    return {
      result: {
        valid: false,
        encrypted: false,
        archiveSha256: '',
        errors: [`Backup archive not found: ${resolved}`],
        manifest: null,
      },
      entries: null,
      archiveSizeBytes: 0,
    };
  }

  let rawBuf: Buffer | null = fs.readFileSync(resolved);
  const archiveSizeBytes = rawBuf.length;
  const archiveSha256 = sha256Buffer(rawBuf);
  const encrypted = isEncryptedBackupBuffer(rawBuf);
  let zipBuf: Buffer | null = rawBuf;

  if (encrypted) {
    try {
      zipBuf = decryptBackupPayload(rawBuf, passphrase ?? '');
    } catch (err) {
      return {
        result: {
          valid: false,
          encrypted: true,
          archiveSha256,
          errors: [err instanceof Error ? err.message : 'Failed to decrypt backup archive.'],
          manifest: null,
        },
        entries: null,
        archiveSizeBytes,
      };
    }
    // Release encrypted buffer promptly so peak RAM stays low during ZIP extraction.
    rawBuf = null;
  }

  let entries: Map<string, Buffer>;
  try {
    entries = extractZipArchive(zipBuf);
  } catch (err) {
    return {
      result: {
        valid: false,
        encrypted,
        archiveSha256,
        errors: [err instanceof Error ? err.message : 'Failed to extract backup ZIP archive.'],
        manifest: null,
      },
      entries: null,
      archiveSizeBytes,
    };
  }
  // Release ZIP buffer immediately after extracting entry buffers.
  zipBuf = null;
  rawBuf = null;

  const manifestBuf = entries.get(BACKUP_MANIFEST_FILENAME);
  if (!manifestBuf) {
    return {
      result: {
        valid: false,
        encrypted,
        archiveSha256,
        errors: [`Missing required ${BACKUP_MANIFEST_FILENAME} in backup archive.`],
        manifest: null,
      },
      entries: null,
      archiveSizeBytes,
    };
  }

  const { manifest, errors } = parseAndValidateManifest(manifestBuf);
  if (!manifest) {
    return {
      result: { valid: false, encrypted, archiveSha256, errors, manifest: null },
      entries: null,
      archiveSizeBytes,
    };
  }

  for (const [filePath, meta] of Object.entries(manifest.files)) {
    const fileBuf = entries.get(filePath);
    if (!fileBuf) {
      errors.push(`Manifest entry missing from archive: ${filePath}`);
      continue;
    }
    if (!meta || typeof meta.sha256 !== 'string' || typeof meta.bytes !== 'number') {
      errors.push(`Invalid manifest metadata for entry: ${filePath}`);
      continue;
    }
    const actualSha = sha256Buffer(fileBuf);
    if (actualSha !== meta.sha256) {
      errors.push(`SHA-256 mismatch for "${filePath}": expected ${meta.sha256}, computed ${actualSha}`);
    }
    if (fileBuf.length !== meta.bytes) {
      errors.push(`Byte size mismatch for "${filePath}": expected ${meta.bytes}, actual ${fileBuf.length}`);
    }
  }

  for (const entryPath of entries.keys()) {
    if (entryPath !== BACKUP_MANIFEST_FILENAME && !manifest.files[entryPath]) {
      errors.push(`Unmanifested file found in backup archive: ${entryPath}`);
    }
  }

  const valid = errors.length === 0;
  if (valid && recordRunId) {
    updateBackupRunStatus(recordRunId, 'verified', null);
  }
  return {
    result: { valid, encrypted, archiveSha256, errors, manifest },
    entries: valid && retainEntries ? entries : null,
    archiveSizeBytes,
  };
}

/**
 * Verifies a full backup archive: decrypts if encrypted (`CNCLBK01`), validates
 * `backup-manifest.json` and recomputes SHA-256 + byte length of every file.
 */
export function verifyFullBackup(
  archivePath: string,
  passphrase?: string,
  recordRunId?: string,
): VerifyBackupResult {
  return verifyFullBackupInternal(archivePath, passphrase, recordRunId, false).result;
}

function peekArchiveHeaderEncrypted(resolved: string): { exists: boolean; encrypted: boolean; sizeBytes: number } {
  if (!fs.existsSync(resolved)) {
    return { exists: false, encrypted: false, sizeBytes: 0 };
  }
  const stat = fs.statSync(resolved);
  const head = Buffer.alloc(BACKUP_ENCRYPTED_MAGIC.length);
  const fd = fs.openSync(resolved, 'r');
  try {
    const bytesRead = fs.readSync(fd, head, 0, head.length, 0);
    const encrypted = bytesRead === head.length && head.equals(BACKUP_ENCRYPTED_MAGIC);
    return { exists: true, encrypted, sizeBytes: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function removeSqliteSidecars(dbPath: string): void {
  if (!dbPath || dbPath === ':memory:') return;
  for (const suffix of ['-wal', '-shm', '-journal']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

/**
 * Verifies archive integrity in a single pass (no redundant read/decrypt/extract),
 * creates a pre-restore safety snapshot before loading the restore archive into RAM
 * (cleaning up the safety snapshot if verification fails), closes all 5 SQLite DB
 * handles cleanly, restores files atomically (skipping `secrets/provider_keys.json`
 * unless `restoreKeys: true`), and reopens DBs.
 */
export function restoreFullBackup(
  archivePath: string,
  options: RestoreBackupOptions = {},
): RestoreBackupReceipt {
  if (restoreInProgress) {
    throw new Error('A backup restore is already in progress.');
  }
  if (schedulerTickRunning) {
    throw new Error('Cannot restore while a scheduled backup is running. Try again shortly.');
  }
  restoreInProgress = true;
  try {
    return restoreFullBackupInner(archivePath, options);
  } finally {
    restoreInProgress = false;
  }
}

function restoreFullBackupInner(
  archivePath: string,
  options: RestoreBackupOptions = {},
): RestoreBackupReceipt {
  const resolved = path.resolve(archivePath);

  // Fast pre-flight checks before allocating safety backup or decrypting restore archive
  const peek = peekArchiveHeaderEncrypted(resolved);
  if (!peek.exists) {
    throw new Error(`Backup verification failed; restore aborted. Backup archive not found: ${resolved}`);
  }
  if (peek.encrypted && (!options.passphrase || options.passphrase.length === 0)) {
    throw new Error(
      'Backup verification failed; restore aborted. Passphrase is required to decrypt this backup archive.',
    );
  }

  const libEnc = getLibraryEncryptionStatus();
  if (libEnc.mode === 'page-store') {
    throw new Error(
      'Automatic restore is disabled while library.db uses encrypted page-store mode. Disable encrypted page-store or restore manually with matching vault key.',
    );
  }

  // Create pre-restore safety snapshot BEFORE loading the restore archive into memory
  // so peak RAM is max(safetyBackup, restoreArchive) rather than their sum.
  // If verification fails below, the unneeded safety snapshot is deleted cleanly.
  let safetyBackupPath: string | null = null;
  if (!options.allowSkipSafetyBackup) {
    try {
      const safety = createFullBackup({
        kind: 'manual',
        targetDir: options.safetyBackupDir ?? getBackupScheduleConfig().targetDir,
        archiveFilename: `pre-restore-${makeTimestampSlug()}.council-backup.zip`,
        includeKeys: false,
        skipRecord: true,
      });
      safetyBackupPath = safety.run.archivePath;
    } catch (err) {
      throw new Error(
        `Restore aborted: failed to create pre-restore safety snapshot (${err instanceof Error ? err.message : String(err)}). Free disk space or pass allowSkipSafetyBackup: true to override.`,
      );
    }
  }

  // Single-pass read + decrypt + ZIP extract + manifest/SHA-256 verification
  const verified = verifyFullBackupInternal(resolved, options.passphrase, undefined, true);
  const verification = verified.result;
  if (!verification.valid || !verification.manifest || !verified.entries) {
    if (safetyBackupPath) {
      try {
        fs.rmSync(safetyBackupPath, { force: true });
      } catch {
        // best-effort cleanup
      }
    }
    throw new Error(
      `Backup verification failed; restore aborted. ${verification.errors.join(' ')}`,
    );
  }

  const entries = verified.entries;
  const archiveSizeBytes = verified.archiveSizeBytes;

  const dbTargets: Record<string, string> = {
    'db/chats.db': getChatsDbPath(),
    'db/library.db': getLibraryDbPath(),
    'db/revisions.db': getRevisionsDbPath(),
    'db/extraction_queue.db': getExtractionDbPathSafe(),
    'db/discovery-audit.db': getDiscoveryAuditDbPath(),
    'db/projects.db': getProjectsDbPath(),
  };

  // Capture dirs before closing handles
  const artifactsDir = getArtifactsDir();
  const libraryFilesDir = getLibraryFilesDir();
  const workspacesRoot = getWorkspacesRoot();
  const keyVaultPath = options.keyVaultPath
    ? path.resolve(options.keyVaultPath)
    : path.join(workspacesRoot, 'provider_keys.json');

  // Cancel any pending debounced workspace saves before closing SQLite handles
  cancelAllPendingWorkspaceSaves();
  // Close all SQLite DB handles cleanly
  clearCouncilSessionCache();
  closeLibraryDb();
  closeRevisionsDb();
  closeExtractionQueueStore();
  closeDiscoveryAuditDb();
  closeProjectsDb();
  closeChatsDb();

  const restoredDatabases: string[] = [];
  let restoredFiles = 0;
  let keysRestored = false;

  const hadProjectsDb = entries.has('db/projects.db');
  try {
    for (const [archiveName, destPath] of Object.entries(dbTargets)) {
      const dbBuf = entries.get(archiveName);
      if (!dbBuf || !destPath || destPath === ':memory:') continue;
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      removeSqliteSidecars(destPath);
      atomicWriteFileSyncWithRetry(destPath, dbBuf);
      entries.delete(archiveName);
      restoredDatabases.push(path.basename(destPath));
      restoredFiles += 1;
    }

    for (const [entryPath, data] of entries.entries()) {
      entries.delete(entryPath);
      if (entryPath === BACKUP_MANIFEST_FILENAME || entryPath.startsWith('db/')) {
        continue;
      }
      if (entryPath.startsWith('artifacts/')) {
        const rel = entryPath.slice('artifacts/'.length);
        const target = resolveSafeChildPath(artifactsDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        atomicWriteFileSyncWithRetry(target, data);
        restoredFiles += 1;
      } else if (entryPath.startsWith('library/files/')) {
        const rel = entryPath.slice('library/files/'.length);
        const target = resolveSafeChildPath(libraryFilesDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        atomicWriteFileSyncWithRetry(target, data);
        restoredFiles += 1;
      } else if (entryPath === 'settings/model_prefs.json') {
        const target = resolveSafeChildPath(workspacesRoot, 'model_prefs.json');
        atomicWriteFileSyncWithRetry(target, data);
        restoredFiles += 1;
      } else if (entryPath === 'secrets/provider_keys.json') {
        if (options.restoreKeys === true) {
          fs.mkdirSync(path.dirname(keyVaultPath), { recursive: true });
          atomicWriteFileSyncWithRetry(keyVaultPath, data, { mode: 0o600 });
          keysRestored = true;
          restoredFiles += 1;
        }
      }
    }
  } finally {
    // Reopen all DBs cleanly (running any pending migrations forward if restoring older snapshot)
    getChatsDb();
    getLibraryDb();
    getRevisionsDb();
    getExtractionQueueStore();
    getDiscoveryAuditDb();
    if (hadProjectsDb || fs.existsSync(getProjectsDbPath())) {
      getProjectsDb();
    }
    clearCouncilSessionCache();
  }

  const restoredAt = new Date().toISOString();
  // Record restoration event in the restored chats.db
  const existingRun = listBackupRuns({ limit: 500 }).find(
    (r) => path.resolve(r.archivePath) === resolved,
  );
  if (existingRun) {
    updateBackupRunStatus(existingRun.id, 'restored', null);
  } else {
    insertBackupRun({
      kind: 'manual',
      archivePath: resolved,
      encrypted: verification.encrypted,
      includesKeys: verification.manifest.includesKeys,
      sizeBytes: archiveSizeBytes,
      sha256: verification.archiveSha256,
      status: 'restored',
      manifest: verification.manifest as unknown as Record<string, unknown>,
      createdAt: restoredAt,
    });
  }

  return {
    ok: true,
    restoredAt,
    archivePath: resolved,
    safetyBackupPath,
    restoredDatabases,
    restoredFiles,
    keysRestored,
    manifest: verification.manifest,
  };
}

export function getBackupRunStatus(id: string): BackupRunRecord | null {
  return getBackupRunById(id);
}

// ---------------------------------------------------------------------------
// Periodic Scheduler (.unref() timer, safe shutdown)
// ---------------------------------------------------------------------------

let schedulerTimer: NodeJS.Timeout | null = null;
let schedulerActive = false;
let schedulerTickRunning = false;
let restoreInProgress = false;

function runScheduledBackupTick(): void {
  if (schedulerTickRunning || restoreInProgress) return;
  let cfg: BackupScheduleConfig;
  try {
    cfg = getBackupScheduleConfig();
  } catch {
    return;
  }
  if (!cfg.scheduleEnabled) return;

  schedulerTickRunning = true;
  try {
    const result = createFullBackup({
      kind: 'scheduled',
      targetDir: cfg.targetDir,
      includeKeys: false,
      pruneAfter: true,
    });
    const verification = verifyFullBackup(result.run.archivePath, undefined, result.run.id);
    if (!verification.valid) {
      updateBackupRunStatus(
        result.run.id,
        'failed',
        `Post-backup verification failed: ${verification.errors.join(' ')}`,
      );
    }
  } catch (err) {
    console.error('[backup] Scheduled local backup failed:', err instanceof Error ? err.message : err);
  } finally {
    schedulerTickRunning = false;
  }
}

function rescheduleBackupTimer(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  if (!schedulerActive) return;

  let cfg: BackupScheduleConfig;
  try {
    cfg = getBackupScheduleConfig();
  } catch {
    return;
  }
  if (!cfg.scheduleEnabled) return;

  const intervalMs = Math.max(60_000, cfg.intervalHours * 60 * 60 * 1000);
  schedulerTimer = setInterval(() => {
    runScheduledBackupTick();
  }, intervalMs);
  schedulerTimer.unref?.();
}

export function startBackupScheduler(): void {
  schedulerActive = true;
  rescheduleBackupTimer();
}

export function stopBackupScheduler(): void {
  schedulerActive = false;
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

export function isBackupSchedulerActive(): boolean {
  return schedulerActive;
}
