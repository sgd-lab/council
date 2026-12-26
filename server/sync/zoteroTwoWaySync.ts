import crypto from 'node:crypto';
import { assertSafeResolvedUrl } from '../ssrfGuard';
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeSha256,
  flushLibraryDb,
  getLibraryDb,
  invalidateVectorCache,
  runLibraryDbTransaction,
  listLibraryDocuments,
  normalizeTags,
  type LibraryDocumentFull,
  type PdfAnnotationRecord,
} from '../libraryDb';
import {
  CanonicalIdentityRegistry,
  computeCanonicalKey,
  extractAllIdentityAliases,
  normalizeArxivId,
  normalizeDoi,
  normalizePmid,
  normalizeYear,
  normalizeZoteroKey,
} from './canonicalKey';

export type ZoteroConflictPolicy = 'local_wins' | 'remote_wins' | 'manual';
export type ZoteroSyncDirection = 'bidirectional' | 'pull' | 'push';

export interface ZoteroCreator {
  creatorType?: string;
  firstName?: string;
  lastName?: string;
  name?: string;
}

export interface ZoteroTag {
  tag: string;
  type?: number;
}

export interface ZoteroSyncItem {
  key: string;
  version: number;
  data: {
    itemType: string;
    title: string;
    creators?: ZoteroCreator[];
    date?: string;
    publicationTitle?: string;
    DOI?: string;
    url?: string;
    abstractNote?: string;
    extra?: string;
    tags?: ZoteroTag[];
    collections?: string[];
    dateModified?: string;
  };
}

export interface ZoteroSyncAnnotation {
  key: string;
  version: number;
  parentItem: string;
  data: {
    itemType: 'annotation' | 'note';
    annotationType?: 'highlight' | 'note';
    annotationText?: string;
    annotationComment?: string;
    annotationColor?: string;
    annotationPageLabel?: string;
    note?: string;
    tags?: ZoteroTag[];
    dateModified?: string;
  };
}

export interface ZoteroWriteItem {
  key?: string;
  version?: number;
  data: ZoteroSyncItem['data'];
}

export interface ZoteroWriteAnnotation {
  key?: string;
  version?: number;
  parentItem: string;
  data: ZoteroSyncAnnotation['data'];
}

export interface ZoteroWriteResult {
  status: number;
  libraryVersion: number;
  successful: Record<string, { key: string; version: number }>;
  failed: Record<string, { code: number; message: string }>;
  conflict: boolean;
}

export interface ZoteroApiClient {
  getLibraryVersion(): Promise<number>;
  fetchItems(params?: {
    sinceVersion?: number;
    limit?: number;
    start?: number;
  }): Promise<{ items: ZoteroSyncItem[]; libraryVersion: number }>;
  fetchAnnotations(params?: {
    sinceVersion?: number;
    parentKeys?: string[];
  }): Promise<{ annotations: ZoteroSyncAnnotation[]; libraryVersion: number }>;
  upsertItems(
    items: ZoteroWriteItem[],
    ifUnmodifiedSinceVersion?: number,
  ): Promise<ZoteroWriteResult>;
  upsertAnnotations(
    annotations: ZoteroWriteAnnotation[],
    ifUnmodifiedSinceVersion?: number,
  ): Promise<ZoteroWriteResult>;
}

export interface ZoteroConflictRecord {
  canonicalKey: string;
  docId: string;
  zoteroKey: string;
  reason: 'both_modified' | 'version_mismatch_412';
  resolution: ZoteroConflictPolicy;
  localVersionHash: string;
  remoteVersionHash: string;
}

export interface ZoteroSyncStateRow {
  canonical_key: string;
  doc_id: string;
  zotero_key: string;
  zotero_version: number;
  local_hash: string;
  remote_hash: string;
  aliases_json: string;
  last_synced_at: string;
}

export interface ZoteroTwoWaySyncOptions {
  client: ZoteroApiClient;
  conflictPolicy?: ZoteroConflictPolicy;
  direction?: ZoteroSyncDirection;
  councilId?: string | null;
  collectionId?: string | null;
  batchSize?: number;
}

export interface ZoteroTwoWaySyncResult {
  ok: true;
  direction: ZoteroSyncDirection;
  conflictPolicy: ZoteroConflictPolicy;
  libraryVersionBefore: number;
  libraryVersionAfter: number;
  pulledNew: number;
  pushedNew: number;
  updatedLocal: number;
  updatedRemote: number;
  annotationsPulled: number;
  annotationsPushed: number;
  skippedUnchanged: number;
  duplicatesPrevented: number;
  totalCanonicalKeys: number;
  conflicts: ZoteroConflictRecord[];
  syncedAt: string;
}

export interface ZoteroLocalSnapshot {
  version: number;
  exportedAt: string;
  items: ZoteroSyncItem[];
  annotations: ZoteroSyncAnnotation[];
}

const ZOTERO_HEX_MAP: Record<string, string> = {
  yellow: '#ffd400',
  green: '#5fb236',
  blue: '#2ea8e5',
  pink: '#ff6666',
  purple: '#a28ae5',
  orange: '#f19837',
};

const HEX_TO_COLOR_NAME: Record<string, string> = {
  '#ffd400': 'yellow',
  '#5fb236': 'green',
  '#2ea8e5': 'blue',
  '#ff6666': 'pink',
  '#a28ae5': 'purple',
  '#f19837': 'orange',
};

const initializedZoteroStateDbs = new WeakSet<DatabaseSync>();

export function ensureZoteroSyncStateTable(): void {
  const db = getLibraryDb();
  if (initializedZoteroStateDbs.has(db)) {
    return;
  }
  const existing = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'sync_zotero_state' LIMIT 1")
    .get() as { ok?: number } | undefined;
  if (!existing?.ok) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_zotero_state (
        canonical_key TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        zotero_key TEXT NOT NULL,
        zotero_version INTEGER NOT NULL DEFAULT 0,
        local_hash TEXT NOT NULL,
        remote_hash TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        last_synced_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sync_zotero_doc ON sync_zotero_state(doc_id);
      CREATE INDEX IF NOT EXISTS idx_sync_zotero_key ON sync_zotero_state(zotero_key);
    `);
    flushLibraryDb();
  }
  initializedZoteroStateDbs.add(db);
}

export function listZoteroSyncStates(): ZoteroSyncStateRow[] {
  ensureZoteroSyncStateTable();
  const db = getLibraryDb();
  return db
    .prepare(
      `SELECT canonical_key, doc_id, zotero_key, zotero_version, local_hash, remote_hash, aliases_json, last_synced_at
       FROM sync_zotero_state`,
    )
    .all() as unknown as ZoteroSyncStateRow[];
}

const UPSERT_ZOTERO_STATE_SQL = `INSERT INTO sync_zotero_state (
  canonical_key, doc_id, zotero_key, zotero_version, local_hash, remote_hash, aliases_json, last_synced_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(canonical_key) DO UPDATE SET
  doc_id = excluded.doc_id,
  zotero_key = excluded.zotero_key,
  zotero_version = excluded.zotero_version,
  local_hash = excluded.local_hash,
  remote_hash = excluded.remote_hash,
  aliases_json = excluded.aliases_json,
  last_synced_at = excluded.last_synced_at`;

function saveZoteroSyncStatesBatch(rows: readonly ZoteroSyncStateRow[]): void {
  if (rows.length === 0) return;
  ensureZoteroSyncStateTable();
  runLibraryDbTransaction((db) => {
    const stmt = db.prepare(UPSERT_ZOTERO_STATE_SQL);
    for (const row of rows) {
      stmt.run(
        row.canonical_key,
        row.doc_id,
        row.zotero_key,
        row.zotero_version,
        row.local_hash,
        row.remote_hash,
        row.aliases_json,
        row.last_synced_at,
      );
    }
  });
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

function parseExtraFields(extra?: string): {
  pmid?: string;
  arxivId?: string;
  canonicalKey?: string;
} {
  if (!extra) return {};
  const result: { pmid?: string; arxivId?: string; canonicalKey?: string } = {};
  for (const rawLine of extra.split(/\r?\n/)) {
    const line = rawLine.trim();
    const pmidMatch = line.match(/^PMID:\s*(.+)$/i);
    if (pmidMatch) {
      const normalized = normalizePmid(pmidMatch[1]);
      if (normalized) result.pmid = normalized;
    }
    const arxivMatch = line.match(/^arXiv:\s*(.+)$/i);
    if (arxivMatch) {
      const normalized = normalizeArxivId(arxivMatch[1]);
      if (normalized) result.arxivId = normalized;
    }
    const ckMatch = line.match(/^Council-Canonical-Key:\s*(.+)$/i);
    if (ckMatch) {
      result.canonicalKey = ckMatch[1].trim();
    }
  }
  return result;
}

function formatExtraFields(params: {
  pmid?: string | null;
  arxivId?: string | null;
  canonicalKey: string;
}): string {
  const lines: string[] = [];
  if (params.pmid) lines.push(`PMID: ${params.pmid}`);
  if (params.arxivId) lines.push(`arXiv: ${params.arxivId}`);
  lines.push(`Council-Canonical-Key: ${params.canonicalKey}`);
  return lines.join('\n');
}

function creatorsToAuthors(creators?: ZoteroCreator[]): string[] {
  if (!Array.isArray(creators)) return [];
  return creators
    .map((c) => {
      if (c.name && c.name.trim()) return c.name.trim();
      return `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim();
    })
    .filter(Boolean);
}

function authorsToCreators(authors: string[]): ZoteroCreator[] {
  return authors
    .map((author) => author.trim())
    .filter(Boolean)
    .map((author) => {
      if (author.includes(',')) {
        const [lastName, ...rest] = author.split(',');
        return {
          creatorType: 'author',
          firstName: rest.join(',').trim(),
          lastName: lastName.trim(),
        };
      }
      const parts = author.split(/\s+/);
      if (parts.length === 1) {
        return { creatorType: 'author', name: parts[0] };
      }
      const lastName = parts.pop() as string;
      return {
        creatorType: 'author',
        firstName: parts.join(' '),
        lastName,
      };
    });
}

function normalizeColorFromZotero(raw?: string): string {
  if (!raw) return 'yellow';
  const lower = raw.trim().toLowerCase();
  return HEX_TO_COLOR_NAME[lower] ?? lower;
}

function colorToZoteroHex(raw?: string): string {
  if (!raw) return '#ffd400';
  const lower = raw.trim().toLowerCase();
  return ZOTERO_HEX_MAP[lower] ?? (lower.startsWith('#') ? lower : '#ffd400');
}

function annotationFingerprint(input: {
  page: number;
  quote: string;
  note: string;
  color: string;
}): string {
  const page = Number.isFinite(input.page) && input.page >= 1 ? Math.floor(input.page) : 1;
  const quote = input.quote.trim().replace(/\s+/g, ' ').toLowerCase();
  const note = input.note.trim().replace(/\s+/g, ' ').toLowerCase();
  const color = normalizeColorFromZotero(input.color);
  return `${page}|${quote}|${note}|${color}`;
}

function zoteroAnnotationToNormalized(ann: ZoteroSyncAnnotation): {
  page: number;
  quote: string;
  note: string;
  color: string;
  tags: string[];
} {
  const pageRaw = Number.parseInt(ann.data.annotationPageLabel ?? '1', 10);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
  const quote = (ann.data.annotationText ?? '').trim();
  const note = (ann.data.annotationComment ?? ann.data.note ?? '').trim();
  const color = normalizeColorFromZotero(ann.data.annotationColor);
  const tags = normalizeTags((ann.data.tags ?? []).map((t) => t.tag));
  return { page, quote, note, color, tags };
}

function computeDocFingerprintHash(
  doc: LibraryDocumentFull,
  annotations: PdfAnnotationRecord[],
): string {
  const payload = {
    title: doc.title.trim(),
    authors: doc.authors.map((a) => a.trim()),
    year: doc.year ?? null,
    venue: (doc.venue ?? '').trim(),
    doi: normalizeDoi(doc.doi) ?? null,
    arxivId: normalizeArxivId(doc.arxivId) ?? null,
    pmid: normalizePmid(doc.pmid) ?? null,
    summary: (doc.executiveSummary ?? '').trim(),
    tags: normalizeTags(doc.tags).sort(),
    annotations: annotations
      .map((a) =>
        annotationFingerprint({
          page: a.page,
          quote: a.quote,
          note: a.note,
          color: a.color,
        }),
      )
      .sort(),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function computeRemoteFingerprintHash(
  item: ZoteroSyncItem,
  annotations: ZoteroSyncAnnotation[],
): string {
  const extra = parseExtraFields(item.data.extra);
  const payload = {
    title: (item.data.title ?? '').trim(),
    authors: creatorsToAuthors(item.data.creators),
    year: normalizeYear(item.data.date) ?? null,
    venue: (item.data.publicationTitle ?? '').trim(),
    doi: normalizeDoi(item.data.DOI) ?? null,
    arxivId: extra.arxivId ?? normalizeArxivId(item.data.url) ?? null,
    pmid: extra.pmid ?? normalizePmid(item.data.url) ?? null,
    summary: (item.data.abstractNote ?? '').trim(),
    tags: normalizeTags((item.data.tags ?? []).map((t) => t.tag)).sort(),
    annotations: annotations
      .map((a) => {
        const n = zoteroAnnotationToNormalized(a);
        return annotationFingerprint(n);
      })
      .sort(),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function buildZoteroWriteItem(
  doc: LibraryDocumentFull,
  canonicalKey: string,
  existingZoteroKey?: string,
  existingVersion?: number,
): ZoteroWriteItem {
  const writeItem: ZoteroWriteItem = {
    data: {
      itemType: 'journalArticle',
      title: doc.title,
      creators: authorsToCreators(doc.authors),
      date: doc.year ? String(doc.year) : '',
      publicationTitle: doc.venue ?? '',
      DOI: normalizeDoi(doc.doi) ?? '',
      url: doc.sourceUrl ?? '',
      abstractNote: doc.executiveSummary ?? '',
      extra: formatExtraFields({
        pmid: doc.pmid,
        arxivId: doc.arxivId,
        canonicalKey,
      }),
      tags: normalizeTags(doc.tags).map((tag) => ({ tag })),
    },
  };
  if (existingZoteroKey) {
    writeItem.key = existingZoteroKey;
  }
  if (typeof existingVersion === 'number') {
    writeItem.version = existingVersion;
  }
  return writeItem;
}

function buildZoteroWriteAnnotation(
  ann: PdfAnnotationRecord,
  parentKey: string,
): ZoteroWriteAnnotation {
  return {
    parentItem: parentKey,
    data: {
      itemType: 'annotation',
      annotationType: ann.quote ? 'highlight' : 'note',
      annotationText: ann.quote,
      annotationComment: ann.note,
      annotationColor: colorToZoteroHex(ann.color),
      annotationPageLabel: String(ann.page),
      tags: normalizeTags(ann.tags).map((tag) => ({ tag })),
    },
  };
}

function extractCanonicalInputFromDoc(doc: LibraryDocumentFull, zoteroKey?: string) {
  return {
    doi: doc.doi,
    pmid: doc.pmid,
    arxivId: doc.arxivId,
    zoteroKey,
    title: doc.title,
    year: doc.year,
    sourceUrl: doc.sourceUrl,
  };
}

function extractCanonicalInputFromZoteroItem(item: ZoteroSyncItem) {
  const extra = parseExtraFields(item.data.extra);
  return {
    canonicalKey: extra.canonicalKey,
    doi: item.data.DOI,
    pmid: extra.pmid,
    arxivId: extra.arxivId,
    zoteroKey: item.key,
    title: item.data.title,
    year: normalizeYear(item.data.date),
    sourceUrl: item.data.url,
  };
}

export class HttpZoteroApiClient implements ZoteroApiClient {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  public constructor(params: {
    userId?: string;
    groupId?: string;
    apiKey?: string;
    baseUrl?: string;
  }) {
    if (params.baseUrl) {
      this.baseUrl = params.baseUrl.replace(/\/+$/g, '');
    } else if (params.groupId) {
      this.baseUrl = `https://api.zotero.org/groups/${encodeURIComponent(params.groupId)}`;
    } else if (params.userId) {
      this.baseUrl = `https://api.zotero.org/users/${encodeURIComponent(params.userId)}`;
    } else {
      throw new Error('Zotero userId, groupId, or baseUrl is required.');
    }
    this.headers = {
      'Zotero-API-Version': '3',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (params.apiKey?.trim()) {
      this.headers['Zotero-API-Key'] = params.apiKey.trim();
    }
  }

  private async safeFetch(url: string, init?: RequestInit): Promise<Response> {
    await assertSafeResolvedUrl(url);
    return fetch(url, { ...init, redirect: 'error' });
  }

  public async getLibraryVersion(): Promise<number> {
    const res = await this.safeFetch(`${this.baseUrl}/items?limit=1&format=versions`, {
      headers: this.headers,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Zotero Web API version check failed with HTTP ${res.status}.`);
    }
    const headerVal = Number.parseInt(res.headers.get('Last-Modified-Version') ?? '0', 10);
    await res.body?.cancel().catch(() => {});
    return Number.isFinite(headerVal) ? headerVal : 0;
  }

  public async fetchItems(params?: {
    sinceVersion?: number;
    limit?: number;
    start?: number;
  }): Promise<{ items: ZoteroSyncItem[]; libraryVersion: number }> {
    const singlePage = params?.limit !== undefined || params?.start !== undefined;
    const pageLimit = Math.min(100, Math.max(1, params?.limit ?? 100));
    let start = Math.max(0, params?.start ?? 0);
    let libraryVersion = 0;
    const items: ZoteroSyncItem[] = [];

    for (let page = 0; page < 500; page += 1) {
      const query = new URLSearchParams({
        format: 'json',
        limit: String(pageLimit),
        start: String(start),
      });
      if (params?.sinceVersion && params.sinceVersion > 0) {
        query.set('since', String(params.sinceVersion));
      }
      const res = await this.safeFetch(`${this.baseUrl}/items/top?${query.toString()}`, {
        headers: this.headers,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`Zotero fetchItems failed with HTTP ${res.status}.`);
      }
      libraryVersion = Math.max(
        libraryVersion,
        Number.parseInt(res.headers.get('Last-Modified-Version') ?? '0', 10) || 0,
      );
      const totalResultsHeader = res.headers.get('Total-Results');
      const totalResults = totalResultsHeader ? Number.parseInt(totalResultsHeader, 10) : Number.NaN;
      const raw = (await res.json()) as ZoteroSyncItem[];
      for (const i of raw) {
        if (i.data && i.data.itemType !== 'attachment' && i.data.itemType !== 'note' && i.data.itemType !== 'annotation') {
          items.push(i);
        }
      }
      if (singlePage || raw.length < pageLimit) break;
      start += raw.length;
      if (Number.isFinite(totalResults) && start >= totalResults) break;
    }
    return { items, libraryVersion };
  }

  public async fetchAnnotations(params?: {
    sinceVersion?: number;
    parentKeys?: string[];
  }): Promise<{ annotations: ZoteroSyncAnnotation[]; libraryVersion: number }> {
    const pageLimit = 100;
    let start = 0;
    let libraryVersion = 0;
    const allowedParents = params?.parentKeys ? new Set(params.parentKeys) : null;
    const annotations: ZoteroSyncAnnotation[] = [];

    for (let page = 0; page < 500; page += 1) {
      const query = new URLSearchParams({
        format: 'json',
        itemType: 'annotation || note',
        limit: String(pageLimit),
        start: String(start),
      });
      if (params?.sinceVersion && params.sinceVersion > 0) {
        query.set('since', String(params.sinceVersion));
      }
      const res = await this.safeFetch(`${this.baseUrl}/items?${query.toString()}`, {
        headers: this.headers,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`Zotero fetchAnnotations failed with HTTP ${res.status}.`);
      }
      libraryVersion = Math.max(
        libraryVersion,
        Number.parseInt(res.headers.get('Last-Modified-Version') ?? '0', 10) || 0,
      );
      const totalResultsHeader = res.headers.get('Total-Results');
      const totalResults = totalResultsHeader ? Number.parseInt(totalResultsHeader, 10) : Number.NaN;
      const raw = (await res.json()) as Array<{
        key: string;
        version: number;
        data: ZoteroSyncAnnotation['data'] & { parentItem?: string };
      }>;
      for (const entry of raw) {
        const parentItem = entry.data?.parentItem ?? '';
        if (!parentItem) continue;
        if (allowedParents && !allowedParents.has(parentItem)) continue;
        annotations.push({
          key: entry.key,
          version: entry.version,
          parentItem,
          data: entry.data,
        });
      }
      if (raw.length < pageLimit) break;
      start += raw.length;
      if (Number.isFinite(totalResults) && start >= totalResults) break;
    }
    return { annotations, libraryVersion };
  }

  public async upsertItems(
    items: ZoteroWriteItem[],
    ifUnmodifiedSinceVersion?: number,
  ): Promise<ZoteroWriteResult> {
    const headers: Record<string, string> = { ...this.headers };
    if (typeof ifUnmodifiedSinceVersion === 'number' && ifUnmodifiedSinceVersion >= 0) {
      headers['If-Unmodified-Since-Version'] = String(ifUnmodifiedSinceVersion);
    }
    const body = items.map((item) => ({
      ...(item.key ? { key: item.key } : {}),
      ...(typeof item.version === 'number' ? { version: item.version } : {}),
      ...item.data,
    }));
    const res = await this.safeFetch(`${this.baseUrl}/items`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const libraryVersion = Number.parseInt(res.headers.get('Last-Modified-Version') ?? '0', 10) || 0;
    if (res.status === 412) {
      await res.body?.cancel().catch(() => {});
      return {
        status: 412,
        libraryVersion,
        successful: {},
        failed: {},
        conflict: true,
      };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Zotero upsertItems failed with HTTP ${res.status}.`);
    }
    const json = (await res.json()) as {
      successful?: Record<string, { key: string; version: number }>;
      failed?: Record<string, { code: number; message: string }>;
    };
    return {
      status: res.status,
      libraryVersion,
      successful: json.successful ?? {},
      failed: json.failed ?? {},
      conflict: false,
    };
  }

  public async upsertAnnotations(
    annotations: ZoteroWriteAnnotation[],
    ifUnmodifiedSinceVersion?: number,
  ): Promise<ZoteroWriteResult> {
    const headers: Record<string, string> = { ...this.headers };
    if (typeof ifUnmodifiedSinceVersion === 'number' && ifUnmodifiedSinceVersion >= 0) {
      headers['If-Unmodified-Since-Version'] = String(ifUnmodifiedSinceVersion);
    }
    const body = annotations.map((ann) => ({
      ...(ann.key ? { key: ann.key } : {}),
      ...(typeof ann.version === 'number' ? { version: ann.version } : {}),
      parentItem: ann.parentItem,
      ...ann.data,
    }));
    const res = await this.safeFetch(`${this.baseUrl}/items`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const libraryVersion = Number.parseInt(res.headers.get('Last-Modified-Version') ?? '0', 10) || 0;
    if (res.status === 412) {
      await res.body?.cancel().catch(() => {});
      return {
        status: 412,
        libraryVersion,
        successful: {},
        failed: {},
        conflict: true,
      };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Zotero upsertAnnotations failed with HTTP ${res.status}.`);
    }
    const json = (await res.json()) as {
      successful?: Record<string, { key: string; version: number }>;
      failed?: Record<string, { code: number; message: string }>;
    };
    return {
      status: res.status,
      libraryVersion,
      successful: json.successful ?? {},
      failed: json.failed ?? {},
      conflict: false,
    };
  }
}

export class InMemoryZoteroApiClient implements ZoteroApiClient {
  private libraryVersion = 1;
  private keyCounter = 0;
  private readonly items = new Map<string, ZoteroSyncItem>();
  private readonly annotations = new Map<string, ZoteroSyncAnnotation>();

  public constructor(seed?: {
    items?: ZoteroSyncItem[];
    annotations?: ZoteroSyncAnnotation[];
    libraryVersion?: number;
  }) {
    if (typeof seed?.libraryVersion === 'number') {
      this.libraryVersion = seed.libraryVersion;
    }
    for (const item of seed?.items ?? []) {
      const normalizedKey = normalizeZoteroKey(item.key) ?? this.nextKey();
      this.items.set(normalizedKey, {
        ...item,
        key: normalizedKey,
        version: item.version || this.libraryVersion,
        data: { ...item.data },
      });
    }
    for (const ann of seed?.annotations ?? []) {
      const normalizedKey = normalizeZoteroKey(ann.key) ?? this.nextKey();
      this.annotations.set(normalizedKey, {
        ...ann,
        key: normalizedKey,
        version: ann.version || this.libraryVersion,
        data: { ...ann.data },
      });
    }
  }

  private nextKey(): string {
    this.keyCounter += 1;
    return `ZOT${String(this.keyCounter).padStart(5, '0')}`;
  }

  public getAllItemsSnapshot(): ZoteroSyncItem[] {
    return Array.from(this.items.values());
  }

  public getAllAnnotationsSnapshot(): ZoteroSyncAnnotation[] {
    return Array.from(this.annotations.values());
  }

  public mutateItemDirect(key: string, mutator: (item: ZoteroSyncItem) => void): void {
    const normalizedKey = normalizeZoteroKey(key) ?? key;
    const existing = this.items.get(normalizedKey);
    if (!existing) throw new Error(`Zotero item ${key} not found.`);
    this.libraryVersion += 1;
    mutator(existing);
    existing.version = this.libraryVersion;
    existing.data.dateModified = new Date().toISOString();
  }

  public async getLibraryVersion(): Promise<number> {
    return this.libraryVersion;
  }

  public async fetchItems(params?: {
    sinceVersion?: number;
    limit?: number;
    start?: number;
  }): Promise<{ items: ZoteroSyncItem[]; libraryVersion: number }> {
    const all = Array.from(this.items.values()).filter(
      (i) => !params?.sinceVersion || i.version > params.sinceVersion,
    );
    const start = Math.max(0, params?.start ?? 0);
    const limit = params?.limit ? Math.max(1, params.limit) : all.length;
    return {
      items: all.slice(start, start + limit).map((i) => ({ ...i, data: { ...i.data } })),
      libraryVersion: this.libraryVersion,
    };
  }

  public async fetchAnnotations(params?: {
    sinceVersion?: number;
    parentKeys?: string[];
  }): Promise<{ annotations: ZoteroSyncAnnotation[]; libraryVersion: number }> {
    const allowedParents = params?.parentKeys ? new Set(params.parentKeys) : null;
    const list = Array.from(this.annotations.values()).filter((a) => {
      if (params?.sinceVersion && a.version <= params.sinceVersion) return false;
      if (allowedParents && !allowedParents.has(a.parentItem)) return false;
      return true;
    });
    return {
      annotations: list.map((a) => ({ ...a, data: { ...a.data } })),
      libraryVersion: this.libraryVersion,
    };
  }

  public async upsertItems(
    items: ZoteroWriteItem[],
    ifUnmodifiedSinceVersion?: number,
  ): Promise<ZoteroWriteResult> {
    if (
      typeof ifUnmodifiedSinceVersion === 'number' &&
      ifUnmodifiedSinceVersion < this.libraryVersion
    ) {
      return {
        status: 412,
        libraryVersion: this.libraryVersion,
        successful: {},
        failed: {},
        conflict: true,
      };
    }

    const successful: Record<string, { key: string; version: number }> = {};
    const failed: Record<string, { code: number; message: string }> = {};

    for (let idx = 0; idx < items.length; idx += 1) {
      const write = items[idx];
      const existing = write.key ? this.items.get(normalizeZoteroKey(write.key) ?? write.key) : undefined;
      if (existing && typeof write.version === 'number' && write.version < existing.version) {
        failed[String(idx)] = {
          code: 412,
          message: `Item ${existing.key} version mismatch (${write.version} < ${existing.version}).`,
        };
        continue;
      }
      this.libraryVersion += 1;
      const key = existing ? existing.key : (normalizeZoteroKey(write.key) ?? this.nextKey());
      const stored: ZoteroSyncItem = {
        key,
        version: this.libraryVersion,
        data: {
          ...write.data,
          dateModified: new Date().toISOString(),
        },
      };
      this.items.set(key, stored);
      successful[String(idx)] = { key, version: stored.version };
    }

    return {
      status: Object.keys(failed).length > 0 && Object.keys(successful).length === 0 ? 412 : 200,
      libraryVersion: this.libraryVersion,
      successful,
      failed,
      conflict: Object.keys(failed).length > 0,
    };
  }

  public async upsertAnnotations(
    annotations: ZoteroWriteAnnotation[],
    ifUnmodifiedSinceVersion?: number,
  ): Promise<ZoteroWriteResult> {
    if (
      typeof ifUnmodifiedSinceVersion === 'number' &&
      ifUnmodifiedSinceVersion < this.libraryVersion
    ) {
      return {
        status: 412,
        libraryVersion: this.libraryVersion,
        successful: {},
        failed: {},
        conflict: true,
      };
    }

    const successful: Record<string, { key: string; version: number }> = {};
    const failed: Record<string, { code: number; message: string }> = {};

    for (let idx = 0; idx < annotations.length; idx += 1) {
      const write = annotations[idx];
      const existing = write.key
        ? this.annotations.get(normalizeZoteroKey(write.key) ?? write.key)
        : undefined;
      this.libraryVersion += 1;
      const key = existing ? existing.key : (normalizeZoteroKey(write.key) ?? this.nextKey());
      const stored: ZoteroSyncAnnotation = {
        key,
        version: this.libraryVersion,
        parentItem: write.parentItem,
        data: {
          ...write.data,
          dateModified: new Date().toISOString(),
        },
      };
      this.annotations.set(key, stored);
      successful[String(idx)] = { key, version: stored.version };
    }

    return {
      status: 200,
      libraryVersion: this.libraryVersion,
      successful,
      failed,
      conflict: false,
    };
  }
}

interface PendingDocInsert {
  docId: string;
  sha256: string;
  filename: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
  sourceUrl: string | null;
  sizeBytes: number;
  wordCount: number;
  summary: string;
  tags: string[];
  textBody: string;
  tokenEstimate: number;
  collectionId: string | null;
  councilId: string | null;
  now: string;
}

interface PendingDocUpdate {
  docId: string;
  title: string;
  titleChanged: boolean;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  tags: string[];
  summary: string | null;
  now: string;
}

interface PendingAnnotationInsert {
  record: PdfAnnotationRecord;
}

interface PendingLocalSyncBatch {
  docInserts: PendingDocInsert[];
  docUpdates: PendingDocUpdate[];
  annotationInserts: PendingAnnotationInsert[];
  syncStates: ZoteroSyncStateRow[];
}

function stageRemoteItemIntoBatch(
  batch: PendingLocalSyncBatch,
  params: {
    item: ZoteroSyncItem;
    canonicalKey: string;
    existingDoc?: LibraryDocumentFull;
    councilId?: string | null;
    collectionId?: string | null;
    now: string;
  },
): LibraryDocumentFull {
  const { item, canonicalKey, existingDoc, councilId, collectionId, now } = params;
  const extra = parseExtraFields(item.data.extra);
  const title = (item.data.title || existingDoc?.title || 'Untitled Zotero Item').trim();
  const authors = creatorsToAuthors(item.data.creators);
  const year = normalizeYear(item.data.date);
  const venue = item.data.publicationTitle?.trim() || null;
  const doi = normalizeDoi(item.data.DOI);
  const arxivId = extra.arxivId ?? normalizeArxivId(item.data.url);
  const pmid = extra.pmid ?? normalizePmid(item.data.url);
  const summary = (item.data.abstractNote ?? '').trim();
  const remoteTags = normalizeTags((item.data.tags ?? []).map((t) => t.tag));

  if (existingDoc) {
    const mergedTags = normalizeTags([...existingDoc.tags, ...remoteTags]);
    const nextAuthors = authors.length > 0 ? authors : existingDoc.authors;
    const nextYear = year ?? existingDoc.year ?? null;
    const nextVenue = venue ?? existingDoc.venue ?? null;
    const nextDoi = doi ?? existingDoc.doi ?? null;
    const nextSummary = summary && summary !== (existingDoc.executiveSummary ?? '') ? summary : null;

    batch.docUpdates.push({
      docId: existingDoc.id,
      title,
      titleChanged: title !== existingDoc.title,
      authors: nextAuthors,
      year: nextYear,
      venue: nextVenue,
      doi: nextDoi,
      tags: mergedTags,
      summary: nextSummary,
      now,
    });

    return {
      ...existingDoc,
      title,
      authors: nextAuthors,
      year: nextYear ?? undefined,
      venue: nextVenue ?? undefined,
      doi: nextDoi ?? undefined,
      tags: mergedTags,
      executiveSummary: nextSummary ?? existingDoc.executiveSummary,
      updatedAt: now,
    };
  }

  const textBody = [title, authors.join(', '), venue ?? '', summary].filter(Boolean).join('\n\n');
  const sha256 = computeSha256(`council-sync:${canonicalKey}`);
  const wordCount = textBody.split(/\s+/).filter(Boolean).length;
  const docId = `doc-zot-${crypto.createHash('sha1').update(canonicalKey).digest('hex').slice(0, 12)}`;
  const sizeBytes = Buffer.byteLength(textBody, 'utf8');
  const tokenEstimate = Math.max(1, Math.ceil(wordCount * 1.3));
  const filename = `${item.key}.zotero.txt`;

  batch.docInserts.push({
    docId,
    sha256,
    filename,
    title,
    authors,
    year,
    venue,
    doi,
    arxivId,
    pmid,
    sourceUrl: item.data.url ?? null,
    sizeBytes,
    wordCount,
    summary,
    tags: remoteTags,
    textBody,
    tokenEstimate,
    collectionId: collectionId ?? null,
    councilId: councilId ?? null,
    now,
  });

  return {
    id: docId,
    councilId: councilId ?? 'global',
    sha256,
    filename,
    filePath: null,
    title,
    authors,
    year: year ?? undefined,
    venue: venue ?? undefined,
    doi: doi ?? undefined,
    arxivId: arxivId ?? undefined,
    pmid: pmid ?? undefined,
    sourceUrl: item.data.url ?? undefined,
    kind: 'other',
    mimeType: 'text/plain',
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
    tags: remoteTags,
    collectionIds: collectionId ? [collectionId] : [],
    linkedCouncilIds: councilId ? [councilId] : [],
    ocrEngine: 'local-parser',
    embeddingModel: 'bm25-lexical',
    status: 'ready',
    hasFile: false,
    uploadedAt: now,
    addedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

function stageRemoteAnnotationsIntoBatch(
  batch: PendingLocalSyncBatch,
  docId: string,
  existingAnnotations: PdfAnnotationRecord[],
  remoteAnnotations: ZoteroSyncAnnotation[],
  now: string,
): { pulledCount: number; updatedList: PdfAnnotationRecord[] } {
  const existingFingerprints = new Set<string>(
    existingAnnotations.map((a) =>
      annotationFingerprint({ page: a.page, quote: a.quote, note: a.note, color: a.color }),
    ),
  );
  const nextList = [...existingAnnotations];
  let pulledCount = 0;

  for (const remoteAnn of remoteAnnotations) {
    const normalized = zoteroAnnotationToNormalized(remoteAnn);
    if (!normalized.quote && !normalized.note) continue;
    const fp = annotationFingerprint(normalized);
    if (existingFingerprints.has(fp)) continue;
    const created: PdfAnnotationRecord = {
      id: `ann-${crypto.randomBytes(5).toString('hex')}`,
      docId,
      page: normalized.page,
      rects: [],
      quote: normalized.quote,
      note: normalized.note,
      color: normalized.color.slice(0, 32),
      tags: normalized.tags,
      linkedClaimIds: [],
      createdAt: now,
      updatedAt: now,
    };
    batch.annotationInserts.push({ record: created });
    existingFingerprints.add(fp);
    nextList.push(created);
    pulledCount += 1;
  }

  return { pulledCount, updatedList: nextList };
}

function flushLocalSyncBatch(batch: PendingLocalSyncBatch): void {
  if (
    batch.docInserts.length === 0 &&
    batch.docUpdates.length === 0 &&
    batch.annotationInserts.length === 0 &&
    batch.syncStates.length === 0
  ) {
    return;
  }
  ensureZoteroSyncStateTable();
  runLibraryDbTransaction((db) => {
    if (batch.docInserts.length > 0) {
      const insertDoc = db.prepare(
        `INSERT INTO documents (
          id, sha256, filename, file_path, title, authors_json, year, venue, doi, arxiv_id, pmid, source_url,
          kind, mime_type, size_bytes, page_count, word_count, executive_summary, key_points_json,
          entities_json, tags_json, ocr_engine, embedding_model, status, error_message, created_at, updated_at
        ) VALUES (
          ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?,
          'other', 'text/plain', ?, 1, ?, ?, '[]',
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
        ) VALUES (?, ?, 1, 'Metadata', 0, ?, ?, 0, ?, 0, NULL, NULL, 0, NULL)`,
      );
      const insFts = db.prepare(
        `INSERT INTO document_chunks_fts (chunk_id, doc_id, doc_title, section_heading, text)
         VALUES (?, ?, ?, 'Metadata', ?)`,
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
          d.sourceUrl,
          d.sizeBytes,
          d.wordCount,
          d.summary,
          JSON.stringify(d.tags),
          d.now,
          d.now,
        );
        delPages.run(d.docId);
        insPage.run(d.docId, d.textBody, d.wordCount);
        delFts.run(d.docId);
        delChunks.run(d.docId);
        const chunkId = `${d.docId}#c01`;
        insChunk.run(chunkId, d.docId, d.textBody, d.tokenEstimate, d.textBody.length);
        insFts.run(chunkId, d.docId, d.title, d.textBody);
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
      const updateDocWithSummary = db.prepare(
        `UPDATE documents
         SET title = ?, tags_json = ?, authors_json = ?, year = ?, venue = ?, doi = ?, executive_summary = ?, updated_at = ?
         WHERE id = ?`,
      );
      const updateDocMetaOnly = db.prepare(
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
        if (u.summary !== null) {
          updateDocWithSummary.run(
            u.title,
            JSON.stringify(u.tags),
            JSON.stringify(u.authors),
            u.year,
            u.venue,
            u.doi,
            u.summary,
            u.now,
            u.docId,
          );
        } else {
          updateDocMetaOnly.run(
            u.title,
            JSON.stringify(u.tags),
            JSON.stringify(u.authors),
            u.year,
            u.venue,
            u.doi,
            u.now,
            u.docId,
          );
        }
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

    if (batch.annotationInserts.length > 0) {
      const insertAnn = db.prepare(
        `INSERT INTO annotations (
          id, doc_id, page, rects_json, quote, note, color, tags_json, linked_claim_ids_json, created_at, updated_at
        ) VALUES (?, ?, ?, '[]', ?, ?, ?, ?, '[]', ?, ?)`,
      );
      for (const { record } of batch.annotationInserts) {
        insertAnn.run(
          record.id,
          record.docId,
          record.page,
          record.quote,
          record.note,
          record.color,
          JSON.stringify(record.tags),
          record.createdAt,
          record.updatedAt,
        );
      }
    }

    if (batch.syncStates.length > 0) {
      const upsertState = db.prepare(UPSERT_ZOTERO_STATE_SQL);
      for (const row of batch.syncStates) {
        upsertState.run(
          row.canonical_key,
          row.doc_id,
          row.zotero_key,
          row.zotero_version,
          row.local_hash,
          row.remote_hash,
          row.aliases_json,
          row.last_synced_at,
        );
      }
    }
  });

  if (batch.docInserts.length > 0) {
    invalidateVectorCache();
  }
}

let zoteroSyncTail: Promise<void> = Promise.resolve();

export async function runZoteroTwoWaySync(
  options: ZoteroTwoWaySyncOptions,
): Promise<ZoteroTwoWaySyncResult> {
  const prev = zoteroSyncTail;
  let release!: () => void;
  zoteroSyncTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await runZoteroTwoWaySyncImpl(options);
  } finally {
    release();
  }
}

async function runZoteroTwoWaySyncImpl(
  options: ZoteroTwoWaySyncOptions,
): Promise<ZoteroTwoWaySyncResult> {
  ensureZoteroSyncStateTable();
  const conflictPolicy: ZoteroConflictPolicy = options.conflictPolicy ?? 'manual';
  const direction: ZoteroSyncDirection = options.direction ?? 'bidirectional';
  const batchSize = Math.max(1, Math.min(50, options.batchSize ?? 50));

  const registry = new CanonicalIdentityRegistry();
  const states = listZoteroSyncStates();
  const stateByCanonical = new Map<string, ZoteroSyncStateRow>();
  const stateByDocId = new Map<string, ZoteroSyncStateRow>();
  const stateByZoteroKey = new Map<string, ZoteroSyncStateRow>();

  for (const st of states) {
    let aliases: string[] = [];
    try {
      aliases = JSON.parse(st.aliases_json || '[]');
    } catch {
      aliases = [];
    }
    const res = registry.register(
      { canonicalKey: st.canonical_key, zoteroKey: st.zotero_key },
      st.doc_id,
    );
    for (const a of aliases) {
      registry.register({ canonicalKey: a, zoteroKey: st.zotero_key }, st.doc_id);
    }
    stateByCanonical.set(res.canonicalKey, st);
    stateByDocId.set(st.doc_id, st);
    stateByZoteroKey.set(st.zotero_key, st);
  }

  const localDocs = listLibraryDocuments();
  const annotationsByDocId = listAllAnnotationsGroupedByDocId();
  const localByCanonical = new Map<string, LibraryDocumentFull>();
  let duplicatesPrevented = 0;

  for (const doc of localDocs) {
    const priorState = stateByDocId.get(doc.id);
    const resolved = registry.register(
      extractCanonicalInputFromDoc(doc, priorState?.zotero_key),
      doc.id,
    );
    if (localByCanonical.has(resolved.canonicalKey)) {
      duplicatesPrevented += 1;
      continue;
    }
    localByCanonical.set(resolved.canonicalKey, doc);
    if (priorState) {
      stateByCanonical.set(resolved.canonicalKey, priorState);
    }
  }

  const libraryVersionBefore = await options.client.getLibraryVersion();
  const { items: remoteItems, libraryVersion: fetchedVersion } = await options.client.fetchItems();
  const { annotations: remoteAnnotationsAll } = await options.client.fetchAnnotations();
  let currentRemoteLibraryVersion = Math.max(libraryVersionBefore, fetchedVersion);

  const remoteAnnotationsByParent = new Map<string, ZoteroSyncAnnotation[]>();
  for (const ann of remoteAnnotationsAll) {
    const list = remoteAnnotationsByParent.get(ann.parentItem) ?? [];
    list.push(ann);
    remoteAnnotationsByParent.set(ann.parentItem, list);
  }

  const remoteByCanonical = new Map<string, ZoteroSyncItem>();
  for (const item of remoteItems) {
    const resolved = registry.register(extractCanonicalInputFromZoteroItem(item));
    if (remoteByCanonical.has(resolved.canonicalKey)) {
      duplicatesPrevented += 1;
      continue;
    }
    if (resolved.mergedFromKeys.length > 0) {
      for (const oldKey of resolved.mergedFromKeys) {
        const movedLocal = localByCanonical.get(oldKey);
        if (movedLocal && !localByCanonical.has(resolved.canonicalKey)) {
          localByCanonical.set(resolved.canonicalKey, movedLocal);
          localByCanonical.delete(oldKey);
        }
        const movedState = stateByCanonical.get(oldKey);
        if (movedState && !stateByCanonical.has(resolved.canonicalKey)) {
          stateByCanonical.set(resolved.canonicalKey, movedState);
          stateByCanonical.delete(oldKey);
        }
      }
    }
    remoteByCanonical.set(resolved.canonicalKey, item);
  }

  const allKeys = Array.from(
    new Set<string>([...localByCanonical.keys(), ...remoteByCanonical.keys()]),
  ).sort();

  let pulledNew = 0;
  let pushedNew = 0;
  let updatedLocal = 0;
  let updatedRemote = 0;
  let annotationsPulled = 0;
  let annotationsPushed = 0;
  let skippedUnchanged = 0;
  const conflicts: ZoteroConflictRecord[] = [];

  const pendingPushItems: Array<{
    canonicalKey: string;
    doc: LibraryDocumentFull;
    localAnns: PdfAnnotationRecord[];
    remoteItem?: ZoteroSyncItem;
    remoteAnns: ZoteroSyncAnnotation[];
    writeItem: ZoteroWriteItem;
    isNew: boolean;
    expectedVersion?: number;
  }> = [];

  const pendingAnnotationPushes: Array<{
    canonicalKey: string;
    zoteroKey: string;
    writeAnnotations: ZoteroWriteAnnotation[];
    syncRecord?: {
      docId: string;
      zoteroVersion: number;
      nextRemoteItem: ZoteroSyncItem;
      baseRemoteAnns: ZoteroSyncAnnotation[];
      localHash: string;
      aliases: string[];
    };
  }> = [];

  const nowIso = new Date().toISOString();
  const localBatch: PendingLocalSyncBatch = {
    docInserts: [],
    docUpdates: [],
    annotationInserts: [],
    syncStates: [],
  };

  for (const canonicalKey of allKeys) {
    const localDoc = localByCanonical.get(canonicalKey);
    const remoteItem = remoteByCanonical.get(canonicalKey);
    const prevState =
      stateByCanonical.get(canonicalKey) ??
      (localDoc ? stateByDocId.get(localDoc.id) : undefined) ??
      (remoteItem ? stateByZoteroKey.get(remoteItem.key) : undefined);

    if (remoteItem && !localDoc) {
      if (direction === 'push') {
        skippedUnchanged += 1;
        continue;
      }
      const createdDoc = stageRemoteItemIntoBatch(localBatch, {
        item: remoteItem,
        canonicalKey,
        councilId: options.councilId,
        collectionId: options.collectionId,
        now: nowIso,
      });
      const rAnns = remoteAnnotationsByParent.get(remoteItem.key) ?? [];
      const { pulledCount, updatedList } = stageRemoteAnnotationsIntoBatch(
        localBatch,
        createdDoc.id,
        [],
        rAnns,
        nowIso,
      );
      annotationsPulled += pulledCount;
      annotationsByDocId.set(createdDoc.id, updatedList);
      localByCanonical.set(canonicalKey, createdDoc);
      pulledNew += 1;

      const localHash = computeDocFingerprintHash(createdDoc, updatedList);
      const remoteHash = computeRemoteFingerprintHash(remoteItem, rAnns);
      localBatch.syncStates.push({
        canonical_key: canonicalKey,
        doc_id: createdDoc.id,
        zotero_key: remoteItem.key,
        zotero_version: remoteItem.version,
        local_hash: localHash,
        remote_hash: remoteHash,
        aliases_json: JSON.stringify(registry.getAliases(canonicalKey)),
        last_synced_at: nowIso,
      });
      continue;
    }

    if (localDoc && !remoteItem) {
      if (direction === 'pull') {
        skippedUnchanged += 1;
        continue;
      }
      const localAnns = annotationsByDocId.get(localDoc.id) ?? [];
      pendingPushItems.push({
        canonicalKey,
        doc: localDoc,
        localAnns,
        remoteAnns: [],
        writeItem: buildZoteroWriteItem(localDoc, canonicalKey),
        isNew: true,
      });
      continue;
    }

    if (localDoc && remoteItem) {
      const localAnns = annotationsByDocId.get(localDoc.id) ?? [];
      const remoteAnns = remoteAnnotationsByParent.get(remoteItem.key) ?? [];
      const localHash = computeDocFingerprintHash(localDoc, localAnns);
      const remoteHash = computeRemoteFingerprintHash(remoteItem, remoteAnns);

      const localChanged = prevState ? localHash !== prevState.local_hash : localHash !== remoteHash;
      const remoteChanged = prevState ? remoteHash !== prevState.remote_hash : localHash !== remoteHash;

      if (!localChanged && !remoteChanged) {
        skippedUnchanged += 1;
        if (!prevState || prevState.canonical_key !== canonicalKey) {
          localBatch.syncStates.push({
            canonical_key: canonicalKey,
            doc_id: localDoc.id,
            zotero_key: remoteItem.key,
            zotero_version: remoteItem.version,
            local_hash: localHash,
            remote_hash: remoteHash,
            aliases_json: JSON.stringify(registry.getAliases(canonicalKey)),
            last_synced_at: nowIso,
          });
        }
        continue;
      }

      if (localChanged && remoteChanged) {
        conflicts.push({
          canonicalKey,
          docId: localDoc.id,
          zoteroKey: remoteItem.key,
          reason: 'both_modified',
          resolution: conflictPolicy,
          localVersionHash: localHash,
          remoteVersionHash: remoteHash,
        });

        if (conflictPolicy === 'manual') {
          continue;
        }
        if (conflictPolicy === 'remote_wins') {
          if (direction !== 'push') {
            const updatedDoc = stageRemoteItemIntoBatch(localBatch, {
              item: remoteItem,
              canonicalKey,
              existingDoc: localDoc,
              now: nowIso,
            });
            const { pulledCount, updatedList } = stageRemoteAnnotationsIntoBatch(
              localBatch,
              updatedDoc.id,
              localAnns,
              remoteAnns,
              nowIso,
            );
            annotationsPulled += pulledCount;
            annotationsByDocId.set(updatedDoc.id, updatedList);
            updatedLocal += 1;
            const nextLocalHash = computeDocFingerprintHash(updatedDoc, updatedList);
            localBatch.syncStates.push({
              canonical_key: canonicalKey,
              doc_id: updatedDoc.id,
              zotero_key: remoteItem.key,
              zotero_version: remoteItem.version,
              local_hash: nextLocalHash,
              remote_hash: remoteHash,
              aliases_json: JSON.stringify(registry.getAliases(canonicalKey)),
              last_synced_at: nowIso,
            });
          }
          continue;
        }
        if (direction !== 'pull') {
          pendingPushItems.push({
            canonicalKey,
            doc: localDoc,
            localAnns,
            remoteItem,
            remoteAnns,
            writeItem: buildZoteroWriteItem(localDoc, canonicalKey, remoteItem.key, remoteItem.version),
            isNew: false,
            expectedVersion: remoteItem.version,
          });
        }
        continue;
      }

      if (remoteChanged && !localChanged) {
        if (direction === 'push') {
          skippedUnchanged += 1;
          continue;
        }
        const updatedDoc = stageRemoteItemIntoBatch(localBatch, {
          item: remoteItem,
          canonicalKey,
          existingDoc: localDoc,
          now: nowIso,
        });
        const { pulledCount, updatedList } = stageRemoteAnnotationsIntoBatch(
          localBatch,
          updatedDoc.id,
          localAnns,
          remoteAnns,
          nowIso,
        );
        annotationsPulled += pulledCount;
        annotationsByDocId.set(updatedDoc.id, updatedList);
        updatedLocal += 1;
        const nextLocalHash = computeDocFingerprintHash(updatedDoc, updatedList);
        localBatch.syncStates.push({
          canonical_key: canonicalKey,
          doc_id: updatedDoc.id,
          zotero_key: remoteItem.key,
          zotero_version: remoteItem.version,
          local_hash: nextLocalHash,
          remote_hash: remoteHash,
          aliases_json: JSON.stringify(registry.getAliases(canonicalKey)),
          last_synced_at: nowIso,
        });
        continue;
      }

      if (localChanged && !remoteChanged) {
        if (direction === 'pull') {
          skippedUnchanged += 1;
          continue;
        }
        pendingPushItems.push({
          canonicalKey,
          doc: localDoc,
          localAnns,
          remoteItem,
          remoteAnns,
          writeItem: buildZoteroWriteItem(
            localDoc,
            canonicalKey,
            remoteItem.key,
            prevState?.zotero_version ?? remoteItem.version,
          ),
          isNew: false,
          expectedVersion: prevState?.zotero_version ?? remoteItem.version,
        });
      }
    }
  }

  // Commit all local pull/merge mutations + sync states in ONE SQLite transaction
  flushLocalSyncBatch(localBatch);

  const pushedSyncStates: ZoteroSyncStateRow[] = [];

  for (let i = 0; i < pendingPushItems.length; i += batchSize) {
    const batch = pendingPushItems.slice(i, i + batchSize);
    const writeItems = batch.map((b) => b.writeItem);
    let writeRes = await options.client.upsertItems(writeItems, currentRemoteLibraryVersion);

    if (writeRes.conflict && writeRes.status === 412) {
      const latestVersion = Math.max(writeRes.libraryVersion, await options.client.getLibraryVersion());
      currentRemoteLibraryVersion = latestVersion;
      if (conflictPolicy === 'local_wins') {
        const retriedItems = batch.map((b) => ({
          ...b.writeItem,
          ...(b.remoteItem ? { version: latestVersion } : {}),
        }));
        writeRes = await options.client.upsertItems(retriedItems, latestVersion);
      } else {
        for (const entry of batch) {
          conflicts.push({
            canonicalKey: entry.canonicalKey,
            docId: entry.doc.id,
            zoteroKey: entry.remoteItem?.key ?? '',
            reason: 'version_mismatch_412',
            resolution: conflictPolicy,
            localVersionHash: computeDocFingerprintHash(entry.doc, entry.localAnns),
            remoteVersionHash: entry.remoteItem
              ? computeRemoteFingerprintHash(entry.remoteItem, entry.remoteAnns)
              : '',
          });
        }
        continue;
      }
    }

    currentRemoteLibraryVersion = Math.max(currentRemoteLibraryVersion, writeRes.libraryVersion);

    for (let idx = 0; idx < batch.length; idx += 1) {
      const entry = batch[idx];
      const ok = writeRes.successful[String(idx)];
      if (!ok) {
        if (writeRes.failed[String(idx)]?.code === 412) {
          conflicts.push({
            canonicalKey: entry.canonicalKey,
            docId: entry.doc.id,
            zoteroKey: entry.remoteItem?.key ?? '',
            reason: 'version_mismatch_412',
            resolution: conflictPolicy,
            localVersionHash: computeDocFingerprintHash(entry.doc, entry.localAnns),
            remoteVersionHash: entry.remoteItem
              ? computeRemoteFingerprintHash(entry.remoteItem, entry.remoteAnns)
              : '',
          });
        }
        continue;
      }

      if (entry.isNew) {
        pushedNew += 1;
      } else {
        updatedRemote += 1;
      }

      const existingRemoteAnnFps = new Set<string>(
        entry.remoteAnns.map((a) => annotationFingerprint(zoteroAnnotationToNormalized(a))),
      );
      const missingRemoteAnns = entry.localAnns
        .filter(
          (a) =>
            !existingRemoteAnnFps.has(
              annotationFingerprint({ page: a.page, quote: a.quote, note: a.note, color: a.color }),
            ),
        )
        .map((a) => buildZoteroWriteAnnotation(a, ok.key));

      const nextRemoteItem: ZoteroSyncItem = {
        key: ok.key,
        version: ok.version,
        data: entry.writeItem.data,
      };
      const localHash = computeDocFingerprintHash(entry.doc, entry.localAnns);
      const aliases = Array.from(
        new Set([...registry.getAliases(entry.canonicalKey), `zotero:${ok.key}`]),
      ).sort();

      if (missingRemoteAnns.length > 0) {
        pendingAnnotationPushes.push({
          canonicalKey: entry.canonicalKey,
          zoteroKey: ok.key,
          writeAnnotations: missingRemoteAnns,
          syncRecord: {
            docId: entry.doc.id,
            zoteroVersion: ok.version,
            nextRemoteItem,
            baseRemoteAnns: entry.remoteAnns,
            localHash,
            aliases,
          },
        });
      } else {
        const remoteHash = computeRemoteFingerprintHash(nextRemoteItem, entry.remoteAnns);
        pushedSyncStates.push({
          canonical_key: entry.canonicalKey,
          doc_id: entry.doc.id,
          zotero_key: ok.key,
          zotero_version: ok.version,
          local_hash: localHash,
          remote_hash: remoteHash,
          aliases_json: JSON.stringify(aliases),
          last_synced_at: nowIso,
        });
      }
    }
  }

  const confirmedAnnsByCanonical = new Map<string, ZoteroSyncAnnotation[]>();
  const failedAnnCanonicals = new Set<string>();
  const allPendingAnnRefs: Array<{ canonicalKey: string; zoteroKey: string; writeAnn: ZoteroWriteAnnotation }> = [];
  for (const group of pendingAnnotationPushes) {
    for (const wa of group.writeAnnotations) {
      allPendingAnnRefs.push({ canonicalKey: group.canonicalKey, zoteroKey: group.zoteroKey, writeAnn: wa });
    }
  }
  for (let i = 0; i < allPendingAnnRefs.length; i += batchSize) {
    const refBatch = allPendingAnnRefs.slice(i, i + batchSize);
    let annRes = await options.client.upsertAnnotations(
      refBatch.map((r) => r.writeAnn),
      currentRemoteLibraryVersion,
    );
    if (annRes.conflict && annRes.status === 412) {
      const latestVersion = Math.max(annRes.libraryVersion, await options.client.getLibraryVersion());
      currentRemoteLibraryVersion = latestVersion;
      if (conflictPolicy === 'local_wins') {
        annRes = await options.client.upsertAnnotations(
          refBatch.map((r) => r.writeAnn),
          latestVersion,
        );
      }
    }
    currentRemoteLibraryVersion = Math.max(currentRemoteLibraryVersion, annRes.libraryVersion);
    if (annRes.conflict) {
      for (const ref of refBatch) {
        failedAnnCanonicals.add(ref.canonicalKey);
      }
      continue;
    }
    annotationsPushed += Object.keys(annRes.successful).length;
    for (let bIdx = 0; bIdx < refBatch.length; bIdx += 1) {
      const okAnn = annRes.successful[String(bIdx)];
      if (!okAnn) {
        failedAnnCanonicals.add(refBatch[bIdx].canonicalKey);
        continue;
      }
      const ref = refBatch[bIdx];
      const list = confirmedAnnsByCanonical.get(ref.canonicalKey) ?? [];
      list.push({
        key: okAnn.key,
        version: okAnn.version,
        parentItem: ref.zoteroKey,
        data: ref.writeAnn.data,
      });
      confirmedAnnsByCanonical.set(ref.canonicalKey, list);
    }
  }
  for (const group of pendingAnnotationPushes) {
    if (!group.syncRecord) continue;
    const confirmed = confirmedAnnsByCanonical.get(group.canonicalKey) ?? [];
    const combinedRemoteAnns: ZoteroSyncAnnotation[] = [
      ...group.syncRecord.baseRemoteAnns,
      ...confirmed,
    ];
    const remoteHash = computeRemoteFingerprintHash(group.syncRecord.nextRemoteItem, combinedRemoteAnns);
    const maxAnnVersion = confirmed.reduce((acc, a) => Math.max(acc, a.version), group.syncRecord.zoteroVersion);
    pushedSyncStates.push({
      canonical_key: group.canonicalKey,
      doc_id: group.syncRecord.docId,
      zotero_key: group.zoteroKey,
      zotero_version: Math.max(group.syncRecord.zoteroVersion, maxAnnVersion),
      local_hash: failedAnnCanonicals.has(group.canonicalKey) ? '' : group.syncRecord.localHash,
      remote_hash: remoteHash,
      aliases_json: JSON.stringify(group.syncRecord.aliases),
      last_synced_at: nowIso,
    });
  }
  saveZoteroSyncStatesBatch(pushedSyncStates);

  return {
    ok: true,
    direction,
    conflictPolicy,
    libraryVersionBefore,
    libraryVersionAfter: currentRemoteLibraryVersion,
    pulledNew,
    pushedNew,
    updatedLocal,
    updatedRemote,
    annotationsPulled,
    annotationsPushed,
    skippedUnchanged,
    duplicatesPrevented,
    totalCanonicalKeys: registry.size(),
    conflicts,
    syncedAt: nowIso,
  };
}

export function exportCouncilLibraryToZoteroSnapshot(): ZoteroLocalSnapshot {
  const docs = listLibraryDocuments();
  const states = listZoteroSyncStates();
  const annotationsByDocId = listAllAnnotationsGroupedByDocId();
  const stateByDocId = new Map<string, ZoteroSyncStateRow>();
  for (const st of states) {
    stateByDocId.set(st.doc_id, st);
  }

  const items: ZoteroSyncItem[] = [];
  const annotations: ZoteroSyncAnnotation[] = [];
  let version = 1;

  for (let idx = 0; idx < docs.length; idx += 1) {
    const doc = docs[idx];
    const st = stateByDocId.get(doc.id);
    const canonicalKey =
      st?.canonical_key ??
      computeCanonicalKey(extractCanonicalInputFromDoc(doc, st?.zotero_key));
    const zoteroKey = st?.zotero_key ?? `CL${crypto.createHash('sha1').update(canonicalKey).digest('hex').slice(0, 6).toUpperCase()}`;
    const writeItem = buildZoteroWriteItem(doc, canonicalKey, zoteroKey, st?.zotero_version ?? 1);
    items.push({
      key: zoteroKey,
      version: st?.zotero_version ?? 1,
      data: writeItem.data,
    });
    version = Math.max(version, st?.zotero_version ?? 1);

    const docAnns = annotationsByDocId.get(doc.id) ?? [];
    for (let aIdx = 0; aIdx < docAnns.length; aIdx += 1) {
      const ann = docAnns[aIdx];
      const wa = buildZoteroWriteAnnotation(ann, zoteroKey);
      annotations.push({
        key: `CA${crypto.createHash('sha1').update(`${zoteroKey}:${ann.id}`).digest('hex').slice(0, 6).toUpperCase()}`,
        version: 1,
        parentItem: zoteroKey,
        data: wa.data,
      });
    }
  }

  return {
    version,
    exportedAt: new Date().toISOString(),
    items,
    annotations,
  };
}

export async function syncZoteroLocalSnapshotFile(params: {
  snapshotPath: string;
  conflictPolicy?: ZoteroConflictPolicy;
  direction?: ZoteroSyncDirection;
  councilId?: string | null;
  collectionId?: string | null;
}): Promise<ZoteroTwoWaySyncResult & { snapshotPath: string }> {
  let seed: ZoteroLocalSnapshot = {
    version: 1,
    exportedAt: new Date().toISOString(),
    items: [],
    annotations: [],
  };
  try {
    const raw = await fs.promises.readFile(params.snapshotPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ZoteroLocalSnapshot>;
    seed = {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      exportedAt: parsed.exportedAt ?? new Date().toISOString(),
      items: Array.isArray(parsed.items) ? parsed.items : [],
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }
  const client = new InMemoryZoteroApiClient({
    items: seed.items,
    annotations: seed.annotations,
    libraryVersion: seed.version,
  });
  const result = await runZoteroTwoWaySync({
    client,
    conflictPolicy: params.conflictPolicy,
    direction: params.direction,
    councilId: params.councilId,
    collectionId: params.collectionId,
  });
  const updatedSnapshot: ZoteroLocalSnapshot = {
    version: result.libraryVersionAfter,
    exportedAt: result.syncedAt,
    items: client.getAllItemsSnapshot(),
    annotations: client.getAllAnnotationsSnapshot(),
  };
  const tmpSnapshotPath = `${params.snapshotPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.writeFile(tmpSnapshotPath, JSON.stringify(updatedSnapshot, null, 2), 'utf8');
    await fs.promises.rename(tmpSnapshotPath, params.snapshotPath);
  } catch (err) {
    try {
      await fs.promises.unlink(tmpSnapshotPath);
    } catch {}
    throw err;
  }
  return {
    ...result,
    snapshotPath: params.snapshotPath,
  };
}

export function getZoteroSyncAliasesForDoc(doc: LibraryDocumentFull): string[] {
  return extractAllIdentityAliases(extractCanonicalInputFromDoc(doc));
}
