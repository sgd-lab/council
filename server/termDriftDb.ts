import crypto from 'node:crypto';
import {
  TermCompatibilitySchema,
  TermSourceDefinitionSchema,
  TrackedTermSchema,
  type TermCompatibility,
  type TermSourceDefinition,
  type TrackedTerm,
  type TrackedTermWithSources,
} from '../src/council/termDriftTypes';
import { getProjectsDb } from './projectsDb';

interface TrackedTermRow {
  id: string;
  session_id: string;
  term: string;
  canonical_definition: string;
  canonical_measure: string;
  locked_source_doc_id: string | null;
  updated_at: number;
}

interface TermSourceDefRow {
  id: string;
  term_id: string;
  doc_id: string;
  citation_label: string;
  definition_text: string;
  measurement_instrument: string;
  compatibility: string;
  quote: string;
  page: number | null;
}

function hydrateTrackedTerm(row: TrackedTermRow | undefined): TrackedTerm | null {
  if (!row) return null;
  const parsed = TrackedTermSchema.safeParse({
    id: row.id,
    sessionId: row.session_id,
    term: row.term,
    canonicalDefinition: row.canonical_definition ?? '',
    canonicalMeasure: row.canonical_measure ?? '',
    lockedSourceDocId: row.locked_source_doc_id ?? null,
    updatedAt: Number(row.updated_at),
  });
  return parsed.success ? parsed.data : null;
}

function hydrateTermSourceDef(row: TermSourceDefRow | undefined): TermSourceDefinition | null {
  if (!row) return null;
  const compatParsed = TermCompatibilitySchema.safeParse(row.compatibility);
  const parsed = TermSourceDefinitionSchema.safeParse({
    id: row.id,
    termId: row.term_id,
    docId: row.doc_id,
    citationLabel: row.citation_label,
    definitionText: row.definition_text ?? '',
    measurementInstrument: row.measurement_instrument ?? '',
    compatibility: compatParsed.success ? compatParsed.data : 'unclear',
    quote: row.quote ?? '',
    page: row.page !== null && row.page !== undefined ? Number(row.page) : null,
  });
  return parsed.success ? parsed.data : null;
}

export function createTermId(sessionId: string, term: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${sessionId.trim().toLowerCase()}|${term.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 14);
  return `term-${hash}`;
}

export function createTermSourceDefId(termId: string, docId: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${termId.trim()}|${docId.trim()}`)
    .digest('hex')
    .slice(0, 14);
  return `tdef-${hash}`;
}

export function upsertTrackedTerm(params: {
  id?: string;
  sessionId: string;
  term: string;
  canonicalDefinition?: string;
  canonicalMeasure?: string;
  lockedSourceDocId?: string | null;
  updatedAt?: number;
}): TrackedTerm {
  const db = getProjectsDb();
  const sessionId = params.sessionId.trim();
  const term = params.term.trim();
  if (!sessionId) throw new Error('sessionId is required.');
  if (!term) throw new Error('term is required.');

  const existing = findTrackedTermBySessionAndName(sessionId, term);
  const id = (params.id ?? existing?.id ?? createTermId(sessionId, term)).trim();
  const updatedAt = Math.floor(params.updatedAt ?? Date.now());
  const canonicalDefinition =
    params.canonicalDefinition !== undefined
      ? params.canonicalDefinition.trim()
      : existing?.canonicalDefinition ?? '';
  const canonicalMeasure =
    params.canonicalMeasure !== undefined
      ? params.canonicalMeasure.trim()
      : existing?.canonicalMeasure ?? '';
  const lockedSourceDocId =
    params.lockedSourceDocId !== undefined
      ? params.lockedSourceDocId
      : existing?.lockedSourceDocId ?? null;

  const validated = TrackedTermSchema.parse({
    id,
    sessionId,
    term,
    canonicalDefinition,
    canonicalMeasure,
    lockedSourceDocId,
    updatedAt,
  });

  db.prepare(
    `INSERT INTO tracked_terms (
       id, session_id, term, canonical_definition, canonical_measure, locked_source_doc_id, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       term = excluded.term,
       canonical_definition = excluded.canonical_definition,
       canonical_measure = excluded.canonical_measure,
       locked_source_doc_id = excluded.locked_source_doc_id,
       updated_at = excluded.updated_at`,
  ).run(
    validated.id,
    validated.sessionId,
    validated.term,
    validated.canonicalDefinition,
    validated.canonicalMeasure,
    validated.lockedSourceDocId,
    validated.updatedAt,
  );

  return validated;
}

export function findTrackedTermBySessionAndName(
  sessionId: string,
  term: string,
): TrackedTerm | null {
  const cleanSession = sessionId.trim();
  const cleanTerm = term.trim().toLowerCase();
  if (!cleanSession || !cleanTerm) return null;
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, term, canonical_definition, canonical_measure, locked_source_doc_id, updated_at
       FROM tracked_terms
       WHERE session_id = ? AND LOWER(term) = ?
       LIMIT 1`,
    )
    .get(cleanSession, cleanTerm) as TrackedTermRow | undefined;
  return hydrateTrackedTerm(row);
}

export function getTrackedTermById(termId: string): TrackedTermWithSources | null {
  const cleanId = termId.trim();
  if (!cleanId) return null;
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, term, canonical_definition, canonical_measure, locked_source_doc_id, updated_at
       FROM tracked_terms
       WHERE id = ?`,
    )
    .get(cleanId) as TrackedTermRow | undefined;
  const term = hydrateTrackedTerm(row);
  if (!term) return null;
  const sourceDefinitions = listTermSourceDefinitions(term.id);
  return { ...term, sourceDefinitions };
}

export function listTermSourceDefinitions(termId: string): TermSourceDefinition[] {
  const cleanId = termId.trim();
  if (!cleanId) return [];
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, term_id, doc_id, citation_label, definition_text, measurement_instrument, compatibility, quote, page
       FROM term_source_definitions
       WHERE term_id = ?
       ORDER BY citation_label ASC, doc_id ASC`,
    )
    .all(cleanId) as unknown as TermSourceDefRow[];

  const result: TermSourceDefinition[] = [];
  for (const row of rows) {
    const hydrated = hydrateTermSourceDef(row);
    if (hydrated) result.push(hydrated);
  }
  return result;
}

export function listTrackedTermsBySession(sessionId: string): TrackedTermWithSources[] {
  const cleanSession = sessionId.trim();
  if (!cleanSession) return [];
  const db = getProjectsDb();
  const termRows = db
    .prepare(
      `SELECT id, session_id, term, canonical_definition, canonical_measure, locked_source_doc_id, updated_at
       FROM tracked_terms
       WHERE session_id = ?
       ORDER BY updated_at DESC, term ASC`,
    )
    .all(cleanSession) as unknown as TrackedTermRow[];

  if (termRows.length === 0) return [];

  const terms: TrackedTerm[] = [];
  for (const row of termRows) {
    const hydrated = hydrateTrackedTerm(row);
    if (hydrated) terms.push(hydrated);
  }
  if (terms.length === 0) return [];

  const defRows: TermSourceDefRow[] = [];
  const CHUNK_SIZE = 450;
  for (let i = 0; i < terms.length; i += CHUNK_SIZE) {
    const chunk = terms.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT id, term_id, doc_id, citation_label, definition_text, measurement_instrument, compatibility, quote, page
         FROM term_source_definitions
         WHERE term_id IN (${placeholders})
         ORDER BY citation_label ASC, doc_id ASC`,
      )
      .all(...chunk.map((t) => t.id)) as unknown as TermSourceDefRow[];
    defRows.push(...rows);
  }

  const byTerm = new Map<string, TermSourceDefinition[]>();
  for (const row of defRows) {
    const hydrated = hydrateTermSourceDef(row);
    if (!hydrated) continue;
    const list = byTerm.get(hydrated.termId) ?? [];
    list.push(hydrated);
    byTerm.set(hydrated.termId, list);
  }

  return terms.map((t) => ({
    ...t,
    sourceDefinitions: byTerm.get(t.id) ?? [],
  }));
}

export function replaceTermSourceDefinitions(
  termId: string,
  definitions: ReadonlyArray<Omit<TermSourceDefinition, 'id' | 'termId'> & { id?: string }>,
): TermSourceDefinition[] {
  const cleanTermId = termId.trim();
  if (!cleanTermId) throw new Error('termId is required.');
  const db = getProjectsDb();

  const dedupedById = new Map<string, TermSourceDefinition>();
  for (const def of definitions) {
    const parsed = TermSourceDefinitionSchema.parse({
      id: (def.id ?? createTermSourceDefId(cleanTermId, def.docId)).trim(),
      termId: cleanTermId,
      docId: def.docId.trim(),
      citationLabel: def.citationLabel.trim(),
      definitionText: (def.definitionText ?? '').trim(),
      measurementInstrument: (def.measurementInstrument ?? '').trim(),
      compatibility: def.compatibility ?? 'unclear',
      quote: (def.quote ?? '').trim(),
      page: def.page ?? null,
    });
    dedupedById.set(parsed.id, parsed);
  }
  const normalized = Array.from(dedupedById.values());

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM term_source_definitions WHERE term_id = ?').run(cleanTermId);
    const insertStmt = db.prepare(
      `INSERT INTO term_source_definitions (
         id, term_id, doc_id, citation_label, definition_text, measurement_instrument, compatibility, quote, page
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const def of normalized) {
      insertStmt.run(
        def.id,
        def.termId,
        def.docId,
        def.citationLabel,
        def.definitionText,
        def.measurementInstrument,
        def.compatibility,
        def.quote,
        def.page,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }

  return normalized;
}

export function updateTrackedTermCanonical(params: {
  termId: string;
  canonicalDefinition: string;
  canonicalMeasure: string;
  lockedSourceDocId: string | null;
  compatibilities?: ReadonlyMap<string, TermCompatibility>;
  updatedAt?: number;
}): TrackedTermWithSources | null {
  const cleanId = params.termId.trim();
  if (!cleanId) return null;
  const existing = getTrackedTermById(cleanId);
  if (!existing) return null;

  const db = getProjectsDb();
  const updatedAt = Math.floor(params.updatedAt ?? Date.now());
  const canonicalDefinition = params.canonicalDefinition.trim();
  const canonicalMeasure = params.canonicalMeasure.trim();
  const lockedSourceDocId = params.lockedSourceDocId?.trim() || null;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE tracked_terms
       SET canonical_definition = ?,
           canonical_measure = ?,
           locked_source_doc_id = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(canonicalDefinition, canonicalMeasure, lockedSourceDocId, updatedAt, cleanId);

    if (params.compatibilities && params.compatibilities.size > 0) {
      const updateDefStmt = db.prepare(
        `UPDATE term_source_definitions
         SET compatibility = ?
         WHERE id = ? AND term_id = ?`,
      );
      for (const [defId, compat] of params.compatibilities) {
        const validCompat = TermCompatibilitySchema.parse(compat);
        updateDefStmt.run(validCompat, defId, cleanId);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }

  return getTrackedTermById(cleanId);
}

export function deleteTrackedTerm(termId: string): boolean {
  const cleanId = termId.trim();
  if (!cleanId) return false;
  const db = getProjectsDb();
  const info = db.prepare('DELETE FROM tracked_terms WHERE id = ?').run(cleanId);
  return Number(info.changes ?? 0) > 0;
}

export function deleteTrackedTermsBySession(sessionId: string): number {
  const cleanSession = sessionId.trim();
  if (!cleanSession) return 0;
  const db = getProjectsDb();
  const info = db.prepare('DELETE FROM tracked_terms WHERE session_id = ?').run(cleanSession);
  return Number(info.changes ?? 0);
}
