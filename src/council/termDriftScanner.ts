import type { EvidenceRecord } from './types';
import {
  DRIFT_TRIGGER_COMPATIBILITIES,
  type TermDriftWarning,
  type TermSourceDefinition,
  type TrackedTerm,
} from './termDriftTypes';

export interface SentenceSpan {
  text: string;
  start: number;
  end: number;
}

export interface CitationOccurrence {
  rawToken: string;
  from: number;
  to: number;
  kind: 'bracket_ev' | 'bracket_num' | 'author_year';
  /** Normalized keys extracted from the citation token (e.g. 'ev-2', '2', 'smith|2021'). */
  lookupKeys: string[];
}

export interface ScanDraftForTermDriftOptions {
  /** Optional session evidence list to resolve numeric `[2]` / `[ev-2]` citations to vault docIds and author/year labels. */
  evidence?: ReadonlyArray<
    Pick<EvidenceRecord, 'id' | 'title' | 'authors' | 'publishedDate' | 'vaultDocId'>
  >;
  /** Optional sentence keys previously dismissed via "Ignore for This Sentence". */
  ignoredSentenceKeys?: ReadonlySet<string> | ReadonlyArray<string>;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Generates safe morphological & orthographic variants for a scholarly construct term
 * so both BM25/regex retrieval and deterministic draft scanning catch plurals,
 * hyphenations, and common derivational forms (e.g. resilience -> resilient / resiliency).
 */
export function buildTermVariants(rawTerm: string): string[] {
  const cleaned = rawTerm.trim().replace(/\s+/g, ' ');
  if (!cleaned) return [];

  const lower = cleaned.toLowerCase();
  const variants = new Set<string>([lower]);

  // Multi-word hyphen / space variants (e.g., "well-being" <-> "well being" <-> "wellbeing")
  if (lower.includes('-')) {
    variants.add(lower.replace(/-/g, ' '));
    variants.add(lower.replace(/-/g, ''));
  } else if (lower.includes(' ')) {
    variants.add(lower.replace(/\s+/g, '-'));
  }

  const parts = lower.split(/[\s-]+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  const prefix = parts.length > 1 ? `${parts.slice(0, -1).join(' ')} ` : '';
  const hyphenPrefix = parts.length > 1 ? `${parts.slice(0, -1).join('-')}-` : '';

  const addWithPrefixes = (word: string) => {
    if (!word || word.length < 3) return;
    variants.add(`${prefix}${word}`);
    if (hyphenPrefix) variants.add(`${hyphenPrefix}${word}`);
  };

  if (last.length >= 3) {
    // Plural & possessive forms
    if (last.endsWith('y') && !/[aeiou]y$/.test(last)) {
      addWithPrefixes(`${last.slice(0, -1)}ies`);
    } else if (/(s|x|z|ch|sh)$/.test(last)) {
      addWithPrefixes(`${last}es`);
    } else if (!last.endsWith('s')) {
      addWithPrefixes(`${last}s`);
    } else if (last.endsWith('ies') && last.length >= 5) {
      addWithPrefixes(`${last.slice(0, -3)}y`);
    } else if (last.endsWith('es') && last.length >= 5) {
      addWithPrefixes(last.slice(0, -2));
      addWithPrefixes(last.slice(0, -1));
    } else if (last.endsWith('s') && !last.endsWith('ss') && last.length >= 4) {
      addWithPrefixes(last.slice(0, -1));
    }

    // Common scholarly derivational suffixes (resilience/resilient/resiliency, efficacy/efficacious, etc.)
    if (last.endsWith('ence') && last.length >= 6) {
      const stem = last.slice(0, -4);
      addWithPrefixes(`${stem}ent`);
      addWithPrefixes(`${stem}ency`);
      addWithPrefixes(`${stem}encies`);
    } else if (last.endsWith('ency') && last.length >= 6) {
      const stem = last.slice(0, -4);
      addWithPrefixes(`${stem}ence`);
      addWithPrefixes(`${stem}ent`);
      addWithPrefixes(`${stem}encies`);
    } else if (last.endsWith('ent') && last.length >= 5) {
      const stem = last.slice(0, -3);
      addWithPrefixes(`${stem}ence`);
      addWithPrefixes(`${stem}ency`);
    } else if (last.endsWith('ance') && last.length >= 6) {
      const stem = last.slice(0, -4);
      addWithPrefixes(`${stem}ant`);
      addWithPrefixes(`${stem}ancy`);
    } else if (last.endsWith('ant') && last.length >= 5) {
      const stem = last.slice(0, -3);
      addWithPrefixes(`${stem}ance`);
    } else if (last.endsWith('ity') && last.length >= 6) {
      const stem = last.slice(0, -3);
      addWithPrefixes(`${stem}ities`);
      if (stem.endsWith('al')) addWithPrefixes(stem);
    } else if (last.endsWith('tion') && last.length >= 7) {
      const stem = last.slice(0, -4);
      addWithPrefixes(`${stem}tional`);
      addWithPrefixes(`${stem}ted`);
      addWithPrefixes(`${stem}ting`);
    } else if (last.endsWith('ism') && last.length >= 6) {
      const stem = last.slice(0, -3);
      addWithPrefixes(`${stem}ist`);
      addWithPrefixes(`${stem}istic`);
    } else if (last.endsWith('cy') && last.length >= 5) {
      const stem = last.slice(0, -2);
      addWithPrefixes(`${stem}cies`);
      addWithPrefixes(`${stem}cious`);
    }
  }

  // Sort longest first so regex alternation prefers exact multi-word / longer stems
  return Array.from(variants).sort((a, b) => b.length - a.length);
}

/**
 * Builds a ReDoS-safe whole-word regex matching a tracked term and its morphological variants.
 */
export function buildTermMatcherRegex(rawTerm: string, global = true): RegExp | null {
  const variants = buildTermVariants(rawTerm);
  if (variants.length === 0) return null;
  const escaped = variants.map((v) => escapeRegExp(v).replace(/\\ /g, '[\\s\\-]+'));
  const pattern = `(?<![A-Za-z0-9_])(?:${escaped.join('|')})(?![A-Za-z0-9_])`;
  return new RegExp(pattern, global ? 'gi' : 'i');
}

const ABBREVIATIONS = new Set([
  'et',
  'al',
  'eg',
  'e.g',
  'ie',
  'i.e',
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'fig',
  'figs',
  'eq',
  'eqs',
  'tab',
  'vol',
  'no',
  'nos',
  'p',
  'pp',
  'vs',
  'cf',
  'ch',
  'sec',
  'st',
  'jr',
  'sr',
  'inc',
  'ltd',
  'approx',
  'est',
]);

function isAbbreviationBeforePeriod(text: string, periodIdx: number): boolean {
  let start = periodIdx - 1;
  while (start >= 0 && /[A-Za-z.]/.test(text[start])) {
    start -= 1;
  }
  const token = text.slice(start + 1, periodIdx).toLowerCase();
  if (!token) return false;
  if (ABBREVIATIONS.has(token)) return true;
  if (token.length === 1 && /[a-z]/.test(token)) return true;
  if (token.endsWith('.al') || token === 'e.g' || token === 'i.e') return true;
  return false;
}

function isWhitespaceAt(text: string, idx: number): boolean {
  const code = text.charCodeAt(idx);
  if (code <= 32) {
    return code === 32 || (code >= 9 && code <= 13);
  }
  return code >= 128 && /\s/.test(text[idx]);
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isTrailingSentencePunctCode(code: number): boolean {
  return (
    code === 34 || // "
    code === 39 || // '
    code === 8221 || // ”
    code === 8217 || // ’
    code === 41 || // )
    code === 93 // ]
  );
}

/**
 * Segments markdown text into sentence spans with exact character offsets `[start, end)`,
 * skipping fenced code blocks and respecting academic abbreviations (`et al.`, `p.`, `Fig.`).
 */
export function segmentMarkdownSentences(markdown: string): SentenceSpan[] {
  if (!markdown) return [];

  // Mask fenced code blocks with spaces so offsets stay 1:1 with original markdown
  // Fast path: skip masking allocation entirely when no fenced code block exists.
  const safeText = markdown.includes('```')
    ? markdown.replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ' '))
    : markdown;

  const spans: SentenceSpan[] = [];
  const len = safeText.length;
  let sentStart = 0;
  let lineStart = 0;

  const pushSpan = (rawStart: number, rawEnd: number) => {
    let s = rawStart;
    let e = rawEnd;
    while (s < e && isWhitespaceAt(safeText, s)) s += 1;
    while (e > s && isWhitespaceAt(safeText, e - 1)) e -= 1;
    if (e > s) {
      spans.push({ text: markdown.slice(s, e), start: s, end: e });
    }
  };

  for (let i = 0; i < len; i += 1) {
    const code = safeText.charCodeAt(i);

    // Paragraph break (blank line) or markdown heading line break ends current sentence
    if (code === 10) {
      const nextCode = i + 1 < len ? safeText.charCodeAt(i + 1) : -1;
      let isBlockBoundary = nextCode === 10;
      if (!isBlockBoundary) {
        const linePrefix = safeText.slice(lineStart, i).trimStart();
        if (linePrefix.length > 0) {
          const first = linePrefix.charCodeAt(0);
          isBlockBoundary =
            first === 35 || // #
            first === 124 || // |
            ((first === 45 || first === 42 || first === 43) &&
              linePrefix.length > 1 &&
              isWhitespaceAt(linePrefix, 1)) ||
            (first >= 48 && first <= 57 && /^\d+\.\s/.test(linePrefix));
        }
      }

      if (isBlockBoundary) {
        pushSpan(sentStart, i);
        sentStart = i + 1;
      }
      lineStart = i + 1;
      continue;
    }

    if (code === 46 || code === 33 || code === 63) {
      // Skip decimals like 0.05 or 3.14
      if (
        code === 46 &&
        i > 0 &&
        i + 1 < len &&
        isDigitCode(safeText.charCodeAt(i - 1)) &&
        isDigitCode(safeText.charCodeAt(i + 1))
      ) {
        continue;
      }
      // Skip abbreviations like et al., Fig., p., e.g.
      if (code === 46 && isAbbreviationBeforePeriod(safeText, i)) {
        continue;
      }

      // Consume trailing quotes/closing brackets/citations attached right after punctuation (e.g. `."[2]` or `.)`)
      let endIdx = i + 1;
      while (endIdx < len && isTrailingSentencePunctCode(safeText.charCodeAt(endIdx))) {
        endIdx += 1;
      }

      // Check if followed by whitespace, EOF, or end-of-line
      if (endIdx >= len || isWhitespaceAt(safeText, endIdx)) {
        // Also absorb immediately-following bracket citations right after sentence period if attached without space
        pushSpan(sentStart, endIdx);
        sentStart = endIdx;
        i = endIdx - 1;
      }
    }
  }

  if (sentStart < len) {
    pushSpan(sentStart, len);
  }

  return spans;
}

function normalizeAuthorKey(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function extractPrimarySurname(labelOrAuthor: string): string {
  // Strip leading citation indices like "[2]" or "[ev-2]" and anything after "(2023)", "—", "–", or ":"
  const authorPrefix = labelOrAuthor
    .replace(/^\s*\[(?:ev-)?\d+\]\s*/i, '')
    .split(/\s*(?:\(|\[\d|—|–|:|\s-\s)/)[0] ?? labelOrAuthor;

  const cleaned = authorPrefix
    .replace(/\bet\s+al\.?/gi, '')
    .replace(/\b\d{4}[a-z]?\b/g, '')
    .trim();
  if (!cleaned) return '';

  // Handle "Smith, J." -> "smith"
  const commaIdx = cleaned.indexOf(',');
  if (commaIdx > 0) {
    const beforeComma = normalizeAuthorKey(cleaned.slice(0, commaIdx));
    const parts = beforeComma.split(' ').filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }

  // Handle "Smith & Jones" or "Smith and Jones" -> "smith"
  const firstAuthor = cleaned.split(/\s*(?:&|and|;)\s*/i)[0] ?? cleaned;
  const parts = normalizeAuthorKey(firstAuthor).split(' ').filter(Boolean);
  if (parts.length === 0) return '';
  // If formatted like "Jane Smith" (2+ words without comma, last word >= 2 chars), take last token;
  // if single surname ("Smith"), take it directly.
  return parts[parts.length - 1];
}

function extractYearFromString(raw: string): string | null {
  const match = raw.match(/\b((?:19|20)\d{2})[a-z]?\b/);
  return match ? match[1] : null;
}

const BRACKET_CITATION_RE = /\[([^\]]{1,80})\]/g;
const PAREN_CITATION_RE = /\(([^()]{4,180})\)/g;
const NARRATIVE_CITATION_RE =
  /\b([A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]{1,32}(?:\s+(?:et\s+al\.?|(?:&|and)\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]{1,32}))?)\s*\(((?:19|20)\d{2}[a-z]?(?:,\s*pp?\.?\s*\d[\d–-]*)?)\)/g;
const EV_TOKEN_RE = /\bev-(\d+)\b/gi;
const PURE_NUMERIC_CITATION_RE = /^\d+(?:\s*[-–,;\s]\s*\d+)*$/;
const YEAR_PRESENCE_RE = /\b(?:19|20)\d{2}[a-z]?\b/;

/**
 * Extracts all bracketed (`[1]`, `[2, 4]`, `[ev-2]`, `[ev-1, ev-3]`), parenthetical
 * (`(Smith, 2021)`, `(Smith et al., 2021; Jones, 2022)`), and narrative (`Smith et al. (2021)`)
 * citation tokens from a sentence with exact offsets relative to the sentence start.
 */
export function extractCitationTokensFromSentence(sentence: string): CitationOccurrence[] {
  const hasBracket = sentence.indexOf('[') !== -1;
  const hasParen = sentence.indexOf('(') !== -1;
  if (!hasBracket && !hasParen) return [];

  const results: CitationOccurrence[] = [];
  const occupiedRanges: Array<{ from: number; to: number }> = [];

  const overlaps = (from: number, to: number) =>
    occupiedRanges.some((r) => from < r.to && to > r.from);

  let m: RegExpExecArray | null;

  // 1. Bracketed evidence/numeric citations: [ev-2], [ev-1, ev-3], [2], [1, 3], [1-3]
  if (hasBracket) {
    BRACKET_CITATION_RE.lastIndex = 0;
    while ((m = BRACKET_CITATION_RE.exec(sentence)) !== null) {
      const inner = m[1].trim();
      if (!inner) continue;
      // Skip markdown links `[text](url)`
      const afterChar = sentence[m.index + m[0].length];
      if (afterChar === '(') continue;

      EV_TOKEN_RE.lastIndex = 0;
      const evMatches = Array.from(inner.matchAll(EV_TOKEN_RE));
      if (evMatches.length > 0) {
        const keys: string[] = [];
        for (const em of evMatches) {
          const num = em[1];
          keys.push(`ev-${num.toLowerCase()}`);
          keys.push(num);
        }
        const from = m.index;
        const to = m.index + m[0].length;
        occupiedRanges.push({ from, to });
        results.push({
          rawToken: m[0],
          from,
          to,
          kind: 'bracket_ev',
          lookupKeys: Array.from(new Set(keys)),
        });
        continue;
      }

      // Pure numeric citations: [1], [2, 5], [1-3], [1–3]
      if (PURE_NUMERIC_CITATION_RE.test(inner)) {
        const keys: string[] = [];
        for (const seg of inner.split(/[,;]+/)) {
          const trimmed = seg.trim();
          const rangeMatch = trimmed.match(/^(\d+)\s*[-–]\s*(\d+)$/);
          if (rangeMatch) {
            const start = Number(rangeMatch[1]);
            const end = Number(rangeMatch[2]);
            if (start <= end && end - start <= 20) {
              for (let n = start; n <= end; n += 1) {
                keys.push(String(n));
                keys.push(`ev-${n}`);
              }
            }
          } else if (/^\d+$/.test(trimmed)) {
            keys.push(trimmed);
            keys.push(`ev-${trimmed}`);
          }
        }
        if (keys.length > 0) {
          const from = m.index;
          const to = m.index + m[0].length;
          occupiedRanges.push({ from, to });
          results.push({
            rawToken: m[0],
            from,
            to,
            kind: 'bracket_num',
            lookupKeys: Array.from(new Set(keys)),
          });
        }
      }
    }
  }

  // 2. Parenthetical & 3. Narrative author-year citations (both require '(')
  if (hasParen) {
    PAREN_CITATION_RE.lastIndex = 0;
    while ((m = PAREN_CITATION_RE.exec(sentence)) !== null) {
      const inner = m[1];
      if (!YEAR_PRESENCE_RE.test(inner)) continue;
      const from = m.index;
      const to = m.index + m[0].length;
      if (overlaps(from, to)) continue;

      const keys: string[] = [];
      const clauses = inner.split(';');
      for (const clause of clauses) {
        const year = extractYearFromString(clause);
        if (!year) continue;
        // Strip leading qualifiers like "e.g.,", "see", "cf."
        const cleanedClause = clause
          .replace(/^\s*(?:see\s+also|see|e\.g\.,?|cf\.?,?|for\s+example,?|e\.g\.)\s*/i, '')
          .replace(/,\s*pp?\.?\s*\d[\d–-]*$/i, '')
          .trim();
        const beforeYear = cleanedClause.split(year)[0]?.replace(/[,\s]+$/, '').trim() ?? '';
        if (!beforeYear) continue;
        const surname = extractPrimarySurname(beforeYear);
        if (surname && surname.length >= 2) {
          keys.push(`${surname}|${year}`);
          keys.push(surname);
        }
      }

      if (keys.length > 0) {
        occupiedRanges.push({ from, to });
        results.push({
          rawToken: m[0],
          from,
          to,
          kind: 'author_year',
          lookupKeys: Array.from(new Set(keys)),
        });
      }
    }

    NARRATIVE_CITATION_RE.lastIndex = 0;
    while ((m = NARRATIVE_CITATION_RE.exec(sentence)) !== null) {
      const from = m.index;
      const to = m.index + m[0].length;
      if (overlaps(from, to)) continue;
      const surname = extractPrimarySurname(m[1]);
      const year = extractYearFromString(m[2]);
      if (surname && year) {
        occupiedRanges.push({ from, to });
        results.push({
          rawToken: m[0],
          from,
          to,
          kind: 'author_year',
          lookupKeys: [`${surname}|${year}`, surname],
        });
      }
    }
  }

  return results.length > 1 ? results.sort((a, b) => a.from - b.from) : results;
}

interface SourceLookupIndex {
  byKey: Map<string, TermSourceDefinition[]>;
}

interface EvidenceMetaEntry {
  id: string;
  ordinal: string | null;
  surname: string;
  year: string | null;
}

function buildEvidenceByDocId(
  evidence?: ReadonlyArray<
    Pick<EvidenceRecord, 'id' | 'title' | 'authors' | 'publishedDate' | 'vaultDocId'>
  >,
): Map<string, EvidenceMetaEntry[]> {
  const evidenceByDocId = new Map<string, EvidenceMetaEntry[]>();
  if (!evidence) return evidenceByDocId;

  for (let idx = 0; idx < evidence.length; idx += 1) {
    const ev = evidence[idx];
    const ordMatch = ev.id.match(/(\d+)$/);
    const ordinal = ordMatch ? ordMatch[1] : String(idx + 1);
    const firstAuthor = ev.authors?.[0] ?? ev.title ?? '';
    const surname = extractPrimarySurname(firstAuthor);
    const year =
      extractYearFromString(ev.publishedDate ?? '') ?? extractYearFromString(ev.title ?? '');
    const meta: EvidenceMetaEntry = { id: ev.id.toLowerCase(), ordinal, surname, year };

    const addRef = (refId: string | undefined) => {
      if (!refId) return;
      let list = evidenceByDocId.get(refId);
      if (!list) {
        list = [meta];
        evidenceByDocId.set(refId, list);
      } else {
        list.push(meta);
      }
    };

    addRef(ev.id);
    if (ev.vaultDocId && ev.vaultDocId !== ev.id) {
      addRef(ev.vaultDocId);
    }
  }

  return evidenceByDocId;
}

function buildSourceLookupIndex(
  sourceDefs: ReadonlyArray<TermSourceDefinition>,
  evidenceByDocId: Map<string, EvidenceMetaEntry[]>,
): SourceLookupIndex {
  const byKey = new Map<string, TermSourceDefinition[]>();
  const addKey = (key: string, def: TermSourceDefinition) => {
    const norm = key.trim().toLowerCase();
    if (!norm) return;
    const list = byKey.get(norm) ?? [];
    if (!list.some((existing) => existing.id === def.id)) {
      list.push(def);
    }
    byKey.set(norm, list);
  };

  for (const def of sourceDefs) {
    const docIdLower = def.docId.trim().toLowerCase();
    addKey(docIdLower, def);

    const docOrdMatch = docIdLower.match(/^(?:ev-|doc-)?(\d+)$/);
    if (docOrdMatch) {
      addKey(docOrdMatch[1], def);
      addKey(`ev-${docOrdMatch[1]}`, def);
    }

    // Extract author surname + year from citationLabel (e.g., "Jones et al. (2022)", "[2] Smith (2021)")
    const labelBracket = def.citationLabel.match(/\[(?:ev-)?(\d+)\]/i);
    if (labelBracket) {
      addKey(labelBracket[1], def);
      addKey(`ev-${labelBracket[1]}`, def);
    }

    const labelSurname = extractPrimarySurname(def.citationLabel);
    const labelYear = extractYearFromString(def.citationLabel);
    if (labelSurname && labelYear) {
      addKey(`${labelSurname}|${labelYear}`, def);
    }
    if (labelSurname && labelSurname.length >= 3) {
      addKey(`surname:${labelSurname}`, def);
    }

    // Link via session evidence metadata if present
    const evMatches = evidenceByDocId.get(def.docId) ?? [];
    for (const evMeta of evMatches) {
      addKey(evMeta.id, def);
      if (evMeta.ordinal) {
        addKey(evMeta.ordinal, def);
        addKey(`ev-${evMeta.ordinal}`, def);
      }
      if (evMeta.surname && evMeta.year) {
        addKey(`${evMeta.surname}|${evMeta.year}`, def);
      }
      if (evMeta.surname && evMeta.surname.length >= 3) {
        addKey(`surname:${evMeta.surname}`, def);
      }
    }
  }

  return { byKey };
}

function resolveCitedSourceDefs(
  citation: CitationOccurrence,
  index: SourceLookupIndex,
): TermSourceDefinition[] {
  const matched = new Map<string, TermSourceDefinition>();
  for (const key of citation.lookupKeys) {
    const exact = index.byKey.get(key.toLowerCase());
    if (exact) {
      for (const def of exact) matched.set(def.id, def);
    }
  }

  // Fallback to surname-only match ONLY if no exact surname|year hit matched
  if (matched.size === 0 && citation.kind === 'author_year') {
    for (const key of citation.lookupKeys) {
      if (key.includes('|')) continue;
      const bySurname = index.byKey.get(`surname:${key.toLowerCase()}`);
      if (bySurname && bySurname.length === 1) {
        matched.set(bySurname[0].id, bySurname[0]);
      }
    }
  }

  return Array.from(matched.values());
}

/**
 * Pure deterministic FNV-1a 32-bit hash (browser + Node safe, zero crypto import)
 * used for stable warning IDs and "Ignore for This Sentence" keys.
 */
export function hashStringDeterministic(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function computeTermDriftSentenceKey(
  termId: string,
  docId: string,
  sentenceText: string,
): string {
  const normSentence = sentenceText.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 260);
  return `tdk-${hashStringDeterministic(`${termId}|${docId}|${normSentence}`)}`;
}

export function buildClarifyingPhrase(params: {
  term: string;
  citationLabel: string;
  compatibility: 'narrower' | 'broader' | 'incompatible';
  canonicalMeasure: string;
  sourceMeasure: string;
  sourceDefinition: string;
}): string {
  const { term, citationLabel, compatibility, canonicalMeasure, sourceMeasure, sourceDefinition } =
    params;
  const cleanLabel = citationLabel.replace(/^\[(?:ev-)?\d+\]\s*/i, '').trim() || citationLabel;
  const shortDef = sourceDefinition
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96)
    .replace(/[.;,:\s]+$/, '');

  if (compatibility === 'incompatible') {
    if (sourceMeasure && canonicalMeasure && sourceMeasure.toLowerCase() !== canonicalMeasure.toLowerCase()) {
      return ` (note: ${cleanLabel} operationalizes ${term} via ${sourceMeasure} rather than ${canonicalMeasure})`;
    }
    if (sourceMeasure) {
      return ` (note: ${cleanLabel} measures a distinct ${term} construct via ${sourceMeasure})`;
    }
    if (shortDef) {
      return ` (note: ${cleanLabel} defines ${term} differently as "${shortDef}")`;
    }
    return ` (note: ${cleanLabel} uses a non-equivalent definition of ${term})`;
  }

  if (compatibility === 'narrower') {
    if (sourceMeasure) {
      return ` (operationalized more narrowly in ${cleanLabel} via ${sourceMeasure})`;
    }
    if (shortDef) {
      return ` (defined more narrowly in ${cleanLabel} as "${shortDef}")`;
    }
    return ` (note: ${cleanLabel} uses a narrower scope of ${term})`;
  }

  // broader
  if (sourceMeasure) {
    return ` (captured under a broader ${term} construct in ${cleanLabel} via ${sourceMeasure})`;
  }
  if (shortDef) {
    return ` (defined more broadly in ${cleanLabel} as "${shortDef}")`;
  }
  return ` (note: ${cleanLabel} uses a broader umbrella definition of ${term})`;
}

/**
 * 100% deterministic, zero-LLM draft scanner.
 * For every sentence in `draftMarkdown` that mentions a tracked term (or morphological variant)
 * AND contains a citation (`[n]`, `[ev-n]`, `(Author, Year)`, `Author (Year)`) linked to a source
 * marked `'incompatible'`, `'narrower'`, or `'broader'`, emits a `TermDriftWarning` with exact
 * character offsets `[from, to]` in `draftMarkdown`.
 */
export function scanDraftForTermDrift(
  draftMarkdown: string,
  trackedTerms: ReadonlyArray<TrackedTerm>,
  sourceDefs: ReadonlyArray<TermSourceDefinition>,
  options: ScanDraftForTermDriftOptions = {},
): TermDriftWarning[] {
  if (!draftMarkdown.trim() || trackedTerms.length === 0 || sourceDefs.length === 0) {
    return [];
  }

  const ignoredSet =
    options.ignoredSentenceKeys instanceof Set
      ? options.ignoredSentenceKeys
      : new Set(options.ignoredSentenceKeys ?? []);

  // Group source definitions by termId and filter to drifted ones first
  const driftedDefsByTerm = new Map<string, TermSourceDefinition[]>();
  for (const def of sourceDefs) {
    if (!DRIFT_TRIGGER_COMPATIBILITIES.has(def.compatibility)) continue;
    const list = driftedDefsByTerm.get(def.termId) ?? [];
    list.push(def);
    driftedDefsByTerm.set(def.termId, list);
  }

  if (driftedDefsByTerm.size === 0) return [];

  // Build evidence lookup map ONCE per scan (O(E) instead of O(T * E))
  const evidenceByDocId = buildEvidenceByDocId(options.evidence);

  // Pre-compile term regexes, source lookup indexes, and combined pre-filter once per scan
  const compiledTerms: Array<{
    term: TrackedTerm;
    regex: RegExp;
    lookupIndex: SourceLookupIndex;
  }> = [];

  const allWordBoundedVariants = new Set<string>();
  const allFallbackVariants = new Set<string>();
  const variantToTermIndices = new Map<string, number[]>();

  for (const term of trackedTerms) {
    const driftedDefs = driftedDefsByTerm.get(term.id);
    if (!driftedDefs || driftedDefs.length === 0) continue;
    const variants = buildTermVariants(term.term);
    if (variants.length === 0) continue;
    const escaped = variants.map((v) => escapeRegExp(v).replace(/\\ /g, '[\\s\\-]+'));
    const allWordBounded = variants.every((v) => /^[A-Za-z0-9_]/.test(v) && /[A-Za-z0-9_]$/.test(v));
    const regex = new RegExp(
      allWordBounded ? `\\b(?:${escaped.join('|')})\\b` : `(?<![A-Za-z0-9_])(?:${escaped.join('|')})(?![A-Za-z0-9_])`,
      'gi',
    );
    const termIdx = compiledTerms.length;
    compiledTerms.push({
      term,
      regex,
      lookupIndex: buildSourceLookupIndex(driftedDefs, evidenceByDocId),
    });

    for (let vi = 0; vi < variants.length; vi += 1) {
      const v = variants[vi];
      if (/^[A-Za-z0-9_]/.test(v) && /[A-Za-z0-9_]$/.test(v)) {
        allWordBoundedVariants.add(v);
      } else {
        allFallbackVariants.add(v);
      }
      const normKey = v.replace(/[\s\-]+/g, ' ');
      let list = variantToTermIndices.get(normKey);
      if (!list) {
        list = [termIdx];
        variantToTermIndices.set(normKey, list);
      } else if (!list.includes(termIdx)) {
        list.push(termIdx);
      }
    }
  }

  if (compiledTerms.length === 0) return [];

  // Build single combined pre-filter regex using fast \b word boundaries (V8 Irregexp fast path)
  // for \w-bounded variants, placing punctuation-edged fallback variants first so e.g. "c++" is
  // never shadowed by \bc\b.
  let combinedTermRegex: RegExp | null = null;
  const hasFallbackVariants = allFallbackVariants.size > 0;
  if (compiledTerms.length > 1) {
    const parts: string[] = [];
    if (hasFallbackVariants) {
      const sorted = Array.from(allFallbackVariants).sort((a, b) => b.length - a.length);
      const esc = sorted.map((v) => escapeRegExp(v).replace(/\\ /g, '[\\s\\-]+'));
      parts.push(`(?<![A-Za-z0-9_])(?:${esc.join('|')})(?![A-Za-z0-9_])`);
    }
    if (allWordBoundedVariants.size > 0) {
      const sorted = Array.from(allWordBoundedVariants).sort((a, b) => b.length - a.length);
      const esc = sorted.map((v) => escapeRegExp(v).replace(/\\ /g, '[\\s\\-]+'));
      parts.push(`\\b(?:${esc.join('|')})\\b`);
    }
    combinedTermRegex = new RegExp(parts.join('|'), 'gi');

    // Propagate nested sub-term ownership (e.g. matching "cognitive load" also flags term "load")
    for (const [normKey, ownerList] of variantToTermIndices) {
      if (!normKey.includes(' ')) continue;
      const words = normKey.split(' ');
      for (let start = 0; start < words.length; start += 1) {
        let sub = words[start];
        for (let end = start; end < words.length; end += 1) {
          if (end > start) sub = `${sub} ${words[end]}`;
          if (sub === normKey) continue;
          const subOwners = variantToTermIndices.get(sub);
          if (subOwners) {
            for (const idx of subOwners) {
              if (!ownerList.includes(idx)) ownerList.push(idx);
            }
          }
        }
      }
    }

    // For punctuation-edged fallback variants (e.g. "c++"), propagate any other term whose regex
    // matches inside the fallback variant (e.g. "c" inside "c++") so nothing is shadowed.
    if (hasFallbackVariants) {
      for (const fv of allFallbackVariants) {
        const normFv = fv.replace(/[\s\-]+/g, ' ');
        const ownerList = variantToTermIndices.get(normFv);
        if (!ownerList) continue;
        for (let tIdx = 0; tIdx < compiledTerms.length; tIdx += 1) {
          if (ownerList.includes(tIdx)) continue;
          const re = compiledTerms[tIdx].regex;
          re.lastIndex = 0;
          if (re.test(fv)) {
            ownerList.push(tIdx);
          }
        }
      }
    }
  }

  const sentences = segmentMarkdownSentences(draftMarkdown);
  const warnings: TermDriftWarning[] = [];
  const emittedKeys = new Set<string>();
  const candidateFlag = new Uint8Array(compiledTerms.length);
  const candidateList: number[] = [];

  for (const sentence of sentences) {
    // Fast native-indexOf guard: skip sentences with neither '[' nor '(' before any regex
    const sentText = sentence.text;
    if (sentText.indexOf('[') === -1 && sentText.indexOf('(') === -1) continue;

    // Run 1 combined pre-filter regex to identify only the tracked terms present in this sentence
    candidateList.length = 0;
    if (combinedTermRegex !== null) {
      combinedTermRegex.lastIndex = 0;
      let preMatch: RegExpExecArray | null;
      while ((preMatch = combinedTermRegex.exec(sentText)) !== null) {
        const matchedStr = preMatch[0];
        const normHit = matchedStr.toLowerCase().replace(/[\s\-]+/g, ' ');
        const owners = variantToTermIndices.get(normHit);
        if (owners !== undefined) {
          for (let oi = 0; oi < owners.length; oi += 1) {
            const tIdx = owners[oi];
            if (candidateFlag[tIdx] === 0) {
              candidateFlag[tIdx] = 1;
              candidateList.push(tIdx);
            }
          }
        }
        // Rewind to the next word after the first separator so partially overlapping multi-word
        // terms (e.g. "cognitive load" + "load balancing") are never skipped; when fallback
        // punctuation-edged variants exist, step by 1 char to preserve 100% overlap recall.
        if (hasFallbackVariants) {
          combinedTermRegex.lastIndex = preMatch.index + 1;
        } else {
          const sepIdx = matchedStr.search(/[\s-]/);
          if (sepIdx >= 0) {
            combinedTermRegex.lastIndex = preMatch.index + sepIdx + 1;
          }
        }
      }
      if (candidateList.length === 0) continue;
      if (candidateList.length > 1) candidateList.sort((a, b) => a - b);
      for (let ci = 0; ci < candidateList.length; ci += 1) {
        candidateFlag[candidateList[ci]] = 0;
      }
    } else {
      candidateList.push(0);
    }

    const citations = extractCitationTokensFromSentence(sentText);
    if (citations.length === 0) continue;

    for (let ci = 0; ci < candidateList.length; ci += 1) {
      const entry = compiledTerms[candidateList[ci]];
      entry.regex.lastIndex = 0;
      const termMatches: Array<{ text: string; from: number; to: number }> = [];
      let tm: RegExpExecArray | null;
      while ((tm = entry.regex.exec(sentText)) !== null) {
        termMatches.push({
          text: tm[0],
          from: sentence.start + tm.index,
          to: sentence.start + tm.index + tm[0].length,
        });
      }
      if (termMatches.length === 0) continue;

      for (const citation of citations) {
        const matchedDefs = resolveCitedSourceDefs(citation, entry.lookupIndex);
        if (matchedDefs.length === 0) continue;

        const citationAbsFrom = sentence.start + citation.from;
        const citationAbsTo = sentence.start + citation.to;

        // Pair with the nearest term mention in the same sentence
        let nearestTerm = termMatches[0];
        let bestDistance = Math.abs(nearestTerm.from - citationAbsFrom);
        for (let i = 1; i < termMatches.length; i += 1) {
          const dist = Math.abs(termMatches[i].from - citationAbsFrom);
          if (dist < bestDistance) {
            bestDistance = dist;
            nearestTerm = termMatches[i];
          }
        }

        for (const def of matchedDefs) {
          if (
            def.compatibility !== 'incompatible' &&
            def.compatibility !== 'narrower' &&
            def.compatibility !== 'broader'
          ) {
            continue;
          }

          const sentenceKey = computeTermDriftSentenceKey(entry.term.id, def.docId, sentence.text);
          if (ignoredSet.has(sentenceKey)) continue;

          const dedupKey = `${entry.term.id}|${def.docId}|${sentence.start}|${citationAbsFrom}`;
          if (emittedKeys.has(dedupKey)) continue;
          emittedKeys.add(dedupKey);

          const spanFrom = Math.min(nearestTerm.from, citationAbsFrom);
          const spanTo = Math.max(nearestTerm.to, citationAbsTo);

          const warningId = `tdw-${hashStringDeterministic(
            `${entry.term.id}|${def.id}|${spanFrom}|${spanTo}`,
          )}`;

          warnings.push({
            id: warningId,
            termId: entry.term.id,
            term: entry.term.term,
            matchedTermText: nearestTerm.text,
            sourceDefId: def.id,
            docId: def.docId,
            citationLabel: def.citationLabel,
            citationToken: citation.rawToken,
            compatibility: def.compatibility,
            from: spanFrom,
            to: spanTo,
            termFrom: nearestTerm.from,
            termTo: nearestTerm.to,
            citationFrom: citationAbsFrom,
            citationTo: citationAbsTo,
            sentenceText: sentence.text.slice(0, 1200),
            canonicalDefinition: entry.term.canonicalDefinition,
            canonicalMeasure: entry.term.canonicalMeasure,
            sourceDefinition: def.definitionText,
            sourceMeasure: def.measurementInstrument,
            sourceQuote: def.quote,
            sourcePage: def.page,
            suggestedClarifyingPhrase: buildClarifyingPhrase({
              term: entry.term.term,
              citationLabel: def.citationLabel,
              compatibility: def.compatibility,
              canonicalMeasure: entry.term.canonicalMeasure,
              sourceMeasure: def.measurementInstrument,
              sourceDefinition: def.definitionText,
            }),
            sentenceKey,
          });
        }
      }
    }
  }

  return warnings.sort((a, b) => a.from - b.from || a.to - b.to);
}

const STOPWORDS = new Set([
  'about', 'above', 'across', 'after', 'against', 'along', 'among', 'analysis', 'another',
  'approach', 'article', 'authors', 'based', 'because', 'before', 'between', 'chapter',
  'cohort', 'compared', 'control', 'current', 'data', 'different', 'discussion', 'during',
  'effect', 'effects', 'evidence', 'example', 'finding', 'findings', 'first', 'follow',
  'further', 'group', 'groups', 'however', 'impact', 'important', 'including', 'increase',
  'increased', 'index', 'intervention', 'introduction', 'journal', 'level', 'levels',
  'literature', 'measure', 'measured', 'measurement', 'method', 'methods', 'model',
  'models', 'months', 'multiple', 'number', 'observed', 'other', 'outcome', 'outcomes',
  'overall', 'paper', 'papers', 'participants', 'patients', 'period', 'population',
  'positive', 'previous', 'primary', 'prior', 'process', 'quality', 'question', 'range',
  'recent', 'related', 'report', 'reported', 'research', 'result', 'results', 'review',
  'sample', 'scale', 'score', 'scores', 'second', 'section', 'several', 'should',
  'showed', 'significant', 'similar', 'since', 'source', 'sources', 'specific', 'studies',
  'study', 'subject', 'subjects', 'summary', 'support', 'system', 'table', 'their',
  'there', 'these', 'those', 'through', 'total', 'treatment', 'trial', 'trials', 'under',
  'using', 'value', 'values', 'versus', 'where', 'which', 'while', 'within', 'without',
  'would', 'years',
]);

/**
 * Deterministically proposes top recurring candidate scholarly constructs from a manuscript
 * so users see helpful one-click construct suggestions in the empty state.
 */
export function suggestConstructTermsFromMarkdown(
  markdown: string,
  existingTerms: ReadonlyArray<string> = [],
  limit = 6,
): string[] {
  if (!markdown.trim()) return [];
  const existingSet = new Set(existingTerms.map((t) => t.trim().toLowerCase()));
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[[^\]]+\]\([^)]+\)/g, ' ')
    .replace(/\[(?:ev-)?\d+(?:[,\s–-]+\d+)*\]/gi, ' ');

  const freq = new Map<string, number>();
  const words = stripped.match(/\b[A-Za-z][A-Za-z-]{4,28}\b/g) ?? [];
  for (const w of words) {
    const lower = w.toLowerCase();
    if (STOPWORDS.has(lower) || existingSet.has(lower)) continue;
    if (/^\d/.test(lower) || lower.endsWith('-') || lower.startsWith('-')) continue;
    freq.set(lower, (freq.get(lower) ?? 0) + 1);
  }

  return Array.from(freq.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word);
}
