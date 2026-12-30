export type SubAgentRole = 'researcher' | 'verifier' | 'monitor';

export type ModelPolicyMode = 'pinned_single' | 'diverse_auto' | 'cycle_fallback';

export type AllocatableModelTier = 'default' | 'fast' | 'deep';

export interface AllocatableModel {
  id: string;
  provider?: string;
  label?: string;
  shortLabel?: string;
  tier?: AllocatableModelTier;
  available?: boolean;
  priority?: number;
  capabilities?: string[];
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  requiresPaidKey?: boolean;
}

export interface SubAgentRoleBreakdown {
  researcher: number;
  verifier: number;
  monitor: number;
}

export interface SubAgentDirectiveInput {
  requestedCount?: number;
  pinnedModel?: string;
  strictPinned?: boolean;
  modelPolicy?: ModelPolicyMode;
  preferredModels?: string[];
  preferredProviders?: string[];
  roleBreakdown?: Partial<SubAgentRoleBreakdown>;
}

export interface ParsedSubAgentDirective {
  requestedCount: number;
  explicitCount: boolean;
  modelPolicy: ModelPolicyMode;
  pinnedModel?: string;
  strictPinned: boolean;
  preferredModels: string[];
  preferredProviders: string[];
  roleBreakdown?: Partial<SubAgentRoleBreakdown>;
  rawDirectiveMatches: string[];
}

export interface PlannedSubAgent {
  id: string;
  index: number;
  name: string;
  role: SubAgentRole;
  model: string;
  provider: string;
  fallbackModels: string[];
  topic?: string;
  topicIndex?: number;
  policyApplied: ModelPolicyMode;
  cycled: boolean;
}

export interface BuildSubAgentRosterParams {
  directive: ParsedSubAgentDirective;
  availableModels: AllocatableModel[];
  topics?: string[];
  roleTemplates?: Partial<SubAgentRoleBreakdown>;
}

export const DEFAULT_SUB_AGENT_COUNT = 7;

export const DEFAULT_ROLE_BREAKDOWN: Readonly<SubAgentRoleBreakdown> = {
  researcher: 5,
  verifier: 1,
  monitor: 1,
};

const FALLBACK_DEFAULT_MODEL_ID = 'gemini-4-hydrogen';

const AGENT_NOUN_PATTERN =
  '(?:sub[-\\s]?agents?|agents?|workers?|scouts?|researchers?|models?|instances?)';

const COUNT_PATTERNS: RegExp[] = [
  new RegExp(
    `\\b(?:use|spawn|deploy|launch|run|create|assign|allocate|swap|spin\\s+up|with|across|using)\\s+(\\d{1,3}(?:,\\d{3})+|\\d+)\\s+${AGENT_NOUN_PATTERN}\\b`,
    'i',
  ),
  new RegExp(
    `\\b(?:swarm|team|roster|council|fleet|pool)\\s+(?:of|with)\\s+(\\d{1,3}(?:,\\d{3})+|\\d+)\\b`,
    'i',
  ),
  new RegExp(
    `(?<![\\w.-])(\\d{1,3}(?:,\\d{3})+|\\d+)\\s+${AGENT_NOUN_PATTERN}\\b`,
    'i',
  ),
];

const STRICT_PIN_PATTERNS: RegExp[] = [
  /\b(?:use\s+only|only\s+use|exclusively\s+use|strictly\s+use|pin(?:ned)?\s+(?:all\s+)?(?:sub[-\s]?agents?\s+)?(?:to|on))\s+([a-z0-9][a-z0-9._:/-]{1,63})\b/i,
  /\ball\s+(?:sub[-\s]?agents?|agents?|workers?|scouts?|models?)\s+(?:only\s+)?(?:on|using|use|with)\s+([a-z0-9][a-z0-9._:/-]{1,63})\b/i,
  /\bevery\s+(?:sub[-\s]?agent|agent|worker|scout)\s+(?:on|using|use|with)\s+([a-z0-9][a-z0-9._:/-]{1,63})\b/i,
  /\bsame\s+model\s*[:=]\s*([a-z0-9][a-z0-9._:/-]{1,63})\b/i,
];

const STRICT_MODIFIER_PATTERN = /\b(?:only|strictly|exclusively|pin|pinned)\b/i;

const KNOWN_MODEL_PREFIXES = [
  'gemini',
  'gpt',
  'o1',
  'o3',
  'o4',
  'claude',
  'grok',
  'deepseek',
  'llama',
  'mistral',
  'qwen',
  'command',
  'sonar',
  'kimi',
  'glm',
];

const KNOWN_PROVIDERS = [
  'gemini',
  'google',
  'openai',
  'anthropic',
  'claude',
  'xai',
  'deepseek',
  'mistral',
  'meta',
  'openrouter',
  'perplexity',
  'subq',
  'coarena',
  'crowllm',
];

function parsePositiveInteger(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '').trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return parsed;
}

function sanitizeCount(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const floored = Math.floor(value);
  return floored >= 1 ? floored : null;
}

function looksLikeModelIdentifier(candidate: string): boolean {
  const lower = candidate.toLowerCase().trim();
  if (!lower || lower.length < 2) return false;
  if (/^\d+$/.test(lower)) return false;
  if (lower.includes('/') || lower.includes(':')) return true;
  if (KNOWN_MODEL_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}-`) || lower.startsWith(`${prefix}.`))) {
    return true;
  }
  if (/^(?:covid|q[1-4]|fy|part|section|step|phase|chapter|page|week|day|month|year|tier|level|top|ver|v|iso|rfc)-\d/.test(lower)) {
    return false;
  }
  return /[a-z]{2,}-\d+(?:\.\d+)?(?:-[a-z0-9]+)+$/.test(lower);
}

function normalizeModelToken(token: string): string {
  return token.replace(/[.,;!?)\]]+$/, '').trim();
}

export function inferProviderFromModelId(modelId: string): string {
  const lower = modelId.toLowerCase().trim();
  if (lower.includes('/')) {
    const prefix = lower.split('/')[0];
    if (prefix) return prefix;
  }
  if (lower.startsWith('gemini') || lower.startsWith('gemma')) return 'gemini';
  if (lower.startsWith('gpt') || /^o[1-9](?:$|[-.])/.test(lower)) return 'openai';
  if (lower.startsWith('claude')) return 'anthropic';
  if (lower.startsWith('grok')) return 'xai';
  if (lower.startsWith('deepseek')) return 'deepseek';
  if (lower.startsWith('mistral') || lower.startsWith('mixtral')) return 'mistral';
  if (lower.startsWith('llama')) return 'meta';
  if (lower.startsWith('qwen')) return 'qwen';
  if (lower.startsWith('sonar')) return 'perplexity';
  return 'custom';
}

function extractPreferredProviders(prompt: string): string[] {
  const lower = prompt.toLowerCase();
  const found: string[] = [];
  for (const provider of KNOWN_PROVIDERS) {
    const pattern =
      provider === 'meta'
        ? /(?<![a-z-])meta(?![a-z-])/i
        : new RegExp(`\\b${provider}\\b`, 'i');
    if (pattern.test(lower)) {
      const normalized = provider === 'google' ? 'gemini' : provider === 'claude' ? 'anthropic' : provider;
      if (!found.includes(normalized)) {
        found.push(normalized);
      }
    }
  }
  return found;
}

export function parseSubAgentDirective(
  prompt: string,
  explicitOptions?: SubAgentDirectiveInput,
): ParsedSubAgentDirective {
  const text = typeof prompt === 'string' ? prompt : '';
  const rawDirectiveMatches: string[] = [];

  let requestedCount = DEFAULT_SUB_AGENT_COUNT;
  let explicitCount = false;

  const explicitOptionCount = sanitizeCount(explicitOptions?.requestedCount);
  if (explicitOptionCount !== null) {
    requestedCount = explicitOptionCount;
    explicitCount = true;
  } else {
    for (const pattern of COUNT_PATTERNS) {
      const match = pattern.exec(text);
      if (match && match[1]) {
        const parsed = parsePositiveInteger(match[1]);
        if (parsed !== null) {
          requestedCount = parsed;
          explicitCount = true;
          rawDirectiveMatches.push(match[0]);
          break;
        }
      }
    }
  }

  let pinnedModel = explicitOptions?.pinnedModel?.trim() || undefined;
  let detectedStrictFromPrompt = false;

  if (!pinnedModel) {
    for (const pattern of STRICT_PIN_PATTERNS) {
      const match = pattern.exec(text);
      if (match && match[1]) {
        const candidate = normalizeModelToken(match[1]);
        if (looksLikeModelIdentifier(candidate)) {
          pinnedModel = candidate;
          detectedStrictFromPrompt = STRICT_MODIFIER_PATTERN.test(match[0]);
          rawDirectiveMatches.push(match[0]);
          break;
        }
      }
    }
  }

  let modelPolicy: ModelPolicyMode = explicitOptions?.modelPolicy ?? 'diverse_auto';
  if (pinnedModel && !explicitOptions?.modelPolicy) {
    modelPolicy = 'pinned_single';
  }

  const strictPinned =
    typeof explicitOptions?.strictPinned === 'boolean'
      ? explicitOptions.strictPinned
      : modelPolicy === 'pinned_single'
        ? detectedStrictFromPrompt || Boolean(explicitOptions?.pinnedModel)
        : false;

  const preferredModels = Array.from(
    new Set(
      (explicitOptions?.preferredModels ?? [])
        .map((m) => m.trim())
        .filter((m) => m.length > 0),
    ),
  );

  const preferredProviders = Array.from(
    new Set([
      ...(explicitOptions?.preferredProviders ?? []).map((p) => p.toLowerCase().trim()).filter(Boolean),
      ...extractPreferredProviders(text),
    ]),
  );

  return {
    requestedCount,
    explicitCount,
    modelPolicy,
    pinnedModel,
    strictPinned,
    preferredModels,
    preferredProviders,
    roleBreakdown: explicitOptions?.roleBreakdown,
    rawDirectiveMatches,
  };
}

function computeRoleBreakdown(
  totalCount: number,
  override?: Partial<SubAgentRoleBreakdown>,
): SubAgentRoleBreakdown {
  if (override && (override.researcher !== undefined || override.verifier !== undefined || override.monitor !== undefined)) {
    const hasAll =
      override.researcher !== undefined &&
      override.verifier !== undefined &&
      override.monitor !== undefined;
    const baseResearcher = Math.max(0, Math.floor(override.researcher ?? 0));
    const baseVerifier = Math.max(0, Math.floor(override.verifier ?? 0));
    const baseMonitor = Math.max(0, Math.floor(override.monitor ?? 0));
    if (hasAll) {
      const sum = baseResearcher + baseVerifier + baseMonitor;
      if (sum === totalCount) {
        return { researcher: baseResearcher, verifier: baseVerifier, monitor: baseMonitor };
      }
    }
    const monitor = override.monitor !== undefined ? Math.min(totalCount, baseMonitor) : totalCount >= 3 ? 1 : 0;
    const remainingAfterMonitor = Math.max(0, totalCount - monitor);
    const verifier =
      override.verifier !== undefined
        ? Math.min(remainingAfterMonitor, baseVerifier)
        : totalCount >= 2
          ? Math.min(remainingAfterMonitor, Math.max(1, Math.round(totalCount * 0.12)))
          : 0;
    const researcher = Math.max(0, totalCount - monitor - verifier);
    return { researcher, verifier, monitor };
  }

  if (totalCount === DEFAULT_SUB_AGENT_COUNT) {
    return { ...DEFAULT_ROLE_BREAKDOWN };
  }
  if (totalCount === 1) {
    return { researcher: 1, verifier: 0, monitor: 0 };
  }
  if (totalCount === 2) {
    return { researcher: 1, verifier: 1, monitor: 0 };
  }
  if (totalCount <= 7) {
    return { researcher: totalCount - 2, verifier: 1, monitor: 1 };
  }

  const monitor = 1;
  const verifier = Math.max(1, Math.min(totalCount - 2, Math.round(totalCount * 0.12)));
  const researcher = totalCount - verifier - monitor;
  return { researcher, verifier, monitor };
}

function normalizePool(
  availableModels: AllocatableModel[],
  pinnedModel?: string,
): Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[] {
  const usable = availableModels.filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0 && m.available !== false);
  const source = usable.length > 0 ? usable : availableModels.filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0);

  const deduped = new Map<string, Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>>();
  for (let i = 0; i < source.length; i += 1) {
    const entry = source[i];
    const id = entry.id.trim();
    if (deduped.has(id)) continue;
    const provider = (entry.provider?.trim().toLowerCase() || inferProviderFromModelId(id));
    const tier: AllocatableModelTier = entry.tier ?? inferTierFromModelId(id);
    const priority = typeof entry.priority === 'number' && Number.isFinite(entry.priority)
      ? entry.priority
      : defaultPriorityForTier(tier) - i * 0.01;
    deduped.set(id, { id, provider, tier, priority });
  }

  if (deduped.size === 0) {
    const fallbackId = pinnedModel?.trim() || FALLBACK_DEFAULT_MODEL_ID;
    deduped.set(fallbackId, {
      id: fallbackId,
      provider: inferProviderFromModelId(fallbackId),
      tier: inferTierFromModelId(fallbackId),
      priority: 100,
    });
  }

  return Array.from(deduped.values());
}

function inferTierFromModelId(modelId: string): AllocatableModelTier {
  const lower = modelId.toLowerCase();
  if (/(?:flash-lite|mini|nano|haiku|fast|lite|small|instant)/.test(lower)) return 'fast';
  if (/(?:pro|opus|sonnet|neon|carbon|argon|o1|o3|o4|r1|4o|4\.1|deep|reason|ultra|max)/.test(lower)) return 'deep';
  return 'default';
}

function defaultPriorityForTier(tier: AllocatableModelTier): number {
  if (tier === 'deep') return 95;
  if (tier === 'default') return 85;
  return 75;
}

function scoreModelForRole(
  model: Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>,
  role: SubAgentRole,
  preferredModels: string[],
  preferredProviders: string[],
): number {
  let score = model.priority;
  if (role === 'verifier') {
    if (model.tier === 'deep') score += 25;
    else if (model.tier === 'default') score += 10;
  } else if (role === 'monitor') {
    if (model.tier === 'fast') score += 30;
    else if (model.tier === 'default') score += 15;
  } else {
    if (model.tier === 'deep') score += 18;
    else if (model.tier === 'default') score += 16;
    else score += 6;
  }

  if (preferredModels.includes(model.id)) {
    score += 20;
  }
  if (preferredProviders.includes(model.provider)) {
    score += 8;
  }
  return score;
}

function rankModelsForRole(
  pool: Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[],
  role: SubAgentRole,
  preferredModels: string[],
  preferredProviders: string[],
): Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[] {
  return [...pool].sort((a, b) => {
    const scoreDiff =
      scoreModelForRole(b, role, preferredModels, preferredProviders) -
      scoreModelForRole(a, role, preferredModels, preferredProviders);
    if (scoreDiff !== 0) return scoreDiff;
    return a.id.localeCompare(b.id);
  });
}

function interleaveByProvider(
  ranked: Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[],
): Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[] {
  const buckets = new Map<string, Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[]>();
  const providerOrder: string[] = [];
  for (const model of ranked) {
    let list = buckets.get(model.provider);
    if (!list) {
      list = [];
      buckets.set(model.provider, list);
      providerOrder.push(model.provider);
    }
    list.push(model);
  }

  const result: Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[] = [];
  let remaining = ranked.length;
  while (remaining > 0) {
    for (const provider of providerOrder) {
      const list = buckets.get(provider);
      if (list && list.length > 0) {
        const next = list.shift();
        if (next) {
          result.push(next);
          remaining -= 1;
        }
      }
    }
  }
  return result;
}

function resolvePinnedModel(
  pinnedModel: string,
  pool: Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[],
): Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>> {
  const exact = pool.find((m) => m.id === pinnedModel);
  if (exact) return exact;
  const ci = pool.find((m) => m.id.toLowerCase() === pinnedModel.toLowerCase());
  if (ci) return ci;
  return {
    id: pinnedModel,
    provider: inferProviderFromModelId(pinnedModel),
    tier: inferTierFromModelId(pinnedModel),
    priority: 100,
  };
}

function buildFallbacks(
  primaryId: string,
  rankedForRole: Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[],
  policy: ModelPolicyMode,
  strictPinned: boolean,
): string[] {
  if (policy === 'pinned_single' && strictPinned) {
    return [];
  }
  return rankedForRole.filter((m) => m.id !== primaryId).map((m) => m.id);
}

export function buildSubAgentRoster(params: BuildSubAgentRosterParams): PlannedSubAgent[] {
  const { directive, availableModels, topics = [], roleTemplates } = params;
  const totalCount = Math.max(1, Math.floor(directive.requestedCount || DEFAULT_SUB_AGENT_COUNT));
  const pool = normalizePool(availableModels, directive.pinnedModel);
  const breakdown = computeRoleBreakdown(totalCount, roleTemplates ?? directive.roleBreakdown);

  const roles: SubAgentRole[] = [];
  for (let i = 0; i < breakdown.researcher; i += 1) roles.push('researcher');
  for (let i = 0; i < breakdown.verifier; i += 1) roles.push('verifier');
  for (let i = 0; i < breakdown.monitor; i += 1) roles.push('monitor');

  const isPinned = directive.modelPolicy === 'pinned_single' && Boolean(directive.pinnedModel);
  const effectivePolicy: ModelPolicyMode = isPinned
    ? 'pinned_single'
    : directive.modelPolicy === 'cycle_fallback' || totalCount > pool.length
      ? 'cycle_fallback'
      : 'diverse_auto';

  const rankedByRole: Record<
    SubAgentRole,
    Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>[]
  > = {
    researcher: interleaveByProvider(
      rankModelsForRole(pool, 'researcher', directive.preferredModels, directive.preferredProviders),
    ),
    verifier: rankModelsForRole(pool, 'verifier', directive.preferredModels, directive.preferredProviders),
    monitor: rankModelsForRole(pool, 'monitor', directive.preferredModels, directive.preferredProviders),
  };

  const strongCyclePool = interleaveByProvider(
    [...pool].sort((a, b) => {
      const tierWeight = (t: AllocatableModelTier) => (t === 'deep' ? 3 : t === 'default' ? 2 : 1);
      const prefDiff =
        (directive.preferredModels.includes(b.id) ? 1 : 0) -
        (directive.preferredModels.includes(a.id) ? 1 : 0);
      if (prefDiff !== 0) return prefDiff;
      const tierDiff = tierWeight(b.tier) - tierWeight(a.tier);
      if (tierDiff !== 0) return tierDiff;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.id.localeCompare(b.id);
    }),
  );

  const pinnedEntry = isPinned && directive.pinnedModel
    ? resolvePinnedModel(directive.pinnedModel, pool)
    : null;

  const selectedBySlot: Array<{
    model: Required<Pick<AllocatableModel, 'id' | 'provider' | 'tier' | 'priority'>>;
    cycled: boolean;
  }> = new Array(roles.length);

  if (effectivePolicy === 'pinned_single' && pinnedEntry) {
    for (let i = 0; i < roles.length; i += 1) {
      selectedBySlot[i] = { model: pinnedEntry, cycled: false };
    }
  } else if (effectivePolicy === 'diverse_auto') {
    const usedInDiverse = new Set<string>();
    const allocationOrder: number[] = [];
    for (let i = 0; i < roles.length; i += 1) {
      if (roles[i] === 'verifier') allocationOrder.push(i);
    }
    for (let i = 0; i < roles.length; i += 1) {
      if (roles[i] === 'monitor') allocationOrder.push(i);
    }
    for (let i = 0; i < roles.length; i += 1) {
      if (roles[i] === 'researcher') allocationOrder.push(i);
    }

    for (const slotIndex of allocationOrder) {
      const role = roles[slotIndex];
      const candidates = rankedByRole[role];
      const unused = candidates.find((m) => !usedInDiverse.has(m.id));
      if (unused) {
        usedInDiverse.add(unused.id);
        selectedBySlot[slotIndex] = { model: unused, cycled: false };
      } else {
        selectedBySlot[slotIndex] = {
          model: candidates[slotIndex % candidates.length],
          cycled: true,
        };
      }
    }
  } else {
    for (let i = 0; i < roles.length; i += 1) {
      selectedBySlot[i] = {
        model: strongCyclePool[i % strongCyclePool.length],
        cycled: i >= strongCyclePool.length || totalCount > pool.length,
      };
    }
  }

  const roleCounters: Record<SubAgentRole, number> = {
    researcher: 0,
    verifier: 0,
    monitor: 0,
  };

  const normalizedTopics = topics.map((t) => t.trim()).filter((t) => t.length > 0);
  const roster: PlannedSubAgent[] = [];

  for (let i = 0; i < roles.length; i += 1) {
    const role = roles[i];
    const roleIndex = roleCounters[role];
    roleCounters[role] += 1;

    const { model: selected, cycled } = selectedBySlot[i];

    let topic: string | undefined;
    let topicIndex: number | undefined;
    if (normalizedTopics.length > 0) {
      if (role === 'researcher') {
        topicIndex = roleIndex % normalizedTopics.length;
        topic = normalizedTopics[topicIndex];
      } else if (role === 'verifier' && breakdown.verifier > 1) {
        topicIndex = roleIndex % normalizedTopics.length;
        topic = normalizedTopics[topicIndex];
      }
    }

    const fallbackModels = buildFallbacks(
      selected.id,
      rankedByRole[role],
      effectivePolicy,
      directive.strictPinned,
    );

    roster.push({
      id: `${role}-${roleIndex + 1}`,
      index: i,
      name: `${role.charAt(0).toUpperCase()}${role.slice(1)} ${roleIndex + 1}`,
      role,
      model: selected.id,
      provider: selected.provider,
      fallbackModels,
      topic,
      topicIndex,
      policyApplied: effectivePolicy,
      cycled,
    });
  }

  return roster;
}
