import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type EmbargoClassification =
  | 'on_record'
  | 'on_background'
  | 'off_record'
  | 'embargoed';

export interface EmbargoSegmentInput {
  id: string;
  classification: EmbargoClassification;
  text: string;
  speaker?: string;
  sourceLabel?: string;
  /** Optional ISO-8601 date string; if in the future, an embargoed segment is still active. */
  embargoUntil?: string | null;
}

export interface EmbargoViolation {
  segmentId: string;
  classification: 'off_record' | 'embargoed';
  reason: string;
  matchedExcerpt: string;
  speaker?: string;
  sourceLabel?: string;
  embargoUntil?: string | null;
}

export interface EmbargoGateResult {
  allowed: boolean;
  violations: EmbargoViolation[];
  checkedSegmentCount: number;
}

export class EmbargoExportError extends Error {
  readonly code = 'ERR_EMBARGO_EXPORT_BLOCKED';
  readonly violations: EmbargoViolation[];

  constructor(message: string, violations: EmbargoViolation[]) {
    super(message);
    this.name = 'EmbargoExportError';
    this.violations = violations;
  }
}

export const RAW_AUDIO_EXTENSIONS = new Set<string>([
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.webm',
  '.flac',
  '.aif',
  '.aiff',
  '.wma',
  '.amr',
  '.caf',
]);

const SENSITIVE_AUDIO_DIR_RE = /(?:^|\/)(?:interviews?\/audio|audio|recordings?|voice-memos?)\//i;
const EXPLICIT_OFF_RECORD_MARKER_RE = /\[\s*(?:OFF[_\s-]?RECORD|DO[_\s-]?NOT[_\s-]?PUBLISH|EMBARGOED)\s*\]/gi;

/**
 * Returns true if a relative artifact path or MIME type represents a raw interview
 * audio file that MUST be excluded from unencrypted backups and portable bundles.
 */
export function isRawAudioArtifactPath(relPath: string, mimeType?: string): boolean {
  if (mimeType && /^audio\//i.test(mimeType.trim())) {
    return true;
  }
  const normalized = relPath.replace(/\\/g, '/').trim();
  if (!normalized) return false;
  const ext = path.extname(normalized).toLowerCase();
  if (RAW_AUDIO_EXTENSIONS.has(ext)) {
    return true;
  }
  if (SENSITIVE_AUDIO_DIR_RE.test(normalized)) {
    return true;
  }
  return false;
}

function normalizeForQuoteMatch(raw: string): string {
  return raw
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[^a-z0-9\s']/gi, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWords(normalized: string): string[] {
  if (!normalized) return [];
  return normalized.split(' ').filter((w) => w.length > 0);
}

function isSegmentActiveEmbargo(segment: EmbargoSegmentInput, nowMs: number): boolean {
  if (segment.classification === 'off_record') return true;
  if (segment.classification === 'embargoed') {
    if (!segment.embargoUntil) return true;
    const untilMs = Date.parse(segment.embargoUntil);
    if (!Number.isFinite(untilMs)) return true;
    return untilMs > nowMs;
  }
  return false;
}

/**
 * Deterministically scans an exportable manuscript against off-record and actively
 * embargoed source/interview segments (0 LLM tokens).
 *
 * Catches:
 * 1. Explicit `[OFF_RECORD]` / `[EMBARGOED]` markers left in manuscript text.
 * 2. Exact normalized substring matches (>= 4 words or >= 24 chars).
 * 3. Sliding 6-word n-gram overlap (catches excerpted or lightly edited off-record quotes).
 */
export function checkManuscriptEmbargoGate(
  markdown: string,
  segments: ReadonlyArray<EmbargoSegmentInput>,
  options?: { nowMs?: number; minNgramWords?: number },
): EmbargoGateResult {
  const nowMs = options?.nowMs ?? Date.now();
  const minNgramWords = Math.max(4, Math.min(12, Math.floor(options?.minNgramWords ?? 6)));
  const violations: EmbargoViolation[] = [];

  if (!markdown || !markdown.trim()) {
    return { allowed: true, violations: [], checkedSegmentCount: 0 };
  }

  // 1. Explicit inline embargo/off-record markers
  EXPLICIT_OFF_RECORD_MARKER_RE.lastIndex = 0;
  let markerMatch: RegExpExecArray | null;
  while ((markerMatch = EXPLICIT_OFF_RECORD_MARKER_RE.exec(markdown)) !== null) {
    const start = Math.max(0, markerMatch.index - 24);
    const end = Math.min(markdown.length, markerMatch.index + markerMatch[0].length + 40);
    violations.push({
      segmentId: `marker-${markerMatch.index}`,
      classification: /embargo/i.test(markerMatch[0]) ? 'embargoed' : 'off_record',
      reason: `Explicit ${markerMatch[0]} marker found in export manuscript.`,
      matchedExcerpt: markdown.slice(start, end).trim(),
    });
  }

  // Build normalized manuscript word sequence + n-gram index once for O(n) scanning
  const normDoc = normalizeForQuoteMatch(markdown);
  const docWords = tokenizeWords(normDoc);
  const docNgrams = new Set<string>();
  if (docWords.length >= minNgramWords) {
    for (let i = 0; i <= docWords.length - minNgramWords; i += 1) {
      docNgrams.add(docWords.slice(i, i + minNgramWords).join(' '));
    }
  }

  let checkedSegmentCount = 0;
  for (const seg of segments) {
    if (!isSegmentActiveEmbargo(seg, nowMs)) continue;
    checkedSegmentCount += 1;

    const normSeg = normalizeForQuoteMatch(seg.text);
    const segWords = tokenizeWords(normSeg);
    if (segWords.length < 4) continue;

    // Exact normalized substring check
    if (normSeg.length >= 24 && normDoc.includes(normSeg)) {
      violations.push({
        segmentId: seg.id,
        classification: seg.classification === 'embargoed' ? 'embargoed' : 'off_record',
        reason:
          seg.classification === 'embargoed'
            ? `Actively embargoed quote leaked into export manuscript${seg.embargoUntil ? ` (embargoed until ${seg.embargoUntil})` : ''}.`
            : 'Off-record quote leaked verbatim into export manuscript.',
        matchedExcerpt: seg.text.trim().slice(0, 180),
        speaker: seg.speaker,
        sourceLabel: seg.sourceLabel,
        embargoUntil: seg.embargoUntil ?? null,
      });
      continue;
    }

    // Sliding n-gram overlap check (catches partial excerpts of off-record transcripts)
    if (segWords.length >= minNgramWords && docNgrams.size > 0) {
      let matchedGram: string | null = null;
      for (let i = 0; i <= segWords.length - minNgramWords; i += 1) {
        const gram = segWords.slice(i, i + minNgramWords).join(' ');
        if (docNgrams.has(gram)) {
          matchedGram = gram;
          break;
        }
      }
      if (matchedGram) {
        violations.push({
          segmentId: seg.id,
          classification: seg.classification === 'embargoed' ? 'embargoed' : 'off_record',
          reason:
            seg.classification === 'embargoed'
              ? `Excerpt from actively embargoed segment matched (${minNgramWords}+ consecutive words).`
              : `Excerpt from off-record segment leaked into export manuscript (${minNgramWords}+ consecutive words).`,
          matchedExcerpt: matchedGram,
          speaker: seg.speaker,
          sourceLabel: seg.sourceLabel,
          embargoUntil: seg.embargoUntil ?? null,
        });
      }
    }
  }

  return {
    allowed: violations.length === 0,
    violations,
    checkedSegmentCount,
  };
}

/**
 * Throws an `EmbargoExportError` if any off-record or actively embargoed quote
 * appears in the manuscript.
 */
export function assertEmbargoExportAllowed(
  markdown: string,
  segments: ReadonlyArray<EmbargoSegmentInput>,
  options?: { nowMs?: number; minNgramWords?: number },
): void {
  const result = checkManuscriptEmbargoGate(markdown, segments, options);
  if (!result.allowed) {
    const summary = result.violations
      .slice(0, 3)
      .map((v) => `[${v.classification}] ${v.reason}`)
      .join(' ');
    throw new EmbargoExportError(
      `Export blocked by Embargo Gate (${result.violations.length} violation${result.violations.length === 1 ? '' : 's'}): ${summary}`,
      result.violations,
    );
  }
}

/**
 * Determines whether a structured DB row represents an off-record or actively embargoed record.
 */
export function isSensitiveOffRecordRow(
  row: Record<string, unknown>,
  nowMs: number = Date.now(),
): boolean {
  const fieldsToInspect = [
    row.classification,
    row.embargo_status,
    row.attribution_status,
    row.record_status,
    row.tag,
  ];

  for (const raw of fieldsToInspect) {
    if (typeof raw !== 'string') continue;
    const lower = raw.trim().toLowerCase();
    if (lower === 'off_record' || lower === 'off-record') {
      return true;
    }
    if (lower === 'embargoed') {
      const until = typeof row.embargo_until === 'string' ? Date.parse(row.embargo_until) : NaN;
      if (!Number.isFinite(until) || until > nowMs) {
        return true;
      }
    }
  }

  // Also check explicit off-record flag in text/metadata columns
  const textCandidates = [row.text, row.source_verbatim, row.metadata_json];
  for (const val of textCandidates) {
    if (typeof val !== 'string') continue;
    if (/"classification"\s*:\s*"off_record"/i.test(val)) return true;
    if (/\[\s*OFF[_\s-]?RECORD\s*\]/i.test(val)) return true;
  }

  return false;
}

/**
 * Filters out `off_record` and actively embargoed rows when building unencrypted exports.
 */
export function filterSensitiveRowsForExport(
  rows: ReadonlyArray<Record<string, unknown>>,
  options?: { includeSensitive?: boolean; nowMs?: number },
): {
  keptRows: Array<Record<string, unknown>>;
  excludedCount: number;
  excludedIds: string[];
} {
  if (options?.includeSensitive) {
    return { keptRows: [...rows], excludedCount: 0, excludedIds: [] };
  }
  const nowMs = options?.nowMs ?? Date.now();
  const keptRows: Array<Record<string, unknown>> = [];
  const excludedIds: string[] = [];

  for (const row of rows) {
    if (isSensitiveOffRecordRow(row, nowMs)) {
      excludedIds.push(String(row.id ?? 'unknown'));
    } else {
      keptRows.push(row);
    }
  }

  return {
    keptRows,
    excludedCount: excludedIds.length,
    excludedIds,
  };
}

/**
 * Strips `off_record` rows from a temporary staged copy of `projects.db` before
 * packaging an unencrypted backup archive, then runs `VACUUM` so scrubbed text
 * does not linger in SQLite freelist pages. Never modifies the live database.
 */
export function sanitizeProjectsDbSnapshotForUnencryptedBackup(
  stagedDbPath: string,
): { removedRows: number; scrubbedTables: string[] } {
  const db = new DatabaseSync(stagedDbPath);
  let removedRows = 0;
  const scrubbedTables: string[] = [];

  try {
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    const tableSet = new Set(tables);

    // 1. Optional interview_segments table (if present)
    if (tableSet.has('interview_segments')) {
      const cols = (
        db.prepare('PRAGMA table_info("interview_segments")').all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (cols.includes('classification')) {
        const res = db
          .prepare(
            "DELETE FROM interview_segments WHERE LOWER(classification) IN ('off_record', 'off-record', 'embargoed', 'do_not_publish')",
          )
          .run();
        const ch = Number(res.changes ?? 0);
        if (ch > 0) {
          removedRows += ch;
          scrubbedTables.push('interview_segments');
        }
      }
    }

    // 2. library_notes rows containing explicit off-record, do-not-publish, or embargo markers
    if (tableSet.has('library_notes')) {
      const res = db
        .prepare(
          `DELETE FROM library_notes WHERE
             UPPER(COALESCE(text, '')) LIKE '%[OFF_RECORD]%'
             OR UPPER(COALESCE(text, '')) LIKE '%[OFF-RECORD]%'
             OR UPPER(COALESCE(text, '')) LIKE '%[OFF RECORD]%'
             OR UPPER(COALESCE(text, '')) LIKE '%[DO_NOT_PUBLISH]%'
             OR UPPER(COALESCE(text, '')) LIKE '%[DO NOT PUBLISH]%'
             OR UPPER(COALESCE(text, '')) LIKE '%[EMBARGOED]%'
             OR UPPER(COALESCE(source_verbatim, '')) LIKE '%[OFF_RECORD]%'
             OR UPPER(COALESCE(source_verbatim, '')) LIKE '%[OFF-RECORD]%'
             OR UPPER(COALESCE(source_verbatim, '')) LIKE '%[OFF RECORD]%'
             OR UPPER(COALESCE(source_verbatim, '')) LIKE '%[DO_NOT_PUBLISH]%'
             OR UPPER(COALESCE(source_verbatim, '')) LIKE '%[DO NOT PUBLISH]%'
             OR UPPER(COALESCE(source_verbatim, '')) LIKE '%[EMBARGOED]%'`,
        )
        .run();
      const ch = Number(res.changes ?? 0);
      if (ch > 0) {
        removedRows += ch;
        scrubbedTables.push('library_notes');
      }
    }

    // 3. Always exclude transient L2 cache rows? No — keep cache or let VACUUM compact scrubbed pages
    if (removedRows > 0) {
      db.exec('VACUUM;');
    }
  } finally {
    db.close();
  }

  return { removedRows, scrubbedTables };
}
