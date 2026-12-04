import type { MemberRole, ModelCatalogEntry } from './types';

export interface SubAgentSpec {
  name: string;
  role: MemberRole;
  title?: string;
}

export interface SubAgentModelAssignment {
  agentName: string;
  role: MemberRole;
  model: string;
  provider: 'gemini' | 'coarena';
  shortLabel: string;
  rationale: string;
}

export interface SubAgentAllocationPlan {
  hasConfiguredModels: boolean;
  availablePool: Array<{
    id: string;
    shortLabel: string;
    provider: 'gemini' | 'coarena';
    tier: 'default' | 'fast' | 'deep';
  }>;
  coordinatorModel: string;
  assignments: Record<string, SubAgentModelAssignment>;
  assignmentList: SubAgentModelAssignment[];
  summary: string;
}

function scoreModelForRole(
  entry: ModelCatalogEntry,
  role: MemberRole,
  preferredModelId?: string,
): number {
  let score = 50;
  const id = entry.id.toLowerCase();

  // Base capability tier preference per role
  if (role === 'auditor') {
    if (entry.tier === 'deep') score += 32;
    else if (entry.tier === 'default') score += 22;
    else score += 10;
    if (/(carbon|neon|opus|sonnet|pro|o3|o4|r1|reasoning)/.test(id)) score += 12;
  } else if (role === 'author' || role === 'coordinator' || role === 'strategist') {
    if (entry.tier === 'deep') score += 28;
    else if (entry.tier === 'default') score += 25;
    else score += 10;
    if (/(neon|hydrogen|carbon|sonnet|opus|gpt-5|pro)/.test(id)) score += 10;
  } else if (role === 'scout' || role === 'extractor') {
    if (entry.tier === 'default') score += 28;
    else if (entry.tier === 'fast') score += 24;
    else score += 16;
    if (/(hydrogen|flash|lite|mini|haiku|fast)/.test(id)) score += 8;
  } else {
    // monitor / narrator
    if (entry.tier === 'fast') score += 30;
    else if (entry.tier === 'default') score += 20;
    else score += 8;
  }

  // Prefer live-discovered models confirmed by the user's API key
  if (entry.discoveredLive) score += 8;

  // Slightly prefer free-tier-callable models when no paid key is confirmed,
  // unless user explicitly selected a paid model
  if (!entry.requiresPaidKey) score += 4;

  // Respect user's explicit model preference for coordinator / primary work
  if (preferredModelId && entry.id === preferredModelId) {
    if (role === 'coordinator') score += 40;
    else if (role === 'author') score += 12;
  }

  return score;
}

/**
 * Filters the catalog strictly to models backed by an API key the user has actually configured.
 * Excludes unavailable models and models known to be quota-exhausted (unless all are exhausted).
 */
export function filterConfiguredCallableModels(params: {
  catalog: ModelCatalogEntry[];
  geminiConfigured: boolean;
  coarenaConfigured: boolean;
  exhaustedModelIds?: Iterable<string>;
  allowPaidGeminiModels?: boolean;
}): ModelCatalogEntry[] {
  const exhausted = new Set(params.exhaustedModelIds ?? []);

  const configured = params.catalog.filter((entry) => {
    if (!entry.available) return false;
    const provider = entry.provider ?? (entry.id.startsWith('coarena:') ? 'coarena' : 'gemini');
    if (provider === 'coarena') return params.coarenaConfigured;
    return params.geminiConfigured;
  });

  if (configured.length === 0) return [];

  // Filter out models already known to have hit daily quota, if alternatives remain
  const nonExhausted = configured.filter((m) => !exhausted.has(m.id));
  const pool = nonExhausted.length > 0 ? nonExhausted : configured;

  // If paid Gemini models haven't been explicitly unlocked/discovered live, keep them only if
  // no free-tier/Coarena models exist or if discovered live on the user's key
  if (params.allowPaidGeminiModels === false) {
    const safePool = pool.filter((m) => {
      const provider = m.provider ?? 'gemini';
      if (provider === 'coarena') return true;
      return !m.requiresPaidKey || Boolean(m.discoveredLive);
    });
    if (safePool.length > 0) return safePool;
  }

  return pool;
}

/**
 * Pure Coordinator Sub-Agent Model Allocator.
 *
 * Pulls ONLY models for which the user has a configured API key, then assigns
 * optimal models to the Coordinator, parallel Scouts, Authors, and Auditor:
 * - 1 model available: cleanly assigns that single model to all sub-agents & auditor.
 * - 2 models available: assigns the best model per role, allowing two scouts to share
 *   one model while placing the strongest/distinct model on the auditor or lead author.
 * - 3+ models available: distributes across distinct configured models for parallel
 *   speed and independent cross-model adversarial auditing.
 */
export function allocateSubAgentModels(params: {
  catalog: ModelCatalogEntry[];
  geminiConfigured: boolean;
  coarenaConfigured: boolean;
  subAgents: SubAgentSpec[];
  preferredCoordinatorModel?: string;
  exhaustedModelIds?: Iterable<string>;
  allowPaidGeminiModels?: boolean;
}): SubAgentAllocationPlan {
  const pool = filterConfiguredCallableModels({
    catalog: params.catalog,
    geminiConfigured: params.geminiConfigured,
    coarenaConfigured: params.coarenaConfigured,
    exhaustedModelIds: params.exhaustedModelIds,
    allowPaidGeminiModels: params.allowPaidGeminiModels,
  });

  const availablePool = pool.map((m) => ({
    id: m.id,
    shortLabel: m.shortLabel,
    provider: (m.provider ?? (m.id.startsWith('coarena:') ? 'coarena' : 'gemini')) as 'gemini' | 'coarena',
    tier: m.tier,
  }));

  if (pool.length === 0) {
    return {
      hasConfiguredModels: false,
      availablePool: [],
      coordinatorModel: params.preferredCoordinatorModel || 'gemini-4-hydrogen',
      assignments: {},
      assignmentList: [],
      summary: 'No configured API keys with callable models detected.',
    };
  }

  const rankFor = (role: MemberRole): ModelCatalogEntry[] =>
    [...pool].sort((a, b) => {
      const diff =
        scoreModelForRole(b, role, params.preferredCoordinatorModel) -
        scoreModelForRole(a, role, params.preferredCoordinatorModel);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });

  const coordinatorRanked = rankFor('coordinator');
  const coordinatorEntry = coordinatorRanked[0];

  const assignments: Record<string, SubAgentModelAssignment> = {};
  const assignmentList: SubAgentModelAssignment[] = [];

  const recordAssignment = (
    agentName: string,
    role: MemberRole,
    entry: ModelCatalogEntry,
    rationale: string,
  ) => {
    const provider = (entry.provider ?? (entry.id.startsWith('coarena:') ? 'coarena' : 'gemini')) as
      | 'gemini'
      | 'coarena';
    const item: SubAgentModelAssignment = {
      agentName,
      role,
      model: entry.id,
      provider,
      shortLabel: entry.shortLabel,
      rationale,
    };
    assignments[agentName] = item;
    assignmentList.push(item);
  };

  // Always record coordinator assignment if included (or keep coordinatorModel for reference)
  const scouts = params.subAgents.filter(
    (s) => s.role === 'scout' || s.role === 'extractor' || s.role === 'strategist',
  );
  const authors = params.subAgents.filter((s) => s.role === 'author');
  const auditors = params.subAgents.filter((s) => s.role === 'auditor');
  const coordinators = params.subAgents.filter((s) => s.role === 'coordinator');
  const observers = params.subAgents.filter(
    (s) => s.role === 'monitor' || s.role === 'narrator',
  );

  for (const coord of coordinators) {
    recordAssignment(
      coord.name,
      coord.role,
      coordinatorEntry,
      pool.length === 1
        ? `Only configured model available (${coordinatorEntry.shortLabel}); assigned as Council Chair.`
        : `Selected as Council Chair from ${pool.length} configured API-key model${pool.length === 1 ? '' : 's'}.`,
    );
  }

  // Author allocation: pick strongest synthesis model
  const authorRanked = rankFor('author');
  const primaryAuthorEntry = authorRanked[0];
  authors.forEach((author, idx) => {
    // If multiple authors and multiple strong models, allow alternating across top 2 synthesis models
    const candidate =
      authors.length > 1 && authorRanked.length >= 2 && idx % 2 === 1
        ? authorRanked[1]
        : primaryAuthorEntry;
    const rationale =
      pool.length === 1
        ? `Single configured model active; assigned ${candidate.shortLabel} for report synthesis.`
        : `Highest-ranked synthesis model (${candidate.shortLabel}) for structured drafting.`;
    recordAssignment(author.name, author.role, candidate, rationale);
  });

  // Auditor allocation: strongly prefer an independent, distinct high-reasoning model when ≥2 models exist
  const auditorRanked = rankFor('auditor');
  const authorModelIds = new Set(authors.map((a) => assignments[a.name]?.model).filter(Boolean));
  if (authorModelIds.size === 0) authorModelIds.add(coordinatorEntry.id);

  auditors.forEach((auditor) => {
    let chosen = auditorRanked[0];
    let rationale = '';

    if (pool.length === 1) {
      rationale = `Single configured model available; ${chosen.shortLabel} handles adversarial verification.`;
    } else {
      // Look for the best distinct model not used by the lead author (cross-provider bonus first)
      const distinctCrossProvider = auditorRanked.find(
        (m) =>
          !authorModelIds.has(m.id) &&
          (m.provider ?? 'gemini') !== (primaryAuthorEntry.provider ?? 'gemini'),
      );
      const distinctAny = auditorRanked.find((m) => !authorModelIds.has(m.id));
      const topAuditorScore = scoreModelForRole(auditorRanked[0], 'auditor');

      if (
        distinctCrossProvider &&
        scoreModelForRole(distinctCrossProvider, 'auditor') >= topAuditorScore - 18
      ) {
        chosen = distinctCrossProvider;
        rationale = `Cross-provider independent auditor (${chosen.shortLabel}) verifying ${primaryAuthorEntry.shortLabel} drafts.`;
      } else if (
        distinctAny &&
        scoreModelForRole(distinctAny, 'auditor') >= topAuditorScore - 16
      ) {
        chosen = distinctAny;
        rationale = `Independent verification model (${chosen.shortLabel}) distinct from drafting model (${primaryAuthorEntry.shortLabel}).`;
      } else {
        chosen = auditorRanked[0];
        rationale = `Strongest available reasoning model (${chosen.shortLabel}) assigned for strict claim-vs-source auditing.`;
      }
    }

    recordAssignment(auditor.name, auditor.role, chosen, rationale);
  });

  // Scout allocation: distribute smartly across configured fast/balanced models
  // (Allows 2 scouts to share the same model when 1–2 models exist, or spreads across distinct models for parallel diversity)
  const scoutRanked = rankFor('scout');
  scouts.forEach((scout, idx) => {
    let chosen: ModelCatalogEntry;
    let rationale: string;

    if (pool.length === 1) {
      chosen = scoutRanked[0];
      rationale = `Single configured model active; ${chosen.shortLabel} runs parallel scout track.`;
    } else if (pool.length === 2) {
      // With 2 models, pair scouts cleanly across the 2 models (or share best scout model when >2 scouts)
      chosen = scoutRanked[idx % 2];
      rationale =
        scouts.length > 2 && idx >= 2
          ? `Shared ${chosen.shortLabel} across parallel scout tracks within 2-model API pool.`
          : `Assigned ${chosen.shortLabel} from 2-model configured pool for track diversity.`;
    } else {
      // With 3+ models, rotate across top up-to-3 scout-capable models
      const scoutBand = scoutRanked.slice(0, Math.min(3, scoutRanked.length));
      chosen = scoutBand[idx % scoutBand.length];
      rationale = `Parallel scout track ${idx + 1} balanced onto ${chosen.shortLabel} (${chosen.tier} tier).`;
    }

    recordAssignment(scout.name, scout.role, chosen, rationale);
  });

  // Observer allocation (monitor / narrator): always fastest configured model
  const observerRanked = rankFor('monitor');
  const fastestObserver = observerRanked[0];
  observers.forEach((obs) => {
    recordAssignment(
      obs.name,
      obs.role,
      fastestObserver,
      `Lowest-latency configured model (${fastestObserver.shortLabel}) for lightweight observer loop.`,
    );
  });

  const uniqueAssignedCount = new Set(assignmentList.map((a) => a.model)).size;
  const summary =
    pool.length === 1
      ? `Pulled 1 configured model (${pool[0].shortLabel}); assigned across all ${assignmentList.length} council agents.`
      : `Pulled ${pool.length} configured API-key models; distributed ${uniqueAssignedCount} distinct model${uniqueAssignedCount === 1 ? '' : 's'} across ${assignmentList.length} agents.`;

  return {
    hasConfiguredModels: true,
    availablePool,
    coordinatorModel: coordinatorEntry.id,
    assignments,
    assignmentList,
    summary,
  };
}
