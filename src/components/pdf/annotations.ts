import { withAuthFetchInit } from '../../council/apiAuth';
import type { PdfBbox } from '../../council/types';

export type HighlightColor = 'amber' | 'sage' | 'sky' | 'rose';
export type AnnotationColor = HighlightColor | 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'orange' | string;

export interface PdfAnnotationRecord {
  id: string;
  docId: string;
  page: number;
  rects: PdfBbox[];
  quote: string;
  note: string;
  color: AnnotationColor;
  tags: string[];
  linkedClaimIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreatePdfAnnotationInput {
  page: number;
  rects: PdfBbox[];
  quote?: string;
  note?: string;
  color?: AnnotationColor;
  tags?: string[];
  linkedClaimIds?: string[];
}

export interface UpdatePdfAnnotationInput {
  page?: number;
  rects?: PdfBbox[];
  quote?: string;
  note?: string;
  color?: AnnotationColor;
  tags?: string[];
  linkedClaimIds?: string[];
}

export interface CitedPdfQuotePayload {
  docId: string;
  title: string;
  page: number;
  quote: string;
  note?: string;
  mode?: 'quote' | 'paraphrase';
  evidenceId?: string;
}

export interface ZoteroAnnotationExportItem {
  key: string;
  itemType: 'annotation';
  annotationType: 'highlight' | 'note';
  annotationText: string;
  annotationComment: string;
  annotationColor: string;
  annotationPageLabel: string;
  annotationPosition: {
    pageIndex: number;
    rects: Array<[number, number, number, number]>;
  };
  tags: Array<{ tag: string }>;
  dateAdded: string;
  dateModified: string;
}

export interface ZoteroAnnotationsExportPayload {
  docId: string;
  docTitle: string;
  format: 'zotero';
  items: ZoteroAnnotationExportItem[];
}

export interface HighlightColorMeta {
  id: HighlightColor;
  label: string;
  hex: string;
  swatchClass: string;
  overlayClass: string;
  activeOverlayClass: string;
  borderAccentClass: string;
  badgeClass: string;
}

export const HIGHLIGHT_COLORS: readonly HighlightColorMeta[] = [
  {
    id: 'amber',
    label: 'Amber',
    hex: 'var(--c-signal-warn)',
    swatchClass: 'bg-signal-warn border-warn-border',
    overlayClass: 'bg-warn-tint/80 border-warn-border',
    activeOverlayClass: 'bg-[var(--highlight-citation)] border-signal-warn ring-2 ring-signal-warn/60',
    borderAccentClass: 'border-l-signal-warn',
    badgeClass: 'bg-warn-tint text-signal-warn border-warn-border',
  },
  {
    id: 'sage',
    label: 'Sage',
    hex: 'var(--c-signal-done)',
    swatchClass: 'bg-signal-done border-done-border',
    overlayClass: 'bg-done-tint/80 border-done-border',
    activeOverlayClass: 'bg-done-tint border-signal-done ring-2 ring-signal-done/60',
    borderAccentClass: 'border-l-signal-done',
    badgeClass: 'bg-done-tint text-signal-done border-done-border',
  },
  {
    id: 'sky',
    label: 'Sky',
    hex: 'var(--c-accent)',
    swatchClass: 'bg-accent border-accent/60',
    overlayClass: 'bg-[var(--highlight-note)] border-accent/50',
    activeOverlayClass: 'bg-accent-tint border-accent ring-2 ring-accent/60',
    borderAccentClass: 'border-l-accent',
    badgeClass: 'bg-accent-tint text-accent border-accent/40',
  },
  {
    id: 'rose',
    label: 'Rose',
    hex: 'var(--c-signal-error)',
    swatchClass: 'bg-signal-error border-error-border',
    overlayClass: 'bg-error-tint/80 border-error-border',
    activeOverlayClass: 'bg-error-tint border-signal-error ring-2 ring-signal-error/60',
    borderAccentClass: 'border-l-signal-error',
    badgeClass: 'bg-error-tint text-signal-error border-error-border',
  },
] as const;

const COLOR_MAP = new Map<HighlightColor, HighlightColorMeta>(
  HIGHLIGHT_COLORS.map((c) => [c.id, c]),
);

export function normalizeHighlightColor(color: AnnotationColor | undefined): HighlightColor {
  const raw = (color || '').trim().toLowerCase();
  if (raw === 'amber' || raw === 'yellow' || raw === 'orange') return 'amber';
  if (raw === 'sage' || raw === 'green') return 'sage';
  if (raw === 'sky' || raw === 'blue' || raw === 'purple') return 'sky';
  if (raw === 'rose' || raw === 'pink' || raw === 'red') return 'rose';
  return 'amber';
}

export function getHighlightColorMeta(color: AnnotationColor | undefined): HighlightColorMeta {
  return COLOR_MAP.get(normalizeHighlightColor(color)) ?? HIGHLIGHT_COLORS[0];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, Number(value.toFixed(5))));
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function normalizeSelectionRects(
  clientRects: readonly RectLike[],
  containerRect: RectLike,
  pageNumber: number,
): PdfBbox[] {
  if (containerRect.width <= 0 || containerRect.height <= 0) return [];
  const raw: PdfBbox[] = [];
  for (const r of clientRects) {
    if (r.width < 1.5 || r.height < 1.5) continue;
    const x = clamp01((r.left - containerRect.left) / containerRect.width);
    const y = clamp01((r.top - containerRect.top) / containerRect.height);
    const maxW = Math.max(0, 1 - x);
    const maxH = Math.max(0, 1 - y);
    const w = clamp01(Math.min(maxW, r.width / containerRect.width));
    const h = clamp01(Math.min(maxH, r.height / containerRect.height));
    if (w <= 0.001 || h <= 0.001) continue;
    raw.push({ x, y, w, h, page: pageNumber });
  }
  return mergeAdjacentLineRects(raw);
}

export function mergeAdjacentLineRects(rects: readonly PdfBbox[]): PdfBbox[] {
  if (rects.length <= 1) return [...rects];
  const sorted = [...rects].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 0.008) return a.y - b.y;
    return a.x - b.x;
  });
  const merged: PdfBbox[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    const sameLine =
      Math.abs(curr.y - prev.y) <= Math.max(prev.h, curr.h) * 0.5 &&
      Math.abs(curr.h - prev.h) <= Math.max(prev.h, curr.h) * 0.6;
    const prevRight = prev.x + prev.w;
    const closeHorizontally = curr.x <= prevRight + 0.015;
    if (sameLine && closeHorizontally) {
      const nextRight = Math.max(prevRight, curr.x + curr.w);
      const nextBottom = Math.max(prev.y + prev.h, curr.y + curr.h);
      const nextY = Math.min(prev.y, curr.y);
      merged[merged.length - 1] = {
        x: prev.x,
        y: clamp01(nextY),
        w: clamp01(nextRight - prev.x),
        h: clamp01(nextBottom - nextY),
        page: prev.page ?? curr.page,
      };
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

export function extractNormalizedSelectionRects(
  range: Range,
  pageEl: HTMLElement,
  pageNumber: number,
): PdfBbox[] {
  const containerRect = pageEl.getBoundingClientRect();
  const list = Array.from(range.getClientRects()).map((r) => ({
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
  }));
  return normalizeSelectionRects(list, containerRect, pageNumber);
}

export function sortAnnotationsSequentially(
  annotations: readonly PdfAnnotationRecord[],
): PdfAnnotationRecord[] {
  return [...annotations].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    const ay = a.rects[0]?.y ?? 0;
    const by = b.rects[0]?.y ?? 0;
    if (Math.abs(ay - by) > 0.005) return ay - by;
    const ax = a.rects[0]?.x ?? 0;
    const bx = b.rects[0]?.x ?? 0;
    if (Math.abs(ax - bx) > 0.005) return ax - bx;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function formatAnnotationsAsMarkdown(
  annotations: readonly PdfAnnotationRecord[],
  docTitle: string,
): string {
  const sorted = sortAnnotationsSequentially(annotations);
  const title = docTitle.trim() || 'Document';
  const lines: string[] = [`# Annotations: ${title}`, ''];
  if (sorted.length === 0) {
    lines.push('_No annotations recorded._', '');
    return lines.join('\n');
  }
  let lastPage = -1;
  for (const ann of sorted) {
    if (ann.page !== lastPage) {
      lines.push(`## Page ${ann.page}`, '');
      lastPage = ann.page;
    }
    const meta = getHighlightColorMeta(ann.color);
    if (ann.quote.trim()) {
      lines.push(`> "${ann.quote.trim()}" *(p. ${ann.page}, ${meta.label})*`);
    } else {
      lines.push(`- **Highlight** *(p. ${ann.page}, ${meta.label})*`);
    }
    if (ann.note.trim()) {
      lines.push('', `**Note:** ${ann.note.trim()}`);
    }
    if (ann.tags.length > 0) {
      lines.push('', `Tags: ${ann.tags.map((t) => `#${t}`).join(' ')}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function formatAnnotationsAsZoteroJson(
  annotations: readonly PdfAnnotationRecord[],
  docId: string,
  docTitle: string,
): ZoteroAnnotationsExportPayload {
  const sorted = sortAnnotationsSequentially(annotations);
  const items: ZoteroAnnotationExportItem[] = sorted.map((ann) => {
    const meta = getHighlightColorMeta(ann.color);
    return {
      key: ann.id,
      itemType: 'annotation',
      annotationType: ann.rects.length > 0 ? 'highlight' : 'note',
      annotationText: ann.quote,
      annotationComment: ann.note,
      annotationColor: meta.hex,
      annotationPageLabel: String(ann.page),
      annotationPosition: {
        pageIndex: Math.max(0, ann.page - 1),
        rects: ann.rects.map((r) => [
          clamp01(r.x),
          clamp01(r.y),
          clamp01(r.x + r.w),
          clamp01(r.y + r.h),
        ]),
      },
      tags: ann.tags.map((tag) => ({ tag })),
      dateAdded: ann.createdAt,
      dateModified: ann.updatedAt,
    };
  });
  return {
    docId,
    docTitle: docTitle.trim() || docId,
    format: 'zotero',
    items,
  };
}

export function formatCitedQuoteMarkdown(payload: CitedPdfQuotePayload): string {
  const cleanQuote = payload.quote.replace(/\s+/g, ' ').trim();
  const title = payload.title.trim() || payload.docId;
  const citationLine = `> "${cleanQuote}" — *${title}*, p. ${payload.page}`;
  if (payload.note && payload.note.trim()) {
    return `${citationLine}\n\n${payload.note.trim()}`;
  }
  return citationLine;
}

function annotationsBaseUrl(docId: string): string {
  return `/api/library/documents/${encodeURIComponent(docId)}/annotations`;
}

export async function fetchDocumentAnnotations(
  docId: string,
  signal?: AbortSignal,
): Promise<PdfAnnotationRecord[]> {
  const res = await fetch(annotationsBaseUrl(docId), withAuthFetchInit({ signal }));
  if (!res.ok) {
    if (res.status === 404) return [];
    throw new Error(`Failed to fetch annotations (${res.status})`);
  }
  const data = (await res.json()) as { annotations?: PdfAnnotationRecord[] };
  return Array.isArray(data.annotations) ? data.annotations : [];
}

export async function createDocumentAnnotation(
  docId: string,
  input: CreatePdfAnnotationInput,
): Promise<PdfAnnotationRecord> {
  const res = await fetch(
    annotationsBaseUrl(docId),
    withAuthFetchInit({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
  if (!res.ok) {
    throw new Error(`Failed to create annotation (${res.status})`);
  }
  const data = (await res.json()) as { annotation: PdfAnnotationRecord };
  return data.annotation;
}

export async function updateDocumentAnnotation(
  docId: string,
  annotationId: string,
  input: UpdatePdfAnnotationInput,
): Promise<PdfAnnotationRecord> {
  const res = await fetch(
    `${annotationsBaseUrl(docId)}/${encodeURIComponent(annotationId)}`,
    withAuthFetchInit({
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
  if (!res.ok) {
    throw new Error(`Failed to update annotation (${res.status})`);
  }
  const data = (await res.json()) as { annotation: PdfAnnotationRecord };
  return data.annotation;
}

export async function deleteDocumentAnnotation(
  docId: string,
  annotationId: string,
): Promise<void> {
  const res = await fetch(
    `${annotationsBaseUrl(docId)}/${encodeURIComponent(annotationId)}`,
    withAuthFetchInit({ method: 'DELETE' }),
  );
  if (!res.ok) {
    throw new Error(`Failed to delete annotation (${res.status})`);
  }
}

export async function exportDocumentAnnotationsFromApi(
  docId: string,
  format: 'markdown' | 'zotero',
): Promise<string> {
  const res = await fetch(
    `${annotationsBaseUrl(docId)}/export?format=${format}`,
    withAuthFetchInit(),
  );
  if (!res.ok) {
    throw new Error(`Failed to export annotations (${res.status})`);
  }
  return res.text();
}
