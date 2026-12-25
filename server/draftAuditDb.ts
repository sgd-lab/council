import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeDraftAuditSummaryCounts,
  MetadataFieldDiffSchema,
  type DraftAuditDetail,
  type DraftAuditItem,
  type DraftAuditRecord,
  type DraftAuditResolutionSource,
  type DraftAuditStatus,
  type DraftAuditUserDecision,
  type DraftAuditVerdict,
  type MetadataFieldDiff,
} from '../src/council/draftAuditTypes';
import { getProjectsDb } from './projectsDb';

function runProjectsTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getProjectsDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

interface DraftAuditRow {
  id: string;
  session_id: string;
  filename: string;
  content_hash: string;
  total_citations: number;
  completed_citations: number;
  status: DraftAuditStatus;
  created_at: number;
  updated_at: number;
}

interface DraftAuditItemRow {
  id: string;
  audit_id: string;
  order_index: number;
  location_label: string;
  draft_sentence: string;
  raw_citation_text: string;
  resolved_doc_id: string | null;
  resolved_title: string | null;
  resolved_url: string | null;
  resolved_doi: string | null;
  resolution_source: string;
  resolution_confidence: number;
  metadata_diffs_json: string;
  verdict: DraftAuditVerdict;
  source_passage: string;
  source_page: number | null;
  mismatch_explanation: string;
  original_source_hint: string | null;
  user_decision: DraftAuditUserDecision;
  user_note: string;
  processed: number;
}

function parseMetadataDiffs(raw: string): MetadataFieldDiff[] {
  if (!raw || raw === '[]') return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: MetadataFieldDiff[] = [];
    for (const entry of parsed) {
      const checked = MetadataFieldDiffSchema.safeParse(entry);
      if (checked.success) out.push(checked.data);
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeResolutionSource(raw: string | null | undefined): DraftAuditResolutionSource {
  if (
    raw === 'library' ||
    raw === 'session_evidence' ||
    raw === 'crossref' ||
    raw === 'openalex' ||
    raw === 'unresolved'
  ) {
    return raw;
  }
  return 'unresolved';
}

function mapAuditRow(row: DraftAuditRow): DraftAuditRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    filename: row.filename,
    contentHash: row.content_hash,
    totalCitations: Number(row.total_citations) || 0,
    completedCitations: Number(row.completed_citations) || 0,
    status: row.status,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapItemRow(row: DraftAuditItemRow): DraftAuditItem {
  return {
    id: row.id,
    auditId: row.audit_id,
    orderIndex: Number(row.order_index) || 0,
    locationLabel: row.location_label,
    draftSentence: row.draft_sentence,
    rawCitationText: row.raw_citation_text,
    resolvedDocId: row.resolved_doc_id ?? null,
    resolvedTitle: row.resolved_title ?? null,
    resolvedUrl: row.resolved_url ?? null,
    resolvedDoi: row.resolved_doi ?? null,
    resolutionSource: normalizeResolutionSource(row.resolution_source),
    resolutionConfidence: Number(row.resolution_confidence) || 0,
    metadataDiffs: parseMetadataDiffs(row.metadata_diffs_json),
    verdict: row.verdict,
    sourcePassage: row.source_passage ?? '',
    sourcePage: typeof row.source_page === 'number' && row.source_page > 0 ? row.source_page : null,
    mismatchExplanation: row.mismatch_explanation ?? '',
    originalSourceHint: row.original_source_hint ?? null,
    userDecision: row.user_decision,
    userNote: row.user_note ?? '',
    processed: Boolean(row.processed),
  };
}

export interface CreateDraftAuditInput {
  id?: string;
  sessionId: string;
  filename: string;
  contentHash: string;
  totalCitations: number;
  status?: DraftAuditStatus;
  nowMs?: number;
}

export function createDraftAudit(input: CreateDraftAuditInput): DraftAuditRecord {
  const db = getProjectsDb();
  const id = input.id?.trim() || `audit-${crypto.randomUUID().slice(0, 12)}`;
  const now = input.nowMs ?? Date.now();
  const status: DraftAuditStatus = input.status ?? 'pending';

  db.prepare(
    `INSERT INTO draft_audits (
      id, session_id, filename, content_hash,
      total_citations, completed_citations, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  ).run(
    id,
    input.sessionId,
    input.filename,
    input.contentHash,
    Math.max(0, Math.floor(input.totalCitations)),
    status,
    now,
    now,
  );

  return {
    id,
    sessionId: input.sessionId,
    filename: input.filename,
    contentHash: input.contentHash,
    totalCitations: Math.max(0, Math.floor(input.totalCitations)),
    completedCitations: 0,
    status,
    createdAt: now,
    updatedAt: now,
  };
}

export function getDraftAuditById(auditId: string): DraftAuditRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, filename, content_hash, total_citations,
              completed_citations, status, created_at, updated_at
       FROM draft_audits
       WHERE id = ?`,
    )
    .get(auditId) as DraftAuditRow | undefined;
  return row ? mapAuditRow(row) : null;
}

export function listDraftAuditsBySession(sessionId: string, limit = 30): DraftAuditRecord[] {
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, session_id, filename, content_hash, total_citations,
              completed_citations, status, created_at, updated_at
       FROM draft_audits
       WHERE session_id = ?
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .all(sessionId, Math.max(1, Math.min(200, limit))) as unknown as DraftAuditRow[];
  return rows.map(mapAuditRow);
}

export function updateDraftAuditProgress(
  auditId: string,
  patch: {
    status?: DraftAuditStatus;
    completedCitations?: number;
    totalCitations?: number;
    nowMs?: number;
  },
): DraftAuditRecord | null {
  const db = getProjectsDb();
  const existing = getDraftAuditById(auditId);
  if (!existing) return null;

  const status = patch.status ?? existing.status;
  const completedCitations =
    patch.completedCitations !== undefined
      ? Math.max(0, Math.floor(patch.completedCitations))
      : existing.completedCitations;
  const totalCitations =
    patch.totalCitations !== undefined
      ? Math.max(0, Math.floor(patch.totalCitations))
      : existing.totalCitations;
  const updatedAt = patch.nowMs ?? Date.now();

  db.prepare(
    `UPDATE draft_audits
     SET status = ?, completed_citations = ?, total_citations = ?, updated_at = ?
     WHERE id = ?`,
  ).run(status, completedCitations, totalCitations, updatedAt, auditId);

  return {
    ...existing,
    status,
    completedCitations,
    totalCitations,
    updatedAt,
  };
}

export interface InsertDraftAuditItemInput {
  id?: string;
  orderIndex: number;
  locationLabel: string;
  draftSentence: string;
  rawCitationText: string;
  resolvedDocId?: string | null;
  resolvedTitle?: string | null;
  resolvedUrl?: string | null;
  resolvedDoi?: string | null;
  resolutionSource?: DraftAuditResolutionSource;
  resolutionConfidence?: number;
  metadataDiffs?: MetadataFieldDiff[];
  verdict?: DraftAuditVerdict;
  sourcePassage?: string;
  sourcePage?: number | null;
  mismatchExplanation?: string;
  originalSourceHint?: string | null;
  userDecision?: DraftAuditUserDecision;
  userNote?: string;
  processed?: boolean;
}

export function insertDraftAuditItems(
  auditId: string,
  items: ReadonlyArray<InsertDraftAuditItemInput>,
): DraftAuditItem[] {
  if (items.length === 0) return [];
  const created: DraftAuditItem[] = [];

  runProjectsTransaction((db: DatabaseSync) => {
    const stmt = db.prepare(
      `INSERT INTO draft_audit_items (
        id, audit_id, order_index, location_label, draft_sentence, raw_citation_text,
        resolved_doc_id, resolved_title, resolved_url, resolved_doi, resolution_source,
        resolution_confidence, metadata_diffs_json, verdict, source_passage, source_page,
        mismatch_explanation, original_source_hint, user_decision, user_note, processed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const item of items) {
      const id = item.id?.trim() || `aitem-${crypto.randomUUID().slice(0, 12)}`;
      const resolvedDocId = item.resolvedDocId ?? null;
      const resolvedTitle = item.resolvedTitle ?? null;
      const resolvedUrl = item.resolvedUrl ?? null;
      const resolvedDoi = item.resolvedDoi ?? null;
      const resolutionSource = item.resolutionSource ?? 'unresolved';
      const resolutionConfidence = item.resolutionConfidence ?? 0;
      const metadataDiffs = item.metadataDiffs ?? [];
      const verdict: DraftAuditVerdict = item.verdict ?? 'source_unavailable';
      const sourcePassage = item.sourcePassage ?? '';
      const sourcePage = item.sourcePage ?? null;
      const mismatchExplanation = item.mismatchExplanation ?? '';
      const originalSourceHint = item.originalSourceHint ?? null;
      const userDecision: DraftAuditUserDecision = item.userDecision ?? 'pending';
      const userNote = item.userNote ?? '';
      const processed = Boolean(item.processed);

      stmt.run(
        id,
        auditId,
        item.orderIndex,
        item.locationLabel,
        item.draftSentence,
        item.rawCitationText,
        resolvedDocId,
        resolvedTitle,
        resolvedUrl,
        resolvedDoi,
        resolutionSource,
        resolutionConfidence,
        JSON.stringify(metadataDiffs),
        verdict,
        sourcePassage,
        sourcePage,
        mismatchExplanation,
        originalSourceHint,
        userDecision,
        userNote,
        processed ? 1 : 0,
      );

      created.push({
        id,
        auditId,
        orderIndex: item.orderIndex,
        locationLabel: item.locationLabel,
        draftSentence: item.draftSentence,
        rawCitationText: item.rawCitationText,
        resolvedDocId,
        resolvedTitle,
        resolvedUrl,
        resolvedDoi,
        resolutionSource,
        resolutionConfidence,
        metadataDiffs,
        verdict,
        sourcePassage,
        sourcePage,
        mismatchExplanation,
        originalSourceHint,
        userDecision,
        userNote,
        processed,
      });
    }
  });

  return created;
}

export function listDraftAuditItems(
  auditId: string,
  options?: { verdict?: DraftAuditVerdict; onlyUnprocessed?: boolean },
): DraftAuditItem[] {
  const db = getProjectsDb();
  const clauses = ['audit_id = ?'];
  const params: Array<string | number> = [auditId];

  if (options?.verdict) {
    clauses.push('verdict = ?');
    params.push(options.verdict);
  }
  if (options?.onlyUnprocessed) {
    clauses.push('processed = 0');
  }

  const rows = db
    .prepare(
      `SELECT id, audit_id, order_index, location_label, draft_sentence, raw_citation_text,
              resolved_doc_id, resolved_title, resolved_url, resolved_doi, resolution_source,
              resolution_confidence, metadata_diffs_json, verdict, source_passage, source_page,
              mismatch_explanation, original_source_hint, user_decision, user_note, processed
       FROM draft_audit_items
       WHERE ${clauses.join(' AND ')}
       ORDER BY order_index ASC`,
    )
    .all(...params) as unknown as DraftAuditItemRow[];

  return rows.map(mapItemRow);
}

export function getDraftAuditItemById(itemId: string): DraftAuditItem | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, audit_id, order_index, location_label, draft_sentence, raw_citation_text,
              resolved_doc_id, resolved_title, resolved_url, resolved_doi, resolution_source,
              resolution_confidence, metadata_diffs_json, verdict, source_passage, source_page,
              mismatch_explanation, original_source_hint, user_decision, user_note, processed
       FROM draft_audit_items
       WHERE id = ?`,
    )
    .get(itemId) as DraftAuditItemRow | undefined;
  return row ? mapItemRow(row) : null;
}

export interface DraftAuditItemResultPatch {
  id: string;
  resolvedDocId: string | null;
  resolvedTitle?: string | null;
  resolvedUrl?: string | null;
  resolvedDoi?: string | null;
  resolutionSource: DraftAuditResolutionSource;
  resolutionConfidence: number;
  metadataDiffs: MetadataFieldDiff[];
  verdict: DraftAuditVerdict;
  sourcePassage: string;
  sourcePage: number | null;
  mismatchExplanation: string;
  originalSourceHint: string | null;
  processed: boolean;
}

/**
 * Atomically persists a checkpoint batch of evaluated citation items and updates
 * `draft_audits.completed_citations` + `status` in a single SQLite transaction.
 */
export function checkpointDraftAuditItems(
  auditId: string,
  updates: ReadonlyArray<DraftAuditItemResultPatch>,
  auditStatus?: DraftAuditStatus,
  nowMs?: number,
): DraftAuditRecord | null {
  const updatedAt = nowMs ?? Date.now();
  return runProjectsTransaction((db: DatabaseSync) => {
    const stmt = db.prepare(
      `UPDATE draft_audit_items
       SET resolved_doc_id = ?,
           resolved_title = ?,
           resolved_url = ?,
           resolved_doi = ?,
           resolution_source = ?,
           resolution_confidence = ?,
           metadata_diffs_json = ?,
           verdict = ?,
           source_passage = ?,
           source_page = ?,
           mismatch_explanation = ?,
           original_source_hint = ?,
           processed = ?
       WHERE id = ? AND audit_id = ?`,
    );

    for (const u of updates) {
      stmt.run(
        u.resolvedDocId,
        u.resolvedTitle ?? null,
        u.resolvedUrl ?? null,
        u.resolvedDoi ?? null,
        u.resolutionSource,
        u.resolutionConfidence,
        JSON.stringify(u.metadataDiffs),
        u.verdict,
        u.sourcePassage,
        u.sourcePage,
        u.mismatchExplanation,
        u.originalSourceHint,
        u.processed ? 1 : 0,
        u.id,
        auditId,
      );
    }

    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN processed = 1 THEN 1 ELSE 0 END) AS done
         FROM draft_audit_items
         WHERE audit_id = ?`,
      )
      .get(auditId) as { total: number; done: number | null } | undefined;

    const existing = db
      .prepare(
        `SELECT id, session_id, filename, content_hash, total_citations,
                completed_citations, status, created_at, updated_at
         FROM draft_audits
         WHERE id = ?`,
      )
      .get(auditId) as DraftAuditRow | undefined;
    if (!existing) return null;

    const totalCitations = Number(countRow?.total ?? existing.total_citations) || 0;
    const completedCitations = Number(countRow?.done ?? 0) || 0;
    const nextStatus = auditStatus ?? existing.status;

    db.prepare(
      `UPDATE draft_audits
       SET total_citations = ?, completed_citations = ?, status = ?, updated_at = ?
       WHERE id = ?`,
    ).run(totalCitations, completedCitations, nextStatus, updatedAt, auditId);

    return {
      ...mapAuditRow(existing),
      totalCitations,
      completedCitations,
      status: nextStatus,
      updatedAt,
    };
  });
}

export function updateDraftAuditItemDecision(
  itemId: string,
  patch: { userDecision?: DraftAuditUserDecision; userNote?: string },
): DraftAuditItem | null {
  const db = getProjectsDb();
  const existing = getDraftAuditItemById(itemId);
  if (!existing) return null;

  const userDecision = patch.userDecision ?? existing.userDecision;
  const userNote = patch.userNote !== undefined ? patch.userNote : existing.userNote;

  db.prepare(
    `UPDATE draft_audit_items
     SET user_decision = ?, user_note = ?
     WHERE id = ?`,
  ).run(userDecision, userNote, itemId);

  db.prepare(`UPDATE draft_audits SET updated_at = ? WHERE id = ?`).run(
    Date.now(),
    existing.auditId,
  );

  return {
    ...existing,
    userDecision,
    userNote,
  };
}

export function deleteDraftAudit(auditId: string): boolean {
  const db = getProjectsDb();
  const res = db.prepare(`DELETE FROM draft_audits WHERE id = ?`).run(auditId);
  return Number(res.changes ?? 0) > 0;
}

export function getDraftAuditDetail(auditId: string): DraftAuditDetail | null {
  const audit = getDraftAuditById(auditId);
  if (!audit) return null;
  const items = listDraftAuditItems(auditId);
  const summary = computeDraftAuditSummaryCounts(items, audit);
  return { audit, items, summary };
}
