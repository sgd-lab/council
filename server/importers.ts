import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeDoi } from '../src/council/academicGraph';
import {
  normalizeArxivId,
  resolveOpenAccessFullText,
  searchCrossref,
  searchPubMed,
  type ResolvedAcademicMetadata,
} from './academicSearch';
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
import { isSafeExternalUrl } from '../src/council/protocol';

export type DetectedIdentifierKind = 'doi' | 'arxiv' | 'pmid' | 'url';

export interface DetectedIdentifier {
  raw: string;
  kind: DetectedIdentifierKind;
  value: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  url?: string;
}

export interface ParsedReferenceRecord {
  citeKey?: string;
  entryType?: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  url?: string;
  abstract?: string;
  tags: string[];
}

export interface LibraryImportSummary {
  documents: LibraryDocumentDetailFull[];
  errors: Array<{ input?: string; filename?: string; error: string }>;
}

// ── Identifier Classification (DOI / arXiv / PMID / URL) ──────────────────────

export function classifyImportIdentifier(rawInput: string): DetectedIdentifier | null {
  const raw = rawInput.trim().replace(/^[\s•*-]+/, '').trim();
  if (!raw || raw.startsWith('#')) return null;

  // 1. Check arXiv URL or ID
  const arxivFromUrl = raw.match(/arxiv\.org\/(?:abs|pdf|html)\/([^\s?#]+?)(?:\.pdf)?(?:$|[?#])/i);
  if (arxivFromUrl) {
    const id = normalizeArxivId(arxivFromUrl[1]);
    if (id) {
      return { raw, kind: 'arxiv', value: id, arxivId: id, url: `https://arxiv.org/abs/${id}` };
    }
  }
  const explicitArxiv = normalizeArxivId(raw);
  if (explicitArxiv) {
    return { raw, kind: 'arxiv', value: explicitArxiv, arxivId: explicitArxiv };
  }

  // 2. Check PubMed URL or PMID
  const pubmedUrl = raw.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{6,9})/i);
  if (pubmedUrl) {
    return { raw, kind: 'pmid', value: pubmedUrl[1], pmid: pubmedUrl[1], url: raw };
  }
  const pmidExplicit = raw.match(/^pmid\s*[:#]?\s*(\d{6,9})$/i);
  if (pmidExplicit) {
    return { raw, kind: 'pmid', value: pmidExplicit[1], pmid: pmidExplicit[1] };
  }
  if (/^\d{7,9}$/.test(raw)) {
    return { raw, kind: 'pmid', value: raw, pmid: raw };
  }

  // 3. Check DOI URL or raw DOI
  const doiUrlMatch = raw.match(/(?:https?:\/\/)?(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[^\s?#]+)/i);
  if (doiUrlMatch) {
    const cleanDoi = normalizeDoi(doiUrlMatch[1]);
    if (cleanDoi) {
      return { raw, kind: 'doi', value: cleanDoi, doi: cleanDoi, url: `https://doi.org/${cleanDoi}` };
    }
  }
  const strippedDoi = raw.replace(/^doi\s*:\s*/i, '').trim();
  if (/^10\.\d{4,9}\/[^\s]+$/.test(strippedDoi)) {
    const cleanDoi = normalizeDoi(strippedDoi);
    if (cleanDoi) {
      return { raw, kind: 'doi', value: cleanDoi, doi: cleanDoi };
    }
  }

  // 4. Generic HTTP(S) URL
  if (/^https?:\/\/\S+$/i.test(raw)) {
    const embeddedDoi = raw.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/);
    const cleanDoi = embeddedDoi ? normalizeDoi(embeddedDoi[1]) : undefined;
    return {
      raw,
      kind: 'url',
      value: raw,
      url: raw,
      doi: cleanDoi,
    };
  }

  return null;
}

export function parseIdentifierLines(text: string): DetectedIdentifier[] {
  const lines = text
    .split(/[\r\n;]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: DetectedIdentifier[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const detected = classifyImportIdentifier(line);
    if (!detected) continue;
    const key = `${detected.kind}:${detected.value.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(detected);
  }
  return out;
}

// ── BibTeX & RIS Parsers ──────────────────────────────────────────────────────

function cleanLatexText(raw: string): string {
  return raw
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/\\['"`^~=.uvH]\{?([A-Za-z])\}?/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectReferenceFormat(content: string): 'bibtex' | 'ris' {
  const sample = content.slice(0, 2000);
  if (/^\s*TY\s{1,2}-\s/m.test(sample) && /^\s*ER\s{1,2}-/m.test(content)) {
    return 'ris';
  }
  return 'bibtex';
}

export function parseBibtexEntries(content: string): ParsedReferenceRecord[] {
  const entries: ParsedReferenceRecord[] = [];
  const src = content.replace(/\r\n/g, '\n');
  let i = 0;

  while (i < src.length) {
    const atIdx = src.indexOf('@', i);
    if (atIdx === -1) break;
    const headerMatch = src.slice(atIdx).match(/^@([A-Za-z]+)\s*[{(]/);
    if (!headerMatch) {
      i = atIdx + 1;
      continue;
    }

    const entryType = headerMatch[1].toLowerCase();
    const openChar = headerMatch[0][headerMatch[0].length - 1];
    const closeChar = openChar === '{' ? '}' : ')';
    const bodyStart = atIdx + headerMatch[0].length;

    // Skip @comment, @preamble, @string
    let depth = 1;
    let pos = bodyStart;
    while (pos < src.length && depth > 0) {
      const ch = src[pos];
      if (ch === '\\') {
        pos += 2;
        continue;
      }
      if (ch === openChar) depth += 1;
      else if (ch === closeChar) depth -= 1;
      pos += 1;
    }

    const body = src.slice(bodyStart, Math.max(bodyStart, pos - 1)).trim();
    i = pos;

    if (['comment', 'preamble', 'string'].includes(entryType)) continue;

    const firstComma = body.indexOf(',');
    if (firstComma === -1) continue;
    const citeKey = body.slice(0, firstComma).trim();
    const fieldsStr = body.slice(firstComma + 1);

    const fields: Record<string, string> = {};
    let fPos = 0;
    while (fPos < fieldsStr.length) {
      while (fPos < fieldsStr.length && /[\s,]/.test(fieldsStr[fPos])) fPos += 1;
      if (fPos >= fieldsStr.length) break;

      const eqIdx = fieldsStr.indexOf('=', fPos);
      if (eqIdx === -1) break;
      const fieldName = fieldsStr.slice(fPos, eqIdx).trim().toLowerCase();
      let vPos = eqIdx + 1;
      while (vPos < fieldsStr.length && /\s/.test(fieldsStr[vPos])) vPos += 1;
      if (vPos >= fieldsStr.length) break;

      let value = '';
      if (fieldsStr[vPos] === '{') {
        let bDepth = 1;
        vPos += 1;
        const vStart = vPos;
        while (vPos < fieldsStr.length && bDepth > 0) {
          if (fieldsStr[vPos] === '\\') {
            vPos += 2;
            continue;
          }
          if (fieldsStr[vPos] === '{') bDepth += 1;
          else if (fieldsStr[vPos] === '}') bDepth -= 1;
          vPos += 1;
        }
        value = fieldsStr.slice(vStart, Math.max(vStart, vPos - 1));
      } else if (fieldsStr[vPos] === '"') {
        vPos += 1;
        const vStart = vPos;
        while (vPos < fieldsStr.length) {
          if (fieldsStr[vPos] === '\\') {
            vPos += 2;
            continue;
          }
          if (fieldsStr[vPos] === '"') break;
          vPos += 1;
        }
        value = fieldsStr.slice(vStart, vPos);
        vPos += 1;
      } else {
        const vStart = vPos;
        while (vPos < fieldsStr.length && fieldsStr[vPos] !== ',' && fieldsStr[vPos] !== '\n') {
          vPos += 1;
        }
        value = fieldsStr.slice(vStart, vPos).trim();
      }

      if (fieldName) {
        fields[fieldName] = cleanLatexText(value);
      }
      fPos = vPos;
    }

    const title = fields.title || citeKey;
    if (!title) continue;

    const authors = fields.author
      ? fields.author
          .split(/\s+and\s+/i)
          .map((a) => {
            const cleaned = a.trim();
            if (cleaned.includes(',')) {
              const [last, first] = cleaned.split(',').map((p) => p.trim());
              return first ? `${first} ${last}` : last;
            }
            return cleaned;
          })
          .filter(Boolean)
      : [];

    const yearMatch = (fields.year || '').match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? Number(yearMatch[0]) : undefined;
    const doi = normalizeDoi(fields.doi);
    const arxivId =
      normalizeArxivId(fields.eprint) ||
      normalizeArxivId(fields.arxivid) ||
      normalizeArxivId(fields.url);
    const pmidMatch = (fields.pmid || '').match(/\d{6,9}/);
    const pmid = pmidMatch ? pmidMatch[0] : undefined;
    const tags = fields.keywords
      ? fields.keywords
          .split(/[;,]+/)
          .map((k) => k.trim().toLowerCase())
          .filter(Boolean)
      : [];

    entries.push({
      citeKey,
      entryType,
      title,
      authors,
      year,
      venue: fields.journal || fields.booktitle || fields.publisher || undefined,
      doi,
      arxivId,
      pmid,
      url: fields.url || (doi ? `https://doi.org/${doi}` : undefined),
      abstract: fields.abstract || undefined,
      tags,
    });
  }

  return entries;
}

export function parseRisEntries(content: string): ParsedReferenceRecord[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const records: ParsedReferenceRecord[] = [];
  let current: Record<string, string[]> | null = null;
  let lastTag: string | null = null;

  const flush = () => {
    if (!current) return;
    const title = (current.TI?.[0] || current.T1?.[0] || current.CT?.[0] || '').trim();
    if (!title) {
      current = null;
      return;
    }
    const authors = [...(current.AU ?? []), ...(current.A1 ?? [])]
      .map((a) => {
        const cleaned = a.trim();
        if (cleaned.includes(',')) {
          const [last, first] = cleaned.split(',').map((p) => p.trim());
          return first ? `${first} ${last}` : last;
        }
        return cleaned;
      })
      .filter(Boolean);

    const yearRaw = current.PY?.[0] || current.Y1?.[0] || current.DA?.[0] || '';
    const yearMatch = yearRaw.match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? Number(yearMatch[0]) : undefined;
    const doi = normalizeDoi(current.DO?.[0] || current.DI?.[0]);
    const url = current.UR?.[0] || current.L1?.[0] || (doi ? `https://doi.org/${doi}` : undefined);
    const arxivId = normalizeArxivId(url) || normalizeArxivId(current.AN?.[0]);
    const pmidCandidate = current.AN?.[0] || current.M1?.[0] || '';
    const pmid = /^\d{6,9}$/.test(pmidCandidate.trim()) ? pmidCandidate.trim() : undefined;
    const venue = current.JO?.[0] || current.JF?.[0] || current.T2?.[0] || current.PB?.[0];
    const abstract = (current.AB ?? current.N2 ?? []).join(' ').trim() || undefined;
    const tags = (current.KW ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);

    records.push({
      entryType: current.TY?.[0]?.toLowerCase(),
      title,
      authors,
      year,
      venue,
      doi,
      arxivId,
      pmid,
      url,
      abstract,
      tags,
    });
    current = null;
    lastTag = null;
  };

  for (const line of lines) {
    const tagMatch = line.match(/^([A-Z0-9]{2})\s{1,2}-\s?(.*)$/);
    if (tagMatch) {
      const tag = tagMatch[1];
      const val = tagMatch[2].trim();
      if (tag === 'TY') {
        flush();
        current = { TY: [val] };
        lastTag = 'TY';
      } else if (tag === 'ER') {
        flush();
      } else {
        if (!current) current = {};
        if (!current[tag]) current[tag] = [];
        if (val) current[tag].push(val);
        lastTag = tag;
      }
    } else if (current && lastTag && line.trim()) {
      const arr = current[lastTag];
      if (arr && arr.length > 0) {
        arr[arr.length - 1] = `${arr[arr.length - 1]} ${line.trim()}`;
      }
    }
  }
  flush();
  return records;
}

// ── Network Fetch & OA Ingestion Helpers ──────────────────────────────────────

async function fetchRemoteDocumentBuffer(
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
    if (!fetched.response.ok || !fetched.response.body) return null;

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
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    if (buffer.byteLength === 0) return null;
    return { buffer, contentType, finalUrl: fetched.finalUrl };
  } catch {
    return null;
  }
}

function buildBibliographicMarkdown(meta: ResolvedAcademicMetadata, extraNote?: string): string {
  const lines: string[] = [`# ${meta.title || 'Untitled Research Paper'}`];
  if (meta.authors && meta.authors.length > 0) {
    lines.push(`**Authors:** ${meta.authors.join(', ')}`);
  }
  const facts: string[] = [];
  if (meta.venue) facts.push(`Venue: ${meta.venue}`);
  if (meta.year) facts.push(`Year: ${meta.year}`);
  if (meta.doi) facts.push(`DOI: ${meta.doi}`);
  if (meta.arxivId) facts.push(`arXiv: ${meta.arxivId}`);
  if (meta.pmid) facts.push(`PMID: ${meta.pmid}`);
  if (facts.length > 0) lines.push(facts.join(' · '));
  if (meta.landingUrl) lines.push(`**Source:** ${meta.landingUrl}`);
  lines.push('');
  if (meta.abstract) {
    lines.push('## Abstract', '', meta.abstract, '');
  }
  if (extraNote) {
    lines.push('## Notes', '', extraNote);
  }
  return lines.join('\n');
}

function safeSlugFilename(base: string, ext: string): string {
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${slug || 'document'}${ext}`;
}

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

  // Deduplicate by DOI if already present in library
  if (meta.doi) {
    const existing = findLibraryDocumentByDoi(meta.doi);
    if (existing) {
      if (councilId) setDocumentCouncilLink(existing.id, councilId, true);
      if (collectionIds && collectionIds.length > 0) {
        updateLibraryDocumentMetadata(existing.id, {
          collectionIds: Array.from(new Set([...existing.collectionIds, ...collectionIds])),
        });
      }
      const detail = getLibraryDocumentDetail(existing.id, councilId ?? undefined);
      if (detail) return detail;
    }
  }

  // Resolve OA full text via arXiv / EuropePMC JATS XML / Unpaywall / Semantic Scholar / OpenAlex
  const oa = await resolveOpenAccessFullText(
    {
      doi: meta.doi,
      arxivId: meta.arxivId,
      pmid: meta.pmid,
      url: params.directUrl || meta.landingUrl,
    },
    signal,
  );

  if (oa?.metadata) {
    meta = {
      ...oa.metadata,
      ...meta,
      title: meta.title || oa.metadata.title,
      authors: meta.authors?.length ? meta.authors : oa.metadata.authors,
      year: meta.year ?? oa.metadata.year,
      venue: meta.venue || oa.metadata.venue,
      abstract: meta.abstract || oa.metadata.abstract,
      doi: meta.doi || oa.metadata.doi,
      arxivId: meta.arxivId || oa.metadata.arxivId,
      pmid: meta.pmid || oa.metadata.pmid,
      landingUrl: meta.landingUrl || oa.metadata.landingUrl || oa.landingUrl,
    };
  }

  // 1. Try downloading OA PDF first (gives full interactive PDF viewer + bbox highlights!)
  const pdfCandidateUrl = oa?.pdfUrl;
  if (pdfCandidateUrl) {
    const fetched = await fetchRemoteDocumentBuffer(pdfCandidateUrl, 22 * 1024 * 1024, signal);
    if (
      fetched &&
      fetched.buffer.byteLength >= 5 &&
      fetched.buffer.subarray(0, 5).toString('ascii') === '%PDF-'
    ) {
      extraTags.add('open-access');
      extraTags.add(`oa-${oa.source}`);
      const filename = safeSlugFilename(meta.title || meta.arxivId || meta.doi || 'paper', '.pdf');
      return ingestLibraryDocument(
        {
          originalname: filename,
          mimetype: 'application/pdf',
          size: fetched.buffer.byteLength,
          buffer: fetched.buffer,
        },
        {
          councilId,
          collectionIds,
          title: meta.title,
          authors: meta.authors,
          year: meta.year,
          venue: meta.venue,
          doi: meta.doi,
          arxivId: meta.arxivId,
          pmid: meta.pmid,
          sourceUrl: pdfCandidateUrl,
          tags: Array.from(extraTags),
        },
      );
    }
  }

  // 2. If EuropePMC JATS XML full text was retrieved, ingest the structured full-text Markdown!
  if (oa?.fullTextMarkdown && oa.fullTextMarkdown.length >= 200) {
    extraTags.add('open-access');
    extraTags.add('europepmc-jats');
    const buf = Buffer.from(oa.fullTextMarkdown, 'utf8');
    const filename = safeSlugFilename(meta.title || meta.pmid || meta.doi || 'europepmc-paper', '.md');
    return ingestLibraryDocument(
      {
        originalname: filename,
        mimetype: 'text/markdown',
        size: buf.byteLength,
        buffer: buf,
      },
      {
        councilId,
        collectionIds,
        title: meta.title,
        authors: meta.authors,
        year: meta.year,
        venue: meta.venue,
        doi: meta.doi,
        arxivId: meta.arxivId,
        pmid: meta.pmid,
        sourceUrl: oa.landingUrl || meta.landingUrl,
        tags: Array.from(extraTags),
      },
    );
  }

  // 3. If a direct URL was provided, fetch it directly (supports direct PDF or HTML article URLs)
  if (params.directUrl) {
    const fetched = await fetchRemoteDocumentBuffer(params.directUrl, 20 * 1024 * 1024, signal);
    if (fetched) {
      const isPdf =
        fetched.contentType.includes('application/pdf') ||
        (fetched.buffer.byteLength >= 5 && fetched.buffer.subarray(0, 5).toString('ascii') === '%PDF-');
      const ext = isPdf ? '.pdf' : fetched.contentType.includes('html') ? '.html' : '.txt';
      const mime = isPdf ? 'application/pdf' : fetched.contentType.split(';')[0] || 'text/html';
      const urlSlug = (() => {
        try {
          const u = new URL(fetched.finalUrl);
          return path.basename(u.pathname) || u.hostname;
        } catch {
          return 'web-source';
        }
      })();
      const filename = safeSlugFilename(meta.title || urlSlug, ext);
      return ingestLibraryDocument(
        {
          originalname: filename,
          mimetype: mime,
          size: fetched.buffer.byteLength,
          buffer: fetched.buffer,
        },
        {
          councilId,
          collectionIds,
          title: meta.title,
          authors: meta.authors,
          year: meta.year,
          venue: meta.venue,
          doi: meta.doi,
          arxivId: meta.arxivId,
          pmid: meta.pmid,
          sourceUrl: fetched.finalUrl,
          tags: Array.from(new Set([...extraTags, 'url-import'])),
        },
      );
    }
  }

  // 4. Fallback: enrich metadata from Crossref/PubMed if missing, then ingest bibliographic abstract record
  if (!meta.title && meta.pmid) {
    const pm = await searchPubMed(meta.pmid, 1, signal);
    if (pm[0]) {
      meta = {
        ...meta,
        title: pm[0].title,
        authors: pm[0].authors,
        year: pm[0].publicationYear,
        venue: pm[0].venue,
        abstract: pm[0].abstract,
        doi: meta.doi || pm[0].doi,
        landingUrl: pm[0].url,
      };
    }
  } else if (!meta.title && meta.doi) {
    const cr = await searchCrossref(meta.doi, 1, signal);
    if (cr[0]) {
      meta = {
        ...meta,
        title: cr[0].title,
        authors: cr[0].authors,
        year: cr[0].publicationYear,
        venue: cr[0].venue,
        abstract: cr[0].abstract,
        landingUrl: cr[0].url,
      };
    }
  }

  if (!meta.title && !meta.abstract) {
    throw new Error(`Could not resolve metadata or full text for ${meta.doi || meta.arxivId || meta.pmid || params.directUrl || 'input'}.`);
  }

  extraTags.add('bibliographic-record');
  const md = buildBibliographicMarkdown(meta);
  const buf = Buffer.from(md, 'utf8');
  const filename = safeSlugFilename(meta.title || meta.doi || meta.pmid || 'reference', '.md');
  return ingestLibraryDocument(
    {
      originalname: filename,
      mimetype: 'text/markdown',
      size: buf.byteLength,
      buffer: buf,
    },
    {
      councilId,
      collectionIds,
      title: meta.title,
      authors: meta.authors,
      year: meta.year,
      venue: meta.venue,
      doi: meta.doi,
      arxivId: meta.arxivId,
      pmid: meta.pmid,
      sourceUrl: meta.landingUrl,
      tags: Array.from(extraTags),
    },
  );
}

// ── Public Importer Entrypoints ───────────────────────────────────────────────

export async function importIdentifiersIntoLibrary(params: {
  text: string;
  councilId?: string | null;
  collectionId?: string | null;
  signal?: AbortSignal;
}): Promise<LibraryImportSummary> {
  const detected = parseIdentifierLines(params.text);
  if (detected.length === 0) {
    return {
      documents: [],
      errors: [{ input: params.text.slice(0, 80), error: 'No valid DOI, arXiv ID, PMID, or URL detected.' }],
    };
  }

  const collectionIds = params.collectionId ? [params.collectionId] : [];
  const documents: LibraryDocumentDetailFull[] = [];
  const errors: Array<{ input?: string; error: string }> = [];

  for (const item of detected.slice(0, 25)) {
    try {
      const doc = await ingestMetadataOrOaFullText({
        meta: {
          doi: item.doi,
          arxivId: item.arxivId,
          pmid: item.pmid,
          landingUrl: item.url,
        },
        directUrl: item.kind === 'url' ? item.url : undefined,
        councilId: params.councilId,
        collectionIds,
        tags: [`import-${item.kind}`],
        signal: params.signal,
      });
      documents.push(doc);
    } catch (err) {
      errors.push({
        input: item.raw,
        error: err instanceof Error ? err.message : 'Identifier import failed.',
      });
    }
  }

  return { documents, errors };
}

export async function importReferencesIntoLibrary(params: {
  content: string;
  format?: 'bibtex' | 'ris';
  councilId?: string | null;
  collectionId?: string | null;
  signal?: AbortSignal;
}): Promise<LibraryImportSummary> {
  const content = params.content.trim();
  if (!content) {
    return { documents: [], errors: [{ error: 'Reference content is empty.' }] };
  }

  const format = params.format ?? detectReferenceFormat(content);
  const parsed = format === 'ris' ? parseRisEntries(content) : parseBibtexEntries(content);
  if (parsed.length === 0) {
    return {
      documents: [],
      errors: [{ error: `No valid ${format.toUpperCase()} entries found in input.` }],
    };
  }

  const collectionIds = params.collectionId ? [params.collectionId] : [];
  const documents: LibraryDocumentDetailFull[] = [];
  const errors: Array<{ input?: string; error: string }> = [];

  for (const entry of parsed.slice(0, 40)) {
    try {
      const doc = await ingestMetadataOrOaFullText({
        meta: {
          title: entry.title,
          authors: entry.authors,
          year: entry.year,
          venue: entry.venue,
          doi: entry.doi,
          arxivId: entry.arxivId,
          pmid: entry.pmid,
          abstract: entry.abstract,
          landingUrl: entry.url,
        },
        councilId: params.councilId,
        collectionIds,
        tags: Array.from(new Set([...entry.tags, format])),
        signal: params.signal,
      });
      documents.push(doc);
    } catch (err) {
      errors.push({
        input: entry.title,
        error: err instanceof Error ? err.message : 'Reference import failed.',
      });
    }
  }

  return { documents, errors };
}

// ── Zotero Local SQLite Read-Only Sync & Zotero Web API v3 Sync ───────────────

export interface ZoteroSyncParams {
  mode: 'local' | 'web';
  sqlitePath?: string;
  userId?: string;
  apiKey?: string;
  collectionId?: string | null;
  councilId?: string | null;
  maxItems?: number;
  signal?: AbortSignal;
}

export function getDefaultZoteroSqlitePath(): string {
  return path.join(os.homedir(), 'Zotero', 'zotero.sqlite');
}

export async function importFromLocalZoteroSqlite(params: {
  sqlitePath?: string;
  councilId?: string | null;
  collectionId?: string | null;
  maxItems?: number;
  signal?: AbortSignal;
}): Promise<LibraryImportSummary> {
  const sourcePath = path.resolve(params.sqlitePath?.trim() || getDefaultZoteroSqlitePath());
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Zotero SQLite database not found at "${sourcePath}".`);
  }

  const zoteroDataDir = path.dirname(sourcePath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-zotero-sync-'));
  const tmpDbPath = path.join(tmpDir, 'zotero.sqlite');

  let zdb: DatabaseSync | null = null;
  try {
    // Copy database (and WAL/SHM if present) to a temp path so we NEVER lock running Zotero
    fs.copyFileSync(sourcePath, tmpDbPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${sourcePath}${suffix}`)) {
        try {
          fs.copyFileSync(`${sourcePath}${suffix}`, `${tmpDbPath}${suffix}`);
        } catch {
          // ignore locked WAL/SHM copy failures — main db copy is still readable
        }
      }
    }

    zdb = new DatabaseSync(tmpDbPath, { readOnly: true });

    // 1. Read Zotero collections & mirror into our Library collections
    const zoteroCollToLibId = new Map<number, string>();
    try {
      const collRows = zdb
        .prepare('SELECT collectionID, collectionName, parentCollectionID FROM collections ORDER BY collectionID ASC')
        .all() as Array<{
        collectionID: number;
        collectionName: string;
        parentCollectionID: number | null;
      }>;
      for (const c of collRows) {
        if (!c.collectionName?.trim()) continue;
        const parentLibId = c.parentCollectionID ? zoteroCollToLibId.get(c.parentCollectionID) ?? null : null;
        const libColl = findOrCreateLibraryCollectionByName(c.collectionName.trim(), parentLibId);
        zoteroCollToLibId.set(c.collectionID, libColl.id);
      }
    } catch {
      // Collections table may be empty or absent in minimal test DBs
    }

    // 2. Read item -> collection memberships
    const itemColls = new Map<number, string[]>();
    try {
      const ciRows = zdb.prepare('SELECT collectionID, itemID FROM collectionItems').all() as Array<{
        collectionID: number;
        itemID: number;
      }>;
      for (const r of ciRows) {
        const libCid = zoteroCollToLibId.get(r.collectionID);
        if (!libCid) continue;
        const arr = itemColls.get(r.itemID) ?? [];
        arr.push(libCid);
        itemColls.set(r.itemID, arr);
      }
    } catch {
      // optional
    }

    // 3. Read item -> tags
    const itemTags = new Map<number, string[]>();
    try {
      const tagRows = zdb
        .prepare('SELECT it.itemID, t.name FROM itemTags it JOIN tags t ON t.tagID = it.tagID')
        .all() as Array<{ itemID: number; name: string }>;
      for (const r of tagRows) {
        if (!r.name?.trim()) continue;
        const arr = itemTags.get(r.itemID) ?? [];
        arr.push(r.name.trim().toLowerCase());
        itemTags.set(r.itemID, arr);
      }
    } catch {
      // optional
    }

    // 4. Read creators / authors
    const itemAuthors = new Map<number, string[]>();
    try {
      const authorRows = zdb
        .prepare(
          `SELECT ic.itemID, c.firstName, c.lastName
           FROM itemCreators ic
           JOIN creators c ON c.creatorID = ic.creatorID
           ORDER BY ic.itemID, ic.orderIndex ASC`,
        )
        .all() as Array<{ itemID: number; firstName: string | null; lastName: string | null }>;
      for (const r of authorRows) {
        const full = `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim();
        if (!full) continue;
        const arr = itemAuthors.get(r.itemID) ?? [];
        arr.push(full);
        itemAuthors.set(r.itemID, arr);
      }
    } catch {
      // optional
    }

    // 5. Read local PDF attachments
    const itemPdfPaths = new Map<number, string>();
    try {
      const attRows = zdb
        .prepare(
          `SELECT ia.parentItemID, ia.path, ia.contentType, i.key AS attKey
           FROM itemAttachments ia
           JOIN items i ON i.itemID = ia.itemID
           WHERE ia.parentItemID IS NOT NULL`,
        )
        .all() as Array<{
        parentItemID: number;
        path: string | null;
        contentType: string | null;
        attKey: string;
      }>;
      for (const r of attRows) {
        if (!r.path) continue;
        const isPdf =
          (r.contentType ?? '').toLowerCase().includes('pdf') ||
          r.path.toLowerCase().endsWith('.pdf');
        if (!isPdf) continue;

        let resolved: string | null = null;
        if (r.path.startsWith('storage:')) {
          const filename = r.path.slice('storage:'.length);
          const candidate = path.join(zoteroDataDir, 'storage', r.attKey, filename);
          if (fs.existsSync(candidate)) resolved = candidate;
        } else if (path.isAbsolute(r.path) && fs.existsSync(r.path)) {
          resolved = r.path;
        }
        if (resolved && !itemPdfPaths.has(r.parentItemID)) {
          itemPdfPaths.set(r.parentItemID, resolved);
        }
      }
    } catch {
      // optional
    }

    // 6. Read bibliographic items (excluding attachments & notes)
    const maxItems = Math.max(1, Math.min(200, params.maxItems ?? 60));
    const itemRows = zdb
      .prepare(
        `SELECT i.itemID, i.key, it.typeName
         FROM items i
         JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
         WHERE it.typeName NOT IN ('attachment', 'note', 'annotation')
           AND i.itemID NOT IN (SELECT itemID FROM deletedItems)
         ORDER BY i.dateAdded DESC
         LIMIT ?`,
      )
      .all(maxItems) as Array<{ itemID: number; key: string; typeName: string }>;

    const fieldStmt = zdb.prepare(
      `SELECT f.fieldName, v.value
       FROM itemData id
       JOIN fields f ON f.fieldID = id.fieldID
       JOIN itemDataValues v ON v.valueID = id.valueID
       WHERE id.itemID = ?`,
    );

    const documents: LibraryDocumentDetailFull[] = [];
    const errors: Array<{ input?: string; error: string }> = [];

    for (const item of itemRows) {
      const fRows = fieldStmt.all(item.itemID) as Array<{ fieldName: string; value: string }>;
      const fields: Record<string, string> = {};
      for (const fr of fRows) fields[fr.fieldName] = String(fr.value ?? '');

      const title = fields.title?.trim();
      if (!title) continue;

      const yearMatch = (fields.date || '').match(/\b(19|20)\d{2}\b/);
      const year = yearMatch ? Number(yearMatch[0]) : undefined;
      const doi = normalizeDoi(fields.DOI);
      const url = fields.url?.trim() || undefined;
      const arxivId = normalizeArxivId(url) || normalizeArxivId(fields.extra);
      const venue = fields.publicationTitle || fields.proceedingsTitle || fields.bookTitle || undefined;
      const abstract = fields.abstractNote?.trim() || undefined;
      const authors = itemAuthors.get(item.itemID) ?? [];
      const tags = Array.from(new Set([...(itemTags.get(item.itemID) ?? []), 'zotero']));
      const colls = Array.from(
        new Set([
          ...(itemColls.get(item.itemID) ?? []),
          ...(params.collectionId ? [params.collectionId] : []),
        ]),
      );

      try {
        const localPdf = itemPdfPaths.get(item.itemID);
        if (localPdf && fs.existsSync(localPdf)) {
          const buf = fs.readFileSync(localPdf);
          const doc = await ingestLibraryDocument(
            {
              originalname: path.basename(localPdf),
              mimetype: 'application/pdf',
              size: buf.byteLength,
              buffer: buf,
            },
            {
              councilId: params.councilId,
              collectionIds: colls,
              title,
              authors,
              year,
              venue,
              doi,
              arxivId,
              sourceUrl: url,
              tags,
            },
          );
          documents.push(doc);
        } else {
          const doc = await ingestMetadataOrOaFullText({
            meta: {
              title,
              authors,
              year,
              venue,
              doi,
              arxivId,
              abstract,
              landingUrl: url,
            },
            councilId: params.councilId,
            collectionIds: colls,
            tags,
            signal: params.signal,
          });
          documents.push(doc);
        }
      } catch (err) {
        errors.push({
          input: title,
          error: err instanceof Error ? err.message : 'Zotero item import failed.',
        });
      }
    }

    return { documents, errors };
  } finally {
    if (zdb) {
      try {
        zdb.close();
      } catch {
        // ignore
      }
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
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
  if (!userId) {
    throw new Error('Zotero userId is required for Web API sync.');
  }

  const headers: Record<string, string> = {
    'Zotero-API-Version': '3',
    Accept: 'application/json',
  };
  if (params.apiKey?.trim()) {
    headers['Zotero-API-Key'] = params.apiKey.trim();
  }

  const base = `https://api.zotero.org/users/${encodeURIComponent(userId)}`;

  // Fetch collections
  const zoteroKeyToLibColl = new Map<string, string>();
  try {
    const collRes = await fetch(`${base}/collections?limit=100`, { headers, signal: params.signal });
    if (collRes.ok) {
      const colls = (await collRes.json()) as Array<{
        key: string;
        data?: { name?: string; parentCollection?: string | false };
      }>;
      for (const c of colls) {
        if (c.data?.name?.trim()) {
          const libColl = findOrCreateLibraryCollectionByName(c.data.name.trim());
          zoteroKeyToLibColl.set(c.key, libColl.id);
        }
      }
    }
  } catch {
    // non-fatal
  }

  const limit = Math.max(1, Math.min(100, params.maxItems ?? 40));
  const itemsRes = await fetch(`${base}/items/top?limit=${limit}&format=json`, {
    headers,
    signal: params.signal,
  });
  if (!itemsRes.ok) {
    throw new Error(`Zotero Web API returned HTTP ${itemsRes.status}. Verify your userId and API key.`);
  }

  const items = (await itemsRes.json()) as Array<{
    key: string;
    data?: {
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
  }>;

  const documents: LibraryDocumentDetailFull[] = [];
  const errors: Array<{ input?: string; error: string }> = [];

  for (const item of items) {
    const d = item.data;
    if (!d || !d.title || d.itemType === 'attachment' || d.itemType === 'note') continue;

    const authors = (d.creators ?? [])
      .map((c) => (c.name ? c.name : `${c.firstName ?? ''} ${c.lastName ?? ''}`).trim())
      .filter(Boolean);
    const yearMatch = (d.date || '').match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? Number(yearMatch[0]) : undefined;
    const doi = normalizeDoi(d.DOI);
    const arxivId = normalizeArxivId(d.url);
    const tags = Array.from(
      new Set([
        ...(d.tags ?? []).map((t) => String(t.tag ?? '').trim().toLowerCase()).filter(Boolean),
        'zotero',
      ]),
    );
    const colls = Array.from(
      new Set([
        ...(d.collections ?? [])
          .map((k) => zoteroKeyToLibColl.get(k))
          .filter((id): id is string => Boolean(id)),
        ...(params.collectionId ? [params.collectionId] : []),
      ]),
    );

    try {
      const doc = await ingestMetadataOrOaFullText({
        meta: {
          title: d.title.trim(),
          authors,
          year,
          venue: d.publicationTitle?.trim() || undefined,
          doi,
          arxivId,
          abstract: d.abstractNote?.trim() || undefined,
          landingUrl: d.url?.trim() || undefined,
        },
        councilId: params.councilId,
        collectionIds: colls,
        tags,
        signal: params.signal,
      });
      documents.push(doc);
    } catch (err) {
      errors.push({
        input: d.title,
        error: err instanceof Error ? err.message : 'Zotero Web item import failed.',
      });
    }
  }

  return { documents, errors };
}

export async function importFromZotero(params: ZoteroSyncParams): Promise<LibraryImportSummary> {
  if (params.mode === 'web') {
    return importFromZoteroWebApi({
      userId: params.userId ?? '',
      apiKey: params.apiKey,
      councilId: params.councilId,
      collectionId: params.collectionId,
      maxItems: params.maxItems,
      signal: params.signal,
    });
  }
  return importFromLocalZoteroSqlite({
    sqlitePath: params.sqlitePath,
    councilId: params.councilId,
    collectionId: params.collectionId,
    maxItems: params.maxItems,
    signal: params.signal,
  });
}
