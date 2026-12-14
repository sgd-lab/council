import type { CslStyleId, EvidenceRecord } from './types';
import {
  formatCitationGroup,
  formatSingleInlineCitation,
  normalizeCslStyle,
} from './cslFormatter';

export interface LiveCitationEntry {
  evId: string;
  number: number;
  cited: boolean;
  inlineLabel: string;
  compactLabel: string;
  style: CslStyleId;
  isNumericStyle: boolean;
}

export interface LiveCitationIndex {
  style: CslStyleId;
  isNumericStyle: boolean;
  citedOrder: string[];
  referenceNumbers: Record<string, number>;
  entries: Record<string, LiveCitationEntry>;
  getEntry: (evId: string) => LiveCitationEntry | undefined;
  getLabel: (evId: string) => string | undefined;
  getNumber: (evId: string) => number | undefined;
}

export function isNumericCslStyle(style: CslStyleId): boolean {
  return style === 'ieee' || style === 'nature' || style === 'vancouver';
}

export function scanManuscriptCitationOrder(markdown: string): string[] {
  const stripped = markdown.replace(/\n##\s+Grounded Reference Ledger[\s\S]*$/i, '').trimEnd();
  const lines = stripped.replace(/\r\n/g, '\n').split('\n');
  const seen = new Set<string>();
  const order: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const regex = /\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(line)) !== null) {
      const ids = match[1]
        .split(/\s*,\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          order.push(id);
        }
      }
    }
  }

  return order;
}

export function buildLiveCitationIndex(
  markdown: string,
  evidence: EvidenceRecord[],
  cslStyle: CslStyleId = 'apa',
): LiveCitationIndex {
  const style = normalizeCslStyle(cslStyle, 'apa');
  const numeric = isNumericCslStyle(style);
  const activeEvidence = evidence.filter((e) => !e.isRetracted);
  const evMap = new Map(activeEvidence.map((e) => [e.id, e]));

  const rawOrder = scanManuscriptCitationOrder(markdown);
  const citedOrder: string[] = [];
  const referenceNumbers: Record<string, number> = {};
  const citedSet = new Set<string>();

  for (const id of rawOrder) {
    if (!evMap.has(id) || referenceNumbers[id] !== undefined) continue;
    citedOrder.push(id);
    citedSet.add(id);
    referenceNumbers[id] = citedOrder.length;
  }

  for (const ev of activeEvidence) {
    if (referenceNumbers[ev.id] === undefined) {
      referenceNumbers[ev.id] = Object.keys(referenceNumbers).length + 1;
    }
  }

  const entries: Record<string, LiveCitationEntry> = {};
  for (const ev of activeEvidence) {
    const num = referenceNumbers[ev.id];
    const inlineLabel = formatCitationGroup([{ ev, refNum: num }], style);
    const compactLabel = formatSingleInlineCitation(ev, style, num);
    entries[ev.id] = {
      evId: ev.id,
      number: num,
      cited: citedSet.has(ev.id),
      inlineLabel,
      compactLabel,
      style,
      isNumericStyle: numeric,
    };
  }

  return {
    style,
    isNumericStyle: numeric,
    citedOrder,
    referenceNumbers,
    entries,
    getEntry: (evId: string) => entries[evId],
    getLabel: (evId: string) => entries[evId]?.inlineLabel,
    getNumber: (evId: string) => entries[evId]?.number,
  };
}

export function formatLiveCitationGroup(
  evIds: readonly string[],
  index: LiveCitationIndex,
  evidence: EvidenceRecord[],
): string {
  const evMap = new Map(evidence.filter((e) => !e.isRetracted).map((e) => [e.id, e]));
  const resolved: Array<{ ev: EvidenceRecord; refNum: number }> = [];
  for (const id of evIds) {
    const ev = evMap.get(id);
    const num = index.referenceNumbers[id];
    if (!ev || num === undefined) continue;
    resolved.push({ ev, refNum: num });
  }
  return formatCitationGroup(resolved, index.style);
}

export function toLiveCitationDisplayMap(
  index: LiveCitationIndex,
): Map<string, { displayLabel: string; displayNumber: number }> {
  const map = new Map<string, { displayLabel: string; displayNumber: number }>();
  for (const [evId, entry] of Object.entries(index.entries)) {
    map.set(evId, {
      displayLabel: entry.inlineLabel,
      displayNumber: entry.number,
    });
  }
  return map;
}
