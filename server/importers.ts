import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeDoi } from '../src/council/academicGraph';
import { isSafeExternalUrl } from '../src/council/protocol';
import { normalizeArxivId, resolveOpenAccessFullText, searchCrossref, searchPubMed, type ResolvedAcademicMetadata } from './academicSearch';
import {
  findLibraryDocumentByDoi,
  findOrCreateLibraryCollectionByName,
  getLibraryDocumentDetail,
  setDocumentCouncilLink,
  updateLibraryDocumentMetadata,
  type LibraryDocumentDetailFull,
} from './libraryDb';
import { ingestLibraryDocument } from './ragVault';
import { safeFetchWithManualRedirects } from './ssrfGuard';

export type DetectedIdentifierKind = 'doi' | 'arxiv' | 'pmid' | 'url';
export interface DetectedIdentifier { raw: string; kind: DetectedIdentifierKind; value: string; doi?: string; arxivId?: string; pmid?: string; url?: string; }
export interface ParsedReferenceRecord { citeKey?: string; entryType?: string; title: string; authors: string[]; year?: number; venue?: string; doi?: string; arxivId?: string; pmid?: string; url?: string; abstract?: string; tags: string[]; }
export interface LibraryImportSummary { documents: LibraryDocumentDetailFull[]; errors: Array<{ input?: string; filename?: string; error: string }>; }
export interface ZoteroSyncParams { mode: 'local' | 'web'; sqlitePath?: string; userId?: string; apiKey?: string; collectionId?: string | null; councilId?: string | null; maxItems?: number; signal?: AbortSignal; }

const BATCH_CONCURRENCY = 6;
const dedupe = <T>(xs: T[]): T[] => Array.from(new Set(xs));
const extractYear = (raw?: string): number | undefined => { const m = (raw || '').match(/\b(19|20)\d{2}\b/); return m ? Number(m[0]) : undefined; };
export const isPdfBuffer = (buf: Buffer): boolean => buf.byteLength >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
export const safeSlugFilename = (base: string, ext: string): string => `${base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'document'}${ext}`;
const normalizeAuthorName = (raw: string): string => {
  const cleaned = raw.trim();
  if (!cleaned.includes(',')) return cleaned;
  const [last, first] = cleaned.split(',').map((p) => p.trim());
  return first ? `${first} ${last}` : last;
};
const cleanLatexText = (raw: string): string =>
  raw.replace(/\\&/g, '&').replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/\\['"`^~=.uvH]\{?([A-Za-z])\}?/g, '$1').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();

async function runBatchImport<T>(
  items: T[],
  worker: (item: T) => Promise<LibraryDocumentDetailFull>,
  getLabel: (item: T) => string,
  fallbackError: string,
  concurrency = BATCH_CONCURRENCY,
): Promise<LibraryImportSummary> {
  const slots = new Array<{ doc?: LibraryDocumentDetailFull; err?: { input: string; error: string } }>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        try {
          slots[idx] = { doc: await worker(items[idx]) };
        } catch (err) {
          slots[idx] = { err: { input: getLabel(items[idx]), error: err instanceof Error ? err.message : fallbackError } };
        }
      }
    }),
  );
  const documents: LibraryDocumentDetailFull[] = [];
  const errors: Array<{ input?: string; error: string }> = [];
  for (const s of slots) {
    if (s?.doc) documents.push(s.doc);
    else if (s?.err) errors.push(s.err);
  }
  return { documents, errors };
}

export function classifyImportIdentifier(rawInput: string): DetectedIdentifier | null {
  const raw = rawInput.trim().replace(/^[\s•*-]+/, '').trim();
  if (!raw || raw.startsWith('#')) return null;

  const arxivFromUrl = raw.match(/arxiv\.org\/(?:abs|pdf|html)\/([^\s?#]+?)(?:\.pdf)?(?:$|[?#])/i);
  if (arxivFromUrl) {
    const id = normalizeArxivId(arxivFromUrl[1]);
    if (id) return { raw, kind: 'arxiv', value: id, arxivId: id, url: `https://arxiv.org/abs/${id}` };
  }
  const explicitArxiv = normalizeArxivId(raw);
  if (explicitArxiv) return { raw, kind: 'arxiv', value: explicitArxiv, arxivId: explicitArxiv };

  const pubmedUrl = raw.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{6,9})/i);
  if (pubmedUrl) return { raw, kind: 'pmid', value: pubmedUrl[1], pmid: pubmedUrl[1], url: raw };
  const pmidExplicit = raw.match(/^pmid\s*[:#]?\s*(\d{6,9})$/i);
  if (pmidExplicit) return { raw, kind: 'pmid', value: pmidExplicit[1], pmid: pmidExplicit[1] };
  if (/^\d{7,9}$/.test(raw)) return { raw, kind: 'pmid', value: raw, pmid: raw };

  const doiUrlMatch = raw.match(/(?:https?:\/\/)?(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[^\s?#]+)/i);
  if (doiUrlMatch) {
    const cleanDoi = normalizeDoi(doiUrlMatch[1]);
    if (cleanDoi) return { raw, kind: 'doi', value: cleanDoi, doi: cleanDoi, url: `https://doi.org/${cleanDoi}` };
  }
  const strippedDoi = raw.replace(/^doi\s*:\s*/i, '').trim();
  if (/^10\.\d{4,9}\/[^\s]+$/.test(strippedDoi)) {
    const cleanDoi = normalizeDoi(strippedDoi);
    if (cleanDoi) return { raw, kind: 'doi', value: cleanDoi, doi: cleanDoi };
  }
  if (/^https?:\/\/\S+$/i.test(raw)) {
    const embeddedDoi = raw.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/);
    return { raw, kind: 'url', value: raw, url: raw, doi: embeddedDoi ? normalizeDoi(embeddedDoi[1]) : undefined };
  }
  return null;
}

export function parseIdentifierLines(text: string): DetectedIdentifier[] {
  const out: DetectedIdentifier[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/[\r\n;]+/)) {
    const detected = classifyImportIdentifier(line);
    if (!detected) continue;
    const key = `${detected.kind}:${detected.value.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(detected);
    }
  }
  return out;
}

export function detectReferenceFormat(content: string): 'bibtex' | 'ris' {
  return /^\s*TY\s{1,2}-\s/m.test(content.slice(0, 2000)) && /^\s*ER\s{1,2}-/m.test(content) ? 'ris' : 'bibtex';
}

function readBalanced(src: string, start: number, openChar: string, closeChar: string): [string, number] {
  let depth = 1;
  let pos = start;
  while (pos < src.length && depth > 0) {
    const ch = src[pos];
    if (ch === '\\') { pos += 2; continue; }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) depth -= 1;
    pos += 1;
  }
  return [src.slice(start, Math.max(start, pos - 1)), pos];
}

export function parseBibtexEntries(content: string): ParsedReferenceRecord[] {
  const entries: ParsedReferenceRecord[] = [];
  const src = content.replace(/\r\n/g, '\n');
  let i = 0;

  while (i < src.length) {
    const atIdx = src.indexOf('@', i);
    if (atIdx === -1) break;
    const headerMatch = src.slice(atIdx).match(/^@([A-Za-z]+)\s*[{(]/);
    if (!headerMatch) { i = atIdx + 1; continue; }

    const entryType = headerMatch[1].toLowerCase();
    const openChar = headerMatch[0][headerMatch[0].length - 1];
    const [rawBody, nextPos] = readBalanced(src, atIdx + headerMatch[0].length, openChar, openChar === '{' ? '}' : ')');
    i = nextPos;
    if (entryType === 'comment' || entryType === 'preamble' || entryType === 'string') continue;

    const body = rawBody.trim();
    const firstComma = body.indexOf(',');
    if (firstComma === -1) continue;
    const citeKey = body.slice(0, firstComma).trim();
    const fieldsStr = body.slice(firstComma + 1);

    const fields: Record<string, string> = {};
    let fPos = 0;
    while (fPos < fieldsStr.length) {
      while (fPos < fieldsStr.length && /[\s,]/.test(fieldsStr[fPos])) fPos += 1;
      const eqIdx = fieldsStr.indexOf('=', fPos);
      if (eqIdx === -1) break;
      const fieldName = fieldsStr.slice(fPos, eqIdx).trim().toLowerCase();
      let vPos = eqIdx + 1;
      while (vPos < fieldsStr.length && /\s/.test(fieldsStr[vPos])) vPos += 1;
      if (vPos >= fieldsStr.length) break;

      let value = '';
      if (fieldsStr[vPos] === '{') {
        [value, vPos] = readBalanced(fieldsStr, vPos + 1, '{', '}');
      } else if (fieldsStr[vPos] === '"') {
        const vStart = ++vPos;
        while (vPos < fieldsStr.length && fieldsStr[vPos] !== '"') vPos += fieldsStr[vPos] === '\\' ? 2 : 1;
        value = fieldsStr.slice(vStart, vPos++);
      } else {
        const vStart = vPos;
        while (vPos < fieldsStr.length && fieldsStr[vPos] !== ',' && fieldsStr[vPos] !== '\n') vPos += 1;
        value = fieldsStr.slice(vStart, vPos).trim();
      }
      if (fieldName) fields[fieldName] = cleanLatexText(value);
      fPos = vPos;
    }

    const title = fields.title || citeKey;
    if (!title) continue;
    const doi = normalizeDoi(fields.doi);
    entries.push({
      citeKey,
      entryType,
      title,
      authors: fields.author ? fields.author.split(/\s+and\s+/i).map(normalizeAuthorName).filter(Boolean) : [],
      year: extractYear(fields.year),
      venue: fields.journal || fields.booktitle || fields.publisher || undefined,
      doi,
      arxivId: normalizeArxivId(fields.eprint) || normalizeArxivId(fields.arxivid) || normalizeArxivId(fields.url),
      pmid: (fields.pmid || '').match(/\d{6,9}/)?.[0],
      url: fields.url || (doi ? `https://doi.org/${doi}` : undefined),
      abstract: fields.abstract || undefined,
      tags: fields.keywords ? fields.keywords.split(/[;,]+/).map((k) => k.trim().toLowerCase()).filter(Boolean) : [],
    });
  }
  return entries;
}

export function parseRisEntries(content: string): ParsedReferenceRecord[] {
  const records: ParsedReferenceRecord[] = [];
  let current: Record<string, string[]> | null = null;
  let lastTag: string | null = null;

  const flush = () => {
    if (!current) return;
    const cur = current;
    current = null;
    lastTag = null;
    const title = (cur.TI?.[0] || cur.T1?.[0] || cur.CT?.[0] || '').trim();
    if (!title) return;
    const doi = normalizeDoi(cur.DO?.[0] || cur.DI?.[0]);
    const url = cur.UR?.[0] || cur.L1?.[0] || (doi ? `https://doi.org/${doi}` : undefined);
    const pmidCandidate = (cur.AN?.[0] || cur.M1?.[0] || '').trim();
    records.push({
      entryType: cur.TY?.[0]?.toLowerCase(),
      title,
      authors: [...(cur.AU ?? []), ...(cur.A1 ?? [])].map(normalizeAuthorName).filter(Boolean),
      year: extractYear(cur.PY?.[0] || cur.Y1?.[0] || cur.DA?.[0]),
      venue: cur.JO?.[0] || cur.JF?.[0] || cur.T2?.[0] || cur.PB?.[0],
      doi,
      arxivId: normalizeArxivId(url) || normalizeArxivId(cur.AN?.[0]),
      pmid: /^\d{6,9}$/.test(pmidCandidate) ? pmidCandidate : undefined,
      url,
      abstract: (cur.AB ?? cur.N2 ?? []).join(' ').trim() || undefined,
      tags: (cur.KW ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean),
    });
  };

  for (const line of content.replace(/\r\n/g, '\n').split('\n')) {
    const tagMatch = line.match(/^([A-Z0-9]{2})\s{1,2}-\s?(.*)$/);
    if (tagMatch) {
      const [, tag, rawVal] = tagMatch;
      const val = rawVal.trim();
      if (tag === 'TY') { flush(); current = { TY: [val] }; lastTag = 'TY'; }
      else if (tag === 'ER') flush();
      else { current ??= {}; (current[tag] ??= []); if (val) current[tag].push(val); lastTag = tag; }
    } else if (current && lastTag && line.trim()) {
      const arr = current[lastTag];
      if (arr?.length) arr[arr.length - 1] = `${arr[arr.length - 1]} ${line.trim()}`;
    }
  }
  flush();
  return records;
}

export async function fetchRemoteDocumentBuffer(
  url: string,
  maxBytes = 20 * 1024 * 1024,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; contentType: string; finalUrl: string } | null> {
  if (!isSafeExternalUrl(url)) return null;
  try {
    const fetched = await safeFetchWithManualRedirects(url, {
      requirePublicDomain: true,
      maxRedirects: 5,
      timeoutMs: 18_000,
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CouncilResearchStudio/3.0)',
        Accept: 'application/pdf,text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      },
    });
    if (!fetched.response.ok || !fetched.response.body) {
      void fetched.response.body?.cancel().catch(() => {});
      return null;
    }
    const contentType = (fetched.response.headers.get('content-type') ?? '').toLowerCase();
    const reader = fetched.response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await reader.cancel().catch(() => {});
    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    return buffer.byteLength ? { buffer, contentType, finalUrl: fetched.finalUrl } : null;
  } catch {
    return null;
  }
}

function buildBibliographicMarkdown(meta: ResolvedAcademicMetadata, extraNote?: string): string {
  const lines: string[] = [`# ${meta.title || 'Untitled Research Paper'}`];
  if (meta.authors?.length) lines.push(`**Authors:** ${meta.authors.join(', ')}`);
  const facts = [meta.venue && `Venue: ${meta.venue}`, meta.year && `Year: ${meta.year}`, meta.doi && `DOI: ${meta.doi}`, meta.arxivId && `arXiv: ${meta.arxivId}`, meta.pmid && `PMID: ${meta.pmid}`].filter(Boolean) as string[];
  if (facts.length) lines.push(facts.join(' · '));
  if (meta.landingUrl) lines.push(`**Source:** ${meta.landingUrl}`);
  lines.push('');
  if (meta.abstract) lines.push('## Abstract', '', meta.abstract, '');
  if (extraNote) lines.push('## Notes', '', extraNote);
  return lines.join('\n');
}

const ingestBufferWithMeta = (
  file: { originalname: string; mimetype: string; buffer: Buffer },
  meta: ResolvedAcademicMetadata,
  opts: { councilId?: string | null; collectionIds?: string[]; sourceUrl?: string; tags: string[] },
): Promise<LibraryDocumentDetailFull> =>
  ingestLibraryDocument(
    { ...file, size: file.buffer.byteLength },
    {
      councilId: opts.councilId,
      collectionIds: opts.collectionIds,
      title: meta.title,
      authors: meta.authors,
      year: meta.year,
      venue: meta.venue,
      doi: meta.doi,
      arxivId: meta.arxivId,
      pmid: meta.pmid,
      sourceUrl: opts.sourceUrl ?? meta.landingUrl,
      tags: opts.tags,
    },
  );

async function ingestMetadataOrOaFullText(params: {
  meta: ResolvedAcademicMetadata;
  councilId?: string | null;
  collectionIds?: string[];
  tags?: string[];
  directUrl?: string;
  signal?: AbortSignal;
}): Promise<LibraryDocumentDetailFull> {
  const { councilId, collectionIds, signal } = params;
  let meta: ResolvedAcademicMetadata = { ...params.meta };
  const extraTags = new Set<string>(params.tags ?? []);

  if (meta.doi) {
    const existing = findLibraryDocumentByDoi(meta.doi);
    if (existing) {
      if (councilId) setDocumentCouncilLink(existing.id, councilId, true);
      if (collectionIds?.length) updateLibraryDocumentMetadata(existing.id, { collectionIds: dedupe([...existing.collectionIds, ...collectionIds]) });
      const detail = getLibraryDocumentDetail(existing.id, councilId ?? undefined);
      if (detail) return detail;
    }
  }

  const oa = await resolveOpenAccessFullText({ doi: meta.doi, arxivId: meta.arxivId, pmid: meta.pmid, url: params.directUrl || meta.landingUrl }, signal);
  if (oa?.metadata) {
    const om = oa.metadata;
    meta = {
      ...om,
      ...meta,
      title: meta.title || om.title,
      authors: meta.authors?.length ? meta.authors : om.authors,
      year: meta.year ?? om.year,
      venue: meta.venue || om.venue,
      abstract: meta.abstract || om.abstract,
      doi: meta.doi || om.doi,
      arxivId: meta.arxivId || om.arxivId,
      pmid: meta.pmid || om.pmid,
      landingUrl: meta.landingUrl || om.landingUrl || oa.landingUrl,
    };
  }

  if (oa?.pdfUrl) {
    const fetched = await fetchRemoteDocumentBuffer(oa.pdfUrl, 22 * 1024 * 1024, signal);
    if (fetched && isPdfBuffer(fetched.buffer)) {
      extraTags.add('open-access');
      extraTags.add(`oa-${oa.source}`);
      return ingestBufferWithMeta(
        { originalname: safeSlugFilename(meta.title || meta.arxivId || meta.doi || 'paper', '.pdf'), mimetype: 'application/pdf', buffer: fetched.buffer },
        meta,
        { councilId, collectionIds, sourceUrl: oa.pdfUrl, tags: Array.from(extraTags) },
      );
    }
  }

  if (oa?.fullTextMarkdown && oa.fullTextMarkdown.length >= 200) {
    extraTags.add('open-access');
    extraTags.add('europepmc-jats');
    return ingestBufferWithMeta(
      { originalname: safeSlugFilename(meta.title || meta.pmid || meta.doi || 'europepmc-paper', '.md'), mimetype: 'text/markdown', buffer: Buffer.from(oa.fullTextMarkdown, 'utf8') },
      meta,
      { councilId, collectionIds, sourceUrl: oa.landingUrl || meta.landingUrl, tags: Array.from(extraTags) },
    );
  }

  if (params.directUrl) {
    const fetched = await fetchRemoteDocumentBuffer(params.directUrl, 20 * 1024 * 1024, signal);
    if (fetched) {
      const isPdf = fetched.contentType.includes('application/pdf') || isPdfBuffer(fetched.buffer);
      const ext = isPdf ? '.pdf' : fetched.contentType.includes('html') ? '.html' : '.txt';
      const mime = isPdf ? 'application/pdf' : fetched.contentType.split(';')[0] || 'text/html';
      let urlSlug = 'web-source';
      try { const u = new URL(fetched.finalUrl); urlSlug = path.basename(u.pathname) || u.hostname; } catch {}
      return ingestBufferWithMeta(
        { originalname: safeSlugFilename(meta.title || urlSlug, ext), mimetype: mime, buffer: fetched.buffer },
        meta,
        { councilId, collectionIds, sourceUrl: fetched.finalUrl, tags: dedupe([...extraTags, 'url-import']) },
      );
    }
  }

  if (!meta.title && (meta.pmid || meta.doi)) {
    const hit = meta.pmid ? (await searchPubMed(meta.pmid, 1, signal))[0] : (await searchCrossref(meta.doi!, 1, signal))[0];
    if (hit) {
      meta = { ...meta, title: hit.title, authors: hit.authors, year: hit.publicationYear, venue: hit.venue, abstract: hit.abstract, doi: meta.doi || hit.doi, landingUrl: hit.url };
    }
  }

  if (!meta.title && !meta.abstract) {
    throw new Error(`Could not resolve metadata or full text for ${meta.doi || meta.arxivId || meta.pmid || params.directUrl || 'input'}.`);
  }

  extraTags.add('bibliographic-record');
  return ingestBufferWithMeta(
    { originalname: safeSlugFilename(meta.title || meta.doi || meta.pmid || 'reference', '.md'), mimetype: 'text/markdown', buffer: Buffer.from(buildBibliographicMarkdown(meta), 'utf8') },
    meta,
    { councilId, collectionIds, tags: Array.from(extraTags) },
  );
}

export async function importIdentifiersIntoLibrary(params: {
  text: string;
  councilId?: string | null;
  collectionId?: string | null;
  signal?: AbortSignal;
}): Promise<LibraryImportSummary> {
  const detected = parseIdentifierLines(params.text);
  if (!detected.length) return { documents: [], errors: [{ input: params.text.slice(0, 80), error: 'No valid DOI, arXiv ID, PMID, or URL detected.' }] };
  const collectionIds = params.collectionId ? [params.collectionId] : [];
  return runBatchImport(
    detected.slice(0, 25),
    (item) =>
      ingestMetadataOrOaFullText({
        meta: { doi: item.doi, arxivId: item.arxivId, pmid: item.pmid, landingUrl: item.url },
        directUrl: item.kind === 'url' ? item.url : undefined,
        councilId: params.councilId,
        collectionIds,
        tags: [`import-${item.kind}`],
        signal: params.signal,
      }),
    (item) => item.raw,
    'Identifier import failed.',
  );
}

export async function importReferencesIntoLibrary(params: {
  content: string;
  format?: 'bibtex' | 'ris';
  councilId?: string | null;
  collectionId?: string | null;
  signal?: AbortSignal;
}): Promise<LibraryImportSummary> {
  const content = params.content.trim();
  if (!content) return { documents: [], errors: [{ error: 'Reference content is empty.' }] };
  const format = params.format ?? detectReferenceFormat(content);
  const parsed = format === 'ris' ? parseRisEntries(content) : parseBibtexEntries(content);
  if (!parsed.length) return { documents: [], errors: [{ error: `No valid ${format.toUpperCase()} entries found in input.` }] };
  const collectionIds = params.collectionId ? [params.collectionId] : [];
  return runBatchImport(
    parsed.slice(0, 40),
    (e) =>
      ingestMetadataOrOaFullText({
        meta: { title: e.title, authors: e.authors, year: e.year, venue: e.venue, doi: e.doi, arxivId: e.arxivId, pmid: e.pmid, abstract: e.abstract, landingUrl: e.url },
        councilId: params.councilId,
        collectionIds,
        tags: dedupe([...e.tags, format]),
        signal: params.signal,
      }),
    (e) => e.title,
    'Reference import failed.',
  );
}

export function getDefaultZoteroSqlitePath(): string {
  return path.join(os.homedir(), 'Zotero', 'zotero.sqlite');
}

const queryAllSafe = <T>(zdb: DatabaseSync, sql: string): T[] => {
  try { return zdb.prepare(sql).all() as T[]; } catch { return []; }
};

export async function importFromLocalZoteroSqlite(params: {
  sqlitePath?: string;
  councilId?: string | null;
  collectionId?: string | null;
  maxItems?: number;
  signal?: AbortSignal;
}): Promise<LibraryImportSummary> {
  const rawSourcePath = params.sqlitePath?.trim() || getDefaultZoteroSqlitePath();
  const sourcePath = path.resolve(rawSourcePath);
  if (!/\.(?:sqlite|db)$/i.test(sourcePath)) {
    throw new Error('Zotero SQLite path must point to a .sqlite or .db file.');
  }
  if (!fs.existsSync(sourcePath)) throw new Error(`Zotero SQLite database not found at "${sourcePath}".`);
  const sourceLstat = fs.lstatSync(sourcePath);
  if (sourceLstat.isSymbolicLink() || !sourceLstat.isFile()) {
    throw new Error('Zotero SQLite path must be a regular non-symlink file.');
  }
  const realSourcePath = fs.realpathSync(sourcePath);
  const allowedRoots = [
    os.homedir(),
    path.dirname(getDefaultZoteroSqlitePath()),
  ]
    .filter((r): r is string => Boolean(r))
    .map((r) => {
      try {
        return fs.realpathSync(path.resolve(r));
      } catch {
        return path.resolve(r);
      }
    });
  if (
    params.sqlitePath?.trim() &&
    !allowedRoots.some((root) => realSourcePath === root || realSourcePath.startsWith(`${root}${path.sep}`))
  ) {
    throw new Error('Zotero SQLite path must reside within the user home or default Zotero directory.');
  }

  const zoteroDataDir = path.dirname(realSourcePath);
  const storageDirPath = path.join(zoteroDataDir, 'storage');
  const realStorageRoot = fs.existsSync(storageDirPath) ? fs.realpathSync(storageDirPath) : null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-zotero-sync-'));
  const tmpDbPath = path.join(tmpDir, 'zotero.sqlite');
  let zdb: DatabaseSync | null = null;
  const prepared: Array<{ meta: ResolvedAcademicMetadata; tags: string[]; colls: string[]; localPdf?: string }> = [];

  try {
    fs.copyFileSync(realSourcePath, tmpDbPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${realSourcePath}${suffix}`)) {
        try { fs.copyFileSync(`${realSourcePath}${suffix}`, `${tmpDbPath}${suffix}`); } catch {}
      }
    }
    zdb = new DatabaseSync(tmpDbPath, { readOnly: true });

    const zoteroCollToLibId = new Map<number, string>();
    for (const c of queryAllSafe<{ collectionID: number; collectionName: string; parentCollectionID: number | null }>(
      zdb,
      'SELECT collectionID, collectionName, parentCollectionID FROM collections ORDER BY collectionID ASC',
    )) {
      if (!c.collectionName?.trim()) continue;
      const parentLibId = c.parentCollectionID ? zoteroCollToLibId.get(c.parentCollectionID) ?? null : null;
      zoteroCollToLibId.set(c.collectionID, findOrCreateLibraryCollectionByName(c.collectionName.trim(), parentLibId).id);
    }

    const pushMap = (map: Map<number, string[]>, key: number, val: string) => {
      const arr = map.get(key);
      if (arr) arr.push(val);
      else map.set(key, [val]);
    };

    const itemColls = new Map<number, string[]>();
    for (const r of queryAllSafe<{ collectionID: number; itemID: number }>(zdb, 'SELECT collectionID, itemID FROM collectionItems')) {
      const libCid = zoteroCollToLibId.get(r.collectionID);
      if (libCid) pushMap(itemColls, r.itemID, libCid);
    }

    const itemTags = new Map<number, string[]>();
    for (const r of queryAllSafe<{ itemID: number; name: string }>(zdb, 'SELECT it.itemID, t.name FROM itemTags it JOIN tags t ON t.tagID = it.tagID')) {
      if (r.name?.trim()) pushMap(itemTags, r.itemID, r.name.trim().toLowerCase());
    }

    const itemAuthors = new Map<number, string[]>();
    for (const r of queryAllSafe<{ itemID: number; firstName: string | null; lastName: string | null }>(
      zdb,
      'SELECT ic.itemID, c.firstName, c.lastName FROM itemCreators ic JOIN creators c ON c.creatorID = ic.creatorID ORDER BY ic.itemID, ic.orderIndex ASC',
    )) {
      const full = `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim();
      if (full) pushMap(itemAuthors, r.itemID, full);
    }

    const itemPdfPaths = new Map<number, string>();
    for (const r of queryAllSafe<{ parentItemID: number; path: string | null; contentType: string | null; attKey: string }>(
      zdb,
      'SELECT ia.parentItemID, ia.path, ia.contentType, i.key AS attKey FROM itemAttachments ia JOIN items i ON i.itemID = ia.itemID WHERE ia.parentItemID IS NOT NULL',
    )) {
      if (!r.path || !r.path.startsWith('storage:') || !realStorageRoot) continue;
      const relAttachment = r.path.slice('storage:'.length);
      if (
        !r.attKey ||
        /[\/\\]|\.\.|\0/.test(r.attKey) ||
        !relAttachment ||
        /\0/.test(relAttachment) ||
        !relAttachment.toLowerCase().endsWith('.pdf')
      ) {
        continue;
      }
      const candidate = path.resolve(realStorageRoot, r.attKey, relAttachment);
      if (!candidate.startsWith(`${realStorageRoot}${path.sep}`)) continue;
      try {
        const st = fs.lstatSync(candidate);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        const realCandidate = fs.realpathSync(candidate);
        if (!realCandidate.startsWith(`${realStorageRoot}${path.sep}`)) continue;
        if (!itemPdfPaths.has(r.parentItemID)) itemPdfPaths.set(r.parentItemID, realCandidate);
      } catch {
        continue;
      }
    }

    const maxItems = Math.max(1, Math.min(200, params.maxItems ?? 60));
    const itemRows = zdb
      .prepare(
        `SELECT i.itemID, i.key, it.typeName FROM items i JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
         WHERE it.typeName NOT IN ('attachment', 'note', 'annotation') AND i.itemID NOT IN (SELECT itemID FROM deletedItems)
         ORDER BY i.dateAdded DESC LIMIT ?`,
      )
      .all(maxItems) as Array<{ itemID: number; key: string; typeName: string }>;

    const fieldStmt = zdb.prepare(
      'SELECT f.fieldName, v.value FROM itemData id JOIN fields f ON f.fieldID = id.fieldID JOIN itemDataValues v ON v.valueID = id.valueID WHERE id.itemID = ?',
    );

    for (const item of itemRows) {
      const fields: Record<string, string> = {};
      for (const fr of fieldStmt.all(item.itemID) as Array<{ fieldName: string; value: string }>) fields[fr.fieldName] = String(fr.value ?? '');
      const title = fields.title?.trim();
      if (!title) continue;
      const url = fields.url?.trim() || undefined;
      prepared.push({
        meta: {
          title,
          authors: itemAuthors.get(item.itemID) ?? [],
          year: extractYear(fields.date),
          venue: fields.publicationTitle || fields.proceedingsTitle || fields.bookTitle || undefined,
          doi: normalizeDoi(fields.DOI),
          arxivId: normalizeArxivId(url) || normalizeArxivId(fields.extra),
          abstract: fields.abstractNote?.trim() || undefined,
          landingUrl: url,
        },
        tags: dedupe([...(itemTags.get(item.itemID) ?? []), 'zotero']),
        colls: dedupe([...(itemColls.get(item.itemID) ?? []), ...(params.collectionId ? [params.collectionId] : [])]),
        localPdf: itemPdfPaths.get(item.itemID),
      });
    }
  } finally {
    try { zdb?.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  return runBatchImport(
    prepared,
    async (item) =>
      item.localPdf && fs.existsSync(item.localPdf)
        ? ingestBufferWithMeta(
            { originalname: path.basename(item.localPdf), mimetype: 'application/pdf', buffer: fs.readFileSync(item.localPdf) },
            item.meta,
            { councilId: params.councilId, collectionIds: item.colls, tags: item.tags },
          )
        : ingestMetadataOrOaFullText({ meta: item.meta, councilId: params.councilId, collectionIds: item.colls, tags: item.tags, signal: params.signal }),
    (item) => item.meta.title ?? '',
    'Zotero item import failed.',
  );
}

export async function importFromZoteroWebApi(params: {
  userId: string;
  apiKey?: string;
  councilId?: string | null;
  collectionId?: string | null;
  maxItems?: number;
  signal?: AbortSignal;
}): Promise<LibraryImportSummary> {
  const userId = params.userId.trim();
  if (!userId) throw new Error('Zotero userId is required for Web API sync.');

  const headers: Record<string, string> = { 'Zotero-API-Version': '3', Accept: 'application/json' };
  if (params.apiKey?.trim()) headers['Zotero-API-Key'] = params.apiKey.trim();
  const base = `https://api.zotero.org/users/${encodeURIComponent(userId)}`;

  const zoteroTimeoutSignal = (ms: number): AbortSignal => {
    const timeoutSig = AbortSignal.timeout(ms);
    return params.signal ? AbortSignal.any([params.signal, timeoutSig]) : timeoutSig;
  };
  const zoteroKeyToLibColl = new Map<string, string>();
  try {
    const collRes = await fetch(`${base}/collections?limit=100`, {
      headers,
      redirect: 'error',
      signal: zoteroTimeoutSignal(20_000),
    });
    if (collRes.ok) {
      for (const c of (await collRes.json()) as Array<{ key: string; data?: { name?: string } }>) {
        if (c.data?.name?.trim()) zoteroKeyToLibColl.set(c.key, findOrCreateLibraryCollectionByName(c.data.name.trim()).id);
      }
    } else {
      void collRes.body?.cancel().catch(() => {});
    }
  } catch {}

  const limit = Math.max(1, Math.min(100, params.maxItems ?? 40));
  const itemsRes = await fetch(`${base}/items/top?limit=${limit}&format=json`, {
    headers,
    redirect: 'error',
    signal: zoteroTimeoutSignal(25_000),
  });
  if (!itemsRes.ok) {
    void itemsRes.body?.cancel().catch(() => {});
    throw new Error(`Zotero Web API returned HTTP ${itemsRes.status}. Verify your userId and API key.`);
  }

  type ZoteroWebData = {
    itemType?: string;
    title?: string;
    creators?: Array<{ firstName?: string; lastName?: string; name?: string }>;
    date?: string;
    publicationTitle?: string;
    DOI?: string;
    url?: string;
    abstractNote?: string;
    tags?: Array<{ tag?: string }>;
    collections?: string[];
  };
  const items = ((await itemsRes.json()) as Array<{ key: string; data?: ZoteroWebData }>)
    .map((item) => item.data)
    .filter((d): d is ZoteroWebData => Boolean(d && d.title && d.itemType !== 'attachment' && d.itemType !== 'note'));

  return runBatchImport(
    items,
    (d) =>
      ingestMetadataOrOaFullText({
        meta: {
          title: d.title!.trim(),
          authors: (d.creators ?? []).map((c) => (c.name ? c.name : `${c.firstName ?? ''} ${c.lastName ?? ''}`).trim()).filter(Boolean),
          year: extractYear(d.date),
          venue: d.publicationTitle?.trim() || undefined,
          doi: normalizeDoi(d.DOI),
          arxivId: normalizeArxivId(d.url),
          abstract: d.abstractNote?.trim() || undefined,
          landingUrl: d.url?.trim() || undefined,
        },
        councilId: params.councilId,
        collectionIds: dedupe([
          ...(d.collections ?? []).map((k) => zoteroKeyToLibColl.get(k)).filter((id): id is string => Boolean(id)),
          ...(params.collectionId ? [params.collectionId] : []),
        ]),
        tags: dedupe([...(d.tags ?? []).map((t) => String(t.tag ?? '').trim().toLowerCase()).filter(Boolean), 'zotero']),
        signal: params.signal,
      }),
    (d) => d.title ?? '',
    'Zotero Web item import failed.',
  );
}

export async function importFromZotero(params: ZoteroSyncParams): Promise<LibraryImportSummary> {
  return params.mode === 'web'
    ? importFromZoteroWebApi({ ...params, userId: params.userId ?? '' })
    : importFromLocalZoteroSqlite(params);
}
