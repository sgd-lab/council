import type { DatabaseSync } from 'node:sqlite';
import { getProjectsDb } from './projectsDb';
import {
  createEmptyRoundTripSummary,
  recomputeSummaryFromItems,
  type LinkedEvidenceRef,
  type PreservedCitationRef,
  type RoundTripActionType,
  type RoundTripImportRecord,
  type RoundTripImportSummary,
  type RoundTripItemKind,
  type RoundTripItemRecord,
  type RoundTripItemStatus,
  type UpdateRoundTripItemRequest,
} from '../src/council/roundTripTypes';

interface ImportRow {
  id: string;
  session_id: string;
  filename: string;
  reviewer_name: string;
  created_at: number;
  summary_json: string;
}

interface ItemRow {
  id: string;
  import_id: string;
  kind: string;
  author: string;
  item_date: string;
  page_ref: string;
  paragraph_index: number;
  section_heading: string;
  anchor_text: string;
  comment_text: string;
  proposed_text: string;
  preserved_citations_json: string;
  action_type: string;
  triage_reason: string;
  status: string;
  response_text: string;
  linked_evidence_json: string;
  created_at: number;
}

function runRoundTripTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors after fatal sqlite error
    }
    throw err;
  }
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapImportRow(row: ImportRow): RoundTripImportRecord {
  const parsed = parseJsonSafe<Partial<RoundTripImportSummary>>(row.summary_json, {});
  const empty = createEmptyRoundTripSummary();
  return {
    id: row.id,
    sessionId: row.session_id,
    filename: row.filename,
    reviewerName: row.reviewer_name,
    createdAt: row.created_at,
    summary: {
      ...empty,
      ...parsed,
      countsByAction: {
        ...empty.countsByAction,
        ...(parsed.countsByAction ?? {}),
      },
      countsByStatus: {
        ...empty.countsByStatus,
        ...(parsed.countsByStatus ?? {}),
      },
      reviewers: Array.isArray(parsed.reviewers) ? parsed.reviewers : [],
    },
  };
}

function mapItemRow(row: ItemRow): RoundTripItemRecord {
  return {
    id: row.id,
    importId: row.import_id,
    kind: row.kind as RoundTripItemKind,
    author: row.author,
    date: row.item_date,
    pageRef: row.page_ref,
    paragraphIndex: row.paragraph_index,
    sectionHeading: row.section_heading,
    anchorText: row.anchor_text,
    commentText: row.comment_text,
    proposedText: row.proposed_text,
    preservedCitations: parseJsonSafe<PreservedCitationRef[]>(row.preserved_citations_json, []),
    actionType: row.action_type as RoundTripActionType,
    triageReason: row.triage_reason,
    status: row.status as RoundTripItemStatus,
    responseText: row.response_text,
    linkedEvidence: parseJsonSafe<LinkedEvidenceRef[]>(row.linked_evidence_json, []),
    createdAt: row.created_at,
  };
}

export function createRoundTripImportWithItems(
  record: RoundTripImportRecord,
  items: ReadonlyArray<RoundTripItemRecord>,
  dbOverride?: DatabaseSync,
): { importRecord: RoundTripImportRecord; items: RoundTripItemRecord[] } {
  const db = dbOverride ?? getProjectsDb();
  const recomputedSummary = recomputeSummaryFromItems(record.summary, items);
  const finalRecord: RoundTripImportRecord = {
    ...record,
    summary: recomputedSummary,
  };

  runRoundTripTransaction(db, () => {
    const insertImport = db.prepare(`
      INSERT INTO roundtrip_imports (
        id, session_id, filename, reviewer_name, created_at, summary_json
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertImport.run(
      finalRecord.id,
      finalRecord.sessionId,
      finalRecord.filename,
      finalRecord.reviewerName,
      finalRecord.createdAt,
      JSON.stringify(finalRecord.summary),
    );

    const insertItem = db.prepare(`
      INSERT INTO roundtrip_items (
        id, import_id, kind, author, item_date, page_ref, paragraph_index,
        section_heading, anchor_text, comment_text, proposed_text,
        preserved_citations_json, action_type, triage_reason, status,
        response_text, linked_evidence_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of items) {
      insertItem.run(
        item.id,
        item.importId,
        item.kind,
        item.author,
        item.date,
        item.pageRef,
        item.paragraphIndex,
        item.sectionHeading,
        item.anchorText,
        item.commentText,
        item.proposedText,
        JSON.stringify(item.preservedCitations),
        item.actionType,
        item.triageReason,
        item.status,
        item.responseText,
        JSON.stringify(item.linkedEvidence),
        item.createdAt,
      );
    }
  });

  return {
    importRecord: finalRecord,
    items: [...items],
  };
}

export function listRoundTripImportsBySession(
  sessionId: string,
  dbOverride?: DatabaseSync,
): RoundTripImportRecord[] {
  const db = dbOverride ?? getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, session_id, filename, reviewer_name, created_at, summary_json
       FROM roundtrip_imports
       WHERE session_id = ?
       ORDER BY created_at DESC`,
    )
    .all(sessionId) as unknown as ImportRow[];
  return rows.map(mapImportRow);
}

export function getRoundTripImportById(
  importId: string,
  dbOverride?: DatabaseSync,
): RoundTripImportRecord | null {
  const db = dbOverride ?? getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, filename, reviewer_name, created_at, summary_json
       FROM roundtrip_imports
       WHERE id = ?`,
    )
    .get(importId) as unknown as ImportRow | undefined;
  return row ? mapImportRow(row) : null;
}

export function listRoundTripItemsByImport(
  importId: string,
  dbOverride?: DatabaseSync,
): RoundTripItemRecord[] {
  const db = dbOverride ?? getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, import_id, kind, author, item_date, page_ref, paragraph_index,
              section_heading, anchor_text, comment_text, proposed_text,
              preserved_citations_json, action_type, triage_reason, status,
              response_text, linked_evidence_json, created_at
       FROM roundtrip_items
       WHERE import_id = ?
       ORDER BY paragraph_index ASC, created_at ASC`,
    )
    .all(importId) as unknown as ItemRow[];
  return rows.map(mapItemRow);
}

export function getRoundTripItemById(
  itemId: string,
  dbOverride?: DatabaseSync,
): RoundTripItemRecord | null {
  const db = dbOverride ?? getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, import_id, kind, author, item_date, page_ref, paragraph_index,
              section_heading, anchor_text, comment_text, proposed_text,
              preserved_citations_json, action_type, triage_reason, status,
              response_text, linked_evidence_json, created_at
       FROM roundtrip_items
       WHERE id = ?`,
    )
    .get(itemId) as unknown as ItemRow | undefined;
  return row ? mapItemRow(row) : null;
}

interface ItemSummaryGroupRow {
  status: string;
  action_type: string;
  kind: string;
  cnt: number;
}

interface ReviewerAuthorRow {
  author: string;
}

function refreshImportSummaryInDb(
  db: DatabaseSync,
  importId: string,
  preloadedItems?: ReadonlyArray<RoundTripItemRecord>,
): RoundTripImportSummary {
  const imp = getRoundTripImportById(importId, db);
  const base: Partial<RoundTripImportSummary> = imp?.summary ?? {};

  let nextSummary: RoundTripImportSummary;
  if (preloadedItems) {
    nextSummary = recomputeSummaryFromItems(base, preloadedItems);
  } else {
    const countsByAction: Record<RoundTripActionType, number> = {
      accept: 0,
      reject: 0,
      answer: 0,
      find_evidence: 0,
    };
    const countsByStatus: Record<RoundTripItemStatus, number> = {
      open: 0,
      accepted: 0,
      rejected: 0,
      answered: 0,
      resolved: 0,
      applied: 0,
    };
    let insertionsCount = 0;
    let deletionsCount = 0;
    let commentsCount = 0;
    let totalItems = 0;

    const groupRows = db
      .prepare(
        `SELECT status, action_type, kind, COUNT(*) AS cnt
         FROM roundtrip_items
         WHERE import_id = ?
         GROUP BY status, action_type, kind`,
      )
      .all(importId) as unknown as ItemSummaryGroupRow[];

    for (let i = 0; i < groupRows.length; i += 1) {
      const r = groupRows[i];
      const cnt = Number(r.cnt) || 0;
      totalItems += cnt;
      const actionKey = r.action_type as RoundTripActionType;
      countsByAction[actionKey] = (countsByAction[actionKey] ?? 0) + cnt;
      const statusKey = r.status as RoundTripItemStatus;
      countsByStatus[statusKey] = (countsByStatus[statusKey] ?? 0) + cnt;
      if (r.kind === 'insertion') insertionsCount += cnt;
      else if (r.kind === 'deletion') deletionsCount += cnt;
      else commentsCount += cnt;
    }

    const reviewerSet = new Set<string>(base.reviewers ?? []);
    if (reviewerSet.size === 0 && totalItems > 0) {
      const authorRows = db
        .prepare(
          `SELECT author
           FROM roundtrip_items
           WHERE import_id = ?
           GROUP BY author
           ORDER BY MIN(paragraph_index) ASC, MIN(created_at) ASC`,
        )
        .all(importId) as unknown as ReviewerAuthorRow[];
      for (let i = 0; i < authorRows.length; i += 1) {
        const trimmed = authorRows[i].author.trim();
        if (trimmed) reviewerSet.add(trimmed);
      }
    }

    nextSummary = {
      trackedChangesCount: insertionsCount + deletionsCount,
      insertionsCount,
      deletionsCount,
      commentsCount,
      footnotesCount: base.footnotesCount ?? 0,
      totalItems,
      preservedCitationsCount: base.preservedCitationsCount ?? 0,
      totalDetectedCitationsCount: base.totalDetectedCitationsCount ?? 0,
      citationPreservationPct: base.citationPreservationPct ?? 100,
      reviewers: Array.from(reviewerSet),
      estimatedPages: Math.max(1, base.estimatedPages ?? 1),
      countsByAction,
      countsByStatus,
    };
  }

  db.prepare(`UPDATE roundtrip_imports SET summary_json = ? WHERE id = ?`).run(
    JSON.stringify(nextSummary),
    importId,
  );
  return nextSummary;
}

export function updateRoundTripItem(
  itemId: string,
  patch: UpdateRoundTripItemRequest,
  dbOverride?: DatabaseSync,
): { item: RoundTripItemRecord; summary: RoundTripImportSummary } | null {
  const db = dbOverride ?? getProjectsDb();
  return runRoundTripTransaction(db, () => {
    const existing = getRoundTripItemById(itemId, db);
    if (!existing) return null;

    let nextLinked = existing.linkedEvidence;
    if (patch.linkedEvidence !== undefined) {
      nextLinked = patch.linkedEvidence;
    } else if (patch.appendEvidence) {
      const incoming = patch.appendEvidence;
      const alreadyExists = nextLinked.some(
        (ev) =>
          ev.docId === incoming.docId &&
          (ev.chunkId ?? '') === (incoming.chunkId ?? '') &&
          ev.excerpt === incoming.excerpt,
      );
      nextLinked = alreadyExists ? nextLinked : [...nextLinked, incoming];
    }

    const nextStatus = patch.status ?? existing.status;
    const nextAction = patch.actionType ?? existing.actionType;
    const nextResponse = patch.responseText ?? existing.responseText;
    const nextProposed = patch.proposedText ?? existing.proposedText;

    db.prepare(
      `UPDATE roundtrip_items
       SET status = ?, action_type = ?, response_text = ?, proposed_text = ?, linked_evidence_json = ?
       WHERE id = ?`,
    ).run(
      nextStatus,
      nextAction,
      nextResponse,
      nextProposed,
      JSON.stringify(nextLinked),
      itemId,
    );

    const updated: RoundTripItemRecord = {
      ...existing,
      status: nextStatus,
      actionType: nextAction,
      responseText: nextResponse,
      proposedText: nextProposed,
      linkedEvidence: nextLinked,
    };
    const summary = refreshImportSummaryInDb(db, existing.importId);
    return { item: updated, summary };
  });
}

export function markRoundTripItemsApplied(
  importId: string,
  appliedItemIds: ReadonlyArray<string>,
  dbOverride?: DatabaseSync,
): { items: RoundTripItemRecord[]; summary: RoundTripImportSummary } {
  const db = dbOverride ?? getProjectsDb();
  return runRoundTripTransaction(db, () => {
    if (appliedItemIds.length > 0) {
      const stmt = db.prepare(
        `UPDATE roundtrip_items SET status = 'applied' WHERE id = ? AND import_id = ?`,
      );
      for (const id of appliedItemIds) {
        stmt.run(id, importId);
      }
    }
    const items = listRoundTripItemsByImport(importId, db);
    const summary = refreshImportSummaryInDb(db, importId, items);
    return { items, summary };
  });
}

export function deleteRoundTripImport(
  importId: string,
  dbOverride?: DatabaseSync,
): boolean {
  const db = dbOverride ?? getProjectsDb();
  const result = db.prepare(`DELETE FROM roundtrip_imports WHERE id = ?`).run(importId);
  return Number(result.changes) > 0;
}
