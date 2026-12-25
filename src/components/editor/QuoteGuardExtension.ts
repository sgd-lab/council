import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { fnv1a64Hex } from '../../lib/textMatchWorker';
import {
  DEFAULT_QUOTE_GUARD_SETTINGS,
  type AlteredQuoteHit,
  type BorrowedWordingHit,
  type QuoteGuardScanResult,
  type QuoteGuardSettings,
} from '../../council/quoteGuardTypes';

export const QUOTE_GUARD_PLUGIN_KEY = new PluginKey<QuoteGuardPluginState>('councilQuoteGuard');

export const QUOTE_GUARD_SETTINGS_EVENT = 'council:quote-guard-settings';
export const QUOTE_GUARD_RESULT_EVENT = 'council:quote-guard-result';
export const QUOTE_GUARD_JUMP_EVENT = 'council:quote-guard-jump';
export const QUOTE_GUARD_FORCE_SCAN_EVENT = 'council:quote-guard-force-scan';

export interface QuoteGuardSettingsEventDetail {
  sessionId: string;
  settings: QuoteGuardSettings;
}

export interface QuoteGuardResultEventDetail {
  sessionId: string;
  result: QuoteGuardScanResult;
  scanning: boolean;
  error: string | null;
}

export interface QuoteGuardJumpEventDetail {
  sessionId: string;
  kind: 'altered' | 'borrowed';
  hitId: string;
}

export interface QuoteGuardForceScanDetail {
  sessionId: string;
  clearCache?: boolean;
}

// ── Settings & Dismissed Persistence ─────────────────────────────────────────

const SETTINGS_STORAGE_KEY = 'council:quote-guard:settings:v1';
const DISMISSED_STORAGE_PREFIX = 'council:quote-guard:dismissed:';

export function loadQuoteGuardSettings(): QuoteGuardSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_QUOTE_GUARD_SETTINGS };
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_QUOTE_GUARD_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<QuoteGuardSettings>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_QUOTE_GUARD_SETTINGS.enabled,
      minBorrowedWords:
        typeof parsed.minBorrowedWords === 'number' &&
        parsed.minBorrowedWords >= 5 &&
        parsed.minBorrowedWords <= 20
          ? Math.round(parsed.minBorrowedWords)
          : DEFAULT_QUOTE_GUARD_SETTINGS.minBorrowedWords,
      jaccardThreshold:
        typeof parsed.jaccardThreshold === 'number' &&
        parsed.jaccardThreshold >= 0.25 &&
        parsed.jaccardThreshold <= 0.95
          ? parsed.jaccardThreshold
          : DEFAULT_QUOTE_GUARD_SETTINGS.jaccardThreshold,
    };
  } catch {
    return { ...DEFAULT_QUOTE_GUARD_SETTINGS };
  }
}

export function saveQuoteGuardSettings(
  sessionId: string,
  settings: QuoteGuardSettings,
): QuoteGuardSettings {
  const normalized: QuoteGuardSettings = {
    enabled: Boolean(settings.enabled),
    minBorrowedWords: Math.max(5, Math.min(20, Math.round(settings.minBorrowedWords))),
    jaccardThreshold: Math.max(0.25, Math.min(0.95, settings.jaccardThreshold)),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // ignore quota errors
    }
    window.dispatchEvent(
      new CustomEvent<QuoteGuardSettingsEventDetail>(QUOTE_GUARD_SETTINGS_EVENT, {
        detail: { sessionId, settings: normalized },
      }),
    );
  }
  return normalized;
}

export function computeQuoteGuardDismissKey(
  kind: 'altered' | 'borrowed',
  docId: string,
  excerpt: string,
): string {
  const normalized = excerpt.toLowerCase().replace(/\s+/g, ' ').trim();
  return `${kind}:${docId}:${fnv1a64Hex(normalized)}`;
}

export function loadDismissedQuoteGuardKeys(sessionId: string): string[] {
  if (typeof window === 'undefined' || !sessionId) return [];
  try {
    const raw = window.localStorage.getItem(`${DISMISSED_STORAGE_PREFIX}${sessionId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 500)
      : [];
  } catch {
    return [];
  }
}

export function addDismissedQuoteGuardKey(sessionId: string, dismissKey: string): string[] {
  const existing = loadDismissedQuoteGuardKeys(sessionId);
  if (existing.includes(dismissKey)) return existing;
  const next = [...existing, dismissKey].slice(-500);
  if (typeof window !== 'undefined' && sessionId) {
    try {
      window.localStorage.setItem(`${DISMISSED_STORAGE_PREFIX}${sessionId}`, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }
  return next;
}

export function clearDismissedQuoteGuardKeys(sessionId: string): void {
  if (typeof window !== 'undefined' && sessionId) {
    try {
      window.localStorage.removeItem(`${DISMISSED_STORAGE_PREFIX}${sessionId}`);
    } catch {
      // ignore
    }
  }
}

// ── Latest Result Snapshot Bus (Editor <-> QuoteGuardPanel) ──────────────────

const latestResultBySession = new Map<string, QuoteGuardResultEventDetail>();

export function getLatestQuoteGuardResult(sessionId: string): QuoteGuardResultEventDetail | null {
  return latestResultBySession.get(sessionId) ?? null;
}

export function clearQuoteGuardSessionSnapshot(sessionId: string): void {
  if (!sessionId) return;
  latestResultBySession.delete(sessionId);
}

export function publishQuoteGuardResult(detail: QuoteGuardResultEventDetail): void {
  latestResultBySession.set(detail.sessionId, detail);
  // Cap map size to avoid unbounded memory growth across long multi-session runs
  if (latestResultBySession.size > 24) {
    const oldestKey = latestResultBySession.keys().next().value;
    if (oldestKey) latestResultBySession.delete(oldestKey);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<QuoteGuardResultEventDetail>(QUOTE_GUARD_RESULT_EVENT, { detail }),
    );
  }
}

export function requestJumpToQuoteGuardHit(
  sessionId: string,
  kind: 'altered' | 'borrowed',
  hitId: string,
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<QuoteGuardJumpEventDetail>(QUOTE_GUARD_JUMP_EVENT, {
      detail: { sessionId, kind, hitId },
    }),
  );
}

export function requestForceQuoteGuardScan(sessionId: string, clearCache = false): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<QuoteGuardForceScanDetail>(QUOTE_GUARD_FORCE_SCAN_EVENT, {
      detail: { sessionId, clearCache },
    }),
  );
}

// ── Incremental Paragraph Hashing & Batched Scan Cache ───────────────────────

export interface DraftParagraphSlice {
  index: number;
  start: number;
  end: number;
  text: string;
  hash: string;
}

/**
 * Splits markdown into paragraphs with exact UTF-16 character offsets and FNV-1a 64-bit hashes
 * so live typing only re-scans modified paragraphs.
 */
export function splitDraftParagraphsWithHashes(markdown: string): DraftParagraphSlice[] {
  if (!markdown) return [];
  const slices: DraftParagraphSlice[] = [];
  const sepRe = /\n\s*\n/g;
  let lastEnd = 0;
  let idx = 0;
  let match: RegExpExecArray | null;

  while ((match = sepRe.exec(markdown)) !== null) {
    const start = lastEnd;
    const end = match.index;
    const text = markdown.slice(start, end);
    if (text.trim().length > 0) {
      slices.push({
        index: idx,
        start,
        end,
        text,
        hash: fnv1a64Hex(text),
      });
      idx += 1;
    }
    lastEnd = match.index + match[0].length;
  }

  if (lastEnd < markdown.length) {
    const text = markdown.slice(lastEnd);
    if (text.trim().length > 0) {
      slices.push({
        index: idx,
        start: lastEnd,
        end: markdown.length,
        text,
        hash: fnv1a64Hex(text),
      });
    }
  }

  return slices;
}

interface CachedParagraphHits {
  alteredQuotes: AlteredQuoteHit[];
  borrowedSpans: BorrowedWordingHit[];
}

const MAX_PARAGRAPH_CACHE_ENTRIES = 260;

/**
 * Bounded LRU incremental paragraph cache.
 * Keyed by `(sessionId, minBorrowedWords, jaccardThreshold, paragraphHash)`.
 */
export class IncrementalQuoteGuardCache {
  private readonly map = new Map<string, CachedParagraphHits>();

  private makeKey(
    sessionId: string,
    settings: QuoteGuardSettings,
    paraHash: string,
  ): string {
    return `${sessionId}|${settings.minBorrowedWords}|${settings.jaccardThreshold}|${paraHash}`;
  }

  get(
    sessionId: string,
    settings: QuoteGuardSettings,
    paraHash: string,
  ): CachedParagraphHits | null {
    const key = this.makeKey(sessionId, settings, paraHash);
    const hit = this.map.get(key);
    if (!hit) return null;
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(
    sessionId: string,
    settings: QuoteGuardSettings,
    paraHash: string,
    value: CachedParagraphHits,
  ): void {
    const key = this.makeKey(sessionId, settings, paraHash);
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > MAX_PARAGRAPH_CACHE_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clearForSession(sessionId: string): void {
    const prefix = `${sessionId}|`;
    for (const key of this.map.keys()) {
      if (key.startsWith(prefix)) {
        this.map.delete(key);
      }
    }
  }

  clear(): void {
    this.map.clear();
  }
}

export interface RebasedIncrementalScanPlan {
  paragraphs: DraftParagraphSlice[];
  dirtyParagraphs: DraftParagraphSlice[];
  /** Concatenated dirty paragraphs separated by `\n\n` with offsets mapped back to each dirty paragraph. */
  dirtyBatchText: string;
  dirtyBatchOffsets: Array<{ paragraph: DraftParagraphSlice; batchStart: number; batchEnd: number }>;
}

export function buildIncrementalScanPlan(
  markdown: string,
  sessionId: string,
  settings: QuoteGuardSettings,
  cache: IncrementalQuoteGuardCache,
): RebasedIncrementalScanPlan {
  const paragraphs = splitDraftParagraphsWithHashes(markdown);
  const dirtyParagraphs: DraftParagraphSlice[] = [];
  const dirtyBatchOffsets: RebasedIncrementalScanPlan['dirtyBatchOffsets'] = [];
  const batchParts: string[] = [];
  let cursor = 0;

  for (const para of paragraphs) {
    if (cache.get(sessionId, settings, para.hash)) continue;
    dirtyParagraphs.push(para);
    const batchStart = cursor;
    const batchEnd = cursor + para.text.length;
    dirtyBatchOffsets.push({ paragraph: para, batchStart, batchEnd });
    batchParts.push(para.text);
    cursor = batchEnd + 2; // '\n\n'
  }

  return {
    paragraphs,
    dirtyParagraphs,
    dirtyBatchText: batchParts.join('\n\n'),
    dirtyBatchOffsets,
  };
}

/**
 * Distributes batched scan results back into each dirty paragraph's cache entry (with paragraph-relative offsets)
 * and assembles the full document-rebased hit lists.
 */
export function mergeIncrementalScanResults(
  plan: RebasedIncrementalScanPlan,
  batchResult: QuoteGuardScanResult | null,
  sessionId: string,
  settings: QuoteGuardSettings,
  cache: IncrementalQuoteGuardCache,
  dismissedKeys: ReadonlySet<string>,
): { alteredQuotes: AlteredQuoteHit[]; borrowedSpans: BorrowedWordingHit[] } {
  if (batchResult && plan.dirtyBatchOffsets.length > 0) {
    for (const slot of plan.dirtyBatchOffsets) {
      const paraAltered: AlteredQuoteHit[] = [];
      for (const hit of batchResult.alteredQuotes) {
        if (hit.from >= slot.batchStart && hit.from < slot.batchEnd) {
          paraAltered.push({
            ...hit,
            from: Math.max(0, hit.from - slot.batchStart),
            to: Math.max(0, Math.min(slot.paragraph.text.length, hit.to - slot.batchStart)),
            innerFrom: Math.max(0, hit.innerFrom - slot.batchStart),
            innerTo: Math.max(0, Math.min(slot.paragraph.text.length, hit.innerTo - slot.batchStart)),
          });
        }
      }

      const paraBorrowed: BorrowedWordingHit[] = [];
      for (const hit of batchResult.borrowedSpans) {
        if (hit.from >= slot.batchStart && hit.from < slot.batchEnd) {
          paraBorrowed.push({
            ...hit,
            from: Math.max(0, hit.from - slot.batchStart),
            to: Math.max(0, Math.min(slot.paragraph.text.length, hit.to - slot.batchStart)),
          });
        }
      }

      cache.set(sessionId, settings, slot.paragraph.hash, {
        alteredQuotes: paraAltered,
        borrowedSpans: paraBorrowed,
      });
    }
  }

  const allAltered: AlteredQuoteHit[] = [];
  const allBorrowed: BorrowedWordingHit[] = [];

  for (const para of plan.paragraphs) {
    const cached = cache.get(sessionId, settings, para.hash);
    if (!cached) continue;

    for (const hit of cached.alteredQuotes) {
      const dKey = computeQuoteGuardDismissKey('altered', hit.docId, hit.draftQuote);
      if (dismissedKeys.has(dKey)) continue;
      const absFrom = para.start + hit.from;
      const absTo = para.start + hit.to;
      allAltered.push({
        ...hit,
        id: `aq-${allAltered.length + 1}-${absFrom}-${absTo}`,
        from: absFrom,
        to: absTo,
        innerFrom: para.start + hit.innerFrom,
        innerTo: para.start + hit.innerTo,
      });
    }

    for (const hit of cached.borrowedSpans) {
      const dKey = computeQuoteGuardDismissKey('borrowed', hit.docId, hit.draftExcerpt);
      if (dismissedKeys.has(dKey)) continue;
      const absFrom = para.start + hit.from;
      const absTo = para.start + hit.to;
      allBorrowed.push({
        ...hit,
        id: `bw-${allBorrowed.length + 1}-${absFrom}-${absTo}`,
        from: absFrom,
        to: absTo,
      });
    }
  }

  return { alteredQuotes: allAltered, borrowedSpans: allBorrowed };
}

// ── ProseMirror Document Range Resolver & DecorationSet Plugin ───────────────

export interface QuoteGuardPluginState {
  alteredQuotes: ReadonlyArray<AlteredQuoteHit>;
  borrowedSpans: ReadonlyArray<BorrowedWordingHit>;
  alteredMap: ReadonlyMap<string, AlteredQuoteHit>;
  borrowedMap: ReadonlyMap<string, BorrowedWordingHit>;
  decorations: DecorationSet;
}

interface QuoteGuardPluginMeta {
  alteredQuotes: ReadonlyArray<AlteredQuoteHit>;
  borrowedSpans: ReadonlyArray<BorrowedWordingHit>;
}

interface CharPosEntry {
  pmFrom: number;
  pmTo: number;
}

interface IndexedTextblock {
  blockText: string;
  normalizedText: string;
  normToOrigIdx: number[];
  charMap: CharPosEntry[];
  isBlockquote: boolean;
}

function indexDocTextblocks(doc: ProseMirrorNode): IndexedTextblock[] {
  const blocks: IndexedTextblock[] = [];

  const walk = (node: ProseMirrorNode, pos: number, inBlockquote: boolean) => {
    const nextBq = inBlockquote || node.type.name === 'blockquote';
    if (node.isTextblock && node.type.name !== 'codeBlock') {
      let blockText = '';
      const charMap: CharPosEntry[] = [];
      const contentStart = pos + 1;

      node.forEach((child, offset) => {
        const childPos = contentStart + offset;
        if (child.isText && child.text) {
          for (let i = 0; i < child.text.length; i += 1) {
            blockText += child.text[i];
            charMap.push({ pmFrom: childPos + i, pmTo: childPos + i + 1 });
          }
        } else if (child.isLeaf) {
          blockText += ' ';
          charMap.push({ pmFrom: childPos, pmTo: childPos + child.nodeSize });
        }
      });

      if (blockText.trim().length > 0) {
        // Build whitespace-collapsed lowercase view with exact index mapping back to `blockText`
        let normalizedText = '';
        const normToOrigIdx: number[] = [];
        let prevWasWs = false;
        for (let i = 0; i < blockText.length; i += 1) {
          const ch = blockText[i];
          const isWs = /\s/.test(ch);
          if (isWs) {
            if (!prevWasWs && normalizedText.length > 0) {
              normalizedText += ' ';
              normToOrigIdx.push(i);
            }
            prevWasWs = true;
          } else {
            const folded = ch === '“' || ch === '”' ? '"' : ch === '‘' || ch === '’' ? "'" : ch.toLowerCase();
            normalizedText += folded;
            normToOrigIdx.push(i);
            prevWasWs = false;
          }
        }

        blocks.push({
          blockText,
          normalizedText: normalizedText.trimEnd(),
          normToOrigIdx,
          charMap,
          isBlockquote: nextBq,
        });
      }
      return;
    }

    node.forEach((child, offset) => {
      walk(child, pos + 1 + offset, nextBq);
    });
  };

  doc.forEach((child, offset) => {
    walk(child, offset, false);
  });

  return blocks;
}

function normalizeNeedle(text: string): string {
  return text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function findTextRangeInBlocks(
  blocks: ReadonlyArray<IndexedTextblock>,
  needleRaw: string,
  preferBlockquote = false,
  occupied?: ReadonlyArray<{ from: number; to: number }>,
): { from: number; to: number; outerFrom: number; outerTo: number } | null {
  const needle = normalizeNeedle(needleRaw);
  if (needle.length < 6) return null;

  const orderedBlocks = preferBlockquote
    ? [...blocks.filter((b) => b.isBlockquote), ...blocks.filter((b) => !b.isBlockquote)]
    : blocks;

  for (const block of orderedBlocks) {
    let searchFrom = 0;
    while (searchFrom < block.normalizedText.length) {
      const normIdx = block.normalizedText.indexOf(needle, searchFrom);
      if (normIdx < 0) break;
      searchFrom = normIdx + 1;

      const normEndIdx = normIdx + needle.length - 1;
      const origStart = block.normToOrigIdx[normIdx];
      const origEnd = block.normToOrigIdx[normEndIdx];
      if (origStart === undefined || origEnd === undefined) continue;

      const startEntry = block.charMap[origStart];
      const endEntry = block.charMap[origEnd];
      if (!startEntry || !endEntry || startEntry.pmFrom >= endEntry.pmTo) continue;

      if (occupied && occupied.some((r) => startEntry.pmFrom < r.to && endEntry.pmTo > r.from)) {
        continue;
      }

      // Detect immediate surrounding straight/smart quotes for "Convert to Paraphrase"
      let outerFrom = startEntry.pmFrom;
      let outerTo = endEntry.pmTo;
      const prevChar = origStart > 0 ? block.blockText[origStart - 1] : '';
      const nextChar = origEnd + 1 < block.blockText.length ? block.blockText[origEnd + 1] : '';
      if ((prevChar === '"' || prevChar === '“') && (nextChar === '"' || nextChar === '”')) {
        outerFrom = block.charMap[origStart - 1]?.pmFrom ?? outerFrom;
        outerTo = block.charMap[origEnd + 1]?.pmTo ?? outerTo;
      }

      return {
        from: startEntry.pmFrom,
        to: endEntry.pmTo,
        outerFrom,
        outerTo,
      };
    }
  }

  return null;
}

export interface ResolvedAlteredQuoteRange {
  hit: AlteredQuoteHit;
  from: number;
  to: number;
  outerFrom: number;
  outerTo: number;
}

export interface ResolvedBorrowedRange {
  hit: BorrowedWordingHit;
  from: number;
  to: number;
}

export function resolveAlteredQuoteRangesInDoc(
  doc: ProseMirrorNode,
  hits: ReadonlyArray<AlteredQuoteHit>,
): ResolvedAlteredQuoteRange[] {
  if (hits.length === 0) return [];
  const blocks = indexDocTextblocks(doc);
  const resolved: ResolvedAlteredQuoteRange[] = [];
  const occupied: Array<{ from: number; to: number }> = [];
  for (const hit of hits) {
    const match = findTextRangeInBlocks(blocks, hit.draftQuote, hit.quoteKind === 'blockquote', occupied);
    if (match) {
      occupied.push({ from: match.from, to: match.to });
      resolved.push({ hit, ...match });
    }
  }
  return resolved;
}

export function resolveBorrowedWordingRangesInDoc(
  doc: ProseMirrorNode,
  hits: ReadonlyArray<BorrowedWordingHit>,
): ResolvedBorrowedRange[] {
  if (hits.length === 0) return [];
  const blocks = indexDocTextblocks(doc);
  const resolved: ResolvedBorrowedRange[] = [];
  const occupied: Array<{ from: number; to: number }> = [];
  for (const hit of hits) {
    const match = findTextRangeInBlocks(blocks, hit.draftExcerpt, false, occupied);
    if (match) {
      occupied.push({ from: match.from, to: match.to });
      resolved.push({ hit, from: match.from, to: match.to });
    }
  }
  return resolved;
}

function buildQuoteGuardDecorationSet(
  doc: ProseMirrorNode,
  alteredQuotes: ReadonlyArray<AlteredQuoteHit>,
  borrowedSpans: ReadonlyArray<BorrowedWordingHit>,
): DecorationSet {
  if (alteredQuotes.length === 0 && borrowedSpans.length === 0) {
    return DecorationSet.empty;
  }

  const blocks = indexDocTextblocks(doc);
  const decorations: Decoration[] = [];
  const occupied: Array<{ from: number; to: number }> = [];

  for (const hit of alteredQuotes) {
    const match = findTextRangeInBlocks(blocks, hit.draftQuote, hit.quoteKind === 'blockquote', occupied);
    if (!match) continue;
    occupied.push({ from: match.from, to: match.to });
    decorations.push(
      Decoration.inline(match.from, match.to, {
        class: 'council-quote-altered',
        'data-quote-guard-kind': 'altered',
        'data-quote-guard-id': hit.id,
        title: `Altered quote (${hit.changeSummary}) — ${hit.citationLabel}`,
      }),
    );
  }

  for (const hit of borrowedSpans) {
    const match = findTextRangeInBlocks(blocks, hit.draftExcerpt, false, occupied);
    if (!match) continue;
    occupied.push({ from: match.from, to: match.to });
    decorations.push(
      Decoration.inline(match.from, match.to, {
        class: 'council-borrowed-wording',
        'data-quote-guard-kind': 'borrowed',
        'data-quote-guard-id': hit.id,
        title: `Possible unquoted borrowed wording (${hit.sharedWordCount} words, ${hit.overlapPct}% overlap) — ${hit.citationLabel}`,
      }),
    );
  }

  if (decorations.length === 0) return DecorationSet.empty;
  return DecorationSet.create(doc, decorations);
}

/**
 * Updates Quote Guard ProseMirror decorations with `addToHistory: false` so undo/redo is untouched.
 */
export function dispatchQuoteGuardHits(
  editor: Editor | null,
  alteredQuotes: ReadonlyArray<AlteredQuoteHit>,
  borrowedSpans: ReadonlyArray<BorrowedWordingHit>,
): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr
    .setMeta(QUOTE_GUARD_PLUGIN_KEY, {
      alteredQuotes,
      borrowedSpans,
    } satisfies QuoteGuardPluginMeta)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

export interface QuoteGuardExtensionOptions {
  onSelectAlteredQuote?: (hit: AlteredQuoteHit, anchorRect: DOMRect) => void;
  onSelectBorrowedWording?: (hit: BorrowedWordingHit, anchorRect: DOMRect) => void;
}

export const QuoteGuardExtension = Extension.create<QuoteGuardExtensionOptions>({
  name: 'quoteGuard',

  addOptions() {
    return {
      onSelectAlteredQuote: undefined,
      onSelectBorrowedWording: undefined,
    };
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options;

    return [
      new Plugin<QuoteGuardPluginState>({
        key: QUOTE_GUARD_PLUGIN_KEY,
        state: {
          init: () => ({
            alteredQuotes: [],
            borrowedSpans: [],
            alteredMap: new Map(),
            borrowedMap: new Map(),
            decorations: DecorationSet.empty,
          }),
          apply: (tr, prevState, _oldState, newState) => {
            const meta = tr.getMeta(QUOTE_GUARD_PLUGIN_KEY) as QuoteGuardPluginMeta | undefined;
            if (meta) {
              return {
                alteredQuotes: meta.alteredQuotes,
                borrowedSpans: meta.borrowedSpans,
                alteredMap: new Map(meta.alteredQuotes.map((h) => [h.id, h])),
                borrowedMap: new Map(meta.borrowedSpans.map((h) => [h.id, h])),
                decorations: buildQuoteGuardDecorationSet(
                  newState.doc,
                  meta.alteredQuotes,
                  meta.borrowedSpans,
                ),
              };
            }
            if (tr.docChanged && prevState.decorations !== DecorationSet.empty) {
              return {
                ...prevState,
                decorations: prevState.decorations.map(tr.mapping, newState.doc),
              };
            }
            return prevState;
          },
        },
        props: {
          decorations(state) {
            return QUOTE_GUARD_PLUGIN_KEY.getState(state)?.decorations ?? DecorationSet.empty;
          },
          handleDOMEvents: {
            click: (view, event) => {
              const target = event.target as HTMLElement | null;
              const span = target?.closest?.('[data-quote-guard-id]') as HTMLElement | null;
              if (!span) return false;
              const kind = span.getAttribute('data-quote-guard-kind');
              const id = span.getAttribute('data-quote-guard-id');
              if (!id || !kind) return false;

              const pluginState = QUOTE_GUARD_PLUGIN_KEY.getState(view.state);
              if (!pluginState) return false;

              if (kind === 'altered') {
                const hit = pluginState.alteredMap.get(id);
                if (!hit) return false;
                extensionOptions.onSelectAlteredQuote?.(hit, span.getBoundingClientRect());
                return false;
              }
              if (kind === 'borrowed') {
                const hit = pluginState.borrowedMap.get(id);
                if (!hit) return false;
                extensionOptions.onSelectBorrowedWording?.(hit, span.getBoundingClientRect());
                return false;
              }
              return false;
            },
          },
        },
        view() {
          return {
            destroy() {
              // No retained timers or document strings in plugin closure
            },
          };
        },
      }),
    ];
  },
});
