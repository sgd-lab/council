import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import path from 'node:path';
import { z } from 'zod';
import { createAsyncCompressionMiddleware } from './server/httpCompression';
import {
  buildLivenessHealth,
  buildSystemDiagnostics,
  collectScholarlyFeaturesDiagnostics,
  invalidateDatabaseDiagnosticsCache,
} from './server/systemDiagnostics';
import { featureRuntime } from './server/engine/featureRuntime';
import { redactSecrets, structuredLogger, type StructuredLogLevel } from './server/structuredLogger';
import {
  cleanupUploadedFiles,
  createDiskUploadMiddleware,
  readMulterFileBuffer,
} from './server/uploadTemp';
import type {
  MemberRole,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ReasoningOverrideMode,
  ThinkingLevelOption,
} from './src/council/types';
import {
  MAX_VAULT_BATCH_FILES,
  MAX_VAULT_FILE_BYTES,
} from './src/council/ragCore';
import {
  askVaultQuestion,
  deleteVaultDocument,
  getVaultDocumentDetail,
  getVaultWorkspaceState,
  ingestPastedDocument,
  ingestUploadedDocument,
  searchVaultChunks,
} from './server/ragVault';
import {
  abortAllActiveRuns,
  addPieceToCouncil,
  addSessionMatrixCustomColumn,
  continueChatResearch,
  createCouncilSession,
  editChatMessageAndResend,
  exportSessionScholarly,
  getActiveRunsSnapshot,
  getAllCouncilSummaries,
  getCouncilSession,
  getSessionStreamSeq,
  initCouncilEngine,
  killPiece,
  manageCouncilChannel,
  normalizeChatRoutingMode,
  postUserBoardMessage,
  reallocateCouncilSubAgentModels,
  relayOverviewFeedback,
  removeCouncilSession,
  retryChatMessage,
  runManualCitationAuditPass,
  runMonitorTickNow,
  runSessionMatrixExtraction,
  runSessionStormRoundtable,
  setSessionScopedDocIds,
  startChatResearchCouncil,
  stopChatResearch,
  subscribeToCouncilStream,
  switchPieceModel,
  triggerManualMemberRun,
  updateCouncilProviderPolicy,
  updateReportMarkdown,
  updateSessionModelSettings,
  wakeAllCouncilPieces,
  withSessionLock,
} from './server/councilEngine';
import {
  executeResearchSearch,
  getResearchProviderStatuses,
} from './server/researchMesh';
import {
  getCachedModelCatalog,
  invalidateModelCatalogCache,
  rebuildCachedModelCatalog,
  refreshLiveModelCatalog,
  saveVisibleModelPreferences,
} from './server/modelCatalog';
import {
  deleteProviderKey,
  isApiKeyProviderId,
  listProviderKeySummaries,
  setProviderKey,
  setProviderLimits,
} from './server/providerKeyStore';
import {
  saveReasoningOverride,
  syncModelsDevCache,
} from './server/reasoningRegistry';
import {
  getLlmProviderStatuses,
  syncLlmRatePoliciesFromStore,
  testApiKeyConnection,
} from './server/llmProviderClient';
import { flushAllPendingSaves, flushPendingWorkspaceSaves } from './server/workspaceStore';
import { isSafeExternalUrl, isValidPublicDomain } from './src/council/protocol';
import { detectImageMagicBytes, safeFetchWithManualRedirects } from './server/ssrfGuard';
import { installCoarenaResilientFetch } from './server/coarenaFetchInterceptor';
import { createLibraryRouter } from './server/routes/libraryRoutes';
import { createProviderRouter } from './server/routes/providerRoutes';
import { createPhase2Router } from './server/routes/phase2Routes';
import { createLongChatRouter } from './server/routes/longChatRoutes';
import { unifiedCacheRegistry } from './server/engine/unifiedCache';
import { llmResponseCache } from './server/engine/llmResponseCache';
import { getRoutingSettings } from './server/engine/costQualityRouter';
import { sharedPromptPrefixCache } from './server/engine/promptPrefixCache';
import {
  academicSearchCache,
  clearAllFastCaches,
  metadataLookupCache,
  oaTextCache,
} from './server/fastCache';
import {
  flushCostLedgerAsync,
  getLoadedSessionCacheSavingsSnapshot,
  getSessionUsageSummary,
} from './server/costLedger';
import { createExportRouter } from './server/routes/exportRoutes';
import { createSyncRouter } from './server/routes/syncRoutes';
import { createClipperRouter } from './server/routes/clipperRoutes';
import { createWordAddinRouter } from './server/routes/wordAddinRoutes';
import { createCitationGraphRouter } from './server/routes/citationGraphRoutes';
import { createPrivacyRouter } from './server/routes/privacyRoutes';
import { createMcpRouter } from './server/routes/mcpRoutes';
import { createPluginRouter } from './server/routes/pluginRoutes';
import { createProvenanceRouter } from './server/routes/provenanceRoutes';
import { createProjectsRouter } from './server/routes/projectsRoutes';
import { createNoveltyRouter } from './server/routes/noveltyRoutes';
import { createDisagreementRouter } from './server/routes/disagreementRoutes';
import { createTermDriftRouter } from './server/routes/termDriftRoutes';
import { createDraftAuditRouter } from './server/routes/draftAuditRoutes';
import { createNotesRouter, createQuoteGuardRouter } from './server/routes/quoteGuardRoutes';
import { createCoherenceRouter } from './server/routes/coherenceRoutes';
import { createRoundTripRouter } from './server/routes/roundTripRoutes';
import { createWritingRecordRouter } from './server/routes/writingRecordRoutes';
import { createMetaAnalysisRouter } from './server/routes/metaAnalysisRoutes';
import { closeProjectsDb } from './server/projectsDb';
import { createProtocolRouter } from './server/routes/protocolRoutes';
import { createCollabRouter } from './server/routes/collabRoutes';
import { createBackupRouter } from './server/routes/backupRoutes';
import { startBackupScheduler, stopBackupScheduler } from './server/backupService';
import { applyPersistedPrivacyOnStartup } from './server/privacySettings';
import { startResearchAlertsScheduler, stopResearchAlertsScheduler } from './server/researchAlerts';
import { closeLibraryDb, migrateAllLegacyVaultsOnStartup } from './server/libraryDb';
import { closeRevisionsDb } from './server/revisionsDb';
import { closeExtractionQueueStore } from './server/extractionQueue';
import { closeDiscoveryAuditDb } from './server/discoveryAuditLog';
import { closeChatsDb } from './server/chatsDb';
import {
  attachOrchestrationWebSocket,
  createOrchestrationRouter,
  Orchestrator,
  setGlobalSubagentOrchestrator,
} from './server/orchestration';
import {
  attachSpeechWebSocket,
  createSpeechRouter,
} from './server/speech';
import {
  installAirGapGuard,
  isAirGapEnabled,
  parseAirGapConfig,
} from './server/airGapGuard';
import { createAuthoringRouter } from './server/routes/authoringRoutes';
import { createCslRoutes } from './server/routes/cslRoutes';
import { hydrateCustomCslStylesIntoFormatter } from './server/customCslStore';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST?.trim() || '127.0.0.1';

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const hashA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function extractHostHeaderHostname(hostHeader: string | undefined): string {
  const raw = (hostHeader ?? '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const closeIdx = raw.indexOf(']');
    return closeIdx > 1 ? raw.slice(1, closeIdx) : '';
  }
  const colonIdx = raw.indexOf(':');
  return colonIdx >= 0 ? raw.slice(0, colonIdx) : raw;
}
interface FaviconCacheEntry {
  buf: Buffer;
  contentType: string;
  fetchedAt: number;
}
const FAVICON_POSITIVE_TTL_MS = 86_400_000;
const FAVICON_NEGATIVE_TTL_MS = 900_000; // 15 minutes
const MAX_FAVICON_CACHE_ENTRIES = 250;
const MAX_FAVICON_NEGATIVE_CACHE_ENTRIES = 500;
const faviconCache = new Map<string, FaviconCacheEntry>();
const faviconNegativeCache = new Map<string, number>();
const faviconInFlight = new Map<string, Promise<FaviconCacheEntry | null>>();

function getFaviconCacheEntry(domain: string): FaviconCacheEntry | null {
  const entry = faviconCache.get(domain);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= FAVICON_POSITIVE_TTL_MS) {
    faviconCache.delete(domain);
    return null;
  }
  // Refresh LRU recency
  faviconCache.delete(domain);
  faviconCache.set(domain, entry);
  return entry;
}

function setFaviconCacheEntry(domain: string, entry: FaviconCacheEntry): void {
  faviconNegativeCache.delete(domain);
  if (faviconCache.has(domain)) faviconCache.delete(domain);
  while (faviconCache.size >= MAX_FAVICON_CACHE_ENTRIES) {
    const oldestKey = faviconCache.keys().next().value;
    if (!oldestKey) break;
    faviconCache.delete(oldestKey);
  }
  faviconCache.set(domain, entry);
}

function hasFreshNegativeFavicon(domain: string): boolean {
  const cachedAt = faviconNegativeCache.get(domain);
  if (cachedAt === undefined) return false;
  if (Date.now() - cachedAt >= FAVICON_NEGATIVE_TTL_MS) {
    faviconNegativeCache.delete(domain);
    return false;
  }
  // Refresh LRU recency
  faviconNegativeCache.delete(domain);
  faviconNegativeCache.set(domain, cachedAt);
  return true;
}

function setNegativeFaviconCache(domain: string): void {
  if (faviconNegativeCache.has(domain)) faviconNegativeCache.delete(domain);
  while (faviconNegativeCache.size >= MAX_FAVICON_NEGATIVE_CACHE_ENTRIES) {
    const oldestKey = faviconNegativeCache.keys().next().value;
    if (!oldestKey) break;
    faviconNegativeCache.delete(oldestKey);
  }
  faviconNegativeCache.set(domain, Date.now());
}

const mediaCache = new Map<string, { buf: Buffer; contentType: string; fetchedAt: number }>();
const MAX_MEDIA_CACHE_ENTRIES = 24;
const MAX_MEDIA_CACHE_BYTES = 48 * 1024 * 1024;
let mediaCacheTotalBytes = 0;

function setBoundedMediaCache(key: string, entry: { buf: Buffer; contentType: string; fetchedAt: number }): void {
  const prev = mediaCache.get(key);
  if (prev) {
    mediaCacheTotalBytes = Math.max(0, mediaCacheTotalBytes - prev.buf.byteLength);
    mediaCache.delete(key);
  }
  if (entry.buf.byteLength > MAX_MEDIA_CACHE_BYTES) return;
  while (
    mediaCache.size > 0 &&
    (mediaCache.size >= MAX_MEDIA_CACHE_ENTRIES ||
      mediaCacheTotalBytes + entry.buf.byteLength > MAX_MEDIA_CACHE_BYTES)
  ) {
    const oldestKey = mediaCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = mediaCache.get(oldestKey);
    if (oldest) mediaCacheTotalBytes = Math.max(0, mediaCacheTotalBytes - oldest.buf.byteLength);
    mediaCache.delete(oldestKey);
  }
  mediaCache.set(key, entry);
  mediaCacheTotalBytes += entry.buf.byteLength;
}

const ALLOWED_MEDIA_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

function setStreamSeqHeader(res: express.Response, councilId: string): number {
  const seq = getSessionStreamSeq(councilId);
  res.setHeader('X-Council-Stream-Seq', String(seq));
  return seq;
}

async function readResponseBufferBounded(res: Response, maxBytes: number): Promise<Buffer | null> {
  const rawLen = res.headers.get('content-length');
  if (rawLen !== null) {
    const parsedLen = Number(rawLen);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      void res.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length <= maxBytes ? buf : null;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function startServer() {
  const airGapConfig = parseAirGapConfig(process.argv, process.env);
  installAirGapGuard({
    enabled: airGapConfig.enabled,
    argv: process.argv,
    env: process.env,
  });
  // Load persisted privacy.airGapEnabled & allowedLocalEndpoints BEFORE any outbound sync or alert scheduler.
  const airGapStatus = applyPersistedPrivacyOnStartup(airGapConfig);
  if (airGapStatus.enabled) {
    console.warn(
      `[security] Air-gap mode ACTIVE (source=${airGapStatus.source}). All non-loopback/non-allowlisted outbound network egress is blocked.`,
    );
  }

  installCoarenaResilientFetch();
  syncLlmRatePoliciesFromStore();
  initCouncilEngine();
  migrateAllLegacyVaultsOnStartup();
  const validRuntimeModes = new Set(['read_only', 'supervised', 'auto_research', 'full_access'] as const);
  const envMaxMode = process.env.COUNCIL_MAX_RUNTIME_MODE?.trim();
  const maxRuntimeMode = (
    envMaxMode && validRuntimeModes.has(envMaxMode as 'read_only' | 'supervised' | 'auto_research' | 'full_access')
      ? envMaxMode
      : 'auto_research'
  ) as 'read_only' | 'supervised' | 'auto_research' | 'full_access';
  const orchestrator = new Orchestrator({
    runtimeModeCeiling: {
      organization: 'council-local',
      maxRuntimeMode,
    },
  });
  await orchestrator.init();
  setGlobalSubagentOrchestrator(orchestrator);
  startResearchAlertsScheduler();

  if (!isAirGapEnabled()) {
    void syncModelsDevCache(false)
      .then(() => {
        rebuildCachedModelCatalog();
      })
      .catch(() => {});
    void refreshLiveModelCatalog(false).catch(() => {});
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', 'weak');
  const configuredToken = process.env.COUNCIL_API_TOKEN?.trim() || '';
  const isExposedHost = !isLoopbackHost(HOST);
  const isManagedPreviewProxy = Boolean(process.env.K_SERVICE && process.env.APP_URL);
  const enforceApiAuth = Boolean(configuredToken) || (isExposedHost && !isManagedPreviewProxy);
  const activeApiToken = configuredToken || (enforceApiAuth ? crypto.randomBytes(32).toString('hex') : '');

  // Baseline HTTP security headers and DNS-rebinding Host validation on loopback binds
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
      );
    }
    if (!isExposedHost && !isManagedPreviewProxy && req.path !== '/health' && req.path !== '/api/health') {
      const reqHost = extractHostHeaderHostname(req.headers.host);
      if (reqHost && !isLoopbackHost(reqHost)) {
        res.status(403).json({ error: 'Forbidden: invalid Host header for loopback server.' });
        return;
      }
    }
    next();
  });

  app.use(createAsyncCompressionMiddleware());
  // Mount Web Clipper router BEFORE global 2mb JSON limit & Bearer auth (clipperRoutes.ts mounts its own 40mb JSON limit, CORS preflight & X-Council-Token; A-09)
  app.use(createClipperRouter({ apiToken: activeApiToken || undefined }));
  app.use('/api/speech/transcribe', express.json({ limit: '35mb' }));
  app.use('/api/councils/:id/vault/paste', express.json({ limit: '6mb' }));
  app.use(express.json({ limit: '2mb' }));

  if (enforceApiAuth && isExposedHost && !configuredToken) {
    console.warn(
      `[security] WARNING: Server is bound to non-loopback HOST="${HOST}" without COUNCIL_API_TOKEN. Enforcing ephemeral Bearer token auth on /api/* endpoints. Set COUNCIL_API_TOKEN in your environment for persistent remote access. Ephemeral token: ${activeApiToken}`,
    );
  } else if (isExposedHost && configuredToken) {
    console.warn(
      `[security] Server is bound to non-loopback HOST="${HOST}" with Bearer token auth enforced on /api/* endpoints.`,
    );
  }

  // Unauthenticated lightweight liveness probe (WS2)
  app.get('/health', (_req, res) => {
    const health = buildLivenessHealth();
    res.status(health.ok ? 200 : 503).json(health);
  });

  app.get('/api/health', (_req, res) => {
    const health = buildLivenessHealth();
    res.status(health.ok ? 200 : 503).json(health);
  });

  if (enforceApiAuth) {
    app.use('/api', (req, res, next) => {
      if (
        req.path === '/health' ||
        req.path === '/mcp' ||
        (req.method === 'OPTIONS' && req.path.startsWith('/word-addin/'))
      ) {
        next();
        return;
      }
      const authHeader = req.headers.authorization ?? '';
      const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
      const headerToken = bearerMatch?.[1]?.trim() ?? '';
      const councilTokenHeader =
        typeof req.headers['x-council-token'] === 'string'
          ? req.headers['x-council-token'].trim()
          : '';
      const queryToken =
        req.method === 'GET' &&
        typeof req.query.token === 'string' &&
        (req.path.endsWith('/stream') || req.path === '/speech/models/events')
          ? req.query.token.trim()
          : '';
      const supplied = headerToken || councilTokenHeader || queryToken;
      if (!supplied || !timingSafeTokenMatch(supplied, activeApiToken)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="council-api"');
        res.status(401).json({ error: 'Unauthorized: valid Bearer token required.' });
        return;
      }
      next();
    });
  }

  app.get('/api/system/diagnostics', (req, res) => {
    const rawLevel = typeof req.query.logLevel === 'string' ? req.query.logLevel.trim().toLowerCase() : 'all';
    const validLevels = new Set(['all', 'debug', 'info', 'warn', 'error']);
    const logLevel = (validLevels.has(rawLevel) ? rawLevel : 'all') as StructuredLogLevel | 'all';
    const parsedLimit = Number(req.query.logLimit);
    const logLimit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(500, Math.floor(parsedLimit)) : 100;
    const logSearch = typeof req.query.logSearch === 'string' ? req.query.logSearch : undefined;
    const diagnostics = buildSystemDiagnostics({
      activeRuns: getActiveRunsSnapshot(),
      logLevel,
      logLimit,
      logSearch,
    });
    res.json(diagnostics);
  });

  const PruneFeatureCacheSchema = z.object({
    maxBytes: z.number().int().min(0).max(1_073_741_824).optional(),
    clearL1: z.boolean().optional(),
    feature: z.string().trim().min(1).max(80).optional(),
  });

  app.post('/api/system/diagnostics/prune-feature-cache', (req, res) => {
    const parsed = PruneFeatureCacheSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid feature cache prune parameters.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const beforeL1 = featureRuntime.getL1Stats();
      const shouldClearL1 = parsed.data.clearL1 !== false;
      const targetFeature = parsed.data.feature;
      const targetMaxBytes = parsed.data.maxBytes ?? 0;

      let clearedL1Entries = 0;
      let clearedL1Bytes = 0;
      let l2EvictedCount = 0;
      let l2EvictedBytes = 0;
      let remainingL2Entries = 0;
      let remainingL2Bytes = 0;

      if (targetFeature) {
        const beforeDiag = collectScholarlyFeaturesDiagnostics({ bypassCache: true });
        const featureBefore = beforeDiag.cache.byFeature[targetFeature];
        l2EvictedCount = featureRuntime.invalidateFeature(targetFeature);
        l2EvictedBytes = featureBefore?.bytes ?? 0;
        if (shouldClearL1) {
          clearedL1Entries = beforeL1.l1Entries;
          clearedL1Bytes = beforeL1.l1BytesUsed;
          featureRuntime.clearL1();
        }
        invalidateDatabaseDiagnosticsCache();
        const afterDiag = collectScholarlyFeaturesDiagnostics({ bypassCache: true });
        remainingL2Entries = afterDiag.cache.l2Entries;
        remainingL2Bytes = afterDiag.cache.l2BytesUsed;
        res.json({
          ok: true,
          clearedL1Entries,
          clearedL1Bytes,
          l2EvictedCount,
          l2EvictedBytes,
          remainingL2Entries,
          remainingL2Bytes,
          scholarlyFeatures: afterDiag,
        });
        return;
      }

      if (shouldClearL1) {
        clearedL1Entries = beforeL1.l1Entries;
        clearedL1Bytes = beforeL1.l1BytesUsed;
        featureRuntime.clearL1();
      }

      const pruneRes = featureRuntime.pruneL2(targetMaxBytes);
      l2EvictedCount = pruneRes.evictedCount;
      l2EvictedBytes = pruneRes.evictedBytes;
      remainingL2Entries = pruneRes.remainingEntries;
      remainingL2Bytes = pruneRes.remainingBytes;

      invalidateDatabaseDiagnosticsCache();
      const scholarlyFeatures = collectScholarlyFeaturesDiagnostics({ bypassCache: true });

      res.json({
        ok: true,
        clearedL1Entries,
        clearedL1Bytes,
        l2EvictedCount,
        l2EvictedBytes,
        remainingL2Entries,
        remainingL2Bytes,
        scholarlyFeatures,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to prune scholarly feature cache.',
      });
    }
  });

  app.get('/api/favicon', async (req, res) => {
    if (isAirGapEnabled()) {
      res.status(403).json({
        error: 'Favicon proxy is disabled in Air-Gap mode.',
        code: 'ERR_AIR_GAP_VIOLATION',
        airGapBlocked: true,
      });
      return;
    }
    const rawDomain = String(req.query.domain ?? '').trim().toLowerCase().replace(/^www\./, '');
    if (!isValidPublicDomain(rawDomain)) {
      res.status(400).end();
      return;
    }

    const cached = getFaviconCacheEntry(rawDomain);
    if (cached) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(cached.buf);
      return;
    }

    if (hasFreshNegativeFavicon(rawDomain)) {
      res.setHeader('Cache-Control', 'public, max-age=900');
      res.status(204).end();
      return;
    }

    const ALLOWED_FAVICON_MIME = new Set([
      'image/png',
      'image/x-icon',
      'image/vnd.microsoft.icon',
      'image/jpeg',
      'image/webp',
      'image/gif',
      'application/octet-stream',
    ]);

    const candidates = [
      `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.${encodeURIComponent(rawDomain)}&size=64`,
      `https://www.google.com/s2/favicons?domain=${encodeURIComponent(rawDomain)}&sz=64`,
      `https://icons.duckduckgo.com/ip3/www.${encodeURIComponent(rawDomain)}.ico`,
      `https://www.${rawDomain}/favicon.ico`,
      `https://${rawDomain}/favicon.ico`,
    ];

    try {
      let pending = faviconInFlight.get(rawDomain);
      if (!pending) {
        pending = (async (): Promise<FaviconCacheEntry | null> => {
          const raceController = new AbortController();
          try {
            const winner = await Promise.any(
              candidates.map(async (candidateUrl): Promise<FaviconCacheEntry> => {
                const { response: upstream } = await safeFetchWithManualRedirects(candidateUrl, {
                  requirePublicDomain: true,
                  maxRedirects: 3,
                  timeoutMs: 3000,
                  signal: raceController.signal,
                  headers: {
                    Accept: 'image/png,image/x-icon,image/vnd.microsoft.icon,image/webp,image/*;q=0.8',
                    'User-Agent': 'Mozilla/5.0 (compatible; CouncilFaviconProxy/2.0)',
                  },
                });
                if (!upstream.ok) {
                  void upstream.body?.cancel().catch(() => {});
                  throw new Error(`HTTP ${upstream.status}`);
                }

                const rawCt = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
                if (rawCt && !ALLOWED_FAVICON_MIME.has(rawCt)) {
                  void upstream.body?.cancel().catch(() => {});
                  throw new Error('Disallowed favicon MIME');
                }

                const buf = await readResponseBufferBounded(upstream, 200_000);
                if (!buf || buf.length < 40) {
                  throw new Error('Favicon payload empty or oversized');
                }

                const contentType = detectImageMagicBytes(buf, { allowIco: true });
                if (!contentType) {
                  throw new Error('Invalid favicon magic bytes');
                }

                return { buf, contentType, fetchedAt: Date.now() };
              }),
            );
            setFaviconCacheEntry(rawDomain, winner);
            return winner;
          } catch {
            setNegativeFaviconCache(rawDomain);
            return null;
          } finally {
            raceController.abort();
          }
        })().finally(() => {
          faviconInFlight.delete(rawDomain);
        });
        faviconInFlight.set(rawDomain, pending);
      }

      const resolved = await pending;
      if (resolved) {
        res.setHeader('Content-Type', resolved.contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(resolved.buf);
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=900');
      res.status(204).end();
    } catch {
      res.status(204).end();
    }
  });

  app.get('/api/media', async (req, res) => {
    if (isAirGapEnabled()) {
      res.status(403).json({
        error: 'Media proxy is disabled in Air-Gap mode.',
        code: 'ERR_AIR_GAP_VIOLATION',
        airGapBlocked: true,
      });
      return;
    }
    const rawUrl = String(req.query.url ?? '').trim();
    if (!rawUrl || !isSafeExternalUrl(rawUrl)) {
      res.status(400).json({ error: 'Blocked invalid or non-public image URL.' });
      return;
    }

    try {
      const parsed = new URL(rawUrl);
      if (!isValidPublicDomain(parsed.hostname)) {
        res.status(400).json({ error: 'Blocked private or non-public host.' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Invalid URL.' });
      return;
    }

    const cached = mediaCache.get(rawUrl);
    if (cached && Date.now() - cached.fetchedAt < 3_600_000) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(cached.buf);
      return;
    }

    try {
      const { response: upstream } = await safeFetchWithManualRedirects(rawUrl, {
        requirePublicDomain: true,
        maxRedirects: 3,
        timeoutMs: 5000,
        headers: {
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.1',
          'User-Agent': 'Mozilla/5.0 (compatible; CouncilMediaProxy/2.0)',
        },
      });

      if (!upstream || !upstream.ok) {
        void upstream?.body?.cancel().catch(() => {});
        res.status(204).end();
        return;
      }

      const rawMime = (upstream.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_MEDIA_MIME.has(rawMime)) {
        void upstream.body?.cancel().catch(() => {});
        res.status(204).end();
        return;
      }

      const MAX_IMAGE_BYTES = 5_000_000;
      const buf = await readResponseBufferBounded(upstream, MAX_IMAGE_BYTES);
      if (!buf || buf.length === 0) {
        res.status(204).end();
        return;
      }

      const verifiedMime = detectImageMagicBytes(buf, { allowIco: false });
      if (!verifiedMime || !ALLOWED_MEDIA_MIME.has(verifiedMime)) {
        res.status(204).end();
        return;
      }

      setBoundedMediaCache(rawUrl, { buf, contentType: verifiedMime, fetchedAt: Date.now() });
      res.setHeader('Content-Type', verifiedMime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buf);
    } catch {
      res.status(204).end();
    }
  });

  const formatCatalogMeta = (snapshot: ReturnType<typeof getCachedModelCatalog>) => ({
    visibleModelIds: snapshot.visibleModelIds,
    maxVisibleModels: snapshot.maxVisibleModels,
    lastRefreshedAt: snapshot.lastRefreshedAt,
    source: snapshot.source,
    totalDiscovered: snapshot.totalDiscovered,
    geminiConfigured: snapshot.geminiConfigured,
    subqConfigured: snapshot.subqConfigured,
    subqCount: snapshot.subqCount,
    coarenaConfigured: snapshot.coarenaConfigured,
    coarenaCount: snapshot.coarenaCount,
    crowllmConfigured: snapshot.crowllmConfigured,
    crowllmCount: snapshot.crowllmCount,
    modelsDevSource: snapshot.modelsDevSource,
    modelsDevUpdatedAt: snapshot.modelsDevUpdatedAt,
    refreshError: snapshot.refreshError,
  });

  let bgProvidersRefreshInFlight: Promise<unknown> | null = null;
  const triggerBackgroundProvidersRefresh = () => {
    if (bgProvidersRefreshInFlight || isAirGapEnabled()) return;
    bgProvidersRefreshInFlight = refreshLiveModelCatalog(false)
      .catch(() => {})
      .finally(() => {
        bgProvidersRefreshInFlight = null;
      });
  };

  const formatProvidersPayload = (snapshot: ReturnType<typeof getCachedModelCatalog>) => ({
    providers: getResearchProviderStatuses(),
    llmProviders: getLlmProviderStatuses(snapshot.models),
    apiKeys: listProviderKeySummaries(),
    models: snapshot.models,
    catalogMeta: formatCatalogMeta(snapshot),
  });

  const buildProvidersSnapshot = async (forceRefresh: boolean) => {
    if (!forceRefresh) {
      const cached = getCachedModelCatalog();
      triggerBackgroundProvidersRefresh();
      return formatProvidersPayload(cached);
    }
    if (!isAirGapEnabled()) {
      await syncModelsDevCache(false).catch(() => {});
    }
    const snapshot = await refreshLiveModelCatalog(true);
    return formatProvidersPayload(snapshot);
  };

  app.get('/api/providers', async (req, res) => {
    try {
      const force = req.query.refresh === '1' || req.query.refresh === 'true';
      res.json(await buildProvidersSnapshot(force));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load provider and model catalog.',
      });
    }
  });

  app.put('/api/keys/:providerId', async (req, res) => {
    try {
      const providerId = String(req.params.providerId ?? '').trim();
      if (!isApiKeyProviderId(providerId)) {
        res.status(400).json({ error: `Unsupported provider ID: ${providerId}` });
        return;
      }
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
      const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : undefined;
      const rawRpm = req.body?.rpmLimit !== undefined ? Number(req.body.rpmLimit) : undefined;
      const rawConc =
        req.body?.concurrencyLimit !== undefined ? Number(req.body.concurrencyLimit) : undefined;
      const key = setProviderKey(providerId, {
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(rawRpm !== undefined && Number.isFinite(rawRpm) ? { rpmLimit: rawRpm } : {}),
        ...(rawConc !== undefined && Number.isFinite(rawConc) ? { concurrencyLimit: rawConc } : {}),
      });
      syncLlmRatePoliciesFromStore();
      invalidateModelCatalogCache();
      const snapshot = await buildProvidersSnapshot(true);
      res.json({ key, ...snapshot });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to save provider API key.',
      });
    }
  });

  app.delete('/api/keys/:providerId', async (req, res) => {
    try {
      const providerId = String(req.params.providerId ?? '').trim();
      if (!isApiKeyProviderId(providerId)) {
        res.status(400).json({ error: `Unsupported provider ID: ${providerId}` });
        return;
      }
      deleteProviderKey(providerId);
      syncLlmRatePoliciesFromStore();
      invalidateModelCatalogCache();
      const snapshot = await buildProvidersSnapshot(true);
      res.json({ ok: true, ...snapshot });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to delete provider API key.',
      });
    }
  });

  app.post('/api/keys/:providerId/test', async (req, res) => {
    try {
      const providerId = String(req.params.providerId ?? '').trim();
      if (!isApiKeyProviderId(providerId)) {
        res.status(400).json({ error: `Unsupported provider ID: ${providerId}` });
        return;
      }
      const candidateKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
      const candidateBaseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : undefined;
      const result = await testApiKeyConnection(providerId, candidateKey, fetch, candidateBaseUrl);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'API key connection test failed.',
      });
    }
  });

  app.put('/api/providers/:providerId/limits', async (req, res) => {
    try {
      const providerId = String(req.params.providerId ?? '').trim();
      if (!isApiKeyProviderId(providerId)) {
        res.status(400).json({ error: `Unsupported provider ID: ${providerId}` });
        return;
      }
      const rpmLimit =
        req.body?.rpmLimit === null
          ? null
          : req.body?.rpmLimit !== undefined && Number.isFinite(Number(req.body.rpmLimit))
            ? Number(req.body.rpmLimit)
            : undefined;
      const concurrencyLimit =
        req.body?.concurrencyLimit === null
          ? null
          : req.body?.concurrencyLimit !== undefined &&
              Number.isFinite(Number(req.body.concurrencyLimit))
            ? Number(req.body.concurrencyLimit)
            : undefined;
      setProviderLimits(providerId, { rpmLimit, concurrencyLimit });
      syncLlmRatePoliciesFromStore();
      res.json(await buildProvidersSnapshot(false));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to update provider limits.',
      });
    }
  });

  app.put('/api/models/reasoning-override', (req, res) => {
    try {
      const modelId = String(req.body?.modelId ?? '').trim();
      const rawMode = String(req.body?.mode ?? 'auto').trim().toLowerCase();
      const validModes: ReasoningOverrideMode[] = ['auto', 'effort', 'toggle', 'fixed', 'none'];
      if (!modelId) {
        res.status(400).json({ error: 'modelId is required.' });
        return;
      }
      if (!validModes.includes(rawMode as ReasoningOverrideMode)) {
        res.status(400).json({ error: `Invalid reasoning override mode: ${rawMode}` });
        return;
      }
      const levels = Array.isArray(req.body?.levels)
        ? req.body.levels.map(String).filter(Boolean)
        : undefined;
      saveReasoningOverride(modelId, {
        mode: rawMode as ReasoningOverrideMode,
        ...(levels ? { levels } : {}),
      });
      const snapshot = rebuildCachedModelCatalog();
      res.json({
        models: snapshot.models,
        catalogMeta: formatCatalogMeta(snapshot),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to save reasoning override.',
      });
    }
  });

  app.put('/api/models/preferences', (req, res) => {
    try {
      const visibleModelIds = Array.isArray(req.body?.visibleModelIds)
        ? req.body.visibleModelIds.map(String)
        : [];
      if (visibleModelIds.length === 0) {
        res.status(400).json({ error: 'Select at least 1 model to display in the Chat selector.' });
        return;
      }
      saveVisibleModelPreferences(visibleModelIds);
      const snapshot = getCachedModelCatalog();
      res.json({
        models: snapshot.models,
        catalogMeta: formatCatalogMeta(snapshot),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to save model preferences.',
      });
    }
  });

  app.post('/api/providers/test', async (req, res) => {
    try {
      const query = String(req.body?.query ?? '').trim();
      const provider = String(req.body?.provider ?? 'auto') as ProviderRoutingMode;
      const rawMax = Number(req.body?.maxResults ?? 4);
      const maxResults = Number.isFinite(rawMax) ? Math.min(8, Math.max(1, Math.floor(rawMax))) : 4;
      if (!query) {
        res.status(400).json({ error: 'Search query is required.' });
        return;
      }
      const result = await executeResearchSearch({ query, provider, maxResults });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Search failed.' });
    }
  });

  app.post('/api/chat/research', (req, res) => {
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const model = req.body?.model ? String(req.body.model) : undefined;
      const thinkingLevel = req.body?.thinkingLevel
        ? (String(req.body.thinkingLevel).toUpperCase() as ThinkingLevelOption)
        : undefined;
      const providerMode = req.body?.providerMode
        ? (String(req.body.providerMode) as ProviderRoutingMode)
        : undefined;
      const researchMode = req.body?.researchMode
        ? (String(req.body.researchMode).toLowerCase() as 'fast' | 'deep')
        : undefined;
      const scopedDocIds = Array.isArray(req.body?.scopedDocIds)
        ? req.body.scopedDocIds.map((id: unknown) => String(id).trim()).filter(Boolean)
        : undefined;
      const chatMode =
        req.body?.chatMode !== undefined ? normalizeChatRoutingMode(req.body.chatMode) : undefined;
      const rawSubAgentCount = Number(req.body?.subAgentCount);
      const subAgentCount =
        Number.isFinite(rawSubAgentCount) && rawSubAgentCount >= 1
          ? Math.floor(rawSubAgentCount)
          : undefined;
      const pinnedModel =
        typeof req.body?.pinnedModel === 'string' && req.body.pinnedModel.trim()
          ? req.body.pinnedModel.trim()
          : undefined;
      if (!prompt) {
        res.status(400).json({ error: 'Please enter a topic or research prompt.' });
        return;
      }
      const session = startChatResearchCouncil({
        prompt,
        model,
        thinkingLevel,
        providerMode,
        researchMode,
        chatMode,
        scopedDocIds,
        subAgentCount,
        pinnedModel,
      });
      res.status(201).json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start research.' });
    }
  });

  app.get('/api/cache/stats', (req, res) => {
    void llmResponseCache;
    const rawCouncilId = typeof req.query.councilId === 'string' ? req.query.councilId.trim() : '';
    let savings = getLoadedSessionCacheSavingsSnapshot();
    if (rawCouncilId) {
      const session = getCouncilSession(rawCouncilId);
      if (!session) {
        res.status(404).json({ error: 'Council session not found.' });
        return;
      }
      const sessionSavings = getSessionUsageSummary(session.id).cacheSavings;
      if (sessionSavings) {
        savings = {
          aggregate: sessionSavings,
          bySession: { [session.id]: sessionSavings },
        };
      }
    }

    const namespaces = unifiedCacheRegistry.getStats();
    const promptPrefix = sharedPromptPrefixCache.getSummaryStats();
    const fastCaches = {
      academicSearch: academicSearchCache.getStats(),
      metadataLookup: metadataLookupCache.getStats(),
      oaText: oaTextCache.getStats(),
    };

    const totals = namespaces.reduce(
      (acc, ns) => {
        acc.hits += ns.hits;
        acc.l1Hits += ns.l1Hits;
        acc.l2Hits += ns.l2Hits;
        acc.misses += ns.misses;
        acc.coalesced += ns.coalesced;
        acc.staleServed += ns.staleServed;
        acc.evictions += ns.evictions;
        acc.entries += ns.entries;
        acc.diskEntries += ns.diskEntries;
        acc.bytesUsed += ns.bytesUsed;
        acc.diskBytes += ns.diskBytes;
        return acc;
      },
      {
        hits: 0,
        l1Hits: 0,
        l2Hits: 0,
        misses: 0,
        coalesced: 0,
        staleServed: 0,
        evictions: 0,
        entries: 0,
        diskEntries: 0,
        bytesUsed: 0,
        diskBytes: 0,
      },
    );
    const totalRequests = totals.hits + totals.misses + totals.coalesced;
    const llmNs = namespaces.find((ns) => ns.namespace === 'llm-responses');
    const embNs = namespaces.find((ns) => ns.namespace === 'embeddings');
    const routingSettings = getRoutingSettings();

    res.json({
      llmHits: llmNs?.hits ?? 0,
      llmMisses: llmNs?.misses ?? 0,
      llmCoalesced: llmNs?.coalesced ?? 0,
      llmSavedUsd: savings.aggregate.estimatedSavedUsd ?? 0,
      embeddingHits: embNs?.hits ?? 0,
      embeddingMisses: embNs?.misses ?? 0,
      diskBytes: totals.diskBytes,
      entryCount: totals.entries,
      diskEntryCount: totals.diskEntries,
      cacheLlmEnabled: routingSettings.cacheLlmEnabled,
      cachePolicy: routingSettings.cachePolicy,
      namespaces,
      promptPrefix,
      fastCaches,
      totals: {
        ...totals,
        hitRate: totalRequests > 0 ? (totals.hits + totals.coalesced) / totalRequests : 0,
      },
      savings,
    });
  });

  app.post('/api/cache/clear', (req, res) => {
    void llmResponseCache;
    const rawNamespace = req.body?.namespace;
    if (rawNamespace !== undefined && rawNamespace !== null && rawNamespace !== '') {
      if (typeof rawNamespace !== 'string' || !/^[a-z0-9_-]{1,48}$/i.test(rawNamespace.trim())) {
        res.status(400).json({ error: 'Invalid cache namespace.' });
        return;
      }
      const ns = rawNamespace.trim().toLowerCase();
      if (ns === 'prompt-prefix') {
        sharedPromptPrefixCache.clear();
        res.json({ ok: true, cleared: ['prompt-prefix'] });
        return;
      }
      if (!unifiedCacheRegistry.has(ns)) {
        res.status(400).json({
          error: `Unknown cache namespace "${ns}".`,
          availableNamespaces: [...unifiedCacheRegistry.listNamespaces(), 'prompt-prefix'],
        });
        return;
      }
      const cleared = unifiedCacheRegistry.clear(ns);
      if (ns === 'academic-metadata') metadataLookupCache.clear();
      if (ns === 'academic-search') academicSearchCache.clear();
      if (ns === 'oa-text') oaTextCache.clear();
      res.json({ ok: true, cleared });
      return;
    }

    const cleared = unifiedCacheRegistry.clear();
    sharedPromptPrefixCache.clear();
    clearAllFastCaches();
    res.json({ ok: true, cleared: [...cleared, 'prompt-prefix'] });
  });

  app.get('/api/councils', (_req, res) => {
    res.json({ councils: getAllCouncilSummaries() });
  });

  app.post('/api/councils', (req, res) => {
    try {
      const title = String(req.body?.title ?? '').trim();
      const researchBrief = String(req.body?.researchBrief ?? '').trim();
      const preset = req.body?.preset as 'balanced' | 'deep_investigation' | 'rapid_brief' | undefined;
      const providerPolicy = req.body?.providerPolicy as ProviderRoutingPolicy | undefined;
      const autoRun = req.body?.autoRun !== false;
      const session = createCouncilSession({
        title,
        researchBrief,
        preset,
        providerPolicy,
        autoRun,
      });
      res.status(201).json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create council.' });
    }
  });

  app.get('/api/councils/:id', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const streamSeq = setStreamSeqHeader(res, session.id);
    res.json({ ...session, streamSeq });
  });

  app.delete('/api/councils/:id', (req, res) => {
    const ok = removeCouncilSession(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/councils/:id/stream', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const legacy = req.query?.legacy === '1' || req.query?.legacy === 'true';
    const headerLastEventId = req.header('last-event-id');
    const queryLastEventId =
      typeof req.query?.lastEventId === 'string' ? req.query.lastEventId : undefined;
    const lastEventId = headerLastEventId ?? queryLastEventId;
    const unsubscribe = subscribeToCouncilStream(session.id, res, { legacy, lastEventId });

    req.on('close', () => {
      unsubscribe();
    });
  });

  app.post('/api/councils/:id/messages', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const text = String(req.body?.text ?? '').trim();
      const channel = req.body?.channel ? String(req.body.channel) : undefined;
      const asAuthor = req.body?.asAuthor ? String(req.body.asAuthor) : 'coordinator';
      const msg = await withSessionLock(session.id, () =>
        postUserBoardMessage(session, { text, channel, asAuthor }),
      );
      setStreamSeqHeader(res, session.id);
      res.status(201).json(msg);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to post message.' });
    }
  });

  app.post('/api/councils/:id/feedback', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const feedback = String(req.body?.feedback ?? '').trim();
      const isDefault = Boolean(req.body?.isDefault);
      const msg = await withSessionLock(session.id, () =>
        relayOverviewFeedback(session, feedback, isDefault),
      );
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.status(201).json({ message: msg, view: session.view, prefs: session.prefs, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Feedback relay failed.' });
    }
  });

  app.post('/api/councils/:id/pieces', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const created = await withSessionLock(session.id, () =>
        addPieceToCouncil(session, {
          name: String(req.body?.name ?? ''),
          role: String(req.body?.role ?? 'scout') as MemberRole,
          title: req.body?.title ? String(req.body.title) : undefined,
          brief: String(req.body?.brief ?? ''),
          model: req.body?.model ? String(req.body.model) : undefined,
          channels: Array.isArray(req.body?.channels) ? req.body.channels.map(String) : undefined,
          ownedSections: Array.isArray(req.body?.ownedSections) ? req.body.ownedSections.map(String) : undefined,
          fork: req.body?.fork ? String(req.body.fork) : undefined,
          n: req.body?.n ? Number(req.body.n) : undefined,
          tasks: Array.isArray(req.body?.tasks) ? req.body.tasks.map(String) : undefined,
        }),
      );
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.status(201).json({ pieces: created, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to spawn piece.' });
    }
  });

  app.post('/api/councils/:id/pieces/:name/kill', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const killed = await withSessionLock(session.id, () => killPiece(session, req.params.name));
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.json({ killed, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to kill piece.' });
    }
  });

  app.post('/api/councils/:id/pieces/:name/model', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const model = String(req.body?.model ?? '');
      const updated = await withSessionLock(session.id, () =>
        switchPieceModel(session, req.params.name, model),
      );
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.json({ piece: updated, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to switch model.' });
    }
  });

  app.post('/api/councils/:id/pieces/:name/run', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    triggerManualMemberRun(session.id, req.params.name);
    res.json({ ok: true, triggered: req.params.name });
  });

  app.post('/api/councils/:id/channels', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const result = await withSessionLock(session.id, () =>
        manageCouncilChannel(session, {
          op: String(req.body?.op ?? 'create') as 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive',
          channel: req.body?.channel ? String(req.body.channel) : undefined,
          topic: req.body?.topic ? String(req.body.topic) : undefined,
          name: req.body?.name ? String(req.body.name) : undefined,
        }),
      );
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.json({ ok: true, result, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Channel update failed.' });
    }
  });

  app.post('/api/councils/:id/monitor/tick', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const result = runMonitorTickNow(session);
    res.json(result);
  });

  app.put('/api/councils/:id/provider-policy', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const policy = req.body as ProviderRoutingPolicy;
    if (!policy || !policy.mode || !Array.isArray(policy.enabledProviders)) {
      res.status(400).json({ error: 'Invalid provider routing policy.' });
      return;
    }
    const updated = await withSessionLock(session.id, () =>
      updateCouncilProviderPolicy(session, policy),
    );
    const streamSeq = setStreamSeqHeader(res, session.id);
    res.json({ providerPolicy: updated.providerPolicy, streamSeq });
  });

  app.post('/api/councils/:id/chat', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const model = req.body?.model ? String(req.body.model) : undefined;
      const thinkingLevel = req.body?.thinkingLevel
        ? (String(req.body.thinkingLevel).toUpperCase() as ThinkingLevelOption)
        : undefined;
      const providerMode = req.body?.providerMode
        ? (String(req.body.providerMode) as ProviderRoutingMode)
        : undefined;
      const researchMode = req.body?.researchMode
        ? (String(req.body.researchMode).toLowerCase() as 'fast' | 'deep')
        : undefined;
      const scopedDocIds = Array.isArray(req.body?.scopedDocIds)
        ? req.body.scopedDocIds.map((id: unknown) => String(id).trim()).filter(Boolean)
        : undefined;
      const chatMode =
        req.body?.chatMode !== undefined ? normalizeChatRoutingMode(req.body.chatMode) : undefined;
      const rawSubAgentCount = Number(req.body?.subAgentCount);
      const subAgentCount =
        Number.isFinite(rawSubAgentCount) && rawSubAgentCount >= 1
          ? Math.floor(rawSubAgentCount)
          : undefined;
      const pinnedModel =
        typeof req.body?.pinnedModel === 'string' && req.body.pinnedModel.trim()
          ? req.body.pinnedModel.trim()
          : undefined;
      const updated = await withSessionLock(session.id, () => {
        if (req.body?.scopedDocIds !== undefined) {
          setSessionScopedDocIds(session.id, scopedDocIds);
        }
        return continueChatResearch(session, {
          prompt,
          model,
          thinkingLevel,
          providerMode,
          researchMode,
          scopedDocIds,
          chatMode,
          subAgentCount,
          pinnedModel,
        });
      });
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.json({ ...updated, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Chat follow-up failed.' });
    }
  });

  app.post('/api/councils/:id/stop', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const updated = await withSessionLock(session.id, () => stopChatResearch(session));
    const streamSeq = setStreamSeqHeader(res, session.id);
    res.json({ ...updated, streamSeq });
  });

  app.post('/api/councils/:id/chat/:messageId/edit', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const model = req.body?.model ? String(req.body.model) : undefined;
      const thinkingLevel = req.body?.thinkingLevel
        ? (String(req.body.thinkingLevel).toUpperCase() as ThinkingLevelOption)
        : undefined;
      const providerMode = req.body?.providerMode
        ? (String(req.body.providerMode) as ProviderRoutingMode)
        : undefined;
      const researchMode = req.body?.researchMode
        ? (String(req.body.researchMode).toLowerCase() as 'fast' | 'deep')
        : undefined;
      const chatMode =
        req.body?.chatMode !== undefined ? normalizeChatRoutingMode(req.body.chatMode) : undefined;
      const updated = await withSessionLock(session.id, () =>
        editChatMessageAndResend(session, req.params.messageId, {
          prompt,
          model,
          thinkingLevel,
          providerMode,
          researchMode,
          chatMode,
        }),
      );
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.json({ ...updated, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to edit message.' });
    }
  });

  app.post('/api/councils/:id/chat/:messageId/retry', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const model = req.body?.model ? String(req.body.model) : undefined;
      const thinkingLevel = req.body?.thinkingLevel
        ? (String(req.body.thinkingLevel).toUpperCase() as ThinkingLevelOption)
        : undefined;
      const providerMode = req.body?.providerMode
        ? (String(req.body.providerMode) as ProviderRoutingMode)
        : undefined;
      const researchMode = req.body?.researchMode
        ? (String(req.body.researchMode).toLowerCase() as 'fast' | 'deep')
        : undefined;
      const chatMode =
        req.body?.chatMode !== undefined ? normalizeChatRoutingMode(req.body.chatMode) : undefined;
      const updated = await withSessionLock(session.id, () =>
        retryChatMessage(session, req.params.messageId, {
          model,
          thinkingLevel,
          providerMode,
          researchMode,
          chatMode,
        }),
      );
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.json({ ...updated, streamSeq });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to retry message.' });
    }
  });

  app.put('/api/councils/:id/report', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (typeof req.body?.markdown !== 'string') {
      res.status(400).json({ error: 'Report markdown string is required.' });
      return;
    }
    const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
    const updated = await withSessionLock(session.id, () =>
      updateReportMarkdown(session, req.body.markdown, title),
    );
    const streamSeq = setStreamSeqHeader(res, session.id);
    res.json({ report: updated.report, title: updated.title, streamSeq });
  });

  app.put('/api/councils/:id/settings', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const model = String(req.body?.model ?? session.defaultModel);
    const thinkingLevel = req.body?.thinkingLevel
      ? (String(req.body.thinkingLevel).toUpperCase() as ThinkingLevelOption)
      : undefined;
    const updated = await withSessionLock(session.id, () =>
      updateSessionModelSettings(session, model, thinkingLevel),
    );
    const streamSeq = setStreamSeqHeader(res, session.id);
    res.json({
      defaultModel: updated.defaultModel,
      defaultThinkingLevel: updated.defaultThinkingLevel,
      streamSeq,
    });
  });

  app.get('/api/councils/:id/export', (req, res) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found.' });
        return;
      }
      const rawFmt = String(req.query.format ?? 'md').toLowerCase();
      const format: 'md' | 'bib' | 'tex' | 'csv' =
        rawFmt === 'bib' || rawFmt === 'tex' || rawFmt === 'csv' ? rawFmt : 'md';
      const exported = exportSessionScholarly(session, format);
      res.setHeader('Content-Type', exported.contentType);
      res.setHeader('Cache-Control', 'no-store');
      const safeExportFilename = exported.filename.replace(/[\r\n"\\]/g, '_');
      res.setHeader('Content-Disposition', `attachment; filename="${safeExportFilename}"`);
      res.send(exported.content);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate export.',
      });
    }
  });

  app.post('/api/councils/:id/matrix/extract', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (session.evidence.length === 0) {
      res.status(400).json({ error: 'No indexed evidence sources available to extract yet.' });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) reqAbort.abort();
    };
    res.on('close', onClose);
    try {
      const customColumns = Array.isArray(req.body?.columns) ? req.body.columns : undefined;
      const result = await withSessionLock(session.id, () =>
        runSessionMatrixExtraction(session, customColumns, reqAbort.signal),
      );
      if (!res.writableEnded) {
        const streamSeq = setStreamSeqHeader(res, session.id);
        res.json({ ...result, streamSeq });
      }
    } catch (err) {
      if (!res.writableEnded) {
        const isAbort = reqAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        res.status(isAbort ? 499 : 500).json({
          error: err instanceof Error ? err.message : 'Unable to extract evidence matrix.',
        });
      }
    } finally {
      res.off('close', onClose);
    }
  });

  app.post('/api/councils/:id/matrix/column', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const label = String(req.body?.label ?? '').trim();
    const description = req.body?.description ? String(req.body.description).trim() : undefined;
    if (!label) {
      res.status(400).json({ error: 'Provide a column name (e.g., "Sample Size" or "Cost $/kWh").' });
      return;
    }
    if (session.evidence.length === 0) {
      res.status(400).json({ error: 'No indexed evidence sources available yet.' });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) reqAbort.abort();
    };
    res.on('close', onClose);
    try {
      const result = await withSessionLock(session.id, () =>
        addSessionMatrixCustomColumn(session, { label, description }, reqAbort.signal),
      );
      if (!res.writableEnded) {
        const streamSeq = setStreamSeqHeader(res, session.id);
        res.json({ ...result, streamSeq });
      }
    } catch (err) {
      if (!res.writableEnded) {
        const isAbort = reqAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        res.status(isAbort ? 499 : 500).json({
          error: err instanceof Error ? err.message : 'Unable to extract custom column.',
        });
      }
    } finally {
      res.off('close', onClose);
    }
  });

  app.post('/api/councils/:id/storm/run', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (session.evidence.length === 0) {
      res.status(400).json({ error: 'No indexed evidence sources available for peer review yet.' });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        reqAbort.abort();
      }
    };
    res.on('close', onClose);
    try {
      const focusPrompt = req.body?.focusPrompt ? String(req.body.focusPrompt).trim() : undefined;
      const customPersonas = Array.isArray(req.body?.customPersonas)
        ? req.body.customPersonas
        : undefined;
      const asyncMode = req.body?.async === true || req.query.async === 'true';
      if (asyncMode) {
        res.off('close', onClose);
        res.status(202).json({
          accepted: true,
          councilId: session.id,
          status: 'running',
        });
        void runSessionStormRoundtable(session, focusPrompt, customPersonas).catch((bgErr) => {
          console.warn('[storm/run] Background STORM roundtable failed:', bgErr);
        });
        return;
      }
      const result = await runSessionStormRoundtable(session, focusPrompt, customPersonas, reqAbort.signal);
      if (!res.writableEnded) {
        res.json(result);
      }
    } catch (err) {
      if (!res.writableEnded) {
        const isAbort = reqAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        res.status(isAbort ? 499 : 500).json({
          error: err instanceof Error ? err.message : 'Unable to run peer-review roundtable.',
        });
      }
    } finally {
      res.off('close', onClose);
    }
  });

  app.use(createProviderRouter());
  app.use(createLibraryRouter());
  app.use(createAuthoringRouter());
  app.use(createPhase2Router());
  app.use(createLongChatRouter());
  app.use(createExportRouter());
  app.use(createSyncRouter());
  app.use(createWordAddinRouter());
  app.use(createCitationGraphRouter());
  app.use(createPrivacyRouter());
  app.use(createMcpRouter({ apiToken: activeApiToken || undefined }));
  app.use(createPluginRouter());
  app.use(createProvenanceRouter());
  app.use(
    createProtocolRouter({
      rerunExecutor: async (protocolRecord, targetSession) => {
        const startMs = Date.now();
        const protoSettings = protocolRecord.protocol.settings;
        const fresh = getCouncilSession(targetSession.id) ?? targetSession;
        if (protoSettings.researchMode === 'fast' || protoSettings.researchMode === 'deep') {
          fresh.researchMode = protoSettings.researchMode;
        }
        fresh.blockTier4Sources = Boolean(protoSettings.blockTier4Sources);
        const audited = await withSessionLock(fresh.id, () => runManualCitationAuditPass(fresh));
        const finalSession = audited?.session ?? getCouncilSession(fresh.id) ?? fresh;
        return {
          session: finalSession,
          runId: `proto-rerun-${Date.now()}`,
          latencyMs: Date.now() - startMs,
        };
      },
    }),
  );
  app.use(createCollabRouter());
app.use(createBackupRouter());
  app.use(createOrchestrationRouter(orchestrator));
  app.use(createSpeechRouter());
  app.use('/api/projects', createProjectsRouter());
  app.use('/api/csl-styles', createCslRoutes());
  try {
    hydrateCustomCslStylesIntoFormatter();
  } catch {
    // Non-fatal if DB initializes lazily
  }
  app.use('/api/novelty', createNoveltyRouter());
  app.use('/api/disagreement', createDisagreementRouter());
  app.use('/api/terms', createTermDriftRouter());
  app.use('/api/draft-audit', createDraftAuditRouter());
  app.use('/api/notes', createNotesRouter());
  app.use('/api/quote-guard', createQuoteGuardRouter());
  app.use('/api/coherence', createCoherenceRouter());
  app.use('/api/roundtrip', createRoundTripRouter());
  app.use('/api/writing-record', createWritingRecordRouter());
  app.use('/api/meta-analysis', createMetaAnalysisRouter());

  const vaultUpload = createDiskUploadMiddleware({
    maxFileBytes: MAX_VAULT_FILE_BYTES,
    maxFiles: MAX_VAULT_BATCH_FILES,
  });

  app.get('/api/councils/:id/vault', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      res.json(getVaultWorkspaceState(session.id));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load Knowledge Vault.' });
    }
  });

  app.get('/api/councils/:id/vault/documents/:docId', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const detail = getVaultDocumentDetail(session.id, req.params.docId);
    if (!detail) {
      res.status(404).json({ error: 'Vault document not found.' });
      return;
    }
    res.json(detail);
  });

  app.post('/api/councils/:id/vault/upload', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }

    vaultUpload.array('files', MAX_VAULT_BATCH_FILES)(req, res, async (uploadErr) => {
      if (uploadErr) {
        await cleanupUploadedFiles(req.files as Express.Multer.File[] | undefined);
        const status = (uploadErr as { code?: string })?.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        res.status(status).json({
          error:
            (uploadErr as { code?: string })?.code === 'LIMIT_FILE_SIZE'
              ? 'File exceeds the 25 MB upload limit.'
              : uploadErr instanceof Error
                ? uploadErr.message
                : 'File upload rejected.',
        });
        return;
      }

      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Attach at least one document to upload.' });
        return;
      }

      const documents = [];
      const errors: Array<{ filename: string; error: string }> = [];

      try {
        const concurrency = 3;
        for (let i = 0; i < files.length; i += concurrency) {
          const batch = files.slice(i, i + concurrency);
          const settled = await Promise.all(
            batch.map(async (f) => {
              try {
                const buffer = await readMulterFileBuffer(f);
                const doc = await ingestUploadedDocument(session.id, {
                  originalname: f.originalname,
                  mimetype: f.mimetype,
                  size: f.size,
                  buffer,
                });
                return { ok: true as const, doc };
              } catch (err) {
                return {
                  ok: false as const,
                  filename: f.originalname,
                  error: err instanceof Error ? err.message : 'Document OCR/indexing failed.',
                };
              }
            }),
          );
          for (const item of settled) {
            if (item.ok) documents.push(item.doc);
            else errors.push({ filename: item.filename, error: item.error });
          }
        }
      } finally {
        await cleanupUploadedFiles(files);
      }

      if (documents.length === 0 && errors.length > 0) {
        try {
          res.status(400).json({
            error: errors[0].error,
            documents,
            errors,
            vault: getVaultWorkspaceState(session.id),
          });
        } catch (vaultErr) {
          res.status(500).json({
            error: vaultErr instanceof Error ? vaultErr.message : 'Unable to read Knowledge Vault state.',
          });
        }
        return;
      }

      try {
        res.status(201).json({
          documents,
          errors,
          vault: getVaultWorkspaceState(session.id),
        });
      } catch (vaultErr) {
        res.status(500).json({
          error: vaultErr instanceof Error ? vaultErr.message : 'Unable to read Knowledge Vault state.',
        });
      }
    });
  });

  app.post('/api/councils/:id/vault/paste', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const title = String(req.body?.title ?? '').trim();
    const content = String(req.body?.content ?? '').trim();
    const rawFormat = String(req.body?.format ?? 'markdown').toLowerCase();
    const format = (['markdown', 'csv', 'json', 'text'].includes(rawFormat)
      ? rawFormat
      : 'markdown') as 'markdown' | 'csv' | 'json' | 'text';

    if (!content) {
      res.status(400).json({ error: 'Document content is required.' });
      return;
    }
    if (Buffer.byteLength(content, 'utf8') > 4 * 1024 * 1024) {
      res.status(413).json({ error: 'Pasted text exceeds the 4 MB limit. Upload a file instead.' });
      return;
    }

    try {
      const document = await ingestPastedDocument(session.id, {
        title: title || 'Pasted Research Note',
        content,
        format,
      });
      res.status(201).json({
        document,
        vault: getVaultWorkspaceState(session.id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to ingest pasted note.' });
    }
  });

  app.delete('/api/councils/:id/vault/documents/:docId', async (req, res) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found.' });
        return;
      }
      const removed = await deleteVaultDocument(session.id, req.params.docId);
      if (!removed) {
        res.status(404).json({ error: 'Vault document not found.' });
        return;
      }
      res.json({ ok: true, vault: getVaultWorkspaceState(session.id) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete vault document.' });
    }
  });

  app.post('/api/councils/:id/vault/search', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const query = String(req.body?.query ?? '').trim();
    const rawTopK = Number(req.body?.topK);
    const topK = Number.isFinite(rawTopK) ? Math.min(20, Math.max(1, Math.floor(rawTopK))) : 8;
    const scopedDocIds = Array.isArray(req.body?.scopedDocIds)
      ? (req.body.scopedDocIds as unknown[]).map(String).filter(Boolean)
      : undefined;

    try {
      const result = await searchVaultChunks(session.id, { query, topK, scopedDocIds });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Vault search failed.' });
    }
  });

  app.post('/api/councils/:id/vault/ask', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const question = String(req.body?.question ?? '').trim();
    const rawTopK = Number(req.body?.topK);
    const topK = Number.isFinite(rawTopK) ? Math.min(16, Math.max(2, Math.floor(rawTopK))) : 10;
    const scopedDocIds = Array.isArray(req.body?.scopedDocIds)
      ? (req.body.scopedDocIds as unknown[]).map(String).filter(Boolean)
      : undefined;

    try {
      const message = await askVaultQuestion(session.id, { question, topK, scopedDocIds });
      res.json({
        message,
        vault: getVaultWorkspaceState(session.id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Vault RAG query failed.' });
    }
  });

  app.post('/api/councils/:id/orchestrate/wake-all', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) reqAbort.abort();
    };
    res.on('close', onClose);
    try {
      const directive = typeof req.body?.directive === 'string' ? req.body.directive.trim() : undefined;
      const result = await withSessionLock(session.id, () =>
        wakeAllCouncilPieces(session, directive, reqAbort.signal),
      );
      if (!res.writableEnded) {
        const streamSeq = setStreamSeqHeader(res, session.id);
        res.json({ ...result, streamSeq });
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to wake council pieces.' });
      }
    } finally {
      res.off('close', onClose);
    }
  });

  app.post('/api/councils/:id/orchestrate/audit', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) reqAbort.abort();
    };
    res.on('close', onClose);
    try {
      const result = await withSessionLock(session.id, () =>
        runManualCitationAuditPass(session, reqAbort.signal),
      );
      if (!res.writableEnded) {
        const streamSeq = setStreamSeqHeader(res, session.id);
        res.json({ ...result, streamSeq });
      }
    } catch (err) {
      if (!res.writableEnded) {
        const isAbort = reqAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        res.status(isAbort ? 499 : 400).json({
          error: err instanceof Error ? err.message : 'Citation audit pass failed.',
        });
      }
    } finally {
      res.off('close', onClose);
    }
  });

  app.post('/api/councils/:id/orchestrate/allocate-models', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const preferredModel =
        typeof req.body?.preferredModel === 'string' && req.body.preferredModel.trim()
          ? req.body.preferredModel.trim()
          : undefined;
      const result = await withSessionLock(session.id, () =>
        reallocateCouncilSubAgentModels(session, preferredModel),
      );
      const streamSeq = setStreamSeqHeader(res, session.id);
      res.json({ ...result, streamSeq });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to allocate sub-agent models.',
      });
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        etag: true,
        setHeaders: (res, filePath) => {
          const rel = path.relative(distDir, filePath).replace(/\\/g, '/');
          if (rel.startsWith('assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (rel === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    const rawMessage = err instanceof Error ? err.message : 'Internal server error.';
    res.status(status).json({ error: redactSecrets(rawMessage) });
  });

  const httpServer = app.listen(PORT, HOST, () => {
    const displayHost = HOST === '127.0.0.1' ? 'localhost' : HOST;
    startBackupScheduler();
    structuredLogger.info('server', `/council server listening on http://${displayHost}:${PORT} (bound to ${HOST})`);
    console.log(`/council server listening on http://${displayHost}:${PORT} (bound to ${HOST})`);
  });
  const orchestrationWs = attachOrchestrationWebSocket(httpServer, orchestrator, {
    apiToken: enforceApiAuth ? activeApiToken : undefined,
  });
  const speechWs = attachSpeechWebSocket(httpServer, {
    apiToken: enforceApiAuth ? activeApiToken : undefined,
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceExitTimer = setTimeout(() => process.exit(0), 8000);
    forceExitTimer.unref();
    try {
      stopBackupScheduler();
      stopResearchAlertsScheduler();
      abortAllActiveRuns();
      await speechWs.close();
      await orchestrationWs.close();
      await orchestrator.close();
      await Promise.race([
        new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
          httpServer.closeIdleConnections?.();
          httpServer.closeAllConnections?.();
        }),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 1500);
          t.unref();
        }),
      ]);
      const flushedAsync = await flushPendingWorkspaceSaves();
      const flushedSync = flushAllPendingSaves();
      const flushed = flushedAsync + flushedSync;
      await flushCostLedgerAsync();
      if (flushed > 0) {
        console.log(`/council flushed ${flushed} pending workspace save(s) on ${signal}.`);
      }
      closeLibraryDb();
      closeRevisionsDb();
      closeExtractionQueueStore();
      closeDiscoveryAuditDb();
      closeChatsDb();
      closeProjectsDb();
    } catch (err) {
      console.error('Error during graceful shutdown:', err);
    }
    clearTimeout(forceExitTimer);
    process.exit(0);
  };

  process.once('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => void gracefulShutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start /council server:', err);
  process.exit(1);
});
