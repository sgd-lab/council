import type { MyersDiffSegment, QuoteKind } from '../council/quoteGuardTypes';

// ── Deterministic Tokenization & 32-bit 5-Gram Winnowing ─────────────────────

export interface TextToken {
  /** Normalized lowercase token (ASCII-folded punctuation/smart quotes stripped). */
  token: string;
  /** Original raw substring from the input string. */
  raw: string;
  /** Inclusive start UTF-16 code unit offset in input text. */
  start: number;
  /** Exclusive end UTF-16 code unit offset in input text. */
  end: number;
}

export interface WinnowedShingle {
  /** Signed 32-bit integer hash (compact SQLite INTEGER storage). */
  fingerprint: number;
  /** Starting token index of the 5-gram in the chunk token sequence. */
  tokenOffset: number;
}

export const SHINGLE_K = 5;
export const WINNOW_WINDOW = 4;

const WORD_TOKEN_RE = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*(?:\.[\p{N}]+|%?)?/gu;

/**
 * Normalizes a single matched token for deterministic shingle matching.
 * Preserves decimals and percentages (`18.4%`) so numeric quote alterations are caught.
 */
export function normalizeToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[–—]/g, '-');
}

/**
 * Tokenizes text into normalized word/number tokens with exact UTF-16 character offsets.
 */
export function tokenizeWithOffsets(text: string): TextToken[] {
  if (!text) return [];
  const tokens: TextToken[] = [];
  WORD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_TOKEN_RE.exec(text)) !== null) {
    const raw = match[0];
    const token = normalizeToken(raw);
    if (!token) continue;
    tokens.push({
      token,
      raw,
      start: match.index,
      end: match.index + raw.length,
    });
  }
  return tokens;
}

/**
 * Deterministic 32-bit FNV-1a hash over a single token string.
 */
export function fnv1a32String(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Fast allocation-free 32-bit rolling / FNV-1a hash of a 5-gram (or k-gram) given pre-hashed token hashes.
 * Returns a signed 32-bit integer (`| 0`) for compact SQLite storage (<= 4 bytes).
 */
export function hashKgramFromTokenHashes(
  tokenHashes: Uint32Array,
  startIdx: number,
  k = SHINGLE_K,
): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < k; i += 1) {
    const th = tokenHashes[startIdx + i];
    h ^= th & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (th >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (th >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (th >>> 24) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= 0x1f; // token separator byte
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

/**
 * Computes all k-gram hashes as a compact Int32Array (zero intermediate string allocations).
 */
export function computeKgramHashes(tokens: ReadonlyArray<TextToken>, k = SHINGLE_K): Int32Array {
  if (tokens.length < k) return new Int32Array(0);
  const tokenHashes = new Uint32Array(tokens.length);
  for (let i = 0; i < tokens.length; i += 1) {
    tokenHashes[i] = fnv1a32String(tokens[i].token);
  }
  const count = tokens.length - k + 1;
  const out = new Int32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = hashKgramFromTokenHashes(tokenHashes, i, k);
  }
  return out;
}

/**
 * Schleimer–Wilkerson–Aiken Winnowing over 5-gram hashes (default k=5, w=4).
 *
 * Guarantees:
 * - Every matching substring of length >= k + w - 1 (8 words) shares at least one winnowed fingerprint.
 * - Selects ~2/(w+1) = 40% of hashes as compact 32-bit integers — combined with token-to-byte ratio (~6 chars/word),
 *   total fingerprint payload is ~0.27 bytes/char (~2.7% of raw UTF-8 text, well under 3%).
 * - For short passages with fewer than `w` k-grams (5–7 words), emits the single minimum k-gram hash so
 *   short direct quotes are still indexed and discoverable.
 */
export function winnow5Grams(
  tokens: ReadonlyArray<TextToken>,
  windowSize = WINNOW_WINDOW,
  k = SHINGLE_K,
): WinnowedShingle[] {
  const hashes = computeKgramHashes(tokens, k);
  const n = hashes.length;
  if (n === 0) return [];

  const w = Math.max(1, windowSize);
  const selected: WinnowedShingle[] = [];

  if (n <= w) {
    let minIdx = 0;
    let minVal = hashes[0] >>> 0;
    for (let i = 1; i < n; i += 1) {
      const v = hashes[i] >>> 0;
      if (v <= minVal) {
        minVal = v;
        minIdx = i;
      }
    }
    selected.push({ fingerprint: hashes[minIdx], tokenOffset: minIdx });
    return selected;
  }

  let prevMinIdx = -1;
  for (let winStart = 0; winStart <= n - w; winStart += 1) {
    const winEnd = winStart + w - 1;

    // Fast path: if previous minimum is still inside the window, only compare against newest element
    if (prevMinIdx >= winStart) {
      const newest = hashes[winEnd] >>> 0;
      const prevVal = hashes[prevMinIdx] >>> 0;
      if (newest <= prevVal) {
        prevMinIdx = winEnd;
        selected.push({ fingerprint: hashes[prevMinIdx], tokenOffset: prevMinIdx });
      }
      continue;
    }

    // Re-scan current window, breaking ties right-most (standard Winnowing rule)
    let minIdx = winStart;
    let minVal = hashes[winStart] >>> 0;
    for (let i = winStart + 1; i <= winEnd; i += 1) {
      const v = hashes[i] >>> 0;
      if (v <= minVal) {
        minVal = v;
        minIdx = i;
      }
    }
    prevMinIdx = minIdx;
    selected.push({ fingerprint: hashes[minIdx], tokenOffset: minIdx });
  }

  return selected;
}

// ── Quoted Span Extraction ───────────────────────────────────────────────────

export interface ExtractedQuoteSpan {
  /** Inclusive start offset in draftText (including opening quote or `>`). */
  from: number;
  /** Exclusive end offset in draftText (including closing quote or end of blockquote). */
  to: number;
  /** Inclusive start offset of the inner quote text. */
  innerFrom: number;
  /** Exclusive end offset of the inner quote text. */
  innerTo: number;
  quoteKind: QuoteKind;
  innerText: string;
}

/**
 * Masks fenced code blocks (``` ... ```) and inline code (`...`) with spaces while preserving
 * exact UTF-16 string length and character offsets.
 */
export function maskCodeRegionsPreservingOffsets(text: string): string {
  if (!text) return '';
  let masked = text.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length));
  masked = masked.replace(/`[^`\n]+`/g, (m) => ' '.repeat(m.length));
  return masked;
}

/**
 * Extracts inline double quotes (`"..."`), smart quotes (`“...”`), and Markdown blockquotes (`> ...`)
 * from a draft while preserving exact `[from, to]` character offsets.
 */
export function extractQuotedSpans(draftText: string, minWordCount = 5): ExtractedQuoteSpan[] {
  if (!draftText) return [];
  const safeText = maskCodeRegionsPreservingOffsets(draftText);
  const spans: ExtractedQuoteSpan[] = [];
  const occupied: Array<[number, number]> = [];

  const overlapsOccupied = (from: number, to: number): boolean =>
    occupied.some(([a, b]) => from < b && to > a);

  // 1. Markdown blockquotes (one or more contiguous `> ...` lines)
  const lines = safeText.split('\n');
  let cursor = 0;
  let bqStart = -1;
  let bqEnd = -1;
  const bqInnerParts: string[] = [];
  let bqInnerStart = -1;
  let bqInnerEnd = -1;

  const flushBlockquote = () => {
    if (bqStart >= 0 && bqInnerParts.length > 0) {
      const innerText = bqInnerParts.join(' ').replace(/\s+/g, ' ').trim();
      if (tokenizeWithOffsets(innerText).length >= minWordCount) {
        spans.push({
          from: bqStart,
          to: bqEnd,
          innerFrom: bqInnerStart >= 0 ? bqInnerStart : bqStart,
          innerTo: bqInnerEnd >= 0 ? bqInnerEnd : bqEnd,
          quoteKind: 'blockquote',
          innerText,
        });
        occupied.push([bqStart, bqEnd]);
      }
    }
    bqStart = -1;
    bqEnd = -1;
    bqInnerStart = -1;
    bqInnerEnd = -1;
    bqInnerParts.length = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineStart = cursor;
    const lineEnd = cursor + line.length;
    const bqMatch = line.match(/^(\s*>\s?)(.*)$/);
    if (bqMatch) {
      const prefixLen = bqMatch[1].length;
      const body = bqMatch[2];
      if (bqStart < 0) {
        bqStart = lineStart;
        bqInnerStart = lineStart + prefixLen;
      }
      bqEnd = lineEnd;
      bqInnerEnd = lineEnd;
      if (body.trim().length > 0) {
        bqInnerParts.push(body.trim());
      }
    } else {
      flushBlockquote();
    }
    cursor = lineEnd + 1; // +1 for '\n'
  }
  flushBlockquote();

  // 2. Smart double quotes “...”
  const smartQuoteRe = /“([^“”\n]{12,1800})”/g;
  let sm: RegExpExecArray | null;
  while ((sm = smartQuoteRe.exec(safeText)) !== null) {
    const from = sm.index;
    const to = sm.index + sm[0].length;
    if (overlapsOccupied(from, to)) continue;
    const innerText = sm[1].trim();
    if (tokenizeWithOffsets(innerText).length < minWordCount) continue;
    spans.push({
      from,
      to,
      innerFrom: from + 1,
      innerTo: to - 1,
      quoteKind: 'inline_smart',
      innerText,
    });
    occupied.push([from, to]);
  }

  // 3. Straight double quotes "..."
  const straightQuoteRe = /"([^"\n]{12,1800})"/g;
  let dm: RegExpExecArray | null;
  while ((dm = straightQuoteRe.exec(safeText)) !== null) {
    const from = dm.index;
    const to = dm.index + dm[0].length;
    if (overlapsOccupied(from, to)) continue;
    const innerText = dm[1].trim();
    if (tokenizeWithOffsets(innerText).length < minWordCount) continue;
    spans.push({
      from,
      to,
      innerFrom: from + 1,
      innerTo: to - 1,
      quoteKind: 'inline_double',
      innerText,
    });
    occupied.push([from, to]);
  }

  spans.sort((a, b) => a.from - b.from);
  return spans;
}

// ── Scholarly Editorial Bracket Handling ([...], […], [sic], [clarification]) ─

const VALID_ELLIPSIS_BRACKET_RE = /\[\s*(?:\.\s*\.\s*\.|…)\s*\]/g;
const VALID_SIC_BRACKET_RE = /\[\s*sic\.?\s*\]/gi;
/** Short editorial insertion / capitalization clarification bracket, e.g. `[the authors]` or `[T]`. */
const VALID_EDITORIAL_INSERT_RE = /\[[^\][\n]{1,42}\]/g;

export interface ParsedQuoteWithBrackets {
  /** Quote text split into verbatim segments around valid `[...]` ellipses. */
  ellipsisSegments: string[];
  /** True if the quote contains one or more valid `[...]` / `[…]` ellipses. */
  hasEllipsis: boolean;
  /** True if the quote contains `[sic]` or short editorial `[clarification]` brackets. */
  hasEditorialBracket: boolean;
  /** Quote text with `[sic]` and short editorial brackets removed (and ellipses collapsed to space) for search. */
  cleanedForSearch: string;
}

/**
 * Strips valid scholarly `[...]`, `[…]`, `[sic]`, and short `[clarification]` editorial brackets
 * so valid omissions/clarifications are NOT falsely flagged as altered quotes.
 */
export function parseQuoteEditorialBrackets(draftQuote: string): ParsedQuoteWithBrackets {
  const hasEllipsis = VALID_ELLIPSIS_BRACKET_RE.test(draftQuote);
  VALID_ELLIPSIS_BRACKET_RE.lastIndex = 0;

  const hasSic = VALID_SIC_BRACKET_RE.test(draftQuote);
  VALID_SIC_BRACKET_RE.lastIndex = 0;

  // Replace valid ellipses with a unique sentinel first
  const ELLIPSIS_SENTINEL = '\u0000ELLIPSIS\u0000';
  let working = draftQuote.replace(VALID_ELLIPSIS_BRACKET_RE, ELLIPSIS_SENTINEL);
  working = working.replace(VALID_SIC_BRACKET_RE, '');

  // Detect any remaining short editorial brackets `[clarification]` (excluding citation tokens like `[1]`/`[ev-2]`)
  let hasEditorialBracket = hasSic;
  working = working.replace(VALID_EDITORIAL_INSERT_RE, (match) => {
    const inner = match.slice(1, -1).trim();
    if (/^(?:ev-)?\d+(?:\s*[-,]\s*\d+)*$/i.test(inner)) {
      return match;
    }
    // Single-letter case-adjustment bracket like `[T]he` -> keep the letter `T` seamlessly!
    if (/^[A-Za-z]$/.test(inner)) {
      hasEditorialBracket = true;
      return inner;
    }
    hasEditorialBracket = true;
    return ' ';
  });

  const ellipsisSegments = working
    .split(ELLIPSIS_SENTINEL)
    .map((seg) => seg.replace(/\s+/g, ' ').trim())
    .filter((seg) => seg.length > 0);

  const cleanedForSearch = ellipsisSegments.join(' ').replace(/\s+/g, ' ').trim();

  return {
    ellipsisSegments,
    hasEllipsis,
    hasEditorialBracket,
    cleanedForSearch,
  };
}

/**
 * Normalizes benign typographic differences (whitespace runs, smart quotes/apostrophes,
 * soft hyphens, en/em dash spacing) without ignoring substantive wording, negation, or numbers.
 */
export function normalizeTypographicEquivalents(text: string): string {
  return text
    .replace(/\u00ad/g, '') // soft hyphen
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Myers Character-Level Diff (O(ND) with Linear Fallback Guard) ────────────

const MAX_MYERS_CHARS = 1_600;
const MAX_MYERS_EDIT_DISTANCE = 320;

function mergeAdjacentSegments(segments: MyersDiffSegment[]): MyersDiffSegment[] {
  const merged: MyersDiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.op === seg.op) {
      prev.text += seg.text;
    } else {
      merged.push({ op: seg.op, text: seg.text });
    }
  }
  return merged;
}

/**
 * Core O(ND) Myers shortest edit script over character strings (source -> draft).
 * - `'equal'`: identical in source & draft
 * - `'delete'`: present in source verbatim, omitted in draft quote
 * - `'insert'`: added in draft quote, absent from source verbatim
 */
export function computeMyersCharDiffSegments(source: string, draft: string): MyersDiffSegment[] {
  if (source === draft) {
    return source ? [{ op: 'equal', text: source }] : [];
  }
  if (!source) return [{ op: 'insert', text: draft }];
  if (!draft) return [{ op: 'delete', text: source }];

  // Strip common prefix and suffix first so Myers runs only on the differing core
  let prefixLen = 0;
  const minLen = Math.min(source.length, draft.length);
  while (prefixLen < minLen && source.charCodeAt(prefixLen) === draft.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    source.charCodeAt(source.length - 1 - suffixLen) ===
      draft.charCodeAt(draft.length - 1 - suffixLen)
  ) {
    suffixLen += 1;
  }

  const prefix = prefixLen > 0 ? source.slice(0, prefixLen) : '';
  const suffix = suffixLen > 0 ? source.slice(source.length - suffixLen) : '';
  const a = source.slice(prefixLen, source.length - suffixLen);
  const b = draft.slice(prefixLen, draft.length - suffixLen);

  const rawSegments: MyersDiffSegment[] = [];
  if (prefix) rawSegments.push({ op: 'equal', text: prefix });

  if (a.length === 0) {
    if (b.length > 0) rawSegments.push({ op: 'insert', text: b });
  } else if (b.length === 0) {
    rawSegments.push({ op: 'delete', text: a });
  } else if (a.length + b.length > MAX_MYERS_CHARS) {
    // Bounded fallback for very long quotes: token-level Myers diff to stay well under memory budget
    rawSegments.push(...computeWordLevelMyersFallback(a, b));
  } else {
    const core = myersCoreChars(a, b);
    rawSegments.push(...core);
  }

  if (suffix) rawSegments.push({ op: 'equal', text: suffix });
  return coalesceIntraWordDiffIslands(mergeAdjacentSegments(rawSegments));
}

/**
 * Coalesces tiny 1-2 letter equal fragments trapped between delete/insert edits inside a single
 * edited alphabetic word (e.g. "rapid" -> "gradual") into clean delete+insert spans so diffs read
 * naturally to scholars, while preserving character-level precision on digits/punctuation.
 */
function coalesceIntraWordDiffIslands(segments: MyersDiffSegment[]): MyersDiffSegment[] {
  if (segments.length < 3) return segments;
  const out: MyersDiffSegment[] = [];

  let i = 0;
  while (i < segments.length) {
    // Detect a contiguous run of non-equal edits bridged only by tiny 1-2 letter alphabetic equal islands
    if (segments[i].op !== 'equal') {
      let j = i;
      let hasDelete = false;
      let hasInsert = false;
      let delBuf = '';
      let insBuf = '';
      let sawAlphaIsland = false;

      while (j < segments.length) {
        const cur = segments[j];
        if (cur.op === 'delete') {
          hasDelete = true;
          delBuf += cur.text;
          j += 1;
        } else if (cur.op === 'insert') {
          hasInsert = true;
          insBuf += cur.text;
          j += 1;
        } else if (
          cur.op === 'equal' &&
          cur.text.length <= 2 &&
          /^[A-Za-z0-9.]+$/.test(cur.text) &&
          j + 1 < segments.length &&
          segments[j + 1].op !== 'equal'
        ) {
          sawAlphaIsland = true;
          delBuf += cur.text;
          insBuf += cur.text;
          j += 1;
        } else {
          break;
        }
      }

      if (sawAlphaIsland && hasDelete && hasInsert && !/\s/.test(delBuf) && !/\s/.test(insBuf)) {
        out.push({ op: 'delete', text: delBuf });
        out.push({ op: 'insert', text: insBuf });
        i = j;
        continue;
      }
    }
    out.push(segments[i]);
    i += 1;
  }

  return mergeAdjacentSegments(out);
}

function myersCoreChars(a: string, b: string): MyersDiffSegment[] {
  const n = a.length;
  const m = b.length;
  const maxD = Math.min(n + m, MAX_MYERS_EDIT_DISTANCE);
  const offset = maxD;
  const vSize = 2 * maxD + 1;
  const v = new Int32Array(vSize);
  // Store compact active [-d..d] slices (2*d + 1 ints) instead of copying full 2*maxD + 1 every iteration
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      const kIdx = k + offset;
      let x: number;
      if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
        x = v[kIdx + 1];
      } else {
        x = v[kIdx - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a.charCodeAt(x) === b.charCodeAt(y)) {
        x += 1;
        y += 1;
      }
      v[kIdx] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
    trace.push(v.slice(offset - d, offset + d + 1));
  }

  if (foundD < 0) {
    return computeWordLevelMyersFallback(a, b);
  }

  // Backtrack shortest edit path, slicing contiguous equal snakes in bulk
  const reversed: MyersDiffSegment[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prevD = d - 1;
    const prevV = trace[prevD];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prevV[k - 1 + prevD] < prevV[k + 1 + prevD])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[prevK + prevD];
    const prevY = prevX - prevK;

    if (x > prevX && y > prevY) {
      const snakeLen = Math.min(x - prevX, y - prevY);
      reversed.push({ op: 'equal', text: a.slice(x - snakeLen, x) });
      x -= snakeLen;
      y -= snakeLen;
    }

    if (x === prevX) {
      reversed.push({ op: 'insert', text: b[y - 1] });
      y -= 1;
    } else {
      reversed.push({ op: 'delete', text: a[x - 1] });
      x -= 1;
    }
  }

  if (x > 0 && y > 0) {
    const headLen = Math.min(x, y);
    reversed.push({ op: 'equal', text: a.slice(x - headLen, x) });
    x -= headLen;
    y -= headLen;
  }
  if (x > 0) {
    reversed.push({ op: 'delete', text: a.slice(0, x) });
  }
  if (y > 0) {
    reversed.push({ op: 'insert', text: b.slice(0, y) });
  }

  reversed.reverse();
  return mergeAdjacentSegments(reversed);
}

function computeWordLevelMyersFallback(a: string, b: string): MyersDiffSegment[] {
  const aParts = a.split(/(\s+)/);
  const bParts = b.split(/(\s+)/);
  const n = aParts.length;
  const m = bParts.length;
  const maxD = Math.min(n + m, 240);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  // Store compact active [-d..d] slices (2*d + 1 ints)
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      const kIdx = k + offset;
      let x =
        k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])
          ? v[kIdx + 1]
          : v[kIdx - 1] + 1;
      let y = x - k;
      while (x < n && y < m && aParts[x] === bParts[y]) {
        x += 1;
        y += 1;
      }
      v[kIdx] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
    trace.push(v.slice(offset - d, offset + d + 1));
  }

  if (foundD < 0) {
    return [
      { op: 'delete', text: a },
      { op: 'insert', text: b },
    ];
  }

  const rev: MyersDiffSegment[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d -= 1) {
    const prevD = d - 1;
    const prevV = trace[prevD];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prevV[k - 1 + prevD] < prevV[k + 1 + prevD]) ? k + 1 : k - 1;
    const prevX = prevV[prevK + prevD];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      rev.push({ op: 'equal', text: aParts[x - 1] });
      x -= 1;
      y -= 1;
    }
    if (x === prevX) {
      rev.push({ op: 'insert', text: bParts[y - 1] });
      y -= 1;
    } else {
      rev.push({ op: 'delete', text: aParts[x - 1] });
      x -= 1;
    }
  }
  while (x > 0 && y > 0) {
    rev.push({ op: 'equal', text: aParts[x - 1] });
    x -= 1;
    y -= 1;
  }
  while (x > 0) {
    rev.push({ op: 'delete', text: aParts[x - 1] });
    x -= 1;
  }
  while (y > 0) {
    rev.push({ op: 'insert', text: bParts[y - 1] });
    y -= 1;
  }
  rev.reverse();
  return mergeAdjacentSegments(rev);
}

export interface QuoteDiffEvaluation {
  segments: MyersDiffSegment[];
  editDistance: number;
  similarity: number;
  hasSubstantiveChange: boolean;
  changeSummary: string;
}

/**
 * Evaluates a direct draft quote against its matched source verbatim passage,
 * ignoring valid scholarly `[...]` ellipses, `[sic]`, and short `[clarification]` brackets.
 */
export function evaluateQuoteAgainstSource(
  sourceVerbatim: string,
  draftQuote: string,
): QuoteDiffEvaluation {
  const normSource = normalizeTypographicEquivalents(sourceVerbatim);
  const normDraft = normalizeTypographicEquivalents(draftQuote);

  // Fast exact match
  if (normSource === normDraft) {
    return {
      segments: [{ op: 'equal', text: normSource }],
      editDistance: 0,
      similarity: 1,
      hasSubstantiveChange: false,
      changeSummary: 'Exact match',
    };
  }

  // Check if all differences are strictly valid scholarly editorial brackets (`[...]`, `[…]`, `[sic]`, `[T]`, `[clarification]`)
  const parsed = parseQuoteEditorialBrackets(normDraft);
  if (parsed.hasEllipsis && parsed.ellipsisSegments.length >= 2) {
    // Verify each segment around `[...]` appears verbatim in order inside `normSource`
    const lowerSource = normSource.toLowerCase();
    let cursor = 0;
    let allSegmentsExactInOrder = true;

    for (const seg of parsed.ellipsisSegments) {
      const cleanSeg = normalizeTypographicEquivalents(seg).replace(/^[,;:\s]+|[,;:\s]+$/g, '');
      if (!cleanSeg) continue;
      const idx = lowerSource.indexOf(cleanSeg.toLowerCase(), cursor);
      if (idx < 0) {
        allSegmentsExactInOrder = false;
        break;
      }
      cursor = idx + cleanSeg.length;
    }

    if (allSegmentsExactInOrder) {
      return {
        segments: [{ op: 'equal', text: normDraft }],
        editDistance: 0,
        similarity: 1,
        hasSubstantiveChange: false,
        changeSummary: 'Exact match with valid editorial ellipsis',
      };
    }
  } else if (parsed.hasEditorialBracket && !parsed.hasEllipsis) {
    const cleanedDraft = normalizeTypographicEquivalents(parsed.cleanedForSearch);
    if (cleanedDraft.toLowerCase() === normSource.toLowerCase()) {
      return {
        segments: [{ op: 'equal', text: normDraft }],
        editDistance: 0,
        similarity: 1,
        hasSubstantiveChange: false,
        changeSummary: 'Exact match with valid editorial bracket',
      };
    }
  }

  // Ignore trivial case difference on the very first character (standard quote integration)
  const sourceTail = normSource.slice(1);
  const draftTail = normDraft.slice(1);
  if (
    normSource.length > 1 &&
    normDraft.length > 1 &&
    normSource[0].toLowerCase() === normDraft[0].toLowerCase() &&
    sourceTail === draftTail
  ) {
    return {
      segments: [{ op: 'equal', text: normSource }],
      editDistance: 0,
      similarity: 1,
      hasSubstantiveChange: false,
      changeSummary: 'Exact match (initial capitalization adjusted)',
    };
  }

  // Run full character-level Myers diff
  const segments = computeMyersCharDiffSegments(normSource, normDraft);

  let editDistance = 0;
  let equalChars = 0;
  const deletedSnippets: string[] = [];
  const insertedSnippets: string[] = [];

  for (const seg of segments) {
    if (seg.op === 'equal') {
      equalChars += seg.text.length;
    } else if (seg.op === 'delete') {
      editDistance += seg.text.length;
      const trimmed = seg.text.trim();
      if (trimmed) deletedSnippets.push(trimmed);
    } else {
      editDistance += seg.text.length;
      const trimmed = seg.text.trim();
      if (trimmed) insertedSnippets.push(trimmed);
    }
  }

  const denom = Math.max(1, normSource.length, normDraft.length);
  const similarity = Math.max(0, Math.min(1, equalChars / denom));

  // Ignore purely whitespace/trailing-period-only punctuation differences if no alphanumeric/meaningful punctuation changed
  const nonWsDiffText = segments
    .filter((s) => s.op !== 'equal')
    .map((s) => s.text)
    .join('')
    .replace(/\s+/g, '');

  const isOnlyTrailingPeriod =
    segments.length <= 2 &&
    /^[.,;]$/.test(nonWsDiffText) &&
    segments[segments.length - 1]?.op !== 'equal';

  const hasSubstantiveChange = nonWsDiffText.length > 0 && !isOnlyTrailingPeriod;

  const editSummaries: string[] = [];
  let segIdx = 0;
  while (segIdx < segments.length) {
    const cur = segments[segIdx];
    if (cur.op === 'equal') {
      segIdx += 1;
      continue;
    }
    const next = segments[segIdx + 1];
    if (cur.op === 'delete' && next && next.op === 'insert') {
      const dText = cur.text.trim().slice(0, 24);
      const iText = next.text.trim().slice(0, 24);
      if (dText && iText) {
        editSummaries.push(`Changed "${dText}" → "${iText}"`);
      } else if (dText) {
        editSummaries.push(`Omitted "${dText}"`);
      } else if (iText) {
        editSummaries.push(`Inserted "${iText}"`);
      }
      segIdx += 2;
      continue;
    }
    if (cur.op === 'delete') {
      const dText = cur.text.trim().slice(0, 28);
      if (dText) editSummaries.push(`Omitted "${dText}"`);
    } else if (cur.op === 'insert') {
      const iText = cur.text.trim().slice(0, 28);
      if (iText) editSummaries.push(`Inserted "${iText}"`);
    }
    segIdx += 1;
  }

  let changeSummary = 'Punctuation or wording alteration';
  if (editSummaries.length === 1) {
    changeSummary = editSummaries[0];
  } else if (editSummaries.length === 2) {
    changeSummary = `${editSummaries[0]}; ${editSummaries[1].toLowerCase()}`;
  } else if (editSummaries.length > 2) {
    changeSummary = `${editSummaries[0]}; ${editSummaries[1].toLowerCase()} (+${editSummaries.length - 2} more)`;
  }

  return {
    segments,
    editDistance,
    similarity,
    hasSubstantiveChange,
    changeSummary,
  };
}
