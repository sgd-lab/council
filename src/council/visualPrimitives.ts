/**
 * Zero-dependency visual primitives shared between legacy visualBlocks and the
 * multi-engine Zod visual artifact subsystem (prevents circular module graphs).
 */

export const EDITORIAL_CHART_PALETTE = [
  '#111317', // Obsidian Ink
  '#1D4ED8', // Editorial Cobalt
  '#0F766E', // Archival Teal
  '#B45309', // Copper Ochre
  '#6D28D9', // Muted Slate Violet
  '#475569', // Graphite Slate
] as const;

const PLACEHOLDER_PATTERN =
  /^(item|node|step|category|label|series|metric|example|sample|placeholder|option|group|stage|phase)\s*[a-z0-9#_-]*$|^tbd$|^n\/a$|^lorem(\s+ipsum)?$|^foo$|^bar$|^baz$/i;

export function isSlopPlaceholder(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  return PLACEHOLDER_PATTERN.test(clean);
}

export function normalizeSourceIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const s = String(item ?? '').trim().replace(/^\[|\]$/g, '');
    if (/^ev-\d+$/i.test(s)) {
      const norm = s.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
  }
  return out;
}
