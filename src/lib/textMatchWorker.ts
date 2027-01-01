/**
 * Reusable browser Web Worker wrapper with graceful main-thread fallback for
 * Node/SSR/test environments, plus pure text-matching algorithms (line diff,
 * n-gram shingling/hashing/Jaccard overlap, bounded regex scanning) so heavy
 * operations in Parts 5, 10, and 11 never block 60fps typing in TipTap.
 */

export interface TextDiffLine {
  type: 'equal' | 'add' | 'remove';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface TextDiffResult {
  lines: TextDiffLine[];
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  truncated: boolean;
}

export interface NgramHashResult {
  n: number;
  tokenCount: number;
  uniqueHashes: string[];
  totalShingles: number;
}

export interface NgramOverlapResult {
  n: number;
  jaccardSimilarity: number;
  containmentAInB: number;
  containmentBInA: number;
  sharedHashCount: number;
  totalUniqueA: number;
  totalUniqueB: number;
}

export interface RegexScanMatch {
  match: string;
  index: number;
  length: number;
  line: number;
  column: number;
  groups: string[];
  excerpt: string;
}

export interface RegexScanResult {
  matches: RegexScanMatch[];
  truncated: boolean;
  scannedLength: number;
}

export type TextMatchRequest =
  | { op: 'diff'; before: string; after: string; maxLines?: number }
  | { op: 'ngramHash'; text: string; n?: number }
  | { op: 'ngramOverlap'; textA: string; textB: string; n?: number }
  | { op: 'regexScan'; text: string; pattern: string; flags?: string; maxMatches?: number; contextChars?: number };

export type TextMatchResponse =
  | { op: 'diff'; result: TextDiffResult }
  | { op: 'ngramHash'; result: NgramHashResult }
  | { op: 'ngramOverlap'; result: NgramOverlapResult }
  | { op: 'regexScan'; result: RegexScanResult };

export interface InlineWorkerCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface InlineWorkerHandle<TRequest, TResponse> {
  readonly mode: 'worker' | 'fallback';
  execute: (payload: TRequest, options?: InlineWorkerCallOptions) => Promise<TResponse>;
  dispose: () => void;
}

function createWorkerAbortError(message = 'Worker task aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

// ---------------------------------------------------------------------------
// Pure Text-Matching Algorithms (shared between fallback & inline worker)
// ---------------------------------------------------------------------------

const ROLLING_BASE_1 = 0x9e3779b1;
const ROLLING_BASE_2 = 0x85ebca77;
const UNICODE_TOKEN_RE = /[\p{L}\p{N}]+/gu;

interface TokenHashStream {
  h1: Uint32Array;
  h2: Uint32Array;
  count: number;
}

function hashSingleTokenPair(token: string): [number, number] {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    h1 ^= code & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code >>> 8) ^ (code & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  }
  return [h1 >>> 0, h2 >>> 0];
}

/**
 * Single-pass ASCII fast-path token hasher with exact Unicode fallback so
 * ASCII-only and Unicode-containing documents produce identical per-token hashes.
 */
function tokenizeToHashPairs(text: string): TokenHashStream {
  const len = text.length;
  if (len === 0) {
    return { h1: new Uint32Array(0), h2: new Uint32Array(0), count: 0 };
  }

  let cap = Math.max(16, (len >>> 2) + 8);
  let outH1 = new Uint32Array(cap);
  let outH2 = new Uint32Array(cap);
  let count = 0;

  let inTok = false;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;

  for (let i = 0; i < len; i += 1) {
    const rawCode = text.charCodeAt(i);
    if (rawCode >= 128) {
      // Exact Unicode \p{L}\p{N} fallback matching original normalizeTokens semantics
      const matches = text.toLowerCase().match(UNICODE_TOKEN_RE);
      if (!matches || matches.length === 0) {
        return { h1: new Uint32Array(0), h2: new Uint32Array(0), count: 0 };
      }
      const uH1 = new Uint32Array(matches.length);
      const uH2 = new Uint32Array(matches.length);
      for (let t = 0; t < matches.length; t += 1) {
        const pair = hashSingleTokenPair(matches[t]);
        uH1[t] = pair[0];
        uH2[t] = pair[1];
      }
      return { h1: uH1, h2: uH2, count: matches.length };
    }

    // ASCII alphanumeric check (A-Z folded to a-z)
    let code = rawCode;
    const isAlnum =
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90);

    if (isAlnum) {
      if (code >= 65 && code <= 90) code |= 32;
      if (!inTok) {
        inTok = true;
        h1 = 0x811c9dc5;
        h2 = 0x01000193;
      }
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code;
      h2 = Math.imul(h2, 0x85ebca6b);
      h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    } else if (inTok) {
      if (count === cap) {
        cap <<= 1;
        const next1 = new Uint32Array(cap);
        const next2 = new Uint32Array(cap);
        next1.set(outH1);
        next2.set(outH2);
        outH1 = next1;
        outH2 = next2;
      }
      outH1[count] = h1 >>> 0;
      outH2[count] = h2 >>> 0;
      count += 1;
      inTok = false;
    }
  }

  if (inTok) {
    if (count === cap) {
      cap <<= 1;
      const next1 = new Uint32Array(cap);
      const next2 = new Uint32Array(cap);
      next1.set(outH1);
      next2.set(outH2);
      outH1 = next1;
      outH2 = next2;
    }
    outH1[count] = h1 >>> 0;
    outH2[count] = h2 >>> 0;
    count += 1;
  }

  return { h1: outH1, h2: outH2, count };
}

interface RawNgramHashSet {
  n: number;
  tokenCount: number;
  totalShingles: number;
  uniqueCount: number;
  uniqH1: Uint32Array;
  uniqH2: Uint32Array;
  used: Uint8Array;
  tblH1: Uint32Array;
  tblH2: Uint32Array;
  mask: number;
}

function nextPow2(v: number): number {
  let p = 16;
  while (p < v) p <<= 1;
  return p;
}

function computeRawNgramHashSet(text: string, n = 5): RawNgramHashSet {
  const size = Math.max(1, Math.min(12, Math.floor(n) || 5));
  const stream = tokenizeToHashPairs(text);
  const tokenCount = stream.count;
  const tokH1 = stream.h1;
  const tokH2 = stream.h2;

  if (tokenCount === 0) {
    return {
      n: size,
      tokenCount: 0,
      totalShingles: 0,
      uniqueCount: 0,
      uniqH1: new Uint32Array(0),
      uniqH2: new Uint32Array(0),
      used: new Uint8Array(1),
      tblH1: new Uint32Array(1),
      tblH2: new Uint32Array(1),
      mask: 0,
    };
  }

  if (tokenCount < size) {
    let h1 = 0;
    let h2 = 0;
    for (let j = 0; j < tokenCount; j += 1) {
      h1 = (Math.imul(h1, ROLLING_BASE_1) + tokH1[j]) >>> 0;
      h2 = (Math.imul(h2, ROLLING_BASE_2) + tokH2[j]) >>> 0;
    }
    const used = new Uint8Array(2);
    const tblH1 = new Uint32Array(2);
    const tblH2 = new Uint32Array(2);
    const slot = (h1 ^ h2) & 1;
    used[slot] = 1;
    tblH1[slot] = h1;
    tblH2[slot] = h2;
    return {
      n: size,
      tokenCount,
      totalShingles: 1,
      uniqueCount: 1,
      uniqH1: new Uint32Array([h1]),
      uniqH2: new Uint32Array([h2]),
      used,
      tblH1,
      tblH2,
      mask: 1,
    };
  }

  const totalShingles = tokenCount - size + 1;
  const tblCap = nextPow2(totalShingles * 2);
  const mask = tblCap - 1;
  const used = new Uint8Array(tblCap);
  const tblH1 = new Uint32Array(tblCap);
  const tblH2 = new Uint32Array(tblCap);
  const uniqH1 = new Uint32Array(totalShingles);
  const uniqH2 = new Uint32Array(totalShingles);
  let uniqueCount = 0;

  let h1 = 0;
  let h2 = 0;
  let pow1 = 1;
  let pow2 = 1;
  for (let j = 0; j < size; j += 1) {
    h1 = (Math.imul(h1, ROLLING_BASE_1) + tokH1[j]) >>> 0;
    h2 = (Math.imul(h2, ROLLING_BASE_2) + tokH2[j]) >>> 0;
    if (j > 0) {
      pow1 = Math.imul(pow1, ROLLING_BASE_1) >>> 0;
      pow2 = Math.imul(pow2, ROLLING_BASE_2) >>> 0;
    }
  }

  for (let i = 0; i < totalShingles; i += 1) {
    // Open-addressed 64-bit deduplication
    let slot = (h1 ^ Math.imul(h2, 0x9e3779b9)) & mask;
    while (used[slot] !== 0) {
      if (tblH1[slot] === h1 && tblH2[slot] === h2) {
        slot = -1;
        break;
      }
      slot = (slot + 1) & mask;
    }
    if (slot >= 0) {
      used[slot] = 1;
      tblH1[slot] = h1;
      tblH2[slot] = h2;
      uniqH1[uniqueCount] = h1;
      uniqH2[uniqueCount] = h2;
      uniqueCount += 1;
    }

    // O(1) rolling polynomial step mod 2^32
    if (i + 1 < totalShingles) {
      const rem1 = (h1 - Math.imul(tokH1[i], pow1)) | 0;
      const rem2 = (h2 - Math.imul(tokH2[i], pow2)) | 0;
      h1 = (Math.imul(rem1, ROLLING_BASE_1) + tokH1[i + size]) >>> 0;
      h2 = (Math.imul(rem2, ROLLING_BASE_2) + tokH2[i + size]) >>> 0;
    }
  }

  return {
    n: size,
    tokenCount,
    totalShingles,
    uniqueCount,
    uniqH1,
    uniqH2,
    used,
    tblH1,
    tblH2,
    mask,
  };
}

const HEX_LUT = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

function formatPair64Hex(h1: number, h2: number): string {
  return (
    HEX_LUT[(h1 >>> 24) & 0xff] +
    HEX_LUT[(h1 >>> 16) & 0xff] +
    HEX_LUT[(h1 >>> 8) & 0xff] +
    HEX_LUT[h1 & 0xff] +
    HEX_LUT[(h2 >>> 24) & 0xff] +
    HEX_LUT[(h2 >>> 16) & 0xff] +
    HEX_LUT[(h2 >>> 8) & 0xff] +
    HEX_LUT[h2 & 0xff]
  );
}

/**
 * Dual-seed 32-bit FNV-1a hash producing a compact 16-hex-char 64-bit fingerprint.
 * Deterministic across browsers and Node with zero crypto/async overhead.
 */
export function fnv1a64Hex(input: string): string {
  const [h1, h2] = hashSingleTokenPair(input);
  return formatPair64Hex(h1, h2);
}

export function computeNgramHashes(text: string, n = 5): NgramHashResult {
  const raw = computeRawNgramHashSet(text, n);
  const uniqueHashes = new Array<string>(raw.uniqueCount);
  for (let i = 0; i < raw.uniqueCount; i += 1) {
    uniqueHashes[i] = formatPair64Hex(raw.uniqH1[i], raw.uniqH2[i]);
  }
  return {
    n: raw.n,
    tokenCount: raw.tokenCount,
    uniqueHashes,
    totalShingles: raw.totalShingles,
  };
}

export function computeNgramOverlap(textA: string, textB: string, n = 5): NgramOverlapResult {
  const a = computeRawNgramHashSet(textA, n);
  const b = computeRawNgramHashSet(textB, n);
  let shared = 0;

  if (a.uniqueCount > 0 && b.uniqueCount > 0) {
    // Probe the smaller unique set against the larger open-addressed table
    const probe = a.uniqueCount <= b.uniqueCount ? a : b;
    const target = probe === a ? b : a;
    const { used, tblH1, tblH2, mask } = target;
    for (let i = 0; i < probe.uniqueCount; i += 1) {
      const h1 = probe.uniqH1[i];
      const h2 = probe.uniqH2[i];
      let slot = (h1 ^ Math.imul(h2, 0x9e3779b9)) & mask;
      while (used[slot] !== 0) {
        if (tblH1[slot] === h1 && tblH2[slot] === h2) {
          shared += 1;
          break;
        }
        slot = (slot + 1) & mask;
      }
    }
  }

  const union = a.uniqueCount + b.uniqueCount - shared;
  return {
    n: a.n,
    jaccardSimilarity: union > 0 ? shared / union : 0,
    containmentAInB: a.uniqueCount > 0 ? shared / a.uniqueCount : 0,
    containmentBInA: b.uniqueCount > 0 ? shared / b.uniqueCount : 0,
    sharedHashCount: shared,
    totalUniqueA: a.uniqueCount,
    totalUniqueB: b.uniqueCount,
  };
}

interface LineDiffOp {
  type: 'equal' | 'add' | 'remove';
  aIdx?: number;
  bIdx?: number;
}

function runBoundedMyersLines(
  a: readonly string[],
  aStart: number,
  n: number,
  b: readonly string[],
  bStart: number,
  m: number,
  maxD: number,
): LineDiffOp[] | null {
  if (n === 0 && m === 0) return [];
  if (n === 0) {
    const out = new Array<LineDiffOp>(m);
    for (let j = 0; j < m; j += 1) out[j] = { type: 'add', bIdx: bStart + j };
    return out;
  }
  if (m === 0) {
    const out = new Array<LineDiffOp>(n);
    for (let i = 0; i < n; i += 1) out[i] = { type: 'remove', aIdx: aStart + i };
    return out;
  }

  const max = Math.min(maxD, n + m);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  // Compact active [-d..d] trace slices (2*d + 1 ints per iteration)
  const trace: Int32Array[] = [];
  let foundD = -1;

  outer: for (let d = 0; d <= max; d += 1) {
    const slice = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      const kIdx = offset + k;
      let x: number;
      if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
        x = v[kIdx + 1];
      } else {
        x = v[kIdx - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x += 1;
        y += 1;
      }
      v[kIdx] = x;
      slice[k + d] = x;
      if (x >= n && y >= m) {
        trace.push(slice);
        foundD = d;
        break outer;
      }
    }
    trace.push(slice);
  }

  if (foundD < 0) return null;

  const revOps: LineDiffOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prevD = d - 1;
    const prev = trace[prevD];
    const k = x - y;
    const getPrev = (kk: number): number => {
      const idx = kk + prevD;
      return idx < 0 || idx >= prev.length ? -1 : prev[idx];
    };
    const prevK =
      k === -d || (k !== d && getPrev(k - 1) < getPrev(k + 1)) ? k + 1 : k - 1;
    const prevX = getPrev(prevK);
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      revOps.push({ type: 'equal', aIdx: aStart + x, bIdx: bStart + y });
    }
    if (x === prevX) {
      y -= 1;
      revOps.push({ type: 'add', bIdx: bStart + y });
    } else {
      x -= 1;
      revOps.push({ type: 'remove', aIdx: aStart + x });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    revOps.push({ type: 'equal', aIdx: aStart + x, bIdx: bStart + y });
  }
  while (x > 0) {
    x -= 1;
    revOps.push({ type: 'remove', aIdx: aStart + x });
  }
  while (y > 0) {
    y -= 1;
    revOps.push({ type: 'add', bIdx: bStart + y });
  }

  revOps.reverse();
  return revOps;
}

function findPatienceLineAnchors(
  a: readonly string[],
  aStart: number,
  n: number,
  b: readonly string[],
  bStart: number,
  m: number,
): Array<{ aIdx: number; bIdx: number }> {
  const aCounts = new Map<string, number>();
  for (let i = 0; i < n; i += 1) {
    const line = a[aStart + i];
    aCounts.set(line, (aCounts.get(line) ?? 0) + 1);
  }
  const bCounts = new Map<string, number>();
  const bPos = new Map<string, number>();
  for (let j = 0; j < m; j += 1) {
    const line = b[bStart + j];
    const cnt = (bCounts.get(line) ?? 0) + 1;
    bCounts.set(line, cnt);
    if (cnt === 1) bPos.set(line, bStart + j);
  }

  const matches: Array<{ aIdx: number; bIdx: number }> = [];
  for (let i = 0; i < n; i += 1) {
    const line = a[aStart + i];
    if (aCounts.get(line) === 1 && bCounts.get(line) === 1) {
      matches.push({ aIdx: aStart + i, bIdx: bPos.get(line)! });
    }
  }
  if (matches.length === 0) return [];

  const tails: number[] = [];
  const prevIdx = new Int32Array(matches.length);
  prevIdx.fill(-1);

  for (let i = 0; i < matches.length; i += 1) {
    const target = matches[i].bIdx;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (matches[tails[mid]].bIdx < target) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIdx[i] = tails[lo - 1];
    tails[lo] = i;
  }

  const lis: Array<{ aIdx: number; bIdx: number }> = [];
  let k = tails.length > 0 ? tails[tails.length - 1] : -1;
  while (k >= 0) {
    lis.push(matches[k]);
    k = prevIdx[k];
  }
  lis.reverse();
  return lis;
}

function diffLineRegion(
  a: readonly string[],
  aStart: number,
  aEnd: number,
  b: readonly string[],
  bStart: number,
  bEnd: number,
  lines: TextDiffLine[],
  counts: { added: number; removed: number; unchanged: number },
  maxD: number,
): void {
  // Trim common prefix
  let aLo = aStart;
  let bLo = bStart;
  while (aLo < aEnd && bLo < bEnd && a[aLo] === b[bLo]) {
    lines.push({ type: 'equal', text: a[aLo], oldLine: aLo + 1, newLine: bLo + 1 });
    counts.unchanged += 1;
    aLo += 1;
    bLo += 1;
  }

  // Trim common suffix
  let aHi = aEnd;
  let bHi = bEnd;
  while (aHi > aLo && bHi > bLo && a[aHi - 1] === b[bHi - 1]) {
    aHi -= 1;
    bHi -= 1;
  }

  const n = aHi - aLo;
  const m = bHi - bLo;

  if (n === 0) {
    for (let j = bLo; j < bHi; j += 1) {
      lines.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
      counts.added += 1;
    }
  } else if (m === 0) {
    for (let i = aLo; i < aHi; i += 1) {
      lines.push({ type: 'remove', text: a[i], oldLine: i + 1, newLine: null });
      counts.removed += 1;
    }
  } else {
    const ops = runBoundedMyersLines(a, aLo, n, b, bLo, m, maxD);
    if (ops !== null) {
      for (let idx = 0; idx < ops.length; idx += 1) {
        const op = ops[idx];
        if (op.type === 'equal') {
          lines.push({
            type: 'equal',
            text: a[op.aIdx!],
            oldLine: op.aIdx! + 1,
            newLine: op.bIdx! + 1,
          });
          counts.unchanged += 1;
        } else if (op.type === 'remove') {
          lines.push({ type: 'remove', text: a[op.aIdx!], oldLine: op.aIdx! + 1, newLine: null });
          counts.removed += 1;
        } else {
          lines.push({ type: 'add', text: b[op.bIdx!], oldLine: null, newLine: op.bIdx! + 1 });
          counts.added += 1;
        }
      }
    } else {
      // Split large high-edit regions around unique Patience anchors, then Myers each gap
      const anchors = findPatienceLineAnchors(a, aLo, n, b, bLo, m);
      if (anchors.length > 0) {
        let curA = aLo;
        let curB = bLo;
        for (let k = 0; k < anchors.length; k += 1) {
          const anc = anchors[k];
          if (anc.aIdx > curA || anc.bIdx > curB) {
            diffLineRegion(a, curA, anc.aIdx, b, curB, anc.bIdx, lines, counts, maxD);
          }
          lines.push({
            type: 'equal',
            text: a[anc.aIdx],
            oldLine: anc.aIdx + 1,
            newLine: anc.bIdx + 1,
          });
          counts.unchanged += 1;
          curA = anc.aIdx + 1;
          curB = anc.bIdx + 1;
        }
        if (curA < aHi || curB < bHi) {
          diffLineRegion(a, curA, aHi, b, curB, bHi, lines, counts, maxD);
        }
      } else {
        for (let i = aLo; i < aHi; i += 1) {
          lines.push({ type: 'remove', text: a[i], oldLine: i + 1, newLine: null });
          counts.removed += 1;
        }
        for (let j = bLo; j < bHi; j += 1) {
          lines.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
          counts.added += 1;
        }
      }
    }
  }

  // Emit trimmed common suffix in forward order
  const suffixLen = aEnd - aHi;
  for (let s = 0; s < suffixLen; s += 1) {
    const oi = aHi + s;
    const ni = bHi + s;
    lines.push({ type: 'equal', text: a[oi], oldLine: oi + 1, newLine: ni + 1 });
    counts.unchanged += 1;
  }
}

export function diffTextLines(before: string, after: string, maxLines = 2500): TextDiffResult {
  const rawA = before ? before.split(/\r?\n/) : [];
  const rawB = after ? after.split(/\r?\n/) : [];
  const cap = Math.max(50, Math.min(10_000, Math.floor(maxLines) || 2500));
  const truncated = rawA.length > cap || rawB.length > cap;
  const a = truncated ? rawA.slice(0, cap) : rawA;
  const b = truncated ? rawB.slice(0, cap) : rawB;

  const lines: TextDiffLine[] = [];
  const counts = { added: 0, removed: 0, unchanged: 0 };
  diffLineRegion(a, 0, a.length, b, 0, b.length, lines, counts, 2000);

  return {
    lines,
    addedCount: counts.added,
    removedCount: counts.removed,
    unchangedCount: counts.unchanged,
    truncated,
  };
}

export function scanRegexMatches(
  text: string,
  pattern: string,
  flags = 'gi',
  maxMatches = 500,
  contextChars = 48,
): RegexScanResult {
  if (!pattern || pattern.length > 256) {
    return { matches: [], truncated: false, scannedLength: text.length };
  }
  if (/\([^)]*[+*][^)]*\)[+*]/.test(pattern)) {
    return { matches: [], truncated: false, scannedLength: text.length };
  }
  const safeFlagsSet = new Set(flags.replace(/[^dgimsuvy]/g, '').split(''));
  safeFlagsSet.add('g');
  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, Array.from(safeFlagsSet).join(''));
  } catch {
    return { matches: [], truncated: false, scannedLength: text.length };
  }
  const cap = Math.max(1, Math.min(5000, Math.floor(maxMatches) || 500));
  const ctx = Math.max(0, Math.min(200, Number.isFinite(contextChars) ? Math.floor(contextChars) : 48));

  // Precompute line-start offsets for O(log L) line/column mapping
  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }
  const offsetToLineCol = (offset: number): { line: number; column: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    const lineIdx = Math.max(0, hi);
    return { line: lineIdx + 1, column: offset - lineStarts[lineIdx] + 1 };
  };

  const matches: RegexScanMatch[] = [];
  let truncated = false;
  let execResult: RegExpExecArray | null;
  let guardSteps = 0;
  const maxSteps = cap * 4 + 1024;

  while ((execResult = compiled.exec(text)) !== null) {
    guardSteps += 1;
    if (guardSteps > maxSteps) {
      truncated = true;
      break;
    }
    if (matches.length >= cap) {
      truncated = true;
      break;
    }
    const matchedText = execResult[0] ?? '';
    const idx = execResult.index;
    const { line, column } = offsetToLineCol(idx);
    const startExcerpt = Math.max(0, idx - ctx);
    const endExcerpt = Math.min(text.length, idx + matchedText.length + ctx);
    matches.push({
      match: matchedText,
      index: idx,
      length: matchedText.length,
      line,
      column,
      groups: execResult.slice(1).map((g) => (g === undefined ? '' : g)),
      excerpt: text.slice(startExcerpt, endExcerpt),
    });

    if (matchedText.length === 0) {
      if (compiled.lastIndex >= text.length) break;
      compiled.lastIndex += 1;
    }
  }

  return {
    matches,
    truncated,
    scannedLength: text.length,
  };
}

export function executeTextMatchRequest(req: TextMatchRequest): TextMatchResponse {
  switch (req.op) {
    case 'diff':
      return { op: 'diff', result: diffTextLines(req.before, req.after, req.maxLines) };
    case 'ngramHash':
      return { op: 'ngramHash', result: computeNgramHashes(req.text, req.n) };
    case 'ngramOverlap':
      return { op: 'ngramOverlap', result: computeNgramOverlap(req.textA, req.textB, req.n) };
    case 'regexScan':
      return {
        op: 'regexScan',
        result: scanRegexMatches(
          req.text,
          req.pattern,
          req.flags,
          req.maxMatches,
          req.contextChars,
        ),
      };
  }
}

// ---------------------------------------------------------------------------
// Generic Inline Web Worker Wrapper (with graceful main-thread fallback)
// ---------------------------------------------------------------------------

interface PendingTask<TResponse> {
  resolve: (value: TResponse) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

function canUseInlineWebWorker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof Worker === 'function' &&
    typeof Blob === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  );
}

/**
 * Creates a Blob-backed inline Web Worker in browser environments, or seamlessly
 * falls back to microtask-scheduled execution on the main thread in Node/SSR/test
 * or strict CSP environments.
 */
export function createInlineWorker<TRequest, TResponse>(
  workerHandlerSource: string,
  fallbackHandler: (payload: TRequest) => TResponse | Promise<TResponse>,
): InlineWorkerHandle<TRequest, TResponse> {
  let worker: Worker | null = null;
  let blobUrl: string | null = null;
  let disposed = false;
  let nextId = 1;
  const pending = new Map<number, PendingTask<TResponse>>();

  if (canUseInlineWebWorker()) {
    try {
      const script = `
        const __handler = (${workerHandlerSource});
        self.onmessage = async (event) => {
          const { id, payload } = event.data || {};
          try {
            const result = await __handler(payload);
            self.postMessage({ id, ok: true, result });
          } catch (err) {
            self.postMessage({
              id,
              ok: false,
              error: err && err.message ? String(err.message) : String(err),
            });
          }
        };
      `;
      const blob = new Blob([script], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl);

      worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; result?: TResponse; error?: string }>) => {
        const msg = event.data;
        if (!msg || typeof msg.id !== 'number') return;
        const task = pending.get(msg.id);
        if (!task) return;
        pending.delete(msg.id);
        task.cleanup();
        if (msg.ok) {
          task.resolve(msg.result as TResponse);
        } else {
          task.reject(new Error(msg.error || 'Inline worker execution failed.'));
        }
      };

      worker.onerror = (event: ErrorEvent) => {
        const err = new Error(event.message || 'Inline worker crashed.');
        for (const [id, task] of Array.from(pending.entries())) {
          pending.delete(id);
          task.cleanup();
          task.reject(err);
        }
      };
    } catch {
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore
        }
        blobUrl = null;
      }
      worker = null;
    }
  }

  const mode: 'worker' | 'fallback' = worker ? 'worker' : 'fallback';

  const execute = (
    payload: TRequest,
    options: InlineWorkerCallOptions = {},
  ): Promise<TResponse> => {
    if (disposed) {
      return Promise.reject(new Error('Inline worker has been disposed.'));
    }
    if (options.signal?.aborted) {
      return Promise.reject(createWorkerAbortError());
    }

    if (!worker) {
      return new Promise<TResponse>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(createWorkerAbortError());
        };
        const cleanup = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (options.signal) {
            options.signal.removeEventListener('abort', onAbort);
          }
        };
        if (options.signal) {
          options.signal.addEventListener('abort', onAbort, { once: true });
        }
        if (options.timeoutMs && options.timeoutMs > 0) {
          timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(createWorkerAbortError(`Worker task timed out after ${options.timeoutMs}ms.`));
          }, options.timeoutMs);
        }

        queueMicrotask(() => {
          if (settled) return;
          Promise.resolve()
            .then(() => fallbackHandler(payload))
            .then(
              (res) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(res);
              },
              (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
              },
            );
        });
      });
    }

    const id = nextId++;
    return new Promise<TResponse>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = () => {
        const task = pending.get(id);
        if (!task) return;
        pending.delete(id);
        task.cleanup();
        reject(createWorkerAbortError());
      };
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (options.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      if (options.timeoutMs && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          const task = pending.get(id);
          if (!task) return;
          pending.delete(id);
          task.cleanup();
          reject(createWorkerAbortError(`Worker task timed out after ${options.timeoutMs}ms.`));
        }, options.timeoutMs);
      }

      pending.set(id, { resolve, reject, cleanup });
      try {
        worker!.postMessage({ id, payload });
      } catch (err) {
        pending.delete(id);
        cleanup();
        reject(err);
      }
    });
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const disposeErr = createWorkerAbortError('Inline worker disposed.');
    for (const [id, task] of Array.from(pending.entries())) {
      pending.delete(id);
      task.cleanup();
      task.reject(disposeErr);
    }
    if (worker) {
      worker.terminate();
      worker = null;
    }
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
      blobUrl = null;
    }
  };

  return { mode, execute, dispose };
}

// Self-contained JS worker script mirroring the pure algorithms above
const TEXT_MATCH_WORKER_SCRIPT = `(function(req) {
  var ROLLING_BASE_1 = 0x9e3779b1;
  var ROLLING_BASE_2 = 0x85ebca77;
  var UNICODE_TOKEN_RE = /[\\p{L}\\p{N}]+/gu;
  var HEX_LUT = [];
  for (var hx = 0; hx < 256; hx += 1) HEX_LUT.push(hx.toString(16).padStart(2, '0'));

  function formatPair64Hex(h1, h2) {
    return (
      HEX_LUT[(h1 >>> 24) & 0xff] + HEX_LUT[(h1 >>> 16) & 0xff] +
      HEX_LUT[(h1 >>> 8) & 0xff] + HEX_LUT[h1 & 0xff] +
      HEX_LUT[(h2 >>> 24) & 0xff] + HEX_LUT[(h2 >>> 16) & 0xff] +
      HEX_LUT[(h2 >>> 8) & 0xff] + HEX_LUT[h2 & 0xff]
    );
  }

  function hashSingleTokenPair(token) {
    var h1 = 0x811c9dc5;
    var h2 = 0x01000193;
    for (var i = 0; i < token.length; i += 1) {
      var code = token.charCodeAt(i);
      h1 ^= code & 0xff;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (code >>> 8) ^ (code & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
      h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    }
    return [h1 >>> 0, h2 >>> 0];
  }

  function tokenizeToHashPairs(text) {
    var src = String(text || '');
    var len = src.length;
    if (len === 0) return { h1: new Uint32Array(0), h2: new Uint32Array(0), count: 0 };
    var cap = Math.max(16, (len >>> 2) + 8);
    var outH1 = new Uint32Array(cap);
    var outH2 = new Uint32Array(cap);
    var count = 0;
    var inTok = false;
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < len; i += 1) {
      var rawCode = src.charCodeAt(i);
      if (rawCode >= 128) {
        var matches = src.toLowerCase().match(UNICODE_TOKEN_RE);
        if (!matches || matches.length === 0) return { h1: new Uint32Array(0), h2: new Uint32Array(0), count: 0 };
        var uH1 = new Uint32Array(matches.length);
        var uH2 = new Uint32Array(matches.length);
        for (var t = 0; t < matches.length; t += 1) {
          var pair = hashSingleTokenPair(matches[t]);
          uH1[t] = pair[0]; uH2[t] = pair[1];
        }
        return { h1: uH1, h2: uH2, count: matches.length };
      }
      var code = rawCode;
      var isAlnum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || (code >= 65 && code <= 90);
      if (isAlnum) {
        if (code >= 65 && code <= 90) code |= 32;
        if (!inTok) { inTok = true; h1 = 0x811c9dc5; h2 = 0x01000193; }
        h1 ^= code; h1 = Math.imul(h1, 0x01000193);
        h2 ^= code; h2 = Math.imul(h2, 0x85ebca6b); h2 = (h2 ^ (h2 >>> 13)) >>> 0;
      } else if (inTok) {
        if (count === cap) {
          cap <<= 1;
          var n1 = new Uint32Array(cap); var n2 = new Uint32Array(cap);
          n1.set(outH1); n2.set(outH2); outH1 = n1; outH2 = n2;
        }
        outH1[count] = h1 >>> 0; outH2[count] = h2 >>> 0; count += 1; inTok = false;
      }
    }
    if (inTok) {
      if (count === cap) {
        cap <<= 1;
        var e1 = new Uint32Array(cap); var e2 = new Uint32Array(cap);
        e1.set(outH1); e2.set(outH2); outH1 = e1; outH2 = e2;
      }
      outH1[count] = h1 >>> 0; outH2[count] = h2 >>> 0; count += 1;
    }
    return { h1: outH1, h2: outH2, count: count };
  }

  function nextPow2(v) { var p = 16; while (p < v) p <<= 1; return p; }

  function computeRawNgramHashSet(text, n) {
    var size = Math.max(1, Math.min(12, Math.floor(n) || 5));
    var stream = tokenizeToHashPairs(text);
    var tokenCount = stream.count;
    var tokH1 = stream.h1, tokH2 = stream.h2;
    if (tokenCount === 0) {
      return { n: size, tokenCount: 0, totalShingles: 0, uniqueCount: 0, uniqH1: new Uint32Array(0), uniqH2: new Uint32Array(0), used: new Uint8Array(1), tblH1: new Uint32Array(1), tblH2: new Uint32Array(1), mask: 0 };
    }
    if (tokenCount < size) {
      var sh1 = 0, sh2 = 0;
      for (var sj = 0; sj < tokenCount; sj += 1) {
        sh1 = (Math.imul(sh1, ROLLING_BASE_1) + tokH1[sj]) >>> 0;
        sh2 = (Math.imul(sh2, ROLLING_BASE_2) + tokH2[sj]) >>> 0;
      }
      var sused = new Uint8Array(2), st1 = new Uint32Array(2), st2 = new Uint32Array(2);
      var sslot = (sh1 ^ sh2) & 1; sused[sslot] = 1; st1[sslot] = sh1; st2[sslot] = sh2;
      return { n: size, tokenCount: tokenCount, totalShingles: 1, uniqueCount: 1, uniqH1: new Uint32Array([sh1]), uniqH2: new Uint32Array([sh2]), used: sused, tblH1: st1, tblH2: st2, mask: 1 };
    }
    var totalShingles = tokenCount - size + 1;
    var tblCap = nextPow2(totalShingles * 2);
    var mask = tblCap - 1;
    var used = new Uint8Array(tblCap);
    var tblH1 = new Uint32Array(tblCap);
    var tblH2 = new Uint32Array(tblCap);
    var uniqH1 = new Uint32Array(totalShingles);
    var uniqH2 = new Uint32Array(totalShingles);
    var uniqueCount = 0;
    var h1 = 0, h2 = 0, pow1 = 1, pow2 = 1;
    for (var j = 0; j < size; j += 1) {
      h1 = (Math.imul(h1, ROLLING_BASE_1) + tokH1[j]) >>> 0;
      h2 = (Math.imul(h2, ROLLING_BASE_2) + tokH2[j]) >>> 0;
      if (j > 0) { pow1 = Math.imul(pow1, ROLLING_BASE_1) >>> 0; pow2 = Math.imul(pow2, ROLLING_BASE_2) >>> 0; }
    }
    for (var i = 0; i < totalShingles; i += 1) {
      var slot = (h1 ^ Math.imul(h2, 0x9e3779b9)) & mask;
      while (used[slot] !== 0) {
        if (tblH1[slot] === h1 && tblH2[slot] === h2) { slot = -1; break; }
        slot = (slot + 1) & mask;
      }
      if (slot >= 0) {
        used[slot] = 1; tblH1[slot] = h1; tblH2[slot] = h2;
        uniqH1[uniqueCount] = h1; uniqH2[uniqueCount] = h2; uniqueCount += 1;
      }
      if (i + 1 < totalShingles) {
        var rem1 = (h1 - Math.imul(tokH1[i], pow1)) | 0;
        var rem2 = (h2 - Math.imul(tokH2[i], pow2)) | 0;
        h1 = (Math.imul(rem1, ROLLING_BASE_1) + tokH1[i + size]) >>> 0;
        h2 = (Math.imul(rem2, ROLLING_BASE_2) + tokH2[i + size]) >>> 0;
      }
    }
    return { n: size, tokenCount: tokenCount, totalShingles: totalShingles, uniqueCount: uniqueCount, uniqH1: uniqH1, uniqH2: uniqH2, used: used, tblH1: tblH1, tblH2: tblH2, mask: mask };
  }

  function computeNgramHashes(text, n) {
    var raw = computeRawNgramHashSet(text, n);
    var uniqueHashes = new Array(raw.uniqueCount);
    for (var i = 0; i < raw.uniqueCount; i += 1) uniqueHashes[i] = formatPair64Hex(raw.uniqH1[i], raw.uniqH2[i]);
    return { n: raw.n, tokenCount: raw.tokenCount, uniqueHashes: uniqueHashes, totalShingles: raw.totalShingles };
  }

  function computeNgramOverlap(textA, textB, n) {
    var a = computeRawNgramHashSet(textA, n);
    var b = computeRawNgramHashSet(textB, n);
    var shared = 0;
    if (a.uniqueCount > 0 && b.uniqueCount > 0) {
      var probe = a.uniqueCount <= b.uniqueCount ? a : b;
      var target = probe === a ? b : a;
      for (var i = 0; i < probe.uniqueCount; i += 1) {
        var h1 = probe.uniqH1[i], h2 = probe.uniqH2[i];
        var slot = (h1 ^ Math.imul(h2, 0x9e3779b9)) & target.mask;
        while (target.used[slot] !== 0) {
          if (target.tblH1[slot] === h1 && target.tblH2[slot] === h2) { shared += 1; break; }
          slot = (slot + 1) & target.mask;
        }
      }
    }
    var union = a.uniqueCount + b.uniqueCount - shared;
    return {
      n: a.n,
      jaccardSimilarity: union > 0 ? shared / union : 0,
      containmentAInB: a.uniqueCount > 0 ? shared / a.uniqueCount : 0,
      containmentBInA: b.uniqueCount > 0 ? shared / b.uniqueCount : 0,
      sharedHashCount: shared,
      totalUniqueA: a.uniqueCount,
      totalUniqueB: b.uniqueCount
    };
  }

  function runBoundedMyersLines(a, aStart, n, b, bStart, m, maxD) {
    if (n === 0 && m === 0) return [];
    var out, i, j;
    if (n === 0) { out = new Array(m); for (j = 0; j < m; j += 1) out[j] = { type: 'add', bIdx: bStart + j }; return out; }
    if (m === 0) { out = new Array(n); for (i = 0; i < n; i += 1) out[i] = { type: 'remove', aIdx: aStart + i }; return out; }
    var max = Math.min(maxD, n + m);
    var offset = max;
    var v = new Int32Array(2 * max + 1);
    v.fill(-1);
    v[offset + 1] = 0;
    var trace = [];
    var foundD = -1;
    outer: for (var d = 0; d <= max; d += 1) {
      var slice = new Int32Array(2 * d + 1);
      for (var k = -d; k <= d; k += 2) {
        var kIdx = offset + k;
        var x = (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) ? v[kIdx + 1] : v[kIdx - 1] + 1;
        var y = x - k;
        while (x < n && y < m && a[aStart + x] === b[bStart + y]) { x += 1; y += 1; }
        v[kIdx] = x;
        slice[k + d] = x;
        if (x >= n && y >= m) { trace.push(slice); foundD = d; break outer; }
      }
      trace.push(slice);
    }
    if (foundD < 0) return null;
    var revOps = [];
    var rx = n, ry = m;
    for (var bd = foundD; bd > 0; bd -= 1) {
      var prevD = bd - 1;
      var prev = trace[prevD];
      var bk = rx - ry;
      var gm = (bk - 1 + prevD); var gp = (bk + 1 + prevD);
      var vm = (gm < 0 || gm >= prev.length) ? -1 : prev[gm];
      var vp = (gp < 0 || gp >= prev.length) ? -1 : prev[gp];
      var prevK = (bk === -bd || (bk !== bd && vm < vp)) ? bk + 1 : bk - 1;
      var pIdx = prevK + prevD;
      var prevX = (pIdx < 0 || pIdx >= prev.length) ? -1 : prev[pIdx];
      var prevY = prevX - prevK;
      while (rx > prevX && ry > prevY) { rx -= 1; ry -= 1; revOps.push({ type: 'equal', aIdx: aStart + rx, bIdx: bStart + ry }); }
      if (rx === prevX) { ry -= 1; revOps.push({ type: 'add', bIdx: bStart + ry }); }
      else { rx -= 1; revOps.push({ type: 'remove', aIdx: aStart + rx }); }
    }
    while (rx > 0 && ry > 0) { rx -= 1; ry -= 1; revOps.push({ type: 'equal', aIdx: aStart + rx, bIdx: bStart + ry }); }
    while (rx > 0) { rx -= 1; revOps.push({ type: 'remove', aIdx: aStart + rx }); }
    while (ry > 0) { ry -= 1; revOps.push({ type: 'add', bIdx: bStart + ry }); }
    revOps.reverse();
    return revOps;
  }

  function findPatienceLineAnchors(a, aStart, n, b, bStart, m) {
    var aCounts = new Map(), bCounts = new Map(), bPos = new Map();
    for (var i = 0; i < n; i += 1) { var la = a[aStart + i]; aCounts.set(la, (aCounts.get(la) || 0) + 1); }
    for (var j = 0; j < m; j += 1) {
      var lb = b[bStart + j];
      var cnt = (bCounts.get(lb) || 0) + 1;
      bCounts.set(lb, cnt);
      if (cnt === 1) bPos.set(lb, bStart + j);
    }
    var matches = [];
    for (var mi = 0; mi < n; mi += 1) {
      var lm = a[aStart + mi];
      if (aCounts.get(lm) === 1 && bCounts.get(lm) === 1) matches.push({ aIdx: aStart + mi, bIdx: bPos.get(lm) });
    }
    if (matches.length === 0) return [];
    var tails = [], prevIdx = new Int32Array(matches.length);
    prevIdx.fill(-1);
    for (var ti = 0; ti < matches.length; ti += 1) {
      var target = matches[ti].bIdx, lo = 0, hi = tails.length;
      while (lo < hi) {
        var mid = (lo + hi) >>> 1;
        if (matches[tails[mid]].bIdx < target) lo = mid + 1; else hi = mid;
      }
      if (lo > 0) prevIdx[ti] = tails[lo - 1];
      tails[lo] = ti;
    }
    var lis = [], lk = tails.length > 0 ? tails[tails.length - 1] : -1;
    while (lk >= 0) { lis.push(matches[lk]); lk = prevIdx[lk]; }
    lis.reverse();
    return lis;
  }

  function diffLineRegion(a, aStart, aEnd, b, bStart, bEnd, lines, counts, maxD) {
    var aLo = aStart, bLo = bStart;
    while (aLo < aEnd && bLo < bEnd && a[aLo] === b[bLo]) {
      lines.push({ type: 'equal', text: a[aLo], oldLine: aLo + 1, newLine: bLo + 1 });
      counts.unchanged += 1; aLo += 1; bLo += 1;
    }
    var aHi = aEnd, bHi = bEnd;
    while (aHi > aLo && bHi > bLo && a[aHi - 1] === b[bHi - 1]) { aHi -= 1; bHi -= 1; }
    var n = aHi - aLo, m = bHi - bLo;
    if (n === 0) {
      for (var j = bLo; j < bHi; j += 1) { lines.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 }); counts.added += 1; }
    } else if (m === 0) {
      for (var i = aLo; i < aHi; i += 1) { lines.push({ type: 'remove', text: a[i], oldLine: i + 1, newLine: null }); counts.removed += 1; }
    } else {
      var ops = runBoundedMyersLines(a, aLo, n, b, bLo, m, maxD);
      if (ops !== null) {
        for (var oi = 0; oi < ops.length; oi += 1) {
          var op = ops[oi];
          if (op.type === 'equal') { lines.push({ type: 'equal', text: a[op.aIdx], oldLine: op.aIdx + 1, newLine: op.bIdx + 1 }); counts.unchanged += 1; }
          else if (op.type === 'remove') { lines.push({ type: 'remove', text: a[op.aIdx], oldLine: op.aIdx + 1, newLine: null }); counts.removed += 1; }
          else { lines.push({ type: 'add', text: b[op.bIdx], oldLine: null, newLine: op.bIdx + 1 }); counts.added += 1; }
        }
      } else {
        var anchors = findPatienceLineAnchors(a, aLo, n, b, bLo, m);
        if (anchors.length > 0) {
          var curA = aLo, curB = bLo;
          for (var ak = 0; ak < anchors.length; ak += 1) {
            var anc = anchors[ak];
            if (anc.aIdx > curA || anc.bIdx > curB) diffLineRegion(a, curA, anc.aIdx, b, curB, anc.bIdx, lines, counts, maxD);
            lines.push({ type: 'equal', text: a[anc.aIdx], oldLine: anc.aIdx + 1, newLine: anc.bIdx + 1 });
            counts.unchanged += 1; curA = anc.aIdx + 1; curB = anc.bIdx + 1;
          }
          if (curA < aHi || curB < bHi) diffLineRegion(a, curA, aHi, b, curB, bHi, lines, counts, maxD);
        } else {
          for (var r = aLo; r < aHi; r += 1) { lines.push({ type: 'remove', text: a[r], oldLine: r + 1, newLine: null }); counts.removed += 1; }
          for (var c = bLo; c < bHi; c += 1) { lines.push({ type: 'add', text: b[c], oldLine: null, newLine: c + 1 }); counts.added += 1; }
        }
      }
    }
    var suffixLen = aEnd - aHi;
    for (var s = 0; s < suffixLen; s += 1) {
      lines.push({ type: 'equal', text: a[aHi + s], oldLine: aHi + s + 1, newLine: bHi + s + 1 });
      counts.unchanged += 1;
    }
  }

  function diffTextLines(before, after, maxLines) {
    var rawA = before ? String(before).split(/\\r?\\n/) : [];
    var rawB = after ? String(after).split(/\\r?\\n/) : [];
    var cap = Math.max(50, Math.min(10000, Math.floor(maxLines) || 2500));
    var truncated = rawA.length > cap || rawB.length > cap;
    var a = truncated ? rawA.slice(0, cap) : rawA;
    var b = truncated ? rawB.slice(0, cap) : rawB;
    var lines = [];
    var counts = { added: 0, removed: 0, unchanged: 0 };
    diffLineRegion(a, 0, a.length, b, 0, b.length, lines, counts, 2000);
    return { lines: lines, addedCount: counts.added, removedCount: counts.removed, unchangedCount: counts.unchanged, truncated: truncated };
  }

  function scanRegexMatches(text, pattern, flags, maxMatches, contextChars) {
    var src = String(text || '');
    if (!pattern) return { matches: [], truncated: false, scannedLength: src.length };
    var safeSet = new Set(String(flags || 'gi').replace(/[^dgimsuvy]/g, '').split(''));
    safeSet.add('g');
    var re = new RegExp(pattern, Array.from(safeSet).join(''));
    var cap = Math.max(1, Math.min(5000, Math.floor(maxMatches) || 500));
    var ctx = Math.max(0, Math.min(200, Number.isFinite(contextChars) ? Math.floor(contextChars) : 48));
    var lineStarts = [0];
    for (var i = 0; i < src.length; i += 1) if (src.charCodeAt(i) === 10) lineStarts.push(i + 1);
    function offsetToLineCol(offset) {
      var lo = 0, hi = lineStarts.length - 1;
      while (lo <= hi) {
        var mid = (lo + hi) >>> 1;
        if (lineStarts[mid] <= offset) lo = mid + 1;
        else hi = mid - 1;
      }
      var li = Math.max(0, hi);
      return { line: li + 1, column: offset - lineStarts[li] + 1 };
    }
    var matches = [], truncated = false, execResult, steps = 0, maxSteps = cap * 4 + 1024;
    while ((execResult = re.exec(src)) !== null) {
      steps += 1;
      if (steps > maxSteps || matches.length >= cap) { truncated = true; break; }
      var mt = execResult[0] || '';
      var idx = execResult.index;
      var lc = offsetToLineCol(idx);
      matches.push({
        match: mt,
        index: idx,
        length: mt.length,
        line: lc.line,
        column: lc.column,
        groups: execResult.slice(1).map(function(g) { return g === undefined ? '' : g; }),
        excerpt: src.slice(Math.max(0, idx - ctx), Math.min(src.length, idx + mt.length + ctx))
      });
      if (mt.length === 0) {
        if (re.lastIndex >= src.length) break;
        re.lastIndex += 1;
      }
    }
    return { matches: matches, truncated: truncated, scannedLength: src.length };
  }

  if (req.op === 'diff') return { op: 'diff', result: diffTextLines(req.before, req.after, req.maxLines) };
  if (req.op === 'ngramHash') return { op: 'ngramHash', result: computeNgramHashes(req.text, req.n) };
  if (req.op === 'ngramOverlap') return { op: 'ngramOverlap', result: computeNgramOverlap(req.textA, req.textB, req.n) };
  if (req.op === 'regexScan') return { op: 'regexScan', result: scanRegexMatches(req.text, req.pattern, req.flags, req.maxMatches, req.contextChars) };
  throw new Error('Unknown textMatchWorker op: ' + String(req && req.op));
})`;

export class TextMatchWorkerClient {
  private readonly handle: InlineWorkerHandle<TextMatchRequest, TextMatchResponse>;

  constructor() {
    this.handle = createInlineWorker<TextMatchRequest, TextMatchResponse>(
      TEXT_MATCH_WORKER_SCRIPT,
      executeTextMatchRequest,
    );
  }

  get mode(): 'worker' | 'fallback' {
    return this.handle.mode;
  }

  async diffText(
    before: string,
    after: string,
    options?: InlineWorkerCallOptions & { maxLines?: number },
  ): Promise<TextDiffResult> {
    const res = await this.handle.execute(
      { op: 'diff', before, after, maxLines: options?.maxLines },
      options,
    );
    return (res as Extract<TextMatchResponse, { op: 'diff' }>).result;
  }

  async hashNgrams(
    text: string,
    n = 5,
    options?: InlineWorkerCallOptions,
  ): Promise<NgramHashResult> {
    const res = await this.handle.execute({ op: 'ngramHash', text, n }, options);
    return (res as Extract<TextMatchResponse, { op: 'ngramHash' }>).result;
  }

  async compareNgrams(
    textA: string,
    textB: string,
    n = 5,
    options?: InlineWorkerCallOptions,
  ): Promise<NgramOverlapResult> {
    const res = await this.handle.execute({ op: 'ngramOverlap', textA, textB, n }, options);
    return (res as Extract<TextMatchResponse, { op: 'ngramOverlap' }>).result;
  }

  async scanRegex(
    text: string,
    pattern: string,
    options?: InlineWorkerCallOptions & {
      flags?: string;
      maxMatches?: number;
      contextChars?: number;
    },
  ): Promise<RegexScanResult> {
    const res = await this.handle.execute(
      {
        op: 'regexScan',
        text,
        pattern,
        flags: options?.flags,
        maxMatches: options?.maxMatches,
        contextChars: options?.contextChars,
      },
      options,
    );
    return (res as Extract<TextMatchResponse, { op: 'regexScan' }>).result;
  }

  dispose(): void {
    this.handle.dispose();
  }
}

let sharedWorkerInstance: TextMatchWorkerClient | null = null;

export function getSharedTextMatchWorker(): TextMatchWorkerClient {
  if (!sharedWorkerInstance) {
    sharedWorkerInstance = new TextMatchWorkerClient();
  }
  return sharedWorkerInstance;
}

export function disposeSharedTextMatchWorker(): void {
  if (sharedWorkerInstance) {
    sharedWorkerInstance.dispose();
    sharedWorkerInstance = null;
  }
}
