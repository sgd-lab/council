import type {
  LlmProviderId,
  MemberRole,
  ModelCatalogEntry,
  RoutingPresetId,
  RoutingTaskKind,
  SessionModelPolicy,
} from './types';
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

export interface ProviderConfiguredFlags {
  geminiConfigured: boolean;
  coarenaConfigured: boolean;
  subqConfigured?: boolean;
  crowllmConfigured?: boolean;
  openaiConfigured?: boolean;
  anthropicConfigured?: boolean;
  openrouterConfigured?: boolean;
  ollamaConfigured?: boolean;
  lmstudioConfigured?: boolean;
  customConfigured?: boolean;
  /** Optional unified map keyed by all 10 LlmProviderId values (takes precedence over flat flags). */
  providerConfigured?: Partial<Record<LlmProviderId, boolean>>;
}

function isProviderFlagConfigured(
  provider: LlmProviderId,
  params: ProviderConfiguredFlags,
): boolean {
  if (params.providerConfigured && typeof params.providerConfigured[provider] === 'boolean') {
    return Boolean(params.providerConfigured[provider]);
  }
  switch (provider) {
    case 'gemini':
      return Boolean(params.geminiConfigured);
    case 'coarena':
      return Boolean(params.coarenaConfigured);
    case 'subq':
      return Boolean(params.subqConfigured);
    case 'crowllm':
      return Boolean(params.crowllmConfigured);
    case 'openai':
      return Boolean(params.openaiConfigured);
    case 'anthropic':
      return Boolean(params.anthropicConfigured);
    case 'openrouter':
      return Boolean(params.openrouterConfigured);
    case 'ollama':
      return Boolean(params.ollamaConfigured);
    case 'lmstudio':
      return Boolean(params.lmstudioConfigured);
    case 'custom':
      return Boolean(params.customConfigured);
    default:
      return false;
  }
}

function roleToRoutingTask(role: MemberRole): RoutingTaskKind {
  switch (role) {
    case 'scout':
    case 'strategist':
      return 'scouting';
    case 'extractor':
      return 'extraction';
    case 'author':
      return 'authoring';
    case 'auditor':
      return 'audit';
    case 'coordinator':
      return 'synthesis';
    case 'monitor':
    case 'narrator':
      return 'compaction';
    default:
      return 'other';
  }
}

function scoreModelForRole(
  entry: ModelCatalogEntry,
  role: MemberRole,
  preferredModelId?: string,
  routingPreset?: RoutingPresetId,
): number {
  let score = 50;
  const id = entry.id.toLowerCase();

  if (routingPreset === 'fast') {
    if (entry.tier === 'fast') score += 40;
    else if (entry.tier === 'default') score += 20;
    else score += 4;
    if (/(flash-lite|nano|mini|haiku|snap|fast|flash|:free$)/.test(id)) score += 16;
    if (entry.isFree || entry.provider === 'ollama' || entry.provider === 'lmstudio') score += 8;
  } else if (routingPreset === 'max_rigor') {
    if (entry.tier === 'deep') score += 44;
    else if (entry.tier === 'default') score += 24;
    else score += 2;
    if (/(carbon|neon|argon|opus|sonnet|gpt-5|gpt-4\.1|gpt-4o|o3|o4|r1|savant|pro|reasoning)/.test(id)) {
      score += 14;
    }
  } else if (role === 'auditor') {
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
    if (routingPreset === 'balanced') {
      if (entry.tier === 'fast') score += 34;
      else if (entry.tier === 'default') score += 26;
      else score += 8;
      if (/(hydrogen|flash|lite|mini|haiku|nano|snap|fast)/.test(id)) score += 12;
    } else {
      if (entry.tier === 'default') score += 28;
      else if (entry.tier === 'fast') score += 24;
      else score += 16;
      if (/(hydrogen|flash|lite|mini|haiku|fast)/.test(id)) score += 8;
    }
  } else {
    if (entry.tier === 'fast') score += 30;
    else if (entry.tier === 'default') score += 20;
    else score += 8;
  }

  if (entry.discoveredLive) score += 8;
  if (!entry.requiresPaidKey) score += 4;

  if (preferredModelId && entry.id === preferredModelId) {
    if (role === 'coordinator' && routingPreset !== 'fast' && routingPreset !== 'max_rigor') {
      score += 120;
    } else if (role === 'coordinator') {
      score += 18;
    } else if (role === 'author') {
      score += 12;
    }
  }

  return score;
}

export function filterConfiguredCallableModels(
  params: ProviderConfiguredFlags & {
    catalog: ModelCatalogEntry[];
    exhaustedModelIds?: Iterable<string>;
    allowPaidGeminiModels?: boolean;
    modelPolicy?: SessionModelPolicy;
    unhealthyProviders?: Iterable<LlmProviderId>;
    airGapEnabled?: boolean;
    isProviderLocal?: (provider: LlmProviderId) => boolean;
  },
): ModelCatalogEntry[] {
  const exhausted = new Set([...(params.exhaustedModelIds ?? []), ...getQuarantinedModelIds()]);
  const unhealthy = new Set(params.unhealthyProviders ?? []);
  const blockedProviders = new Set(params.modelPolicy?.blockedProviders ?? []);
  const allowedModelIds =
    params.modelPolicy?.allowedModelIds && params.modelPolicy.allowedModelIds.length > 0
      ? new Set(params.modelPolicy.allowedModelIds)
      : null;
  const checkLocal =
    params.isProviderLocal ?? ((provider: LlmProviderId) => provider === 'ollama' || provider === 'lmstudio');

  const configured = params.catalog.filter((entry) => {
    if (!entry.available) return false;
    const provider = getModelProvider(entry.id, entry);
    if (params.airGapEnabled && !checkLocal(provider)) return false;
    if (blockedProviders.has(provider)) return false;
    if (allowedModelIds && !allowedModelIds.has(entry.id)) return false;
    return isProviderFlagConfigured(provider, params);
  });

  if (configured.length === 0) return [];

  const healthyPool =
    unhealthy.size > 0
      ? configured.filter((m) => !unhealthy.has(getModelProvider(m.id, m)))
      : configured;
  const afterHealth = healthyPool.length > 0 ? healthyPool : configured;

  const nonExhausted = afterHealth.filter((m) => !exhausted.has(m.id));
  const pool = nonExhausted.length > 0 ? nonExhausted : afterHealth;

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

export function allocateSubAgentModels(
  params: ProviderConfiguredFlags & {
    catalog: ModelCatalogEntry[];
    subAgents: SubAgentSpec[];
    preferredCoordinatorModel?: string;
    exhaustedModelIds?: Iterable<string>;
    allowPaidGeminiModels?: boolean;
    modelPolicy?: SessionModelPolicy;
    unhealthyProviders?: Iterable<LlmProviderId>;
    airGapEnabled?: boolean;
    isProviderLocal?: (provider: LlmProviderId) => boolean;
    routingPreset?: RoutingPresetId;
    taskOverrides?: Partial<Record<RoutingTaskKind, string>>;
  },
): SubAgentAllocationPlan {
  const effectivePreset = params.routingPreset ?? params.modelPolicy?.routingPreset;
  const pool = filterConfiguredCallableModels({
    catalog: params.catalog,
    geminiConfigured: params.geminiConfigured,
    coarenaConfigured: params.coarenaConfigured,
    subqConfigured: params.subqConfigured,
    crowllmConfigured: params.crowllmConfigured,
    openaiConfigured: params.openaiConfigured,
    anthropicConfigured: params.anthropicConfigured,
    openrouterConfigured: params.openrouterConfigured,
    ollamaConfigured: params.ollamaConfigured,
    lmstudioConfigured: params.lmstudioConfigured,
    customConfigured: params.customConfigured,
    providerConfigured: params.providerConfigured,
    exhaustedModelIds: params.exhaustedModelIds,
    allowPaidGeminiModels: params.allowPaidGeminiModels,
    modelPolicy: params.modelPolicy,
    unhealthyProviders: params.unhealthyProviders,
    airGapEnabled: params.airGapEnabled,
    isProviderLocal: params.isProviderLocal,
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
      summary: params.airGapEnabled
        ? 'No configured local models available under Air-Gap mode.'
        : 'No configured API keys with callable models detected.',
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
        openaiConfigured: params.openaiConfigured,
        anthropicConfigured: params.anthropicConfigured,
        openrouterConfigured: params.openrouterConfigured,
        ollamaConfigured: params.ollamaConfigured,
        lmstudioConfigured: params.lmstudioConfigured,
        customConfigured: params.customConfigured,
        providerConfigured: params.providerConfigured,
        exhaustedModelIds: params.exhaustedModelIds,
        allowPaidGeminiModels: params.allowPaidGeminiModels,
        unhealthyProviders: params.unhealthyProviders,
        airGapEnabled: params.airGapEnabled,
        isProviderLocal: params.isProviderLocal,
        modelPolicy: {
          ...params.modelPolicy,
          allowedModelIds: subAgentRestrictedIds,
        },
      })
    : [];

  const subAgentPool = restrictedSubAgentPool.length > 0 ? restrictedSubAgentPool : pool;
  const subAgentPolicyActive = restrictedSubAgentPool.length > 0;
  const poolById = new Map(pool.map((m) => [m.id, m]));

  const resolveTaskOverrideEntry = (role: MemberRole): ModelCatalogEntry | undefined => {
    const taskKey = roleToRoutingTask(role);
    const overrideId = params.taskOverrides?.[taskKey]?.trim();
    if (!overrideId) return undefined;
    return poolById.get(overrideId);
  };

  const rankFor = (role: MemberRole): ModelCatalogEntry[] => {
    const activePool = role === 'coordinator' ? pool : subAgentPool;
    const pref = role === 'coordinator' || !subAgentPolicyActive ? params.preferredCoordinatorModel : undefined;
    return [...activePool].sort((a, b) => {
      const diff =
        scoreModelForRole(b, role, pref, effectivePreset) -
        scoreModelForRole(a, role, pref, effectivePreset);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });
  };

  const coordinatorRanked = rankFor('coordinator');
  const coordinatorEntry = resolveTaskOverrideEntry('coordinator') ?? coordinatorRanked[0];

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
    const overridden = Boolean(resolveTaskOverrideEntry('coordinator'));
    recordAssignment(
      coord.name,
      coord.role,
      coordinatorEntry,
      overridden
        ? `Per-task routing override (${coordinatorEntry.shortLabel}) assigned as Council Chair.`
        : pool.length === 1
          ? `Only configured model available (${coordinatorEntry.shortLabel}); assigned as Council Chair.`
          : `Selected as Council Chair from ${pool.length} configured API-key model${pool.length === 1 ? '' : 's'}${effectivePreset ? ` (${effectivePreset} preset)` : ''}.`,
    );
  }

  const authorOverride = resolveTaskOverrideEntry('author');
  const authorRanked = rankFor('author');
  const primaryAuthorEntry = authorOverride ?? authorRanked[0];
  authors.forEach((author, idx) => {
    const candidate = authorOverride
      ? authorOverride
      : authors.length > 1 && authorRanked.length >= 2 && idx % 2 === 1
        ? authorRanked[1]
        : primaryAuthorEntry;
    const rationale = authorOverride
      ? `Per-task routing override (${candidate.shortLabel}) assigned for authoring.`
      : subAgentPolicyActive
        ? `User sub-agent model policy applied (${candidate.shortLabel}) for structured drafting.`
        : subAgentPool.length === 1
          ? `Single configured model active; assigned ${candidate.shortLabel} for report synthesis.`
          : `Highest-ranked synthesis model (${candidate.shortLabel}) for structured drafting${effectivePreset ? ` (${effectivePreset} preset)` : ''}.`;
    recordAssignment(author.name, author.role, candidate, rationale);
  });

  const auditorOverride = resolveTaskOverrideEntry('auditor');
  const auditorRanked = rankFor('auditor');
  const authorModelIds = new Set(authors.map((a) => assignments[a.name]?.model).filter(Boolean));
  if (authorModelIds.size === 0) authorModelIds.add(coordinatorEntry.id);

  auditors.forEach((auditor) => {
    let chosen = auditorOverride ?? auditorRanked[0];
    let rationale = '';

    if (auditorOverride) {
      rationale = `Per-task routing override (${chosen.shortLabel}) assigned for adversarial auditing.`;
    } else if (subAgentPool.length === 1) {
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
      const topAuditorScore = scoreModelForRole(auditorRanked[0], 'auditor', undefined, effectivePreset);

      if (
        distinctCrossProvider &&
        scoreModelForRole(distinctCrossProvider, 'auditor', undefined, effectivePreset) >= topAuditorScore - 18
      ) {
        chosen = distinctCrossProvider;
        rationale = subAgentPolicyActive
          ? `User sub-agent model policy applied; cross-provider auditor (${chosen.shortLabel}) verifying drafts.`
          : `Cross-provider independent auditor (${chosen.shortLabel}) verifying ${primaryAuthorEntry.shortLabel} drafts.`;
      } else if (
        distinctAny &&
        scoreModelForRole(distinctAny, 'auditor', undefined, effectivePreset) >= topAuditorScore - 16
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
    const taskOverride = resolveTaskOverrideEntry(scout.role);
    let chosen: ModelCatalogEntry;
    let rationale: string;

    if (taskOverride) {
      chosen = taskOverride;
      rationale = `Per-task routing override (${chosen.shortLabel}) assigned for ${scout.role}.`;
    } else if (subAgentPool.length === 1) {
      chosen = scoutRanked[0];
      rationale = subAgentPolicyActive
        ? `User sub-agent model policy applied; ${chosen.shortLabel} runs parallel scout track.`
        : `Single configured model active; ${chosen.shortLabel} runs parallel scout track.`;
    } else if (effectivePreset === 'fast' || effectivePreset === 'balanced') {
      chosen = scoutRanked[0];
      rationale = `${effectivePreset === 'fast' ? 'Fast' : 'Balanced'} routing selected cost-efficient ${chosen.shortLabel} (${chosen.tier} tier) for ${scout.role}.`;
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

  const observerOverride = resolveTaskOverrideEntry('monitor');
  const observerRanked = rankFor('monitor');
  const fastestObserver = observerOverride ?? observerRanked[0];
  observers.forEach((obs) => {
    recordAssignment(
      obs.name,
      obs.role,
      fastestObserver,
      observerOverride
        ? `Per-task routing override (${fastestObserver.shortLabel}) assigned for observer loop.`
        : subAgentPolicyActive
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
