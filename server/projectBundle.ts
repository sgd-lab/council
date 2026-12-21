import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CouncilSession } from '../src/council/types';
import {
  getArtifactsDir,
  getChatsDb,
  hasCouncilSessionInDb,
  loadCouncilSessionFromDb,
  runInTransaction,
} from './chatsDb';
import { getRevisionsDb } from './revisionsDb';
import { getDiscoveryAuditDb } from './discoveryAuditLog';
import {
  buildCouncilPack,
  verifyCouncilPack,
  type CouncilPackBundle,
} from './councilPack';
import { clearCouncilSessionCache, getCouncilSession } from './councilEngine';
import { resolveLatestProtocolSafe } from './engine/researchProtocol';
import { atomicWriteFileSyncWithRetry, resolveSafeChildPath } from './fsAtomic';
import { validateSafeSlug } from '../src/council/protocol';
import { buildZipArchive, extractZipArchive, type ZipEntryInput } from './zipArchive';

export const PROJECT_BUNDLE_FORMAT = 'council-project-bundle';
export const PROJECT_BUNDLE_FORMAT_VERSION = 1;
export const PROJECT_BUNDLE_DATA_FILE = 'project-bundle.json';
export const PROJECT_BUNDLE_MANIFEST_FILE = 'bundle-manifest.json';

export interface ProjectBundleManifestEntry {
  sha256: string;
  bytes: number;
}

export interface ProjectBundleManifest {
  formatVersion: 1;
  format: typeof PROJECT_BUNDLE_FORMAT;
  createdAt: string;
  sourceCouncilId: string;
  files: Record<string, ProjectBundleManifestEntry>;
}

export interface ProjectBundlePayload {
  format: typeof PROJECT_BUNDLE_FORMAT;
  formatVersion: 1;
  exportedAt: string;
  sourceCouncilId: string;
  title: string;
  sessionRow: Record<string, unknown>;
  branches: Array<Record<string, unknown>>;
  messages: Array<Record<string, unknown>>;
  boardMessages: Array<Record<string, unknown>>;
  artifacts: Array<Record<string, unknown>>;
  pinnedMemory: Array<Record<string, unknown>>;
  compactionSummaries: Array<Record<string, unknown>>;
  researchLedger: Array<Record<string, unknown>>;
  claimReviews: Array<Record<string, unknown>>;
  researchProtocols: Array<Record<string, unknown>>;
  protocolRuns: Array<Record<string, unknown>>;
  reportComments: Array<Record<string, unknown>>;
  revisions: Array<Record<string, unknown>>;
  discoveryRuns: Array<Record<string, unknown>>;
  discoveryQueries: Array<Record<string, unknown>>;
}

export interface ExportProjectBundleResult {
  buffer: Buffer;
  filename: string;
  manifest: ProjectBundleManifest;
  counts: ProjectBundleImportedCounts;
}

export interface ProjectBundleImportedCounts {
  branches: number;
  messages: number;
  boardMessages: number;
  artifacts: number;
  pinnedMemory: number;
  compactions: number;
  ledgerEntries: number;
  claimReviews: number;
  protocols: number;
  protocolRuns: number;
  comments: number;
  revisions: number;
  discoveryRuns: number;
  discoveryQueries: number;
}

export interface ImportProjectBundleOptions {
  newTitle?: string;
  conflictPolicy?: 'new_id' | 'skip';
}

export interface ImportProjectBundleResult {
  ok: true;
  skipped: boolean;
  councilId: string;
  sourceCouncilId: string;
  title: string;
  importedCounts: ProjectBundleImportedCounts;
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function safeSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'council-project'
  );
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function getTableColumns(db: DatabaseSync, tableName: string): string[] {
  if (!tableExists(db, tableName)) return [];
  const rows = db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

function queryRowsIfTable(
  db: DatabaseSync,
  tableName: string,
  sql: string,
  ...params: Array<string | number | null>
): Array<Record<string, unknown>> {
  if (!tableExists(db, tableName)) return [];
  return db.prepare(sql).all(...params) as unknown as Array<Record<string, unknown>>;
}

function insertRowMatchingColumns(
  db: DatabaseSync,
  tableName: string,
  row: Record<string, unknown>,
  validCols: string[],
): void {
  const cols = validCols.filter((c) => Object.prototype.hasOwnProperty.call(row, c));
  if (cols.length === 0) return;
  const placeholders = cols.map(() => '?').join(', ');
  const quotedCols = cols.map((c) => `"${c}"`).join(', ');
  const values = cols.map((c) => {
    const val = row[c];
    if (val === undefined) return null;
    return val as string | number | bigint | Uint8Array | null;
  });
  db.prepare(`INSERT INTO "${tableName}" (${quotedCols}) VALUES (${placeholders})`).run(...values);
}

function allocateFreshCouncilId(baseTitleOrId: string, existingCheck: (id: string) => boolean): string {
  const slug = safeSlug(baseTitleOrId);
  for (let i = 0; i < 16; i += 1) {
    const suffix = crypto.randomBytes(3).toString('hex');
    const candidate = validateSafeSlug(`${slug}-${suffix}`);
    if (candidate && !existingCheck(candidate)) {
      return candidate;
    }
  }
  return `proj-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

function topoSortByParent(
  rows: Array<Record<string, unknown>>,
  idField: string,
  parentField: string,
): Array<Record<string, unknown>> {
  const remaining = [...rows];
  const emitted = new Set<string>();
  const ordered: Array<Record<string, unknown>> = [];

  for (let pass = 0; pass <= rows.length && remaining.length > 0; pass += 1) {
    let progressed = false;
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      const row = remaining[i];
      const id = String(row[idField] ?? '');
      const parentId = row[parentField] ? String(row[parentField]) : null;
      if (!parentId || emitted.has(parentId)) {
        ordered.push(row);
        emitted.add(id);
        remaining.splice(i, 1);
        progressed = true;
      }
    }
    if (!progressed) {
      // Break any orphan/cycle cleanly by appending remaining rows
      ordered.push(...remaining);
      break;
    }
  }
  return ordered;
}

/**
 * Exports a single project losslessly as a versioned `.council-project.zip` bundle
 * containing DB rows (session, branches, messages, board, artifacts + blobs,
 * pinned memory, compactions, research ledger, claim reviews, protocols,
 * protocol runs, report comments, revisions, discovery runs & queries),
 * plus an embedded RO-Crate 1.1 `councilpack/` snapshot and SHA-256 manifest.
 */
export function exportProjectBundleZip(councilId: string): ExportProjectBundleResult {
  const cleanId = validateSafeSlug(councilId);
  if (!cleanId) {
    throw new Error(`Invalid council ID "${councilId}".`);
  }

  const db = getChatsDb();
  const sessionRow = db
    .prepare('SELECT * FROM chat_sessions WHERE id = ?')
    .get(cleanId) as unknown as Record<string, unknown> | undefined;
  if (!sessionRow) {
    throw new Error(`Council session "${cleanId}" not found in chats.db.`);
  }

  const exportedAt = new Date().toISOString();
  const title = String(sessionRow.report_title || sessionRow.title || cleanId);

  const branches = queryRowsIfTable(
    db,
    'chat_branches',
    'SELECT * FROM chat_branches WHERE council_id = ? ORDER BY created_at ASC',
    cleanId,
  );
  const messages = queryRowsIfTable(
    db,
    'chat_messages',
    'SELECT * FROM chat_messages WHERE council_id = ? ORDER BY branch_id ASC, seq ASC',
    cleanId,
  );
  const boardMessages = queryRowsIfTable(
    db,
    'chat_board_messages',
    'SELECT * FROM chat_board_messages WHERE council_id = ? ORDER BY seq ASC',
    cleanId,
  );
  const artifacts = queryRowsIfTable(
    db,
    'chat_artifacts',
    'SELECT * FROM chat_artifacts WHERE council_id = ? ORDER BY created_at ASC',
    cleanId,
  );
  const pinnedMemory = queryRowsIfTable(
    db,
    'pinned_memory',
    'SELECT * FROM pinned_memory WHERE council_id = ? ORDER BY created_at ASC',
    cleanId,
  );
  const compactionSummaries = queryRowsIfTable(
    db,
    'compaction_summaries',
    'SELECT * FROM compaction_summaries WHERE council_id = ? ORDER BY level ASC, start_seq ASC',
    cleanId,
  );
  const researchLedger = queryRowsIfTable(
    db,
    'research_ledger',
    'SELECT * FROM research_ledger WHERE council_id = ? ORDER BY ev_id ASC',
    cleanId,
  );
  const claimReviews = queryRowsIfTable(
    db,
    'claim_reviews',
    'SELECT * FROM claim_reviews WHERE council_id = ? ORDER BY created_at ASC',
    cleanId,
  );
  const researchProtocols = queryRowsIfTable(
    db,
    'research_protocols',
    'SELECT * FROM research_protocols WHERE council_id = ? ORDER BY version ASC',
    cleanId,
  );
  const protocolRuns = queryRowsIfTable(
    db,
    'protocol_runs',
    'SELECT * FROM protocol_runs WHERE council_id = ? ORDER BY started_at ASC',
    cleanId,
  );
  const reportComments = queryRowsIfTable(
    db,
    'report_comments',
    'SELECT * FROM report_comments WHERE council_id = ? ORDER BY created_at ASC',
    cleanId,
  );

  // Revisions from revisions.db
  let revisions: Array<Record<string, unknown>> = [];
  try {
    const revDb = getRevisionsDb();
    revisions = queryRowsIfTable(
      revDb,
      'report_revisions',
      'SELECT * FROM report_revisions WHERE council_id = ? ORDER BY revision ASC, created_at ASC',
      cleanId,
    );
  } catch {
    revisions = [];
  }

  // Discovery runs & queries from discovery-audit.db
  let discoveryRuns: Array<Record<string, unknown>> = [];
  let discoveryQueries: Array<Record<string, unknown>> = [];
  try {
    const discDb = getDiscoveryAuditDb();
    if (tableExists(discDb, 'discovery_runs')) {
      discoveryRuns = discDb
        .prepare(
          `SELECT * FROM discovery_runs
           WHERE json_valid(config_json) AND json_extract(config_json, '$.councilId') = ?
           ORDER BY started_at ASC`,
        )
        .all(cleanId) as unknown as Array<Record<string, unknown>>;
      const runIds = discoveryRuns.map((r) => String(r.run_id));
      if (runIds.length > 0 && tableExists(discDb, 'discovery_query_log')) {
        const ph = runIds.map(() => '?').join(', ');
        discoveryQueries = discDb
          .prepare(`SELECT * FROM discovery_query_log WHERE run_id IN (${ph}) ORDER BY id ASC`)
          .all(...runIds) as unknown as Array<Record<string, unknown>>;
      }
    }
  } catch {
    discoveryRuns = [];
    discoveryQueries = [];
  }

  const manifestFiles: Record<string, ProjectBundleManifestEntry> = {};
  const zipEntries: ZipEntryInput[] = [];
  const addEntry = (zipPath: string, data: Buffer | string) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    manifestFiles[zipPath] = {
      sha256: sha256Buffer(buf),
      bytes: buf.length,
    };
    zipEntries.push({ name: zipPath, data: buf });
  };

  // Include external artifact blobs safely
  const baseWorkspacesDir = path.dirname(getArtifactsDir());
  const addedBlobs = new Set<string>();
  for (const art of artifacts) {
    const extPath = typeof art.external_path === 'string' ? art.external_path : null;
    if (!extPath || addedBlobs.has(extPath)) continue;
    try {
      const fullPath = resolveSafeChildPath(baseWorkspacesDir, extPath);
      if (fs.existsSync(fullPath)) {
        const blobKey = `blobs/${path.basename(fullPath)}`;
        addEntry(blobKey, fs.readFileSync(fullPath));
        addedBlobs.add(extPath);
      }
    } catch {
      // skip invalid external path
    }
  }

  // Embed full RO-Crate 1.1 CouncilPack under councilpack/
  const sessionObj = getCouncilSession(cleanId) ?? loadCouncilSessionFromDb(cleanId);
  if (sessionObj) {
    const protocolRecord = resolveLatestProtocolSafe(cleanId);
    const pack = buildCouncilPack({
      session: sessionObj,
      protocol: protocolRecord,
      generatedAt: exportedAt,
    });
    for (const [packPath, content] of Object.entries(pack.files)) {
      addEntry(`councilpack/${packPath}`, content);
    }
  }

  const payload: ProjectBundlePayload = {
    format: PROJECT_BUNDLE_FORMAT,
    formatVersion: PROJECT_BUNDLE_FORMAT_VERSION,
    exportedAt,
    sourceCouncilId: cleanId,
    title,
    sessionRow,
    branches,
    messages,
    boardMessages,
    artifacts,
    pinnedMemory,
    compactionSummaries,
    researchLedger,
    claimReviews,
    researchProtocols,
    protocolRuns,
    reportComments,
    revisions,
    discoveryRuns,
    discoveryQueries,
  };

  addEntry(PROJECT_BUNDLE_DATA_FILE, `${JSON.stringify(payload, null, 2)}\n`);

  const manifest: ProjectBundleManifest = {
    formatVersion: PROJECT_BUNDLE_FORMAT_VERSION,
    format: PROJECT_BUNDLE_FORMAT,
    createdAt: exportedAt,
    sourceCouncilId: cleanId,
    files: manifestFiles,
  };

  zipEntries.push({
    name: PROJECT_BUNDLE_MANIFEST_FILE,
    data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
  });

  const buffer = buildZipArchive(zipEntries);
  const counts: ProjectBundleImportedCounts = {
    branches: branches.length,
    messages: messages.length,
    boardMessages: boardMessages.length,
    artifacts: artifacts.length,
    pinnedMemory: pinnedMemory.length,
    compactions: compactionSummaries.length,
    ledgerEntries: researchLedger.length,
    claimReviews: claimReviews.length,
    protocols: researchProtocols.length,
    protocolRuns: protocolRuns.length,
    comments: reportComments.length,
    revisions: revisions.length,
    discoveryRuns: discoveryRuns.length,
    discoveryQueries: discoveryQueries.length,
  };

  return {
    buffer,
    filename: `${safeSlug(title)}.council-project.zip`,
    manifest,
    counts,
  };
}

function emptyCounts(): ProjectBundleImportedCounts {
  return {
    branches: 0,
    messages: 0,
    boardMessages: 0,
    artifacts: 0,
    pinnedMemory: 0,
    compactions: 0,
    ledgerEntries: 0,
    claimReviews: 0,
    protocols: 0,
    protocolRuns: 0,
    comments: 0,
    revisions: 0,
    discoveryRuns: 0,
    discoveryQueries: 0,
  };
}

/**
 * Verifies and imports a `.council-project.zip` bundle into `chats.db`,
 * `revisions.db`, and `discovery-audit.db` without colliding with existing IDs.
 */
export function importProjectBundle(
  bundleBuffer: Buffer,
  options: ImportProjectBundleOptions = {},
): ImportProjectBundleResult {
  const conflictPolicy = options.conflictPolicy ?? 'new_id';
  const entries = extractZipArchive(bundleBuffer);

  const manifestBuf = entries.get(PROJECT_BUNDLE_MANIFEST_FILE);
  if (!manifestBuf) {
    throw new Error(`Invalid project bundle: missing ${PROJECT_BUNDLE_MANIFEST_FILE}.`);
  }
  const manifest = JSON.parse(manifestBuf.toString('utf8')) as Partial<ProjectBundleManifest>;
  if (
    manifest.format !== PROJECT_BUNDLE_FORMAT ||
    manifest.formatVersion !== PROJECT_BUNDLE_FORMAT_VERSION ||
    !manifest.files ||
    typeof manifest.files !== 'object'
  ) {
    throw new Error('Invalid or unsupported project bundle manifest.');
  }

  // Verify SHA-256 and byte sizes of every archived file
  for (const [entryPath, meta] of Object.entries(manifest.files)) {
    const fileBuf = entries.get(entryPath);
    if (!fileBuf) {
      throw new Error(`Project bundle missing manifested file: ${entryPath}`);
    }
    const actualSha = sha256Buffer(fileBuf);
    if (actualSha !== meta.sha256) {
      throw new Error(`Project bundle integrity check failed (SHA-256 mismatch) for "${entryPath}".`);
    }
    if (fileBuf.length !== meta.bytes) {
      throw new Error(`Project bundle integrity check failed (size mismatch) for "${entryPath}".`);
    }
  }
  for (const entryPath of entries.keys()) {
    if (entryPath !== PROJECT_BUNDLE_MANIFEST_FILE && !manifest.files[entryPath]) {
      throw new Error(`Project bundle contains unmanifested file: ${entryPath}`);
    }
  }

  const dataBuf = entries.get(PROJECT_BUNDLE_DATA_FILE);
  if (!dataBuf) {
    throw new Error(`Invalid project bundle: missing ${PROJECT_BUNDLE_DATA_FILE}.`);
  }
  const payload = JSON.parse(dataBuf.toString('utf8')) as Partial<ProjectBundlePayload>;
  if (
    payload.format !== PROJECT_BUNDLE_FORMAT ||
    payload.formatVersion !== PROJECT_BUNDLE_FORMAT_VERSION ||
    !payload.sessionRow ||
    typeof payload.sourceCouncilId !== 'string'
  ) {
    throw new Error('Invalid or unsupported project bundle payload.');
  }

  const sourceCouncilId = payload.sourceCouncilId;
  if (conflictPolicy === 'skip' && hasCouncilSessionInDb(sourceCouncilId)) {
    return {
      ok: true,
      skipped: true,
      councilId: sourceCouncilId,
      sourceCouncilId,
      title: String(payload.title || payload.sessionRow.title || sourceCouncilId),
      importedCounts: emptyCounts(),
    };
  }

  const desiredTitle = options.newTitle?.trim() || String(payload.title || payload.sessionRow.title || sourceCouncilId);
  const targetCouncilId =
    !hasCouncilSessionInDb(sourceCouncilId) && conflictPolicy !== 'new_id'
      ? sourceCouncilId
      : allocateFreshCouncilId(desiredTitle || sourceCouncilId, hasCouncilSessionInDb);

  const counts = emptyCounts();
  const artifactsDir = getArtifactsDir();

  // Write blobs safely before DB inserts
  for (const [entryPath, data] of entries.entries()) {
    if (!entryPath.startsWith('blobs/')) continue;
    const blobName = path.basename(entryPath.slice('blobs/'.length));
    if (!blobName) continue;
    fs.mkdirSync(artifactsDir, { recursive: true });
    const dest = resolveSafeChildPath(artifactsDir, blobName);
    if (!fs.existsSync(dest)) {
      atomicWriteFileSyncWithRetry(dest, data);
    }
  }

  runInTransaction((db) => {
    const sessionCols = getTableColumns(db, 'chat_sessions');
    const nextSessionRow: Record<string, unknown> = {
      ...payload.sessionRow,
      id: targetCouncilId,
      title: desiredTitle,
      updated_at: new Date().toISOString(),
    };
    if (options.newTitle?.trim() && nextSessionRow.report_title !== undefined) {
      nextSessionRow.report_title = desiredTitle;
    }
    insertRowMatchingColumns(db, 'chat_sessions', nextSessionRow, sessionCols);

    // Branches
    const branchCols = getTableColumns(db, 'chat_branches');
    for (const row of payload.branches ?? []) {
      insertRowMatchingColumns(db, 'chat_branches', { ...row, council_id: targetCouncilId }, branchCols);
      counts.branches += 1;
    }

    // Artifacts (remap IDs so imports never collide with existing sessions)
    const artCols = getTableColumns(db, 'chat_artifacts');
    const artifactIdMap = new Map<string, string>();
    for (const row of payload.artifacts ?? []) {
      const oldId = String(row.id ?? '');
      const newId = `art-${crypto.randomBytes(6).toString('hex')}`;
      artifactIdMap.set(oldId, newId);
      const nextRow: Record<string, unknown> = {
        ...row,
        id: newId,
        council_id: targetCouncilId,
      };
      if (typeof row.external_path === 'string' && row.external_path.trim()) {
        nextRow.external_path = `.artifacts/${path.basename(row.external_path)}`;
      }
      insertRowMatchingColumns(db, 'chat_artifacts', nextRow, artCols);
      counts.artifacts += 1;
    }

    // Messages (remap IDs & artifact_ids_json)
    const msgCols = getTableColumns(db, 'chat_messages');
    const messageIdMap = new Map<string, string>();
    for (const row of payload.messages ?? []) {
      const oldId = String(row.id ?? '');
      const newId = `msg-${crypto.randomBytes(6).toString('hex')}`;
      messageIdMap.set(oldId, newId);
      let nextArtIdsJson = typeof row.artifact_ids_json === 'string' ? row.artifact_ids_json : '[]';
      try {
        const parsedIds = JSON.parse(nextArtIdsJson);
        if (Array.isArray(parsedIds)) {
          nextArtIdsJson = JSON.stringify(parsedIds.map((id) => artifactIdMap.get(String(id)) ?? id));
        }
      } catch {
        // leave unchanged
      }
      insertRowMatchingColumns(
        db,
        'chat_messages',
        {
          ...row,
          id: newId,
          council_id: targetCouncilId,
          artifact_ids_json: nextArtIdsJson,
        },
        msgCols,
      );
      counts.messages += 1;
    }

    // Board messages
    const boardCols = getTableColumns(db, 'chat_board_messages');
    for (const row of payload.boardMessages ?? []) {
      let nextArtIdsJson = typeof row.artifact_ids_json === 'string' ? row.artifact_ids_json : '[]';
      try {
        const parsedIds = JSON.parse(nextArtIdsJson);
        if (Array.isArray(parsedIds)) {
          nextArtIdsJson = JSON.stringify(parsedIds.map((id) => artifactIdMap.get(String(id)) ?? id));
        }
      } catch {
        // leave unchanged
      }
      insertRowMatchingColumns(
        db,
        'chat_board_messages',
        {
          ...row,
          council_id: targetCouncilId,
          artifact_ids_json: nextArtIdsJson,
        },
        boardCols,
      );
      counts.boardMessages += 1;
    }

    // Pinned memory
    const pinCols = getTableColumns(db, 'pinned_memory');
    for (const row of payload.pinnedMemory ?? []) {
      const newId = `pin-${crypto.randomBytes(6).toString('hex')}`;
      const mappedSourceMsg = row.source_message_id
        ? messageIdMap.get(String(row.source_message_id)) ?? null
        : null;
      insertRowMatchingColumns(
        db,
        'pinned_memory',
        {
          ...row,
          id: newId,
          council_id: targetCouncilId,
          source_message_id: mappedSourceMsg,
        },
        pinCols,
      );
      counts.pinnedMemory += 1;
    }

    // Compaction summaries (topologically sorted so parent FK holds)
    const compCols = getTableColumns(db, 'compaction_summaries');
    const compIdMap = new Map<string, string>();
    for (const row of topoSortByParent(payload.compactionSummaries ?? [], 'id', 'parent_summary_id')) {
      const oldId = String(row.id ?? '');
      const newId = `cmp-${crypto.randomBytes(6).toString('hex')}`;
      compIdMap.set(oldId, newId);
      const oldParent = row.parent_summary_id ? String(row.parent_summary_id) : null;
      insertRowMatchingColumns(
        db,
        'compaction_summaries',
        {
          ...row,
          id: newId,
          council_id: targetCouncilId,
          parent_summary_id: oldParent ? compIdMap.get(oldParent) ?? null : null,
        },
        compCols,
      );
      counts.compactions += 1;
    }

    // Research ledger
    const ledgerCols = getTableColumns(db, 'research_ledger');
    for (const row of payload.researchLedger ?? []) {
      const oldArtId = row.full_text_artifact_id ? String(row.full_text_artifact_id) : null;
      insertRowMatchingColumns(
        db,
        'research_ledger',
        {
          ...row,
          council_id: targetCouncilId,
          full_text_artifact_id: oldArtId ? artifactIdMap.get(oldArtId) ?? null : null,
        },
        ledgerCols,
      );
      counts.ledgerEntries += 1;
    }

    // Claim reviews (WS9)
    const crCols = getTableColumns(db, 'claim_reviews');
    if (crCols.length > 0) {
      for (const row of payload.claimReviews ?? []) {
        insertRowMatchingColumns(
          db,
          'claim_reviews',
          {
            ...row,
            id: `crev-${crypto.randomBytes(6).toString('hex')}`,
            council_id: targetCouncilId,
          },
          crCols,
        );
        counts.claimReviews += 1;
      }
    }

    // Research protocols & protocol runs (WS11)
    const protoCols = getTableColumns(db, 'research_protocols');
    const protoIdMap = new Map<string, string>();
    if (protoCols.length > 0) {
      for (const row of payload.researchProtocols ?? []) {
        const oldId = String(row.id ?? '');
        const newId = `proto-${crypto.randomBytes(6).toString('hex')}`;
        protoIdMap.set(oldId, newId);
        insertRowMatchingColumns(
          db,
          'research_protocols',
          {
            ...row,
            id: newId,
            council_id: targetCouncilId,
          },
          protoCols,
        );
        counts.protocols += 1;
      }
    }
    const prunCols = getTableColumns(db, 'protocol_runs');
    if (prunCols.length > 0) {
      for (const row of payload.protocolRuns ?? []) {
        const oldProtoId = String(row.protocol_id ?? '');
        const mappedProtoId = protoIdMap.get(oldProtoId);
        if (!mappedProtoId) continue;
        insertRowMatchingColumns(
          db,
          'protocol_runs',
          {
            ...row,
            id: `prun-${crypto.randomBytes(6).toString('hex')}`,
            protocol_id: mappedProtoId,
            council_id: targetCouncilId,
          },
          prunCols,
        );
        counts.protocolRuns += 1;
      }
    }

    // Report comments (WS10 — topologically sorted to preserve thread parent_id FK)
    const cmtCols = getTableColumns(db, 'report_comments');
    const cmtIdMap = new Map<string, string>();
    if (cmtCols.length > 0) {
      for (const row of topoSortByParent(payload.reportComments ?? [], 'id', 'parent_id')) {
        const oldId = String(row.id ?? '');
        const newId = `cmt-${crypto.randomBytes(6).toString('hex')}`;
        cmtIdMap.set(oldId, newId);
        const oldParent = row.parent_id ? String(row.parent_id) : null;
        insertRowMatchingColumns(
          db,
          'report_comments',
          {
            ...row,
            id: newId,
            council_id: targetCouncilId,
            parent_id: oldParent ? cmtIdMap.get(oldParent) ?? null : null,
          },
          cmtCols,
        );
        counts.comments += 1;
      }
    }
  });

  // Revisions in revisions.db
  if ((payload.revisions ?? []).length > 0) {
    const revDb = getRevisionsDb();
    const revCols = getTableColumns(revDb, 'report_revisions');
    if (revCols.length > 0) {
      for (const row of payload.revisions ?? []) {
        insertRowMatchingColumns(
          revDb,
          'report_revisions',
          {
            ...row,
            id: `rev-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
            council_id: targetCouncilId,
          },
          revCols,
        );
        counts.revisions += 1;
      }
    }
  }

  // Discovery runs & query logs in discovery-audit.db
  if ((payload.discoveryRuns ?? []).length > 0) {
    const discDb = getDiscoveryAuditDb();
    const runCols = getTableColumns(discDb, 'discovery_runs');
    const qCols = getTableColumns(discDb, 'discovery_query_log').filter((c) => c !== 'id');
    const runIdMap = new Map<string, string>();
    if (runCols.length > 0) {
      for (const row of payload.discoveryRuns ?? []) {
        const oldRunId = String(row.run_id ?? '');
        const newRunId = `disc-${crypto.randomBytes(6).toString('hex')}`;
        runIdMap.set(oldRunId, newRunId);
        let nextConfigJson = typeof row.config_json === 'string' ? row.config_json : '{}';
        try {
          const parsed = JSON.parse(nextConfigJson) as Record<string, unknown>;
          parsed.councilId = targetCouncilId;
          nextConfigJson = JSON.stringify(parsed);
        } catch {
          nextConfigJson = JSON.stringify({ councilId: targetCouncilId });
        }
        insertRowMatchingColumns(
          discDb,
          'discovery_runs',
          {
            ...row,
            run_id: newRunId,
            config_json: nextConfigJson,
          },
          runCols,
        );
        counts.discoveryRuns += 1;
      }
    }
    if (qCols.length > 0) {
      for (const row of payload.discoveryQueries ?? []) {
        const oldRunId = String(row.run_id ?? '');
        const mappedRunId = runIdMap.get(oldRunId);
        if (!mappedRunId) continue;
        insertRowMatchingColumns(
          discDb,
          'discovery_query_log',
          {
            ...row,
            run_id: mappedRunId,
          },
          qCols,
        );
        counts.discoveryQueries += 1;
      }
    }
  }

  clearCouncilSessionCache();

  return {
    ok: true,
    skipped: false,
    councilId: targetCouncilId,
    sourceCouncilId,
    title: desiredTitle,
    importedCounts: counts,
  };
}

/**
 * Verifies and imports a legacy RO-Crate 1.1 `.councilpack.json` bundle into a new session.
 */
export function importCouncilPack(
  bundle: CouncilPackBundle,
  options: { newTitle?: string } = {},
): { ok: true; councilId: string; title: string } {
  const verification = verifyCouncilPack(bundle);
  if (!verification.valid) {
    throw new Error(`CouncilPack verification failed: ${verification.errors.join(' ')}`);
  }

  const title = options.newTitle?.trim() || bundle.title || 'Imported Council Pack';
  const markdown = bundle.files['manuscript/report.md'] ?? '';
  const targetCouncilId = allocateFreshCouncilId(title, hasCouncilSessionInDb);
  const now = new Date().toISOString();

  runInTransaction((db) => {
    const sessionCols = getTableColumns(db, 'chat_sessions');
    insertRowMatchingColumns(
      db,
      'chat_sessions',
      {
        id: targetCouncilId,
        title,
        research_brief: title,
        default_model: 'gemini-2.5-flash',
        provider_policy_json: '{}',
        monitor_json: '{}',
        report_title: title,
        report_markdown: markdown,
        report_revision: 1,
        report_word_count: markdown.trim() ? markdown.trim().split(/\s+/).length : 0,
        created_at: now,
        updated_at: now,
      },
      sessionCols,
    );
    const branchCols = getTableColumns(db, 'chat_branches');
    insertRowMatchingColumns(
      db,
      'chat_branches',
      {
        council_id: targetCouncilId,
        branch_id: 'main',
        parent_branch_id: null,
        fork_after_seq: 0,
        label: 'Main',
        created_at: now,
      },
      branchCols,
    );
  });

  clearCouncilSessionCache();
  return { ok: true, councilId: targetCouncilId, title };
}

export type { CouncilSession };
