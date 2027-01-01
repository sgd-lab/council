import type { CitationVerdict } from './types';

export interface TocNode {
  id: string;
  level: 1 | 2 | 3 | 4;
  text: string;
  lineIndex: number;
  charOffset: number;
  wordCount: number;
  citationCount: number;
  verifiedCount: number;
  isReferences?: boolean;
  parentId: string | null;
  children: TocNode[];
}

export interface ParsedReportToc {
  tree: TocNode[];
  flat: TocNode[];
  totalSections: number;
  topLevelCount: number;
}

/**
 * Strip inline markdown syntax so heading labels and slugs match Tiptap's rendered textContent.
 */
export function stripInlineMarkdownForHeading(raw: string): string {
  return raw
    .replace(/\s+#+\s*$/, '')
    .replace(/\[\^[A-Za-z0-9_-]{1,40}\]/g, '')
    .replace(/\[@(?:fig|tbl):[A-Za-z0-9_-]{1,48}\]/gi, '')
    .replace(/\[ev-\d+(?:\s*[,;]\s*ev-\d+)*\]/gi, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generate a safe, deterministic URL/DOM id slug from heading text.
 * Shared between reportToc.ts and ReportHeadingExtension.ts so IDs match 1-to-1.
 */
export function makeTocBaseSlug(text: string): string {
  const cleaned = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'section';
}

export function allocateUniqueTocSlug(text: string, usedCounts: Map<string, number>): string {
  const base = makeTocBaseSlug(text);
  const count = usedCounts.get(base) ?? 0;
  usedCounts.set(base, count + 1);
  return count === 0 ? `toc-${base}` : `toc-${base}-${count + 1}`;
}

function countSectionWords(text: string): number {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]+`/g, ' ')
    .replace(/\[ev-\d+\]/gi, ' ')
    .replace(/[#>*_~\-|]/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function buildReportToc(
  markdown: string,
  options?: {
    verdictMap?: Map<string, CitationVerdict>;
    referencesCount?: number;
  },
): ParsedReportToc {
  const lines = (markdown || '').split('\n');
  const rawEntries: Array<{
    id: string;
    level: 1 | 2 | 3 | 4;
    text: string;
    lineIndex: number;
    charOffset: number;
  }> = [];

  const usedCounts = new Map<string, number>();
  let inFence = false;
  let fenceChar = '';
  let charOffset = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```|~~~)/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1];
      } else if (fenceMatch[1] === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      charOffset += line.length + 1;
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length as 1 | 2 | 3 | 4;
        const cleanText = stripInlineMarkdownForHeading(headingMatch[2]);
        if (cleanText) {
          const id = allocateUniqueTocSlug(cleanText, usedCounts);
          rawEntries.push({
            id,
            level,
            text: cleanText,
            lineIndex: i,
            charOffset,
          });
        }
      }
    }

    charOffset += line.length + 1;
  }

  const verdictMap = options?.verdictMap;
  const flat: TocNode[] = rawEntries.map((entry, idx) => {
    const nextLineIndex = idx + 1 < rawEntries.length ? rawEntries[idx + 1].lineIndex : lines.length;
    const sectionBody = lines.slice(entry.lineIndex + 1, nextLineIndex).join('\n');
    const evIds = Array.from(new Set(sectionBody.match(/ev-\d+/gi)?.map((m) => m.toLowerCase()) ?? []));
    let verifiedCount = 0;
    if (verdictMap) {
      for (const id of evIds) {
        if (verdictMap.get(id) === 'verified') verifiedCount += 1;
      }
    }
    return {
      ...entry,
      wordCount: countSectionWords(sectionBody),
      citationCount: evIds.length,
      verifiedCount,
      parentId: null,
      children: [],
    };
  });

  // Build nested tree respecting heading hierarchy (H1 > H2 > H3 > H4)
  const tree: TocNode[] = [];
  const stack: TocNode[] = [];

  for (const node of flat) {
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      node.parentId = null;
      tree.push(node);
    } else {
      const parent = stack[stack.length - 1];
      node.parentId = parent.id;
      parent.children.push(node);
    }
    stack.push(node);
  }

  // Append synthetic References node if report has cited sources and no explicit References heading
  const refsCount = options?.referencesCount ?? 0;
  const hasExplicitRefs = flat.some((n) =>
    /^(?:\d+[.)]\s*)?(?:references|sources|bibliography|works\s+cited)\b/i.test(n.text),
  );
  if (refsCount > 0 && !hasExplicitRefs) {
    const refsNode: TocNode = {
      id: 'report-references-dossier',
      level: 2,
      text: `References & Sources (${refsCount})`,
      lineIndex: Math.max(0, lines.length - 1),
      charOffset: Math.max(0, markdown.length - 1),
      wordCount: 0,
      citationCount: refsCount,
      verifiedCount: 0,
      isReferences: true,
      parentId: null,
      children: [],
    };
    tree.push(refsNode);
    flat.push(refsNode);
  }

  return {
    tree,
    flat,
    totalSections: flat.length,
    topLevelCount: tree.length,
  };
}

export interface MarkdownSectionRange {
  id: string;
  level: 1 | 2 | 3 | 4;
  startLine: number;
  /** Exclusive end line index covering the heading, its body, and all nested deeper subsections. */
  endLine: number;
}

const TRAILING_FOOTNOTE_DEF_RE = /^\[\^[A-Za-z0-9_-]{1,40}\]:/;

/**
 * Computes line spans `[startLine, endLine)` for every real heading in the document.
 * Each section includes all child headings with deeper level (`child.level > node.level`),
 * and stops before any trailing footnote definition block at the bottom of the manuscript.
 */
export function computeOutlineSectionRanges(markdown: string): MarkdownSectionRange[] {
  const normalized = (markdown || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const { flat } = buildReportToc(normalized);
  const realNodes = flat.filter((n) => !n.isReferences);

  // Locate where trailing footnote definitions begin so we never drag bottom definitions into the middle
  let contentEndLine = lines.length;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    if (TRAILING_FOOTNOTE_DEF_RE.test(trimmed)) {
      contentEndLine = i;
      continue;
    }
    break;
  }
  while (contentEndLine > 0 && !lines[contentEndLine - 1]!.trim()) {
    contentEndLine -= 1;
  }

  return realNodes.map((node, idx) => {
    let endLine = contentEndLine;
    for (let j = idx + 1; j < realNodes.length; j += 1) {
      if (realNodes[j]!.level <= node.level) {
        endLine = realNodes[j]!.lineIndex;
        break;
      }
    }
    return {
      id: node.id,
      level: node.level,
      startLine: node.lineIndex,
      endLine: Math.max(node.lineIndex + 1, endLine),
    };
  });
}

/**
 * Moves a heading section (including its body and all nested subsections) before or after
 * another heading section in Markdown. Rejects moving a parent into one of its own descendants.
 */
export function moveOutlineSectionInMarkdown(
  markdown: string,
  sourceId: string,
  targetId: string,
  position: 'before' | 'after',
): { markdown: string; moved: boolean } {
  if (!sourceId || !targetId || sourceId === targetId) {
    return { markdown, moved: false };
  }

  const normalized = (markdown || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const ranges = computeOutlineSectionRanges(normalized);
  const source = ranges.find((r) => r.id === sourceId);
  const target = ranges.find((r) => r.id === targetId);
  if (!source || !target) {
    return { markdown, moved: false };
  }

  // Prevent dropping a section inside itself or its own nested child section
  if (target.startLine >= source.startLine && target.startLine < source.endLine) {
    return { markdown, moved: false };
  }

  // Trim trailing blank lines inside moved slice and normalize spacing on re-insertion
  const rawSlice = lines.slice(source.startLine, source.endLine);
  while (rawSlice.length > 0 && !rawSlice[rawSlice.length - 1]!.trim()) {
    rawSlice.pop();
  }

  const insertLineOriginal = position === 'before' ? target.startLine : target.endLine;
  // No-op check if already at exact destination
  if (insertLineOriginal === source.startLine || insertLineOriginal === source.endLine) {
    return { markdown, moved: false };
  }

  // Remove source lines
  const withoutSource = [
    ...lines.slice(0, source.startLine),
    ...lines.slice(source.endLine),
  ];

  const removedLen = source.endLine - source.startLine;
  const adjustedInsert =
    insertLineOriginal > source.startLine
      ? insertLineOriginal - removedLen
      : insertLineOriginal;

  const clampedInsert = Math.max(0, Math.min(withoutSource.length, adjustedInsert));
  const before = withoutSource.slice(0, clampedInsert);
  const after = withoutSource.slice(clampedInsert);

  while (before.length > 0 && !before[before.length - 1]!.trim()) {
    before.pop();
  }
  while (after.length > 0 && !after[0]!.trim()) {
    after.shift();
  }

  const parts: string[] = [];
  if (before.length > 0) parts.push(before.join('\n'));
  parts.push(rawSlice.join('\n'));
  if (after.length > 0) parts.push(after.join('\n'));

  return {
    markdown: parts.join('\n\n'),
    moved: true,
  };
}
