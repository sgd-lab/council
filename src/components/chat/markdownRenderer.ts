/**
 * LRU-cached HAST markdown renderer supporting GFM tables/lists/strikethrough,
 * KaTeX math (`$...$`, `$$...$$`), safe URL transformation, and citation link preservation.
 *
 * Cache budget:
 * - MAX_CACHED_CHARS = 500_000
 * - ENTRY_OVERHEAD_CHARS = 200
 * - Entries whose size exceeds MAX_CACHED_CHARS / 4 (125_000) are skipped so one huge
 *   message never evicts the rest of the timeline cache.
 */

import type { Element, Nodes, Root } from 'hast';
import { toJsxRuntime, type Components } from 'hast-util-to-jsx-runtime';
import { urlAttributes } from 'html-url-attributes';
import type { ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

export const MAX_CACHED_CHARS = 500_000;
export const ENTRY_OVERHEAD_CHARS = 200;
export const MAX_CACHEABLE_ENTRY_CHARS = MAX_CACHED_CHARS / 4; // 125_000
const MAX_STREAM_BLOCK_CHARS = 200_000;
const MAX_CACHEABLE_STREAM_BLOCK_CHARS = MAX_STREAM_BLOCK_CHARS / 4; // 50_000

export type MarkdownUrlTransform = (url: string, key: string, node: Element) => string;

export interface MarkdownParseOptions {
  readonly gfm?: boolean;
  readonly math?: boolean;
  readonly preserveCitations?: boolean;
}

export interface RenderedMarkdownEntry {
  readonly key: string;
  readonly tree: Root;
  readonly fromCache: boolean;
  readonly mathPending?: boolean;
  element?: ReactElement;
}

export interface SplitMarkdownBlocks {
  readonly stableBlocks: string[];
  readonly activeTail: string;
}

export interface StreamedMarkdownResult {
  readonly stableEntries: RenderedMarkdownEntry[];
  readonly tailEntry: RenderedMarkdownEntry;
}

export interface MarkdownRendererOptions {
  readonly markdown?: MarkdownParseOptions;
  readonly components?: Partial<Components>;
  readonly urlTransform?: MarkdownUrlTransform;
}

interface FrozenHastProcessor {
  parse(source: string): unknown;
  runSync(tree: unknown): unknown;
}

const cache = new Map<string, RenderedMarkdownEntry>();
let cachedChars = 0;
let cacheHits = 0;
let cacheMisses = 0;
let nextRendererId = 0;

// Dedicated LRU cache for immutable completed blocks during active streaming.
// Kept separate from the main 500k message cache so streaming prefixes never evict chat history.
const streamBlockCache = new Map<string, RenderedMarkdownEntry>();
let streamBlockCachedChars = 0;

const frozenProcessors = new Map<string, FrozenHastProcessor>();

type RemarkMathPlugin = typeof import('remark-math')['default'];
type RehypeKatexPlugin = typeof import('rehype-katex')['default'];

interface LoadedMathPlugins {
  readonly remarkMath: RemarkMathPlugin;
  readonly rehypeKatex: RehypeKatexPlugin;
}

let loadedMathPlugins: LoadedMathPlugins | null = null;
let mathLoadPromise: Promise<boolean> | null = null;

export function isKatexLoaded(): boolean {
  return loadedMathPlugins !== null;
}

/**
 * Lazily loads `remark-math`, `rehype-katex` (which bundles KaTeX), and KaTeX CSS
 * only when math delimiters are actually encountered. Non-math sessions never pay
 * the ~506 KB KaTeX bundle cost.
 */
export function ensureKatexLoaded(): Promise<boolean> {
  if (loadedMathPlugins) return Promise.resolve(true);
  if (!mathLoadPromise) {
    mathLoadPromise = Promise.all([
      import('remark-math'),
      import('rehype-katex'),
      typeof document !== 'undefined' ? import('katex/dist/katex.min.css') : Promise.resolve(null),
    ])
      .then(([remarkMathMod, rehypeKatexMod]) => {
        loadedMathPlugins = {
          remarkMath: (remarkMathMod.default ?? remarkMathMod) as RemarkMathPlugin,
          rehypeKatex: (rehypeKatexMod.default ?? rehypeKatexMod) as RehypeKatexPlugin,
        };
        frozenProcessors.delete('0:1');
        frozenProcessors.delete('1:1');
        return true;
      })
      .catch(() => {
        mathLoadPromise = null;
        return false;
      });
  }
  return mathLoadPromise;
}

function getFrozenProcessor(gfm: boolean, math: boolean): FrozenHastProcessor {
  const effectiveMath = math && loadedMathPlugins !== null;
  const key = `${gfm ? 1 : 0}:${effectiveMath ? 1 : 0}`;
  const existing = frozenProcessors.get(key);
  if (existing) return existing;

  let proc: FrozenHastProcessor;
  if (gfm && effectiveMath && loadedMathPlugins) {
    proc = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(loadedMathPlugins.remarkMath)
      .use(remarkRehype, { allowDangerousHtml: false })
      .use(loadedMathPlugins.rehypeKatex, { strict: false, throwOnError: false })
      .freeze() as unknown as FrozenHastProcessor;
  } else if (gfm) {
    proc = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkRehype, { allowDangerousHtml: false })
      .freeze() as unknown as FrozenHastProcessor;
  } else if (effectiveMath && loadedMathPlugins) {
    proc = unified()
      .use(remarkParse)
      .use(loadedMathPlugins.remarkMath)
      .use(remarkRehype, { allowDangerousHtml: false })
      .use(loadedMathPlugins.rehypeKatex, { strict: false, throwOnError: false })
      .freeze() as unknown as FrozenHastProcessor;
  } else {
    proc = unified()
      .use(remarkParse)
      .use(remarkRehype, { allowDangerousHtml: false })
      .freeze() as unknown as FrozenHastProcessor;
  }

  frozenProcessors.set(key, proc);
  return proc;
}

export function hasMathDelimiters(source: string): boolean {
  return source.includes('$') || source.includes('\\(') || source.includes('\\[');
}

function hasGfmSyntax(source: string): boolean {
  return (
    source.includes('|') ||
    source.includes('~') ||
    source.includes('http') ||
    source.includes('www.') ||
    source.includes('@') ||
    source.includes('[ ]') ||
    source.includes('[x]') ||
    source.includes('[X]') ||
    source.includes('[^')
  );
}

const REF_DEF_RE = /^[ \t]{0,3}\[[^\]]+\]:/m;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/;
const INDENTED_START_RE = /^(?: {2,}|\t)/;
const ORDERED_LIST_START_RE = /^\d+[.)]\s/;

/**
 * Splits a streaming markdown document into immutable completed top-level blocks
 * and the still-growing active tail block. Respects fenced code blocks, display
 * math (`$$`), ordered list continuations, blockquotes, and reference definitions.
 */
export function splitStableMarkdownBlocks(source: string): SplitMarkdownBlocks {
  if (!source) return { stableBlocks: [], activeTail: '' };
  const normalized = source.includes('\r') ? source.replace(/\r\n?/g, '\n') : source;
  if (!normalized.includes('\n\n')) {
    return { stableBlocks: [], activeTail: source };
  }
  if (REF_DEF_RE.test(normalized)) {
    return { stableBlocks: [], activeTail: source };
  }

  const lines = normalized.split('\n');
  const rawBlocks: string[] = [];
  let currentLines: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let inDisplayMath = false;

  const flushCurrent = () => {
    if (currentLines.length > 0) {
      rawBlocks.push(currentLines.join('\n'));
      currentLines = [];
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (fenceChar !== null) {
      currentLines.push(line);
      if (trimmed.length >= fenceLen && trimmed.startsWith(fenceChar.repeat(fenceLen))) {
        let onlyFence = true;
        for (let k = 0; k < trimmed.length; k += 1) {
          if (trimmed[k] !== fenceChar) {
            onlyFence = false;
            break;
          }
        }
        if (onlyFence) {
          fenceChar = null;
          fenceLen = 0;
        }
      }
      continue;
    }

    if (inDisplayMath) {
      currentLines.push(line);
      if (trimmed === '$$' || trimmed.endsWith('$$')) {
        inDisplayMath = false;
      }
      continue;
    }

    if (trimmed.length === 0) {
      flushCurrent();
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const ch = marker[0] as '`' | '~';
      // Backtick info strings cannot contain backticks (CommonMark spec)
      if (ch === '~' || !line.slice(fenceMatch[0].length).includes('`')) {
        fenceChar = ch;
        fenceLen = marker.length;
      }
      currentLines.push(line);
      continue;
    }

    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2);
      if (!rest.includes('$$')) {
        inDisplayMath = true;
      }
      currentLines.push(line);
      continue;
    }

    currentLines.push(line);
  }
  flushCurrent();

  if (rawBlocks.length <= 1) {
    return { stableBlocks: [], activeTail: source };
  }

  // Merge blocks that may continue the preceding block (indented paragraphs, ordered lists, blockquotes).
  const mergedBlocks: string[] = [rawBlocks[0]!];
  for (let i = 1; i < rawBlocks.length; i += 1) {
    const block = rawBlocks[i]!;
    const prev = mergedBlocks[mergedBlocks.length - 1]!;
    const prevTrimmedEnd = prev.trimEnd();
    const shouldMerge =
      INDENTED_START_RE.test(block) ||
      ORDERED_LIST_START_RE.test(block) ||
      (block.startsWith('>') && prevTrimmedEnd.slice(prevTrimmedEnd.lastIndexOf('\n') + 1).trimStart().startsWith('>'));

    if (shouldMerge) {
      mergedBlocks[mergedBlocks.length - 1] = `${prev}\n\n${block}`;
    } else {
      mergedBlocks.push(block);
    }
  }

  if (mergedBlocks.length <= 1) {
    return { stableBlocks: [], activeTail: source };
  }

  return {
    stableBlocks: mergedBlocks.slice(0, -1),
    activeTail: mergedBlocks[mergedBlocks.length - 1]!,
  };
}

function entrySize(key: string): number {
  return key.length + ENTRY_OVERHEAD_CHARS;
}

function remember(key: string, entry: RenderedMarkdownEntry): boolean {
  const size = entrySize(key);
  if (size > MAX_CACHEABLE_ENTRY_CHARS) {
    return false;
  }
  if (cache.has(key)) {
    const existing = cache.get(key)!;
    cache.delete(key);
    cache.set(key, existing);
    return true;
  }
  cache.set(key, entry);
  cachedChars += size;
  for (const oldest of cache.keys()) {
    if (cachedChars <= MAX_CACHED_CHARS) break;
    cache.delete(oldest);
    cachedChars -= entrySize(oldest);
  }
  return true;
}

function rememberStreamBlock(key: string, entry: RenderedMarkdownEntry): void {
  const size = entrySize(key);
  if (size > MAX_CACHEABLE_STREAM_BLOCK_CHARS) return;
  if (streamBlockCache.has(key)) {
    const existing = streamBlockCache.get(key)!;
    streamBlockCache.delete(key);
    streamBlockCache.set(key, existing);
    return;
  }
  streamBlockCache.set(key, entry);
  streamBlockCachedChars += size;
  for (const oldest of streamBlockCache.keys()) {
    if (streamBlockCachedChars <= MAX_STREAM_BLOCK_CHARS) break;
    streamBlockCache.delete(oldest);
    streamBlockCachedChars -= entrySize(oldest);
  }
}

export function getMarkdownCacheStats(): {
  readonly entries: number;
  readonly cachedChars: number;
  readonly maxCachedChars: number;
  readonly maxEntryChars: number;
  readonly hits: number;
  readonly misses: number;
} {
  return {
    entries: cache.size,
    cachedChars,
    maxCachedChars: MAX_CACHED_CHARS,
    maxEntryChars: MAX_CACHEABLE_ENTRY_CHARS,
    hits: cacheHits,
    misses: cacheMisses,
  };
}

export function clearMarkdownCache(): void {
  cache.clear();
  cachedChars = 0;
  cacheHits = 0;
  cacheMisses = 0;
  streamBlockCache.clear();
  streamBlockCachedChars = 0;
}

/**
 * Default URL sanitizer that preserves Council citation anchors (`#cite-...`, `#ev-...`),
 * safe web protocols (`http:`, `https:`, `mailto:`), and rejects `javascript:` / `vbscript:` / `data:`.
 */
export function defaultMarkdownUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('#')) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed, 'https://council.local');
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return trimmed;
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * Converts standalone Council citation markers like `[E1]` or `[E12]` into markdown links
 * (`[E1](#citation-E1)`) outside fenced code blocks and inline code so HAST preserves
 * interactive citation anchors.
 */
export function preserveCouncilCitationLinks(markdown: string): string {
  if (!markdown.includes('[E') && !markdown.includes('[e')) return markdown;
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment; // code block or inline code
      return segment.replace(/\[(E\d+)\](?!\()/gi, (_, id: string) => `[${id.toUpperCase()}](#citation-${id.toUpperCase()})`);
    })
    .join('');
}

function buildHastTree(
  source: string,
  options: MarkdownParseOptions,
): { tree: Root; mathPending: boolean } {
  const preprocessed =
    options.preserveCitations !== false ? preserveCouncilCitationLinks(source) : source;
  const gfm = options.gfm !== false && hasGfmSyntax(preprocessed);
  // Skip remarkMath + rehypeKatex when no math delimiters exist in the text,
  // or fall back to sync non-math parse while KaTeX is loading asynchronously.
  const wantMath = options.math !== false && hasMathDelimiters(preprocessed);
  const useMath = wantMath && loadedMathPlugins !== null;
  const mathPending = wantMath && !useMath;
  const proc = getFrozenProcessor(gfm, useMath);
  return { tree: proc.runSync(proc.parse(preprocessed)) as Root, mathPending };
}

/**
 * Creates a reusable HAST markdown renderer backed by the shared 500,000-char LRU cache.
 */
export function createMarkdownRenderer({
  markdown = { gfm: true, math: true, preserveCitations: true },
  components = {},
  urlTransform = defaultMarkdownUrlTransform,
}: MarkdownRendererOptions = {}) {
  const keyPrefix = `${nextRendererId++}\u0000`;

  const applyUrlTransform = (node: Nodes) => {
    if (!('children' in node)) return;
    for (const child of node.children) {
      if (child.type !== 'element') continue;
      const props = child.properties;
      if (props) {
        for (const attr in props) {
          if (!Object.hasOwn(urlAttributes, attr)) continue;
          const allowedTags = urlAttributes[attr];
          if (allowedTags === null || allowedTags?.includes(child.tagName)) {
            props[attr] = urlTransform(String(props[attr] ?? ''), attr, child);
          }
        }
      }
      applyUrlTransform(child);
    }
  };

  const renderTreeToJsx = (tree: Root): ReactElement =>
    toJsxRuntime(tree, {
      Fragment,
      components,
      ignoreInvalidStyle: true,
      jsx,
      jsxs,
      passKeys: true,
      passNode: false,
    });

  const parse = (text: string, offset = 0): RenderedMarkdownEntry => {
    const key = `${keyPrefix}${offset}\u0000${text}`;
    const existing = cache.get(key);
    if (existing !== undefined) {
      cache.delete(key);
      cache.set(key, existing);
      cacheHits += 1;
      return { ...existing, fromCache: true };
    }
    cacheMisses += 1;
    const { tree, mathPending } = buildHastTree(text, markdown);
    applyUrlTransform(tree);
    return { key, tree, fromCache: false, mathPending };
  };

  const parseStreaming = (text: string): StreamedMarkdownResult => {
    const { stableBlocks, activeTail } = splitStableMarkdownBlocks(text);
    const stableEntries: RenderedMarkdownEntry[] = new Array(stableBlocks.length);

    for (let i = 0; i < stableBlocks.length; i += 1) {
      const block = stableBlocks[i]!;
      const blockKey = `${keyPrefix}sb\u0000${block}`;
      const existing = streamBlockCache.get(blockKey);
      if (existing !== undefined) {
        streamBlockCache.delete(blockKey);
        streamBlockCache.set(blockKey, existing);
        stableEntries[i] = existing;
      } else {
        const { tree, mathPending } = buildHastTree(block, markdown);
        applyUrlTransform(tree);
        const created: RenderedMarkdownEntry = { key: blockKey, tree, fromCache: false, mathPending };
        if (!mathPending) {
          rememberStreamBlock(blockKey, created);
        }
        stableEntries[i] = created;
      }
    }

    const { tree: tailTree, mathPending: tailMathPending } = buildHastTree(activeTail, markdown);
    applyUrlTransform(tailTree);
    const tailEntry: RenderedMarkdownEntry = {
      key: `${keyPrefix}tail\u0000${activeTail.length}`,
      tree: tailTree,
      fromCache: false,
      mathPending: tailMathPending,
    };

    return { stableEntries, tailEntry };
  };

  const element = (entry: RenderedMarkdownEntry): ReactElement => {
    const target = cache.get(entry.key) ?? entry;
    const rendered = target.element ?? renderTreeToJsx(target.tree);
    target.element = rendered;
    return rendered;
  };

  const elementStreaming = (streamed: StreamedMarkdownResult): ReactElement => {
    const { stableEntries, tailEntry } = streamed;
    const tailEl = tailEntry.element ?? renderTreeToJsx(tailEntry.tree);
    tailEntry.element = tailEl;

    if (stableEntries.length === 0) {
      return tailEl;
    }

    const children: ReactElement[] = new Array(stableEntries.length + 1);
    for (let i = 0; i < stableEntries.length; i += 1) {
      const entry = stableEntries[i]!;
      let el = entry.element;
      if (!el) {
        el = renderTreeToJsx(entry.tree);
        entry.element = el;
      }
      children[i] = jsx(Fragment, { children: el }, `sb-${i}`);
    }
    children[stableEntries.length] = jsx(Fragment, { children: tailEl }, 'tail');
    return jsxs(Fragment, { children });
  };

  return {
    parse,
    parseStreaming,
    element,
    elementStreaming,
    remember: (entry: RenderedMarkdownEntry): boolean => {
      if (entry.mathPending) return false;
      return remember(entry.key, { ...entry, fromCache: true });
    },
  };
}
