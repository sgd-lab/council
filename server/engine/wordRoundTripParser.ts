import type { EvidenceRecord } from '../../src/council/types';
import type {
  ParsedRoundTripChange,
  ParsedRoundTripDocument,
  PreservedCitationRef,
} from '../../src/council/roundTripTypes';
import { extractZipArchive } from '../zipArchive';

export interface ParseWordRoundTripOptions {
  evidence?: ReadonlyArray<EvidenceRecord>;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_ENTRY_BYTES = 15 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 40 * 1024 * 1024;

interface ParsedCommentMeta {
  id: string;
  author: string;
  initials: string;
  date: string;
  text: string;
}

interface ParsedCitationMarker {
  rawMarker: string;
  docId: string;
  page: number | null;
}

interface ActiveCommentSpan {
  id: string;
  startParagraphIndex: number;
  startPage: number;
  sectionHeading: string;
  chunks: string[];
  citations: PreservedCitationRef[];
}

/**
 * Decodes standard XML character entities without evaluating external DTD entities
 * (immune to XXE / billion-laughs expansion).
 */
export function decodeXmlEntities(raw: string): string {
  if (!raw || !raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const code = parseInt(entity.slice(2), 16);
          if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
            return String.fromCodePoint(code);
          }
          return full;
        }
        if (entity.startsWith('#')) {
          const code = parseInt(entity.slice(1), 10);
          if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
            return String.fromCodePoint(code);
          }
          return full;
        }
        return full;
      }
    }
  });
}

function parseXmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText)) !== null) {
    const key = m[1];
    const value = decodeXmlEntities(m[2] ?? m[3] ?? '');
    attrs[key] = value;
    // Also expose local name (after prefix:) for convenience
    const colon = key.indexOf(':');
    if (colon >= 0) {
      const local = key.slice(colon + 1);
      if (!(local in attrs)) attrs[local] = value;
    }
  }
  return attrs;
}

/**
 * Recognizes Council embedded citation markers in both canonical colon format
 * (`council-cite:<docId>:<page>` or `council-cite:<docId>:<page>:<occ>`) and
 * Word-sanitized underscore variants (`council_cite__<docId>__<page>` or `council_cite_<docId>_<page>`).
 */
export function parseCouncilCitationMarker(raw: string): ParsedCitationMarker | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const colonMatch = trimmed.match(
    /^council-cite:([^:\s/#]+)(?::(\d+))?(?::\d+)?$/i,
  );
  if (colonMatch) {
    const pageNum = colonMatch[2] ? parseInt(colonMatch[2], 10) : null;
    return {
      rawMarker: trimmed,
      docId: colonMatch[1],
      page: pageNum !== null && Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : null,
    };
  }

  const uriMatch = trimmed.match(
    /^https?:\/\/council\.local\/cite\/([^/\s?#]+)(?:\/(\d+))?/i,
  );
  if (uriMatch) {
    const pageNum = uriMatch[2] ? parseInt(uriMatch[2], 10) : null;
    return {
      rawMarker: trimmed,
      docId: decodeURIComponent(uriMatch[1]),
      page: pageNum !== null && Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : null,
    };
  }

  const doubleUnderscoreMatch = trimmed.match(
    /^council_cite__([A-Za-z0-9._-]+)__(\d+)(?:__\d+)?$/i,
  );
  if (doubleUnderscoreMatch) {
    const pageNum = parseInt(doubleUnderscoreMatch[2], 10);
    return {
      rawMarker: trimmed,
      docId: doubleUnderscoreMatch[1],
      page: Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : null,
    };
  }

  const singleUnderscoreMatch = trimmed.match(
    /^(?:council_cite|cc)_([A-Za-z0-9._-]+)_(\d+)(?:_o\d+)?$/i,
  );
  if (singleUnderscoreMatch) {
    const pageNum = parseInt(singleUnderscoreMatch[2], 10);
    return {
      rawMarker: trimmed,
      docId: singleUnderscoreMatch[1],
      page: Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : null,
    };
  }

  return null;
}

function extractPlainTextFromXmlFragment(xml: string, includeDeleted = false): string {
  const parts: string[] = [];
  const tokenRe = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
  let lastIndex = 0;
  let inTextTag = false;
  let inDelTextTag = false;
  let skipDeletedDepth = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(xml)) !== null) {
    const isClosing = m[1] === '/';
    const tagName = m[2];
    const localTag = tagName.includes(':') ? tagName.slice(tagName.indexOf(':') + 1) : tagName;
    const isSelfClosing = m[4] === '/';

    if (m.index > lastIndex) {
      if (inTextTag && skipDeletedDepth === 0) {
        parts.push(decodeXmlEntities(xml.slice(lastIndex, m.index)));
      } else if (inDelTextTag && includeDeleted) {
        parts.push(decodeXmlEntities(xml.slice(lastIndex, m.index)));
      }
    }

    if (!isClosing && !isSelfClosing) {
      if (localTag === 'del' && !includeDeleted) {
        skipDeletedDepth += 1;
      } else if (localTag === 't') {
        inTextTag = true;
      } else if (localTag === 'delText') {
        inDelTextTag = true;
      }
    } else if (isClosing) {
      if (localTag === 'del' && !includeDeleted && skipDeletedDepth > 0) {
        skipDeletedDepth -= 1;
      } else if (localTag === 't') {
        inTextTag = false;
      } else if (localTag === 'delText') {
        inDelTextTag = false;
      }
    } else if (isSelfClosing) {
      if ((localTag === 'tab' || localTag === 'br' || localTag === 'cr') && skipDeletedDepth === 0) {
        parts.push(' ');
      }
    }

    lastIndex = tokenRe.lastIndex;
  }

  return parts.join('').replace(/\s+/g, ' ').trim();
}

function parseCommentsXml(xml: string): Map<string, ParsedCommentMeta> {
  const map = new Map<string, ParsedCommentMeta>();
  if (!xml.trim()) return map;

  const commentRe = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g;
  let m: RegExpExecArray | null;
  while ((m = commentRe.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(m[1]);
    const id = attrs['id'] ?? attrs['w:id'] ?? '';
    if (!id) continue;
    const author = (attrs['author'] ?? attrs['w:author'] ?? 'Reviewer').trim() || 'Reviewer';
    const initials = (attrs['initials'] ?? attrs['w:initials'] ?? '').trim();
    const date = (attrs['date'] ?? attrs['w:date'] ?? '').trim();
    const bodyXml = m[2];

    const paragraphs: string[] = [];
    const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(bodyXml)) !== null) {
      const txt = extractPlainTextFromXmlFragment(pm[1], false);
      if (txt) paragraphs.push(txt);
    }
    const text = paragraphs.length > 0
      ? paragraphs.join('\n')
      : extractPlainTextFromXmlFragment(bodyXml, false);

    map.set(id, { id, author, initials, date, text });
  }

  return map;
}

function parseDocumentRelsXml(xml: string): Map<string, string> {
  const rels = new Map<string, string>();
  if (!xml.trim()) return rels;

  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = relRe.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(m[1]);
    const id = attrs['Id'] ?? '';
    const target = attrs['Target'] ?? '';
    if (id && target) {
      rels.set(id, target);
    }
  }
  return rels;
}

function extractParagraphStyle(pXml: string): string {
  const styleMatch = pXml.match(/<w:pStyle\b[^>]*w:val\s*=\s*(?:"([^"]*)"|'([^']*)')/);
  return (styleMatch?.[1] ?? styleMatch?.[2] ?? '').trim();
}

function isHeadingStyle(styleId: string): boolean {
  if (!styleId) return false;
  return /^(Heading[1-6]|Title|Subtitle|TOC\d|Head\d)$/i.test(styleId);
}

function dedupeCitations(citations: ReadonlyArray<PreservedCitationRef>): PreservedCitationRef[] {
  if (citations.length === 0) return [];
  if (citations.length === 1) return [citations[0]];
  const seen = new Set<string>();
  const out: PreservedCitationRef[] = [];
  for (const cite of citations) {
    const key = `${cite.docId}::${cite.page ?? ''}::${cite.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cite);
  }
  return out;
}

const EV_ID_PART_RE = /^ev-\d+$/i;
const DIGITS_ONLY_RE = /^\d+$/;
const SURNAME_START_RE = /^([A-Z][A-Za-z'-]+)/;
const FOUR_DIGIT_YEAR_RE = /((?:19|20)\d{2})/;

function sanitizeBookmarkKey(raw: string): string {
  return raw
    .trim()
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

interface IndexedAuthorEvidence {
  ev: EvidenceRecord;
  idx: number;
  haystack: string;
}

interface EvidenceLookupIndex {
  activeEvidence: EvidenceRecord[];
  byIdLower: Map<string, EvidenceRecord>;
  bySanitizedBookmarkKey: Map<string, string>;
  byYear: Map<string, IndexedAuthorEvidence[]>;
  noYearEntries: IndexedAuthorEvidence[];
  authorYearCache: Map<string, EvidenceRecord | null>;
}

function buildEvidenceLookupIndex(evidence: ReadonlyArray<EvidenceRecord>): EvidenceLookupIndex {
  const activeEvidence: EvidenceRecord[] = [];
  const byIdLower = new Map<string, EvidenceRecord>();
  const bySanitizedBookmarkKey = new Map<string, string>();
  const byYear = new Map<string, IndexedAuthorEvidence[]>();
  const noYearEntries: IndexedAuthorEvidence[] = [];

  for (let i = 0; i < evidence.length; i += 1) {
    const ev = evidence[i];

    // Pre-index bookmark resolution preserving exact first-match order of original loop
    const idKey = sanitizeBookmarkKey(ev.id);
    if (!bySanitizedBookmarkKey.has(idKey)) {
      bySanitizedBookmarkKey.set(idKey, ev.id);
    }
    if (ev.vaultDocId) {
      const vaultKey = sanitizeBookmarkKey(ev.vaultDocId);
      if (!bySanitizedBookmarkKey.has(vaultKey)) {
        bySanitizedBookmarkKey.set(vaultKey, ev.vaultDocId);
      }
    }

    if (ev.isRetracted) continue;

    const activeIdx = activeEvidence.length;
    activeEvidence.push(ev);
    byIdLower.set(ev.id.toLowerCase(), ev);

    const haystack = `${(ev.authors ?? []).join(' ')} ${ev.title}`.toLowerCase();
    const indexed: IndexedAuthorEvidence = { ev, idx: activeIdx, haystack };
    const evYear = ev.publicationYear ? String(ev.publicationYear) : '';
    if (evYear) {
      let bucket = byYear.get(evYear);
      if (!bucket) {
        bucket = [];
        byYear.set(evYear, bucket);
      }
      bucket.push(indexed);
    } else {
      noYearEntries.push(indexed);
    }
  }

  return {
    activeEvidence,
    byIdLower,
    bySanitizedBookmarkKey,
    byYear,
    noYearEntries,
    authorYearCache: new Map<string, EvidenceRecord | null>(),
  };
}

function findAuthorYearMatch(
  index: EvidenceLookupIndex,
  surname: string,
  year: string,
): EvidenceRecord | undefined {
  const cacheKey = `${year}\0${surname}`;
  const cached = index.authorYearCache.get(cacheKey);
  if (cached !== undefined) {
    return cached ?? undefined;
  }

  let best: IndexedAuthorEvidence | null = null;
  const yearBucket = index.byYear.get(year);
  if (yearBucket) {
    for (let i = 0; i < yearBucket.length; i += 1) {
      const entry = yearBucket[i];
      if (entry.haystack.includes(surname)) {
        best = entry;
        break;
      }
    }
  }

  if (index.noYearEntries.length > 0) {
    const bestIdx = best ? best.idx : Number.POSITIVE_INFINITY;
    for (let i = 0; i < index.noYearEntries.length; i += 1) {
      const entry = index.noYearEntries[i];
      if (entry.idx >= bestIdx) break;
      if (entry.haystack.includes(surname)) {
        best = entry;
        break;
      }
    }
  }

  const matched = best ? best.ev : null;
  index.authorYearCache.set(cacheKey, matched);
  return matched ?? undefined;
}

function matchFallbackCitationsInText(
  text: string,
  evidenceIndex: EvidenceLookupIndex,
  existingCitations: ReadonlyArray<PreservedCitationRef>,
): { fallbackRefs: PreservedCitationRef[]; detectedTokens: number } {
  const fallbackRefs: PreservedCitationRef[] = [];
  let detectedTokens = 0;

  if (!text.trim()) return { fallbackRefs, detectedTokens };

  const hasBracket = text.includes('[');
  const hasParen = text.includes('(');
  if (!hasBracket && !hasParen) return { fallbackRefs, detectedTokens };

  const { activeEvidence, byIdLower } = evidenceIndex;
  const existingLabels =
    existingCitations.length > 0
      ? new Set(existingCitations.map((c) => c.label.trim().toLowerCase()))
      : null;

  // 1. Bracketed numeric or [ev-N] tokens: [1], [1, 2], [ev-3]
  if (hasBracket) {
    const bracketRe = /\[((?:ev-\d+|\d+)(?:\s*,\s*(?:ev-\d+|\d+))*)\]/g;
    let bm: RegExpExecArray | null;
    while ((bm = bracketRe.exec(text)) !== null) {
      const full = bm[0];
      const parts = bm[1].split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean);
      detectedTokens += parts.length;
      if (existingLabels && existingLabels.has(full.toLowerCase())) continue;

      for (const part of parts) {
        let ev: EvidenceRecord | undefined;
        if (EV_ID_PART_RE.test(part)) {
          ev = byIdLower.get(part.toLowerCase());
        } else if (DIGITS_ONLY_RE.test(part)) {
          const idx = parseInt(part, 10) - 1;
          if (idx >= 0 && idx < activeEvidence.length) {
            ev = activeEvidence[idx];
          }
        }
        if (ev) {
          fallbackRefs.push({
            rawMarker: full,
            docId: ev.vaultDocId?.trim() || ev.id,
            evidenceId: ev.id,
            page: typeof ev.vaultPageNumber === 'number' && ev.vaultPageNumber >= 1
              ? Math.floor(ev.vaultPageNumber)
              : null,
            label: full,
            source: 'fallback_bracket',
          });
        }
      }
    }
  }

  // 2. Author-year parentheticals: (Smith et al., 2023), (Smith & Lee, 2024; Patel, 2022)
  if (hasParen) {
    const parenRe = /\(([A-Z][A-Za-z'-]+(?:\s+(?:et\s+al\.|(?:&|and)\s+[A-Z][A-Za-z'-]+))?,?\s*(?:19|20)\d{2}[a-z]?(?:;\s*[A-Z][A-Za-z'-]+(?:\s+(?:et\s+al\.|(?:&|and)\s+[A-Z][A-Za-z'-]+))?,?\s*(?:19|20)\d{2}[a-z]?)*)\)/g;
    let pm: RegExpExecArray | null;
    while ((pm = parenRe.exec(text)) !== null) {
      const full = pm[0];
      const segments = pm[1].split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
      detectedTokens += segments.length;
      if (existingLabels && existingLabels.has(full.toLowerCase())) continue;

      for (const seg of segments) {
        const surnameMatch = seg.match(SURNAME_START_RE);
        const yearMatch = seg.match(FOUR_DIGIT_YEAR_RE);
        if (!surnameMatch || !yearMatch) continue;
        const surname = surnameMatch[1].toLowerCase();
        const year = yearMatch[1];

        const matched = findAuthorYearMatch(evidenceIndex, surname, year);

        if (matched) {
          fallbackRefs.push({
            rawMarker: full,
            docId: matched.vaultDocId?.trim() || matched.id,
            evidenceId: matched.id,
            page: typeof matched.vaultPageNumber === 'number' && matched.vaultPageNumber >= 1
              ? Math.floor(matched.vaultPageNumber)
              : null,
            label: `(${seg})`,
            source: 'fallback_author_year',
          });
        }
      }
    }
  }

  return { fallbackRefs: dedupeCitations(fallbackRefs), detectedTokens };
}

function splitTopLevelParagraphs(xml: string): string[] {
  const paragraphs: string[] = [];
  const tagRe = /<(\/)?w:p(?=\s|>|\/)[^>]*>/g;
  let depth = 0;
  let startIdx = -1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml)) !== null) {
    const fullTag = m[0];
    const isClosing = m[1] === '/';
    const isSelfClosing = !isClosing && /\/\s*>$/.test(fullTag);
    if (isSelfClosing) {
      if (depth === 0) {
        paragraphs.push(fullTag);
      }
      continue;
    }
    if (!isClosing) {
      if (depth === 0) {
        startIdx = m.index;
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && startIdx >= 0) {
        paragraphs.push(xml.slice(startIdx, m.index + fullTag.length));
        startIdx = -1;
      }
    }
  }
  return paragraphs;
}

interface ParsePartContext {
  xml: string;
  sourcePart: 'document' | 'footnote';
  commentsMap: Map<string, ParsedCommentMeta>;
  relsMap: Map<string, string>;
  evidenceIndex: EvidenceLookupIndex;
  startPage: number;
  startParagraphIndex: number;
}

interface ParsePartResult {
  changes: ParsedRoundTripChange[];
  preservedCitations: PreservedCitationRef[];
  detectedCitationTokens: number;
  maxPage: number;
  paragraphCount: number;
  plainParagraphs: string[];
}

function parseWordXmlPart(ctx: ParsePartContext): ParsePartResult {
  const changes: ParsedRoundTripChange[] = [];
  const allPreservedCitations: PreservedCitationRef[] = [];
  const plainParagraphs: string[] = [];
  let totalDetectedTokens = 0;

  let currentPage = ctx.startPage;
  let currentHeading = ctx.sourcePart === 'footnote' ? 'Footnotes' : 'Document Start';
  let paragraphIndex = ctx.startParagraphIndex;

  // Comment ranges can span across multiple paragraphs
  const openComments = new Map<string, ActiveCommentSpan>();
  const emittedCommentIds = new Set<string>();

  const paragraphs = splitTopLevelParagraphs(ctx.xml);

  for (const pXml of paragraphs) {
    paragraphIndex += 1;

    // Explicit pageBreakBefore on paragraph properties
    if (/<w:pageBreakBefore(?:\s+w:val\s*=\s*"(?:true|1)")?\s*\/>/i.test(pXml)) {
      currentPage += 1;
    }

    const pStyle = extractParagraphStyle(pXml);
    const paragraphCitations: PreservedCitationRef[] = [];
    const paragraphComments: ParsedRoundTripChange[] = [];
    const activeBookmarks = new Map<string, { marker: ParsedCitationMarker; chunks: string[] }>();
    const hyperlinkStack: Array<{ marker: ParsedCitationMarker | null; chunks: string[] }> = [];

    interface ActiveRevision {
      kind: 'insertion' | 'deletion';
      externalId: string;
      author: string;
      date: string;
      pageAtStart: number;
      chunks: string[];
    }
    const revisionStack: ActiveRevision[] = [];
    const paragraphRevisions: ActiveRevision[] = [];

    const visibleTextChunks: string[] = [];
    const baseTextChunks: string[] = []; // Text prior to insertions (includes deletions)

    const tokenRe = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
    let lastIdx = 0;
    let inT = false;
    let inDelT = false;
    let m: RegExpExecArray | null;

    while ((m = tokenRe.exec(pXml)) !== null) {
      const isClosing = m[1] === '/';
      const tagName = m[2];
      const localTag = tagName.includes(':') ? tagName.slice(tagName.indexOf(':') + 1) : tagName;
      const attrStr = m[3] ?? '';
      const isSelfClosing = m[4] === '/';

      if (m.index > lastIdx && (inT || inDelT)) {
        const textChunk = decodeXmlEntities(pXml.slice(lastIdx, m.index));
        if (textChunk) {
          const currentRev = revisionStack.length > 0 ? revisionStack[revisionStack.length - 1] : null;
          if (currentRev) {
            currentRev.chunks.push(textChunk);
          }

          if (inT) {
            visibleTextChunks.push(textChunk);
            if (!currentRev || currentRev.kind !== 'insertion') {
              baseTextChunks.push(textChunk);
            }
            for (const span of openComments.values()) {
              span.chunks.push(textChunk);
            }
            for (const bm of activeBookmarks.values()) {
              bm.chunks.push(textChunk);
            }
            for (const hl of hyperlinkStack) {
              if (hl.marker) hl.chunks.push(textChunk);
            }
          } else if (inDelT) {
            baseTextChunks.push(textChunk);
          }
        }
      }

      if (!isClosing) {
        if (localTag === 'lastRenderedPageBreak') {
          currentPage += 1;
        } else if (localTag === 'br') {
          const attrs = parseXmlAttributes(attrStr);
          if ((attrs['type'] ?? '').toLowerCase() === 'page') {
            currentPage += 1;
          } else {
            visibleTextChunks.push(' ');
            baseTextChunks.push(' ');
          }
        } else if (localTag === 'tab') {
          visibleTextChunks.push(' ');
          baseTextChunks.push(' ');
        } else if (localTag === 't' && !isSelfClosing) {
          inT = true;
        } else if (localTag === 'delText' && !isSelfClosing) {
          inDelT = true;
        } else if (localTag === 'bookmarkStart') {
          const attrs = parseXmlAttributes(attrStr);
          const bmId = attrs['id'] ?? '';
          const bmName = attrs['name'] ?? '';
          const parsedMarker = parseCouncilCitationMarker(bmName);
          if (bmId && parsedMarker) {
            const wantedKey = sanitizeBookmarkKey(parsedMarker.docId);
            const resolvedDocId =
              ctx.evidenceIndex.bySanitizedBookmarkKey.get(wantedKey) ?? parsedMarker.docId;
            activeBookmarks.set(bmId, {
              marker: { ...parsedMarker, docId: resolvedDocId },
              chunks: [],
            });
          }
        } else if (localTag === 'bookmarkEnd') {
          const attrs = parseXmlAttributes(attrStr);
          const bmId = attrs['id'] ?? '';
          const active = activeBookmarks.get(bmId);
          if (active) {
            activeBookmarks.delete(bmId);
            const label = active.chunks.join('').replace(/\s+/g, ' ').trim() || active.marker.docId;
            const ref: PreservedCitationRef = {
              rawMarker: active.marker.rawMarker,
              docId: active.marker.docId,
              page: active.marker.page,
              label,
              source: 'bookmark',
            };
            paragraphCitations.push(ref);
            allPreservedCitations.push(ref);
            for (const span of openComments.values()) {
              span.citations.push(ref);
            }
          }
        } else if (localTag === 'hyperlink' && !isSelfClosing) {
          const attrs = parseXmlAttributes(attrStr);
          const rId = attrs['r:id'] ?? attrs['id'] ?? '';
          const anchor = attrs['anchor'] ?? '';
          const target = (rId ? ctx.relsMap.get(rId) : '') || anchor;
          const parsedMarker = parseCouncilCitationMarker(target);
          hyperlinkStack.push({ marker: parsedMarker, chunks: [] });
        } else if (localTag === 'commentRangeStart') {
          const attrs = parseXmlAttributes(attrStr);
          const cId = attrs['id'] ?? '';
          if (cId && !openComments.has(cId)) {
            openComments.set(cId, {
              id: cId,
              startParagraphIndex: paragraphIndex,
              startPage: currentPage,
              sectionHeading: currentHeading,
              chunks: [],
              citations: [],
            });
          }
        } else if (localTag === 'commentRangeEnd') {
          const attrs = parseXmlAttributes(attrStr);
          const cId = attrs['id'] ?? '';
          const span = openComments.get(cId);
          if (span) {
            openComments.delete(cId);
            const meta = ctx.commentsMap.get(cId);
            if (meta) {
              emittedCommentIds.add(cId);
              const anchorText = span.chunks.join('').replace(/\s+/g, ' ').trim();
              const mergedParagraphText = visibleTextChunks.join('').replace(/\s+/g, ' ').trim();
              const commentChange: ParsedRoundTripChange = {
                kind: 'comment',
                externalId: `comment-${cId}`,
                author: meta.author,
                date: meta.date,
                pageRef: `p. ${span.startPage}`,
                pageNumber: span.startPage,
                paragraphIndex: span.startParagraphIndex,
                sectionHeading: span.sectionHeading,
                anchorText: anchorText || mergedParagraphText,
                commentText: meta.text,
                proposedText: '',
                surroundingText: mergedParagraphText,
                sourcePart: ctx.sourcePart,
                preservedCitations: dedupeCitations([...span.citations, ...paragraphCitations]),
              };
              changes.push(commentChange);
              if (commentChange.paragraphIndex === paragraphIndex) {
                paragraphComments.push(commentChange);
              }
            }
          }
        } else if (localTag === 'commentReference') {
          // Handle point comments that have <w:commentReference w:id="..."/> without rangeStart/End
          const attrs = parseXmlAttributes(attrStr);
          const cId = attrs['id'] ?? '';
          if (cId && !openComments.has(cId) && !emittedCommentIds.has(cId)) {
            const meta = ctx.commentsMap.get(cId);
            if (meta) {
              emittedCommentIds.add(cId);
              const mergedParagraphText = visibleTextChunks.join('').replace(/\s+/g, ' ').trim();
              const commentChange: ParsedRoundTripChange = {
                kind: 'comment',
                externalId: `comment-${cId}`,
                author: meta.author,
                date: meta.date,
                pageRef: `p. ${currentPage}`,
                pageNumber: currentPage,
                paragraphIndex,
                sectionHeading: currentHeading,
                anchorText: mergedParagraphText,
                commentText: meta.text,
                proposedText: '',
                surroundingText: mergedParagraphText,
                sourcePart: ctx.sourcePart,
                preservedCitations: dedupeCitations(paragraphCitations),
              };
              changes.push(commentChange);
              paragraphComments.push(commentChange);
            }
          }
        } else if ((localTag === 'ins' || localTag === 'del') && !isSelfClosing) {
          const attrs = parseXmlAttributes(attrStr);
          const rev: ActiveRevision = {
            kind: localTag === 'ins' ? 'insertion' : 'deletion',
            externalId: `${localTag}-${attrs['id'] || `${paragraphIndex}-${paragraphRevisions.length + 1}`}`,
            author: (attrs['author'] ?? 'Reviewer').trim() || 'Reviewer',
            date: (attrs['date'] ?? '').trim(),
            pageAtStart: currentPage,
            chunks: [],
          };
          revisionStack.push(rev);
        }
      } else {
        if (localTag === 't') {
          inT = false;
        } else if (localTag === 'delText') {
          inDelT = false;
        } else if (localTag === 'hyperlink') {
          const hl = hyperlinkStack.pop();
          if (hl?.marker) {
            const label = hl.chunks.join('').replace(/\s+/g, ' ').trim() || hl.marker.docId;
            const ref: PreservedCitationRef = {
              rawMarker: hl.marker.rawMarker,
              docId: hl.marker.docId,
              page: hl.marker.page,
              label,
              source: 'hyperlink',
            };
            paragraphCitations.push(ref);
            allPreservedCitations.push(ref);
            for (const span of openComments.values()) {
              span.citations.push(ref);
            }
          }
        } else if (localTag === 'ins' || localTag === 'del') {
          const rev = revisionStack.pop();
          if (rev) {
            paragraphRevisions.push(rev);
          }
        }
      }

      lastIdx = tokenRe.lastIndex;
    }

    // Close any unclosed paragraph-local bookmarks cleanly
    for (const active of activeBookmarks.values()) {
      const label = active.chunks.join('').replace(/\s+/g, ' ').trim() || active.marker.docId;
      const ref: PreservedCitationRef = {
        rawMarker: active.marker.rawMarker,
        docId: active.marker.docId,
        page: active.marker.page,
        label,
        source: 'bookmark',
      };
      paragraphCitations.push(ref);
      allPreservedCitations.push(ref);
    }

    const paragraphText = visibleTextChunks.join('').replace(/\s+/g, ' ').trim();
    const baseParagraphText = baseTextChunks.join('').replace(/\s+/g, ' ').trim();
    if (paragraphText) {
      plainParagraphs.push(paragraphText);
      if (isHeadingStyle(pStyle)) {
        currentHeading = paragraphText;
      }
    }

    // Fallback citation matching for any citations in this paragraph not already captured by bookmarks/hyperlinks
    const { fallbackRefs, detectedTokens } = matchFallbackCitationsInText(
      paragraphText || baseParagraphText,
      ctx.evidenceIndex,
      paragraphCitations,
    );
    const bookmarkAndHyperlinkCount = paragraphCitations.length;
    totalDetectedTokens += Math.max(bookmarkAndHyperlinkCount, detectedTokens);
    for (const fb of fallbackRefs) {
      paragraphCitations.push(fb);
      allPreservedCitations.push(fb);
    }

    const dedupedParagraphCites = dedupeCitations(paragraphCitations);

    // Emit tracked insertions & deletions for this paragraph
    for (const rev of paragraphRevisions) {
      const revText = rev.chunks.join('').replace(/\s+/g, ' ').trim();
      if (!revText) continue;

      if (rev.kind === 'insertion') {
        changes.push({
          kind: 'insertion',
          externalId: rev.externalId,
          author: rev.author,
          date: rev.date,
          pageRef: `p. ${rev.pageAtStart}`,
          pageNumber: rev.pageAtStart,
          paragraphIndex,
          sectionHeading: currentHeading,
          anchorText: baseParagraphText || paragraphText,
          commentText: `Inserted text: "${revText}"`,
          proposedText: revText,
          surroundingText: paragraphText,
          sourcePart: ctx.sourcePart,
          preservedCitations: dedupedParagraphCites,
        });
      } else {
        changes.push({
          kind: 'deletion',
          externalId: rev.externalId,
          author: rev.author,
          date: rev.date,
          pageRef: `p. ${rev.pageAtStart}`,
          pageNumber: rev.pageAtStart,
          paragraphIndex,
          sectionHeading: currentHeading,
          anchorText: revText,
          commentText: `Deleted text: "${revText}"`,
          proposedText: '',
          surroundingText: baseParagraphText || paragraphText,
          sourcePart: ctx.sourcePart,
          preservedCitations: dedupedParagraphCites,
        });
      }
    }

    // Also attach paragraph citations to any comments that ended in this paragraph
    if (dedupedParagraphCites.length > 0 && paragraphComments.length > 0) {
      for (const ch of paragraphComments) {
        ch.preservedCitations = dedupeCitations([
          ...ch.preservedCitations,
          ...dedupedParagraphCites,
        ]);
      }
    }
  }

  // Flush any unclosed comment spans (malformed Word files)
  for (const span of openComments.values()) {
    const meta = ctx.commentsMap.get(span.id);
    if (!meta || emittedCommentIds.has(span.id)) continue;
    emittedCommentIds.add(span.id);
    const anchorText = span.chunks.join('').replace(/\s+/g, ' ').trim();
    changes.push({
      kind: 'comment',
      externalId: `comment-${span.id}`,
      author: meta.author,
      date: meta.date,
      pageRef: `p. ${span.startPage}`,
      pageNumber: span.startPage,
      paragraphIndex: span.startParagraphIndex,
      sectionHeading: span.sectionHeading,
      anchorText,
      commentText: meta.text,
      proposedText: '',
      surroundingText: anchorText,
      sourcePart: ctx.sourcePart,
      preservedCitations: dedupeCitations(span.citations),
    });
  }

  return {
    changes,
    preservedCitations: allPreservedCitations,
    detectedCitationTokens: totalDetectedTokens,
    maxPage: currentPage,
    paragraphCount: paragraphIndex - ctx.startParagraphIndex,
    plainParagraphs,
  };
}

/**
 * Parses a Word `.docx` ZIP archive directly (preserving OOXML tracked changes,
 * anchored comments, footnotes, page breaks, and embedded Council citation bookmarks).
 */
export function parseWordRoundTripDocx(
  docxBuffer: Buffer,
  options: ParseWordRoundTripOptions = {},
): ParsedRoundTripDocument {
  if (!Buffer.isBuffer(docxBuffer) || docxBuffer.length < 4) {
    throw new Error('Uploaded file is empty or not a valid .docx archive.');
  }
  // Verify PKZIP magic header (PK\x03\x04 or PK\x05\x06)
  if (docxBuffer[0] !== 0x50 || docxBuffer[1] !== 0x4b) {
    throw new Error('File does not have a valid .docx (PKZIP) header.');
  }

  const entries = extractZipArchive(docxBuffer, {
    maxEntries: options.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxEntryBytes: options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
  });

  const entryMap = new Map<string, Buffer>();
  for (const [entryName, entryData] of entries.entries()) {
    entryMap.set(entryName.toLowerCase(), entryData);
  }

  const documentXmlBuf = entryMap.get('word/document.xml');
  if (!documentXmlBuf) {
    throw new Error('Invalid .docx archive: missing word/document.xml.');
  }

  const documentXml = documentXmlBuf.toString('utf8');
  const commentsXml = entryMap.get('word/comments.xml')?.toString('utf8') ?? '';
  const footnotesXml = entryMap.get('word/footnotes.xml')?.toString('utf8') ?? '';
  const relsXml = entryMap.get('word/_rels/document.xml.rels')?.toString('utf8') ?? '';
  const footnoteRelsXml = entryMap.get('word/_rels/footnotes.xml.rels')?.toString('utf8') ?? '';

  const commentsMap = parseCommentsXml(commentsXml);
  const relsMap = parseDocumentRelsXml(relsXml);
  const evidenceIndex = buildEvidenceLookupIndex(options.evidence ?? []);

  const mainResult = parseWordXmlPart({
    xml: documentXml,
    sourcePart: 'document',
    commentsMap,
    relsMap,
    evidenceIndex,
    startPage: 1,
    startParagraphIndex: 0,
  });

  let footnoteCount = 0;
  let footnoteResult: ParsePartResult | null = null;
  if (footnotesXml.trim()) {
    const fnMatches = footnotesXml.match(/<w:footnote\b[^>]*w:id\s*=\s*"(?![-0]\b)[^"]+"/g);
    footnoteCount = fnMatches ? fnMatches.length : 0;
    const fnRelsMap = parseDocumentRelsXml(footnoteRelsXml);
    footnoteResult = parseWordXmlPart({
      xml: footnotesXml,
      sourcePart: 'footnote',
      commentsMap,
      relsMap: fnRelsMap,
      evidenceIndex,
      startPage: mainResult.maxPage,
      startParagraphIndex: mainResult.paragraphCount,
    });
  }

  const allChanges = [
    ...mainResult.changes,
    ...(footnoteResult ? footnoteResult.changes : []),
  ];

  // If word/comments.xml had orphan comments never anchored in document.xml, include them cleanly
  const emittedCommentIds = new Set(
    allChanges.filter((c) => c.kind === 'comment').map((c) => c.externalId),
  );
  for (const [id, meta] of commentsMap.entries()) {
    const extId = `comment-${id}`;
    if (emittedCommentIds.has(extId)) continue;
    allChanges.push({
      kind: 'comment',
      externalId: extId,
      author: meta.author,
      date: meta.date,
      pageRef: 'p. 1',
      pageNumber: 1,
      paragraphIndex: 0,
      sectionHeading: 'General',
      anchorText: '',
      commentText: meta.text,
      proposedText: '',
      surroundingText: '',
      sourcePart: 'document',
      preservedCitations: [],
    });
  }

  const allPreservedCitations = dedupeCitations([
    ...mainResult.preservedCitations,
    ...(footnoteResult ? footnoteResult.preservedCitations : []),
  ]);

  const totalDetectedCitationTokens = Math.max(
    allPreservedCitations.length,
    mainResult.detectedCitationTokens + (footnoteResult?.detectedCitationTokens ?? 0),
  );

  const citationPreservationPct =
    totalDetectedCitationTokens === 0
      ? 100
      : Math.min(100, Math.round((allPreservedCitations.length / totalDetectedCitationTokens) * 100));

  const reviewerSet = new Set<string>();
  for (const ch of allChanges) {
    if (ch.author.trim()) reviewerSet.add(ch.author.trim());
  }

  return {
    changes: allChanges,
    allPreservedCitations,
    totalDetectedCitationTokens,
    citationPreservationPct,
    estimatedPages: Math.max(1, mainResult.maxPage),
    paragraphCount: mainResult.paragraphCount + (footnoteResult?.paragraphCount ?? 0),
    footnoteCount,
    reviewers: Array.from(reviewerSet),
    plainParagraphs: mainResult.plainParagraphs,
  };
}
