import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  getChatsDbPath,
  listRecentCheckpointsByStatuses,
} from './chatsDb';
import { getLibraryDbPath } from './libraryDb';
import { getRevisionsDbPath } from './revisionsDb';
import { getExtractionQueueStore } from './extractionQueue';
import { getDiscoveryAuditDbPath } from './discoveryAuditLog';
import { getProjectsDbPath } from './projectsDb';
import { featureRuntime } from './engine/featureRuntime';
import { getAirGapStatus } from './airGapGuard';
import { buildProviderHealthReport } from './engine/providerReliability';
import { getCachedModelCatalog } from './modelCatalog';
import { llmRateScheduler } from './llmProviderClient';
import { unifiedCacheRegistry } from './engine/unifiedCache';
import { sharedPromptPrefixCache } from './engine/promptPrefixCache';
import { llmResponseCache } from './engine/llmResponseCache';
import {
  academicSearchCache,
  metadataLookupCache,
  oaTextCache,
} from './fastCache';
import { getLoadedSessionCacheSavingsSnapshot } from './costLedger';
import { getRoutingSettings } from './engine/costQualityRouter';
import { structuredLogger, type StructuredLogLevel } from './structuredLogger';

export interface ScholarlyFeatureTableStat {
  table: string;
  feature: string;
  rowCount: number;
  present: boolean;
}

export interface ScholarlyFeaturesDiagnostics {
  projectsDb: DatabaseDiagnosticEntry;
  featureTables: ScholarlyFeatureTableStat[];
  totalRows: number;
  cache: {
    l1Hits: number;
    l2Hits: number;
    misses: number;
    coalesced: number;
    evictions: number;
    inFlight: number;
    hitRate: number;
    l1Entries: number;
    l1BytesUsed: number;
    l1MaxBytes: number;
    l1RamMb: number;
    l2Entries: number;
    l2BytesUsed: number;
    l2MaxBytes: number;
    l2SqliteMb: number;
    byFeature: Record<string, { entries: number; bytes: number }>;
  };
}

const SCHOLARLY_FEATURE_TABLE_SPECS: ReadonlyArray<{
  table: string;
  feature: string;
  optional?: boolean;
}> = [
  { table: 'projects', feature: 'Multi-Chapter Projects' },
  { table: 'project_chapters', feature: 'Multi-Chapter Projects' },
  { table: 'novelty_analyses', feature: 'Novelty Grid' },
  { table: 'disagreement_analyses', feature: 'Disagreement Analyzer' },
  { table: 'tracked_terms', feature: 'Term Drift Guard' },
  { table: 'term_source_definitions', feature: 'Term Drift Guard' },
  { table: 'draft_audits', feature: 'Draft Citation Audit' },
  { table: 'draft_audit_items', feature: 'Draft Citation Audit' },
  { table: 'library_notes', feature: 'Quote & Wording Guard' },
  { table: 'library_shingle_index', feature: 'Quote & Wording Guard' },
  { table: 'library_shingle_meta', feature: 'Quote & Wording Guard' },
  { table: 'project_coherence_runs', feature: 'Argument Coherence' },
  { table: 'roundtrip_imports', feature: 'Supervisor Round Trip' },
  { table: 'roundtrip_items', feature: 'Supervisor Round Trip' },
  { table: 'writing_record_events', feature: 'My Writing Record' },
  { table: 'meta_analysis_studies', feature: 'Meta-Analysis Forest Plots' },
  { table: 'scholarly_feature_cache', feature: 'L2 Feature Cache' },
  { table: 'chronology_events', feature: 'Chronology Builder', optional: true },
  { table: 'people_entities', feature: 'People & Organizations', optional: true },
  { table: 'interview_segments', feature: 'Interview & Field Notes', optional: true },
  { table: 'viva_sessions', feature: 'Viva & Reviewer Defense', optional: true },
];

export interface DatabaseDiagnosticEntry {
  name: string;
  path: string;
  exists: boolean;
  sizeBytes: number;
  walBytes: number;
  shmBytes: number;
  journalMode: string;
  userVersion: number;
  migrationCount: number;
  status: 'ok' | 'missing' | 'error';
  error?: string;
}

export interface HealthResponse {
  ok: boolean;
  status: 'ok' | 'degraded';
  timestamp: string;
  uptimeSec: number;
  version: string;
  nodeVersion: string;
  airGapEnabled: boolean;
  dbStatuses: Array<{
    name: string;
    status: 'ok' | 'missing' | 'error';
    userVersion: number;
    sizeBytes: number;
  }>;
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const APP_VERSION = readPackageVersion();

function safeFileSize(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

export function inspectSqliteDatabase(name: string, dbPath: string): DatabaseDiagnosticEntry {
  if (!dbPath || dbPath === ':memory:') {
    return {
      name,
      path: dbPath || ':memory:',
      exists: dbPath === ':memory:',
      sizeBytes: 0,
      walBytes: 0,
      shmBytes: 0,
      journalMode: dbPath === ':memory:' ? 'memory' : 'unknown',
      userVersion: 0,
      migrationCount: 0,
      status: dbPath === ':memory:' ? 'ok' : 'missing',
    };
  }
  const exists = fs.existsSync(dbPath);
  if (!exists) {
    return {
      name,
      path: path.basename(dbPath),
      exists: false,
      sizeBytes: 0,
      walBytes: 0,
      shmBytes: 0,
      journalMode: 'none',
      userVersion: 0,
      migrationCount: 0,
      status: 'missing',
    };
  }

  const sizeBytes = safeFileSize(dbPath);
  const walBytes = safeFileSize(`${dbPath}-wal`);
  const shmBytes = safeFileSize(`${dbPath}-shm`);
  let journalMode = 'unknown';
  let userVersion = 0;
  let migrationCount = 0;
  let conn: DatabaseSync | null = null;
  try {
    conn = new DatabaseSync(dbPath, { readOnly: true });
    const jm = conn.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
    journalMode = typeof jm?.journal_mode === 'string' ? jm.journal_mode : 'unknown';
    const uv = conn.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    userVersion = typeof uv?.user_version === 'number' ? uv.user_version : 0;
    const hasMigrationsTable = conn
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
      .get() as { name?: string } | undefined;
    if (hasMigrationsTable?.name) {
      const cnt = conn
        .prepare('SELECT COUNT(*) AS cnt FROM schema_migrations')
        .get() as { cnt?: number } | undefined;
      migrationCount = Number(cnt?.cnt ?? 0);
    }
    return {
      name,
      path: path.basename(dbPath),
      exists: true,
      sizeBytes,
      walBytes,
      shmBytes,
      journalMode,
      userVersion,
      migrationCount,
      status: 'ok',
    };
  } catch (err) {
    return {
      name,
      path: path.basename(dbPath),
      exists: true,
      sizeBytes,
      walBytes,
      shmBytes,
      journalMode,
      userVersion,
      migrationCount,
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore close failure on diagnostic probe
      }
    }
  }
}

export const DATABASE_DIAGNOSTICS_TTL_MS = 5_000;

interface CachedDatabaseDiagnostics {
  collectedAtMs: number;
  cacheKey: string;
  entries: DatabaseDiagnosticEntry[];
}

interface CachedScholarlyFeaturesProbe {
  collectedAtMs: number;
  dbPath: string;
  projectsDb: DatabaseDiagnosticEntry;
  featureTables: ScholarlyFeatureTableStat[];
  l2Entries: number;
  l2BytesUsed: number;
  byFeature: Record<string, { entries: number; bytes: number }>;
}

let cachedDatabaseDiagnostics: CachedDatabaseDiagnostics | null = null;
let cachedScholarlyFeaturesProbe: CachedScholarlyFeaturesProbe | null = null;

export function invalidateDatabaseDiagnosticsCache(): void {
  cachedDatabaseDiagnostics = null;
  cachedScholarlyFeaturesProbe = null;
}

export function resetDatabaseDiagnosticsCacheForTests(): void {
  invalidateDatabaseDiagnosticsCache();
}

function probeScholarlyFeaturesDb(options?: {
  bypassCache?: boolean;
  ttlMs?: number;
}): CachedScholarlyFeaturesProbe {
  const dbPath = getProjectsDbPath();
  const ttlMs = options?.ttlMs ?? DATABASE_DIAGNOSTICS_TTL_MS;
  const now = Date.now();

  if (
    !options?.bypassCache &&
    cachedScholarlyFeaturesProbe &&
    cachedScholarlyFeaturesProbe.dbPath === dbPath &&
    now - cachedScholarlyFeaturesProbe.collectedAtMs < ttlMs
  ) {
    return {
      ...cachedScholarlyFeaturesProbe,
      projectsDb: { ...cachedScholarlyFeaturesProbe.projectsDb },
      featureTables: cachedScholarlyFeaturesProbe.featureTables.map((t) => ({ ...t })),
      byFeature: Object.fromEntries(
        Object.entries(cachedScholarlyFeaturesProbe.byFeature).map(([k, v]) => [k, { ...v }]),
      ),
    };
  }

  const projectsDb = inspectSqliteDatabase('projects.db', dbPath);
  const featureTables: ScholarlyFeatureTableStat[] = [];
  let l2Entries = 0;
  let l2BytesUsed = 0;
  const byFeature: Record<string, { entries: number; bytes: number }> = {};

  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath) || projectsDb.status !== 'ok') {
    for (const spec of SCHOLARLY_FEATURE_TABLE_SPECS) {
      if (spec.optional) continue;
      featureTables.push({
        table: spec.table,
        feature: spec.feature,
        rowCount: 0,
        present: false,
      });
    }
  } else {
    let conn: DatabaseSync | null = null;
    try {
      conn = new DatabaseSync(dbPath, { readOnly: true });
      const existingRows = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const existingTables = new Set(existingRows.map((r) => r.name));

      for (const spec of SCHOLARLY_FEATURE_TABLE_SPECS) {
        const present = existingTables.has(spec.table);
        if (!present && spec.optional) continue;
        let rowCount = 0;
        if (present) {
          try {
            const cntRow = conn
              .prepare(`SELECT COUNT(*) AS cnt FROM "${spec.table}"`)
              .get() as { cnt?: number } | undefined;
            rowCount = Number(cntRow?.cnt ?? 0);
          } catch {
            rowCount = 0;
          }
        }
        featureTables.push({
          table: spec.table,
          feature: spec.feature,
          rowCount,
          present,
        });
      }

      if (existingTables.has('scholarly_feature_cache')) {
        const aggRows = conn
          .prepare(
            `SELECT feature, COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total_bytes
             FROM scholarly_feature_cache
             GROUP BY feature
             ORDER BY feature ASC`,
          )
          .all() as Array<{ feature: string; cnt: number; total_bytes: number }>;
        for (const row of aggRows) {
          const entries = Number(row.cnt ?? 0);
          const bytes = Number(row.total_bytes ?? 0);
          l2Entries += entries;
          l2BytesUsed += bytes;
          byFeature[row.feature] = { entries, bytes };
        }
      }
    } catch {
      for (const spec of SCHOLARLY_FEATURE_TABLE_SPECS) {
        if (spec.optional) continue;
        featureTables.push({
          table: spec.table,
          feature: spec.feature,
          rowCount: 0,
          present: false,
        });
      }
    } finally {
      if (conn) {
        try {
          conn.close();
        } catch {
          // ignore close failure
        }
      }
    }
  }

  const probe: CachedScholarlyFeaturesProbe = {
    collectedAtMs: now,
    dbPath,
    projectsDb,
    featureTables,
    l2Entries,
    l2BytesUsed,
    byFeature,
  };
  cachedScholarlyFeaturesProbe = probe;
  return {
    ...probe,
    projectsDb: { ...probe.projectsDb },
    featureTables: probe.featureTables.map((t) => ({ ...t })),
    byFeature: Object.fromEntries(
      Object.entries(probe.byFeature).map(([k, v]) => [k, { ...v }]),
    ),
  };
}

export function collectScholarlyFeaturesDiagnostics(options?: {
  bypassCache?: boolean;
  ttlMs?: number;
}): ScholarlyFeaturesDiagnostics {
  const probe = probeScholarlyFeaturesDb(options);
  const l1 = featureRuntime.getL1Stats();
  const hits = l1.l1Hits + l1.l2Hits;
  const totalReq = hits + l1.misses + l1.coalesced;
  const totalRows = probe.featureTables.reduce((sum, t) => sum + t.rowCount, 0);

  return {
    projectsDb: probe.projectsDb,
    featureTables: probe.featureTables,
    totalRows,
    cache: {
      l1Hits: l1.l1Hits,
      l2Hits: l1.l2Hits,
      misses: l1.misses,
      coalesced: l1.coalesced,
      evictions: l1.evictions,
      inFlight: l1.inFlight,
      hitRate: totalReq > 0 ? (hits + l1.coalesced) / totalReq : 0,
      l1Entries: l1.l1Entries,
      l1BytesUsed: l1.l1BytesUsed,
      l1MaxBytes: l1.l1MaxBytes,
      l1RamMb: Number((l1.l1BytesUsed / (1024 * 1024)).toFixed(3)),
      l2Entries: probe.l2Entries,
      l2BytesUsed: probe.l2BytesUsed,
      l2MaxBytes: l1.l2MaxBytes,
      l2SqliteMb: Number((probe.l2BytesUsed / (1024 * 1024)).toFixed(3)),
      byFeature: probe.byFeature,
    },
  };
}

export function collectDatabaseDiagnostics(options?: {
  bypassCache?: boolean;
  ttlMs?: number;
}): DatabaseDiagnosticEntry[] {
  let extractionDbPath = path.resolve(process.cwd(), '.council-workspaces', 'extraction_queue.db');
  try {
    extractionDbPath = getExtractionQueueStore().getDbPath();
  } catch {
    // fallback to default path when store is not initialized
  }
  const chatsDbPath = getChatsDbPath();
  const libraryDbPath = getLibraryDbPath();
  const revisionsDbPath = getRevisionsDbPath();
  const discoveryAuditDbPath = getDiscoveryAuditDbPath();
  const cacheKey = `${chatsDbPath}|${libraryDbPath}|${revisionsDbPath}|${extractionDbPath}|${discoveryAuditDbPath}`;
  const ttlMs = options?.ttlMs ?? DATABASE_DIAGNOSTICS_TTL_MS;
  const now = Date.now();

  if (
    !options?.bypassCache &&
    cachedDatabaseDiagnostics &&
    cachedDatabaseDiagnostics.cacheKey === cacheKey &&
    now - cachedDatabaseDiagnostics.collectedAtMs < ttlMs
  ) {
    return cachedDatabaseDiagnostics.entries.map((entry) => ({ ...entry }));
  }

  const entries = [
    inspectSqliteDatabase('chats.db', chatsDbPath),
    inspectSqliteDatabase('library.db', libraryDbPath),
    inspectSqliteDatabase('revisions.db', revisionsDbPath),
    inspectSqliteDatabase('extraction_queue.db', extractionDbPath),
    inspectSqliteDatabase('discovery-audit.db', discoveryAuditDbPath),
  ];
  cachedDatabaseDiagnostics = {
    collectedAtMs: now,
    cacheKey,
    entries,
  };
  return entries.map((entry) => ({ ...entry }));
}

function buildLivenessHealthFromDatabases(
  databases: DatabaseDiagnosticEntry[],
  airGap = getAirGapStatus(),
): HealthResponse {
  const hasError = databases.some((d) => d.status === 'error');
  return {
    ok: !hasError,
    status: hasError ? 'degraded' : 'ok',
    timestamp: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    version: APP_VERSION,
    nodeVersion: process.version,
    airGapEnabled: airGap.enabled,
    dbStatuses: databases.map((d) => ({
      name: d.name,
      status: d.status,
      userVersion: d.userVersion,
      sizeBytes: d.sizeBytes,
    })),
  };
}

export function buildLivenessHealth(options?: { bypassCache?: boolean }): HealthResponse {
  const databases = collectDatabaseDiagnostics({ bypassCache: options?.bypassCache });
  return buildLivenessHealthFromDatabases(databases);
}

export function buildSystemDiagnostics(options?: {
  activeRuns?: Array<{ councilId: string; runId: string }>;
  logLevel?: StructuredLogLevel | 'all';
  logLimit?: number;
  logSearch?: string;
  bypassDbCache?: boolean;
}) {
  void llmResponseCache;
  const databases = collectDatabaseDiagnostics({ bypassCache: options?.bypassDbCache });
  const mem = process.memoryUsage();
  const airGap = getAirGapStatus();
  const providerHealth = buildProviderHealthReport(getCachedModelCatalog().models, {
    getSchedulerSnapshot: (id, nowMs) => llmRateScheduler.getSnapshot(id, nowMs),
  });
  const namespaces = unifiedCacheRegistry.getStats();
  const savings = getLoadedSessionCacheSavingsSnapshot();
  const routingSettings = getRoutingSettings();
  const totals = namespaces.reduce(
    (acc, ns) => {
      acc.hits += ns.hits;
      acc.misses += ns.misses;
      acc.coalesced += ns.coalesced;
      acc.entries += ns.entries;
      acc.diskEntries += ns.diskEntries;
      acc.diskBytes += ns.diskBytes;
      return acc;
    },
    { hits: 0, misses: 0, coalesced: 0, entries: 0, diskEntries: 0, diskBytes: 0 },
  );
  const llmNs = namespaces.find((ns) => ns.namespace === 'llm-responses');
  const embNs = namespaces.find((ns) => ns.namespace === 'embeddings');
  const totalRequests = totals.hits + totals.misses + totals.coalesced;

  let interruptedCheckpoints: Array<{
    runId: string;
    councilId: string;
    kind: string;
    status: string;
    currentStage: string;
    heartbeatAt: string;
    errorMessage: string | null;
  }> = [];
  let runningCheckpoints: typeof interruptedCheckpoints = [];
  try {
    interruptedCheckpoints = listRecentCheckpointsByStatuses(['interrupted', 'paused', 'failed'], 25).map(
      (cp) => ({
        runId: cp.runId,
        councilId: cp.councilId,
        kind: cp.kind,
        status: cp.status,
        currentStage: cp.currentStage,
        heartbeatAt: cp.heartbeatAt,
        errorMessage: cp.errorMessage,
      }),
    );
    runningCheckpoints = listRecentCheckpointsByStatuses(['running', 'queued'], 25).map((cp) => ({
      runId: cp.runId,
      councilId: cp.councilId,
      kind: cp.kind,
      status: cp.status,
      currentStage: cp.currentStage,
      heartbeatAt: cp.heartbeatAt,
      errorMessage: cp.errorMessage,
    }));
  } catch {
    // chats.db may be uninitialized in minimal test harnesses
  }

  const scholarlyFeatures = collectScholarlyFeaturesDiagnostics({
    bypassCache: options?.bypassDbCache,
  });
  const health = buildLivenessHealthFromDatabases(databases, airGap);
  return {
    health,
    process: {
      pid: process.pid,
      version: APP_VERSION,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      uptimeSec: Math.round(process.uptime()),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
        arrayBuffersBytes: mem.arrayBuffers,
      },
    },
    airGap,
    databases,
    scholarlyFeatures,
    runs: {
      activeInMemory: options?.activeRuns ?? [],
      runningCheckpoints,
      interruptedCheckpoints,
    },
    providers: providerHealth,
    cache: {
      llmHits: llmNs?.hits ?? 0,
      llmMisses: llmNs?.misses ?? 0,
      llmCoalesced: llmNs?.coalesced ?? 0,
      llmSavedUsd: savings.aggregate.estimatedSavedUsd ?? 0,
      embeddingHits: embNs?.hits ?? 0,
      embeddingMisses: embNs?.misses ?? 0,
      diskBytes: totals.diskBytes,
      entryCount: totals.entries,
      diskEntryCount: totals.diskEntries,
      hitRate: totalRequests > 0 ? (totals.hits + totals.coalesced) / totalRequests : 0,
      cacheLlmEnabled: routingSettings.cacheLlmEnabled,
      cachePolicy: routingSettings.cachePolicy,
      promptPrefix: sharedPromptPrefixCache.getSummaryStats(),
      fastCaches: {
        academicSearch: academicSearchCache.getStats(),
        metadataLookup: metadataLookupCache.getStats(),
        oaText: oaTextCache.getStats(),
      },
      namespaces,
    },
    logs: {
      stats: structuredLogger.getStats(),
      entries: structuredLogger.getRecent({
        level: options?.logLevel ?? 'all',
        limit: options?.logLimit ?? 100,
        search: options?.logSearch,
      }),
    },
  };
}
