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
import { getProjectsDb, getProjectsDbPath } from './projectsDb';
import {
  assertEmbargoExportAllowed,
  filterSensitiveRowsForExport,
  isRawAudioArtifactPath,
  type EmbargoSegmentInput,
} from './embargoExportGate';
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

export interface ProjectBundleScholarlyFeatures {
  projects: Array<Record<string, unknown>>;
  projectChapters: Array<Record<string, unknown>>;
  noveltyAnalyses: Array<Record<string, unknown>>;
  disagreementAnalyses: Array<Record<string, unknown>>;
  trackedTerms: Array<Record<string, unknown>>;
  termSourceDefinitions: Array<Record<string, unknown>>;
  draftAudits: Array<Record<string, unknown>>;
  draftAuditItems: Array<Record<string, unknown>>;
  libraryNotes: Array<Record<string, unknown>>;
  projectCoherenceRuns: Array<Record<string, unknown>>;
  roundtripImports: Array<Record<string, unknown>>;
  roundtripItems: Array<Record<string, unknown>>;
  writingRecordEvents: Array<Record<string, unknown>>;
  metaAnalysisStudies: Array<Record<string, unknown>>;
  chronologyEvents?: Array<Record<string, unknown>>;
  peopleEntities?: Array<Record<string, unknown>>;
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
  scholarlyFeatures?: ProjectBundleScholarlyFeatures;
  excludedSensitiveArtifacts?: string[];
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
  scholarlyRows?: number;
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

  // Session-scoped scholarly feature records from projects.db (only if projects.db exists)
  const excludedSensitiveArtifacts: string[] = [];
  let scholarlyFeatures: ProjectBundleScholarlyFeatures | undefined;
  let scholarlyRowCount = 0;
  const offRecordSegmentsForGate: EmbargoSegmentInput[] = [];

  try {
    const projectsDbPath = getProjectsDbPath();
    if (projectsDbPath && (projectsDbPath === ':memory:' || fs.existsSync(projectsDbPath))) {
      const pdb = getProjectsDb();
      const chapterRowsForSession = queryRowsIfTable(
        pdb,
        'project_chapters',
        'SELECT * FROM project_chapters WHERE session_id = ? ORDER BY order_index ASC',
        cleanId,
      );
      const projectIds = Array.from(
        new Set(chapterRowsForSession.map((c) => String(c.project_id ?? '')).filter(Boolean)),
      );
      let projects: Array<Record<string, unknown>> = [];
      let projectCoherenceRuns: Array<Record<string, unknown>> = [];
      if (projectIds.length > 0) {
        const ph = projectIds.map(() => '?').join(', ');
        projects = queryRowsIfTable(
          pdb,
          'projects',
          `SELECT * FROM projects WHERE id IN (${ph}) ORDER BY created_at ASC`,
          ...projectIds,
        );
        projectCoherenceRuns = queryRowsIfTable(
          pdb,
          'project_coherence_runs',
          `SELECT * FROM project_coherence_runs WHERE project_id IN (${ph}) ORDER BY created_at ASC`,
          ...projectIds,
        );
      }

      const noveltyAnalyses = queryRowsIfTable(
        pdb,
        'novelty_analyses',
        'SELECT * FROM novelty_analyses WHERE session_id = ? ORDER BY created_at ASC',
        cleanId,
      );
      const disagreementAnalyses = queryRowsIfTable(
        pdb,
        'disagreement_analyses',
        'SELECT * FROM disagreement_analyses WHERE session_id = ? ORDER BY created_at ASC',
        cleanId,
      );
      const trackedTerms = queryRowsIfTable(
        pdb,
        'tracked_terms',
        'SELECT * FROM tracked_terms WHERE session_id = ? ORDER BY updated_at ASC',
        cleanId,
      );
      let termSourceDefinitions: Array<Record<string, unknown>> = [];
      if (trackedTerms.length > 0) {
        const termIds = trackedTerms.map((t) => String(t.id ?? '')).filter(Boolean);
        if (termIds.length > 0) {
          const ph = termIds.map(() => '?').join(', ');
          termSourceDefinitions = queryRowsIfTable(
            pdb,
            'term_source_definitions',
            `SELECT * FROM term_source_definitions WHERE term_id IN (${ph})`,
            ...termIds,
          );
        }
      }

      const draftAudits = queryRowsIfTable(
        pdb,
        'draft_audits',
        'SELECT * FROM draft_audits WHERE session_id = ? ORDER BY created_at ASC',
        cleanId,
      );
      let draftAuditItems: Array<Record<string, unknown>> = [];
      if (draftAudits.length > 0) {
        const auditIds = draftAudits.map((a) => String(a.id ?? '')).filter(Boolean);
        if (auditIds.length > 0) {
          const ph = auditIds.map(() => '?').join(', ');
          draftAuditItems = queryRowsIfTable(
            pdb,
            'draft_audit_items',
            `SELECT * FROM draft_audit_items WHERE audit_id IN (${ph}) ORDER BY item_index ASC`,
            ...auditIds,
          );
        }
      }

      const rawLibraryNotes = queryRowsIfTable(
        pdb,
        'library_notes',
        'SELECT * FROM library_notes WHERE session_id = ? ORDER BY created_at ASC',
        cleanId,
      );
      const filteredNotes = filterSensitiveRowsForExport(rawLibraryNotes);
      if (filteredNotes.excludedCount > 0) {
        excludedSensitiveArtifacts.push(
          `library_notes:off_record(${filteredNotes.excludedCount})`,
        );
      }

      // Collect any off-record interview_segments rows (optional table) for the Embargo Export Gate
      if (tableExists(pdb, 'interview_segments')) {
        const segRows = queryRowsIfTable(
          pdb,
          'interview_segments',
          'SELECT * FROM interview_segments WHERE session_id = ?',
          cleanId,
        );
        for (const seg of segRows) {
          const cls = String(seg.classification ?? '').toLowerCase();
          if (cls === 'off_record' || cls === 'embargoed') {
            offRecordSegmentsForGate.push({
              id: String(seg.id ?? 'seg'),
              classification: cls === 'embargoed' ? 'embargoed' : 'off_record',
              text: String(seg.text ?? seg.quote ?? ''),
              speaker: typeof seg.speaker === 'string' ? seg.speaker : undefined,
              embargoUntil: typeof seg.embargo_until === 'string' ? seg.embargo_until : null,
            });
          }
        }
        const filteredSegs = filterSensitiveRowsForExport(segRows);
        if (filteredSegs.excludedCount > 0) {
          excludedSensitiveArtifacts.push(
            `interview_segments:off_record(${filteredSegs.excludedCount})`,
          );
        }
      }

      const roundtripImports = queryRowsIfTable(
        pdb,
        'roundtrip_imports',
        'SELECT * FROM roundtrip_imports WHERE session_id = ? ORDER BY created_at ASC',
        cleanId,
      );
      let roundtripItems: Array<Record<string, unknown>> = [];
      if (roundtripImports.length > 0) {
        const impIds = roundtripImports.map((r) => String(r.id ?? '')).filter(Boolean);
        if (impIds.length > 0) {
          const ph = impIds.map(() => '?').join(', ');
          roundtripItems = queryRowsIfTable(
            pdb,
            'roundtrip_items',
            `SELECT * FROM roundtrip_items WHERE import_id IN (${ph}) ORDER BY paragraph_index ASC`,
            ...impIds,
          );
        }
      }

      const writingRecordEvents = queryRowsIfTable(
        pdb,
        'writing_record_events',
        'SELECT * FROM writing_record_events WHERE session_id = ? ORDER BY created_at ASC',
        cleanId,
      );
      const metaAnalysisStudies = queryRowsIfTable(
        pdb,
        'meta_analysis_studies',
        'SELECT * FROM meta_analysis_studies WHERE session_id = ? ORDER BY year ASC',
        cleanId,
      );

      const chronologyEvents = tableExists(pdb, 'chronology_events')
        ? filterSensitiveRowsForExport(
            queryRowsIfTable(
              pdb,
              'chronology_events',
              'SELECT * FROM chronology_events WHERE session_id = ?',
              cleanId,
            ),
          ).keptRows
        : undefined;
      const peopleEntities = tableExists(pdb, 'people_entities')
        ? queryRowsIfTable(
            pdb,
            'people_entities',
            'SELECT * FROM people_entities WHERE session_id = ?',
            cleanId,
          )
        : undefined;

      scholarlyRowCount =
        projects.length +
        chapterRowsForSession.length +
        noveltyAnalyses.length +
        disagreementAnalyses.length +
        trackedTerms.length +
        termSourceDefinitions.length +
        draftAudits.length +
        draftAuditItems.length +
        filteredNotes.keptRows.length +
        projectCoherenceRuns.length +
        roundtripImports.length +
        roundtripItems.length +
        writingRecordEvents.length +
        metaAnalysisStudies.length +
        (chronologyEvents?.length ?? 0) +
        (peopleEntities?.length ?? 0);

      if (scholarlyRowCount > 0) {
        scholarlyFeatures = {
          projects,
          projectChapters: chapterRowsForSession,
          noveltyAnalyses,
          disagreementAnalyses,
          trackedTerms,
          termSourceDefinitions,
          draftAudits,
          draftAuditItems,
          libraryNotes: filteredNotes.keptRows,
          projectCoherenceRuns,
          roundtripImports,
          roundtripItems,
          writingRecordEvents,
          metaAnalysisStudies,
          ...(chronologyEvents ? { chronologyEvents } : {}),
          ...(peopleEntities ? { peopleEntities } : {}),
        };
      }
    }
  } catch {
    scholarlyFeatures = undefined;
  }

  // Enforce Embargo Export Gate on both live and persisted manuscript markdown before packaging unencrypted portable bundle
  const liveSession = getCouncilSession(cleanId);
  const liveMarkdown =
    typeof liveSession?.report?.markdown === 'string' ? liveSession.report.markdown : '';
  const persistedMarkdown =
    typeof sessionRow.report_markdown === 'string' ? sessionRow.report_markdown : '';
  const reportMarkdown =
    liveMarkdown && persistedMarkdown && liveMarkdown !== persistedMarkdown
      ? `${liveMarkdown}\n\n${persistedMarkdown}`
      : liveMarkdown || persistedMarkdown;
  if (reportMarkdown) {
    assertEmbargoExportAllowed(reportMarkdown, offRecordSegmentsForGate);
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

  // Include external artifact blobs safely (strictly excluding raw interview audio files)
  const baseWorkspacesDir = path.dirname(getArtifactsDir());
  const addedBlobs = new Set<string>();
  for (const art of artifacts) {
    const extPath = typeof art.external_path === 'string' ? art.external_path : null;
    const mimeType = typeof art.mime_type === 'string' ? art.mime_type : undefined;
    if (!extPath || addedBlobs.has(extPath)) continue;
    if (isRawAudioArtifactPath(extPath, mimeType)) {
      excludedSensitiveArtifacts.push(`blobs/${path.basename(extPath)}`);
      continue;
    }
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
    ...(scholarlyFeatures ? { scholarlyFeatures } : {}),
    ...(excludedSensitiveArtifacts.length > 0 ? { excludedSensitiveArtifacts } : {}),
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
    ...(scholarlyRowCount > 0 ? { scholarlyRows: scholarlyRowCount } : {}),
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
    if (
      entryPath !== PROJECT_BUNDLE_MANIFEST_FILE &&
      !Object.prototype.hasOwnProperty.call(manifest.files, entryPath)
    ) {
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

  // Restore session-scoped scholarly feature rows in projects.db (if present in bundle)
  if (payload.scholarlyFeatures) {
    const sf = payload.scholarlyFeatures;
    const pdb = getProjectsDb();
    let importedScholarly = 0;

    const projectIdMap = new Map<string, string>();
    const projCols = getTableColumns(pdb, 'projects');
    for (const row of sf.projects ?? []) {
      const oldId = String(row.id ?? '');
      const newId = `proj-imp-${crypto.randomBytes(5).toString('hex')}`;
      projectIdMap.set(oldId, newId);
      insertRowMatchingColumns(pdb, 'projects', { ...row, id: newId }, projCols);
      importedScholarly += 1;
    }

    const chapCols = getTableColumns(pdb, 'project_chapters');
    for (const row of sf.projectChapters ?? []) {
      const mappedProj = projectIdMap.get(String(row.project_id ?? ''));
      if (!mappedProj) continue;
      insertRowMatchingColumns(
        pdb,
        'project_chapters',
        {
          ...row,
          id: `chap-imp-${crypto.randomBytes(5).toString('hex')}`,
          project_id: mappedProj,
          session_id: targetCouncilId,
        },
        chapCols,
      );
      importedScholarly += 1;
    }

    const novCols = getTableColumns(pdb, 'novelty_analyses');
    for (const row of sf.noveltyAnalyses ?? []) {
      insertRowMatchingColumns(
        pdb,
        'novelty_analyses',
        { ...row, id: `nov-imp-${crypto.randomBytes(5).toString('hex')}`, session_id: targetCouncilId },
        novCols,
      );
      importedScholarly += 1;
    }

    const disCols = getTableColumns(pdb, 'disagreement_analyses');
    for (const row of sf.disagreementAnalyses ?? []) {
      insertRowMatchingColumns(
        pdb,
        'disagreement_analyses',
        { ...row, id: `dis-imp-${crypto.randomBytes(5).toString('hex')}`, session_id: targetCouncilId },
        disCols,
      );
      importedScholarly += 1;
    }

    const termIdMap = new Map<string, string>();
    const termCols = getTableColumns(pdb, 'tracked_terms');
    for (const row of sf.trackedTerms ?? []) {
      const oldId = String(row.id ?? '');
      const newId = `term-imp-${crypto.randomBytes(5).toString('hex')}`;
      termIdMap.set(oldId, newId);
      insertRowMatchingColumns(
        pdb,
        'tracked_terms',
        { ...row, id: newId, session_id: targetCouncilId },
        termCols,
      );
      importedScholarly += 1;
    }

    const defCols = getTableColumns(pdb, 'term_source_definitions');
    for (const row of sf.termSourceDefinitions ?? []) {
      const mappedTerm = termIdMap.get(String(row.term_id ?? ''));
      if (!mappedTerm) continue;
      insertRowMatchingColumns(
        pdb,
        'term_source_definitions',
        { ...row, id: `tdef-imp-${crypto.randomBytes(5).toString('hex')}`, term_id: mappedTerm },
        defCols,
      );
      importedScholarly += 1;
    }

    const auditIdMap = new Map<string, string>();
    const auditCols = getTableColumns(pdb, 'draft_audits');
    for (const row of sf.draftAudits ?? []) {
      const oldId = String(row.id ?? '');
      const newId = `daud-imp-${crypto.randomBytes(5).toString('hex')}`;
      auditIdMap.set(oldId, newId);
      insertRowMatchingColumns(
        pdb,
        'draft_audits',
        { ...row, id: newId, session_id: targetCouncilId },
        auditCols,
      );
      importedScholarly += 1;
    }

    const auditItemCols = getTableColumns(pdb, 'draft_audit_items');
    for (const row of sf.draftAuditItems ?? []) {
      const mappedAudit = auditIdMap.get(String(row.audit_id ?? ''));
      if (!mappedAudit) continue;
      insertRowMatchingColumns(
        pdb,
        'draft_audit_items',
        { ...row, id: `dai-imp-${crypto.randomBytes(5).toString('hex')}`, audit_id: mappedAudit },
        auditItemCols,
      );
      importedScholarly += 1;
    }

    const noteCols = getTableColumns(pdb, 'library_notes');
    for (const row of sf.libraryNotes ?? []) {
      insertRowMatchingColumns(
        pdb,
        'library_notes',
        { ...row, id: `ln-imp-${crypto.randomBytes(5).toString('hex')}`, session_id: targetCouncilId },
        noteCols,
      );
      importedScholarly += 1;
    }

    const cohCols = getTableColumns(pdb, 'project_coherence_runs');
    for (const row of sf.projectCoherenceRuns ?? []) {
      const mappedProj = projectIdMap.get(String(row.project_id ?? ''));
      if (!mappedProj) continue;
      insertRowMatchingColumns(
        pdb,
        'project_coherence_runs',
        { ...row, id: `coh-imp-${crypto.randomBytes(5).toString('hex')}`, project_id: mappedProj },
        cohCols,
      );
      importedScholarly += 1;
    }

    const rtIdMap = new Map<string, string>();
    const rtImpCols = getTableColumns(pdb, 'roundtrip_imports');
    for (const row of sf.roundtripImports ?? []) {
      const oldId = String(row.id ?? '');
      const newId = `rt-imp-${crypto.randomBytes(5).toString('hex')}`;
      rtIdMap.set(oldId, newId);
      insertRowMatchingColumns(
        pdb,
        'roundtrip_imports',
        { ...row, id: newId, session_id: targetCouncilId },
        rtImpCols,
      );
      importedScholarly += 1;
    }

    const rtItemCols = getTableColumns(pdb, 'roundtrip_items');
    for (const row of sf.roundtripItems ?? []) {
      const mappedImp = rtIdMap.get(String(row.import_id ?? ''));
      if (!mappedImp) continue;
      insertRowMatchingColumns(
        pdb,
        'roundtrip_items',
        { ...row, id: `rti-imp-${crypto.randomBytes(5).toString('hex')}`, import_id: mappedImp },
        rtItemCols,
      );
      importedScholarly += 1;
    }

    const wrCols = getTableColumns(pdb, 'writing_record_events');
    for (const row of sf.writingRecordEvents ?? []) {
      insertRowMatchingColumns(
        pdb,
        'writing_record_events',
        { ...row, id: `wr-imp-${crypto.randomBytes(5).toString('hex')}`, session_id: targetCouncilId },
        wrCols,
      );
      importedScholarly += 1;
    }

    const metaCols = getTableColumns(pdb, 'meta_analysis_studies');
    for (const row of sf.metaAnalysisStudies ?? []) {
      insertRowMatchingColumns(
        pdb,
        'meta_analysis_studies',
        { ...row, id: `ma-imp-${crypto.randomBytes(5).toString('hex')}`, session_id: targetCouncilId },
        metaCols,
      );
      importedScholarly += 1;
    }

    if (importedScholarly > 0) {
      counts.scholarlyRows = importedScholarly;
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
