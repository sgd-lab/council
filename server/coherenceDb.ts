import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  CoherenceChapterSummarySchema,
  CoherenceGraphSchema,
  CoherenceIssueSchema,
  CoherenceRunStatsSchema,
  type CoherenceChapterSummary,
  type CoherenceGraph,
  type CoherenceIssue,
  type CoherenceIssueStatus,
  type CoherenceRunRecord,
  type CoherenceRunStats,
} from '../src/council/coherenceTypes';
import { getProjectsDb } from './projectsDb';

interface CoherenceRunRow {
  id: string;
  project_id: string;
  chapters_hash: string;
  graph_json: string;
  issues_json: string;
  created_at: number;
}

interface StoredGraphEnvelope {
  nodes?: unknown;
  edges?: unknown;
  chapters?: unknown;
  stats?: unknown;
}

function runCoherenceTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    throw err;
  }
}

export function createCoherenceRunId(): string {
  return `coh-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function parseGraphEnvelope(raw: string): {
  graph: CoherenceGraph;
  chapters: CoherenceChapterSummary[];
  stats?: CoherenceRunStats;
} {
  try {
    const parsed = JSON.parse(raw) as StoredGraphEnvelope;
    const graphResult = CoherenceGraphSchema.safeParse({
      nodes: parsed?.nodes ?? [],
      edges: parsed?.edges ?? [],
    });
    const chaptersResult = CoherenceChapterSummarySchema.array().safeParse(parsed?.chapters ?? []);
    const statsResult =
      parsed?.stats !== undefined ? CoherenceRunStatsSchema.safeParse(parsed.stats) : null;

    return {
      graph: graphResult.success ? graphResult.data : { nodes: [], edges: [] },
      chapters: chaptersResult.success ? chaptersResult.data : [],
      stats: statsResult?.success ? statsResult.data : undefined,
    };
  } catch {
    return {
      graph: { nodes: [], edges: [] },
      chapters: [],
    };
  }
}

function parseIssuesJson(raw: string): CoherenceIssue[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = CoherenceIssueSchema.array().safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

function rowToCoherenceRunRecord(row: CoherenceRunRow): CoherenceRunRecord {
  const envelope = parseGraphEnvelope(row.graph_json);
  const issues = parseIssuesJson(row.issues_json);
  return {
    id: row.id,
    projectId: row.project_id,
    chaptersHash: row.chapters_hash,
    graph: envelope.graph,
    issues,
    chapters: envelope.chapters,
    stats: envelope.stats,
    createdAt: row.created_at,
  };
}

export function saveCoherenceRun(run: CoherenceRunRecord): CoherenceRunRecord {
  const db = getProjectsDb();
  const graphEnvelope = JSON.stringify({
    nodes: run.graph.nodes,
    edges: run.graph.edges,
    chapters: run.chapters,
    stats: run.stats,
  });
  const issuesJson = JSON.stringify(run.issues);

  runCoherenceTransaction(db, () => {
    db.prepare(
      `INSERT INTO project_coherence_runs (
        id, project_id, chapters_hash, graph_json, issues_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        chapters_hash = excluded.chapters_hash,
        graph_json = excluded.graph_json,
        issues_json = excluded.issues_json,
        created_at = excluded.created_at`,
    ).run(run.id, run.projectId, run.chaptersHash, graphEnvelope, issuesJson, run.createdAt);

    // Keep storage bounded to the 12 most recent coherence runs per project
    db.prepare(
      `DELETE FROM project_coherence_runs
       WHERE project_id = ?
         AND id NOT IN (
           SELECT id FROM project_coherence_runs
           WHERE project_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT 12
         )`,
    ).run(run.projectId, run.projectId);
  });

  return run;
}

export function getLatestCoherenceRunByProject(projectId: string): CoherenceRunRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, project_id, chapters_hash, graph_json, issues_json, created_at
       FROM project_coherence_runs
       WHERE project_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(projectId) as CoherenceRunRow | undefined;
  return row ? rowToCoherenceRunRecord(row) : null;
}

export function getCoherenceRunById(runId: string): CoherenceRunRecord | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, project_id, chapters_hash, graph_json, issues_json, created_at
       FROM project_coherence_runs
       WHERE id = ?
       LIMIT 1`,
    )
    .get(runId) as CoherenceRunRow | undefined;
  return row ? rowToCoherenceRunRecord(row) : null;
}

export function listCoherenceRunsByProject(
  projectId: string,
  limit = 10,
): CoherenceRunRecord[] {
  const db = getProjectsDb();
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT id, project_id, chapters_hash, graph_json, issues_json, created_at
       FROM project_coherence_runs
       WHERE project_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(projectId, safeLimit) as unknown as CoherenceRunRow[];
  return rows.map(rowToCoherenceRunRecord);
}

export function updateCoherenceIssueStatus(
  runId: string,
  issueId: string,
  update: { status: CoherenceIssueStatus; resolvedNote?: string },
): { run: CoherenceRunRecord; issue: CoherenceIssue } | null {
  const db = getProjectsDb();
  return runCoherenceTransaction(db, () => {
    const row = db
      .prepare(
        `SELECT id, project_id, chapters_hash, graph_json, issues_json, created_at
         FROM project_coherence_runs
         WHERE id = ?
         LIMIT 1`,
      )
      .get(runId) as CoherenceRunRow | undefined;
    if (!row) return null;

    const record = rowToCoherenceRunRecord(row);
    const idx = record.issues.findIndex((item) => item.id === issueId);
    if (idx === -1) return null;

    const now = Date.now();
    const existing = record.issues[idx];
    const updatedIssue: CoherenceIssue = {
      ...existing,
      status: update.status,
      resolvedNote:
        update.resolvedNote !== undefined ? update.resolvedNote : existing.resolvedNote,
      updatedAt: now,
    };

    const nextIssues = [...record.issues];
    nextIssues[idx] = updatedIssue;

    db.prepare(
      `UPDATE project_coherence_runs
       SET issues_json = ?
       WHERE id = ?`,
    ).run(JSON.stringify(nextIssues), runId);

    return {
      run: {
        ...record,
        issues: nextIssues,
      },
      issue: updatedIssue,
    };
  });
}

export function deleteCoherenceRunsByProject(projectId: string): number {
  const db = getProjectsDb();
  const res = db
    .prepare('DELETE FROM project_coherence_runs WHERE project_id = ?')
    .run(projectId);
  return Number(res.changes ?? 0);
}
