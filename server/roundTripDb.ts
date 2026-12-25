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

function refreshImportSummaryInDb(
  db: DatabaseSync,
  importId: string,
): RoundTripImportSummary {
  const imp = getRoundTripImportById(importId, db);
  const items = listRoundTripItemsByImport(importId, db);
  const nextSummary = recomputeSummaryFromItems(imp?.summary ?? {}, items);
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

    const updated = getRoundTripItemById(itemId, db)!;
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
    const summary = refreshImportSummaryInDb(db, importId);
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
