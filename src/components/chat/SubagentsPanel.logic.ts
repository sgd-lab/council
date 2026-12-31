/**
 * Pure projection, phase grouping, depth-clamping, elapsed formatting, and
 * virtualization flattening logic for `SubagentsPanel.tsx`.
 *
 * Works with both unified orchestration subagent projections (Phase 1 backend)
 * and fallback `CouncilMember[]` entries from legacy session snapshots.
 */

import type { CouncilMember, CouncilSession } from '../../council/types';
import type {
  AppThread,
  RuntimeRequest,
  SubagentRecord,
  SubagentThreadSummary,
} from '../../stores/orchestrationTypes';
import { formatDurationMs } from './TimelineWorkGroupRows.logic';

export type UnifiedSubagentStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type CanonicalWavePhase = 'Scout' | 'Critique' | 'Synthesis' | string;

export type SubagentActivityKind =
  | 'thinking'
  | 'reading'
  | 'searching'
  | 'writing'
  | 'tool'
  | 'waiting'
  | 'working'
  | 'done'
  | 'failed'
  | 'idle';

export interface SubagentEntry {
  readonly id: string;
  readonly threadId: string;
  readonly parentThreadId: string | null;
  readonly title: string;
  readonly wavePhase: CanonicalWavePhase;
  readonly role?: string | null;
  readonly modelId: string;
  readonly modelLabel: string;
  readonly provider?: string | null;
  readonly status: UnifiedSubagentStatus;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly currentActionPreview: string;
  readonly activityKind?: SubagentActivityKind;
  readonly interactive: boolean;
  readonly forkCount: number;
  readonly depth: number;
  readonly pendingQuestion?: string | null;
  readonly pendingApprovalLabel?: string | null;
  readonly pendingRequestId?: string | null;
  readonly pendingRequestOptions?: ReadonlyArray<string>;
  readonly workCount?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
  readonly agentName?: string | null;
}

export type SubagentFilterTab = 'all' | 'active' | 'waiting' | 'failed';

export interface ProviderBrandMeta {
  readonly code: string;
  readonly label: string;
  readonly badgeClass: string;
}

export function getProviderBrandMeta(provider?: string | null, modelId?: string | null): ProviderBrandMeta {
  const lowProv = (provider ?? '').toLowerCase();
  const lowModel = (modelId ?? '').toLowerCase();
  if (lowProv === 'anthropic' || lowModel.includes('claude')) {
    return { code: 'A', label: 'Anthropic', badgeClass: 'bg-warn-tint text-signal-warn border-warn-border/80' };
  }
  if (lowProv === 'openai' || lowModel.includes('gpt') || /\bo[134]\b/.test(lowModel)) {
    return { code: 'O', label: 'OpenAI', badgeClass: 'bg-done-tint text-signal-done border-done-border/80' };
  }
  if (lowProv === 'gemini' || lowProv === 'google' || lowModel.includes('gemini')) {
    return { code: 'G', label: 'Gemini', badgeClass: 'bg-accent-tint text-accent border-accent/35' };
  }
  if (lowProv === 'openrouter') {
    return { code: 'R', label: 'OpenRouter', badgeClass: 'bg-recessed text-ink-secondary border-hairline-strong' };
  }
  if (lowProv === 'ollama' || lowProv === 'lmstudio') {
    return { code: 'L', label: 'Local', badgeClass: 'bg-desk text-ink-secondary border-hairline-strong' };
  }
  if (lowProv === 'coarena') {
    return { code: 'C', label: 'CoArena', badgeClass: 'bg-accent-tint text-accent border-accent/35' };
  }
  return { code: 'M', label: provider || 'Model', badgeClass: 'bg-desk text-ink-muted border-hairline' };
}

/**
 * Normalizes raw model IDs and inconsistent labels (e.g. "Gpt 6 1 Sol",
 * "coarena:gpt-6-1-sol", "gemini-4-hydrogen", "gemini-3.1-flash-lite")
 * into consistent, crisp human-readable labels ("GPT-6.1 Sol", "Gemini 4 Hydrogen").
 */
export function formatDisplayModelName(modelId?: string | null, modelLabel?: string | null): string {
  const source = (modelLabel?.trim() || modelId?.trim() || '').trim();
  if (!source) return 'Default';

  // Strip provider prefix like "coarena:" or "byok:openai:" and repo slash prefix
  let cleaned = source;
  const colonIdx = cleaned.lastIndexOf(':');
  if (colonIdx > 0 && !/:free$/i.test(cleaned)) {
    cleaned = cleaned.slice(colonIdx + 1);
  } else {
    cleaned = cleaned.replace(/:free$/i, '');
    const firstColon = cleaned.indexOf(':');
    if (firstColon > 0) cleaned = cleaned.slice(firstColon + 1);
  }
  const slashIdx = cleaned.lastIndexOf('/');
  if (slashIdx >= 0) cleaned = cleaned.slice(slashIdx + 1);
  cleaned = cleaned.replace(/-preview$/i, '').trim();
  if (!cleaned) return 'Default';

  // Tokenize on spaces, hyphens, underscores while preserving decimal versions like 3.1
  const rawTokens = cleaned.split(/[\s_-]+/).filter(Boolean);
  if (rawTokens.length === 0) return 'Default';

  // Merge split single-digit minor version pairs like ["gpt", "6", "1", "sol"] -> ["GPT-6.1", "Sol"]
  const tokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i]!;
    const next = rawTokens[i + 1];
    const next2 = rawTokens[i + 2];

    if (/^gpt$/i.test(tok) && next && /^\d+(\.\d+)?$/.test(next)) {
      if (!next.includes('.') && next2 && /^\d+$/.test(next2)) {
        tokens.push(`GPT-${next}.${next2}`);
        i += 2;
      } else {
        tokens.push(`GPT-${next}`);
        i += 1;
      }
      continue;
    }

    if (/^gpt$/i.test(tok)) {
      tokens.push('GPT');
      continue;
    }
    if (/^o\d[a-z0-9]*$/i.test(tok)) {
      tokens.push(tok.toLowerCase());
      continue;
    }
    if (/^subq$/i.test(tok)) {
      tokens.push('SubQ');
      continue;
    }
    if (/^llm$/i.test(tok) || /^ai$/i.test(tok) || /^pro$/i.test(tok)) {
      tokens.push(tok.toUpperCase() === 'PRO' ? 'Pro' : tok.toUpperCase());
      continue;
    }
    if (/^\d+(\.\d+)*[a-z]?$/i.test(tok)) {
      // Combine adjacent single digits for non-GPT models too (e.g. "sonnet 4 5" -> "4.5")
      if (!tok.includes('.') && next && /^\d+$/.test(next)) {
        tokens.push(`${tok}.${next}`);
        i += 1;
      } else {
        tokens.push(tok);
      }
      continue;
    }
    tokens.push(tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase());
  }

  return tokens.join(' ');
}

/**
 * Classifies what a subagent is doing right now (or finished doing) from its status and preview text.
 */
export function inferSubagentActivityKind(
  preview: string | null | undefined,
  status: UnifiedSubagentStatus,
): SubagentActivityKind {
  if (status === 'waiting') return 'waiting';
  if (status === 'failed') return 'failed';
  if (status === 'completed') return 'done';
  if (status === 'cancelled' || status === 'queued') return 'idle';

  const low = (preview ?? '').toLowerCase();
  // Prioritize explicit action verbs so "Reading arXiv:2502.11402" is always reading, not searching
  if (/\b(think|thinking|reason|reasoning|analyz|analyzing|plan|planning|evaluat|weighing)\b/.test(low)) {
    return 'thinking';
  }
  if (/\b(read|reading|inspect|inspecting|extract|extracting|fetch|fetching|opening)\b/.test(low)) {
    return 'reading';
  }
  if (/\b(search|searching|query|querying|scouting)\b/.test(low)) {
    return 'searching';
  }
  if (/\b(draft|drafting|write|writing|synthesiz|edit|editing|compil)/.test(low)) {
    return 'writing';
  }
  if (/\b(tool|audit|auditing|verify|verifying|check|checking)\b/.test(low)) {
    return 'tool';
  }
  // Source-name fallbacks when no explicit action verb is present
  if (/\b(arxiv|openalex|crossref|pubmed|scout)\b/.test(low)) {
    return 'searching';
  }
  if (/\bpdf\b/.test(low)) {
    return 'reading';
  }
  return 'working';
}

/**
 * Removes redundant status prefixes ("Completed · 38 sources" -> "38 sources")
 * so list rows stay crisp and scannable without repeating the status badge.
 */
export function cleanSubagentActionPreview(
  raw: string | null | undefined,
  status: UnifiedSubagentStatus,
): string {
  const trimmed = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    if (status === 'running') return 'Working…';
    if (status === 'waiting') return 'Waiting for input';
    if (status === 'queued') return 'Queued';
    if (status === 'failed') return 'Run failed';
    if (status === 'cancelled') return 'Stopped';
    return '';
  }

  if (status === 'completed') {
    if (/^(completed|done|finished|submitted|integrated|standing by)\.?$/i.test(trimmed)) {
      return '';
    }
    const stripped = trimmed.replace(/^(completed|done|finished)\s*[·:\-–—]\s*/i, '').trim();
    return stripped;
  }

  if (status === 'cancelled' && /^(cancelled|canceled|stopped|standing by)\.?$/i.test(trimmed)) {
    return '';
  }

  return trimmed;
}

export function formatCompactTokens(tokens?: number): string | null {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens < 1000) return `${Math.round(tokens)}`;
  if (tokens < 100_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${Math.round(tokens / 1000)}k`;
}

export function formatCompactCost(costUsd?: number): string | null {
  if (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd <= 0) return null;
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  if (costUsd < 1) return `$${costUsd.toFixed(3)}`;
  return `$${costUsd.toFixed(2)}`;
}

/**
 * Filters subagent entries by status tab and free-text query while retaining
 * ancestor nodes so the tree rails remain coherent.
 */
export function filterSubagentEntries(
  entries: ReadonlyArray<SubagentEntry>,
  filterTab: SubagentFilterTab,
  query: string,
): SubagentEntry[] {
  const cleanQuery = query.trim().toLowerCase();
  if (filterTab === 'all' && !cleanQuery) return entries.slice();

  const byId = new Map<string, SubagentEntry>();
  for (const e of entries) byId.set(e.id, e);

  const matched = new Set<string>();
  for (const e of entries) {
    const tabOk =
      filterTab === 'all' ||
      (filterTab === 'active' && (e.status === 'running' || e.status === 'queued' || e.status === 'waiting')) ||
      (filterTab === 'waiting' && e.status === 'waiting') ||
      (filterTab === 'failed' && e.status === 'failed');
    if (!tabOk) continue;

    if (cleanQuery) {
      const hay = `${e.title} ${e.modelLabel} ${e.wavePhase} ${e.currentActionPreview} ${e.role ?? ''}`.toLowerCase();
      if (!hay.includes(cleanQuery)) continue;
    }

    matched.add(e.id);
    // Keep ancestors in view so tree hierarchy stays intact.
    let cur = e.parentThreadId;
    const guard = new Set<string>([e.id]);
    while (cur && byId.has(cur) && !guard.has(cur)) {
      guard.add(cur);
      matched.add(cur);
      cur = byId.get(cur)!.parentThreadId;
    }
  }

  return entries.filter((e) => matched.has(e.id));
}

export type SubagentsVirtualRow =
  | {
      readonly kind: 'phase';
      readonly key: string;
      readonly phase: CanonicalWavePhase;
      readonly totalCount: number;
      readonly activeCount: number;
      readonly failedCount: number;
      readonly waitingCount: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: 'agent';
      readonly key: string;
      readonly entry: SubagentEntry;
      readonly hasChildren: boolean;
      readonly expanded: boolean;
    };

export const MAX_SUBAGENT_TREE_DEPTH = 3;

const PHASE_ORDER: Record<string, number> = {
  Scout: 0,
  Critique: 1,
  Synthesis: 2,
};

export function isSubagentActive(status: UnifiedSubagentStatus): boolean {
  return status === 'running' || status === 'queued' || status === 'waiting';
}

export function isSubagentRunningLike(status: UnifiedSubagentStatus): boolean {
  return status === 'running' || status === 'queued';
}

export function normalizeSubagentStatus(raw: string | undefined | null): UnifiedSubagentStatus {
  switch ((raw ?? '').toLowerCase()) {
    case 'running':
    case 'working':
    case 'starting':
    case 'streaming':
    case 'active':
      return 'running';
    case 'waiting':
    case 'rate_limited':
    case 'rate-limited':
    case 'needs_input':
    case 'pending_approval':
      return 'waiting';
    case 'completed':
    case 'done':
    case 'complete':
    case 'submitted':
    case 'integrated':
      return 'completed';
    case 'failed':
    case 'error':
    case 'stalled':
      return 'failed';
    case 'cancelled':
    case 'canceled':
    case 'killed':
    case 'interrupted':
    case 'stopped':
      return 'cancelled';
    case 'queued':
    case 'pending':
    case 'idle':
    default:
      return 'queued';
  }
}

export function inferWavePhaseFromRole(role?: string | null, explicitPhase?: string | null): CanonicalWavePhase {
  if (explicitPhase && explicitPhase.trim().length > 0) {
    const clean = explicitPhase.trim();
    const low = clean.toLowerCase();
    if (low === 'scout' || low === 'scouting' || low === 'research' || low === 'discovery') return 'Scout';
    if (low === 'critique' || low === 'audit' || low === 'auditing' || low === 'review' || low === 'storm') return 'Critique';
    if (low === 'synthesis' || low === 'synthesizing' || low === 'draft' || low === 'author' || low === 'writing') return 'Synthesis';
    return clean;
  }
  switch ((role ?? '').toLowerCase()) {
    case 'auditor':
    case 'critic':
    case 'reviewer':
      return 'Critique';
    case 'author':
    case 'synthesizer':
    case 'narrator':
    case 'strategist':
      return 'Synthesis';
    case 'scout':
    case 'extractor':
    case 'researcher':
    default:
      return 'Scout';
  }
}

export function formatShortModelLabel(modelId?: string | null): string {
  if (!modelId || !modelId.trim()) return 'Default';
  const raw = modelId.trim();
  const colonIdx = raw.indexOf(':');
  const afterProv = colonIdx > 0 ? raw.slice(colonIdx + 1) : raw;
  const slashIdx = afterProv.lastIndexOf('/');
  const leaf = slashIdx >= 0 ? afterProv.slice(slashIdx + 1) : afterProv;
  return leaf.replace(/-preview$/i, '');
}

export function inferProviderFromModel(modelId?: string | null, explicit?: string | null): string | null {
  if (explicit && explicit.trim()) return explicit.trim().toLowerCase();
  if (!modelId) return null;
  const low = modelId.trim().toLowerCase();
  const colonIdx = low.indexOf(':');
  if (colonIdx > 0) return low.slice(0, colonIdx);
  if (low.startsWith('gemini')) return 'gemini';
  if (low.startsWith('claude')) return 'anthropic';
  if (low.startsWith('gpt-') || low.startsWith('o1') || low.startsWith('o3') || low.startsWith('o4')) return 'openai';
  if (low.includes('ollama')) return 'ollama';
  return null;
}

export function formatSubagentElapsed(
  entry: Pick<SubagentEntry, 'status' | 'startedAt' | 'completedAt'>,
  nowMs: number = Date.now(),
): string {
  const startMs = entry.startedAt ? Date.parse(entry.startedAt) : Number.NaN;
  const endMs = entry.completedAt ? Date.parse(entry.completedAt) : Number.NaN;
  const hasDuration = Number.isFinite(startMs) && (Number.isFinite(endMs) || isSubagentActive(entry.status));
  const elapsedLabel = hasDuration
    ? formatDurationMs(Math.max(0, (Number.isFinite(endMs) ? endMs : nowMs) - startMs))
    : null;

  if (entry.status === 'running') {
    return elapsedLabel ? `Working · ${elapsedLabel}` : 'Working';
  }
  if (entry.status === 'queued') {
    return 'Queued';
  }
  if (entry.status === 'waiting') {
    return elapsedLabel ? `Waiting · ${elapsedLabel}` : 'Waiting';
  }
  if (entry.status === 'failed') {
    return 'Failed';
  }
  if (entry.status === 'cancelled') {
    return 'Stopped';
  }
  return elapsedLabel ?? 'Done';
}

export function formatSubagentFooterSummary(entries: ReadonlyArray<SubagentEntry>): string {
  let running = 0;
  let done = 0;
  for (const e of entries) {
    if (e.status === 'running' || e.status === 'queued' || e.status === 'waiting') {
      running += 1;
    } else if (e.status === 'completed') {
      done += 1;
    }
  }
  const total = entries.length;
  return `${running} running · ${done} done · ${total} subagent${total === 1 ? '' : 's'}`;
}

export interface SubagentSourceInput {
  readonly session?: CouncilSession | null;
  readonly threadsById?: Readonly<Record<string, AppThread>>;
  readonly subagents?: ReadonlyArray<SubagentRecord>;
  readonly subagentSummaries?: ReadonlyArray<SubagentThreadSummary>;
  readonly pendingRequests?: ReadonlyArray<RuntimeRequest>;
  readonly rootThreadId?: string | null;
}

/**
 * Unifies Phase 1 orchestration child threads, `SubagentThreadSummary` records,
 * and bubbled `RuntimeRequest` items with fallback `session.members` so the panel
 * always renders rich, accurate subagent rows.
 */
export function buildUnifiedSubagentEntries(input: SubagentSourceInput): SubagentEntry[] {
  const rawById = new Map<string, Omit<SubagentEntry, 'forkCount' | 'depth'>>();
  const threadList = Object.values(input.threadsById ?? {});
  const rootId = input.rootThreadId ?? (input.session?.id ? `root:${input.session.id}` : null);
  const altRootId = input.session?.id ?? null;

  const pendingReqBySource = new Map<string, RuntimeRequest>();
  for (const req of input.pendingRequests ?? []) {
    if (req.status !== 'pending') continue;
    const key = req.sourceThreadId || req.threadId;
    if (key && !pendingReqBySource.has(key)) pendingReqBySource.set(key, req);
  }

  for (const summary of input.subagentSummaries ?? []) {
    const id = summary.threadId || summary.id;
    const parentId = summary.lineage?.parentThreadId ?? null;
    const normalizedParent =
      parentId && parentId !== rootId && parentId !== altRootId ? parentId : null;
    const pendingReq = pendingReqBySource.get(id) ?? pendingReqBySource.get(summary.threadId);
    rawById.set(id, {
      id,
      threadId: summary.threadId || id,
      parentThreadId: normalizedParent,
      title: summary.title || id,
      wavePhase: inferWavePhaseFromRole(summary.role, summary.wavePhase),
      role: summary.role ?? null,
      modelId: summary.model || '',
      modelLabel: summary.modelLabel || formatShortModelLabel(summary.model),
      provider: inferProviderFromModel(summary.model, summary.provider),
      status: pendingReq ? 'waiting' : normalizeSubagentStatus(summary.status),
      startedAt: summary.startedAt ?? null,
      completedAt: summary.completedAt ?? null,
      currentActionPreview:
        pendingReq?.prompt ||
        summary.pendingRequestPrompt ||
        summary.currentActionPreview ||
        'Standing by',
      interactive: summary.interactive,
      pendingQuestion: pendingReq?.prompt ?? summary.pendingRequestPrompt ?? null,
      pendingApprovalLabel: pendingReq?.kind ?? summary.pendingRequestKind ?? null,
      pendingRequestId: pendingReq?.id ?? summary.pendingRequestId ?? null,
      pendingRequestOptions: pendingReq?.options,
      workCount: summary.workCount,
      inputTokens: summary.inputTokens,
      outputTokens: summary.outputTokens,
      costUsd: summary.costUsd,
      agentName: null,
    });
  }

  for (const t of threadList) {
    if ((rootId && t.id === rootId) || (altRootId && t.id === altRootId)) continue;
    if (!t.delegated && !t.parentThreadId) continue;
    const rawParent = t.lineage?.parentThreadId ?? t.parentThreadId ?? null;
    const parentThreadId =
      rawParent && rawParent !== rootId && rawParent !== altRootId ? rawParent : null;
    const pendingReq = pendingReqBySource.get(t.id);
    const existing = rawById.get(t.id);
    rawById.set(t.id, {
      id: t.id,
      threadId: t.id,
      parentThreadId: parentThreadId ?? existing?.parentThreadId ?? null,
      title: t.title || existing?.title || t.id,
      wavePhase: inferWavePhaseFromRole(t.role, t.wavePhase ?? existing?.wavePhase),
      role: t.role ?? existing?.role ?? null,
      modelId: t.modelSelection.model,
      modelLabel: t.modelLabel || existing?.modelLabel || formatShortModelLabel(t.modelSelection.model),
      provider: inferProviderFromModel(t.modelSelection.model, t.modelSelection.provider),
      status: pendingReq ? 'waiting' : normalizeSubagentStatus(t.status),
      startedAt: t.startedAt ?? existing?.startedAt ?? t.createdAt ?? null,
      completedAt:
        t.completedAt ??
        existing?.completedAt ??
        (t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled'
          ? t.updatedAt
          : null),
      currentActionPreview:
        pendingReq?.prompt ||
        t.currentActionPreview ||
        existing?.currentActionPreview ||
        t.brief ||
        'Standing by',
      interactive: t.interactive ?? existing?.interactive ?? true,
      pendingQuestion: pendingReq?.prompt ?? existing?.pendingQuestion ?? null,
      pendingApprovalLabel: pendingReq?.kind ?? existing?.pendingApprovalLabel ?? null,
      pendingRequestId: pendingReq?.id ?? existing?.pendingRequestId ?? null,
      pendingRequestOptions: pendingReq?.options ?? existing?.pendingRequestOptions,
      workCount: existing?.workCount,
      inputTokens: existing?.inputTokens,
      outputTokens: existing?.outputTokens,
      costUsd: existing?.costUsd,
      agentName: existing?.agentName ?? null,
    });
  }

  for (const s of input.subagents ?? []) {
    const id = s.childThreadId || s.id;
    const existing = rawById.get(id);
    const modelId = s.model ?? existing?.modelId ?? '';
    const rawParent = s.lineage?.parentThreadId ?? (s.threadId !== rootId && s.threadId !== altRootId ? s.threadId : null);
    const pendingReq = pendingReqBySource.get(id);
    rawById.set(id, {
      id,
      threadId: s.childThreadId || existing?.threadId || s.threadId,
      parentThreadId: rawParent ?? existing?.parentThreadId ?? null,
      title: s.label || existing?.title || s.nativeTaskId,
      wavePhase: inferWavePhaseFromRole(existing?.role, s.wavePhase ?? existing?.wavePhase),
      role: existing?.role ?? null,
      modelId,
      modelLabel: s.modelLabel || existing?.modelLabel || formatShortModelLabel(modelId),
      provider: existing?.provider ?? inferProviderFromModel(modelId),
      status: pendingReq ? 'waiting' : normalizeSubagentStatus(s.status),
      startedAt: s.startedAt ?? existing?.startedAt ?? null,
      completedAt: s.completedAt ?? existing?.completedAt ?? null,
      currentActionPreview:
        pendingReq?.prompt ||
        s.currentActionPreview ||
        s.result ||
        existing?.currentActionPreview ||
        'Standing by',
      interactive: s.interactive ?? existing?.interactive ?? true,
      pendingQuestion: pendingReq?.prompt ?? existing?.pendingQuestion ?? null,
      pendingApprovalLabel: pendingReq?.kind ?? existing?.pendingApprovalLabel ?? null,
      pendingRequestId: pendingReq?.id ?? existing?.pendingRequestId ?? null,
      pendingRequestOptions: pendingReq?.options ?? existing?.pendingRequestOptions,
      workCount: existing?.workCount,
      inputTokens: existing?.inputTokens,
      outputTokens: existing?.outputTokens,
      costUsd: existing?.costUsd,
      agentName: existing?.agentName ?? s.label ?? null,
    });
  }

  // Fallback / enrichment from CouncilSession members when orchestration store has none.
  if (rawById.size === 0 && input.session?.members) {
    const members = input.session.members.filter((m: CouncilMember) => m.name !== 'coordinator');
    const idByName = new Map<string, string>();
    for (const m of members) {
      idByName.set(m.name, `member:${m.name}`);
    }
    for (const m of members) {
      const id = `member:${m.name}`;
      const parentId =
        m.parentAgent && m.parentAgent !== 'coordinator' && idByName.has(m.parentAgent)
          ? idByName.get(m.parentAgent)!
          : null;
      const mappedStatus: UnifiedSubagentStatus =
        m.state === 'working'
          ? 'running'
          : m.state === 'stalled'
            ? 'failed'
            : m.state === 'killed'
              ? 'cancelled'
              : m.handoffStatus === 'submitted' || m.handoffStatus === 'integrated' || m.turnCount > 0
                ? 'completed'
                : 'queued';
      rawById.set(id, {
        id,
        threadId: id,
        parentThreadId: parentId,
        title: m.title || m.name,
        wavePhase: inferWavePhaseFromRole(m.role),
        role: m.role,
        modelId: m.model,
        modelLabel: formatShortModelLabel(m.model),
        provider: inferProviderFromModel(m.model),
        status: mappedStatus,
        startedAt: m.addedAt ?? null,
        completedAt: mappedStatus === 'completed' ? m.lastPostTime ?? m.addedAt ?? null : null,
        currentActionPreview:
          m.currentAction || m.lastSearchQuery || (m.lastError ? m.lastError : m.brief.slice(0, 120)) || 'Standing by',
        interactive: m.state !== 'killed',
        pendingQuestion: null,
        pendingApprovalLabel: null,
        agentName: m.name,
      });
    }
  }

  // Compute forkCount and depth (clamped at MAX_SUBAGENT_TREE_DEPTH = 3).
  const childrenMap = new Map<string, string[]>();
  for (const item of rawById.values()) {
    if (item.parentThreadId && rawById.has(item.parentThreadId) && item.parentThreadId !== item.id) {
      const list = childrenMap.get(item.parentThreadId) ?? [];
      list.push(item.id);
      childrenMap.set(item.parentThreadId, list);
    }
  }

  const depthCache = new Map<string, number>();
  const resolveDepth = (id: string, visiting = new Set<string>()): number => {
    const cached = depthCache.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    const item = rawById.get(id);
    if (!item?.parentThreadId || !rawById.has(item.parentThreadId) || item.parentThreadId === id) {
      depthCache.set(id, 0);
      return 0;
    }
    visiting.add(id);
    const d = Math.min(MAX_SUBAGENT_TREE_DEPTH, resolveDepth(item.parentThreadId, visiting) + 1);
    visiting.delete(id);
    depthCache.set(id, d);
    return d;
  };

  const results: SubagentEntry[] = [];
  for (const item of rawById.values()) {
    const normalizedModelLabel = formatDisplayModelName(item.modelId, item.modelLabel);
    results.push({
      ...item,
      modelLabel: normalizedModelLabel,
      activityKind: inferSubagentActivityKind(item.currentActionPreview, item.status),
      forkCount: (childrenMap.get(item.id) ?? []).length,
      depth: resolveDepth(item.id),
    });
  }
  return results;
}

/**
 * Groups subagents by `wavePhase` (`Scout`, `Critique`, `Synthesis`, etc.), keeps
 * nested parent -> child ordering up to depth 3, and auto-expands phases ONLY
 * while actively running unless the user manually toggled that phase.
 */
export function buildSubagentsVirtualRows(params: {
  entries: ReadonlyArray<SubagentEntry>;
  phaseManualExpanded: Readonly<Record<string, boolean>>;
  collapsedAgentIds: ReadonlySet<string>;
}): SubagentsVirtualRow[] {
  const { entries, phaseManualExpanded, collapsedAgentIds } = params;
  if (entries.length === 0) return [];

  const byId = new Map<string, SubagentEntry>();
  const childrenByParent = new Map<string, SubagentEntry[]>();
  for (const e of entries) byId.set(e.id, e);
  for (const e of entries) {
    if (e.parentThreadId && byId.has(e.parentThreadId) && e.parentThreadId !== e.id) {
      const list = childrenByParent.get(e.parentThreadId) ?? [];
      list.push(e);
      childrenByParent.set(e.parentThreadId, list);
    }
  }

  // Group top-level entries (no parent in set) by wavePhase.
  const rootsByPhase = new Map<CanonicalWavePhase, SubagentEntry[]>();
  for (const e of entries) {
    if (e.parentThreadId && byId.has(e.parentThreadId) && e.parentThreadId !== e.id) {
      continue;
    }
    const list = rootsByPhase.get(e.wavePhase) ?? [];
    list.push(e);
    rootsByPhase.set(e.wavePhase, list);
  }

  const orderedPhases = [...rootsByPhase.keys()].sort((a, b) => {
    const ra = PHASE_ORDER[a] ?? 99;
    const rb = PHASE_ORDER[b] ?? 99;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });

  const rows: SubagentsVirtualRow[] = [];

  for (const phase of orderedPhases) {
    const phaseRoots = rootsByPhase.get(phase) ?? [];
    const subtreeItems: SubagentEntry[] = [];
    const visited = new Set<string>();
    const collect = (node: SubagentEntry) => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      subtreeItems.push(node);
      for (const child of childrenByParent.get(node.id) ?? []) collect(child);
    };
    for (const r of phaseRoots) collect(r);

    const activeCount = subtreeItems.filter((i) => isSubagentActive(i.status)).length;
    const failedCount = subtreeItems.filter((i) => i.status === 'failed').length;
    const waitingCount = subtreeItems.filter((i) => i.status === 'waiting').length;
    const expanded = phaseManualExpanded[phase] ?? activeCount > 0;

    rows.push({
      kind: 'phase',
      key: `phase:${phase}`,
      phase,
      totalCount: subtreeItems.length,
      activeCount,
      failedCount,
      waitingCount,
      expanded,
    });

    if (!expanded) continue;

    const walked = new Set<string>();
    const walk = (node: SubagentEntry) => {
      if (walked.has(node.id)) return;
      walked.add(node.id);
      const children = childrenByParent.get(node.id) ?? [];
      const hasChildren = children.length > 0;
      const nodeExpanded = hasChildren && !collapsedAgentIds.has(node.id);
      rows.push({
        kind: 'agent',
        key: `agent:${node.id}`,
        entry: node,
        hasChildren,
        expanded: nodeExpanded,
      });
      if (nodeExpanded) {
        for (const child of children) walk(child);
      }
    };

    for (const r of phaseRoots) walk(r);
  }

  return rows;
}
