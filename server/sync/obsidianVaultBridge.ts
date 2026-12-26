import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeSha256,
  getLibraryDb,
  invalidateVectorCache,
  listLibraryDocuments,
  normalizeTags,
  runLibraryDbTransaction,
  type LibraryDocumentFull,
  type PdfAnnotationRecord,
} from '../libraryDb';
import {
  CanonicalIdentityRegistry,
  generateCitekey,
  normalizeArxivId,
  normalizeDoi,
  normalizePmid,
  normalizeYear,
  normalizeZoteroKey,
} from './canonicalKey';
import { listZoteroSyncStates } from './zoteroTwoWaySync';
import { resolveSafeChildPath } from '../fsAtomic';
import type { EvidenceRecord } from '../../src/council/types';

export const OBSIDIAN_MANAGED_START = '%% COUNCIL:SYNC:START %%';
export const OBSIDIAN_MANAGED_END = '%% COUNCIL:SYNC:END %%';

export interface ObsidianFrontmatter {
  canonical_key?: string;
  citekey?: string;
  doi?: string;
  pmid?: string;
  arxiv_id?: string;
  zotero_key?: string;
  council_doc_id?: string;
  title?: string;
  year?: number | null;
  venue?: string;
  authors?: string[];
  tags?: string[];
  [key: string]: unknown;
}

export interface ParsedObsidianAnnotation {
  id?: string;
  page: number;
  color: string;
  quote: string;
  note: string;
}

export interface ParsedObsidianNote {
  filePath: string;
  frontmatter: ObsidianFrontmatter;
  body: string;
  manualNotesBefore: string;
  manualNotesAfter: string;
  managedBlock: string | null;
  annotations: ParsedObsidianAnnotation[];
  wikilinks: string[];
}

export interface ObsidianManuscriptInput {
  id: string;
  title: string;
  markdown: string;
  citekeys?: string[];
}

export interface ObsidianManuscriptSynced {
  id: string;
  title: string;
  filePath: string;
  markdown: string;
  importedEdits: boolean;
}

export interface ObsidianVaultSyncOptions {
  vaultDir: string;
  literatureSubdir?: string;
  manuscriptsSubdir?: string;
  sourcesSubdir?: string;
  direction?: 'bidirectional' | 'export' | 'import';
  councilId?: string | null;
  collectionId?: string | null;
  manuscripts?: ObsidianManuscriptInput[];
  evidence?: EvidenceRecord[];
}

export interface ObsidianVaultSyncResult {
  ok: true;
  vaultDir: string;
  literatureDir: string;
  sourcesExported: number;
  direction: 'bidirectional' | 'export' | 'import';
  notesExportedNew: number;
  notesExportedUpdated: number;
  notesUnchanged: number;
  notesImportedNew: number;
  notesImportedUpdated: number;
  annotationsImported: number;
  manuscriptsSynced: ObsidianManuscriptSynced[];
  duplicatesPrevented: number;
  totalCanonicalKeys: number;
  syncedAt: string;
}

function escapeYamlScalar(value: string): string {
  if (
    value === '' ||
    /[:#[\]{}&*!|>'"%@`,?]/.test(value) ||
    /^\s|\s$/.test(value) ||
    /^(true|false|null|yes|no|on|off|\d+(\.\d+)?)$/i.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function serializeObsidianFrontmatter(fm: ObsidianFrontmatter): string {
  const lines: string[] = ['---'];
  const orderedKeys = [
    'canonical_key',
    'citekey',
    'doi',
    'pmid',
    'arxiv_id',
    'zotero_key',
    'council_doc_id',
    'title',
    'year',
    'venue',
    'authors',
    'tags',
  ];
  const handled = new Set<string>();

  const emitKey = (key: string, val: unknown) => {
    if (val === undefined || val === null || val === '') return;
    if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of val) {
          lines.push(`  - ${escapeYamlScalar(String(item))}`);
        }
      }
      return;
    }
    if (typeof val === 'number' || typeof val === 'boolean') {
      lines.push(`${key}: ${String(val)}`);
      return;
    }
    lines.push(`${key}: ${escapeYamlScalar(String(val))}`);
  };

  for (const key of orderedKeys) {
    handled.add(key);
    emitKey(key, fm[key]);
  }
  for (const [key, val] of Object.entries(fm)) {
    if (handled.has(key)) continue;
    emitKey(key, val);
  }
  lines.push('---');
  return lines.join('\n');
}

export function parseObsidianFrontmatter(markdown: string): {
  frontmatter: ObsidianFrontmatter;
  body: string;
} {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: markdown };
  }
  const rawYaml = match[1];
  const body = match[2];
  const frontmatter: ObsidianFrontmatter = {};
  const lines = rawYaml.split(/\r?\n/);

  let currentListKey: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;

    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && currentListKey) {
      const existing = Array.isArray(frontmatter[currentListKey])
        ? (frontmatter[currentListKey] as string[])
        : [];
      existing.push(unquoteYamlScalar(listMatch[1]));
      frontmatter[currentListKey] = existing;
      continue;
    }

    currentListKey = null;
    const kvMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) continue;

    const key = kvMatch[1];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const rawValue = kvMatch[2].trim();

    if (rawValue === '') {
      currentListKey = key;
      frontmatter[key] = [];
      continue;
    }

    if (rawValue === '[]') {
      frontmatter[key] = [];
      continue;
    }

    if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      const inner = rawValue.slice(1, -1).trim();
      frontmatter[key] = inner
        ? inner
            .split(',')
            .map((part) => unquoteYamlScalar(part))
            .filter(Boolean)
        : [];
      continue;
    }

    const unquoted = unquoteYamlScalar(rawValue);
    if (key === 'year') {
      const parsedYear = normalizeYear(unquoted);
      frontmatter.year = parsedYear;
    } else {
      frontmatter[key] = unquoted;
    }
  }

  return { frontmatter, body };
}

function splitManagedSection(body: string): {
  before: string;
  managed: string | null;
  after: string;
} {
  const startIdx = body.indexOf(OBSIDIAN_MANAGED_START);
  const endIdx = body.indexOf(OBSIDIAN_MANAGED_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return { before: body, managed: null, after: '' };
  }
  const before = body.slice(0, startIdx);
  const managed = body.slice(startIdx + OBSIDIAN_MANAGED_START.length, endIdx);
  const after = body.slice(endIdx + OBSIDIAN_MANAGED_END.length);
  return { before, managed, after };
}

export function parseAnnotationCallouts(markdown: string): ParsedObsidianAnnotation[] {
  const annotations: ParsedObsidianAnnotation[] = [];
  const lines = markdown.split(/\r?\n/);

  let i = 0;
  while (i < lines.length) {
    const headerMatch = lines[i].match(
      /^>\s*\[!(quote|note|highlight)\]\s*(?:Page\s+(\d+))?(?:\s*\(([^)]+)\))?/i,
    );
    if (!headerMatch) {
      i += 1;
      continue;
    }
    const page = headerMatch[2] ? Math.max(1, Number.parseInt(headerMatch[2], 10)) : 1;
    const color = (headerMatch[3] ?? 'yellow').trim().toLowerCase();
    const quoteLines: string[] = [];
    const noteLines: string[] = [];
    let annId: string | undefined;
    let inNote = false;
    i += 1;

    while (i < lines.length && lines[i].startsWith('>')) {
      const content = lines[i].replace(/^>\s?/, '');
      const idMatch = content.match(/^%%\s*council-ann-id:\s*([A-Za-z0-9_-]+)\s*%%$/);
      if (idMatch) {
        annId = idMatch[1];
        i += 1;
        continue;
      }
      const notePrefixMatch = content.match(/^Note:\s*(.*)$/i);
      if (notePrefixMatch) {
        inNote = true;
        if (notePrefixMatch[1].trim()) {
          noteLines.push(notePrefixMatch[1].trim());
        }
        i += 1;
        continue;
      }
      if (inNote) {
        if (content.trim()) noteLines.push(content.trim());
      } else if (content.trim()) {
        quoteLines.push(content.trim());
      }
      i += 1;
    }

    const quote = quoteLines.join(' ').trim();
    const note = noteLines.join(' ').trim();
    if (quote || note) {
      annotations.push({ id: annId, page, color, quote, note });
    }
  }

  return annotations;
}

export function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  let match: RegExpExecArray | null = regex.exec(markdown);
  while (match) {
    const target = match[1].trim();
    if (target) links.add(target);
    match = regex.exec(markdown);
  }
  return Array.from(links).sort();
}

export function parseObsidianLiteratureNote(
  filePath: string,
  content: string,
): ParsedObsidianNote {
  const { frontmatter, body } = parseObsidianFrontmatter(content);
  const split = splitManagedSection(body);
  const annotations = parseAnnotationCallouts(body);
  const wikilinks = extractWikilinks(body);

  return {
    filePath,
    frontmatter,
    body,
    manualNotesBefore: split.before,
    manualNotesAfter: split.after,
    managedBlock: split.managed,
    annotations,
    wikilinks,
  };
}

function buildManagedSectionMarkdown(params: {
  doc: LibraryDocumentFull;
  citekey: string;
  canonicalKey: string;
  annotations: PdfAnnotationRecord[];
  relatedCitekeys?: string[];
}): string {
  const { doc, citekey, canonicalKey, annotations, relatedCitekeys } = params;
  const lines: string[] = [OBSIDIAN_MANAGED_START];
  lines.push(`# ${doc.title}`);
  lines.push('');

  const metaItems: string[] = [];
  if (doc.authors.length > 0) metaItems.push(`- **Authors**: ${doc.authors.join(', ')}`);
  if (doc.year) metaItems.push(`- **Year**: ${doc.year}`);
  if (doc.venue) metaItems.push(`- **Venue**: ${doc.venue}`);
  if (doc.doi) metaItems.push(`- **DOI**: ${doc.doi}`);
  metaItems.push(`- **Citekey**: \`@${citekey}\``);
  metaItems.push(`- **Canonical Key**: \`${canonicalKey}\``);
  lines.push(...metaItems);
  lines.push('');

  if (doc.executiveSummary?.trim()) {
    lines.push('## Summary');
    lines.push('');
    lines.push(doc.executiveSummary.trim());
    lines.push('');
  }

  const tagWikilinks = normalizeTags(doc.tags).map((t) => `[[${t}]]`);
  const peerWikilinks = (relatedCitekeys ?? []).map((ck) => `[[${ck}]]`);
  const allLinks = Array.from(new Set([...tagWikilinks, ...peerWikilinks]));
  if (allLinks.length > 0) {
    lines.push('## Links');
    lines.push('');
    lines.push(allLinks.join(' '));
    lines.push('');
  }

  if (annotations.length > 0) {
    lines.push('## Annotations');
    lines.push('');
    for (const ann of annotations) {
      lines.push(`> [!quote] Page ${ann.page} (${ann.color})`);
      if (ann.quote.trim()) {
        for (const qLine of ann.quote.trim().split(/\r?\n/)) {
          lines.push(`> ${qLine}`);
        }
      }
      if (ann.note.trim()) {
        lines.push('>');
        lines.push(`> Note: ${ann.note.trim().replace(/\r?\n+/g, ' ')}`);
      }
      lines.push(`> %% council-ann-id: ${ann.id} %%`);
      lines.push('');
    }
  }

  lines.push(OBSIDIAN_MANAGED_END);
  return lines.join('\n');
}

export function renderObsidianLiteratureNote(params: {
  doc: LibraryDocumentFull;
  canonicalKey: string;
  citekey: string;
  zoteroKey?: string;
  annotations: PdfAnnotationRecord[];
  existingNote?: ParsedObsidianNote | null;
  relatedCitekeys?: string[];
}): string {
  const { doc, canonicalKey, citekey, zoteroKey, annotations, existingNote, relatedCitekeys } = params;
  const frontmatter: ObsidianFrontmatter = {
    ...(existingNote?.frontmatter ?? {}),
    canonical_key: canonicalKey,
    citekey,
    doi: normalizeDoi(doc.doi) ?? undefined,
    pmid: normalizePmid(doc.pmid) ?? undefined,
    arxiv_id: normalizeArxivId(doc.arxivId) ?? undefined,
    zotero_key: normalizeZoteroKey(zoteroKey ?? existingNote?.frontmatter.zotero_key) ?? undefined,
    council_doc_id: doc.id,
    title: doc.title,
    year: doc.year ?? null,
    venue: doc.venue ?? undefined,
    authors: doc.authors,
    tags: normalizeTags(doc.tags),
  };

  const fmText = serializeObsidianFrontmatter(frontmatter);
  const managedText = buildManagedSectionMarkdown({
    doc,
    citekey,
    canonicalKey,
    annotations,
    relatedCitekeys,
  });

  if (existingNote) {
    if (existingNote.managedBlock !== null) {
      const before = existingNote.manualNotesBefore.trim();
      const after = existingNote.manualNotesAfter.trim();
      const segments = [fmText];
      if (before) segments.push(before);
      segments.push(managedText);
      if (after) segments.push(after);
      return `${segments.join('\n\n')}\n`;
    }
    const manualBody = existingNote.body.trim();
    if (manualBody) {
      return `${fmText}\n\n${managedText}\n\n${manualBody}\n`;
    }
  }

  return `${fmText}\n\n${managedText}\n`;
}

function listAllAnnotationsGroupedByDocId(): Map<string, PdfAnnotationRecord[]> {
  const db = getLibraryDb();
  const map = new Map<string, PdfAnnotationRecord[]>();
  const rows = db
    .prepare(
      `SELECT id, doc_id, page, rects_json, quote, note, color, tags_json, linked_claim_ids_json, created_at, updated_at
       FROM annotations
       ORDER BY doc_id ASC, page ASC, created_at ASC`,
    )
    .all() as Array<{
    id: string;
    doc_id: string;
    page: number;
    rects_json: string;
    quote: string;
    note: string;
    color: string;
    tags_json: string;
    linked_claim_ids_json: string;
    created_at: string;
    updated_at: string;
  }>;

  for (const row of rows) {
    let rects: PdfAnnotationRecord['rects'] = [];
    let tags: string[] = [];
    let linkedClaimIds: string[] = [];
    try {
      rects = JSON.parse(row.rects_json || '[]');
    } catch {
      rects = [];
    }
    try {
      tags = JSON.parse(row.tags_json || '[]');
    } catch {
      tags = [];
    }
    try {
      linkedClaimIds = JSON.parse(row.linked_claim_ids_json || '[]');
    } catch {
      linkedClaimIds = [];
    }
    const list = map.get(row.doc_id) ?? [];
    list.push({
      id: row.id,
      docId: row.doc_id,
      page: row.page,
      rects,
      quote: row.quote,
      note: row.note,
      color: row.color,
      tags,
      linkedClaimIds,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
    map.set(row.doc_id, list);
  }
  return map;
}

function annotationFingerprint(a: {
  page: number;
  quote: string;
  note: string;
  color: string;
}): string {
  return `${a.page}|${a.quote.trim().replace(/\s+/g, ' ').toLowerCase()}|${a.note.trim().replace(/\s+/g, ' ').toLowerCase()}|${a.color.trim().toLowerCase()}`;
}

function safeNoteFilename(citekey: string): string {
  const cleaned = citekey.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${cleaned || 'note'}.md`;
}

function extractTitleFromNote(note: ParsedObsidianNote): string {
  if (typeof note.frontmatter.title === 'string' && note.frontmatter.title.trim()) {
    return note.frontmatter.title.trim();
  }
  const h1 = note.body.match(/^#\s+(.+)$/m);
  if (h1?.[1]?.trim()) return h1[1].trim();
  return path.basename(note.filePath, '.md');
}

function extractManualNotesText(note: ParsedObsidianNote): string {
  if (note.managedBlock !== null) {
    return [note.manualNotesBefore.trim(), note.manualNotesAfter.trim()].filter(Boolean).join('\n\n');
  }
  return note.body.trim();
}

interface PendingObsidianDocInsert {
  docId: string;
  sha256: string;
  filename: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  pmid: string | null;
  arxivId: string | null;
  sizeBytes: number;
  wordCount: number;
  summary: string;
  tags: string[];
  bodyText: string;
  tokenEstimate: number;
  collectionId: string | null;
  councilId: string | null;
  now: string;
}

interface PendingObsidianDocUpdate {
  docId: string;
  title: string;
  titleChanged: boolean;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  tags: string[];
  now: string;
}

function flushObsidianImportBatch(batch: {
  docInserts: PendingObsidianDocInsert[];
  docUpdates: PendingObsidianDocUpdate[];
  annotations: PdfAnnotationRecord[];
}): void {
  if (
    batch.docInserts.length === 0 &&
    batch.docUpdates.length === 0 &&
    batch.annotations.length === 0
  ) {
    return;
  }

  runLibraryDbTransaction((db) => {
    if (batch.docInserts.length > 0) {
      const insertDoc = db.prepare(
        `INSERT INTO documents (
          id, sha256, filename, file_path, title, authors_json, year, venue, doi, arxiv_id, pmid, source_url,
          kind, mime_type, size_bytes, page_count, word_count, executive_summary, key_points_json,
          entities_json, tags_json, ocr_engine, embedding_model, status, error_message, created_at, updated_at
        ) VALUES (
          ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL,
          'markdown', 'text/markdown', ?, 1, ?, ?, '[]',
          '[]', ?, 'local-parser', 'bm25-lexical', 'ready', NULL, ?, ?
        )
        ON CONFLICT(id) DO UPDATE SET
          sha256 = excluded.sha256,
          filename = excluded.filename,
          file_path = COALESCE(excluded.file_path, documents.file_path),
          title = excluded.title,
          authors_json = excluded.authors_json,
          year = excluded.year,
          venue = excluded.venue,
          doi = excluded.doi,
          arxiv_id = excluded.arxiv_id,
          pmid = excluded.pmid,
          source_url = excluded.source_url,
          kind = excluded.kind,
          mime_type = excluded.mime_type,
          size_bytes = excluded.size_bytes,
          page_count = excluded.page_count,
          word_count = excluded.word_count,
          executive_summary = excluded.executive_summary,
          key_points_json = excluded.key_points_json,
          entities_json = excluded.entities_json,
          tags_json = excluded.tags_json,
          ocr_engine = excluded.ocr_engine,
          embedding_model = excluded.embedding_model,
          status = excluded.status,
          error_message = excluded.error_message,
          updated_at = excluded.updated_at`,
      );
      const delPages = db.prepare('DELETE FROM document_pages WHERE doc_id = ?');
      const insPage = db.prepare(
        `INSERT INTO document_pages (doc_id, page_number, heading, text, width, height, word_count, has_tables, has_figures)
         VALUES (?, 1, NULL, ?, NULL, NULL, ?, 0, 0)`,
      );
      const delFts = db.prepare('DELETE FROM document_chunks_fts WHERE doc_id = ?');
      const delChunks = db.prepare('DELETE FROM document_chunks WHERE doc_id = ?');
      const insChunk = db.prepare(
        `INSERT INTO document_chunks (
          id, doc_id, page_number, section_heading, chunk_index, text, token_estimate,
          char_start, char_end, is_table_chunk, bbox_json, embedding_blob, embedding_dim, embedding_model
        ) VALUES (?, ?, 1, 'Obsidian Note', 0, ?, ?, 0, ?, 0, NULL, NULL, 0, NULL)`,
      );
      const insFts = db.prepare(
        `INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text)
         VALUES (?, ?, ?, 'Obsidian Note', ?)`,
      );
      const delTables = db.prepare('DELETE FROM document_tables WHERE doc_id = ?');
      const delMetrics = db.prepare('DELETE FROM document_metrics WHERE doc_id = ?');
      const checkColl = db.prepare('SELECT id FROM collections WHERE id = ?');
      const insColl = db.prepare(
        'INSERT OR IGNORE INTO document_collections (doc_id, collection_id, added_at) VALUES (?, ?, ?)',
      );
      const insCouncil = db.prepare(
        'INSERT OR IGNORE INTO council_documents (council_id, doc_id, linked_at) VALUES (?, ?, ?)',
      );

      for (const d of batch.docInserts) {
        insertDoc.run(
          d.docId,
          d.sha256,
          d.filename,
          d.title,
          JSON.stringify(d.authors),
          d.year,
          d.venue,
          d.doi,
          d.arxivId,
          d.pmid,
          d.sizeBytes,
          d.wordCount,
          d.summary,
          JSON.stringify(d.tags),
          d.now,
          d.now,
        );
        delPages.run(d.docId);
        insPage.run(d.docId, d.bodyText, d.wordCount);
        delFts.run(d.docId);
        delChunks.run(d.docId);
        const chunkId = `${d.docId}#c01`;
        insChunk.run(chunkId, d.docId, d.bodyText, d.tokenEstimate, d.bodyText.length);
        insFts.run(chunkId, d.docId, d.title, d.bodyText);
        delTables.run(d.docId);
        delMetrics.run(d.docId);
        if (d.collectionId && checkColl.get(d.collectionId)) {
          insColl.run(d.docId, d.collectionId, d.now);
        }
        if (d.councilId) {
          insCouncil.run(d.councilId, d.docId, d.now);
        }
      }
    }

    if (batch.docUpdates.length > 0) {
      const updateDoc = db.prepare(
        `UPDATE documents
         SET title = ?, tags_json = ?, authors_json = ?, year = ?, venue = ?, doi = ?, updated_at = ?
         WHERE id = ?`,
      );
      const selectChunks = db.prepare(
        'SELECT id, section_heading, text FROM document_chunks WHERE doc_id = ?',
      );
      const delFts = db.prepare('DELETE FROM document_chunks_fts WHERE doc_id = ?');
      const insFts = db.prepare(
        'INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text) VALUES (?, ?, ?, ?, ?)',
      );

      for (const u of batch.docUpdates) {
        updateDoc.run(
          u.title,
          JSON.stringify(u.tags),
          JSON.stringify(u.authors),
          u.year,
          u.venue,
          u.doi,
          u.now,
          u.docId,
        );
        if (u.titleChanged) {
          const chunks = selectChunks.all(u.docId) as Array<{
            id: string;
            section_heading: string;
            text: string;
          }>;
          delFts.run(u.docId);
          for (const c of chunks) {
            insFts.run(c.id, u.docId, u.title, c.section_heading, c.text);
          }
        }
      }
    }

    if (batch.annotations.length > 0) {
      const insertAnn = db.prepare(
        `INSERT INTO annotations (
          id, doc_id, page, rects_json, quote, note, color, tags_json, linked_claim_ids_json, created_at, updated_at
        ) VALUES (?, ?, ?, '[]', ?, ?, ?, '[]', '[]', ?, ?)`,
      );
      for (const ann of batch.annotations) {
        insertAnn.run(
          ann.id,
          ann.docId,
          ann.page,
          ann.quote,
          ann.note,
          ann.color,
          ann.createdAt,
          ann.updatedAt,
        );
      }
    }
  });

  if (batch.docInserts.length > 0) {
    invalidateVectorCache();
  }
}

function runObsidianCore(
  options: ObsidianVaultSyncOptions,
  fileContents: Array<{ filePath: string; rawContent: string }>,
): {
  resultBase: Omit<ObsidianVaultSyncResult, 'manuscriptsSynced' | 'sourcesExported'>;
  filesToWrite: Array<{ filePath: string; content: string }>;
  literatureDir: string;
  manuscriptsDir: string;
  sourcesDir: string;
} {
  const vaultDir = path.resolve(options.vaultDir);
  const literatureSubdir = options.literatureSubdir ?? 'Literature';
  const manuscriptsSubdir = options.manuscriptsSubdir ?? 'Manuscripts';
  const sourcesSubdir = options.sourcesSubdir ?? 'Sources';
  const direction = options.direction ?? 'bidirectional';
  const literatureDir = resolveSafeChildPath(vaultDir, literatureSubdir);
  const manuscriptsDir = resolveSafeChildPath(vaultDir, manuscriptsSubdir);
  const sourcesDir = resolveSafeChildPath(vaultDir, sourcesSubdir);

  const registry = new CanonicalIdentityRegistry();
  const zoteroStates = listZoteroSyncStates();
  const zoteroKeyByDocId = new Map<string, string>();
  for (const st of zoteroStates) {
    zoteroKeyByDocId.set(st.doc_id, st.zotero_key);
    registry.register({ canonicalKey: st.canonical_key, zoteroKey: st.zotero_key }, st.doc_id);
  }

  const localDocs = listLibraryDocuments();
  const annotationsByDocId = listAllAnnotationsGroupedByDocId();
  const docByCanonical = new Map<string, LibraryDocumentFull>();
  let duplicatesPrevented = 0;

  for (const doc of localDocs) {
    const zoteroKey = zoteroKeyByDocId.get(doc.id);
    const resolved = registry.register(
      {
        doi: doc.doi,
        pmid: doc.pmid,
        arxivId: doc.arxivId,
        zoteroKey,
        title: doc.title,
        year: doc.year,
        sourceUrl: doc.sourceUrl,
      },
      doc.id,
    );
    if (docByCanonical.has(resolved.canonicalKey)) {
      duplicatesPrevented += 1;
      continue;
    }
    docByCanonical.set(resolved.canonicalKey, doc);
  }

  const noteByCanonical = new Map<string, ParsedObsidianNote>();
  const rawContentByPath = new Map<string, string>();

  let notesImportedNew = 0;
  let notesImportedUpdated = 0;
  let annotationsImported = 0;

  const nowIso = new Date().toISOString();
  const importBatch: {
    docInserts: PendingObsidianDocInsert[];
    docUpdates: PendingObsidianDocUpdate[];
    annotations: PdfAnnotationRecord[];
  } = {
    docInserts: [],
    docUpdates: [],
    annotations: [],
  };

  for (const { filePath, rawContent } of fileContents) {
    rawContentByPath.set(filePath, rawContent);
    const parsed = parseObsidianLiteratureNote(filePath, rawContent);
    const noteTitle = extractTitleFromNote(parsed);
    const resolved = registry.register(
      {
        canonicalKey: parsed.frontmatter.canonical_key,
        doi: parsed.frontmatter.doi,
        pmid: parsed.frontmatter.pmid,
        arxivId: parsed.frontmatter.arxiv_id,
        zoteroKey: parsed.frontmatter.zotero_key,
        title: noteTitle,
        year: parsed.frontmatter.year,
      },
      parsed.frontmatter.council_doc_id,
    );

    if (resolved.mergedFromKeys.length > 0) {
      for (const oldKey of resolved.mergedFromKeys) {
        const movedDoc = docByCanonical.get(oldKey);
        if (movedDoc && !docByCanonical.has(resolved.canonicalKey)) {
          docByCanonical.set(resolved.canonicalKey, movedDoc);
          docByCanonical.delete(oldKey);
        }
      }
    }

    if (noteByCanonical.has(resolved.canonicalKey)) {
      duplicatesPrevented += 1;
      continue;
    }
    noteByCanonical.set(resolved.canonicalKey, parsed);

    if (direction === 'export') {
      continue;
    }

    const existingDoc = docByCanonical.get(resolved.canonicalKey);
    const fmAuthors = Array.isArray(parsed.frontmatter.authors)
      ? parsed.frontmatter.authors.map(String).filter(Boolean)
      : [];
    const fmTags = Array.isArray(parsed.frontmatter.tags)
      ? normalizeTags(parsed.frontmatter.tags.map(String))
      : [];
    const fmYear = normalizeYear(parsed.frontmatter.year);
    const fmVenue =
      typeof parsed.frontmatter.venue === 'string' && parsed.frontmatter.venue.trim()
        ? parsed.frontmatter.venue.trim()
        : null;
    const fmDoi = normalizeDoi(parsed.frontmatter.doi);
    const fmPmid = normalizePmid(parsed.frontmatter.pmid);
    const fmArxiv = normalizeArxivId(parsed.frontmatter.arxiv_id);

    if (existingDoc) {
      const mergedTags = normalizeTags([...existingDoc.tags, ...fmTags]);
      const nextAuthors = fmAuthors.length > 0 ? fmAuthors : existingDoc.authors;
      const nextTitle = parsed.frontmatter.title?.trim() || existingDoc.title;
      const nextYear = fmYear ?? existingDoc.year ?? null;
      const nextVenue = fmVenue ?? existingDoc.venue ?? null;
      const nextDoi = fmDoi ?? existingDoc.doi ?? null;

      const metadataChanged =
        nextTitle !== existingDoc.title ||
        nextYear !== (existingDoc.year ?? null) ||
        nextVenue !== (existingDoc.venue ?? null) ||
        nextDoi !== (existingDoc.doi ?? null) ||
        JSON.stringify(nextAuthors) !== JSON.stringify(existingDoc.authors) ||
        JSON.stringify(mergedTags) !== JSON.stringify(normalizeTags(existingDoc.tags));

      if (metadataChanged) {
        importBatch.docUpdates.push({
          docId: existingDoc.id,
          title: nextTitle,
          titleChanged: nextTitle !== existingDoc.title,
          authors: nextAuthors,
          year: nextYear,
          venue: nextVenue,
          doi: nextDoi,
          tags: mergedTags,
          now: nowIso,
        });
        docByCanonical.set(resolved.canonicalKey, {
          ...existingDoc,
          title: nextTitle,
          authors: nextAuthors,
          year: nextYear ?? undefined,
          venue: nextVenue ?? undefined,
          doi: nextDoi ?? undefined,
          tags: mergedTags,
          updatedAt: nowIso,
        });
        notesImportedUpdated += 1;
      }

      const existingAnns = annotationsByDocId.get(existingDoc.id) ?? [];
      const existingIds = new Set(existingAnns.map((a) => a.id));
      const existingFps = new Set(existingAnns.map((a) => annotationFingerprint(a)));

      for (const parsedAnn of parsed.annotations) {
        if (parsedAnn.id && existingIds.has(parsedAnn.id)) continue;
        const fp = annotationFingerprint(parsedAnn);
        if (existingFps.has(fp)) continue;
        const created: PdfAnnotationRecord = {
          id: `ann-${crypto.randomBytes(5).toString('hex')}`,
          docId: existingDoc.id,
          page: Number.isFinite(parsedAnn.page) && parsedAnn.page >= 1 ? Math.floor(parsedAnn.page) : 1,
          rects: [],
          quote: parsedAnn.quote.trim(),
          note: parsedAnn.note.trim(),
          color: (parsedAnn.color.trim() || 'yellow').slice(0, 32),
          tags: [],
          linkedClaimIds: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        importBatch.annotations.push(created);
        existingIds.add(created.id);
        existingFps.add(fp);
        existingAnns.push(created);
        annotationsImported += 1;
      }
      annotationsByDocId.set(existingDoc.id, existingAnns);
    } else {
      const manualText = extractManualNotesText(parsed);
      const bodyText = manualText || noteTitle;
      const sha256 = computeSha256(`council-sync:${resolved.canonicalKey}`);
      const wordCount = bodyText.split(/\s+/).filter(Boolean).length;
      const docId = `doc-obs-${crypto.createHash('sha1').update(resolved.canonicalKey).digest('hex').slice(0, 12)}`;
      const sizeBytes = Buffer.byteLength(rawContent, 'utf8');
      const tokenEstimate = Math.max(1, Math.ceil(wordCount * 1.3));
      const summary = manualText.slice(0, 1000);
      const filename = path.basename(filePath);

      importBatch.docInserts.push({
        docId,
        sha256,
        filename,
        title: noteTitle,
        authors: fmAuthors,
        year: fmYear,
        venue: fmVenue,
        doi: fmDoi,
        pmid: fmPmid,
        arxivId: fmArxiv,
        sizeBytes,
        wordCount,
        summary,
        tags: fmTags,
        bodyText,
        tokenEstimate,
        collectionId: options.collectionId ?? null,
        councilId: options.councilId ?? null,
        now: nowIso,
      });

      const createdDoc: LibraryDocumentFull = {
        id: docId,
        councilId: options.councilId ?? 'global',
        sha256,
        filename,
        filePath: null,
        title: noteTitle,
        authors: fmAuthors,
        year: fmYear ?? undefined,
        venue: fmVenue ?? undefined,
        doi: fmDoi ?? undefined,
        pmid: fmPmid ?? undefined,
        arxivId: fmArxiv ?? undefined,
        kind: 'markdown',
        mimeType: 'text/markdown',
        sizeBytes,
        pageCount: 1,
        wordCount,
        chunkCount: 1,
        embeddedChunkCount: 0,
        tableCount: 0,
        metricCount: 0,
        executiveSummary: summary,
        keyPoints: [],
        entities: [],
        tags: fmTags,
        collectionIds: options.collectionId ? [options.collectionId] : [],
        linkedCouncilIds: options.councilId ? [options.councilId] : [],
        ocrEngine: 'local-parser',
        embeddingModel: 'bm25-lexical',
        status: 'ready',
        hasFile: false,
        uploadedAt: nowIso,
        addedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      docByCanonical.set(resolved.canonicalKey, createdDoc);
      registry.setRecordId(resolved.canonicalKey, createdDoc.id);
      notesImportedNew += 1;

      const createdAnns: PdfAnnotationRecord[] = [];
      const seenFps = new Set<string>();
      for (const parsedAnn of parsed.annotations) {
        const fp = annotationFingerprint(parsedAnn);
        if (seenFps.has(fp)) continue;
        const created: PdfAnnotationRecord = {
          id: `ann-${crypto.randomBytes(5).toString('hex')}`,
          docId: createdDoc.id,
          page: Number.isFinite(parsedAnn.page) && parsedAnn.page >= 1 ? Math.floor(parsedAnn.page) : 1,
          rects: [],
          quote: parsedAnn.quote.trim(),
          note: parsedAnn.note.trim(),
          color: (parsedAnn.color.trim() || 'yellow').slice(0, 32),
          tags: [],
          linkedClaimIds: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        importBatch.annotations.push(created);
        seenFps.add(fp);
        createdAnns.push(created);
        annotationsImported += 1;
      }
      annotationsByDocId.set(createdDoc.id, createdAnns);
    }
  }

  // Commit ALL imported docs, metadata updates, and annotations in ONE SQLite transaction
  flushObsidianImportBatch(importBatch);

  let notesExportedNew = 0;
  let notesExportedUpdated = 0;
  let notesUnchanged = 0;
  const filesToWrite: Array<{ filePath: string; content: string }> = [];

  if (direction !== 'import') {
    for (const [canonicalKey, doc] of docByCanonical.entries()) {
      const existingNote = noteByCanonical.get(canonicalKey) ?? null;
      const citekey =
        existingNote?.frontmatter.citekey?.trim() ||
        generateCitekey({
          authors: doc.authors,
          year: doc.year,
          title: doc.title,
          canonicalKey,
        });
      const targetPath = existingNote?.filePath ?? path.join(literatureDir, safeNoteFilename(citekey));
      const rendered = renderObsidianLiteratureNote({
        doc,
        canonicalKey,
        citekey,
        zoteroKey: zoteroKeyByDocId.get(doc.id),
        annotations: annotationsByDocId.get(doc.id) ?? [],
        existingNote,
      });

      const previousRaw = rawContentByPath.get(targetPath);
      if (previousRaw === rendered) {
        notesUnchanged += 1;
      } else {
        filesToWrite.push({ filePath: targetPath, content: rendered });
        if (previousRaw === undefined) {
          notesExportedNew += 1;
        } else {
          notesExportedUpdated += 1;
        }
      }
    }
  }

  return {
    resultBase: {
      ok: true,
      vaultDir,
      literatureDir,
      direction,
      notesExportedNew,
      notesExportedUpdated,
      notesUnchanged,
      notesImportedNew,
      notesImportedUpdated,
      annotationsImported,
      duplicatesPrevented,
      totalCanonicalKeys: registry.size(),
      syncedAt: new Date().toISOString(),
    },
    filesToWrite,
    literatureDir,
    manuscriptsDir,
    sourcesDir,
  };
}

function buildSourceNoteMarkdown(ev: EvidenceRecord, councilId?: string | null): string {
  const fm = serializeObsidianFrontmatter({
    evidence_id: ev.id,
    council_id: councilId ?? undefined,
    title: ev.title,
    authors: ev.authors ?? [],
    doi: normalizeDoi(ev.doi) ?? undefined,
    venue: ev.venue ?? undefined,
    year: normalizeYear(ev.publishedDate) ?? undefined,
    epistemic_tier: ev.epistemicTier ?? undefined,
    url: ev.url ?? undefined,
    tags: ['council-source', ev.id],
  });
  const snippet = (ev.rawSnippet || ev.fullTextExcerpt || '').trim();
  const lines = [
    fm,
    '',
    OBSIDIAN_MANAGED_START,
    `# ${ev.title}`,
    '',
    `- **Evidence ID**: [[${ev.id}]]`,
    ...(ev.doi ? [`- **DOI**: \`${ev.doi}\``] : []),
    ...(ev.url ? [`- **URL**: ${ev.url}`] : []),
    ...(ev.epistemicTier ? [`- **Epistemic Tier**: T${ev.epistemicTier}`] : []),
    '',
    ...(snippet ? ['## Excerpt', '', snippet, ''] : []),
    OBSIDIAN_MANAGED_END,
    '',
  ];
  return lines.join('\n');
}

function buildManuscriptExportMarkdown(
  ms: ObsidianManuscriptInput,
  evidence?: EvidenceRecord[],
): string {
  const fm = serializeObsidianFrontmatter({
    council_manuscript_id: ms.id,
    title: ms.title,
    tags: ['council-manuscript'],
  });
  const evidenceLinks =
    evidence && evidence.length > 0 ? evidence.map((ev) => `[[${ev.id}]]`) : [];
  const allRefLinks = Array.from(
    new Set([...(ms.citekeys ?? []).map((k) => `[[${k}]]`), ...evidenceLinks]),
  );
  const linkFooter =
    allRefLinks.length > 0
      ? `\n\n## References\n\n${allRefLinks.map((k) => `- ${k}`).join('\n')}\n`
      : '\n';
  const markdownWithLinks =
    evidence && evidence.length > 0
      ? ms.markdown.trim().replace(/\[(ev-\d+)\]/g, '[[$1]]')
      : ms.markdown.trim();
  return `${fm}\n\n${markdownWithLinks}${linkFooter}`;
}

export function syncObsidianVault(options: ObsidianVaultSyncOptions): ObsidianVaultSyncResult {
  const vaultDir = path.resolve(options.vaultDir);
  const literatureSubdir = options.literatureSubdir ?? 'Literature';
  const manuscriptsSubdir = options.manuscriptsSubdir ?? 'Manuscripts';
  const sourcesSubdir = options.sourcesSubdir ?? 'Sources';
  const direction = options.direction ?? 'bidirectional';
  const literatureDir = resolveSafeChildPath(vaultDir, literatureSubdir);
  const manuscriptsDir = resolveSafeChildPath(vaultDir, manuscriptsSubdir);
  const sourcesDir = resolveSafeChildPath(vaultDir, sourcesSubdir);

  fs.mkdirSync(literatureDir, { recursive: true });
  if (options.manuscripts && options.manuscripts.length > 0) {
    fs.mkdirSync(manuscriptsDir, { recursive: true });
  }
  if (options.evidence && options.evidence.length > 0 && direction !== 'import') {
    fs.mkdirSync(sourcesDir, { recursive: true });
  }

  const existingFiles = fs
    .readdirSync(literatureDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.join(literatureDir, entry.name))
    .sort();

  const fileContents = existingFiles.map((filePath) => ({
    filePath,
    rawContent: fs.readFileSync(filePath, 'utf8'),
  }));

  const { resultBase, filesToWrite } = runObsidianCore(options, fileContents);

  for (const item of filesToWrite) {
    fs.writeFileSync(item.filePath, item.content, 'utf8');
  }

  let sourcesExported = 0;
  if (options.evidence && options.evidence.length > 0 && direction !== 'import') {
    for (const ev of options.evidence) {
      const safeEvId = ev.id.replace(/[^a-zA-Z0-9._-]+/g, '-') || 'ev';
      const evPath = resolveSafeChildPath(sourcesDir, `${safeEvId}.md`);
      fs.writeFileSync(evPath, buildSourceNoteMarkdown(ev, options.councilId), 'utf8');
      sourcesExported += 1;
    }
  }

  const manuscriptsSynced: ObsidianManuscriptSynced[] = [];
  for (const ms of options.manuscripts ?? []) {
    const slug = ms.id.replace(/[^a-zA-Z0-9._-]+/g, '-') || 'manuscript';
    const msPath = resolveSafeChildPath(manuscriptsDir, `${slug}.md`);
    if (fs.existsSync(msPath) && direction !== 'export') {
      const diskContent = fs.readFileSync(msPath, 'utf8');
      const { body } = parseObsidianFrontmatter(diskContent);
      const trimmedBody = body.trim();
      const importedEdits = trimmedBody !== ms.markdown.trim();
      manuscriptsSynced.push({
        id: ms.id,
        title: ms.title,
        filePath: msPath,
        markdown: trimmedBody,
        importedEdits,
      });
    } else if (direction !== 'import') {
      const content = buildManuscriptExportMarkdown(ms, options.evidence);
      fs.writeFileSync(msPath, content, 'utf8');
      manuscriptsSynced.push({
        id: ms.id,
        title: ms.title,
        filePath: msPath,
        markdown: ms.markdown,
        importedEdits: false,
      });
    }
  }

  return {
    ...resultBase,
    sourcesExported,
    manuscriptsSynced,
  };
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.min(items.length, Math.max(1, concurrency));
  let nextIdx = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (nextIdx < items.length) {
        const i = nextIdx;
        nextIdx += 1;
        await worker(items[i]!, i);
      }
    }),
  );
}

/**
 * Async non-blocking variant of `syncObsidianVault` using `fs.promises` with
 * bounded I/O concurrency (24) and single-transaction batched SQLite imports.
 */
export async function syncObsidianVaultAsync(
  options: ObsidianVaultSyncOptions,
): Promise<ObsidianVaultSyncResult> {
  const vaultDir = path.resolve(options.vaultDir);
  const literatureSubdir = options.literatureSubdir ?? 'Literature';
  const manuscriptsSubdir = options.manuscriptsSubdir ?? 'Manuscripts';
  const sourcesSubdir = options.sourcesSubdir ?? 'Sources';
  const direction = options.direction ?? 'bidirectional';
  const literatureDir = resolveSafeChildPath(vaultDir, literatureSubdir);
  const manuscriptsDir = resolveSafeChildPath(vaultDir, manuscriptsSubdir);
  const sourcesDir = resolveSafeChildPath(vaultDir, sourcesSubdir);

  await fs.promises.mkdir(literatureDir, { recursive: true });
  if (options.manuscripts && options.manuscripts.length > 0) {
    await fs.promises.mkdir(manuscriptsDir, { recursive: true });
  }
  if (options.evidence && options.evidence.length > 0 && direction !== 'import') {
    await fs.promises.mkdir(sourcesDir, { recursive: true });
  }

  const dirEntries = await fs.promises.readdir(literatureDir, { withFileTypes: true });
  const existingFiles = dirEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.join(literatureDir, entry.name))
    .sort();

  const fileContents = new Array<{ filePath: string; rawContent: string }>(existingFiles.length);
  await runWithConcurrency(existingFiles, 24, async (filePath, idx) => {
    const rawContent = await fs.promises.readFile(filePath, 'utf8');
    fileContents[idx] = { filePath, rawContent };
  });

  const { resultBase, filesToWrite } = runObsidianCore(options, fileContents);

  await runWithConcurrency(filesToWrite, 24, async (item) => {
    await fs.promises.writeFile(item.filePath, item.content, 'utf8');
  });

  let sourcesExported = 0;
  if (options.evidence && options.evidence.length > 0 && direction !== 'import') {
    const sourceWrites = options.evidence.map((ev) => {
      const safeEvId = ev.id.replace(/[^a-zA-Z0-9._-]+/g, '-') || 'ev';
      return {
        evPath: resolveSafeChildPath(sourcesDir, `${safeEvId}.md`),
        content: buildSourceNoteMarkdown(ev, options.councilId),
      };
    });
    await runWithConcurrency(sourceWrites, 24, async (item) => {
      await fs.promises.writeFile(item.evPath, item.content, 'utf8');
    });
    sourcesExported = sourceWrites.length;
  }

  const manuscriptsSynced: ObsidianManuscriptSynced[] = [];
  for (const ms of options.manuscripts ?? []) {
    const slug = ms.id.replace(/[^a-zA-Z0-9._-]+/g, '-') || 'manuscript';
    const msPath = resolveSafeChildPath(manuscriptsDir, `${slug}.md`);
    let diskContent: string | null = null;
    if (direction !== 'export') {
      try {
        diskContent = await fs.promises.readFile(msPath, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
      }
    }
    if (diskContent !== null && direction !== 'export') {
      const { body } = parseObsidianFrontmatter(diskContent);
      const trimmedBody = body.trim();
      const importedEdits = trimmedBody !== ms.markdown.trim();
      manuscriptsSynced.push({
        id: ms.id,
        title: ms.title,
        filePath: msPath,
        markdown: trimmedBody,
        importedEdits,
      });
    } else if (direction !== 'import') {
      const content = buildManuscriptExportMarkdown(ms, options.evidence);
      await fs.promises.writeFile(msPath, content, 'utf8');
      manuscriptsSynced.push({
        id: ms.id,
        title: ms.title,
        filePath: msPath,
        markdown: ms.markdown,
        importedEdits: false,
      });
    }
  }

  return {
    ...resultBase,
    sourcesExported,
    manuscriptsSynced,
  };
}
