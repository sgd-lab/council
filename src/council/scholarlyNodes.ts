/**
 * Deterministic Scholarly Authoring Registry:
 * - Footnotes: inline `[^id]` references paired with bottom `[^id]: body` definitions
 * - Captioned Figures: `![Caption](url) {#fig:id}` or `**Figure N:** Caption {#fig:id}` or `Figure: Caption {#fig:id}`
 * - Captioned Tables: `Table: Caption {#tbl:id}` or `**Table N:** Caption {#tbl:id}`
 * - Dynamic Cross-References: `[@fig:id]` and `[@tbl:id]`
 *
 * Pure, framework-free module shared between TipTap extensions, Markdown bridge,
 * Footnote Tray UI, and multi-chapter Thesis Compiler.
 */

export interface ScholarlyFootnote {
  id: string;
  number: number;
  body: string;
  /** True if a matching `[^id]: ...` definition exists in the document. */
  hasDefinition: boolean;
  /** Number of inline occurrences of `[^id]` in the manuscript body. */
  occurrenceCount: number;
}

export interface ScholarlyLabeledObject {
  kind: 'fig' | 'tbl';
  /** Full canonical label such as `fig:load-curve` or `tbl:tariffs`. */
  label: string;
  /** Local slug after prefix, e.g. `load-curve`. */
  slug: string;
  /** Sequential 1-based display number in document order. */
  number: number;
  /** Human-readable caption text (without leading `Figure 1:` or trailing `{#fig:...}`). */
  caption: string;
  /** 0-based line index in the markdown document. */
  lineIndex: number;
}

export interface ScholarlyRegistry {
  footnotes: ScholarlyFootnote[];
  footnoteById: Map<string, ScholarlyFootnote>;
  figures: ScholarlyLabeledObject[];
  tables: ScholarlyLabeledObject[];
  objectByLabel: Map<string, ScholarlyLabeledObject>;
}

const FOOTNOTE_DEF_START_RE = /^\[\^([A-Za-z0-9_-]{1,40})\]:[ \t]*(.*)$/;
const FOOTNOTE_REF_RE = /\[\^([A-Za-z0-9_-]{1,40})\](?!:)/g;
const CROSS_REF_RE = /\[@(fig|tbl):([A-Za-z0-9_-]{1,48})\]/g;
const EXPLICIT_ANCHOR_RE = /\{#(fig|tbl):([A-Za-z0-9_-]{1,48})\}\s*$/i;
const FIGURE_CAPTION_LINE_RE =
  /^(?:\*\*|__|\*|_)?(?:Figure|Fig\.?)\s*(?:\d+)?\s*[:.—-]\s*(.+?)(?:\*\*|__|\*|_)?\s*(?:\{#(fig:[A-Za-z0-9_-]{1,48})\})?(?:\*\*|__|\*|_)?$/i;
const TABLE_CAPTION_LINE_RE =
  /^(?:\*\*|__|\*|_)?Table\s*(?:\d+)?\s*[:.—-]\s*(.+?)(?:\*\*|__|\*|_)?\s*(?:\{#(tbl:[A-Za-z0-9_-]{1,48})\})?(?:\*\*|__|\*|_)?$/i;
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(([^)]+)\)\s*(?:\{#(fig:[A-Za-z0-9_-]{1,48})\})?\s*$/i;

export function makeSafeScholarlySlug(raw: string, fallbackPrefix: 'fn' | 'fig' | 'tbl'): string {
  const cleaned = (raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || `${fallbackPrefix}-1`;
}

/**
 * Splits a markdown document into its body (without bottom footnote definitions)
 * and an ordered map of `id -> body` footnote definitions.
 * Fenced code blocks are respected verbatim.
 */
export function splitFootnoteDefinitions(markdown: string): {
  bodyMarkdown: string;
  definitions: Map<string, string>;
  definitionOrder: string[];
} {
  const lines = (markdown || '').replace(/\r\n/g, '\n').split('\n');
  const definitions = new Map<string, string>();
  const definitionOrder: string[] = [];
  const bodyLines: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1]!;
      } else if (fence[1] === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      bodyLines.push(line);
      i += 1;
      continue;
    }

    if (!inFence) {
      const defMatch = line.match(FOOTNOTE_DEF_START_RE);
      if (defMatch) {
        const id = defMatch[1]!;
        const parts = [defMatch[2] ?? ''];
        let j = i + 1;
        while (j < lines.length) {
          const cont = lines[j]!;
          if (/^(?: {2,}|\t)/.test(cont)) {
            parts.push(cont.trim());
            j += 1;
          } else {
            break;
          }
        }
        const text = parts.join(' ').trim();
        if (!definitions.has(id)) {
          definitionOrder.push(id);
        }
        definitions.set(id, text);
        i = j;
        continue;
      }
    }

    bodyLines.push(line);
    i += 1;
  }

  return {
    bodyMarkdown: bodyLines.join('\n').replace(/\n{3,}$/g, '\n\n').trimEnd(),
    definitions,
    definitionOrder,
  };
}

/**
 * Re-attaches footnote definitions cleanly at the end of body markdown.
 */
export function composeMarkdownWithFootnotes(
  bodyMarkdown: string,
  definitions: ReadonlyMap<string, string>,
  preferredOrder?: readonly string[],
): string {
  const cleanBody = (bodyMarkdown || '').replace(/\r\n/g, '\n').trimEnd();
  if (definitions.size === 0) return cleanBody;

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of preferredOrder ?? []) {
    if (definitions.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const id of definitions.keys()) {
    if (!seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }

  const defBlock = orderedIds
    .map((id) => `[^${id}]: ${(definitions.get(id) ?? '').replace(/\s*\n+\s*/g, ' ').trim()}`)
    .join('\n');

  if (!cleanBody) return defBlock;
  return `${cleanBody}\n\n${defBlock}`;
}

/**
 * Deterministic single-pass scanner computing sequential 1..N numbering for
 * Footnotes, Figures, and Tables in document order.
 */
export function buildScholarlyRegistry(markdown: string): ScholarlyRegistry {
  const { bodyMarkdown, definitions, definitionOrder } = splitFootnoteDefinitions(markdown);
  const lines = bodyMarkdown.split('\n');

  const footnoteOrder: string[] = [];
  const footnoteCounts = new Map<string, number>();
  const figures: ScholarlyLabeledObject[] = [];
  const tables: ScholarlyLabeledObject[] = [];
  const objectByLabel = new Map<string, ScholarlyLabeledObject>();
  const usedSlugs = new Set<string>();

  const allocateLabel = (kind: 'fig' | 'tbl', preferredSlug: string | null, fallbackIndex: number): string => {
    const base = preferredSlug
      ? preferredSlug.replace(/^(?:fig|tbl):/i, '')
      : `${kind}-${fallbackIndex}`;
    let candidate = `${kind}:${base}`;
    let suffix = 2;
    while (usedSlugs.has(candidate)) {
      candidate = `${kind}:${base}-${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(candidate);
    return candidate;
  };

  let inFence = false;
  let fenceMarker = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();

    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1]!;
      } else if (fence[1] === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      continue;
    }
    if (inFence) continue;

    // 1. Scan inline footnotes [^id]
    if (line.includes('[^')) {
      FOOTNOTE_REF_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = FOOTNOTE_REF_RE.exec(line)) !== null) {
        const id = match[1]!;
        if (!footnoteCounts.has(id)) {
          footnoteOrder.push(id);
        }
        footnoteCounts.set(id, (footnoteCounts.get(id) ?? 0) + 1);
      }
    }

    // 2. Scan captioned images ![Caption](url) {#fig:id}
    const imgMatch = trimmed.match(IMAGE_LINE_RE);
    if (imgMatch) {
      const caption = (imgMatch[1] ?? '').replace(EXPLICIT_ANCHOR_RE, '').trim() || `Figure ${figures.length + 1}`;
      const explicitLabel = imgMatch[3] ?? null;
      const label = allocateLabel('fig', explicitLabel, figures.length + 1);
      const item: ScholarlyLabeledObject = {
        kind: 'fig',
        label,
        slug: label.slice(4),
        number: figures.length + 1,
        caption,
        lineIndex: i,
      };
      figures.push(item);
      objectByLabel.set(label, item);
      continue;
    }

    // 3. Scan standalone Figure caption lines: "Figure 1: Caption {#fig:id}"
    const figMatch = trimmed.match(FIGURE_CAPTION_LINE_RE);
    if (figMatch) {
      const rawCaption = (figMatch[1] ?? '').replace(/(?:\*\*|__|\*|_)+$/, '').trim();
      const explicitLabel = figMatch[2] ?? null;
      // Avoid double counting if immediately following an image line
      const prevTrimmed = i > 0 ? lines[i - 1]!.trim() : '';
      if (!IMAGE_LINE_RE.test(prevTrimmed)) {
        const label = allocateLabel('fig', explicitLabel, figures.length + 1);
        const item: ScholarlyLabeledObject = {
          kind: 'fig',
          label,
          slug: label.slice(4),
          number: figures.length + 1,
          caption: rawCaption || `Figure ${figures.length + 1}`,
          lineIndex: i,
        };
        figures.push(item);
        objectByLabel.set(label, item);
      } else if (explicitLabel && figures.length > 0) {
        // Bind explicit anchor on caption line right below image to the image figure
        const lastFig = figures[figures.length - 1]!;
        const normLabel = explicitLabel.toLowerCase();
        if (!objectByLabel.has(normLabel)) {
          objectByLabel.delete(lastFig.label);
          lastFig.label = normLabel;
          lastFig.slug = normLabel.slice(4);
          if (rawCaption) lastFig.caption = rawCaption;
          objectByLabel.set(normLabel, lastFig);
        }
      }
      continue;
    }

    // 4. Scan Table caption lines: "Table 1: Caption {#tbl:id}"
    const tblMatch = trimmed.match(TABLE_CAPTION_LINE_RE);
    if (tblMatch) {
      const rawCaption = (tblMatch[1] ?? '').replace(/(?:\*\*|__|\*|_)+$/, '').trim();
      const explicitLabel = tblMatch[2] ?? null;
      const label = allocateLabel('tbl', explicitLabel, tables.length + 1);
      const item: ScholarlyLabeledObject = {
        kind: 'tbl',
        label,
        slug: label.slice(4),
        number: tables.length + 1,
        caption: rawCaption || `Table ${tables.length + 1}`,
        lineIndex: i,
      };
      tables.push(item);
      objectByLabel.set(label, item);
      continue;
    }

    // 5. Also capture bare GFM tables that don't have an explicit Table caption right above or below
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test(lines[i + 1]!.trim())
    ) {
      const prevLine = i > 0 ? lines[i - 1]!.trim() : '';
      const prevPrevLine = i > 1 ? lines[i - 2]!.trim() : '';
      // Scan past the contiguous pipe-table rows to check for a caption directly below
      let afterRow = i + 2;
      while (afterRow < lines.length && lines[afterRow]!.trim().startsWith('|')) {
        afterRow += 1;
      }
      const nextLine = afterRow < lines.length ? lines[afterRow]!.trim() : '';
      const nextNextLine = afterRow + 1 < lines.length ? lines[afterRow + 1]!.trim() : '';

      const alreadyCaptioned =
        TABLE_CAPTION_LINE_RE.test(prevLine) ||
        (!prevLine && TABLE_CAPTION_LINE_RE.test(prevPrevLine)) ||
        TABLE_CAPTION_LINE_RE.test(nextLine) ||
        (!nextLine && TABLE_CAPTION_LINE_RE.test(nextNextLine));
      if (!alreadyCaptioned) {
        const label = allocateLabel('tbl', null, tables.length + 1);
        const headers = trimmed
          .split('|')
          .map((c) => c.trim())
          .filter(Boolean)
          .slice(0, 3)
          .join(' / ');
        const item: ScholarlyLabeledObject = {
          kind: 'tbl',
          label,
          slug: label.slice(4),
          number: tables.length + 1,
          caption: headers ? `Table (${headers})` : `Table ${tables.length + 1}`,
          lineIndex: i,
        };
        tables.push(item);
        objectByLabel.set(label, item);
      }
    }
  }

  // Include any orphan definitions (defined at bottom even if not yet referenced inline)
  for (const id of definitionOrder) {
    if (!footnoteCounts.has(id)) {
      footnoteOrder.push(id);
    }
  }

  const footnotes: ScholarlyFootnote[] = footnoteOrder.map((id, idx) => ({
    id,
    number: idx + 1,
    body: definitions.get(id) ?? '',
    hasDefinition: definitions.has(id),
    occurrenceCount: footnoteCounts.get(id) ?? 0,
  }));

  const footnoteById = new Map<string, ScholarlyFootnote>(footnotes.map((fn) => [fn.id, fn]));

  return {
    footnotes,
    footnoteById,
    figures,
    tables,
    objectByLabel,
  };
}

/**
 * Allocates the next unused footnote identifier (`fn-1`, `fn-2`, ...).
 */
export function allocateNextFootnoteId(markdown: string): string {
  const registry = buildScholarlyRegistry(markdown);
  const existing = new Set(registry.footnotes.map((f) => f.id));
  let n = registry.footnotes.length + 1;
  while (existing.has(`fn-${n}`)) {
    n += 1;
  }
  return `fn-${n}`;
}

/**
 * Allocates the next unused figure or table label (`fig:1`, `tbl:1`, or slug-based).
 */
export function allocateNextObjectLabel(
  markdown: string,
  kind: 'fig' | 'tbl',
  captionHint?: string,
): string {
  const registry = buildScholarlyRegistry(markdown);
  const baseSlug = captionHint?.trim()
    ? makeSafeScholarlySlug(captionHint, kind)
    : `${kind === 'fig' ? 'figure' : 'table'}-${(kind === 'fig' ? registry.figures.length : registry.tables.length) + 1}`;
  let candidate = `${kind}:${baseSlug}`;
  let suffix = 2;
  while (registry.objectByLabel.has(candidate)) {
    candidate = `${kind}:${baseSlug}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * Updates or creates a footnote definition `[^id]: nextBody` inside markdown.
 */
export function upsertFootnoteDefinitionInMarkdown(
  markdown: string,
  id: string,
  nextBody: string,
): string {
  const { bodyMarkdown, definitions, definitionOrder } = splitFootnoteDefinitions(markdown);
  const nextDefs = new Map(definitions);
  nextDefs.set(id, nextBody.trim());
  const registry = buildScholarlyRegistry(bodyMarkdown);
  const preferredOrder = [
    ...registry.footnotes.map((f) => f.id),
    ...definitionOrder,
    id,
  ];
  return composeMarkdownWithFootnotes(bodyMarkdown, nextDefs, preferredOrder);
}

/**
 * Removes a footnote cleanly: deletes all inline `[^id]` markers (outside code fences)
 * and removes its `[^id]: ...` definition block.
 */
export function removeFootnoteFromMarkdown(markdown: string, id: string): string {
  const { bodyMarkdown, definitions, definitionOrder } = splitFootnoteDefinitions(markdown);
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const markerRe = new RegExp(`\\[\\^${escapedId}\\](?!:)`, 'g');

  const lines = bodyMarkdown.split('\n');
  let inFence = false;
  let fenceMarker = '';
  const cleanedLines = lines.map((line) => {
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1]!;
      } else if (fence[1] === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      return line;
    }
    if (inFence) return line;
    return line.replace(markerRe, '');
  });

  const nextDefs = new Map(definitions);
  nextDefs.delete(id);
  return composeMarkdownWithFootnotes(
    cleanedLines.join('\n'),
    nextDefs,
    definitionOrder.filter((k) => k !== id),
  );
}

/**
 * Resolves `[@fig:id]` and `[@tbl:id]` tokens into human-readable auto-numbered
 * text (`Figure 2`, `Table 3`) and re-synchronizes explicit `Figure N:` / `Table N:`
 * caption numbers for publication export (Word, Markdown, Typst, LaTeX).
 */
export function resolveScholarlyCrossRefsInMarkdown(
  markdown: string,
  registryInput?: ScholarlyRegistry,
): string {
  const registry = registryInput ?? buildScholarlyRegistry(markdown);
  const { bodyMarkdown, definitions, definitionOrder } = splitFootnoteDefinitions(markdown);
  const lines = bodyMarkdown.split('\n');
  let inFence = false;
  let fenceMarker = '';
  let figCounter = 0;
  let tblCounter = 0;

  const outLines = lines.map((line) => {
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1]!;
      } else if (fence[1] === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      return line;
    }
    if (inFence) return line;

    let next = line;
    const trimmed = next.trim();

    // Re-number explicit captioned figure/table lines and strip raw {#fig:...} / {#tbl:...} anchors
    if (FIGURE_CAPTION_LINE_RE.test(trimmed)) {
      const m = trimmed.match(FIGURE_CAPTION_LINE_RE)!;
      const caption = (m[1] ?? '').replace(/(?:\*\*|__|\*|_)+$/, '').trim();
      figCounter += 1;
      next = `**Figure ${figCounter}:** ${caption}`;
    } else if (TABLE_CAPTION_LINE_RE.test(trimmed)) {
      const m = trimmed.match(TABLE_CAPTION_LINE_RE)!;
      const caption = (m[1] ?? '').replace(/(?:\*\*|__|\*|_)+$/, '').trim();
      tblCounter += 1;
      next = `**Table ${tblCounter}:** ${caption}`;
    } else if (IMAGE_LINE_RE.test(trimmed)) {
      figCounter += 1;
      next = next.replace(/\s*\{#fig:[A-Za-z0-9_-]{1,48}\}\s*$/i, '');
    }

    // Resolve [@fig:id] / [@tbl:id] cross-references
    if (next.includes('[@')) {
      next = next.replace(CROSS_REF_RE, (_full, kind: string, slug: string) => {
        const key = `${kind.toLowerCase()}:${slug}`;
        const obj = registry.objectByLabel.get(key);
        const prefix = kind.toLowerCase() === 'tbl' ? 'Table' : 'Figure';
        if (obj) return `${prefix} ${obj.number}`;
        return `${prefix} ?`;
      });
    }

    return next;
  });

  return composeMarkdownWithFootnotes(outLines.join('\n'), definitions, definitionOrder);
}

/**
 * Formats a cross-reference display label (`Figure 2` or `Table 3`) for live UI rendering.
 */
export function formatCrossRefDisplayLabel(
  refLabel: string,
  registry: ScholarlyRegistry,
): { text: string; resolved: boolean; target?: ScholarlyLabeledObject } {
  const norm = refLabel.trim().toLowerCase();
  const obj = registry.objectByLabel.get(norm);
  if (obj) {
    return {
      text: `${obj.kind === 'tbl' ? 'Table' : 'Figure'} ${obj.number}`,
      resolved: true,
      target: obj,
    };
  }
  const kind = norm.startsWith('tbl:') ? 'Table' : 'Figure';
  return {
    text: `${kind} ?`,
    resolved: false,
  };
}
