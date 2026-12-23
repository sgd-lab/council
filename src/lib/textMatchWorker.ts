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

function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Dual-seed 32-bit FNV-1a hash producing a compact 16-hex-char 64-bit fingerprint.
 * Deterministic across browsers and Node with zero crypto/async overhead.
 */
export function fnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code >>> 8) ^ (code & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${part1}${part2}`;
}

export function computeNgramHashes(text: string, n = 5): NgramHashResult {
  const size = Math.max(1, Math.min(12, Math.floor(n) || 5));
  const tokens = normalizeTokens(text);
  if (tokens.length === 0) {
    return { n: size, tokenCount: 0, uniqueHashes: [], totalShingles: 0 };
  }
  if (tokens.length < size) {
    const single = fnv1a64Hex(tokens.join(' '));
    return { n: size, tokenCount: tokens.length, uniqueHashes: [single], totalShingles: 1 };
  }
  const unique = new Set<string>();
  const totalShingles = tokens.length - size + 1;
  for (let i = 0; i < totalShingles; i += 1) {
    let shingle = tokens[i];
    for (let j = 1; j < size; j += 1) {
      shingle += ` ${tokens[i + j]}`;
    }
    unique.add(fnv1a64Hex(shingle));
  }
  return {
    n: size,
    tokenCount: tokens.length,
    uniqueHashes: Array.from(unique),
    totalShingles,
  };
}

export function computeNgramOverlap(textA: string, textB: string, n = 5): NgramOverlapResult {
  const a = computeNgramHashes(textA, n);
  const b = computeNgramHashes(textB, n);
  const setA = new Set(a.uniqueHashes);
  const setB = new Set(b.uniqueHashes);
  let shared = 0;
  for (const h of setA) {
    if (setB.has(h)) shared += 1;
  }
  const union = setA.size + setB.size - shared;
  return {
    n: a.n,
    jaccardSimilarity: union > 0 ? shared / union : 0,
    containmentAInB: setA.size > 0 ? shared / setA.size : 0,
    containmentBInA: setB.size > 0 ? shared / setB.size : 0,
    sharedHashCount: shared,
    totalUniqueA: setA.size,
    totalUniqueB: setB.size,
  };
}

export function diffTextLines(before: string, after: string, maxLines = 2500): TextDiffResult {
  const rawA = before ? before.split(/\r?\n/) : [];
  const rawB = after ? after.split(/\r?\n/) : [];
  const cap = Math.max(50, Math.min(10_000, Math.floor(maxLines) || 2500));
  const truncated = rawA.length > cap || rawB.length > cap;
  const a = truncated ? rawA.slice(0, cap) : rawA;
  const b = truncated ? rawB.slice(0, cap) : rawB;

  // Strip common prefix and suffix to keep DP matrix tiny during live editing
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const lines: TextDiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;

  for (let i = 0; i < prefix; i += 1) {
    lines.push({ type: 'equal', text: a[i], oldLine: i + 1, newLine: i + 1 });
    unchangedCount += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const m = midA.length;
  const n = midB.length;

  // Bounded LCS for medium diffs, linear fallback if m*n > 2_000_000 to cap RAM < 8 MB
  if (m > 0 && n > 0 && m * n <= 2_000_000) {
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({
          type: 'equal',
          text: midA[i],
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
        });
        unchangedCount += 1;
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        lines.push({
          type: 'remove',
          text: midA[i],
          oldLine: prefix + i + 1,
          newLine: null,
        });
        removedCount += 1;
        i += 1;
      } else {
        lines.push({
          type: 'add',
          text: midB[j],
          oldLine: null,
          newLine: prefix + j + 1,
        });
        addedCount += 1;
        j += 1;
      }
    }
    while (i < m) {
      lines.push({ type: 'remove', text: midA[i], oldLine: prefix + i + 1, newLine: null });
      removedCount += 1;
      i += 1;
    }
    while (j < n) {
      lines.push({ type: 'add', text: midB[j], oldLine: null, newLine: prefix + j + 1 });
      addedCount += 1;
      j += 1;
    }
  } else {
    for (let i = 0; i < m; i += 1) {
      lines.push({ type: 'remove', text: midA[i], oldLine: prefix + i + 1, newLine: null });
      removedCount += 1;
    }
    for (let j = 0; j < n; j += 1) {
      lines.push({ type: 'add', text: midB[j], oldLine: null, newLine: prefix + j + 1 });
      addedCount += 1;
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    lines.push({ type: 'equal', text: a[oldIdx], oldLine: oldIdx + 1, newLine: newIdx + 1 });
    unchangedCount += 1;
  }

  return { lines, addedCount, removedCount, unchangedCount, truncated };
}

export function scanRegexMatches(
  text: string,
  pattern: string,
  flags = 'gi',
  maxMatches = 500,
  contextChars = 48,
): RegexScanResult {
  if (!pattern) {
    return { matches: [], truncated: false, scannedLength: text.length };
  }
  const safeFlagsSet = new Set(flags.replace(/[^dgimsuvy]/g, '').split(''));
  safeFlagsSet.add('g');
  const compiled = new RegExp(pattern, Array.from(safeFlagsSet).join(''));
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
  function fnv1a64Hex(input) {
    var h1 = 0x811c9dc5;
    var h2 = 0x01000193;
    for (var i = 0; i < input.length; i += 1) {
      var code = input.charCodeAt(i);
      h1 ^= code & 0xff;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (code >>> 8) ^ (code & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
      h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    }
    return ((h1 >>> 0).toString(16).padStart(8, '0')) + ((h2 >>> 0).toString(16).padStart(8, '0'));
  }

  function normalizeTokens(text) {
    return String(text || '').toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim().split(/\\s+/).filter(Boolean);
  }

  function computeNgramHashes(text, n) {
    var size = Math.max(1, Math.min(12, Math.floor(n) || 5));
    var tokens = normalizeTokens(text);
    if (tokens.length === 0) return { n: size, tokenCount: 0, uniqueHashes: [], totalShingles: 0 };
    if (tokens.length < size) {
      return { n: size, tokenCount: tokens.length, uniqueHashes: [fnv1a64Hex(tokens.join(' '))], totalShingles: 1 };
    }
    var unique = new Set();
    var totalShingles = tokens.length - size + 1;
    for (var i = 0; i < totalShingles; i += 1) {
      var shingle = tokens[i];
      for (var j = 1; j < size; j += 1) shingle += ' ' + tokens[i + j];
      unique.add(fnv1a64Hex(shingle));
    }
    return { n: size, tokenCount: tokens.length, uniqueHashes: Array.from(unique), totalShingles: totalShingles };
  }

  function computeNgramOverlap(textA, textB, n) {
    var a = computeNgramHashes(textA, n);
    var b = computeNgramHashes(textB, n);
    var setA = new Set(a.uniqueHashes);
    var setB = new Set(b.uniqueHashes);
    var shared = 0;
    setA.forEach(function(h) { if (setB.has(h)) shared += 1; });
    var union = setA.size + setB.size - shared;
    return {
      n: a.n,
      jaccardSimilarity: union > 0 ? shared / union : 0,
      containmentAInB: setA.size > 0 ? shared / setA.size : 0,
      containmentBInA: setB.size > 0 ? shared / setB.size : 0,
      sharedHashCount: shared,
      totalUniqueA: setA.size,
      totalUniqueB: setB.size
    };
  }

  function diffTextLines(before, after, maxLines) {
    var rawA = before ? String(before).split(/\\r?\\n/) : [];
    var rawB = after ? String(after).split(/\\r?\\n/) : [];
    var cap = Math.max(50, Math.min(10000, Math.floor(maxLines) || 2500));
    var truncated = rawA.length > cap || rawB.length > cap;
    var a = truncated ? rawA.slice(0, cap) : rawA;
    var b = truncated ? rawB.slice(0, cap) : rawB;
    var prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
    var suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
    var lines = [];
    var addedCount = 0, removedCount = 0, unchangedCount = 0;
    for (var p = 0; p < prefix; p += 1) {
      lines.push({ type: 'equal', text: a[p], oldLine: p + 1, newLine: p + 1 });
      unchangedCount += 1;
    }
    var midA = a.slice(prefix, a.length - suffix);
    var midB = b.slice(prefix, b.length - suffix);
    var m = midA.length, n = midB.length;
    if (m > 0 && n > 0 && m * n <= 2000000) {
      var stride = n + 1;
      var dp = new Int32Array((m + 1) * stride);
      for (var i = m - 1; i >= 0; i -= 1) {
        var rowOffset = i * stride, nextRowOffset = (i + 1) * stride;
        for (var j = n - 1; j >= 0; j -= 1) {
          if (midA[i] === midB[j]) dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          else {
            var down = dp[nextRowOffset + j], right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }
      var ai = 0, bj = 0;
      while (ai < m && bj < n) {
        if (midA[ai] === midB[bj]) {
          lines.push({ type: 'equal', text: midA[ai], oldLine: prefix + ai + 1, newLine: prefix + bj + 1 });
          unchangedCount += 1; ai += 1; bj += 1;
        } else if (dp[(ai + 1) * stride + bj] >= dp[ai * stride + (bj + 1)]) {
          lines.push({ type: 'remove', text: midA[ai], oldLine: prefix + ai + 1, newLine: null });
          removedCount += 1; ai += 1;
        } else {
          lines.push({ type: 'add', text: midB[bj], oldLine: null, newLine: prefix + bj + 1 });
          addedCount += 1; bj += 1;
        }
      }
      while (ai < m) { lines.push({ type: 'remove', text: midA[ai], oldLine: prefix + ai + 1, newLine: null }); removedCount += 1; ai += 1; }
      while (bj < n) { lines.push({ type: 'add', text: midB[bj], oldLine: null, newLine: prefix + bj + 1 }); addedCount += 1; bj += 1; }
    } else {
      for (var r = 0; r < m; r += 1) { lines.push({ type: 'remove', text: midA[r], oldLine: prefix + r + 1, newLine: null }); removedCount += 1; }
      for (var c = 0; c < n; c += 1) { lines.push({ type: 'add', text: midB[c], oldLine: null, newLine: prefix + c + 1 }); addedCount += 1; }
    }
    for (var s = 0; s < suffix; s += 1) {
      var oi = a.length - suffix + s, ni = b.length - suffix + s;
      lines.push({ type: 'equal', text: a[oi], oldLine: oi + 1, newLine: ni + 1 });
      unchangedCount += 1;
    }
    return { lines: lines, addedCount: addedCount, removedCount: removedCount, unchangedCount: unchangedCount, truncated: truncated };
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
