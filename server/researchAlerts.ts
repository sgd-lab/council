import crypto from 'node:crypto';
import type {
  ResearchAlertHitRecord,
  ResearchAlertRecord,
  ResearchAlertsSnapshotResponse,
} from '../src/council/types';
import { searchCrossref, searchOpenAlex } from './academicSearch';
import { AirGapViolationError, isAirGapEnabled } from './airGapGuard';
import { getAppSetting, setAppSetting } from './chatsDb';
import {
  computePaperKey,
  enqueueCandidatesToCouncilPrisma,
} from './citationGraphService';
import { getLibraryDb, runLibraryTransaction } from './libraryDb';

export const ALERTS_ENABLED_SETTING_KEY = 'alerts.enabled';
const MAX_SEEN_KEYS = 500;
const ALLOWED_PROVIDERS = new Set(['openalex', 'crossref']);

interface StoredAlertRow {
  id: string;
  council_id: string | null;
  query: string;
  provider_scope: string;
  interval_hours: number;
  enabled: number;
  last_checked_at: string | null;
  last_seen_keys_json: string;
  created_at: string;
}

interface StoredHitRow {
  id: string;
  alert_id: string;
  paper_key: string;
  doi: string | null;
  title: string;
  year: number | null;
  venue: string | null;
  url: string | null;
  summary: string;
  seen: number;
  imported_to_prisma: number;
  created_at: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getAlertsFeatureFlag(): boolean {
  try {
    const val = getAppSetting<boolean>(ALERTS_ENABLED_SETTING_KEY);
    return val === true;
  } catch {
    return false;
  }
}

export function setAlertsFeatureFlag(enabled: boolean): boolean {
  try {
    setAppSetting<boolean>(ALERTS_ENABLED_SETTING_KEY, Boolean(enabled));
  } catch {
    // Allow isolated library-only unit tests to operate without initializing chats.db
  }
  return Boolean(enabled);
}

function normalizeProviderScope(input?: string[] | string): string[] {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',')
      : ['openalex', 'crossref'];
  const valid = Array.from(
    new Set(
      rawList
        .map((p) => String(p).trim().toLowerCase())
        .filter((p) => ALLOWED_PROVIDERS.has(p)),
    ),
  );
  return valid.length > 0 ? valid : ['openalex', 'crossref'];
}

function mapHitRow(row: StoredHitRow): ResearchAlertHitRecord {
  return {
    id: row.id,
    alertId: row.alert_id,
    paperKey: row.paper_key,
    doi: row.doi,
    title: row.title,
    year: row.year,
    venue: row.venue,
    url: row.url,
    summary: row.summary,
    seen: Boolean(row.seen),
    importedToPrisma: Boolean(row.imported_to_prisma),
    createdAt: row.created_at,
  };
}

function mapAlertRow(row: StoredAlertRow, unreadCount: number, totalHits: number): ResearchAlertRecord {
  return {
    id: row.id,
    councilId: row.council_id,
    query: row.query,
    providerScope: normalizeProviderScope(row.provider_scope),
    intervalHours: Number(row.interval_hours ?? 24),
    enabled: Boolean(row.enabled),
    lastCheckedAt: row.last_checked_at,
    unreadCount,
    totalHits,
    createdAt: row.created_at,
  };
}

export function getUnreadResearchAlertCount(councilId?: string | null): number {
  const db = getLibraryDb();
  if (councilId) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM research_alert_hits h
         JOIN research_alerts a ON a.id = h.alert_id
         WHERE h.seen = 0 AND a.council_id = ?`,
      )
      .get(councilId) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM research_alert_hits WHERE seen = 0')
    .get() as { cnt?: number } | undefined;
  return Number(row?.cnt ?? 0);
}

export function listResearchAlertsSnapshot(councilId?: string | null): ResearchAlertsSnapshotResponse {
  const db = getLibraryDb();
  const alertRows = (
    councilId
      ? db
          .prepare('SELECT * FROM research_alerts WHERE council_id = ? OR council_id IS NULL ORDER BY created_at DESC')
          .all(councilId)
      : db.prepare('SELECT * FROM research_alerts ORDER BY created_at DESC').all()
  ) as unknown as StoredAlertRow[];

  const hitRows = (
    councilId
      ? db
          .prepare(
            `SELECT h.* FROM research_alert_hits h
             JOIN research_alerts a ON a.id = h.alert_id
             WHERE a.council_id = ? OR a.council_id IS NULL
             ORDER BY h.seen ASC, h.created_at DESC
             LIMIT 200`,
          )
          .all(councilId)
      : db
          .prepare(
            `SELECT * FROM research_alert_hits
             ORDER BY seen ASC, created_at DESC
             LIMIT 200`,
          )
          .all()
  ) as unknown as StoredHitRow[];

  const countRows = db
    .prepare(
      `SELECT alert_id,
              COUNT(*) AS total,
              SUM(CASE WHEN seen = 0 THEN 1 ELSE 0 END) AS unread
       FROM research_alert_hits
       GROUP BY alert_id`,
    )
    .all() as Array<{ alert_id: string; total: number; unread: number }>;

  const countMap = new Map(
    countRows.map((c) => [c.alert_id, { total: Number(c.total ?? 0), unread: Number(c.unread ?? 0) }]),
  );

  const alerts = alertRows.map((r) => {
    const counts = countMap.get(r.id) ?? { total: 0, unread: 0 };
    return mapAlertRow(r, counts.unread, counts.total);
  });

  const hits = hitRows.map(mapHitRow);
  const unreadRow = (
    councilId
      ? db
          .prepare(
            `SELECT COUNT(*) AS cnt
             FROM research_alert_hits h
             JOIN research_alerts a ON a.id = h.alert_id
             WHERE h.seen = 0 AND (a.council_id = ? OR a.council_id IS NULL)`,
          )
          .get(councilId)
      : db.prepare('SELECT COUNT(*) AS cnt FROM research_alert_hits WHERE seen = 0').get()
  ) as { cnt?: number } | undefined;
  const unreadCount = Number(unreadRow?.cnt ?? 0);

  return {
    featureEnabled: getAlertsFeatureFlag(),
    airGapEnabled: isAirGapEnabled(),
    unreadCount,
    alerts,
    hits,
  };
}

export function createResearchAlert(input: {
  councilId?: string | null;
  query: string;
  providerScope?: string[] | string;
  intervalHours?: number;
  enabled?: boolean;
}): ResearchAlertRecord {
  const cleanQuery = input.query.trim();
  if (!cleanQuery) {
    throw new Error('Alert query is required.');
  }
  const id = `alert-${crypto.randomUUID()}`;
  const providerScope = normalizeProviderScope(input.providerScope);
  const intervalHours = Math.min(168, Math.max(0.5, Number(input.intervalHours ?? 24) || 24));
  const enabled = input.enabled !== false;
  const now = new Date().toISOString();

  runLibraryTransaction((db) => {
    db.prepare(
      `INSERT INTO research_alerts (
        id, council_id, query, provider_scope, interval_hours, enabled,
        last_checked_at, last_seen_keys_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, '[]', ?)`,
    ).run(
      id,
      input.councilId?.trim() || null,
      cleanQuery,
      providerScope.join(','),
      intervalHours,
      enabled ? 1 : 0,
      now,
    );
  });

  // Explicit user opt-in enables the feature flag automatically.
  if (enabled) {
    setAlertsFeatureFlag(true);
  }

  return {
    id,
    councilId: input.councilId?.trim() || null,
    query: cleanQuery,
    providerScope,
    intervalHours,
    enabled,
    lastCheckedAt: null,
    unreadCount: 0,
    totalHits: 0,
    createdAt: now,
  };
}

export function updateResearchAlert(
  id: string,
  patch: {
    query?: string;
    providerScope?: string[] | string;
    intervalHours?: number;
    enabled?: boolean;
  },
): ResearchAlertRecord | null {
  const db = getLibraryDb();
  const existing = db.prepare('SELECT * FROM research_alerts WHERE id = ?').get(id) as
    | StoredAlertRow
    | undefined;
  if (!existing) return null;

  const nextQuery = patch.query !== undefined ? patch.query.trim() : existing.query;
  if (!nextQuery) {
    throw new Error('Alert query cannot be empty.');
  }
  const nextScope =
    patch.providerScope !== undefined
      ? normalizeProviderScope(patch.providerScope).join(',')
      : existing.provider_scope;
  const nextInterval =
    patch.intervalHours !== undefined
      ? Math.min(168, Math.max(0.5, Number(patch.intervalHours) || existing.interval_hours))
      : existing.interval_hours;
  const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled;

  runLibraryTransaction((conn) => {
    conn
      .prepare(
        `UPDATE research_alerts
         SET query = ?, provider_scope = ?, interval_hours = ?, enabled = ?
         WHERE id = ?`,
      )
      .run(nextQuery, nextScope, nextInterval, nextEnabled, id);
  });

  if (patch.enabled === true) {
    setAlertsFeatureFlag(true);
  }

  const counts = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN seen = 0 THEN 1 ELSE 0 END) AS unread
       FROM research_alert_hits WHERE alert_id = ?`,
    )
    .get(id) as { total?: number; unread?: number } | undefined;

  return mapAlertRow(
    {
      ...existing,
      query: nextQuery,
      provider_scope: nextScope,
      interval_hours: nextInterval,
      enabled: nextEnabled,
    },
    Number(counts?.unread ?? 0),
    Number(counts?.total ?? 0),
  );
}

export function deleteResearchAlert(id: string): boolean {
  let changes = 0;
  runLibraryTransaction((db) => {
    const res = db.prepare('DELETE FROM research_alerts WHERE id = ?').run(id);
    changes = Number(res.changes ?? 0);
  });
  return changes > 0;
}

export interface CheckAlertResult {
  checked: boolean;
  blockedByAirGap: boolean;
  alertId: string;
  newHits: ResearchAlertHitRecord[];
  totalSeen: number;
  checkedAt?: string;
  error?: string;
}

export async function checkResearchAlertNow(
  alertId: string,
  options?: { fetchImpl?: typeof fetch; signal?: AbortSignal; maxPerProvider?: number },
): Promise<CheckAlertResult> {
  if (isAirGapEnabled()) {
    return {
      checked: false,
      blockedByAirGap: true,
      alertId,
      newHits: [],
      totalSeen: 0,
      error: 'Air-gap mode is active; outbound research alert checks are blocked.',
    };
  }

  const db = getLibraryDb();
  const alert = db.prepare('SELECT * FROM research_alerts WHERE id = ?').get(alertId) as
    | StoredAlertRow
    | undefined;
  if (!alert) {
    throw new Error(`Research alert not found: ${alertId}`);
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const maxPerProvider = Math.min(20, Math.max(1, Math.floor(options?.maxPerProvider ?? 8)));
  const providers = normalizeProviderScope(alert.provider_scope);
  const seenKeysList = safeJsonParse<string[]>(alert.last_seen_keys_json, []);
  const seenKeys = new Set<string>(seenKeysList);

  type ProviderPaper = {
    doi?: string;
    openAlexId?: string;
    title: string;
    publicationYear?: number;
    abstract?: string;
    venue?: string;
    url?: string;
  };
  const collected: ProviderPaper[] = [];
  if (!options?.signal?.aborted) {
    const providerBatches = await Promise.all(
      providers.map(async (provider): Promise<ProviderPaper[]> => {
        if (options?.signal?.aborted) return [];
        if (isAirGapEnabled()) {
          throw new AirGapViolationError(
            'fetch',
            `alert:${provider}`,
            'Air-gap mode activated during alert check.',
          );
        }
        if (provider === 'openalex') {
          return searchOpenAlex(alert.query, maxPerProvider, options?.signal, fetchImpl, true);
        }
        if (provider === 'crossref') {
          return searchCrossref(alert.query, maxPerProvider, options?.signal, fetchImpl, true);
        }
        return [];
      }),
    );
    for (const batch of providerBatches) {
      for (const item of batch) {
        collected.push(item);
      }
    }
  }

  const now = new Date().toISOString();
  const newHits: ResearchAlertHitRecord[] = [];
  const nextSeenList = [...seenKeysList];

  runLibraryTransaction((conn) => {
    const insertHit = conn.prepare(
      `INSERT OR IGNORE INTO research_alert_hits (
        id, alert_id, paper_key, doi, title, year, venue, url, summary,
        seen, imported_to_prisma, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
    );

    for (const paper of collected) {
      const paperKey = computePaperKey({
        doi: paper.doi,
        openAlexId: paper.openAlexId,
        title: paper.title,
        year: paper.publicationYear,
      });
      if (seenKeys.has(paperKey)) continue;
      seenKeys.add(paperKey);
      nextSeenList.unshift(paperKey);

      const hitId = `hit-${crypto.randomUUID()}`;
      const summary = (paper.abstract || `${paper.title}${paper.venue ? ` · ${paper.venue}` : ''}`).slice(0, 600);
      const info = insertHit.run(
        hitId,
        alert.id,
        paperKey,
        paper.doi ?? null,
        paper.title,
        paper.publicationYear ?? null,
        paper.venue ?? null,
        paper.url ?? null,
        summary,
        now,
      );
      if (Number(info.changes ?? 0) > 0) {
        newHits.push({
          id: hitId,
          alertId: alert.id,
          paperKey,
          doi: paper.doi ?? null,
          title: paper.title,
          year: paper.publicationYear ?? null,
          venue: paper.venue ?? null,
          url: paper.url ?? null,
          summary,
          seen: false,
          importedToPrisma: false,
          createdAt: now,
        });
      }
    }

    const cappedSeen = Array.from(new Set(nextSeenList)).slice(0, MAX_SEEN_KEYS);
    conn
      .prepare('UPDATE research_alerts SET last_checked_at = ?, last_seen_keys_json = ? WHERE id = ?')
      .run(now, JSON.stringify(cappedSeen), alert.id);
  });

  return {
    checked: true,
    blockedByAirGap: false,
    alertId: alert.id,
    newHits,
    totalSeen: Math.min(MAX_SEEN_KEYS, seenKeys.size),
    checkedAt: now,
  };
}

export function ackResearchAlertHit(
  hitId: string,
  options?: { seen?: boolean; sendToPrisma?: boolean; councilId?: string },
): {
  hit: ResearchAlertHitRecord | null;
  importedEvidenceId?: string;
  skippedDuplicate?: boolean;
} {
  const db = getLibraryDb();
  const row = db
    .prepare(
      `SELECT h.*, a.council_id AS alert_council_id
       FROM research_alert_hits h
       JOIN research_alerts a ON a.id = h.alert_id
       WHERE h.id = ?`,
    )
    .get(hitId) as (StoredHitRow & { alert_council_id: string | null }) | undefined;
  if (!row) return { hit: null };

  let imported = Boolean(row.imported_to_prisma);
  let importedEvidenceId: string | undefined;
  let skippedDuplicate = false;

  if (options?.sendToPrisma) {
    const targetCouncilId = options.councilId?.trim() || row.alert_council_id || undefined;
    if (!targetCouncilId) {
      throw new Error('A target councilId is required to send this alert hit to PRISMA screening.');
    }
    const enq = enqueueCandidatesToCouncilPrisma(targetCouncilId, [
      {
        paperKey: row.paper_key,
        doi: row.doi,
        title: row.title,
        year: row.year,
        venue: row.venue,
        url: row.url,
        abstract: row.summary,
        identificationSource: 'research_alert',
        queryLabel: 'research-alert',
      },
    ]);
    if (enq.added.length > 0) {
      importedEvidenceId = enq.added[0].evidenceId;
      imported = true;
    } else if (enq.skippedDuplicates > 0) {
      skippedDuplicate = true;
      imported = true;
    }
  }

  const nextSeen = options?.seen === false ? false : true;
  runLibraryTransaction((conn) => {
    conn
      .prepare('UPDATE research_alert_hits SET seen = ?, imported_to_prisma = ? WHERE id = ?')
      .run(nextSeen ? 1 : 0, imported ? 1 : 0, hitId);
  });

  return {
    hit: {
      ...mapHitRow(row),
      seen: nextSeen,
      importedToPrisma: imported,
    },
    importedEvidenceId,
    skippedDuplicate,
  };
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let schedulerRunning = false;

const DEFAULT_DUE_ALERT_CONCURRENCY = 5;

export async function runDueResearchAlertsTick(options?: {
  nowMs?: number;
  fetchImpl?: typeof fetch;
  concurrency?: number;
}): Promise<{ checkedAlerts: number; totalNewHits: number; skippedAirGap: boolean }> {
  if (schedulerRunning) {
    return { checkedAlerts: 0, totalNewHits: 0, skippedAirGap: false };
  }
  if (isAirGapEnabled()) {
    return { checkedAlerts: 0, totalNewHits: 0, skippedAirGap: true };
  }
  if (!getAlertsFeatureFlag()) {
    return { checkedAlerts: 0, totalNewHits: 0, skippedAirGap: false };
  }

  schedulerRunning = true;
  try {
    const db = getLibraryDb();
    const enabledAlerts = db
      .prepare('SELECT * FROM research_alerts WHERE enabled = 1')
      .all() as unknown as StoredAlertRow[];
    const nowMs = options?.nowMs ?? Date.now();
    const dueAlerts = enabledAlerts.filter((alert) => {
      const lastMs = alert.last_checked_at ? Date.parse(alert.last_checked_at) : 0;
      const intervalMs = Math.max(0.5, Number(alert.interval_hours) || 24) * 3_600_000;
      return !(lastMs > 0 && nowMs - lastMs < intervalMs);
    });

    let checkedAlerts = 0;
    let totalNewHits = 0;
    const workerCount = Math.min(
      dueAlerts.length,
      Math.max(1, Math.min(10, Math.floor(options?.concurrency ?? DEFAULT_DUE_ALERT_CONCURRENCY))),
    );
    let nextIdx = 0;

    const runWorker = async () => {
      while (nextIdx < dueAlerts.length) {
        if (isAirGapEnabled()) break;
        const alert = dueAlerts[nextIdx];
        nextIdx += 1;
        try {
          const res = await checkResearchAlertNow(alert.id, { fetchImpl: options?.fetchImpl });
          if (res.checked) {
            checkedAlerts += 1;
            totalNewHits += res.newHits.length;
          }
        } catch {
          // Leave last_checked_at untouched so the next scheduled tick retries cleanly.
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    return { checkedAlerts, totalNewHits, skippedAirGap: false };
  } finally {
    schedulerRunning = false;
  }
}

export function startResearchAlertsScheduler(options?: {
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}): void {
  stopResearchAlertsScheduler();
  const pollMs = Math.max(60_000, Math.floor(options?.pollIntervalMs ?? 15 * 60_000));
  schedulerTimer = setInterval(() => {
    void runDueResearchAlertsTick({ fetchImpl: options?.fetchImpl }).catch(() => {});
  }, pollMs);
  schedulerTimer.unref?.();
}

export function stopResearchAlertsScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
