import {
  NoveltyReportSchema,
  type NoveltyAnalysisRecord,
  type NoveltyReport,
} from '../src/council/noveltyTypes';
import { getProjectsDb } from './projectsDb';

interface NoveltyAnalysisRow {
  id: string;
  session_id: string;
  idea_hash: string;
  report_json: string;
  created_at: number;
}

function hydrateNoveltyRow(row: NoveltyAnalysisRow | undefined): NoveltyAnalysisRecord | null {
  if (!row) return null;
  try {
    const parsedJson = JSON.parse(row.report_json) as unknown;
    const validated = NoveltyReportSchema.safeParse(parsedJson);
    if (!validated.success) {
      return null;
    }
    return {
      id: row.id,
      sessionId: row.session_id,
      ideaHash: row.idea_hash,
      report: validated.data,
      createdAt: Number(row.created_at),
    };
  } catch {
    return null;
  }
}

export function saveNoveltyAnalysis(params: {
  id?: string;
  sessionId: string;
  ideaHash: string;
  report: NoveltyReport;
  createdAt?: number;
}): NoveltyAnalysisRecord {
  const db = getProjectsDb();
  const id = (params.id ?? params.report.id).trim();
  const sessionId = params.sessionId.trim();
  const ideaHash = params.ideaHash.trim();
  const createdAt = Math.floor(params.createdAt ?? params.report.createdAt ?? Date.now());

  if (!id) throw new Error('Novelty analysis id is required.');
  if (!sessionId) throw new Error('Novelty analysis sessionId is required.');
  if (!ideaHash) throw new Error('Novelty analysis ideaHash is required.');

  const normalizedReport: NoveltyReport = {
    ...params.report,
    id,
    sessionId,
    createdAt,
  };
  const validated = NoveltyReportSchema.parse(normalizedReport);
  const reportJson = JSON.stringify(validated);

  db.prepare(
    `INSERT INTO novelty_analyses (id, session_id, idea_hash, report_json, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       session_id = excluded.session_id,
       idea_hash = excluded.idea_hash,
       report_json = excluded.report_json,
       created_at = excluded.created_at`,
  ).run(id, sessionId, ideaHash, reportJson, createdAt);

  return {
    id,
    sessionId,
    ideaHash,
    report: validated,
    createdAt,
  };
}

export function getNoveltyAnalysisById(id: string): NoveltyAnalysisRecord | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, idea_hash, report_json, created_at
       FROM novelty_analyses
       WHERE id = ?`,
    )
    .get(cleanId) as NoveltyAnalysisRow | undefined;
  return hydrateNoveltyRow(row);
}

export function listNoveltyAnalysesBySession(
  sessionId: string,
  limit = 25,
): NoveltyAnalysisRecord[] {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) return [];
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, session_id, idea_hash, report_json, created_at
       FROM novelty_analyses
       WHERE session_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(cleanSessionId, safeLimit) as unknown as NoveltyAnalysisRow[];

  const records: NoveltyAnalysisRecord[] = [];
  for (const row of rows) {
    const hydrated = hydrateNoveltyRow(row);
    if (hydrated) records.push(hydrated);
  }
  return records;
}

export function getLatestNoveltyAnalysisByIdeaHash(
  sessionId: string,
  ideaHash: string,
): NoveltyAnalysisRecord | null {
  const cleanSessionId = sessionId.trim();
  const cleanHash = ideaHash.trim();
  if (!cleanSessionId || !cleanHash) return null;
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, idea_hash, report_json, created_at
       FROM novelty_analyses
       WHERE session_id = ? AND idea_hash = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(cleanSessionId, cleanHash) as NoveltyAnalysisRow | undefined;
  return hydrateNoveltyRow(row);
}

export function deleteNoveltyAnalysis(id: string): boolean {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const db = getProjectsDb();
  const info = db
    .prepare('DELETE FROM novelty_analyses WHERE id = ?')
    .run(cleanId);
  return Number(info.changes ?? 0) > 0;
}

export function deleteNoveltyAnalysesBySession(sessionId: string): number {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) return 0;
  const db = getProjectsDb();
  const info = db
    .prepare('DELETE FROM novelty_analyses WHERE session_id = ?')
    .run(cleanSessionId);
  return Number(info.changes ?? 0);
}
