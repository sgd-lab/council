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
  const payload = [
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
  ].join('|');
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
  return runWritingRecordTransaction(db, () => {
    const latestRow = db
      .prepare(
        `SELECT chain_hash
         FROM writing_record_events
         WHERE session_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(cleanSessionId) as { chain_hash: string } | undefined;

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

    const inserted: WritingRecordEventRecord[] = [];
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

      inserted.push({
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

    return inserted;
  });
}

/**
 * Verifies the local SHA-256 hash chain for all events belonging to `sessionId`.
 */
export function verifyWritingRecordChain(sessionId: string): WritingRecordChainStatus {
  const cleanSessionId = sessionId.trim();
  const db = getProjectsDb();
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

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.prev_hash !== expectedPrev) {
      return {
        valid: false,
        checkedCount: i + 1,
        brokenAtEventId: row.id,
        latestHash,
      };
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
      return {
        valid: false,
        checkedCount: i + 1,
        brokenAtEventId: row.id,
        latestHash,
      };
    }
    expectedPrev = row.chain_hash;
    latestHash = row.chain_hash;
  }

  return {
    valid: true,
    checkedCount: rows.length,
    latestHash,
  };
}

/**
 * Computes full local authorship summary statistics, daily breakdown buckets,
 * models/actions used, estimated storage bytes, and chain integrity.
 */
export function getWritingRecordSummary(sessionId: string): WritingRecordSummary {
  const cleanSessionId = sessionId.trim();
  const db = getProjectsDb();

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

  const wordsByOrigin: WritingOriginWordBreakdown = {
    typed: 0,
    pasted: 0,
    ai_drafted: 0,
    ai_edited: 0,
    imported: 0,
  };

  let totalWordsAdded = 0;
  let totalWordsDeleted = 0;
  let totalDurationMs = 0;
  let sessionCount = 0;
  let prevTimestamp: number | null = null;
  let firstEventAt: number | null = null;
  let lastEventAt: number | null = null;
  let estimatedStorageBytes = 0;

  const dailyMap = new Map<string, DailyActivityBucket>();
  const modelsSet = new Set<string>();
  const aiActionsSet = new Set<string>();

  let expectedPrev = GENESIS_PREV_HASH;
  let chainValid = true;
  let brokenAtEventId: string | undefined;
  let checkedCount = 0;
  let latestHash = '';

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const createdAt = Number(row.created_at) || 0;
    const durationMs = Math.max(0, Number(row.duration_ms) || 0);
    const wordsAdded = Math.max(0, Number(row.words_added) || 0);
    const wordsDeleted = Math.max(0, Number(row.words_deleted) || 0);
    const charsAdded = Math.max(0, Number(row.chars_added) || 0);

    // Inline chain verification so summary requires only a single table scan
    if (chainValid) {
      checkedCount = i + 1;
      const recomputed = computeWritingRecordChainHash({
        prevHash: row.prev_hash,
        sessionId: row.session_id,
        createdAt,
        durationMs,
        origin: row.origin,
        wordsAdded,
        wordsDeleted,
        charsAdded,
        sectionHeading: row.section_heading || '',
        modelId: row.model_id || '',
        promptSummary: row.prompt_summary || '',
        contentSha256: row.content_sha256 || '',
      });
      if (row.prev_hash !== expectedPrev || row.chain_hash !== recomputed) {
        chainValid = false;
        brokenAtEventId = row.id;
      } else {
        expectedPrev = row.chain_hash;
        latestHash = row.chain_hash;
      }
    }

    if (firstEventAt === null || createdAt < firstEventAt) firstEventAt = createdAt;
    if (lastEventAt === null || createdAt > lastEventAt) lastEventAt = createdAt;

    if (prevTimestamp === null || createdAt - prevTimestamp >= SESSION_GAP_MS) {
      sessionCount += 1;
    }
    prevTimestamp = createdAt;

    // Give short typing bursts with 0 recorded duration a small conservative floor (2s)
    // only when actual words were added or deleted so active time never reads 0m on real edits.
    const effectiveDurationMs =
      durationMs > 0 ? durationMs : wordsAdded > 0 || wordsDeleted > 0 ? 2_000 : 0;
    totalDurationMs += effectiveDurationMs;

    totalWordsAdded += wordsAdded;
    totalWordsDeleted += wordsDeleted;
    wordsByOrigin[row.origin] += wordsAdded;

    if (row.model_id && row.model_id.trim()) {
      modelsSet.add(row.model_id.trim());
    }
    if (
      (row.origin === 'ai_drafted' || row.origin === 'ai_edited') &&
      row.prompt_summary &&
      row.prompt_summary.trim()
    ) {
      aiActionsSet.add(row.prompt_summary.trim());
    }

    const dateKey = formatUtcDateKey(createdAt);
    let bucket = dailyMap.get(dateKey);
    if (!bucket) {
      bucket = {
        date: dateKey,
        typed: 0,
        pasted: 0,
        ai_drafted: 0,
        ai_edited: 0,
        imported: 0,
        activeMinutes: 0,
        eventCount: 0,
      };
      dailyMap.set(dateKey, bucket);
    }
    bucket[row.origin] += wordsAdded;
    bucket.activeMinutes += effectiveDurationMs / 60_000;
    bucket.eventCount += 1;

    // Conservative SQLite row + index footprint estimate (bytes)
    estimatedStorageBytes +=
      64 +
      Buffer.byteLength(row.id, 'utf8') +
      Buffer.byteLength(row.session_id, 'utf8') +
      Buffer.byteLength(row.section_heading || '', 'utf8') +
      Buffer.byteLength(row.model_id || '', 'utf8') +
      Buffer.byteLength(row.prompt_summary || '', 'utf8') +
      Buffer.byteLength(row.content_sha256 || '', 'utf8') +
      Buffer.byteLength(row.prev_hash || '', 'utf8') +
      Buffer.byteLength(row.chain_hash || '', 'utf8');
  }

  const dailyBuckets = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((b) => ({
      ...b,
      activeMinutes: Math.round(b.activeMinutes * 10) / 10,
    }));

  const totalActiveMinutes = Math.round((totalDurationMs / 60_000) * 10) / 10;

  return {
    sessionId: cleanSessionId,
    totalEvents: rows.length,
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
    modelsUsed: Array.from(modelsSet).sort((a, b) => a.localeCompare(b)),
    aiActionsUsed: Array.from(aiActionsSet).sort((a, b) => a.localeCompare(b)),
    estimatedStorageBytes,
    chainIntegrity: {
      valid: chainValid,
      checkedCount,
      ...(brokenAtEventId ? { brokenAtEventId } : {}),
      latestHash,
    },
    caveat: WRITING_RECORD_HONESTY_CAVEAT,
  };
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
    clauses.push('(section_heading LIKE ? OR model_id LIKE ? OR prompt_summary LIKE ?)');
    const pattern = `%${search}%`;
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
  const info = db
    .prepare('DELETE FROM writing_record_events WHERE session_id = ?')
    .run(cleanSessionId);
  return Number(info.changes ?? 0);
}
