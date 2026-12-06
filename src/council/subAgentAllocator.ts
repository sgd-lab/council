import type { LlmProviderId, MemberRole, ModelCatalogEntry, SessionModelPolicy } from './types';
import { getModelProvider, getQuarantinedModelIds } from './modelResilience';

export interface SubAgentSpec {
  name: string;
  role: MemberRole;
  title?: string;
}

export interface SubAgentModelAssignment {
  agentName: string;
  role: MemberRole;
  model: string;
  provider: LlmProviderId;
  shortLabel: string;
  rationale: string;
}

export interface SubAgentAllocationPlan {
  hasConfiguredModels: boolean;
  availablePool: Array<{
    id: string;
    shortLabel: string;
    provider: LlmProviderId;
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
    if (entry.tier === 'fast') score += 30;
    else if (entry.tier === 'default') score += 20;
    else score += 8;
  }

  if (entry.discoveredLive) score += 8;
  if (!entry.requiresPaidKey) score += 4;

  if (preferredModelId && entry.id === preferredModelId) {
    if (role === 'coordinator') score += 120;
    else if (role === 'author') score += 12;
  }

  return score;
}

export function filterConfiguredCallableModels(params: {
  catalog: ModelCatalogEntry[];
  geminiConfigured: boolean;
  coarenaConfigured: boolean;
  subqConfigured?: boolean;
  crowllmConfigured?: boolean;
  exhaustedModelIds?: Iterable<string>;
  allowPaidGeminiModels?: boolean;
  modelPolicy?: SessionModelPolicy;
}): ModelCatalogEntry[] {
  const exhausted = new Set([...(params.exhaustedModelIds ?? []), ...getQuarantinedModelIds()]);
  const blockedProviders = new Set(params.modelPolicy?.blockedProviders ?? []);
  const allowedModelIds =
    params.modelPolicy?.allowedModelIds && params.modelPolicy.allowedModelIds.length > 0
      ? new Set(params.modelPolicy.allowedModelIds)
      : null;

  const configured = params.catalog.filter((entry) => {
    if (!entry.available) return false;
    const provider = getModelProvider(entry.id, entry);
    if (blockedProviders.has(provider)) return false;
    if (allowedModelIds && !allowedModelIds.has(entry.id)) return false;
    if (provider === 'coarena') return params.coarenaConfigured;
    if (provider === 'subq') return Boolean(params.subqConfigured);
    if (provider === 'crowllm') return Boolean(params.crowllmConfigured);
    return params.geminiConfigured;
  });

  if (configured.length === 0) return [];

  const nonExhausted = configured.filter((m) => !exhausted.has(m.id));
  const pool = nonExhausted.length > 0 ? nonExhausted : configured;

  if (params.allowPaidGeminiModels === false) {
    const safePool = pool.filter((m) => {
      const provider = getModelProvider(m.id, m);
      if (provider !== 'gemini') return true;
      return !m.requiresPaidKey || Boolean(m.discoveredLive);
    });
    if (safePool.length > 0) return safePool;
  }

  return pool;
}

export function allocateSubAgentModels(params: {
  catalog: ModelCatalogEntry[];
  geminiConfigured: boolean;
  coarenaConfigured: boolean;
  subqConfigured?: boolean;
  crowllmConfigured?: boolean;
  subAgents: SubAgentSpec[];
  preferredCoordinatorModel?: string;
  exhaustedModelIds?: Iterable<string>;
  allowPaidGeminiModels?: boolean;
  modelPolicy?: SessionModelPolicy;
}): SubAgentAllocationPlan {
  const pool = filterConfiguredCallableModels({
    catalog: params.catalog,
    geminiConfigured: params.geminiConfigured,
    coarenaConfigured: params.coarenaConfigured,
    subqConfigured: params.subqConfigured,
    crowllmConfigured: params.crowllmConfigured,
    exhaustedModelIds: params.exhaustedModelIds,
    allowPaidGeminiModels: params.allowPaidGeminiModels,
    modelPolicy: params.modelPolicy,
  });

  const availablePool = pool.map((m) => ({
    id: m.id,
    shortLabel: m.shortLabel,
    provider: getModelProvider(m.id, m),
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

  const subAgentRestrictedIds =
    params.modelPolicy?.subAgentAllowedModelIds &&
    params.modelPolicy.subAgentAllowedModelIds.length > 0
      ? params.modelPolicy.subAgentAllowedModelIds
      : undefined;

  const restrictedSubAgentPool = subAgentRestrictedIds
    ? filterConfiguredCallableModels({
        catalog: params.catalog,
        geminiConfigured: params.geminiConfigured,
        coarenaConfigured: params.coarenaConfigured,
        subqConfigured: params.subqConfigured,
        crowllmConfigured: params.crowllmConfigured,
        exhaustedModelIds: params.exhaustedModelIds,
        allowPaidGeminiModels: params.allowPaidGeminiModels,
        modelPolicy: {
          ...params.modelPolicy,
          allowedModelIds: subAgentRestrictedIds,
        },
      })
    : [];

  const subAgentPool = restrictedSubAgentPool.length > 0 ? restrictedSubAgentPool : pool;
  const subAgentPolicyActive = restrictedSubAgentPool.length > 0;

  const rankFor = (role: MemberRole): ModelCatalogEntry[] => {
    const activePool = role === 'coordinator' ? pool : subAgentPool;
    const pref = role === 'coordinator' || !subAgentPolicyActive ? params.preferredCoordinatorModel : undefined;
    return [...activePool].sort((a, b) => {
      const diff =
        scoreModelForRole(b, role, pref) -
        scoreModelForRole(a, role, pref);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });
  };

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
    const provider = getModelProvider(entry.id, entry);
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

  const authorRanked = rankFor('author');
  const primaryAuthorEntry = authorRanked[0];
  authors.forEach((author, idx) => {
    const candidate =
      authors.length > 1 && authorRanked.length >= 2 && idx % 2 === 1
        ? authorRanked[1]
        : primaryAuthorEntry;
    const rationale = subAgentPolicyActive
      ? `User sub-agent model policy applied (${candidate.shortLabel}) for structured drafting.`
      : subAgentPool.length === 1
        ? `Single configured model active; assigned ${candidate.shortLabel} for report synthesis.`
        : `Highest-ranked synthesis model (${candidate.shortLabel}) for structured drafting.`;
    recordAssignment(author.name, author.role, candidate, rationale);
  });

  const auditorRanked = rankFor('auditor');
  const authorModelIds = new Set(authors.map((a) => assignments[a.name]?.model).filter(Boolean));
  if (authorModelIds.size === 0) authorModelIds.add(coordinatorEntry.id);

  auditors.forEach((auditor) => {
    let chosen = auditorRanked[0];
    let rationale = '';

    if (subAgentPool.length === 1) {
      rationale = subAgentPolicyActive
        ? `User sub-agent model policy applied (${chosen.shortLabel}) for adversarial verification.`
        : `Single configured model available; ${chosen.shortLabel} handles adversarial verification.`;
    } else {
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
        rationale = subAgentPolicyActive
          ? `User sub-agent model policy applied; cross-provider auditor (${chosen.shortLabel}) verifying drafts.`
          : `Cross-provider independent auditor (${chosen.shortLabel}) verifying ${primaryAuthorEntry.shortLabel} drafts.`;
      } else if (
        distinctAny &&
        scoreModelForRole(distinctAny, 'auditor') >= topAuditorScore - 16
      ) {
        chosen = distinctAny;
        rationale = subAgentPolicyActive
          ? `User sub-agent model policy applied; independent auditor (${chosen.shortLabel}).`
          : `Independent verification model (${chosen.shortLabel}) distinct from drafting model (${primaryAuthorEntry.shortLabel}).`;
      } else {
        chosen = auditorRanked[0];
        rationale = subAgentPolicyActive
          ? `User sub-agent model policy applied (${chosen.shortLabel}) for claim-vs-source auditing.`
          : `Strongest available reasoning model (${chosen.shortLabel}) assigned for strict claim-vs-source auditing.`;
      }
    }

    recordAssignment(auditor.name, auditor.role, chosen, rationale);
  });

  const scoutRanked = rankFor('scout');
  scouts.forEach((scout, idx) => {
    let chosen: ModelCatalogEntry;
    let rationale: string;

    if (subAgentPool.length === 1) {
      chosen = scoutRanked[0];
      rationale = subAgentPolicyActive
        ? `User sub-agent model policy applied; ${chosen.shortLabel} runs parallel scout track.`
        : `Single configured model active; ${chosen.shortLabel} runs parallel scout track.`;
    } else if (subAgentPool.length === 2) {
      chosen = scoutRanked[idx % 2];
      rationale = subAgentPolicyActive
        ? `User sub-agent model policy applied; assigned ${chosen.shortLabel} for scout track ${idx + 1}.`
        : scouts.length > 2 && idx >= 2
          ? `Shared ${chosen.shortLabel} across parallel scout tracks within 2-model API pool.`
          : `Assigned ${chosen.shortLabel} from 2-model configured pool for track diversity.`;
    } else {
      const scoutBand = scoutRanked.slice(0, Math.min(3, scoutRanked.length));
      chosen = scoutBand[idx % scoutBand.length];
      rationale = subAgentPolicyActive
        ? `User sub-agent model policy applied; scout track ${idx + 1} assigned ${chosen.shortLabel}.`
        : `Parallel scout track ${idx + 1} balanced onto ${chosen.shortLabel} (${chosen.tier} tier).`;
    }

    recordAssignment(scout.name, scout.role, chosen, rationale);
  });

  const observerRanked = rankFor('monitor');
  const fastestObserver = observerRanked[0];
  observers.forEach((obs) => {
    recordAssignment(
      obs.name,
      obs.role,
      fastestObserver,
      subAgentPolicyActive
        ? `User sub-agent model policy applied (${fastestObserver.shortLabel}) for observer loop.`
        : `Lowest-latency configured model (${fastestObserver.shortLabel}) for lightweight observer loop.`,
    );
  });

  const uniqueAssignedCount = new Set(assignmentList.map((a) => a.model)).size;
  const summary = subAgentPolicyActive
    ? `Coordinator kept ${coordinatorEntry.shortLabel}; restricted all ${assignmentList.length - coordinators.length} sub-agents to ${subAgentPool.map((m) => m.shortLabel).join(', ')} per user directive.`
    : pool.length === 1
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
