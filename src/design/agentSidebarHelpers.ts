/**
 * Pure presentation, grouping, and truthful status helpers for Council's Research Agents sidebar.
 * Inspired by T3 Code (Working vs. Standby buckets, clean lineage) and Manus / Linear Agents
 * (high-clarity hierarchy, zero decorative noise when idle).
 */

import type { SubagentDisplayStatus, SubagentTreeNode } from '../stores/orchestrationTypes';

export interface AgentSwarmSummary {
  readonly total: number;
  readonly active: number;
  readonly running: number;
  readonly waiting: number;
  readonly completed: number;
  readonly failed: number;
  readonly idle: number;
  readonly isLive: boolean;
  readonly hasNestedChildren: boolean;
  readonly headline: string;
  readonly subline: string;
}

const KNOWN_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  coordinator: 'Coordinator',
  chair: 'Chair',
  narrator: 'Narrator',
  monitor: 'Run Monitor',
  auditor: 'Citation Auditor',
  'scout-primary': 'Primary Scout',
  'author-lead': 'Lead Author',
  'synthesizer-lead': 'Lead Synthesizer',
  'critic-lead': 'Lead Critic',
  'extractor-primary': 'Primary Extractor',
};

const KNOWN_ROLE_SUBTITLES: Readonly<Record<string, string>> = {
  coordinator: 'Orchestrates council',
  strategist: 'Research strategy',
  narrator: 'Live run digest',
  monitor: 'Health & stall guard',
  auditor: 'Verifies citations',
  critic: 'Challenges claims',
  scout: 'Source discovery',
  extractor: 'Extracts tables',
  synthesizer: 'Synthesizes findings',
  author: 'Drafts manuscript',
  researcher: 'Literature review',
  coder: 'Analysis & code',
};

const ACRONYMS = new Set([
  'ai',
  'api',
  'caiso',
  'der',
  'doi',
  'ercot',
  'eu',
  'ev',
  'gpu',
  'llm',
  'ml',
  'nli',
  'pdf',
  'pdr',
  'rag',
  'sql',
  'ui',
  'uk',
  'us',
  'v2g',
  'vpp',
  'ader',
  'elrp',
]);

/**
 * Converts internal agent slugs (e.g. `scout-primary`, `author-lead`, `scout-ev-v2g-dynamic-x2av`)
 * into crisp, human-readable editorial names that fit cleanly in compact sidebars.
 */
export function formatAgentDisplayName(
  rawLabel: string,
  role?: string | null,
  explicitTitle?: string | null,
): string {
  const normalized = rawLabel.trim().toLowerCase();
  const cleanTitle = (explicitTitle ?? '').trim();
  const maxExplicitLength = KNOWN_DISPLAY_NAMES[normalized] ? 20 : 32;
  if (
    cleanTitle &&
    cleanTitle.length <= maxExplicitLength &&
    !/^[a-z0-9]+(-[a-z0-9]+)+$/.test(cleanTitle)
  ) {
    return cleanTitle;
  }

  if (KNOWN_DISPLAY_NAMES[normalized]) {
    return KNOWN_DISPLAY_NAMES[normalized]!;
  }

  // Strip trailing random 4-char ID suffix like `-x2av` or `-2p0e`
  const withoutHash = rawLabel
    .trim()
    .replace(/-[a-z0-9]{4}$/i, '');

  const parts = withoutHash
    .split(/[-_\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return role ? capitalizeWord(role) : 'Specialist Agent';
  }

  // Move leading `scout` / `agent` prefix to trailing noun for readability (e.g. `scout-ev-v2g` -> `EV V2G Scout`)
  const first = parts[0]!.toLowerCase();
  let ordered = parts;
  if ((first === 'scout' || first === 'critic' || first === 'analyst') && parts.length >= 2) {
    ordered = [...parts.slice(1), parts[0]!];
  }

  return ordered
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return lower.toUpperCase();
      return capitalizeWord(word);
    })
    .join(' ');
}

function capitalizeWord(word: string): string {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/**
 * Produces a concise human subtitle describing what an agent does when idle,
 * or returns its live action / error when active.
 */
export function getAgentRoleSubtitle(
  role?: string | null,
  rawLabel?: string | null,
  explicitBrief?: string | null,
): string {
  const roleKey = (role ?? '').trim().toLowerCase();
  if (KNOWN_ROLE_SUBTITLES[roleKey]) {
    return KNOWN_ROLE_SUBTITLES[roleKey]!;
  }

  const labelKey = (rawLabel ?? '').trim().toLowerCase();
  for (const [key, subtitle] of Object.entries(KNOWN_ROLE_SUBTITLES)) {
    if (labelKey.includes(key)) return subtitle;
  }

  const brief = (explicitBrief ?? '').trim();
  if (brief) {
    const firstSentence = brief.split(/[.!?\n]/)[0]?.trim() ?? brief;
    return firstSentence.length > 46 ? `${firstSentence.slice(0, 45).trimEnd()}…` : firstSentence;
  }

  return 'Research specialist';
}

/**
 * Formats a compact, scannable model name for tight sidebar rows
 * (e.g. `coarena:gpt-6-1-sol` -> `GPT-6.1 Sol`, `gemini-4-hydrogen` -> `Gemini 4`).
 */
export function formatCompactAgentModel(model?: string | null): string {
  const raw = (model ?? '').trim();
  if (!raw) return '';
  // Strip provider prefix like `coarena:`, `openrouter:`, `models/`
  const stripped = raw.replace(/^[a-z0-9_-]+[:/]/i, '');
  const tokens = stripped.split(/[-_]+/).filter(Boolean);
  if (tokens.length === 0) return '';

  const formatted = tokens.slice(0, 3).map((t) => {
    const lower = t.toLowerCase();
    if (lower === 'gpt') return 'GPT';
    if (lower === 'o1' || lower === 'o3' || lower === 'o4') return lower;
    return capitalizeWord(t);
  });

  return formatted.join(' ');
}

/**
 * Returns true strictly for statuses representing real in-flight work or active attention needed.
 * `idle` (standby) is NEVER considered live/active.
 */
export function isAgentLiveStatus(status: SubagentDisplayStatus): boolean {
  return (
    status === 'running' ||
    status === 'streaming' ||
    status === 'waiting' ||
    status === 'rate-limited'
  );
}

/**
 * Summarizes the entire subagent tree honestly for the Agents sidebar header & tab badge.
 */
export function summarizeAgentSwarm(nodes: ReadonlyArray<SubagentTreeNode>): AgentSwarmSummary {
  let total = 0;
  let running = 0;
  let waiting = 0;
  let completed = 0;
  let failed = 0;
  let idle = 0;
  let hasNestedChildren = false;

  const walk = (list: ReadonlyArray<SubagentTreeNode>) => {
    for (const node of list) {
      total += 1;
      if (node.children.length > 0 && node.depth >= 1) {
        hasNestedChildren = true;
      }
      if (node.status === 'running' || node.status === 'streaming') {
        running += 1;
      } else if (node.status === 'waiting' || node.status === 'rate-limited') {
        waiting += 1;
      } else if (node.status === 'completed') {
        completed += 1;
      } else if (node.status === 'failed') {
        failed += 1;
      } else {
        idle += 1;
      }
      if (node.children.length > 0) walk(node.children);
    }
  };

  walk(nodes);

  const active = running + waiting;
  const isLive = active > 0;

  let headline = 'Research Council';
  let subline = `${total} specialist${total === 1 ? '' : 's'} · Standby`;

  if (running > 0) {
    headline = 'Working';
    subline = `${running} of ${total} active${waiting > 0 ? ` · ${waiting} needs input` : ''}`;
  } else if (waiting > 0) {
    headline = 'Needs input';
    subline = `${waiting} waiting · ${total} total`;
  } else if (failed > 0) {
    headline = 'Attention needed';
    subline = `${failed} failed · ${completed} done`;
  } else if (completed > 0 && completed === total) {
    headline = 'Run complete';
    subline = `${completed} specialist${completed === 1 ? '' : 's'} finished`;
  } else if (completed > 0) {
    headline = 'Research Council';
    subline = `${completed} of ${total} complete`;
  }

  return {
    total,
    active,
    running,
    waiting,
    completed,
    failed,
    idle,
    isLive,
    hasNestedChildren,
    headline,
    subline,
  };
}

export interface AgentTreeVisualRow {
  readonly node: SubagentTreeNode;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly isLastSibling: boolean;
  /** For each ancestor depth level, whether a vertical guide line should continue downward. */
  readonly ancestorGuides: ReadonlyArray<boolean>;
}

/**
 * Flattens the subagent tree with architectural tree-connector metadata (`isLastSibling`, `ancestorGuides`)
 * and optional active-only filtering so live agents are always effortless to focus on.
 */
export function buildAgentTreeVisualRows(
  roots: ReadonlyArray<SubagentTreeNode>,
  expandedIds: ReadonlySet<string>,
  opts?: { readonly activeOnly?: boolean; readonly autoExpandRoot?: boolean },
): AgentTreeVisualRow[] {
  const activeOnly = opts?.activeOnly ?? false;
  const autoExpandRoot = opts?.autoExpandRoot ?? true;

  const hasLiveDescendant = (node: SubagentTreeNode): boolean => {
    if (isAgentLiveStatus(node.status) || node.status === 'failed') return true;
    return node.children.some(hasLiveDescendant);
  };

  const out: AgentTreeVisualRow[] = [];

  const walk = (
    list: ReadonlyArray<SubagentTreeNode>,
    ancestorGuides: ReadonlyArray<boolean>,
  ) => {
    const filtered = activeOnly ? list.filter(hasLiveDescendant) : list;
    filtered.forEach((node, idx) => {
      const isLastSibling = idx === filtered.length - 1;
      const visibleChildren = activeOnly
        ? node.children.filter(hasLiveDescendant)
        : node.children;
      const hasChildren = visibleChildren.length > 0;
      const expanded =
        hasChildren &&
        (expandedIds.has(node.id) || (autoExpandRoot && node.depth === 0 && !expandedIds.has(`__collapsed:${node.id}`)));

      out.push({
        node,
        hasChildren,
        expanded,
        isLastSibling,
        ancestorGuides,
      });

      if (expanded) {
        const nextGuides = node.depth === 0 ? [] : [...ancestorGuides, !isLastSibling];
        walk(visibleChildren, nextGuides);
      }
    });
  };

  walk(roots, []);
  return out;
}
