import {
  DisagreementAnalysisSchema,
  type DisagreementAnalysis,
  type DisagreementAnalysisRecord,
} from '../src/council/disagreementTypes';
import { getProjectsDb } from './projectsDb';

interface DisagreementAnalysisRow {
  id: string;
  session_id: string;
  claim_hash: string;
  payload_json: string;
  created_at: number;
}

function hydrateDisagreementRow(
  row: DisagreementAnalysisRow | undefined,
): DisagreementAnalysisRecord | null {
  if (!row) return null;
  try {
    const parsedJson = JSON.parse(row.payload_json) as unknown;
    const validated = DisagreementAnalysisSchema.safeParse(parsedJson);
    if (!validated.success) {
      return null;
    }
    return {
      id: row.id,
      sessionId: row.session_id,
      claimHash: row.claim_hash,
      analysis: validated.data,
      createdAt: Number(row.created_at),
    };
  } catch {
    return null;
  }
}

export function saveDisagreementAnalysis(params: {
  id?: string;
  sessionId: string;
  claimHash: string;
  analysis: DisagreementAnalysis;
  createdAt?: number;
}): DisagreementAnalysisRecord {
  const db = getProjectsDb();
  const id = (params.id ?? params.analysis.id).trim();
  const sessionId = params.sessionId.trim();
  const claimHash = params.claimHash.trim();
  const createdAt = Math.floor(params.createdAt ?? params.analysis.createdAt ?? Date.now());

  if (!id) throw new Error('Disagreement analysis id is required.');
  if (!sessionId) throw new Error('Disagreement analysis sessionId is required.');
  if (!claimHash) throw new Error('Disagreement analysis claimHash is required.');

  const normalized: DisagreementAnalysis = {
    ...params.analysis,
    id,
    sessionId,
    createdAt,
  };
  const validated = DisagreementAnalysisSchema.parse(normalized);
  const payloadJson = JSON.stringify(validated);

  db.prepare(
    `INSERT INTO disagreement_analyses (id, session_id, claim_hash, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       session_id = excluded.session_id,
       claim_hash = excluded.claim_hash,
       payload_json = excluded.payload_json,
       created_at = excluded.created_at`,
  ).run(id, sessionId, claimHash, payloadJson, createdAt);

  return {
    id,
    sessionId,
    claimHash,
    analysis: validated,
    createdAt,
  };
}

export function getDisagreementAnalysisById(id: string): DisagreementAnalysisRecord | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, session_id, claim_hash, payload_json, created_at
       FROM disagreement_analyses
       WHERE id = ?`,
    )
    .get(cleanId) as DisagreementAnalysisRow | undefined;
  return hydrateDisagreementRow(row);
}

export function listDisagreementAnalysesBySession(
  sessionId: string,
  limit = 25,
): DisagreementAnalysisRecord[] {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) return [];
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, session_id, claim_hash, payload_json, created_at
       FROM disagreement_analyses
       WHERE session_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(cleanSessionId, safeLimit) as unknown as DisagreementAnalysisRow[];

  const records: DisagreementAnalysisRecord[] = [];
  for (const row of rows) {
    const hydrated = hydrateDisagreementRow(row);
    if (hydrated) records.push(hydrated);
  }
  return records;
}

export function updateDisagreementAnalysisPayload(
  id: string,
  analysis: DisagreementAnalysis,
  claimHash?: string,
): DisagreementAnalysisRecord | null {
  const existing = getDisagreementAnalysisById(id);
  if (!existing) return null;
  return saveDisagreementAnalysis({
    id: existing.id,
    sessionId: existing.sessionId,
    claimHash: claimHash?.trim() || existing.claimHash,
    analysis: {
      ...analysis,
      id: existing.id,
      sessionId: existing.sessionId,
      createdAt: existing.createdAt,
    },
    createdAt: existing.createdAt,
  });
}

export function deleteDisagreementAnalysis(id: string): boolean {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const db = getProjectsDb();
  const info = db
    .prepare('DELETE FROM disagreement_analyses WHERE id = ?')
    .run(cleanId);
  return Number(info.changes ?? 0) > 0;
}

export function deleteDisagreementAnalysesBySession(sessionId: string): number {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) return 0;
  const db = getProjectsDb();
  const info = db
    .prepare('DELETE FROM disagreement_analyses WHERE session_id = ?')
    .run(cleanSessionId);
  return Number(info.changes ?? 0);
}
