import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getChatsDb, getChatsDbPath, getArtifactsDir } from './chatsDb';
import {
  deleteLibraryDocument,
  getLibraryDb,
  getLibraryDbPath,
  getLibraryEncryptionStatus,
  getLibraryFilesDir,
} from './libraryDb';
import { getRevisionsDbPath } from './revisionsDb';
import { getExtractionQueueStore } from './extractionQueue';
import { getDiscoveryAuditDbPath } from './discoveryAuditLog';
import {
  getProviderKeyDefinition,
  listProviderKeySummaries,
} from './providerKeyStore';
import { getCouncilDir, getWorkspacesRoot } from './workspaceStore';
import { removeCouncilSession } from './councilEngine';
import { clearSessionUsageCache } from './costLedger';
import { clearAllFastCaches } from './fastCache';
import { llmResponseCache } from './engine/llmResponseCache';
import { validateSafeSlug } from '../src/council/protocol';
import { resolveSafeChildPath } from './fsAtomic';

export interface TableInventoryEntry {
  name: string;
  rowCount: number;
  note?: string;
}

export interface DatabaseInventoryEntry {
  name: string;
  path: string;
  exists: boolean;
  byteSize: number;
  walBytes: number;
  shmBytes: number;
  userVersion: number;
  encryption: {
    encrypted: boolean;
    mode: string;
  };
  totalRows: number;
  tables: TableInventoryEntry[];
  error?: string;
}

export interface ProviderInventoryEntry {
  id: string;
  name: string;
  category: 'llm' | 'search' | 'speech';
  configured: boolean;
  source: string;
  baseUrl?: string;
}

export interface DataInventoryReport {
  generatedAt: string;
  workspacesRoot: string;
  databases: DatabaseInventoryEntry[];
  artifactStore: {
    path: string;
    fileCount: number;
    totalBytes: number;
  };
  libraryFiles: {
    path: string;
    fileCount: number;
    totalBytes: number;
  };
  workspaces: {
    totalDirs: number;
    totalFiles: number;
    totalBytes: number;
    items: Array<{
      councilId: string;
      fileCount: number;
      totalBytes: number;
    }>;
  };
  encryption: {
    libraryEncrypted: boolean;
    libraryMode: string;
    keyStoreConfigured: boolean;
    envFlags: {
      encryptLibrary: boolean;
      encryptWorkspace: boolean;
      customDbKey: boolean;
    };
  };
  providers: {
    cloud: ProviderInventoryEntry[];
    local: ProviderInventoryEntry[];
  };
  totals: {
    totalBytes: number;
    totalDbBytes: number;
    totalFileBytes: number;
    totalDbRows: number;
    configuredCloudProviders: number;
    configuredLocalProviders: number;
  };
}

export interface ProjectWipePreview {
  councilId: string;
  exists: boolean;
  title: string | null;
  chatsDbRows: Record<string, number>;
  chatsDbTotalRows: number;
  revisionsDbRows: number;
  extractionQueueRows: number;
  discoveryAuditRows: number;
  researchAlertsRows: number;
  researchAlertHitsRows: number;
  piiAuditEventsRows: number;
  artifactBlobsUnreferenced: number;
  workspaceDirExists: boolean;
  workspaceFileCount: number;
  workspaceBytes: number;
  exclusiveLibraryDocs: Array<{ id: string; title: string }>;
  exclusiveLibraryDocCount: number;
  sharedLibraryDocCount: number;
  totalRowsToRemove: number;
}

export interface WipeProjectReport {
  wipedCouncilId: string;
  wipedAt: string;
  removedDbRows: {
    chatsDb: Record<string, number>;
    revisionsDb: number;
    extractionQueueDb: number;
    discoveryAuditDb: number;
    libraryResearchAlerts: number;
    libraryResearchAlertHits: number;
    libraryCouncilDocLinks: number;
    piiAuditEvents: number;
    total: number;
  };
  removedArtifactBlobs: number;
  removedWorkspaceDir: boolean;
  removedWorkspaceBytes: number;
  removedExclusiveLibraryDocs: number;
  preservedSharedLibraryDocs: number;
  purgedCaches: string[];
  verifiedClean: boolean;
  remainingCheck: {
    chatsSessions: number;
    revisions: number;
    extractionJobs: number;
    discoveryRuns: number;
    researchAlerts: number;
    piiAuditEvents: number;
    workspaceDirExists: boolean;
  };
}

const TABLE_NOTES: Record<string, string> = {
  pii_audit_events: 'Redacted counts & typed placeholder preview only; never stores raw secrets or PII.',
  claim_reviews: 'Claim-level reviewer decisions (approved, rejected, needs_revision) feeding later drafts.',
  research_protocols: 'Versioned reproducible research protocols (queries, databases, criteria, models, redacted prompt hashes).',
  protocol_runs: 'Protocol execution snapshots and drift diffs comparing re-runs against baseline runs.',
  report_comments: 'Local review comments, inline suggestions, threads, and resolve/accept status.',
  backup_runs: 'Full backup, scheduled snapshot, and project bundle metadata (SHA-256, encryption, key flag).',
  sync_targets: 'Configured local Obsidian vault and Overleaf Git sync targets and last run telemetry.',
  research_alerts: 'May hold user query text (council_id scoped or global NULL).',
  research_alert_hits: 'Alert discovery hits linked to research_alerts (cascades on alert delete).',
  citation_graph_nodes: 'Shared OpenAlex/Crossref citation graph nodes cached locally.',
  citation_graph_edges: 'Shared citation graph edges (cites, cited_by, related, co_cited).',
  run_step_traces: 'Redacted execution step traces (tokens, latency, cost, status).',
  app_settings: 'Namespaced local settings (reliability, routing, cache, privacy, alerts).',
};

function safeFileSize(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

function measureDirRecursive(dirPath: string): { fileCount: number; totalBytes: number } {
  if (!dirPath || !fs.existsSync(dirPath)) {
    return { fileCount: 0, totalBytes: 0 };
  }
  let fileCount = 0;
  let totalBytes = 0;
  const stack: string[] = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) {
          stack.push(fullPath);
        } else if (entry.isFile()) {
          const st = fs.statSync(fullPath);
          fileCount += 1;
          totalBytes += st.size;
        }
      } catch {
        // ignore unreadable entries
      }
    }
  }
  return { fileCount, totalBytes };
}

function inspectDatabaseInventory(
  name: string,
  dbPath: string,
  encryption: { encrypted: boolean; mode: string },
): DatabaseInventoryEntry {
  if (!dbPath || dbPath === ':memory:') {
    return {
      name,
      path: dbPath || ':memory:',
      exists: dbPath === ':memory:',
      byteSize: 0,
      walBytes: 0,
      shmBytes: 0,
      userVersion: 0,
      encryption,
      totalRows: 0,
      tables: [],
    };
  }
  const exists = fs.existsSync(dbPath);
  if (!exists) {
    return {
      name,
      path: path.basename(dbPath),
      exists: false,
      byteSize: 0,
      walBytes: 0,
      shmBytes: 0,
      userVersion: 0,
      encryption,
      totalRows: 0,
      tables: [],
    };
  }

  const byteSize = safeFileSize(dbPath);
  const walBytes = safeFileSize(`${dbPath}-wal`);
  const shmBytes = safeFileSize(`${dbPath}-shm`);
  let userVersion = 0;
  const tables: TableInventoryEntry[] = [];
  let totalRows = 0;
  let conn: DatabaseSync | null = null;
  try {
    conn = new DatabaseSync(dbPath, { readOnly: true });
    const uvRow = conn.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    userVersion = typeof uvRow?.user_version === 'number' ? uvRow.user_version : 0;
    const rawTables = conn
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name NOT LIKE 'sqlite_%'
           AND name NOT LIKE '%_fts_data'
           AND name NOT LIKE '%_fts_idx'
           AND name NOT LIKE '%_fts_content'
           AND name NOT LIKE '%_fts_docsize'
           AND name NOT LIKE '%_fts_config'
         ORDER BY name ASC`,
      )
      .all() as Array<{ name: string }>;

    for (const row of rawTables) {
      const tbl = row.name;
      const quoted = `"${tbl.replace(/"/g, '""')}"`;
      let count = 0;
      try {
        const countRow = conn
          .prepare(`SELECT COUNT(*) AS cnt FROM ${quoted}`)
          .get() as { cnt?: number } | undefined;
        count = Number(countRow?.cnt ?? 0);
      } catch {
        count = 0;
      }
      totalRows += count;
      const note = TABLE_NOTES[tbl];
      tables.push({
        name: tbl,
        rowCount: count,
        ...(note ? { note } : {}),
      });
    }

    return {
      name,
      path: path.basename(dbPath),
      exists: true,
      byteSize,
      walBytes,
      shmBytes,
      userVersion,
      encryption,
      totalRows,
      tables,
    };
  } catch (err) {
    return {
      name,
      path: path.basename(dbPath),
      exists: true,
      byteSize,
      walBytes,
      shmBytes,
      userVersion,
      encryption,
      totalRows,
      tables,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore close error on read-only inspection
      }
    }
  }
}

export function buildDataInventory(): DataInventoryReport {
  const workspacesRoot = getWorkspacesRoot();
  const libEnc = getLibraryEncryptionStatus();
  const libEncryptionInfo = {
    encrypted: libEnc.encrypted,
    mode: libEnc.mode,
  };
  const plaintextEnc = { encrypted: false, mode: 'plaintext' };

  let extractionDbPath = path.join(workspacesRoot, 'extraction_queue.db');
  try {
    extractionDbPath = getExtractionQueueStore().getDbPath();
  } catch {
    // fallback path when extraction store is uninitialized
  }

  const databases: DatabaseInventoryEntry[] = [
    inspectDatabaseInventory('chats.db', getChatsDbPath(), plaintextEnc),
    inspectDatabaseInventory('library.db', getLibraryDbPath(), libEncryptionInfo),
    inspectDatabaseInventory('revisions.db', getRevisionsDbPath(), plaintextEnc),
    inspectDatabaseInventory('extraction_queue.db', extractionDbPath, plaintextEnc),
    inspectDatabaseInventory('discovery-audit.db', getDiscoveryAuditDbPath(), plaintextEnc),
  ];

  const artifactsDir = getArtifactsDir();
  const artifactStats = measureDirRecursive(artifactsDir);

  const libraryFilesDir = getLibraryFilesDir();
  const libraryFileStats = measureDirRecursive(libraryFilesDir);

  const workspaceItems: Array<{ councilId: string; fileCount: number; totalBytes: number }> = [];
  const skipNames = new Set(['.artifacts', 'library', 'node_modules']);
  if (fs.existsSync(workspacesRoot)) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(workspacesRoot, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || skipNames.has(entry.name) || entry.name.startsWith('.')) continue;
      const stats = measureDirRecursive(path.join(workspacesRoot, entry.name));
      workspaceItems.push({
        councilId: entry.name,
        fileCount: stats.fileCount,
        totalBytes: stats.totalBytes,
      });
    }
    workspaceItems.sort((a, b) => b.totalBytes - a.totalBytes);
  }
  const workspacesTotalFiles = workspaceItems.reduce((sum, item) => sum + item.fileCount, 0);
  const workspacesTotalBytes = workspaceItems.reduce((sum, item) => sum + item.totalBytes, 0);

  const summaries = listProviderKeySummaries();
  const cloud: ProviderInventoryEntry[] = [];
  const local: ProviderInventoryEntry[] = [];
  for (const s of summaries) {
    const def = getProviderKeyDefinition(s.id);
    const entry: ProviderInventoryEntry = {
      id: s.id,
      name: s.name,
      category: s.category,
      configured: s.configured,
      source: s.source,
      ...(s.baseUrl ? { baseUrl: s.baseUrl } : {}),
    };
    if (def.isLocal) {
      local.push(entry);
    } else {
      cloud.push(entry);
    }
  }

  const totalDbBytes = databases.reduce((sum, d) => sum + d.byteSize + d.walBytes + d.shmBytes, 0);
  const totalFileBytes = artifactStats.totalBytes + libraryFileStats.totalBytes + workspacesTotalBytes;
  const totalDbRows = databases.reduce((sum, d) => sum + d.totalRows, 0);

  const keyVaultPath = path.join(workspacesRoot, 'provider_keys.json');
  const keyStoreConfigured = fs.existsSync(keyVaultPath);

  return {
    generatedAt: new Date().toISOString(),
    workspacesRoot,
    databases,
    artifactStore: {
      path: path.basename(artifactsDir),
      fileCount: artifactStats.fileCount,
      totalBytes: artifactStats.totalBytes,
    },
    libraryFiles: {
      path: 'library/files',
      fileCount: libraryFileStats.fileCount,
      totalBytes: libraryFileStats.totalBytes,
    },
    workspaces: {
      totalDirs: workspaceItems.length,
      totalFiles: workspacesTotalFiles,
      totalBytes: workspacesTotalBytes,
      items: workspaceItems,
    },
    encryption: {
      libraryEncrypted: libEnc.encrypted,
      libraryMode: libEnc.mode,
      keyStoreConfigured,
      envFlags: {
        encryptLibrary: process.env.COUNCIL_ENCRYPT_LIBRARY === '1',
        encryptWorkspace: process.env.COUNCIL_ENCRYPT_WORKSPACE === '1',
        customDbKey: Boolean(process.env.COUNCIL_DB_ENCRYPTION_KEY?.trim()),
      },
    },
    providers: {
      cloud,
      local,
    },
    totals: {
      totalBytes: totalDbBytes + totalFileBytes,
      totalDbBytes,
      totalFileBytes,
      totalDbRows,
      configuredCloudProviders: cloud.filter((p) => p.configured).length,
      configuredLocalProviders: local.filter((p) => p.configured).length,
    },
  };
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  let str = value === null || value === undefined ? '' : String(value);
  const trimmed = str.trimStart();
  if (/^[=+\-@\t\r]/.test(trimmed) && !/^-\d+(?:\.\d+)?$/.test(trimmed)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatDataInventoryCsv(report: DataInventoryReport): string {
  const lines: string[] = [
    'category,name,detail,encrypted,encryption_mode,row_count,byte_size,note',
  ];
  for (const db of report.databases) {
    lines.push(
      [
        'database',
        db.name,
        `user_version=v${db.userVersion}`,
        db.encryption.encrypted,
        db.encryption.mode,
        db.totalRows,
        db.byteSize + db.walBytes + db.shmBytes,
        db.error ?? `${db.tables.length} tables`,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    for (const tbl of db.tables) {
      lines.push(
        [
          'table',
          `${db.name}.${tbl.name}`,
          '',
          db.encryption.encrypted,
          db.encryption.mode,
          tbl.rowCount,
          '',
          tbl.note ?? '',
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }
  }
  lines.push(
    [
      'artifacts',
      report.artifactStore.path,
      `${report.artifactStore.fileCount} files`,
      false,
      'plaintext',
      report.artifactStore.fileCount,
      report.artifactStore.totalBytes,
      'Content-addressed chat/report blobs (.artifacts/<sha256>.blob)',
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  lines.push(
    [
      'library_files',
      report.libraryFiles.path,
      `${report.libraryFiles.fileCount} files`,
      false,
      'plaintext',
      report.libraryFiles.fileCount,
      report.libraryFiles.totalBytes,
      'Uploaded PDFs and source files',
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  for (const ws of report.workspaces.items) {
    lines.push(
      [
        'workspace',
        ws.councilId,
        `${ws.fileCount} files`,
        false,
        'plaintext',
        ws.fileCount,
        ws.totalBytes,
        'Per-session workspace directory',
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  for (const p of report.providers.cloud) {
    lines.push(
      [
        'provider_cloud',
        p.id,
        p.configured ? `configured (${p.source})` : 'unconfigured',
        '',
        '',
        '',
        '',
        `${p.name} [${p.category}]${p.baseUrl ? ` ${p.baseUrl}` : ''}`,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  for (const p of report.providers.local) {
    lines.push(
      [
        'provider_local',
        p.id,
        p.configured ? `configured (${p.source})` : 'unconfigured',
        '',
        '',
        '',
        '',
        `${p.name} [${p.category}]${p.baseUrl ? ` ${p.baseUrl}` : ''}`,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function countRowsWhereCouncil(db: DatabaseSync, table: string, councilId: string): number {
  if (!tableExists(db, table)) return 0;
  const col = table === 'chat_sessions' ? 'id' : 'council_id';
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM "${table}" WHERE "${col}" = ?`)
    .get(councilId) as { cnt?: number } | undefined;
  return Number(row?.cnt ?? 0);
}

function countExternalDbCouncilRows(
  dbPath: string,
  table: string,
  councilId: string,
): number {
  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath)) return 0;
  let conn: DatabaseSync | null = null;
  try {
    conn = new DatabaseSync(dbPath, { readOnly: true });
    return countRowsWhereCouncil(conn, table, councilId);
  } catch {
    return 0;
  } finally {
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
  }
}

function countExternalDbDiscoveryRuns(dbPath: string, councilId: string): number {
  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath)) return 0;
  let conn: DatabaseSync | null = null;
  try {
    conn = new DatabaseSync(dbPath, { readOnly: true });
    if (!tableExists(conn, 'discovery_runs')) return 0;
    const row = conn
      .prepare(
        `SELECT COUNT(*) AS cnt FROM discovery_runs
         WHERE json_valid(config_json) AND json_extract(config_json, '$.councilId') = ?`,
      )
      .get(councilId) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  } finally {
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
  }
}

export function getProjectWipePreview(councilId: string): ProjectWipePreview {
  const cleanId = validateSafeSlug(councilId);
  if (!cleanId) {
    throw new Error(`Invalid council ID "${councilId}".`);
  }

  const chatsDb = getChatsDb();
  const sessionRow = chatsDb
    .prepare('SELECT id, title FROM chat_sessions WHERE id = ?')
    .get(cleanId) as { id?: string; title?: string } | undefined;

  const chatTables = [
    'chat_sessions',
    'chat_branches',
    'chat_messages',
    'chat_board_messages',
    'chat_artifacts',
    'pinned_memory',
    'compaction_summaries',
    'run_checkpoints',
    'run_step_traces',
    'claim_reviews',
    'research_protocols',
    'protocol_runs',
    'report_comments',
    'research_ledger',
    'chat_embeddings',
    'chat_fts',
  ];
  const chatsDbRows: Record<string, number> = {};
  let chatsDbTotalRows = 0;
  for (const tbl of chatTables) {
    const cnt = countRowsWhereCouncil(chatsDb, tbl, cleanId);
    if (cnt > 0) chatsDbRows[tbl] = cnt;
    chatsDbTotalRows += cnt;
  }
  const piiAuditEventsRows = countRowsWhereCouncil(chatsDb, 'pii_audit_events', cleanId);

  // Unreferenced artifact blobs belonging only to this council.
  let artifactBlobsUnreferenced = 0;
  if (tableExists(chatsDb, 'chat_artifacts')) {
    const extRows = chatsDb
      .prepare('SELECT DISTINCT external_path FROM chat_artifacts WHERE council_id = ? AND external_path IS NOT NULL')
      .all(cleanId) as Array<{ external_path: string }>;
    for (const r of extRows) {
      const otherRef = chatsDb
        .prepare('SELECT 1 AS used FROM chat_artifacts WHERE external_path = ? AND council_id != ? LIMIT 1')
        .get(r.external_path, cleanId) as { used?: number } | undefined;
      if (!otherRef?.used) {
        artifactBlobsUnreferenced += 1;
      }
    }
  }

  const revisionsDbRows = countExternalDbCouncilRows(getRevisionsDbPath(), 'report_revisions', cleanId);
  let extractionDbPath = path.join(getWorkspacesRoot(), 'extraction_queue.db');
  try {
    extractionDbPath = getExtractionQueueStore().getDbPath();
  } catch {
    // ignore
  }
  const extractionQueueRows = countExternalDbCouncilRows(extractionDbPath, 'extraction_jobs', cleanId);
  const discoveryAuditRows = countExternalDbDiscoveryRuns(getDiscoveryAuditDbPath(), cleanId);

  // Library DB scoped alerts and exclusive vs shared docs
  let researchAlertsRows = 0;
  let researchAlertHitsRows = 0;
  const exclusiveLibraryDocs: Array<{ id: string; title: string }> = [];
  let sharedLibraryDocCount = 0;
  try {
    const libDb = getLibraryDb();
    if (tableExists(libDb, 'research_alerts')) {
      researchAlertsRows = countRowsWhereCouncil(libDb, 'research_alerts', cleanId);
      if (tableExists(libDb, 'research_alert_hits') && researchAlertsRows > 0) {
        const hitRow = libDb
          .prepare(
            `SELECT COUNT(*) AS cnt FROM research_alert_hits
             WHERE alert_id IN (SELECT id FROM research_alerts WHERE council_id = ?)`,
          )
          .get(cleanId) as { cnt?: number } | undefined;
        researchAlertHitsRows = Number(hitRow?.cnt ?? 0);
      }
    }
    if (tableExists(libDb, 'council_documents')) {
      const linked = libDb
        .prepare(
          `SELECT cd.doc_id, d.title,
                  (SELECT COUNT(*) FROM council_documents cd2 WHERE cd2.doc_id = cd.doc_id AND cd2.council_id != ?) AS other_count
           FROM council_documents cd
           LEFT JOIN documents d ON d.id = cd.doc_id
           WHERE cd.council_id = ?`,
        )
        .all(cleanId, cleanId) as Array<{ doc_id: string; title: string | null; other_count: number }>;
      for (const row of linked) {
        if (Number(row.other_count) === 0) {
          exclusiveLibraryDocs.push({
            id: row.doc_id,
            title: row.title || row.doc_id,
          });
        } else {
          sharedLibraryDocCount += 1;
        }
      }
    }
  } catch {
    // library.db unavailable
  }

  let workspaceDirExists = false;
  let workspaceFileCount = 0;
  let workspaceBytes = 0;
  try {
    const dir = getCouncilDir(cleanId);
    if (fs.existsSync(dir)) {
      workspaceDirExists = true;
      const stats = measureDirRecursive(dir);
      workspaceFileCount = stats.fileCount;
      workspaceBytes = stats.totalBytes;
    }
  } catch {
    // ignore
  }

  const totalRowsToRemove =
    chatsDbTotalRows +
    piiAuditEventsRows +
    revisionsDbRows +
    extractionQueueRows +
    discoveryAuditRows +
    researchAlertsRows +
    researchAlertHitsRows;

  return {
    councilId: cleanId,
    exists: Boolean(sessionRow?.id || workspaceDirExists || totalRowsToRemove > 0),
    title: sessionRow?.title ?? null,
    chatsDbRows,
    chatsDbTotalRows,
    revisionsDbRows,
    extractionQueueRows,
    discoveryAuditRows,
    researchAlertsRows,
    researchAlertHitsRows,
    piiAuditEventsRows,
    artifactBlobsUnreferenced,
    workspaceDirExists,
    workspaceFileCount,
    workspaceBytes,
    exclusiveLibraryDocs,
    exclusiveLibraryDocCount: exclusiveLibraryDocs.length,
    sharedLibraryDocCount,
    totalRowsToRemove,
  };
}

export function wipeProject(
  councilId: string,
  options: { includeExclusiveLibraryDocs?: boolean; confirmCouncilId: string },
): WipeProjectReport {
  const cleanId = validateSafeSlug(councilId);
  if (!cleanId) {
    throw new Error(`Invalid council ID "${councilId}".`);
  }
  if (options.confirmCouncilId.trim() !== cleanId) {
    const err = new Error('Confirmation council ID does not match the target project ID.');
    (err as { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const preview = getProjectWipePreview(cleanId);
  const chatsDb = getChatsDb();
  const dbPath = getChatsDbPath();
  const artifactsBaseDir = dbPath === ':memory:' ? getWorkspacesRoot() : path.dirname(dbPath);

  // Track candidate unreferenced blob paths before deleting DB rows so we can count removed blobs accurately.
  const unreferencedBlobPaths: string[] = [];
  if (tableExists(chatsDb, 'chat_artifacts')) {
    const extRows = chatsDb
      .prepare('SELECT DISTINCT external_path FROM chat_artifacts WHERE council_id = ? AND external_path IS NOT NULL')
      .all(cleanId) as Array<{ external_path: string }>;
    for (const r of extRows) {
      const otherRef = chatsDb
        .prepare('SELECT 1 AS used FROM chat_artifacts WHERE external_path = ? AND council_id != ? LIMIT 1')
        .get(r.external_path, cleanId) as { used?: number } | undefined;
      if (!otherRef?.used) {
        unreferencedBlobPaths.push(r.external_path);
      }
    }
  }

  // 1. Library DB cleanup: scoped research_alerts + council_documents links + optional exclusive docs.
  let removedExclusiveLibraryDocs = 0;
  let removedLibraryResearchAlerts = 0;
  let removedLibraryResearchAlertHits = 0;
  let removedLibraryCouncilDocLinks = 0;
  try {
    const libDb = getLibraryDb();
    if (options.includeExclusiveLibraryDocs) {
      for (const doc of preview.exclusiveLibraryDocs) {
        if (deleteLibraryDocument(doc.id)) {
          removedExclusiveLibraryDocs += 1;
        }
      }
    }
    if (tableExists(libDb, 'council_documents')) {
      const linkRes = libDb.prepare('DELETE FROM council_documents WHERE council_id = ?').run(cleanId);
      removedLibraryCouncilDocLinks = Number(linkRes.changes ?? 0);
    }
    if (tableExists(libDb, 'research_alerts')) {
      if (tableExists(libDb, 'research_alert_hits')) {
        const hitCnt = libDb
          .prepare(
            `SELECT COUNT(*) AS cnt FROM research_alert_hits
             WHERE alert_id IN (SELECT id FROM research_alerts WHERE council_id = ?)`,
          )
          .get(cleanId) as { cnt?: number } | undefined;
        removedLibraryResearchAlertHits = Number(hitCnt?.cnt ?? 0);
      }
      const alertRes = libDb.prepare('DELETE FROM research_alerts WHERE council_id = ?').run(cleanId);
      removedLibraryResearchAlerts = Number(alertRes.changes ?? 0);
    }
  } catch {
    // library.db unavailable
  }

  // 2. Delete PII audit events scoped to this council (also cleaned inside deleteCouncilSessionFromDb).
  let removedPiiAuditEvents = 0;
  if (tableExists(chatsDb, 'pii_audit_events')) {
    const piiRes = chatsDb.prepare('DELETE FROM pii_audit_events WHERE council_id = ?').run(cleanId);
    removedPiiAuditEvents = Number(piiRes.changes ?? 0);
  }

  // 3. Remove council session (aborts run, stops monitor, purges revisions.db, extraction_queue.db,
  //    discovery-audit.db, costLedger cache, SSE hub, chats.db rows, unreferenced .artifacts blobs, workspace dir).
  removeCouncilSession(cleanId);

  // Double-check any unreferenced blobs that might still linger on disk.
  let removedArtifactBlobs = 0;
  for (const relPath of unreferencedBlobPaths) {
    try {
      const abs = resolveSafeChildPath(artifactsBaseDir, relPath);
      if (fs.existsSync(abs)) {
        fs.unlinkSync(abs);
      }
      removedArtifactBlobs += 1;
    } catch {
      // already removed by deleteCouncilSessionFromDb or invalid path
      removedArtifactBlobs += 1;
    }
  }

  // 4. Purge caches so no stale council artifacts remain in memory.
  const purgedCaches: string[] = [];
  clearSessionUsageCache(cleanId);
  purgedCaches.push('costLedger');
  try {
    clearAllFastCaches();
    purgedCaches.push('fastCaches');
  } catch {
    // ignore
  }
  try {
    llmResponseCache.clear();
    purgedCaches.push('llmResponseCache');
  } catch {
    // ignore
  }

  // 5. Post-wipe verification counts.
  let workspaceDirStillExists = false;
  try {
    workspaceDirStillExists = fs.existsSync(getCouncilDir(cleanId));
  } catch {
    workspaceDirStillExists = false;
  }
  const remainingChatsSessions = countRowsWhereCouncil(chatsDb, 'chat_sessions', cleanId);
  const remainingPiiEvents = countRowsWhereCouncil(chatsDb, 'pii_audit_events', cleanId);
  const remainingSyncTargets = countRowsWhereCouncil(chatsDb, 'sync_targets', cleanId);
  const remainingRevisions = countExternalDbCouncilRows(getRevisionsDbPath(), 'report_revisions', cleanId);
  let extractionDbPath = path.join(getWorkspacesRoot(), 'extraction_queue.db');
  try {
    extractionDbPath = getExtractionQueueStore().getDbPath();
  } catch {
    // ignore
  }
  const remainingExtractionJobs = countExternalDbCouncilRows(extractionDbPath, 'extraction_jobs', cleanId);
  const remainingDiscoveryRuns = countExternalDbDiscoveryRuns(getDiscoveryAuditDbPath(), cleanId);
  let remainingResearchAlerts = 0;
  try {
    const libDb = getLibraryDb();
    if (tableExists(libDb, 'research_alerts')) {
      remainingResearchAlerts = countRowsWhereCouncil(libDb, 'research_alerts', cleanId);
    }
  } catch {
    // ignore
  }

  const verifiedClean =
    remainingChatsSessions === 0 &&
    remainingPiiEvents === 0 &&
    remainingSyncTargets === 0 &&
    remainingRevisions === 0 &&
    remainingExtractionJobs === 0 &&
    remainingDiscoveryRuns === 0 &&
    remainingResearchAlerts === 0 &&
    !workspaceDirStillExists;

  const totalRemovedRows =
    preview.chatsDbTotalRows +
    preview.revisionsDbRows +
    preview.extractionQueueRows +
    preview.discoveryAuditRows +
    removedLibraryResearchAlerts +
    removedLibraryResearchAlertHits +
    removedLibraryCouncilDocLinks +
    removedPiiAuditEvents;

  return {
    wipedCouncilId: cleanId,
    wipedAt: new Date().toISOString(),
    removedDbRows: {
      chatsDb: preview.chatsDbRows,
      revisionsDb: preview.revisionsDbRows,
      extractionQueueDb: preview.extractionQueueRows,
      discoveryAuditDb: preview.discoveryAuditRows,
      libraryResearchAlerts: removedLibraryResearchAlerts,
      libraryResearchAlertHits: removedLibraryResearchAlertHits,
      libraryCouncilDocLinks: removedLibraryCouncilDocLinks,
      piiAuditEvents: removedPiiAuditEvents,
      total: totalRemovedRows,
    },
    removedArtifactBlobs,
    removedWorkspaceDir: preview.workspaceDirExists && !workspaceDirStillExists,
    removedWorkspaceBytes: preview.workspaceDirExists && !workspaceDirStillExists ? preview.workspaceBytes : 0,
    removedExclusiveLibraryDocs,
    preservedSharedLibraryDocs: preview.sharedLibraryDocCount,
    purgedCaches,
    verifiedClean,
    remainingCheck: {
      chatsSessions: remainingChatsSessions,
      revisions: remainingRevisions,
      extractionJobs: remainingExtractionJobs,
      discoveryRuns: remainingDiscoveryRuns,
      researchAlerts: remainingResearchAlerts,
      piiAuditEvents: remainingPiiEvents,
      workspaceDirExists: workspaceDirStillExists,
    },
  };
}
