/**
 * Parameterized SQLite persistence for Custom CSL 1.0.2 Citation Styles
 * and per-session Writing Word-Count Goals.
 */

import { getProjectsDb } from './projectsDb';
import {
  DEFAULT_CUSTOM_CSL_RULES,
  type CustomCslCitationMode,
  type CustomCslParsedRules,
  type CustomCslStyleRecord,
} from '../src/council/cslCustomRules';
import {
  registerCustomCslStyle,
  registerCustomCslStyles,
  unregisterCustomCslStyle,
} from '../src/council/cslFormatter';
import type { ParsedCustomCslUpload } from './engine/customCslParser';

interface CustomCslRow {
  id: string;
  title: string;
  short_title: string;
  category: string;
  citation_mode: string;
  csl_xml: string;
  parsed_rules_json: string;
  content_hash: string;
  created_at: number;
}

function parseRulesJson(raw: string | null | undefined): CustomCslParsedRules {
  if (!raw) return { ...DEFAULT_CUSTOM_CSL_RULES };
  try {
    const parsed = JSON.parse(raw) as Partial<CustomCslParsedRules>;
    if (parsed && typeof parsed === 'object') {
      return {
        ...DEFAULT_CUSTOM_CSL_RULES,
        ...parsed,
      };
    }
  } catch {
    // fallback to defaults
  }
  return { ...DEFAULT_CUSTOM_CSL_RULES };
}

function mapCustomCslRow(row: CustomCslRow): CustomCslStyleRecord {
  const mode = (
    row.citation_mode === 'numeric' ||
    row.citation_mode === 'superscript' ||
    row.citation_mode === 'author-page'
      ? row.citation_mode
      : 'author-date'
  ) as CustomCslCitationMode;

  return {
    id: row.id,
    title: row.title,
    shortTitle: row.short_title,
    category: row.category || 'custom',
    citationMode: mode,
    rules: parseRulesJson(row.parsed_rules_json),
    contentHash: row.content_hash,
    createdAt: Number(row.created_at),
  };
}

export function listCustomCslStyles(): CustomCslStyleRecord[] {
  const db = getProjectsDb();
  const rows = db
    .prepare(
      `SELECT id, title, short_title, category, citation_mode, csl_xml, parsed_rules_json, content_hash, created_at
       FROM custom_csl_styles
       ORDER BY created_at DESC`,
    )
    .all() as unknown as CustomCslRow[];
  return rows.map(mapCustomCslRow);
}

export function getCustomCslStyleById(id: string): (CustomCslStyleRecord & { cslXml: string }) | null {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT id, title, short_title, category, citation_mode, csl_xml, parsed_rules_json, content_hash, created_at
       FROM custom_csl_styles
       WHERE id = ?`,
    )
    .get(id) as unknown as CustomCslRow | undefined;
  if (!row) return null;
  return {
    ...mapCustomCslRow(row),
    cslXml: row.csl_xml,
  };
}

export function upsertCustomCslStyle(
  parsed: ParsedCustomCslUpload,
): { style: CustomCslStyleRecord; created: boolean } {
  const db = getProjectsDb();
  const existing = db
    .prepare(
      `SELECT id, title, short_title, category, citation_mode, csl_xml, parsed_rules_json, content_hash, created_at
       FROM custom_csl_styles
       WHERE content_hash = ?`,
    )
    .get(parsed.contentHash) as unknown as CustomCslRow | undefined;

  if (existing) {
    const mapped = mapCustomCslRow(existing);
    registerCustomCslStyle(mapped);
    return { style: mapped, created: false };
  }

  const now = Date.now();
  db.prepare(
    `INSERT INTO custom_csl_styles (
       id, title, short_title, category, citation_mode, csl_xml, parsed_rules_json, content_hash, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    parsed.id,
    parsed.title,
    parsed.shortTitle,
    parsed.category,
    parsed.citationMode,
    parsed.normalizedXml,
    JSON.stringify(parsed.rules),
    parsed.contentHash,
    now,
  );

  const style: CustomCslStyleRecord = {
    id: parsed.id,
    title: parsed.title,
    shortTitle: parsed.shortTitle,
    category: parsed.category,
    citationMode: parsed.citationMode,
    rules: parsed.rules,
    contentHash: parsed.contentHash,
    createdAt: now,
  };
  registerCustomCslStyle(style);
  return { style, created: true };
}

export function deleteCustomCslStyle(id: string): boolean {
  const db = getProjectsDb();
  const result = db.prepare(`DELETE FROM custom_csl_styles WHERE id = ?`).run(id);
  unregisterCustomCslStyle(id);
  return Number(result.changes ?? 0) > 0;
}

export function hydrateCustomCslStylesIntoFormatter(): CustomCslStyleRecord[] {
  const styles = listCustomCslStyles();
  registerCustomCslStyles(styles);
  return styles;
}

// ── Per-Session Word-Count Goal Persistence ──────────────────────────────────

export interface SessionWritingGoalRecord {
  sessionId: string;
  targetWords: number;
  updatedAt: number;
}

export function getSessionWritingGoal(sessionId: string): SessionWritingGoalRecord {
  const db = getProjectsDb();
  const row = db
    .prepare(
      `SELECT session_id, target_words, updated_at
       FROM session_writing_goals
       WHERE session_id = ?`,
    )
    .get(sessionId) as unknown as
    | { session_id: string; target_words: number; updated_at: number }
    | undefined;
  if (!row) {
    return { sessionId, targetWords: 0, updatedAt: 0 };
  }
  return {
    sessionId: row.session_id,
    targetWords: Math.max(0, Number(row.target_words ?? 0)),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function setSessionWritingGoal(
  sessionId: string,
  targetWords: number,
): SessionWritingGoalRecord {
  const db = getProjectsDb();
  const cleanTarget = Math.max(0, Math.min(2_000_000, Math.round(targetWords)));
  const now = Date.now();
  db.prepare(
    `INSERT INTO session_writing_goals (session_id, target_words, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       target_words = excluded.target_words,
       updated_at = excluded.updated_at`,
  ).run(sessionId, cleanTarget, now);
  return {
    sessionId,
    targetWords: cleanTarget,
    updatedAt: now,
  };
}
