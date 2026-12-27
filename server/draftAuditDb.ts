import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeDraftAuditSourceSummary,
  computeDraftAuditSummaryCounts,
  DraftAuditExistenceVerdictSchema,
  DraftAuditSourceMatchMethodSchema,
  DraftAuditSourceStatusSchema,
  MetadataFieldDiffSchema,
  type DraftAuditDetail,
  type DraftAuditExistenceVerdict,
  type DraftAuditItem,
  type DraftAuditPreflightStatus,
  type DraftAuditRecord,
  type DraftAuditResolutionSource,
  type DraftAuditSourceMatchMethod,
  type DraftAuditSourceRecord,
  type DraftAuditSourceStatus,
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
  preflight_status?: string | null;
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

function normalizePreflightStatus(raw: string | null | undefined): DraftAuditPreflightStatus {
  if (raw === 'idle' || raw === 'running' || raw === 'completed' || raw === 'paused') {
    return raw;
  }
  return 'idle';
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
    preflightStatus: normalizePreflightStatus(row.preflight_status),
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
  preflightStatus?: DraftAuditPreflightStatus;
  nowMs?: number;
}

export function createDraftAudit(input: CreateDraftAuditInput): DraftAuditRecord {
  const db = getProjectsDb();
  const id = input.id?.trim() || `audit-${crypto.randomUUID().slice(0, 12)}`;
  const now = input.nowMs ?? Date.now();
  const status: DraftAuditStatus = input.status ?? 'pending';
  const preflightStatus: DraftAuditPreflightStatus = input.preflightStatus ?? 'idle';

  db.prepare(
    `INSERT INTO draft_audits (
      id, session_id, filename, content_hash,
      total_citations, completed_citations, status, preflight_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    id,
    input.sessionId,
    input.filename,
    input.contentHash,
    Math.max(0, Math.floor(input.totalCitations)),
    status,
    preflightStatus,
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
    preflightStatus,
    createdAt: now,
    updatedAt: now,
  };
}

export function updateDraftAuditPreflightStatus(
  auditId: string,
  preflightStatus: DraftAuditPreflightStatus,
): void {
  const db = getProjectsDb();
  db.prepare(
    `UPDATE draft_audits
     SET preflight_status = ?, updated_at = ?
     WHERE id = ?`,
  ).run(preflightStatus, Date.now(), auditId);
}

export function getDraftAuditById(auditId: string): DraftAuditRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, filename, content_hash, total_citations,
              completed_citations, status, preflight_status, created_at, updated_at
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
              completed_citations, status, preflight_status, created_at, updated_at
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

// ── Draft Audit Sources (Preflight Table) ────────────────────────────────────

interface DraftAuditSourceRow {
  id: string;
  audit_id: string;
  ref_index: number;
  ref_key: string;
  raw_reference: string;
  parsed_title: string | null;
  parsed_authors_json: string;
  parsed_year: number | null;
  parsed_doi: string | null;
  parsed_pmid: string | null;
  parsed_arxiv_id: string | null;
  status: string;
  existence_verdict: string;
  existence_reason: string;
  library_doc_id: string | null;
  matched_via: string | null;
  oa_source: string | null;
  oa_pdf_url: string | null;
  canonical_title: string | null;
  canonical_authors_json: string;
  canonical_year: number | null;
  canonical_venue: string | null;
  canonical_doi: string | null;
  citation_count_in_draft: number;
  updated_at: string;
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function mapSourceRow(row: DraftAuditSourceRow): DraftAuditSourceRecord {
  const parsedStatus = DraftAuditSourceStatusSchema.safeParse(row.status);
  const parsedVerdict = DraftAuditExistenceVerdictSchema.safeParse(row.existence_verdict);
  const parsedMatch = row.matched_via
    ? DraftAuditSourceMatchMethodSchema.safeParse(row.matched_via)
    : null;

  return {
    id: row.id,
    auditId: row.audit_id,
    refIndex: Number(row.ref_index) || 0,
    refKey: row.ref_key,
    rawReference: row.raw_reference,
    parsedTitle: row.parsed_title ?? null,
    parsedAuthors: parseJsonStringArray(row.parsed_authors_json),
    parsedYear: row.parsed_year !== null && row.parsed_year !== undefined ? Number(row.parsed_year) : null,
    parsedDoi: row.parsed_doi ?? null,
    parsedPmid: row.parsed_pmid ?? null,
    parsedArxivId: row.parsed_arxiv_id ?? null,
    status: parsedStatus.success ? parsedStatus.data : 'pending',
    existenceVerdict: parsedVerdict.success ? parsedVerdict.data : 'pending',
    existenceReason: row.existence_reason || '',
    libraryDocId: row.library_doc_id ?? null,
    matchedVia: parsedMatch?.success ? parsedMatch.data : null,
    oaSource: row.oa_source ?? null,
    oaPdfUrl: row.oa_pdf_url ?? null,
    canonicalTitle: row.canonical_title ?? null,
    canonicalAuthors: parseJsonStringArray(row.canonical_authors_json),
    canonicalYear:
      row.canonical_year !== null && row.canonical_year !== undefined
        ? Number(row.canonical_year)
        : null,
    canonicalVenue: row.canonical_venue ?? null,
    canonicalDoi: row.canonical_doi ?? null,
    citationCountInDraft: Number(row.citation_count_in_draft) || 0,
    updatedAt: row.updated_at,
  };
}

export interface UpsertDraftAuditSourceInput {
  id?: string;
  refIndex: number;
  refKey: string;
  rawReference: string;
  parsedTitle?: string | null;
  parsedAuthors?: string[];
  parsedYear?: number | null;
  parsedDoi?: string | null;
  parsedPmid?: string | null;
  parsedArxivId?: string | null;
  status?: DraftAuditSourceStatus;
  existenceVerdict?: DraftAuditExistenceVerdict;
  existenceReason?: string;
  libraryDocId?: string | null;
  matchedVia?: DraftAuditSourceMatchMethod | null;
  oaSource?: string | null;
  oaPdfUrl?: string | null;
  canonicalTitle?: string | null;
  canonicalAuthors?: string[];
  canonicalYear?: number | null;
  canonicalVenue?: string | null;
  canonicalDoi?: string | null;
  citationCountInDraft?: number;
}

export function upsertDraftAuditSources(
  auditId: string,
  sources: ReadonlyArray<UpsertDraftAuditSourceInput>,
): DraftAuditSourceRecord[] {
  if (sources.length === 0) return [];
  const nowIso = new Date().toISOString();

  return runProjectsTransaction((db) => {
    const existingRows = db
      .prepare(`SELECT id, ref_key FROM draft_audit_sources WHERE audit_id = ?`)
      .all(auditId) as Array<{ id: string; ref_key: string }>;
    const idByRefKey = new Map(existingRows.map((r) => [r.ref_key, r.id]));

    const stmt = db.prepare(`
      INSERT INTO draft_audit_sources (
        id, audit_id, ref_index, ref_key, raw_reference,
        parsed_title, parsed_authors_json, parsed_year, parsed_doi, parsed_pmid, parsed_arxiv_id,
        status, existence_verdict, existence_reason,
        library_doc_id, matched_via, oa_source, oa_pdf_url,
        canonical_title, canonical_authors_json, canonical_year, canonical_venue, canonical_doi,
        citation_count_in_draft, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        ref_index = excluded.ref_index,
        raw_reference = excluded.raw_reference,
        parsed_title = excluded.parsed_title,
        parsed_authors_json = excluded.parsed_authors_json,
        parsed_year = excluded.parsed_year,
        parsed_doi = excluded.parsed_doi,
        parsed_pmid = excluded.parsed_pmid,
        parsed_arxiv_id = excluded.parsed_arxiv_id,
        status = excluded.status,
        existence_verdict = excluded.existence_verdict,
        existence_reason = excluded.existence_reason,
        library_doc_id = excluded.library_doc_id,
        matched_via = excluded.matched_via,
        oa_source = excluded.oa_source,
        oa_pdf_url = excluded.oa_pdf_url,
        canonical_title = excluded.canonical_title,
        canonical_authors_json = excluded.canonical_authors_json,
        canonical_year = excluded.canonical_year,
        canonical_venue = excluded.canonical_venue,
        canonical_doi = excluded.canonical_doi,
        citation_count_in_draft = excluded.citation_count_in_draft,
        updated_at = excluded.updated_at
    `);

    const saved: DraftAuditSourceRecord[] = [];
    for (const s of sources) {
      const id =
        s.id ||
        idByRefKey.get(s.refKey) ||
        `dasrc-${crypto.randomBytes(6).toString('hex')}`;
      const status: DraftAuditSourceStatus = s.status ?? 'pending';
      const existenceVerdict: DraftAuditExistenceVerdict = s.existenceVerdict ?? 'pending';
      const parsedAuthors = s.parsedAuthors ?? [];
      const canonicalAuthors = s.canonicalAuthors ?? [];

      stmt.run(
        id,
        auditId,
        s.refIndex,
        s.refKey,
        s.rawReference,
        s.parsedTitle ?? null,
        JSON.stringify(parsedAuthors),
        s.parsedYear ?? null,
        s.parsedDoi ?? null,
        s.parsedPmid ?? null,
        s.parsedArxivId ?? null,
        status,
        existenceVerdict,
        s.existenceReason ?? '',
        s.libraryDocId ?? null,
        s.matchedVia ?? null,
        s.oaSource ?? null,
        s.oaPdfUrl ?? null,
        s.canonicalTitle ?? null,
        JSON.stringify(canonicalAuthors),
        s.canonicalYear ?? null,
        s.canonicalVenue ?? null,
        s.canonicalDoi ?? null,
        s.citationCountInDraft ?? 0,
        nowIso,
      );

      saved.push({
        id,
        auditId,
        refIndex: s.refIndex,
        refKey: s.refKey,
        rawReference: s.rawReference,
        parsedTitle: s.parsedTitle ?? null,
        parsedAuthors,
        parsedYear: s.parsedYear ?? null,
        parsedDoi: s.parsedDoi ?? null,
        parsedPmid: s.parsedPmid ?? null,
        parsedArxivId: s.parsedArxivId ?? null,
        status,
        existenceVerdict,
        existenceReason: s.existenceReason ?? '',
        libraryDocId: s.libraryDocId ?? null,
        matchedVia: s.matchedVia ?? null,
        oaSource: s.oaSource ?? null,
        oaPdfUrl: s.oaPdfUrl ?? null,
        canonicalTitle: s.canonicalTitle ?? null,
        canonicalAuthors,
        canonicalYear: s.canonicalYear ?? null,
        canonicalVenue: s.canonicalVenue ?? null,
        canonicalDoi: s.canonicalDoi ?? null,
        citationCountInDraft: s.citationCountInDraft ?? 0,
        updatedAt: nowIso,
      });
    }
    return saved;
  });
}

export function listDraftAuditSources(
  auditId: string,
  options?: { status?: DraftAuditSourceStatus | 'all' },
): DraftAuditSourceRecord[] {
  const db = getProjectsDb();
  const statusFilter = options?.status && options.status !== 'all' ? options.status : null;
  const rows = statusFilter
    ? (db
        .prepare(
          `SELECT * FROM draft_audit_sources
           WHERE audit_id = ? AND status = ?
           ORDER BY ref_index ASC, citation_count_in_draft DESC, id ASC`,
        )
        .all(auditId, statusFilter) as unknown as DraftAuditSourceRow[])
    : (db
        .prepare(
          `SELECT * FROM draft_audit_sources
           WHERE audit_id = ?
           ORDER BY ref_index ASC, citation_count_in_draft DESC, id ASC`,
        )
        .all(auditId) as unknown as DraftAuditSourceRow[]);
  return rows.map(mapSourceRow);
}

export function getDraftAuditSourceById(sourceId: string): DraftAuditSourceRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare(`SELECT * FROM draft_audit_sources WHERE id = ?`)
    .get(sourceId) as unknown as DraftAuditSourceRow | undefined;
  return row ? mapSourceRow(row) : null;
}

export interface UpdateDraftAuditSourcePatch {
  status?: DraftAuditSourceStatus;
  existenceVerdict?: DraftAuditExistenceVerdict;
  existenceReason?: string;
  libraryDocId?: string | null;
  matchedVia?: DraftAuditSourceMatchMethod | null;
  oaSource?: string | null;
  oaPdfUrl?: string | null;
  canonicalTitle?: string | null;
  canonicalAuthors?: string[];
  canonicalYear?: number | null;
  canonicalVenue?: string | null;
  canonicalDoi?: string | null;
  citationCountInDraft?: number;
}

export function updateDraftAuditSource(
  sourceId: string,
  patch: UpdateDraftAuditSourcePatch,
): DraftAuditSourceRecord | null {
  const db = getProjectsDb();
  const existing = getDraftAuditSourceById(sourceId);
  if (!existing) return null;

  const updatedAt = new Date().toISOString();
  const next: DraftAuditSourceRecord = {
    ...existing,
    status: patch.status ?? existing.status,
    existenceVerdict: patch.existenceVerdict ?? existing.existenceVerdict,
    existenceReason:
      patch.existenceReason !== undefined ? patch.existenceReason : existing.existenceReason,
    libraryDocId:
      patch.libraryDocId !== undefined ? patch.libraryDocId : existing.libraryDocId,
    matchedVia: patch.matchedVia !== undefined ? patch.matchedVia : existing.matchedVia,
    oaSource: patch.oaSource !== undefined ? patch.oaSource : existing.oaSource,
    oaPdfUrl: patch.oaPdfUrl !== undefined ? patch.oaPdfUrl : existing.oaPdfUrl,
    canonicalTitle:
      patch.canonicalTitle !== undefined ? patch.canonicalTitle : existing.canonicalTitle,
    canonicalAuthors:
      patch.canonicalAuthors !== undefined ? patch.canonicalAuthors : existing.canonicalAuthors,
    canonicalYear:
      patch.canonicalYear !== undefined ? patch.canonicalYear : existing.canonicalYear,
    canonicalVenue:
      patch.canonicalVenue !== undefined ? patch.canonicalVenue : existing.canonicalVenue,
    canonicalDoi:
      patch.canonicalDoi !== undefined ? patch.canonicalDoi : existing.canonicalDoi,
    citationCountInDraft:
      patch.citationCountInDraft !== undefined
        ? patch.citationCountInDraft
        : existing.citationCountInDraft,
    updatedAt,
  };

  db.prepare(
    `UPDATE draft_audit_sources
     SET status = ?,
         existence_verdict = ?,
         existence_reason = ?,
         library_doc_id = ?,
         matched_via = ?,
         oa_source = ?,
         oa_pdf_url = ?,
         canonical_title = ?,
         canonical_authors_json = ?,
         canonical_year = ?,
         canonical_venue = ?,
         canonical_doi = ?,
         citation_count_in_draft = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    next.status,
    next.existenceVerdict,
    next.existenceReason,
    next.libraryDocId,
    next.matchedVia,
    next.oaSource,
    next.oaPdfUrl,
    next.canonicalTitle,
    JSON.stringify(next.canonicalAuthors),
    next.canonicalYear,
    next.canonicalVenue,
    next.canonicalDoi,
    next.citationCountInDraft,
    next.updatedAt,
    sourceId,
  );

  db.prepare(`UPDATE draft_audits SET updated_at = ? WHERE id = ?`).run(
    Date.now(),
    existing.auditId,
  );

  return next;
}

/**
 * When a user drops/matches a PDF for a previously missing source after a claim
 * audit has already started or completed, reset any affected items that were
 * `source_unavailable` or only checked against external abstracts (`resolved_doc_id IS NULL`)
 * back to `processed = 0` so resuming the audit immediately re-verifies them
 * against the full-text Library document.
 */
export function requeueAuditItemsForMatchedSource(
  auditId: string,
  source: Pick<
    DraftAuditSourceRecord,
    | 'refIndex'
    | 'refKey'
    | 'parsedDoi'
    | 'canonicalDoi'
    | 'parsedTitle'
    | 'canonicalTitle'
    | 'parsedAuthors'
    | 'canonicalAuthors'
    | 'parsedYear'
    | 'canonicalYear'
  >,
): number {
  const items = listDraftAuditItems(auditId);
  if (items.length === 0) return 0;

  const targetDois = new Set(
    [source.parsedDoi, source.canonicalDoi]
      .map((d) => (d ? d.trim().toLowerCase() : ''))
      .filter(Boolean),
  );
  const targetTitles = [source.canonicalTitle, source.parsedTitle]
    .map((t) =>
      (t ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((t) => t.length >= 10);
  const targetSurnames = new Set<string>();
  for (const author of [...source.canonicalAuthors, ...source.parsedAuthors]) {
    const trimmed = author.trim();
    if (!trimmed) continue;
    const rawSurname = trimmed.includes(',')
      ? trimmed.split(',')[0].trim()
      : trimmed.split(/\s+/).pop() ?? '';
    const norm = rawSurname.toLowerCase().replace(/[^a-z-]/g, '');
    if (norm.length >= 2) targetSurnames.add(norm);
  }
  const targetYears = new Set<number>(
    [source.canonicalYear, source.parsedYear].filter((y): y is number => typeof y === 'number'),
  );
  const refNumMatch = source.refKey.match(/^num:(\d+)$/);
  const targetRefNum = refNumMatch ? Number(refNumMatch[1]) : source.refIndex > 0 ? source.refIndex : null;

  const matchingIds: string[] = [];

  for (const item of items) {
    // Only re-queue items that have already been processed AND lack full-text Library resolution
    if (!item.processed) continue;
    const needsFullTextUpgrade =
      item.verdict === 'source_unavailable' ||
      item.resolvedDocId === null ||
      item.resolutionSource === 'crossref' ||
      item.resolutionSource === 'openalex' ||
      item.resolutionSource === 'unresolved';
    if (!needsFullTextUpgrade) continue;

    let isMatch = false;

    if (item.resolvedDoi && targetDois.has(item.resolvedDoi.trim().toLowerCase())) {
      isMatch = true;
    }

    if (!isMatch && targetRefNum !== null) {
      const rawNum = item.rawCitationText.trim().match(/^\[(\d{1,3})\]$/);
      if (rawNum && Number(rawNum[1]) === targetRefNum) {
        isMatch = true;
      }
    }

    if (!isMatch && item.resolvedTitle && targetTitles.length > 0) {
      const itemNormTitle = item.resolvedTitle
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (
        itemNormTitle.length >= 10 &&
        targetTitles.some((t) => t.includes(itemNormTitle) || itemNormTitle.includes(t))
      ) {
        isMatch = true;
      }
    }

    if (!isMatch && targetSurnames.size > 0) {
      const rawLower = item.rawCitationText.toLowerCase();
      for (const surname of targetSurnames) {
        if (rawLower.includes(surname)) {
          if (targetYears.size === 0) {
            isMatch = true;
            break;
          }
          for (const yr of targetYears) {
            if (
              rawLower.includes(String(yr)) ||
              rawLower.includes(String(yr - 1)) ||
              rawLower.includes(String(yr + 1))
            ) {
              isMatch = true;
              break;
            }
          }
          if (isMatch) break;
        }
      }
    }

    if (isMatch) {
      matchingIds.push(item.id);
    }
  }

  if (matchingIds.length === 0) return 0;

  return runProjectsTransaction((db) => {
    const resetStmt = db.prepare(
      `UPDATE draft_audit_items
       SET processed = 0
       WHERE id = ? AND audit_id = ?`,
    );
    for (const id of matchingIds) {
      resetStmt.run(id, auditId);
    }

    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN processed = 1 THEN 1 ELSE 0 END) AS done
         FROM draft_audit_items
         WHERE audit_id = ?`,
      )
      .get(auditId) as { total: number; done: number | null } | undefined;
    const completedCitations = Number(countRow?.done ?? 0) || 0;
    const nextStatus: DraftAuditStatus = completedCitations > 0 ? 'paused' : 'pending';

    db.prepare(
      `UPDATE draft_audits
       SET completed_citations = ?, status = ?, updated_at = ?
       WHERE id = ?`,
    ).run(completedCitations, nextStatus, Date.now(), auditId);

    return matchingIds.length;
  });
}

export function getDraftAuditDetail(auditId: string): DraftAuditDetail | null {
  const audit = getDraftAuditById(auditId);
  if (!audit) return null;
  const items = listDraftAuditItems(auditId);
  const summary = computeDraftAuditSummaryCounts(items, audit);
  const sources = listDraftAuditSources(auditId);
  const sourceSummary = computeDraftAuditSourceSummary(sources);
  return { audit, items, summary, sources, sourceSummary };
}
