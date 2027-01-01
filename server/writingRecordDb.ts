import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getProjectsDb } from './projectsDb';
import { listReportRevisions } from './revisionsDb';
import {
  WRITING_RECORD_HONESTY_CAVEAT,
  type DailyActivityBucket,
  type WritingOrigin,
  type WritingOriginWordBreakdown,
  type WritingRecordChainStatus,
  type WritingRecordEventInput,
  type WritingRecordEventRecord,
  type WritingRecordRevisionLink,
  type WritingRecordSummary,
  type WritingRecordTimelineItem,
} from '../src/council/writingRecordTypes';

const SESSION_GAP_MS = 30 * 60 * 1000; // 30 minutes separates distinct writing sessions
const GENESIS_PREV_HASH = 'GENESIS';

// ── Incremental Chain Verification & Summary Cache (Per-DB Connection) ───────

interface IncrementalSummaryAccumulator {
  totalEvents: number;
  sessionCount: number;
  totalDurationMs: number;
  totalWordsAdded: number;
  totalWordsDeleted: number;
  wordsByOrigin: WritingOriginWordBreakdown;
  firstEventAt: number | null;
  lastEventAt: number | null;
  dailyMap: Map<
    string,
    {
      date: string;
      typed: number;
      pasted: number;
      ai_drafted: number;
      ai_edited: number;
      imported: number;
      durationMs: number;
      eventCount: number;
    }
  >;
  modelsSet: Set<string>;
  aiActionsSet: Set<string>;
  estimatedStorageBytes: number;
}

interface SessionChainCheckpoint {
  status: WritingRecordChainStatus;
  lastCreatedAt: number;
  totalChanges: number;
  dataVersion: number;
  summaryAcc?: IncrementalSummaryAccumulator;
  cachedSummary?: WritingRecordSummary;
}

function createEmptySummaryAcc(): IncrementalSummaryAccumulator {
  return {
    totalEvents: 0,
    sessionCount: 0,
    totalDurationMs: 0,
    totalWordsAdded: 0,
    totalWordsDeleted: 0,
    wordsByOrigin: {
      typed: 0,
      pasted: 0,
      ai_drafted: 0,
      ai_edited: 0,
      imported: 0,
    },
    firstEventAt: null,
    lastEventAt: null,
    dailyMap: new Map(),
    modelsSet: new Set(),
    aiActionsSet: new Set(),
    estimatedStorageBytes: 0,
  };
}

function applyEventToSummaryAcc(
  acc: IncrementalSummaryAccumulator,
  ev: WritingRecordEventRecord,
): void {
  const createdAt = Number(ev.createdAt) || 0;
  const durationMs = Math.max(0, Number(ev.durationMs) || 0);
  const wordsAdded = Math.max(0, Number(ev.wordsAdded) || 0);
  const wordsDeleted = Math.max(0, Number(ev.wordsDeleted) || 0);

  if (acc.lastEventAt === null || createdAt - acc.lastEventAt >= SESSION_GAP_MS) {
    acc.sessionCount += 1;
  }
  if (acc.firstEventAt === null || createdAt < acc.firstEventAt) acc.firstEventAt = createdAt;
  if (acc.lastEventAt === null || createdAt > acc.lastEventAt) acc.lastEventAt = createdAt;

  const effectiveDurationMs =
    durationMs > 0 ? durationMs : wordsAdded > 0 || wordsDeleted > 0 ? 2_000 : 0;
  acc.totalDurationMs += effectiveDurationMs;
  acc.totalEvents += 1;
  acc.totalWordsAdded += wordsAdded;
  acc.totalWordsDeleted += wordsDeleted;
  acc.wordsByOrigin[ev.origin] += wordsAdded;

  if (ev.modelId && ev.modelId.trim()) {
    acc.modelsSet.add(ev.modelId.trim());
  }
  if (
    (ev.origin === 'ai_drafted' || ev.origin === 'ai_edited') &&
    ev.promptSummary &&
    ev.promptSummary.trim()
  ) {
    acc.aiActionsSet.add(ev.promptSummary.trim());
  }

  const dateKey = formatUtcDateKey(createdAt);
  let bucket = acc.dailyMap.get(dateKey);
  if (!bucket) {
    bucket = {
      date: dateKey,
      typed: 0,
      pasted: 0,
      ai_drafted: 0,
      ai_edited: 0,
      imported: 0,
      durationMs: 0,
      eventCount: 0,
    };
    acc.dailyMap.set(dateKey, bucket);
  }
  bucket[ev.origin] += wordsAdded;
  bucket.durationMs += effectiveDurationMs;
  bucket.eventCount += 1;

  acc.estimatedStorageBytes +=
    64 +
    Buffer.byteLength(ev.id, 'utf8') +
    Buffer.byteLength(ev.sessionId, 'utf8') +
    Buffer.byteLength(ev.sectionHeading || '', 'utf8') +
    Buffer.byteLength(ev.modelId || '', 'utf8') +
    Buffer.byteLength(ev.promptSummary || '', 'utf8') +
    Buffer.byteLength(ev.contentSha256 || '', 'utf8') +
    Buffer.byteLength(ev.prevHash || '', 'utf8') +
    Buffer.byteLength(ev.chainHash || '', 'utf8');
}

function materializeSummaryFromAcc(
  sessionId: string,
  acc: IncrementalSummaryAccumulator,
  chainIntegrity: WritingRecordChainStatus,
): WritingRecordSummary {
  const dailyBuckets: DailyActivityBucket[] = Array.from(acc.dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((b) => ({
      date: b.date,
      typed: b.typed,
      pasted: b.pasted,
      ai_drafted: b.ai_drafted,
      ai_edited: b.ai_edited,
      imported: b.imported,
      activeMinutes: Math.round((b.durationMs / 60_000) * 10) / 10,
      eventCount: b.eventCount,
    }));

  return {
    sessionId,
    totalEvents: acc.totalEvents,
    sessionCount: acc.sessionCount,
    totalActiveMinutes: Math.round((acc.totalDurationMs / 60_000) * 10) / 10,
    totalWordsAdded: acc.totalWordsAdded,
    totalWordsDeleted: acc.totalWordsDeleted,
    netWords: acc.totalWordsAdded - acc.totalWordsDeleted,
    pctTyped: roundPct(acc.wordsByOrigin.typed, acc.totalWordsAdded),
    pctPasted: roundPct(acc.wordsByOrigin.pasted, acc.totalWordsAdded),
    pctAiDrafted: roundPct(acc.wordsByOrigin.ai_drafted, acc.totalWordsAdded),
    pctAiEdited: roundPct(acc.wordsByOrigin.ai_edited, acc.totalWordsAdded),
    pctImported: roundPct(acc.wordsByOrigin.imported, acc.totalWordsAdded),
    wordsByOrigin: { ...acc.wordsByOrigin },
    firstEventAt: acc.firstEventAt,
    lastEventAt: acc.lastEventAt,
    dailyBuckets,
    modelsUsed: Array.from(acc.modelsSet).sort((a, b) => a.localeCompare(b)),
    aiActionsUsed: Array.from(acc.aiActionsSet).sort((a, b) => a.localeCompare(b)),
    estimatedStorageBytes: acc.estimatedStorageBytes,
    chainIntegrity: { ...chainIntegrity },
    caveat: WRITING_RECORD_HONESTY_CAVEAT,
  };
}

interface DbWritingRecordCacheState {
  lastKnownTotalChanges: number;
  lastKnownDataVersion: number;
  sessions: Map<string, SessionChainCheckpoint>;
}

const dbCacheStateMap = new WeakMap<DatabaseSync, DbWritingRecordCacheState>();

function getDbMutationSignature(db: DatabaseSync): { totalChanges: number; dataVersion: number } {
  const tcRow = db.prepare('SELECT total_changes() AS tc').get() as { tc?: number } | undefined;
  const dvRow = db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined;
  return {
    totalChanges: Number(tcRow?.tc ?? 0),
    dataVersion: Number(dvRow?.data_version ?? 0),
  };
}

function getDbCacheState(db: DatabaseSync): DbWritingRecordCacheState {
  let state = dbCacheStateMap.get(db);
  if (!state) {
    const sig = getDbMutationSignature(db);
    state = {
      lastKnownTotalChanges: sig.totalChanges,
      lastKnownDataVersion: sig.dataVersion,
      sessions: new Map(),
    };
    dbCacheStateMap.set(db, state);
  }
  return state;
}

function cloneWritingRecordSummary(summary: WritingRecordSummary): WritingRecordSummary {
  return {
    ...summary,
    wordsByOrigin: { ...summary.wordsByOrigin },
    dailyBuckets: summary.dailyBuckets.map((b) => ({ ...b })),
    modelsUsed: [...summary.modelsUsed],
    aiActionsUsed: [...summary.aiActionsUsed],
    chainIntegrity: { ...summary.chainIntegrity },
  };
}

function invalidateSessionCache(db: DatabaseSync, sessionId: string): void {
  const state = dbCacheStateMap.get(db);
  if (state) {
    state.sessions.delete(sessionId);
  }
}

export function clearWritingRecordSummaryCache(): void {
  const db = getProjectsDb();
  dbCacheStateMap.delete(db);
}

interface WritingRecordRow {
  id: string;
  session_id: string;
  created_at: number;
  duration_ms: number;
  origin: WritingOrigin;
  words_added: number;
  words_deleted: number;
  chars_added: number;
  section_heading: string;
  model_id: string;
  prompt_summary: string;
  content_sha256: string;
  prev_hash: string;
  chain_hash: string;
}

function runWritingRecordTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const out = fn();
    db.exec('COMMIT;');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if transaction already rolled back
    }
    throw err;
  }
}

export function computeWritingRecordChainHash(input: {
  prevHash: string;
  sessionId: string;
  createdAt: number;
  durationMs: number;
  origin: WritingOrigin;
  wordsAdded: number;
  wordsDeleted: number;
  charsAdded: number;
  sectionHeading: string;
  modelId: string;
  promptSummary: string;
  contentSha256: string;
}): string {
  const payload = JSON.stringify([
    input.prevHash,
    input.sessionId,
    String(input.createdAt),
    String(input.durationMs),
    input.origin,
    String(input.wordsAdded),
    String(input.wordsDeleted),
    String(input.charsAdded),
    input.sectionHeading,
    input.modelId,
    input.promptSummary,
    input.contentSha256,
  ]);
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function mapRowToRecord(row: WritingRecordRow): WritingRecordEventRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    createdAt: Number(row.created_at) || 0,
    durationMs: Number(row.duration_ms) || 0,
    origin: row.origin,
    wordsAdded: Number(row.words_added) || 0,
    wordsDeleted: Number(row.words_deleted) || 0,
    charsAdded: Number(row.chars_added) || 0,
    sectionHeading: row.section_heading || '',
    modelId: row.model_id || '',
    promptSummary: row.prompt_summary || '',
    contentSha256: row.content_sha256 || '',
    prevHash: row.prev_hash || '',
    chainHash: row.chain_hash || '',
  };
}

function formatUtcDateKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function roundPct(part: number, total: number): number {
  if (total <= 0 || part <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

/**
 * Inserts a batch of coalesced 30s/paragraph writing telemetry windows inside a
 * single SQLite transaction, linking each record into a local tamper-evident
 * SHA-256 hash chain for `sessionId`.
 */
export function insertWritingRecordBatch(
  sessionId: string,
  events: ReadonlyArray<WritingRecordEventInput>,
): WritingRecordEventRecord[] {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    throw new Error('sessionId is required to insert writing record events.');
  }
  if (events.length === 0) return [];

  const db = getProjectsDb();
  const state = getDbCacheState(db);
  const sigBefore = getDbMutationSignature(db);
  const hadExternalMutationBefore =
    sigBefore.totalChanges !== state.lastKnownTotalChanges ||
    sigBefore.dataVersion !== state.lastKnownDataVersion;

  const existingCp = !hadExternalMutationBefore ? state.sessions.get(cleanSessionId) : undefined;

  const inserted = runWritingRecordTransaction(db, () => {
    const latestRow = db
      .prepare(
        `SELECT chain_hash, created_at
         FROM writing_record_events
         WHERE session_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(cleanSessionId) as { chain_hash: string; created_at: number } | undefined;

    let prevHash = latestRow?.chain_hash || GENESIS_PREV_HASH;
    const nowBase = Date.now();

    const insertStmt = db.prepare(`
      INSERT INTO writing_record_events (
        id, session_id, created_at, duration_ms, origin,
        words_added, words_deleted, chars_added,
        section_heading, model_id, prompt_summary,
        content_sha256, prev_hash, chain_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const out: WritingRecordEventRecord[] = [];
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      const id =
        ev.id && ev.id.trim().length > 0
          ? ev.id.trim().slice(0, 120)
          : `wr_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      const createdAt =
        typeof ev.createdAt === 'number' && Number.isFinite(ev.createdAt) && ev.createdAt > 0
          ? Math.floor(ev.createdAt)
          : nowBase + i;
      const durationMs = Math.max(0, Math.min(3_600_000, Math.floor(ev.durationMs ?? 0)));
      const wordsAdded = Math.max(0, Math.floor(ev.wordsAdded ?? 0));
      const wordsDeleted = Math.max(0, Math.floor(ev.wordsDeleted ?? 0));
      const charsAdded = Math.max(0, Math.floor(ev.charsAdded ?? ev.pasteCharCount ?? 0));
      const sectionHeading = (ev.sectionHeading ?? '').trim().slice(0, 240);
      const modelId = (ev.modelId ?? '').trim().slice(0, 120);
      const promptSummary = (ev.promptSummary ?? '').trim().slice(0, 300);
      const contentSha256 = (ev.contentSha256 ?? '').trim().slice(0, 128);

      const chainHash = computeWritingRecordChainHash({
        prevHash,
        sessionId: cleanSessionId,
        createdAt,
        durationMs,
        origin: ev.origin,
        wordsAdded,
        wordsDeleted,
        charsAdded,
        sectionHeading,
        modelId,
        promptSummary,
        contentSha256,
      });

      insertStmt.run(
        id,
        cleanSessionId,
        createdAt,
        durationMs,
        ev.origin,
        wordsAdded,
        wordsDeleted,
        charsAdded,
        sectionHeading,
        modelId,
        promptSummary,
        contentSha256,
        prevHash,
        chainHash,
      );

      out.push({
        id,
        sessionId: cleanSessionId,
        createdAt,
        durationMs,
        origin: ev.origin,
        wordsAdded,
        wordsDeleted,
        charsAdded,
        sectionHeading,
        modelId,
        promptSummary,
        contentSha256,
        prevHash,
        chainHash,
      });

      prevHash = chainHash;
    }

    return out;
  });

  // Update incremental chain checkpoint after commit
  const sigAfter = getDbMutationSignature(db);
  if (hadExternalMutationBefore) {
    // Unknown external mutation happened before this insert -> clear all stale checkpoints
    state.sessions.clear();
  } else {
    // Advance known mutation signature for other untouched sessions
    for (const [sid, cp] of state.sessions.entries()) {
      if (sid !== cleanSessionId) {
        cp.totalChanges = sigAfter.totalChanges;
        cp.dataVersion = sigAfter.dataVersion;
      }
    }
  }
  state.lastKnownTotalChanges = sigAfter.totalChanges;
  state.lastKnownDataVersion = sigAfter.dataVersion;

  if (inserted.length > 0) {
    // Verify newly inserted timestamps are strictly non-decreasing (so ORDER BY created_at ASC, rowid ASC matches append order)
    let monotonic = true;
    let prevTs = existingCp ? existingCp.lastCreatedAt : Number.NEGATIVE_INFINITY;
    for (let i = 0; i < inserted.length; i += 1) {
      if (inserted[i].createdAt < prevTs) {
        monotonic = false;
        break;
      }
      prevTs = inserted[i].createdAt;
    }

    const lastInserted = inserted[inserted.length - 1];
    if (
      monotonic &&
      existingCp &&
      existingCp.status.valid &&
      inserted[0].prevHash === (existingCp.status.latestHash || GENESIS_PREV_HASH)
    ) {
      const nextStatus: WritingRecordChainStatus = {
        valid: true,
        checkedCount: existingCp.status.checkedCount + inserted.length,
        latestHash: lastInserted.chainHash,
      };
      const nextAcc = existingCp.summaryAcc;
      if (nextAcc) {
        for (let i = 0; i < inserted.length; i += 1) {
          applyEventToSummaryAcc(nextAcc, inserted[i]);
        }
      }
      state.sessions.set(cleanSessionId, {
        status: nextStatus,
        lastCreatedAt: lastInserted.createdAt,
        totalChanges: sigAfter.totalChanges,
        dataVersion: sigAfter.dataVersion,
        summaryAcc: nextAcc,
        cachedSummary: nextAcc
          ? materializeSummaryFromAcc(cleanSessionId, nextAcc, nextStatus)
          : undefined,
      });
    } else if (monotonic && !existingCp && inserted[0].prevHash === GENESIS_PREV_HASH) {
      // Brand new chain starting cleanly from GENESIS
      const nextStatus: WritingRecordChainStatus = {
        valid: true,
        checkedCount: inserted.length,
        latestHash: lastInserted.chainHash,
      };
      const acc = createEmptySummaryAcc();
      for (let i = 0; i < inserted.length; i += 1) {
        applyEventToSummaryAcc(acc, inserted[i]);
      }
      state.sessions.set(cleanSessionId, {
        status: nextStatus,
        lastCreatedAt: lastInserted.createdAt,
        totalChanges: sigAfter.totalChanges,
        dataVersion: sigAfter.dataVersion,
        summaryAcc: acc,
        cachedSummary: materializeSummaryFromAcc(cleanSessionId, acc, nextStatus),
      });
    } else {
      // Backdated or previously broken/unverified chain -> force full verification on next read
      invalidateSessionCache(db, cleanSessionId);
    }
  }

  return inserted;
}

/**
 * Verifies the local SHA-256 hash chain for all events belonging to `sessionId`.
 * Reuses the per-connection verified checkpoint when no DB mutations occurred since last check;
 * any direct SQLite update/delete or external modification immediately triggers full re-verification.
 */
export function verifyWritingRecordChain(sessionId: string): WritingRecordChainStatus {
  const cleanSessionId = sessionId.trim();
  const db = getProjectsDb();
  const state = getDbCacheState(db);
  const sig = getDbMutationSignature(db);

  const cachedCp = state.sessions.get(cleanSessionId);
  if (
    cachedCp &&
    cachedCp.totalChanges === sig.totalChanges &&
    cachedCp.dataVersion === sig.dataVersion
  ) {
    return { ...cachedCp.status };
  }

  if (
    sig.totalChanges !== state.lastKnownTotalChanges ||
    sig.dataVersion !== state.lastKnownDataVersion
  ) {
    state.sessions.clear();
    state.lastKnownTotalChanges = sig.totalChanges;
    state.lastKnownDataVersion = sig.dataVersion;
  }

  const rows = db
    .prepare(
      `SELECT id, session_id, created_at, duration_ms, origin,
              words_added, words_deleted, chars_added,
              section_heading, model_id, prompt_summary,
              content_sha256, prev_hash, chain_hash
       FROM writing_record_events
       WHERE session_id = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(cleanSessionId) as unknown as WritingRecordRow[];

  let expectedPrev = GENESIS_PREV_HASH;
  let latestHash = '';
  let lastCreatedAt = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.prev_hash !== expectedPrev) {
      const broken: WritingRecordChainStatus = {
        valid: false,
        checkedCount: i + 1,
        brokenAtEventId: row.id,
        latestHash,
      };
      state.sessions.set(cleanSessionId, {
        status: broken,
        lastCreatedAt,
        totalChanges: sig.totalChanges,
        dataVersion: sig.dataVersion,
      });
      return { ...broken };
    }
    const recomputed = computeWritingRecordChainHash({
      prevHash: row.prev_hash,
      sessionId: row.session_id,
      createdAt: Number(row.created_at) || 0,
      durationMs: Number(row.duration_ms) || 0,
      origin: row.origin,
      wordsAdded: Number(row.words_added) || 0,
      wordsDeleted: Number(row.words_deleted) || 0,
      charsAdded: Number(row.chars_added) || 0,
      sectionHeading: row.section_heading || '',
      modelId: row.model_id || '',
      promptSummary: row.prompt_summary || '',
      contentSha256: row.content_sha256 || '',
    });
    if (row.chain_hash !== recomputed) {
      const broken: WritingRecordChainStatus = {
        valid: false,
        checkedCount: i + 1,
        brokenAtEventId: row.id,
        latestHash,
      };
      state.sessions.set(cleanSessionId, {
        status: broken,
        lastCreatedAt,
        totalChanges: sig.totalChanges,
        dataVersion: sig.dataVersion,
      });
      return { ...broken };
    }
    expectedPrev = row.chain_hash;
    latestHash = row.chain_hash;
    lastCreatedAt = Number(row.created_at) || 0;
  }

  const validStatus: WritingRecordChainStatus = {
    valid: true,
    checkedCount: rows.length,
    latestHash,
  };
  state.sessions.set(cleanSessionId, {
    status: validStatus,
    lastCreatedAt,
    totalChanges: sig.totalChanges,
    dataVersion: sig.dataVersion,
  });
  return { ...validStatus };
}

/**
 * Computes full local authorship summary statistics, daily breakdown buckets,
 * models/actions used, estimated storage bytes, and chain integrity via SQL aggregates
 * and the tamper-aware incremental chain verification checkpoint.
 */
export function getWritingRecordSummary(sessionId: string): WritingRecordSummary {
  const cleanSessionId = sessionId.trim();
  const db = getProjectsDb();
  const state = getDbCacheState(db);
  const sig = getDbMutationSignature(db);

  const existingCp = state.sessions.get(cleanSessionId);
  if (
    existingCp &&
    existingCp.cachedSummary &&
    existingCp.totalChanges === sig.totalChanges &&
    existingCp.dataVersion === sig.dataVersion
  ) {
    return cloneWritingRecordSummary(existingCp.cachedSummary);
  }

  // Verify chain integrity (O(1) if checkpoint is current, full SHA-256 scan if tampered/unverified)
  const chainIntegrity = verifyWritingRecordChain(cleanSessionId);

  // 1. Single SQL GROUP BY pass computes daily buckets, origin word totals, overall totals, timestamps, and storage estimate
  const dailyRows = db
    .prepare(
      `SELECT
         strftime('%Y-%m-%d', CAST(created_at / 1000 AS INTEGER), 'unixepoch') AS date_key,
         COALESCE(SUM(CASE WHEN origin = 'typed' THEN MAX(0, words_added) ELSE 0 END), 0) AS typed_words,
         COALESCE(SUM(CASE WHEN origin = 'pasted' THEN MAX(0, words_added) ELSE 0 END), 0) AS pasted_words,
         COALESCE(SUM(CASE WHEN origin = 'ai_drafted' THEN MAX(0, words_added) ELSE 0 END), 0) AS ai_drafted_words,
         COALESCE(SUM(CASE WHEN origin = 'ai_edited' THEN MAX(0, words_added) ELSE 0 END), 0) AS ai_edited_words,
         COALESCE(SUM(CASE WHEN origin = 'imported' THEN MAX(0, words_added) ELSE 0 END), 0) AS imported_words,
         COALESCE(SUM(MAX(0, words_added)), 0) AS total_words_added,
         COALESCE(SUM(MAX(0, words_deleted)), 0) AS total_words_deleted,
         COALESCE(SUM(
           CASE
             WHEN MAX(0, duration_ms) > 0 THEN MAX(0, duration_ms)
             WHEN MAX(0, words_added) > 0 OR MAX(0, words_deleted) > 0 THEN 2000
             ELSE 0
           END
         ), 0) AS duration_ms,
         MIN(created_at) AS min_created_at,
         MAX(created_at) AS max_created_at,
         COALESCE(SUM(
           64 +
           LENGTH(CAST(id AS BLOB)) +
           LENGTH(CAST(session_id AS BLOB)) +
           LENGTH(CAST(COALESCE(section_heading, '') AS BLOB)) +
           LENGTH(CAST(COALESCE(model_id, '') AS BLOB)) +
           LENGTH(CAST(COALESCE(prompt_summary, '') AS BLOB)) +
           LENGTH(CAST(COALESCE(content_sha256, '') AS BLOB)) +
           LENGTH(CAST(COALESCE(prev_hash, '') AS BLOB)) +
           LENGTH(CAST(COALESCE(chain_hash, '') AS BLOB))
         ), 0) AS storage_bytes,
         COUNT(*) AS event_count
       FROM writing_record_events
       WHERE session_id = ?
       GROUP BY date_key
       ORDER BY date_key ASC`,
    )
    .all(cleanSessionId) as Array<{
    date_key: string;
    typed_words: number;
    pasted_words: number;
    ai_drafted_words: number;
    ai_edited_words: number;
    imported_words: number;
    total_words_added: number;
    total_words_deleted: number;
    duration_ms: number;
    min_created_at: number;
    max_created_at: number;
    storage_bytes: number;
    event_count: number;
  }>;

  const wordsByOrigin: WritingOriginWordBreakdown = {
    typed: 0,
    pasted: 0,
    ai_drafted: 0,
    ai_edited: 0,
    imported: 0,
  };

  if (dailyRows.length === 0) {
    const emptySummary: WritingRecordSummary = {
      sessionId: cleanSessionId,
      totalEvents: 0,
      sessionCount: 0,
      totalActiveMinutes: 0,
      totalWordsAdded: 0,
      totalWordsDeleted: 0,
      netWords: 0,
      pctTyped: 0,
      pctPasted: 0,
      pctAiDrafted: 0,
      pctAiEdited: 0,
      pctImported: 0,
      wordsByOrigin,
      firstEventAt: null,
      lastEventAt: null,
      dailyBuckets: [],
      modelsUsed: [],
      aiActionsUsed: [],
      estimatedStorageBytes: 0,
      chainIntegrity,
      caveat: WRITING_RECORD_HONESTY_CAVEAT,
    };
    const cp = state.sessions.get(cleanSessionId);
    if (cp) {
      cp.summaryAcc = createEmptySummaryAcc();
      cp.cachedSummary = cloneWritingRecordSummary(emptySummary);
    }
    return emptySummary;
  }

  const acc = createEmptySummaryAcc();
  const dailyBuckets: DailyActivityBucket[] = dailyRows.map((r) => {
    const typed = Number(r.typed_words) || 0;
    const pasted = Number(r.pasted_words) || 0;
    const ai_drafted = Number(r.ai_drafted_words) || 0;
    const ai_edited = Number(r.ai_edited_words) || 0;
    const imported = Number(r.imported_words) || 0;
    const durationMs = Number(r.duration_ms) || 0;
    const eventCount = Number(r.event_count) || 0;
    const minTs = Number(r.min_created_at) || 0;
    const maxTs = Number(r.max_created_at) || 0;

    wordsByOrigin.typed += typed;
    wordsByOrigin.pasted += pasted;
    wordsByOrigin.ai_drafted += ai_drafted;
    wordsByOrigin.ai_edited += ai_edited;
    wordsByOrigin.imported += imported;

    acc.totalEvents += eventCount;
    acc.totalWordsAdded += Number(r.total_words_added) || 0;
    acc.totalWordsDeleted += Number(r.total_words_deleted) || 0;
    acc.totalDurationMs += durationMs;
    acc.estimatedStorageBytes += Number(r.storage_bytes) || 0;
    if (acc.firstEventAt === null || minTs < acc.firstEventAt) acc.firstEventAt = minTs;
    if (acc.lastEventAt === null || maxTs > acc.lastEventAt) acc.lastEventAt = maxTs;

    acc.dailyMap.set(r.date_key, {
      date: r.date_key,
      typed,
      pasted,
      ai_drafted,
      ai_edited,
      imported,
      durationMs,
      eventCount,
    });

    return {
      date: r.date_key,
      typed,
      pasted,
      ai_drafted,
      ai_edited,
      imported,
      activeMinutes: Math.round((durationMs / 60_000) * 10) / 10,
      eventCount,
    };
  });
  acc.wordsByOrigin = { ...wordsByOrigin };

  // 2. Distinct writing session count (>= 30m gap) via covering index window function
  const sessRow = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN prev_ts IS NULL OR (created_at - prev_ts) >= ? THEN 1 ELSE 0 END), 0) AS session_count
       FROM (
         SELECT created_at, LAG(created_at) OVER (ORDER BY created_at ASC, rowid ASC) AS prev_ts
         FROM writing_record_events
         WHERE session_id = ?
       )`,
    )
    .get(SESSION_GAP_MS, cleanSessionId) as { session_count?: number } | undefined;
  const sessionCount = Number(sessRow?.session_count ?? 0);
  acc.sessionCount = sessionCount;

  // 3. Distinct models & AI actions
  const modelRows = db
    .prepare(
      `SELECT DISTINCT TRIM(model_id) AS model_id
       FROM writing_record_events
       WHERE session_id = ? AND TRIM(model_id) != ''`,
    )
    .all(cleanSessionId) as Array<{ model_id: string }>;
  const modelsUsed = modelRows
    .map((r) => {
      acc.modelsSet.add(r.model_id);
      return r.model_id;
    })
    .sort((a, b) => a.localeCompare(b));

  const actionRows = db
    .prepare(
      `SELECT DISTINCT TRIM(prompt_summary) AS prompt_summary
       FROM writing_record_events
       WHERE session_id = ?
         AND origin IN ('ai_drafted', 'ai_edited')
         AND TRIM(prompt_summary) != ''`,
    )
    .all(cleanSessionId) as Array<{ prompt_summary: string }>;
  const aiActionsUsed = actionRows
    .map((r) => {
      acc.aiActionsSet.add(r.prompt_summary);
      return r.prompt_summary;
    })
    .sort((a, b) => a.localeCompare(b));

  const totalEvents = acc.totalEvents;
  const totalWordsAdded = acc.totalWordsAdded;
  const totalWordsDeleted = acc.totalWordsDeleted;
  const totalActiveMinutes = Math.round((acc.totalDurationMs / 60_000) * 10) / 10;
  const firstEventAt = acc.firstEventAt;
  const lastEventAt = acc.lastEventAt;
  const estimatedStorageBytes = acc.estimatedStorageBytes;

  const summary: WritingRecordSummary = {
    sessionId: cleanSessionId,
    totalEvents,
    sessionCount,
    totalActiveMinutes,
    totalWordsAdded,
    totalWordsDeleted,
    netWords: totalWordsAdded - totalWordsDeleted,
    pctTyped: roundPct(wordsByOrigin.typed, totalWordsAdded),
    pctPasted: roundPct(wordsByOrigin.pasted, totalWordsAdded),
    pctAiDrafted: roundPct(wordsByOrigin.ai_drafted, totalWordsAdded),
    pctAiEdited: roundPct(wordsByOrigin.ai_edited, totalWordsAdded),
    pctImported: roundPct(wordsByOrigin.imported, totalWordsAdded),
    wordsByOrigin,
    firstEventAt,
    lastEventAt,
    dailyBuckets,
    modelsUsed,
    aiActionsUsed,
    estimatedStorageBytes,
    chainIntegrity,
    caveat: WRITING_RECORD_HONESTY_CAVEAT,
  };

  const cp = state.sessions.get(cleanSessionId);
  if (cp) {
    cp.summaryAcc = acc;
    cp.cachedSummary = cloneWritingRecordSummary(summary);
  }
  return summary;
}

function findNearestRevisionLink(
  eventTimestamp: number,
  revisions: ReadonlyArray<{ id: string; revision: number; label: string; createdAt: number }>,
): WritingRecordRevisionLink | null {
  if (revisions.length === 0) return null;
  let best: { id: string; revision: number; label: string; createdAt: number } | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;

  // Prefer the first revision snapshot captured at or shortly after the event
  // (representing the snapshot containing this edit), or otherwise the closest snapshot within 24h.
  for (const rev of revisions) {
    const revTs = Number(rev.createdAt) || 0;
    const diff = Math.abs(revTs - eventTimestamp);
    const isAfterBias = revTs >= eventTimestamp ? diff * 0.75 : diff;
    if (isAfterBias < bestDiff) {
      bestDiff = isAfterBias;
      best = rev;
    }
  }

  if (!best) return null;
  // Link if within 7 days (or if it's the only snapshot available for the manuscript)
  if (Math.abs(best.createdAt - eventTimestamp) > 7 * 24 * 60 * 60 * 1000 && revisions.length > 1) {
    return null;
  }

  return {
    revisionId: best.id,
    revisionNumber: best.revision,
    label: best.label,
    createdAt: best.createdAt,
  };
}

export interface ListWritingRecordTimelineOptions {
  limit?: number;
  offset?: number;
  origin?: 'all' | WritingOrigin;
  order?: 'asc' | 'desc';
  search?: string;
}

export interface ListWritingRecordTimelineResult {
  items: WritingRecordTimelineItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/**
 * Returns a paginated chronological timeline of writing record events for `sessionId`,
 * enriched with nearest revision snapshot links from `server/revisionsDb.ts`.
 */
export function listWritingRecordTimeline(
  sessionId: string,
  options: ListWritingRecordTimelineOptions = {},
): ListWritingRecordTimelineResult {
  const cleanSessionId = sessionId.trim();
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const origin = options.origin ?? 'all';
  const order = options.order === 'asc' ? 'ASC' : 'DESC';
  const search = (options.search ?? '').trim();

  const db = getProjectsDb();
  const clauses: string[] = ['session_id = ?'];
  const params: Array<string | number> = [cleanSessionId];

  if (origin !== 'all') {
    clauses.push('origin = ?');
    params.push(origin);
  }
  if (search) {
    clauses.push("(section_heading LIKE ? ESCAPE '\\' OR model_id LIKE ? ESCAPE '\\' OR prompt_summary LIKE ? ESCAPE '\\')");
    const escapedSearch = search.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const pattern = `%${escapedSearch}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql = clauses.join(' AND ');

  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM writing_record_events WHERE ${whereSql}`)
    .get(...params) as { cnt: number } | undefined;
  const total = Number(countRow?.cnt ?? 0);

  const rows = db
    .prepare(
      `SELECT id, session_id, created_at, duration_ms, origin,
              words_added, words_deleted, chars_added,
              section_heading, model_id, prompt_summary,
              content_sha256, prev_hash, chain_hash
       FROM writing_record_events
       WHERE ${whereSql}
       ORDER BY created_at ${order}, rowid ${order}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as unknown as WritingRecordRow[];

  let revisions: Array<{ id: string; revision: number; label: string; createdAt: number }> = [];
  try {
    revisions = listReportRevisions(cleanSessionId, 100).map((r) => ({
      id: r.id,
      revision: r.revision,
      label: r.label,
      createdAt: Number.isFinite(Date.parse(r.createdAt)) ? Date.parse(r.createdAt) : 0,
    }));
  } catch {
    revisions = [];
  }

  const items: WritingRecordTimelineItem[] = rows.map((row) => {
    const rec = mapRowToRecord(row);
    return {
      ...rec,
      linkedRevision: findNearestRevisionLink(rec.createdAt, revisions),
    };
  });

  return {
    items,
    total,
    limit,
    offset,
    hasMore: offset + items.length < total,
  };
}

/**
 * Deletes all writing record events for a session (useful when deleting a session or resetting test state).
 */
export function deleteWritingRecordForSession(sessionId: string): number {
  const cleanSessionId = sessionId.trim();
  const db = getProjectsDb();
  const state = getDbCacheState(db);
  const sigBefore = getDbMutationSignature(db);
  const hadExternalMutationBefore =
    sigBefore.totalChanges !== state.lastKnownTotalChanges ||
    sigBefore.dataVersion !== state.lastKnownDataVersion;

  const info = db
    .prepare('DELETE FROM writing_record_events WHERE session_id = ?')
    .run(cleanSessionId);

  const sigAfter = getDbMutationSignature(db);
  if (hadExternalMutationBefore) {
    state.sessions.clear();
  } else {
    state.sessions.delete(cleanSessionId);
    for (const cp of state.sessions.values()) {
      cp.totalChanges = sigAfter.totalChanges;
      cp.dataVersion = sigAfter.dataVersion;
    }
  }
  state.lastKnownTotalChanges = sigAfter.totalChanges;
  state.lastKnownDataVersion = sigAfter.dataVersion;

  return Number(info.changes ?? 0);
}
