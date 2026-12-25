import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getProjectsDb } from './projectsDb';
import type {
  CouncilSession,
  EvidenceRecord,
  ExtractionMatrixCell,
  ExtractionMatrixRow,
  PdfBbox,
} from '../src/council/types';
import {
  MetaRawInputsSchema,
  PdfBboxSchema,
  type MetaEffectMetric,
  type MetaRawInputs,
  type MetaStudyRecord,
} from '../src/council/metaAnalysisTypes';

interface MetaStudyDbRow {
  id: string;
  session_id: string;
  analysis_name: string;
  effect_metric: MetaEffectMetric;
  doc_id: string | null;
  study_label: string;
  year: number | null;
  raw_inputs_json: string;
  pdf_page: number | null;
  pdf_bbox_json: string | null;
  source_table_cell_text: string;
  confirmed: number;
  confirmed_at: number | null;
  excluded_reason: string | null;
}

function runMetaTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const out = fn();
    db.exec('COMMIT;');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback failure
    }
    throw err;
  }
}

function parseRawInputsJson(json: string): MetaRawInputs {
  try {
    const parsed = JSON.parse(json);
    const valid = MetaRawInputsSchema.safeParse(parsed);
    return valid.success ? valid.data : {};
  } catch {
    return {};
  }
}

function parsePdfBboxJson(json: string | null): PdfBbox | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    const valid = PdfBboxSchema.safeParse(parsed);
    if (!valid.success) return null;
    return {
      page: valid.data.page ?? 1,
      x: valid.data.x,
      y: valid.data.y,
      w: valid.data.w,
      h: valid.data.h,
    };
  } catch {
    return null;
  }
}

function mapDbRowToRecord(row: MetaStudyDbRow): MetaStudyRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    analysisName: row.analysis_name || 'Primary Outcome',
    effectMetric: row.effect_metric,
    docId: row.doc_id ?? null,
    studyLabel: row.study_label,
    year: typeof row.year === 'number' && Number.isFinite(row.year) ? row.year : null,
    rawInputs: parseRawInputsJson(row.raw_inputs_json),
    pdfPage: typeof row.pdf_page === 'number' && Number.isFinite(row.pdf_page) ? row.pdf_page : null,
    pdfBbox: parsePdfBboxJson(row.pdf_bbox_json),
    sourceTableCellText: row.source_table_cell_text || '',
    confirmed: Number(row.confirmed) === 1,
    confirmedAt:
      typeof row.confirmed_at === 'number' && Number.isFinite(row.confirmed_at)
        ? row.confirmed_at
        : null,
    excludedReason: row.excluded_reason ?? null,
  };
}

export function listMetaAnalysisNames(sessionId: string): string[] {
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT DISTINCT analysis_name
       FROM meta_analysis_studies
       WHERE session_id = ?
       ORDER BY analysis_name ASC`,
    )
    .all(sessionId.trim()) as Array<{ analysis_name: string }>;
  return rows.map((r) => r.analysis_name).filter(Boolean);
}

export function listMetaStudies(sessionId: string, analysisName?: string): MetaStudyRecord[] {
  const db = getProjectsDb();
  const cleanSession = sessionId.trim();
  const rows = analysisName?.trim()
    ? (db
        .prepare(
          `SELECT * FROM meta_analysis_studies
           WHERE session_id = ? AND analysis_name = ?
           ORDER BY COALESCE(year, 9999) ASC, study_label ASC, rowid ASC`,
        )
        .all(cleanSession, analysisName.trim()) as unknown as MetaStudyDbRow[])
    : (db
        .prepare(
          `SELECT * FROM meta_analysis_studies
           WHERE session_id = ?
           ORDER BY analysis_name ASC, COALESCE(year, 9999) ASC, study_label ASC, rowid ASC`,
        )
        .all(cleanSession) as unknown as MetaStudyDbRow[]);

  return rows.map(mapDbRowToRecord);
}

export function getMetaStudyById(id: string): MetaStudyRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare('SELECT * FROM meta_analysis_studies WHERE id = ?')
    .get(id.trim()) as unknown as MetaStudyDbRow | undefined;
  return row ? mapDbRowToRecord(row) : null;
}

export interface CreateMetaStudyInput {
  sessionId: string;
  analysisName: string;
  effectMetric: MetaEffectMetric;
  docId?: string | null;
  studyLabel: string;
  year?: number | null;
  rawInputs: MetaRawInputs;
  pdfPage?: number | null;
  pdfBbox?: PdfBbox | null;
  sourceTableCellText?: string;
}

/**
 * Inserts a single study row. ALWAYS starts with `confirmed = 0` (`confirmed_at = NULL`)
 * to enforce the strict human-in-the-loop gate before pooling.
 */
export function insertMetaStudy(input: CreateMetaStudyInput): MetaStudyRecord {
  const db = getProjectsDb();
  const id = `ms_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const bboxJson = input.pdfBbox ? JSON.stringify(input.pdfBbox) : null;
  const rawJson = JSON.stringify(input.rawInputs ?? {});

  db.prepare(
    `INSERT INTO meta_analysis_studies (
      id, session_id, analysis_name, effect_metric, doc_id,
      study_label, year, raw_inputs_json, pdf_page, pdf_bbox_json,
      source_table_cell_text, confirmed, confirmed_at, excluded_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL)`,
  ).run(
    id,
    input.sessionId.trim(),
    input.analysisName.trim() || 'Primary Outcome',
    input.effectMetric,
    input.docId?.trim() || null,
    input.studyLabel.trim(),
    input.year ?? null,
    rawJson,
    input.pdfPage ?? null,
    bboxJson,
    (input.sourceTableCellText ?? '').trim().slice(0, 500),
  );

  const created = getMetaStudyById(id);
  if (!created) throw new Error('Failed to load newly inserted meta-analysis study.');
  return created;
}

export interface UpdateMetaStudyPatch {
  analysisName?: string;
  effectMetric?: MetaEffectMetric;
  docId?: string | null;
  studyLabel?: string;
  year?: number | null;
  rawInputs?: MetaRawInputs;
  pdfPage?: number | null;
  pdfBbox?: PdfBbox | null;
  sourceTableCellText?: string;
  confirmed?: boolean;
  excludedReason?: string | null;
}

export function updateMetaStudy(id: string, patch: UpdateMetaStudyPatch): MetaStudyRecord | null {
  const existing = getMetaStudyById(id);
  if (!existing) return null;

  const nextAnalysisName =
    patch.analysisName !== undefined ? patch.analysisName.trim() : existing.analysisName;
  const nextMetric = patch.effectMetric ?? existing.effectMetric;
  const nextDocId = patch.docId !== undefined ? patch.docId : existing.docId;
  const nextLabel = patch.studyLabel !== undefined ? patch.studyLabel.trim() : existing.studyLabel;
  const nextYear = patch.year !== undefined ? patch.year : existing.year;
  const nextRawInputs =
    patch.rawInputs !== undefined ? { ...existing.rawInputs, ...patch.rawInputs } : existing.rawInputs;
  const nextPdfPage = patch.pdfPage !== undefined ? patch.pdfPage : existing.pdfPage;
  const nextPdfBbox = patch.pdfBbox !== undefined ? patch.pdfBbox : existing.pdfBbox;
  const nextCellText =
    patch.sourceTableCellText !== undefined
      ? patch.sourceTableCellText.trim().slice(0, 500)
      : existing.sourceTableCellText;
  const nextExcludedReason =
    patch.excludedReason !== undefined
      ? patch.excludedReason?.trim() || null
      : existing.excludedReason;

  let nextConfirmed = existing.confirmed;
  let nextConfirmedAt = existing.confirmedAt;
  if (patch.confirmed !== undefined) {
    nextConfirmed = patch.confirmed;
    nextConfirmedAt = patch.confirmed ? Date.now() : null;
  }

  const db = getProjectsDb();
  db.prepare(
    `UPDATE meta_analysis_studies
     SET analysis_name = ?,
         effect_metric = ?,
         doc_id = ?,
         study_label = ?,
         year = ?,
         raw_inputs_json = ?,
         pdf_page = ?,
         pdf_bbox_json = ?,
         source_table_cell_text = ?,
         confirmed = ?,
         confirmed_at = ?,
         excluded_reason = ?
     WHERE id = ?`,
  ).run(
    nextAnalysisName,
    nextMetric,
    nextDocId,
    nextLabel,
    nextYear,
    JSON.stringify(nextRawInputs),
    nextPdfPage,
    nextPdfBbox ? JSON.stringify(nextPdfBbox) : null,
    nextCellText,
    nextConfirmed ? 1 : 0,
    nextConfirmedAt,
    nextExcludedReason,
    existing.id,
  );

  return getMetaStudyById(existing.id);
}

export function deleteMetaStudy(id: string): boolean {
  const db = getProjectsDb();
  const res = db.prepare('DELETE FROM meta_analysis_studies WHERE id = ?').run(id.trim());
  return Number(res.changes ?? 0) > 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic Extraction-Matrix -> Meta-Analysis Staging Seeder
// ─────────────────────────────────────────────────────────────────────────────

function parseYearFromEvidence(ev?: EvidenceRecord): number | null {
  if (!ev) return null;
  if (typeof ev.publicationYear === 'number' && ev.publicationYear >= 1800 && ev.publicationYear <= 2100) {
    return ev.publicationYear;
  }
  const text = `${ev.title ?? ''} ${ev.publishedDate ?? ''}`;
  const m = text.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

function buildStudyLabel(ev: EvidenceRecord | undefined, fallbackId: string): string {
  if (!ev) return fallbackId;
  const firstAuthor = Array.isArray(ev.authors) && ev.authors.length > 0 ? ev.authors[0] : '';
  const year = parseYearFromEvidence(ev);
  if (firstAuthor && year) {
    const surname = firstAuthor.split(/[\s,]+/).filter(Boolean).pop() ?? firstAuthor;
    return `${surname} et al. (${year})`.slice(0, 120);
  }
  return (ev.title || fallbackId).trim().slice(0, 120);
}

/**
 * Deterministically parses candidate continuous, binary, or precomputed numbers
 * from ExtractionMatrix cells (0 LLM tokens). All extracted values are staged
 * with `confirmed: false` for explicit human verification.
 */
export function extractNumericCandidateFromText(
  combinedText: string,
  preferredMetric: MetaEffectMetric,
): { metric: MetaEffectMetric; rawInputs: MetaRawInputs } {
  const text = combinedText.replace(/\u2212|\u2013|\u2014/g, '-');

  // 1. Two-arm Mean ± SD pattern: e.g. "mean 12.4 ± 3.1 (n=40) vs 10.1 ± 2.8 (n=42)"
  const meanSdMatches = Array.from(
    text.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:±|\+\/-|\(\s*SD\s*[=:]?\s*)\s*(\d+(?:\.\d+)?)/gi),
  );
  const nMatches = Array.from(text.matchAll(/\bn\s*[=:]?\s*(\d{1,6})\b/gi));
  if (
    (preferredMetric === 'MD' || preferredMetric === 'SMD') &&
    meanSdMatches.length >= 2
  ) {
    const mean1 = Number(meanSdMatches[0][1]);
    const sd1 = Number(meanSdMatches[0][2]);
    const mean2 = Number(meanSdMatches[1][1]);
    const sd2 = Number(meanSdMatches[1][2]);
    const n1 = nMatches.length >= 2 ? Number(nMatches[0][1]) : nMatches.length === 1 ? Math.max(2, Math.floor(Number(nMatches[0][1]) / 2)) : null;
    const n2 = nMatches.length >= 2 ? Number(nMatches[1][1]) : nMatches.length === 1 ? Math.max(2, Math.ceil(Number(nMatches[0][1]) / 2)) : null;
    if (Number.isFinite(mean1) && Number.isFinite(sd1) && sd1 > 0 && Number.isFinite(mean2) && Number.isFinite(sd2) && sd2 > 0) {
      return {
        metric: preferredMetric,
        rawInputs: { n1, mean1, sd1, n2, mean2, sd2 },
      };
    }
  }

  // 2. Binary event fractions: e.g. "14/80 vs 28/82"
  const fracMatches = Array.from(text.matchAll(/\b(\d{1,5})\s*\/\s*(\d{1,6})\b/g));
  if (
    (preferredMetric === 'logOR' || preferredMetric === 'logRR') &&
    fracMatches.length >= 2
  ) {
    const e1 = Number(fracMatches[0][1]);
    const t1 = Number(fracMatches[0][2]);
    const e2 = Number(fracMatches[1][1]);
    const t2 = Number(fracMatches[1][2]);
    if (t1 > 0 && t2 > 0 && e1 <= t1 && e2 <= t2) {
      return {
        metric: preferredMetric,
        rawInputs: { events1: e1, total1: t1, events2: e2, total2: t2 },
      };
    }
  }

  // 3. Odds Ratio / Risk Ratio / Hazard Ratio with 95% CI: e.g. "OR = 0.72 (95% CI 0.54 to 0.96)"
  const ratioCi = text.match(
    /\b(OR|RR|HR|odds ratio|risk ratio)\s*[=:]?\s*(\d+(?:\.\d+)?)\s*[\[(]\s*(?:95%\s*CI\s*[:,]?\s*)?(\d+(?:\.\d+)?)\s*(?:-|to|,)\s*(\d+(?:\.\d+)?)\s*[\])]/i,
  );
  if (ratioCi) {
    const val = Number(ratioCi[2]);
    const lo = Number(ratioCi[3]);
    const hi = Number(ratioCi[4]);
    if (val > 0 && lo > 0 && hi > lo) {
      return {
        metric: 'precomputed',
        rawInputs: {
          effect: Math.log(val),
          ciLow: Math.log(lo),
          ciHigh: Math.log(hi),
          scale: 'log',
        },
      };
    }
  }

  // 4. Standardized effect / MD with 95% CI or SE: e.g. "g = 0.45 (95% CI 0.12 to 0.78)" or "d = 0.52, SE = 0.15"
  const effCi = text.match(
    /\b(?:Hedges'? g|g|d|SMD|MD|beta|β|effect)\s*[=:]?\s*(-?\d+(?:\.\d+)?)\s*[\[(]\s*(?:95%\s*CI\s*[:,]?\s*)?(-?\d+(?:\.\d+)?)\s*(?:-|to|,)\s*(-?\d+(?:\.\d+)?)\s*[\])]/i,
  );
  if (effCi) {
    const eff = Number(effCi[1]);
    const lo = Number(effCi[2]);
    const hi = Number(effCi[3]);
    if (Number.isFinite(eff) && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
      return {
        metric: 'precomputed',
        rawInputs: { effect: eff, ciLow: lo, ciHigh: hi, scale: 'linear' },
      };
    }
  }

  const effSe = text.match(
    /\b(?:Hedges'? g|g|d|SMD|MD|effect)\s*[=:]?\s*(-?\d+(?:\.\d+)?)\s*[,;(]?\s*SE\s*[=:]?\s*(\d+(?:\.\d+)?)/i,
  );
  if (effSe) {
    const eff = Number(effSe[1]);
    const se = Number(effSe[2]);
    if (Number.isFinite(eff) && Number.isFinite(se) && se > 0) {
      return {
        metric: 'precomputed',
        rawInputs: { effect: eff, se, scale: 'linear' },
      };
    }
  }

  // Fallback: stage empty inputs with sample size hint if found so human reviewer can complete & confirm
  const nHint = nMatches.length > 0 ? Number(nMatches[0][1]) : null;
  if (preferredMetric === 'MD' || preferredMetric === 'SMD') {
    return {
      metric: preferredMetric,
      rawInputs: nHint && nHint >= 4 ? { n1: Math.floor(nHint / 2), n2: Math.ceil(nHint / 2) } : {},
    };
  }
  return { metric: preferredMetric, rawInputs: {} };
}

function pickBestNumericCell(row: ExtractionMatrixRow): {
  cell: ExtractionMatrixCell | null;
  combinedText: string;
} {
  const entries = Object.entries(row.cells ?? {});
  let bestCell: ExtractionMatrixCell | null = null;
  let bestScore = -1;
  const parts: string[] = [];

  for (const [colId, cell] of entries) {
    const txt = `${cell.value ?? ''} ${cell.quote ?? ''}`.trim();
    if (txt) parts.push(txt);
    let score = 0;
    if (cell.sourceBbox) score += 4;
    if (typeof cell.sourcePage === 'number' && cell.sourcePage >= 1) score += 2;
    if (/effect|outcome|finding|result|stat|ci|or|rr|mean|sd|sample|n\b/i.test(colId)) score += 3;
    if (/\d+(?:\.\d+)?/.test(txt)) score += 2;
    if (score > bestScore) {
      bestScore = score;
      bestCell = cell;
    }
  }

  return { cell: bestCell, combinedText: parts.join(' | ') };
}

/**
 * Seeds unconfirmed staging rows (`confirmed = 0`) from the active session's
 * `extractionMatrix` (preserving `docId`, `pdfPage`, `pdfBbox`, and `sourceTableCellText`).
 */
export function seedMetaStudiesFromSession(
  session: Pick<CouncilSession, 'id' | 'evidence' | 'extractionMatrix'>,
  options: {
    analysisName: string;
    effectMetric: MetaEffectMetric;
    replaceExisting?: boolean;
  },
): MetaStudyRecord[] {
  const db = getProjectsDb();
  const analysisName = options.analysisName.trim() || 'Primary Outcome';
  const evidenceById = new Map<string, EvidenceRecord>();
  for (const ev of session.evidence ?? []) {
    evidenceById.set(ev.id, ev);
  }

  const matrixRows = session.extractionMatrix?.rows ?? [];
  const candidates: CreateMetaStudyInput[] = [];

  if (matrixRows.length > 0) {
    for (const row of matrixRows) {
      const ev = evidenceById.get(row.evidenceId);
      const { cell, combinedText } = pickBestNumericCell(row);
      const parsed = extractNumericCandidateFromText(combinedText, options.effectMetric);
      const fallbackBbox = ev?.vaultBboxes?.[0] ?? null;
      const pdfBbox = cell?.sourceBbox ?? fallbackBbox;
      const pdfPage = cell?.sourcePage ?? pdfBbox?.page ?? ev?.vaultPageNumber ?? null;
      const cellText = (cell?.quote || cell?.value || ev?.rawSnippet || '').trim().slice(0, 500);

      candidates.push({
        sessionId: session.id,
        analysisName,
        effectMetric: parsed.metric,
        docId: ev?.vaultDocId ?? ev?.id ?? null,
        studyLabel: buildStudyLabel(ev, row.evidenceId),
        year: parseYearFromEvidence(ev),
        rawInputs: parsed.rawInputs,
        pdfPage,
        pdfBbox,
        sourceTableCellText: cellText,
      });
    }
  } else {
    // Graceful fallback when matrix hasn't been generated yet: stage from session evidence items with numeric snippets
    for (const ev of (session.evidence ?? []).slice(0, 30)) {
      const snippet = `${ev.fullTextExcerpt ?? ''} ${ev.rawSnippet ?? ''}`.trim();
      if (!/\d/.test(snippet)) continue;
      const parsed = extractNumericCandidateFromText(snippet, options.effectMetric);
      const pdfBbox = ev.vaultBboxes?.[0] ?? null;
      const pdfPage = pdfBbox?.page ?? ev.vaultPageNumber ?? null;
      candidates.push({
        sessionId: session.id,
        analysisName,
        effectMetric: parsed.metric,
        docId: ev.vaultDocId ?? ev.id,
        studyLabel: buildStudyLabel(ev, ev.id),
        year: parseYearFromEvidence(ev),
        rawInputs: parsed.rawInputs,
        pdfPage,
        pdfBbox,
        sourceTableCellText: (ev.rawSnippet || ev.fullTextExcerpt || '').trim().slice(0, 500),
      });
    }
  }

  return runMetaTransaction(db, () => {
    if (options.replaceExisting) {
      db.prepare(
        'DELETE FROM meta_analysis_studies WHERE session_id = ? AND analysis_name = ?',
      ).run(session.id, analysisName);
    }

    const existingLabels = new Set(
      (
        db
          .prepare(
            'SELECT study_label FROM meta_analysis_studies WHERE session_id = ? AND analysis_name = ?',
          )
          .all(session.id, analysisName) as Array<{ study_label: string }>
      ).map((r) => r.study_label.toLowerCase()),
    );

    const insertStmt = db.prepare(
      `INSERT INTO meta_analysis_studies (
        id, session_id, analysis_name, effect_metric, doc_id,
        study_label, year, raw_inputs_json, pdf_page, pdf_bbox_json,
        source_table_cell_text, confirmed, confirmed_at, excluded_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL)`,
    );

    const insertedIds: string[] = [];
    for (const item of candidates) {
      if (existingLabels.has(item.studyLabel.toLowerCase())) continue;
      existingLabels.add(item.studyLabel.toLowerCase());
      const id = `ms_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      insertStmt.run(
        id,
        item.sessionId,
        item.analysisName,
        item.effectMetric,
        item.docId ?? null,
        item.studyLabel,
        item.year ?? null,
        JSON.stringify(item.rawInputs ?? {}),
        item.pdfPage ?? null,
        item.pdfBbox ? JSON.stringify(item.pdfBbox) : null,
        item.sourceTableCellText ?? '',
      );
      insertedIds.push(id);
    }

    return insertedIds
      .map((id) => getMetaStudyById(id))
      .filter((r): r is MetaStudyRecord => r !== null);
  });
}
