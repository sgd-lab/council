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
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

export const MAX_CACHED_CHARS = 500_000;
export const ENTRY_OVERHEAD_CHARS = 200;
export const MAX_CACHEABLE_ENTRY_CHARS = MAX_CACHED_CHARS / 4; // 125_000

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
  element?: ReactElement;
}

export interface MarkdownRendererOptions {
  readonly markdown?: MarkdownParseOptions;
  readonly components?: Partial<Components>;
  readonly urlTransform?: MarkdownUrlTransform;
}

const cache = new Map<string, RenderedMarkdownEntry>();
let cachedChars = 0;
let cacheHits = 0;
let cacheMisses = 0;
let nextRendererId = 0;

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

function buildHastTree(source: string, options: MarkdownParseOptions): Root {
  const preprocessed =
    options.preserveCitations !== false ? preserveCouncilCitationLinks(source) : source;
  // Build unified pipeline matching requested plugins (GFM + KaTeX math).
  const gfm = options.gfm !== false;
  const math = options.math !== false;

  const baseProcessor = unified().use(remarkParse);
  if (gfm && math) {
    const proc = baseProcessor
      .use(remarkGfm)
      .use(remarkMath)
      .use(remarkRehype, { allowDangerousHtml: false })
      .use(rehypeKatex, { strict: false, throwOnError: false });
    return proc.runSync(proc.parse(preprocessed)) as Root;
  }
  if (gfm) {
    const proc = baseProcessor.use(remarkGfm).use(remarkRehype, { allowDangerousHtml: false });
    return proc.runSync(proc.parse(preprocessed)) as Root;
  }
  if (math) {
    const proc = baseProcessor
      .use(remarkMath)
      .use(remarkRehype, { allowDangerousHtml: false })
      .use(rehypeKatex, { strict: false, throwOnError: false });
    return proc.runSync(proc.parse(preprocessed)) as Root;
  }
  const proc = baseProcessor.use(remarkRehype, { allowDangerousHtml: false });
  return proc.runSync(proc.parse(preprocessed)) as Root;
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
    const tree = buildHastTree(text, markdown);
    applyUrlTransform(tree);
    return { key, tree, fromCache: false };
  };

  return {
    parse,
    element: (entry: RenderedMarkdownEntry): ReactElement => {
      const target = cache.get(entry.key) ?? entry;
      const rendered =
        target.element ??
        toJsxRuntime(target.tree, {
          Fragment,
          components,
          ignoreInvalidStyle: true,
          jsx,
          jsxs,
          passKeys: true,
          passNode: false,
        });
      target.element = rendered;
      return rendered;
    },
    remember: (entry: RenderedMarkdownEntry): boolean => {
      return remember(entry.key, { ...entry, fromCache: true });
    },
  };
}
