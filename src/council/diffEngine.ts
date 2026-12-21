import type {
  DiffHunk,
  DiffLineEntry,
  DiffLineType,
  SectionDiffSummary,
  WordDiffSegment,
} from './types';

export type LineDiffAlgorithm = 'myers' | 'patience-myers' | 'chunked-fallback';

export interface ComputedLineDiff {
  lines: DiffLineEntry[];
  hunks: DiffHunk[];
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  sectionChanges: SectionDiffSummary[];
  algorithm: LineDiffAlgorithm;
}

const DEFAULT_MAX_MYERS_EDIT_DISTANCE = 2000;
const PATIENCE_SLICE_THRESHOLD = 2000;
const MAX_CHUNKS_PER_HUNK_CONTEXT = 3;

function splitNormalizedLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/**
 * Bounded Myers O(ND) shortest-edit-script diff between two line arrays.
 * Uses Int32Array frontier buffers (safe well beyond 65,535 lines) and returns
 * null when edit distance exceeds maxD so callers can fall back gracefully.
 */
function runBoundedMyers(
  a: readonly string[],
  b: readonly string[],
  maxD: number,
): Array<{ type: DiffLineType; aIdx?: number; bIdx?: number }> | null {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return b.map((_line, bIdx) => ({ type: 'add' as const, bIdx }));
  }
  if (m === 0) {
    return a.map((_line, aIdx) => ({ type: 'remove' as const, aIdx }));
  }

  const max = Math.min(maxD, n + m);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  // Store only active [-d..d] slices per iteration to keep memory proportional to O(d^2).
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
      while (x < n && y < m && a[x] === b[y]) {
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

  if (foundD < 0) {
    return null;
  }

  const revOps: Array<{ type: DiffLineType; aIdx?: number; bIdx?: number }> = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prev = trace[d - 1];
    const prevD = d - 1;
    const k = x - y;

    const getPrev = (kk: number): number => {
      const idx = kk + prevD;
      if (idx < 0 || idx >= prev.length) return -1;
      return prev[idx];
    };

    const prevK =
      k === -d || (k !== d && getPrev(k - 1) < getPrev(k + 1)) ? k + 1 : k - 1;
    const prevX = getPrev(prevK);
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      revOps.push({ type: 'equal', aIdx: x, bIdx: y });
    }

    if (x === prevX) {
      y -= 1;
      revOps.push({ type: 'add', bIdx: y });
    } else {
      x -= 1;
      revOps.push({ type: 'remove', aIdx: x });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    revOps.push({ type: 'equal', aIdx: x, bIdx: y });
  }
  while (x > 0) {
    x -= 1;
    revOps.push({ type: 'remove', aIdx: x });
  }
  while (y > 0) {
    y -= 1;
    revOps.push({ type: 'add', bIdx: y });
  }

  revOps.reverse();
  return revOps;
}

/**
 * Finds a longest strictly increasing subsequence of unique matching line anchors
 * (classic patience-diff anchor selection).
 */
function findPatienceAnchors(
  a: readonly string[],
  b: readonly string[],
): Array<{ aIdx: number; bIdx: number }> {
  const aCounts = new Map<string, number>();
  const aPos = new Map<string, number>();
  for (let i = 0; i < a.length; i += 1) {
    const line = a[i];
    const cnt = (aCounts.get(line) ?? 0) + 1;
    aCounts.set(line, cnt);
    if (cnt === 1) aPos.set(line, i);
  }

  const bCounts = new Map<string, number>();
  const bPos = new Map<string, number>();
  for (let j = 0; j < b.length; j += 1) {
    const line = b[j];
    const cnt = (bCounts.get(line) ?? 0) + 1;
    bCounts.set(line, cnt);
    if (cnt === 1) bPos.set(line, j);
  }

  const matches: Array<{ aIdx: number; bIdx: number }> = [];
  for (let i = 0; i < a.length; i += 1) {
    const line = a[i];
    if (aCounts.get(line) === 1 && bCounts.get(line) === 1) {
      matches.push({ aIdx: i, bIdx: bPos.get(line)! });
    }
  }
  if (matches.length === 0) return [];

  // Patience sorting LIS on bIdx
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

function diffSlice(
  a: readonly string[],
  b: readonly string[],
  aOffset: number,
  bOffset: number,
  out: DiffLineEntry[],
  maxD: number,
  flags: { usedPatience: boolean; usedFallback: boolean },
): void {
  // Trim common prefix
  let prefix = 0;
  const maxPrefix = Math.min(a.length, b.length);
  while (prefix < maxPrefix && a[prefix] === b[prefix]) {
    out.push({
      type: 'equal',
      text: a[prefix],
      oldLineNo: aOffset + prefix + 1,
      newLineNo: bOffset + prefix + 1,
    });
    prefix += 1;
  }

  // Trim common suffix
  let aEnd = a.length;
  let bEnd = b.length;
  const suffixEntries: DiffLineEntry[] = [];
  while (aEnd > prefix && bEnd > prefix && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
    suffixEntries.push({
      type: 'equal',
      text: a[aEnd],
      oldLineNo: aOffset + aEnd + 1,
      newLineNo: bOffset + bEnd + 1,
    });
  }

  const midA = a.slice(prefix, aEnd);
  const midB = b.slice(prefix, bEnd);

  if (midA.length === 0 && midB.length > 0) {
    for (let j = 0; j < midB.length; j += 1) {
      out.push({
        type: 'add',
        text: midB[j],
        oldLineNo: null,
        newLineNo: bOffset + prefix + j + 1,
      });
    }
  } else if (midB.length === 0 && midA.length > 0) {
    for (let i = 0; i < midA.length; i += 1) {
      out.push({
        type: 'remove',
        text: midA[i],
        oldLineNo: aOffset + prefix + i + 1,
        newLineNo: null,
      });
    }
  } else if (midA.length > 0 && midB.length > 0) {
    // Use patience anchor decomposition when the middle slice is large so
    // even 70k-line files with scattered changes diff fast in small memory.
    if (midA.length + midB.length > PATIENCE_SLICE_THRESHOLD) {
      const anchors = findPatienceAnchors(midA, midB);
      if (anchors.length > 0) {
        flags.usedPatience = true;
        let curA = 0;
        let curB = 0;
        for (const anchor of anchors) {
          if (anchor.aIdx > curA || anchor.bIdx > curB) {
            diffSlice(
              midA.slice(curA, anchor.aIdx),
              midB.slice(curB, anchor.bIdx),
              aOffset + prefix + curA,
              bOffset + prefix + curB,
              out,
              maxD,
              flags,
            );
          }
          out.push({
            type: 'equal',
            text: midA[anchor.aIdx],
            oldLineNo: aOffset + prefix + anchor.aIdx + 1,
            newLineNo: bOffset + prefix + anchor.bIdx + 1,
          });
          curA = anchor.aIdx + 1;
          curB = anchor.bIdx + 1;
        }
        if (curA < midA.length || curB < midB.length) {
          diffSlice(
            midA.slice(curA),
            midB.slice(curB),
            aOffset + prefix + curA,
            bOffset + prefix + curB,
            out,
            maxD,
            flags,
          );
        }
        suffixEntries.reverse();
        for (const e of suffixEntries) out.push(e);
        return;
      }
    }

    const ops = runBoundedMyers(midA, midB, maxD);
    if (ops) {
      for (const op of ops) {
        if (op.type === 'equal') {
          out.push({
            type: 'equal',
            text: midA[op.aIdx!],
            oldLineNo: aOffset + prefix + op.aIdx! + 1,
            newLineNo: bOffset + prefix + op.bIdx! + 1,
          });
        } else if (op.type === 'remove') {
          out.push({
            type: 'remove',
            text: midA[op.aIdx!],
            oldLineNo: aOffset + prefix + op.aIdx! + 1,
            newLineNo: null,
          });
        } else {
          out.push({
            type: 'add',
            text: midB[op.bIdx!],
            oldLineNo: null,
            newLineNo: bOffset + prefix + op.bIdx! + 1,
          });
        }
      }
    } else {
      flags.usedFallback = true;
      for (let i = 0; i < midA.length; i += 1) {
        out.push({
          type: 'remove',
          text: midA[i],
          oldLineNo: aOffset + prefix + i + 1,
          newLineNo: null,
        });
      }
      for (let j = 0; j < midB.length; j += 1) {
        out.push({
          type: 'add',
          text: midB[j],
          oldLineNo: null,
          newLineNo: bOffset + prefix + j + 1,
        });
      }
    }
  }

  suffixEntries.reverse();
  for (const e of suffixEntries) out.push(e);
}

function buildHunks(lines: readonly DiffLineEntry[], contextLines = MAX_CHUNKS_PER_HUNK_CONTEXT): DiffHunk[] {
  const changedIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].type !== 'equal') changedIndices.push(i);
  }
  if (changedIndices.length === 0) return [];

  const groups: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(lines.length - 1, idx + contextLines);
    const last = groups[groups.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      groups.push({ start, end });
    }
  }

  return groups.map((g) => {
    const slice = lines.slice(g.start, g.end + 1);
    let oldStart = 0;
    let newStart = 0;
    let oldCount = 0;
    let newCount = 0;
    for (const entry of slice) {
      if (entry.oldLineNo !== null) {
        if (oldStart === 0) oldStart = entry.oldLineNo;
        oldCount += 1;
      }
      if (entry.newLineNo !== null) {
        if (newStart === 0) newStart = entry.newLineNo;
        newCount += 1;
      }
    }
    if (oldStart === 0 && g.start > 0) {
      for (let i = g.start - 1; i >= 0; i -= 1) {
        if (lines[i].oldLineNo !== null) {
          oldStart = lines[i].oldLineNo!;
          break;
        }
      }
    }
    if (newStart === 0 && g.start > 0) {
      for (let i = g.start - 1; i >= 0; i -= 1) {
        if (lines[i].newLineNo !== null) {
          newStart = lines[i].newLineNo!;
          break;
        }
      }
    }
    return {
      oldStart,
      oldLines: oldCount,
      newStart,
      newLines: newCount,
      lines: slice,
    };
  });
}

const HEADING_RE = /^#{1,6}\s+(.+?)\s*$/;

function computeSectionChanges(lines: readonly DiffLineEntry[]): SectionDiffSummary[] {
  const order: string[] = [];
  const buckets = new Map<
    string,
    { heading: string; addedLines: number; removedLines: number; unchangedLines: number; headingAdded: boolean; headingRemoved: boolean }
  >();

  let currentHeading = 'Document Preamble';
  const ensure = (heading: string) => {
    let bucket = buckets.get(heading);
    if (!bucket) {
      bucket = {
        heading,
        addedLines: 0,
        removedLines: 0,
        unchangedLines: 0,
        headingAdded: false,
        headingRemoved: false,
      };
      buckets.set(heading, bucket);
      order.push(heading);
    }
    return bucket;
  };

  for (const line of lines) {
    const hm = line.text.match(HEADING_RE);
    if (hm) {
      const nextHeading = hm[1].trim() || 'Untitled Section';
      currentHeading = nextHeading;
      const b = ensure(nextHeading);
      if (line.type === 'add') b.headingAdded = true;
      else if (line.type === 'remove') b.headingRemoved = true;
    }
    const b = ensure(currentHeading);
    if (line.type === 'add') b.addedLines += 1;
    else if (line.type === 'remove') b.removedLines += 1;
    else b.unchangedLines += 1;
  }

  const summaries: SectionDiffSummary[] = [];
  for (const h of order) {
    const b = buckets.get(h)!;
    if (b.addedLines === 0 && b.removedLines === 0 && b.unchangedLines === 0) continue;
    let status: SectionDiffSummary['status'] = 'unchanged';
    if (b.addedLines > 0 || b.removedLines > 0) {
      if (b.headingAdded && b.unchangedLines === 0 && b.removedLines === 0) status = 'added';
      else if (b.headingRemoved && b.unchangedLines === 0 && b.addedLines === 0) status = 'removed';
      else status = 'modified';
    }
    summaries.push({
      heading: b.heading,
      status,
      addedLines: b.addedLines,
      removedLines: b.removedLines,
    });
  }
  return summaries;
}

/**
 * Computes a memory-safe Myers / patience-anchored line diff with unified hunks
 * and markdown section stats. Handles 70k+ line documents without Uint16Array overflow.
 */
export function computeLineDiff(
  fromText: string,
  toText: string,
  options?: { maxEditDistance?: number; contextLines?: number },
): ComputedLineDiff {
  const a = splitNormalizedLines(fromText);
  const b = splitNormalizedLines(toText);
  const maxD = Math.max(64, Math.min(8000, options?.maxEditDistance ?? DEFAULT_MAX_MYERS_EDIT_DISTANCE));
  const flags = { usedPatience: false, usedFallback: false };
  const lines: DiffLineEntry[] = [];

  diffSlice(a, b, 0, 0, lines, maxD, flags);

  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;
  for (const line of lines) {
    if (line.type === 'add') addedLines += 1;
    else if (line.type === 'remove') removedLines += 1;
    else unchangedLines += 1;
  }

  const algorithm: LineDiffAlgorithm = flags.usedFallback
    ? 'chunked-fallback'
    : flags.usedPatience
      ? 'patience-myers'
      : 'myers';

  return {
    lines,
    hunks: buildHunks(lines, options?.contextLines ?? MAX_CHUNKS_PER_HUNK_CONTEXT),
    addedLines,
    removedLines,
    unchangedLines,
    sectionChanges: computeSectionChanges(lines),
    algorithm,
  };
}

/**
 * Computes inline word-level diff segments for highlighting small edits between two lines.
 */
export function computeWordDiff(oldLine: string, newLine: string): WordDiffSegment[] {
  if (oldLine === newLine) {
    return oldLine ? [{ type: 'equal', text: oldLine }] : [];
  }
  const a = oldLine.match(/\S+|\s+/g) ?? [];
  const b = newLine.match(/\S+|\s+/g) ?? [];
  if (a.length + b.length > 600) {
    const out: WordDiffSegment[] = [];
    if (oldLine) out.push({ type: 'remove', text: oldLine });
    if (newLine) out.push({ type: 'add', text: newLine });
    return out;
  }
  const ops = runBoundedMyers(a, b, 300);
  if (!ops) {
    const out: WordDiffSegment[] = [];
    if (oldLine) out.push({ type: 'remove', text: oldLine });
    if (newLine) out.push({ type: 'add', text: newLine });
    return out;
  }
  const merged: WordDiffSegment[] = [];
  for (const op of ops) {
    const text = op.type === 'add' ? b[op.bIdx!] : a[op.aIdx!];
    const last = merged[merged.length - 1];
    if (last && last.type === op.type) {
      last.text += text;
    } else {
      merged.push({ type: op.type, text });
    }
  }
  return merged;
}
