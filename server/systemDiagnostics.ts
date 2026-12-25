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

let cachedDatabaseDiagnostics: CachedDatabaseDiagnostics | null = null;

export function resetDatabaseDiagnosticsCacheForTests(): void {
  cachedDatabaseDiagnostics = null;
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
