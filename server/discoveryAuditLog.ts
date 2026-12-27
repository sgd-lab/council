import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { runMigrations, type SchemaMigration } from './dbMigrations';

export type DiscoveryOperationType =
  | 'provider_search'
  | 'citation_backward'
  | 'citation_forward'
  | 'co_citation'
  | 'full_text_fetch';

export type DiscoveryRunStatus =
  | 'running'
  | 'completed'
  | 'saturated'
  | 'aborted'
  | 'failed';

export interface DiscoverySaturationMetrics {
  roundNumber: number;
  newUniquePapersThisStep: number;
  cumulativeUniquePapers: number;
  marginalGainRatio: number;
  constraintCoverageRatio: number;
  uncoveredConstraintIds: string[];
  saturated: boolean;
  stopReason?: 'recall_saturated' | 'all_constraints_covered' | 'round_budget_reached' | 'aborted';
}

export interface DiscoveryRunRecord {
  runId: string;
  initialPrompt: string;
  decomposedSubQueries: string[];
  providers: string[];
  config: Record<string, unknown>;
  status: DiscoveryRunStatus;
  totalQueries: number;
  totalRawHits: number;
  totalUniquePapers: number;
  saturationMetrics: DiscoverySaturationMetrics;
  replayManifestSha256: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface DiscoveryQueryLogEntry {
  id: number;
  runId: string;
  sequenceIndex: number;
  roundNumber: number;
  operationType: DiscoveryOperationType;
  providerName: string;
  subQuery: string;
  queryParams: Record<string, unknown>;
  queryParamsJson: string;
  replayKeySha256: string;
  executedAt: string;
  latencyMs: number;
  rawHitCount: number;
  newlyDiscoveredPaperIds: string[];
  cumulativeUniqueCount: number;
  saturationMetrics: DiscoverySaturationMetrics;
  errorMessage: string | null;
}

export interface DiscoveryReplayManifestEntry {
  sequenceIndex: number;
  roundNumber: number;
  operationType: DiscoveryOperationType;
  providerName: string;
  subQuery: string;
  queryParams: Record<string, unknown>;
  queryParamsJson: string;
  replayKeySha256: string;
  executedAt: string;
  rawHitCount: number;
  newlyDiscoveredPaperIds: string[];
  cumulativeUniqueCount: number;
  saturationMetrics: DiscoverySaturationMetrics;
}

export interface DiscoveryReplayManifest {
  schemaVersion: '1.0.0';
  prismaAuditStandard: 'PRISMA-2020-Search-Replay';
  runId: string;
  initialPrompt: string;
  decomposedSubQueries: string[];
  providers: string[];
  config: Record<string, unknown>;
  status: DiscoveryRunStatus;
  startedAt: string;
  completedAt: string | null;
  totalQueries: number;
  totalRawHits: number;
  totalUniquePapers: number;
  saturationMetrics: DiscoverySaturationMetrics;
  entries: DiscoveryReplayManifestEntry[];
  manifestSha256: string;
}

export interface DiscoveryReplayExecutorResult {
  rawHitCount: number;
  paperIds: string[];
  errorMessage?: string | null;
}

export type DiscoveryReplayExecutor = (
  entry: DiscoveryReplayManifestEntry,
) => Promise<DiscoveryReplayExecutorResult> | DiscoveryReplayExecutorResult;

export interface DiscoveryReplayStepResult {
  sequenceIndex: number;
  replayKeySha256: string;
  recomputedReplayKeySha256: string;
  replayKeyMatches: boolean;
  expectedRawHitCount: number;
  replayedRawHitCount: number;
  rawHitCountMatches: boolean;
  expectedNewlyDiscoveredPaperIds: string[];
  replayedNewlyDiscoveredPaperIds: string[];
  newlyDiscoveredMatches: boolean;
  matched: boolean;
  errorMessage: string | null;
}

export interface DiscoveryReplayVerificationResult {
  runId: string;
  manifestSha256: string;
  recomputedManifestSha256: string;
  manifestIntegrityValid: boolean;
  deterministicMatch: boolean;
  totalSteps: number;
  matchedSteps: number;
  mismatchedSteps: number;
  expectedUniquePaperIds: string[];
  replayedUniquePaperIds: string[];
  exactPaperSetMatch: boolean;
  stepResults: DiscoveryReplayStepResult[];
}

const DEFAULT_DISCOVERY_AUDIT_DB_PATH = path.resolve(
  process.cwd(),
  '.council-workspaces',
  'discovery-audit.db',
);

let customDbPathForTests: string | null = null;
let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;

export function getDiscoveryAuditDbPath(): string {
  return customDbPathForTests ?? DEFAULT_DISCOVERY_AUDIT_DB_PATH;
}

export function setDiscoveryAuditDbPathForTests(dbPath: string | null): void {
  closeDiscoveryAuditDb();
  customDbPathForTests = dbPath ? path.resolve(dbPath) : null;
}

export function closeDiscoveryAuditDb(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      dbInstance = null;
    }
    dbInstance = null;
    dbInstancePath = null;
  }
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computeDiscoveryReplayKey(params: {
  providerName: string;
  operationType: DiscoveryOperationType;
  subQuery: string;
  queryParams: Record<string, unknown>;
}): string {
  const canonicalPayload = canonicalJsonStringify({
    operationType: params.operationType,
    providerName: params.providerName.trim().toLowerCase(),
    queryParams: params.queryParams,
    subQuery: params.subQuery.trim(),
  });
  return sha256Hex(canonicalPayload);
}

export function computeManifestSha256(params: {
  runId: string;
  initialPrompt: string;
  decomposedSubQueries: string[];
  providers: string[];
  entries: Array<{
    sequenceIndex: number;
    roundNumber: number;
    operationType: DiscoveryOperationType;
    providerName: string;
    subQuery: string;
    replayKeySha256: string;
    rawHitCount: number;
    newlyDiscoveredPaperIds: string[];
  }>;
}): string {
  return sha256Hex(
    canonicalJsonStringify({
      decomposedSubQueries: params.decomposedSubQueries,
      entries: params.entries.map((e) => ({
        newlyDiscoveredPaperIds: e.newlyDiscoveredPaperIds,
        operationType: e.operationType,
        providerName: e.providerName,
        rawHitCount: e.rawHitCount,
        replayKeySha256: e.replayKeySha256,
        roundNumber: e.roundNumber,
        sequenceIndex: e.sequenceIndex,
        subQuery: e.subQuery,
      })),
      initialPrompt: params.initialPrompt,
      providers: params.providers,
      runId: params.runId,
    }),
  );
}

export const DISCOVERY_AUDIT_DB_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'baseline_discovery_audit_schema_v1',
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE IF NOT EXISTS discovery_runs (
          run_id TEXT PRIMARY KEY,
          initial_prompt TEXT NOT NULL,
          decomposed_sub_queries_json TEXT NOT NULL,
          providers_json TEXT NOT NULL,
          config_json TEXT NOT NULL,
          status TEXT NOT NULL,
          total_queries INTEGER NOT NULL DEFAULT 0,
          total_raw_hits INTEGER NOT NULL DEFAULT 0,
          total_unique_papers INTEGER NOT NULL DEFAULT 0,
          saturation_metrics_json TEXT NOT NULL,
          replay_manifest_sha256 TEXT,
          started_at TEXT NOT NULL,
          completed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS discovery_query_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES discovery_runs(run_id) ON DELETE CASCADE,
          sequence_index INTEGER NOT NULL,
          round_number INTEGER NOT NULL,
          operation_type TEXT NOT NULL,
          provider_name TEXT NOT NULL,
          sub_query TEXT NOT NULL,
          query_params_json TEXT NOT NULL,
          replay_key_sha256 TEXT NOT NULL,
          executed_at TEXT NOT NULL,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          raw_hit_count INTEGER NOT NULL DEFAULT 0,
          newly_discovered_paper_ids_json TEXT NOT NULL,
          cumulative_unique_count INTEGER NOT NULL DEFAULT 0,
          saturation_metrics_json TEXT NOT NULL,
          error_message TEXT
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_discovery_query_log_run_seq
          ON discovery_query_log (run_id, sequence_index);

        CREATE INDEX IF NOT EXISTS idx_discovery_query_log_replay_key
          ON discovery_query_log (replay_key_sha256);

        CREATE INDEX IF NOT EXISTS idx_discovery_runs_started_at
          ON discovery_runs (started_at DESC);
      `);
    },
    down(db: DatabaseSync): void {
      db.exec(`
        DROP INDEX IF EXISTS idx_discovery_runs_started_at;
        DROP INDEX IF EXISTS idx_discovery_query_log_replay_key;
        DROP INDEX IF EXISTS idx_discovery_query_log_run_seq;
        DROP TABLE IF EXISTS discovery_query_log;
        DROP TABLE IF EXISTS discovery_runs;
      `);
    },
  },
];

interface DiscoveryAuditStmts {
  insertQueryLog: StatementSync;
  updateRunAfterLog: StatementSync;
  updateRunAfterBatch: StatementSync;
  getRunById: StatementSync;
  getQueryLogsByRun: StatementSync;
  deleteRunsForCouncil: StatementSync;
}

const discoveryAuditStmtsByDb = new WeakMap<DatabaseSync, DiscoveryAuditStmts>();

function getDiscoveryAuditStmts(db: DatabaseSync): DiscoveryAuditStmts {
  let stmts = discoveryAuditStmtsByDb.get(db);
  if (!stmts) {
    stmts = {
      insertQueryLog: db.prepare(
        `INSERT INTO discovery_query_log (
          run_id,
          sequence_index,
          round_number,
          operation_type,
          provider_name,
          sub_query,
          query_params_json,
          replay_key_sha256,
          executed_at,
          latency_ms,
          raw_hit_count,
          newly_discovered_paper_ids_json,
          cumulative_unique_count,
          saturation_metrics_json,
          error_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      updateRunAfterLog: db.prepare(
        `UPDATE discovery_runs
         SET total_queries = total_queries + 1,
             total_raw_hits = total_raw_hits + ?,
             total_unique_papers = ?,
             saturation_metrics_json = ?
         WHERE run_id = ?`,
      ),
      updateRunAfterBatch: db.prepare(
        `UPDATE discovery_runs
         SET total_queries = total_queries + ?,
             total_raw_hits = total_raw_hits + ?,
             total_unique_papers = ?,
             saturation_metrics_json = ?
         WHERE run_id = ?`,
      ),
      getRunById: db.prepare(`SELECT * FROM discovery_runs WHERE run_id = ?`),
      getQueryLogsByRun: db.prepare(
        `SELECT * FROM discovery_query_log WHERE run_id = ? ORDER BY sequence_index ASC, id ASC`,
      ),
      deleteRunsForCouncil: db.prepare(
        `DELETE FROM discovery_runs
         WHERE json_valid(config_json) AND json_extract(config_json, '$.councilId') = ?`,
      ),
    };
    discoveryAuditStmtsByDb.set(db, stmts);
  }
  return stmts;
}

function runWithSavepoint<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('SAVEPOINT discovery_audit_op');
  try {
    const result = fn();
    db.exec('RELEASE SAVEPOINT discovery_audit_op');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT discovery_audit_op');
      db.exec('RELEASE SAVEPOINT discovery_audit_op');
    } catch {
      // ignore rollback cleanup errors
    }
    throw err;
  }
}

function initializeDiscoveryAuditSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  runMigrations(db, DISCOVERY_AUDIT_DB_MIGRATIONS);
  // Idempotent partial expression index accelerating COUNT/SELECT/DELETE by config_json $.councilId.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_discovery_runs_council_id
      ON discovery_runs (json_extract(config_json, '$.councilId'))
      WHERE json_valid(config_json);
  `);
}

export function getDiscoveryAuditDb(explicitPath?: string): DatabaseSync {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const db = new DatabaseSync(resolved);
    initializeDiscoveryAuditSchema(db);
    return db;
  }

  const targetPath = getDiscoveryAuditDbPath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }

  closeDiscoveryAuditDb();
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const db = new DatabaseSync(targetPath);
  initializeDiscoveryAuditSchema(db);
  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

interface DiscoveryRunRow {
  run_id: string;
  initial_prompt: string;
  decomposed_sub_queries_json: string;
  providers_json: string;
  config_json: string;
  status: string;
  total_queries: number;
  total_raw_hits: number;
  total_unique_papers: number;
  saturation_metrics_json: string;
  replay_manifest_sha256: string | null;
  started_at: string;
  completed_at: string | null;
}

interface DiscoveryQueryLogRow {
  id: number;
  run_id: string;
  sequence_index: number;
  round_number: number;
  operation_type: string;
  provider_name: string;
  sub_query: string;
  query_params_json: string;
  replay_key_sha256: string;
  executed_at: string;
  latency_ms: number;
  raw_hit_count: number;
  newly_discovered_paper_ids_json: string;
  cumulative_unique_count: number;
  saturation_metrics_json: string;
  error_message: string | null;
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const DEFAULT_SATURATION_METRICS: DiscoverySaturationMetrics = {
  roundNumber: 0,
  newUniquePapersThisStep: 0,
  cumulativeUniquePapers: 0,
  marginalGainRatio: 0,
  constraintCoverageRatio: 0,
  uncoveredConstraintIds: [],
  saturated: false,
};

function mapRunRow(row: DiscoveryRunRow): DiscoveryRunRecord {
  return {
    runId: row.run_id,
    initialPrompt: row.initial_prompt,
    decomposedSubQueries: parseJsonSafe<string[]>(row.decomposed_sub_queries_json, []),
    providers: parseJsonSafe<string[]>(row.providers_json, []),
    config: parseJsonSafe<Record<string, unknown>>(row.config_json, {}),
    status: row.status as DiscoveryRunStatus,
    totalQueries: Number(row.total_queries ?? 0),
    totalRawHits: Number(row.total_raw_hits ?? 0),
    totalUniquePapers: Number(row.total_unique_papers ?? 0),
    saturationMetrics: parseJsonSafe<DiscoverySaturationMetrics>(
      row.saturation_metrics_json,
      DEFAULT_SATURATION_METRICS,
    ),
    replayManifestSha256: row.replay_manifest_sha256 ?? null,
    startedAt: row.started_at,
    completedAt: row.completed_at ?? null,
  };
}

function mapQueryLogRow(row: DiscoveryQueryLogRow): DiscoveryQueryLogEntry {
  return {
    id: Number(row.id),
    runId: row.run_id,
    sequenceIndex: Number(row.sequence_index),
    roundNumber: Number(row.round_number),
    operationType: row.operation_type as DiscoveryOperationType,
    providerName: row.provider_name,
    subQuery: row.sub_query,
    queryParams: parseJsonSafe<Record<string, unknown>>(row.query_params_json, {}),
    queryParamsJson: row.query_params_json,
    replayKeySha256: row.replay_key_sha256,
    executedAt: row.executed_at,
    latencyMs: Number(row.latency_ms ?? 0),
    rawHitCount: Number(row.raw_hit_count ?? 0),
    newlyDiscoveredPaperIds: parseJsonSafe<string[]>(row.newly_discovered_paper_ids_json, []),
    cumulativeUniqueCount: Number(row.cumulative_unique_count ?? 0),
    saturationMetrics: parseJsonSafe<DiscoverySaturationMetrics>(
      row.saturation_metrics_json,
      DEFAULT_SATURATION_METRICS,
    ),
    errorMessage: row.error_message ?? null,
  };
}

export function createDiscoveryRun(params: {
  runId?: string;
  initialPrompt: string;
  decomposedSubQueries: string[];
  providers: string[];
  config?: Record<string, unknown>;
  startedAt?: string;
  db?: DatabaseSync;
}): DiscoveryRunRecord {
  const db = params.db ?? getDiscoveryAuditDb();
  const runId = params.runId?.trim() || `disc_${crypto.randomUUID()}`;
  const startedAt = params.startedAt ?? new Date().toISOString();
  const subQueriesJson = canonicalJsonStringify(params.decomposedSubQueries);
  const providersJson = canonicalJsonStringify(params.providers);
  const configJson = canonicalJsonStringify(params.config ?? {});
  const saturationJson = canonicalJsonStringify(DEFAULT_SATURATION_METRICS);

  db.prepare(
    `INSERT INTO discovery_runs (
      run_id,
      initial_prompt,
      decomposed_sub_queries_json,
      providers_json,
      config_json,
      status,
      total_queries,
      total_raw_hits,
      total_unique_papers,
      saturation_metrics_json,
      replay_manifest_sha256,
      started_at,
      completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, NULL, ?, NULL)`,
  ).run(
    runId,
    params.initialPrompt,
    subQueriesJson,
    providersJson,
    configJson,
    'running',
    saturationJson,
    startedAt,
  );

  const created = getDiscoveryRun(runId, db);
  if (!created) {
    throw new Error(`Failed to persist discovery run ${runId}`);
  }
  return created;
}

export function updateDiscoveryRunSubQueries(
  runId: string,
  decomposedSubQueries: string[],
  db?: DatabaseSync,
): void {
  const targetDb = db ?? getDiscoveryAuditDb();
  targetDb
    .prepare(`UPDATE discovery_runs SET decomposed_sub_queries_json = ? WHERE run_id = ?`)
    .run(canonicalJsonStringify(decomposedSubQueries), runId);
}

export interface AppendDiscoveryQueryLogInput {
  runId: string;
  sequenceIndex: number;
  roundNumber: number;
  operationType: DiscoveryOperationType;
  providerName: string;
  subQuery: string;
  queryParams: Record<string, unknown>;
  executedAt?: string;
  latencyMs?: number;
  rawHitCount: number;
  newlyDiscoveredPaperIds: string[];
  cumulativeUniqueCount: number;
  saturationMetrics: DiscoverySaturationMetrics;
  errorMessage?: string | null;
  db?: DatabaseSync;
}

function prepareQueryLogInsertValues(params: AppendDiscoveryQueryLogInput) {
  const executedAt = params.executedAt ?? new Date().toISOString();
  const queryParamsJson = canonicalJsonStringify(params.queryParams);
  const replayKeySha256 = computeDiscoveryReplayKey({
    providerName: params.providerName,
    operationType: params.operationType,
    subQuery: params.subQuery,
    queryParams: params.queryParams,
  });
  const newlyDiscoveredJson = canonicalJsonStringify(params.newlyDiscoveredPaperIds);
  const saturationJson = canonicalJsonStringify(params.saturationMetrics);
  const latencyMs = Math.max(0, Math.round(params.latencyMs ?? 0));
  const rawHitCount = Math.max(0, Math.round(params.rawHitCount));
  const cumulativeUniqueCount = Math.max(0, Math.round(params.cumulativeUniqueCount));
  const errorMessage = params.errorMessage ?? null;
  return {
    executedAt,
    queryParamsJson,
    replayKeySha256,
    newlyDiscoveredJson,
    saturationJson,
    latencyMs,
    rawHitCount,
    cumulativeUniqueCount,
    errorMessage,
  };
}

function buildAppendedQueryLogEntry(
  id: number,
  params: AppendDiscoveryQueryLogInput,
  vals: ReturnType<typeof prepareQueryLogInsertValues>,
): DiscoveryQueryLogEntry {
  return {
    id,
    runId: params.runId,
    sequenceIndex: params.sequenceIndex,
    roundNumber: params.roundNumber,
    operationType: params.operationType,
    providerName: params.providerName,
    subQuery: params.subQuery,
    queryParams: parseJsonSafe<Record<string, unknown>>(vals.queryParamsJson, {}),
    queryParamsJson: vals.queryParamsJson,
    replayKeySha256: vals.replayKeySha256,
    executedAt: vals.executedAt,
    latencyMs: vals.latencyMs,
    rawHitCount: vals.rawHitCount,
    newlyDiscoveredPaperIds: [...params.newlyDiscoveredPaperIds],
    cumulativeUniqueCount: vals.cumulativeUniqueCount,
    saturationMetrics: {
      ...params.saturationMetrics,
      uncoveredConstraintIds: [...params.saturationMetrics.uncoveredConstraintIds],
    },
    errorMessage: vals.errorMessage,
  };
}

export function appendDiscoveryQueryLog(
  params: AppendDiscoveryQueryLogInput,
): DiscoveryQueryLogEntry {
  const db = params.db ?? getDiscoveryAuditDb();
  const stmts = getDiscoveryAuditStmts(db);
  const vals = prepareQueryLogInsertValues(params);

  const insertedId = runWithSavepoint(db, () => {
    const info = stmts.insertQueryLog.run(
      params.runId,
      params.sequenceIndex,
      params.roundNumber,
      params.operationType,
      params.providerName,
      params.subQuery,
      vals.queryParamsJson,
      vals.replayKeySha256,
      vals.executedAt,
      vals.latencyMs,
      vals.rawHitCount,
      vals.newlyDiscoveredJson,
      vals.cumulativeUniqueCount,
      vals.saturationJson,
      vals.errorMessage,
    );

    stmts.updateRunAfterLog.run(
      vals.rawHitCount,
      vals.cumulativeUniqueCount,
      vals.saturationJson,
      params.runId,
    );

    return Number(info.lastInsertRowid);
  });

  return buildAppendedQueryLogEntry(insertedId, params, vals);
}

export function appendDiscoveryQueryLogBatch(
  entries: readonly Omit<AppendDiscoveryQueryLogInput, 'db'>[],
  db?: DatabaseSync,
): DiscoveryQueryLogEntry[] {
  if (entries.length === 0) return [];
  const targetDb = db ?? getDiscoveryAuditDb();
  const stmts = getDiscoveryAuditStmts(targetDb);

  const prepared = entries.map((entry) => ({
    entry,
    vals: prepareQueryLogInsertValues(entry),
  }));

  const results: DiscoveryQueryLogEntry[] = new Array(prepared.length);

  runWithSavepoint(targetDb, () => {
    const runRollups = new Map<
      string,
      { count: number; rawHits: number; cumulativeUnique: number; saturationJson: string }
    >();

    for (let i = 0; i < prepared.length; i += 1) {
      const { entry, vals } = prepared[i];
      const info = stmts.insertQueryLog.run(
        entry.runId,
        entry.sequenceIndex,
        entry.roundNumber,
        entry.operationType,
        entry.providerName,
        entry.subQuery,
        vals.queryParamsJson,
        vals.replayKeySha256,
        vals.executedAt,
        vals.latencyMs,
        vals.rawHitCount,
        vals.newlyDiscoveredJson,
        vals.cumulativeUniqueCount,
        vals.saturationJson,
        vals.errorMessage,
      );
      results[i] = buildAppendedQueryLogEntry(Number(info.lastInsertRowid), entry, vals);

      const prev = runRollups.get(entry.runId);
      if (prev) {
        prev.count += 1;
        prev.rawHits += vals.rawHitCount;
        prev.cumulativeUnique = vals.cumulativeUniqueCount;
        prev.saturationJson = vals.saturationJson;
      } else {
        runRollups.set(entry.runId, {
          count: 1,
          rawHits: vals.rawHitCount,
          cumulativeUnique: vals.cumulativeUniqueCount,
          saturationJson: vals.saturationJson,
        });
      }
    }

    for (const [runId, rollup] of runRollups) {
      stmts.updateRunAfterBatch.run(
        rollup.count,
        rollup.rawHits,
        rollup.cumulativeUnique,
        rollup.saturationJson,
        runId,
      );
    }
  });

  return results;
}

export function completeDiscoveryRun(params: {
  runId: string;
  status: Exclude<DiscoveryRunStatus, 'running'>;
  totalRawHits?: number;
  totalUniquePapers?: number;
  saturationMetrics: DiscoverySaturationMetrics;
  completedAt?: string;
  db?: DatabaseSync;
}): DiscoveryRunRecord {
  const db = params.db ?? getDiscoveryAuditDb();
  const completedAt = params.completedAt ?? new Date().toISOString();
  const existing = getDiscoveryRun(params.runId, db);
  if (!existing) {
    throw new Error(`Discovery run not found: ${params.runId}`);
  }

  const logs = getDiscoveryQueryLogs(params.runId, db);
  const manifestSha256 = computeManifestSha256({
    runId: existing.runId,
    initialPrompt: existing.initialPrompt,
    decomposedSubQueries: existing.decomposedSubQueries,
    providers: existing.providers,
    entries: logs,
  });

  const finalRawHits = params.totalRawHits ?? existing.totalRawHits;
  const finalUniquePapers = params.totalUniquePapers ?? existing.totalUniquePapers;

  db.prepare(
    `UPDATE discovery_runs
     SET status = ?,
         total_raw_hits = ?,
         total_unique_papers = ?,
         saturation_metrics_json = ?,
         replay_manifest_sha256 = ?,
         completed_at = ?
     WHERE run_id = ?`,
  ).run(
    params.status,
    Math.max(0, Math.round(finalRawHits)),
    Math.max(0, Math.round(finalUniquePapers)),
    canonicalJsonStringify(params.saturationMetrics),
    manifestSha256,
    completedAt,
    params.runId,
  );

  const updated = getDiscoveryRun(params.runId, db);
  if (!updated) {
    throw new Error(`Failed to load completed discovery run ${params.runId}`);
  }
  return updated;
}

export function getDiscoveryRun(runId: string, db?: DatabaseSync): DiscoveryRunRecord | null {
  const targetDb = db ?? getDiscoveryAuditDb();
  const row = getDiscoveryAuditStmts(targetDb).getRunById.get(runId) as unknown as DiscoveryRunRow | undefined;
  return row ? mapRunRow(row) : null;
}

export function getDiscoveryQueryLogs(
  runId: string,
  db?: DatabaseSync,
): DiscoveryQueryLogEntry[] {
  const targetDb = db ?? getDiscoveryAuditDb();
  const rows = getDiscoveryAuditStmts(targetDb).getQueryLogsByRun.all(runId) as unknown as DiscoveryQueryLogRow[];
  return rows.map(mapQueryLogRow);
}

export function deleteDiscoveryRunsForCouncil(councilId: string): number {
  const db = getDiscoveryAuditDb();
  try {
    const res = getDiscoveryAuditStmts(db).deleteRunsForCouncil.run(councilId);
    return Number(res.changes ?? 0);
  } catch {
    return 0;
  }
}

export function listDiscoveryRuns(limit = 50, db?: DatabaseSync): DiscoveryRunRecord[] {
  const targetDb = db ?? getDiscoveryAuditDb();
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
  const rows = targetDb
    .prepare(`SELECT * FROM discovery_runs ORDER BY started_at DESC LIMIT ?`)
    .all(safeLimit) as unknown as DiscoveryRunRow[];
  return rows.map(mapRunRow);
}

export function exportDiscoveryReplayManifest(
  runId: string,
  db?: DatabaseSync,
): DiscoveryReplayManifest {
  const targetDb = db ?? getDiscoveryAuditDb();
  const run = getDiscoveryRun(runId, targetDb);
  if (!run) {
    throw new Error(`Discovery run not found: ${runId}`);
  }
  const logs = getDiscoveryQueryLogs(runId, targetDb);
  const entries: DiscoveryReplayManifestEntry[] = logs.map((entry) => ({
    sequenceIndex: entry.sequenceIndex,
    roundNumber: entry.roundNumber,
    operationType: entry.operationType,
    providerName: entry.providerName,
    subQuery: entry.subQuery,
    queryParams: entry.queryParams,
    queryParamsJson: entry.queryParamsJson,
    replayKeySha256: entry.replayKeySha256,
    executedAt: entry.executedAt,
    rawHitCount: entry.rawHitCount,
    newlyDiscoveredPaperIds: entry.newlyDiscoveredPaperIds,
    cumulativeUniqueCount: entry.cumulativeUniqueCount,
    saturationMetrics: entry.saturationMetrics,
  }));

  const manifestSha256 = computeManifestSha256({
    runId: run.runId,
    initialPrompt: run.initialPrompt,
    decomposedSubQueries: run.decomposedSubQueries,
    providers: run.providers,
    entries,
  });

  return {
    schemaVersion: '1.0.0',
    prismaAuditStandard: 'PRISMA-2020-Search-Replay',
    runId: run.runId,
    initialPrompt: run.initialPrompt,
    decomposedSubQueries: run.decomposedSubQueries,
    providers: run.providers,
    config: run.config,
    status: run.status,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    totalQueries: entries.length,
    totalRawHits: run.totalRawHits,
    totalUniquePapers: run.totalUniquePapers,
    saturationMetrics: run.saturationMetrics,
    entries,
    manifestSha256,
  };
}

function sameStringArrayExact(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export async function replayDiscoveryRun(
  manifest: DiscoveryReplayManifest,
  executor: DiscoveryReplayExecutor,
): Promise<DiscoveryReplayVerificationResult> {
  const orderedEntries = [...manifest.entries].sort(
    (a, b) => a.sequenceIndex - b.sequenceIndex,
  );
  const recomputedManifestSha256 = computeManifestSha256({
    runId: manifest.runId,
    initialPrompt: manifest.initialPrompt,
    decomposedSubQueries: manifest.decomposedSubQueries,
    providers: manifest.providers,
    entries: orderedEntries,
  });
  const manifestIntegrityValid = recomputedManifestSha256 === manifest.manifestSha256;

  const expectedSeen = new Set<string>();
  const replayedSeen = new Set<string>();
  const stepResults: DiscoveryReplayStepResult[] = [];
  let matchedSteps = 0;

  for (const entry of orderedEntries) {
    for (const id of entry.newlyDiscoveredPaperIds) {
      expectedSeen.add(id);
    }

    const recomputedReplayKeySha256 = computeDiscoveryReplayKey({
      providerName: entry.providerName,
      operationType: entry.operationType,
      subQuery: entry.subQuery,
      queryParams: entry.queryParams,
    });
    const replayKeyMatches = recomputedReplayKeySha256 === entry.replayKeySha256;

    const outcome = await executor(entry);
    const replayedNewlyDiscoveredPaperIds: string[] = [];
    for (const id of outcome.paperIds) {
      if (!replayedSeen.has(id)) {
        replayedSeen.add(id);
        replayedNewlyDiscoveredPaperIds.push(id);
      }
    }

    const rawHitCountMatches = outcome.rawHitCount === entry.rawHitCount;
    const expectedSorted = [...entry.newlyDiscoveredPaperIds].sort();
    const replayedSorted = [...replayedNewlyDiscoveredPaperIds].sort();
    const newlyDiscoveredMatches = sameStringArrayExact(expectedSorted, replayedSorted);
    const matched = replayKeyMatches && rawHitCountMatches && newlyDiscoveredMatches;

    if (matched) {
      matchedSteps += 1;
    }

    stepResults.push({
      sequenceIndex: entry.sequenceIndex,
      replayKeySha256: entry.replayKeySha256,
      recomputedReplayKeySha256,
      replayKeyMatches,
      expectedRawHitCount: entry.rawHitCount,
      replayedRawHitCount: outcome.rawHitCount,
      rawHitCountMatches,
      expectedNewlyDiscoveredPaperIds: entry.newlyDiscoveredPaperIds,
      replayedNewlyDiscoveredPaperIds,
      newlyDiscoveredMatches,
      matched,
      errorMessage: outcome.errorMessage ?? null,
    });
  }

  const expectedUniquePaperIds = Array.from(expectedSeen).sort();
  const replayedUniquePaperIds = Array.from(replayedSeen).sort();
  const exactPaperSetMatch = sameStringArrayExact(
    expectedUniquePaperIds,
    replayedUniquePaperIds,
  );
  const mismatchedSteps = stepResults.length - matchedSteps;
  const deterministicMatch =
    manifestIntegrityValid && mismatchedSteps === 0 && exactPaperSetMatch;

  return {
    runId: manifest.runId,
    manifestSha256: manifest.manifestSha256,
    recomputedManifestSha256,
    manifestIntegrityValid,
    deterministicMatch,
    totalSteps: stepResults.length,
    matchedSteps,
    mismatchedSteps,
    expectedUniquePaperIds,
    replayedUniquePaperIds,
    exactPaperSetMatch,
    stepResults,
  };
}
