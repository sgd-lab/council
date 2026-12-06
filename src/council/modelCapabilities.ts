import type {
  LlmProviderId,
  ModelCatalogEntry,
  ReasoningOverrideEntry,
  ReasoningSupport,
  ThinkingLevelOption,
} from './types';
import { getDefaultThinkingLevel, getSupportedThinkingLevels } from './protocol';

export const MAX_VISIBLE_CHAT_MODELS = 6;

export interface RawLiveModel {
  name?: string;
  baseModelId?: string;
  displayName?: string;
  description?: string;
  supportedActions?: string[];
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  provider?: LlmProviderId;
  ownedBy?: string;
  isFree?: boolean;
  rawMeta?: Record<string, unknown>;
}

export interface ModelCatalogSnapshot {
  models: ModelCatalogEntry[];
  visibleModelIds: string[];
  maxVisibleModels: number;
  lastRefreshedAt: string;
  source: 'live_api' | 'curated_fallback';
  totalDiscovered: number;
  geminiConfigured: boolean;
  subqConfigured: boolean;
  subqCount: number;
  coarenaConfigured: boolean;
  coarenaCount: number;
  crowllmConfigured: boolean;
  crowllmCount: number;
  modelsDevSource?: 'live_cache' | 'snapshot' | 'none';
  modelsDevUpdatedAt?: string | null;
  refreshError?: string;
}

interface CuratedModelSeed {
  id: string;
  provider: LlmProviderId;
  shortLabel: string;
  label: string;
  tier: 'default' | 'fast' | 'deep';
  requiresPaidKey: boolean;
  quotaNote: string;
  priority: number;
  defaultVisible: boolean;
}

export const CURATED_MODEL_SEEDS: CuratedModelSeed[] = [
  {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    shortLabel: 'Gemini 4 Hydrogen',
    label: 'Gemini 4 Hydrogen — Fast & Capable (Default)',
    tier: 'default',
    requiresPaidKey: false,
    quotaNote: 'Default Gemini 4 model · Supports Low to Extra High thinking',
    priority: 100,
    defaultVisible: true,
  },
  {
    id: 'gemini-4-neon',
    provider: 'gemini',
    shortLabel: 'Gemini 4 Neon',
    label: 'Gemini 4 Neon — Complex Reasoning & Synthesis',
    tier: 'deep',
    requiresPaidKey: true,
    quotaNote: 'Multi-topic synthesis & technical depth · Supports Extra High thinking (Paid key)',
    priority: 95,
    defaultVisible: true,
  },
  {
    id: 'gemini-4-carbon',
    provider: 'gemini',
    shortLabel: 'Gemini 4 Carbon',
    label: 'Gemini 4 Carbon — Maximum Analytical Depth',
    tier: 'deep',
    requiresPaidKey: true,
    quotaNote: 'Deepest architectural & scientific reasoning · Low / Medium / High (Paid key)',
    priority: 90,
    defaultVisible: true,
  },
  {
    id: 'gemini-4-argon',
    provider: 'gemini',
    shortLabel: 'Gemini 4 Argon',
    label: 'Gemini 4 Argon — Balanced High-Throughput',
    tier: 'deep',
    requiresPaidKey: true,
    quotaNote: 'Balanced reasoning and throughput · Low / Medium / High (Paid key)',
    priority: 85,
    defaultVisible: true,
  },
  {
    id: 'gemini-3.1-flash-lite',
    provider: 'gemini',
    shortLabel: 'Gemini 3.1 Flash Lite',
    label: 'Gemini 3.1 Flash Lite — Ultra-Fast & Lightweight',
    tier: 'fast',
    requiresPaidKey: false,
    quotaNote: 'Lowest latency for rapid scans & observer loops · Supports Minimal thinking',
    priority: 80,
    defaultVisible: true,
  },
];

const CURATED_BY_ID = new Map(CURATED_MODEL_SEEDS.map((s) => [s.id, s]));

const DEPRECATED_PREFIXES = [
  'gemini-1.0',
  'gemini-1.5',
  'gemini-2.0',
  'gemini-pro',
  'gemini-ultra',
];

const EXCLUDED_MODALITIES_RE =
  /(image|imagen|veo|omni|genie|lyria|tts|transcribe|translate|live|audio|embedding|aqa|bison|gecko|learnlm|robotics|computer-use|decision|nano-banana|whisper|dall-e|moderation|rerank|flux|sdxl)/i;

export function isCoarenaModelId(id: string): boolean {
  return id.startsWith('coarena:');
}

export function isSubqModelId(id: string): boolean {
  return id.startsWith('subq:');
}

export function isCrowllmModelId(id: string): boolean {
  return id.startsWith('crowllm:');
}

export function isOpenAiCompatModelId(id: string): boolean {
  return isSubqModelId(id) || isCoarenaModelId(id) || isCrowllmModelId(id);
}

export function getProviderFromModelId(id: string, explicit?: LlmProviderId): LlmProviderId {
  if (explicit) return explicit;
  if (id.startsWith('subq:')) return 'subq';
  if (id.startsWith('coarena:')) return 'coarena';
  if (id.startsWith('crowllm:')) return 'crowllm';
  return 'gemini';
}

export function stripCoarenaPrefix(id: string): string {
  return id.replace(/^coarena:/i, '').trim();
}

export function stripProviderPrefix(id: string): string {
  return id.replace(/^(subq|coarena|crowllm|gemini):/i, '').trim();
}

export function normalizeModelId(rawName?: string): string {
  if (!rawName) return '';
  return rawName.replace(/^models\//i, '').trim();
}

export function isEligibleCouncilTextModel(
  rawId: string,
  supportedActions?: string[],
  provider: LlmProviderId = 'gemini',
): boolean {
  const id = normalizeModelId(rawId).toLowerCase();
  if (!id) return false;
  if (EXCLUDED_MODALITIES_RE.test(id)) return false;

  if (
    provider === 'coarena' ||
    provider === 'subq' ||
    provider === 'crowllm' ||
    id.startsWith('coarena:') ||
    id.startsWith('subq:') ||
    id.startsWith('crowllm:')
  ) {
    const clean = id.replace(/^(coarena|subq|crowllm):/, '').trim();
    return clean.length >= 2 && !EXCLUDED_MODALITIES_RE.test(clean);
  }

  if (!id.startsWith('gemini-')) return false;

  for (const dep of DEPRECATED_PREFIXES) {
    if (id === dep || id.startsWith(`${dep}-`) || id.startsWith(`${dep}.`)) {
      return false;
    }
  }

  if (Array.isArray(supportedActions) && supportedActions.length > 0) {
    const canGenerate = supportedActions.some((a) =>
      a.toLowerCase().includes('generatecontent'),
    );
    if (!canGenerate) return false;
  }

  return true;
}

function inferTier(id: string): 'default' | 'fast' | 'deep' {
  const lower = id.toLowerCase();
  if (lower.includes('hydrogen')) return 'default';
  if (
    lower.includes('lite') ||
    lower.includes('flash') ||
    lower.includes('mini') ||
    lower.includes('haiku') ||
    lower.includes('snap')
  ) {
    return 'fast';
  }
  return 'deep';
}

function inferPriority(id: string, provider: LlmProviderId = 'gemini'): number {
  const curated = CURATED_BY_ID.get(id);
  if (curated) return curated.priority;
  if (provider === 'subq' || id.startsWith('subq:')) {
    const lower = id.toLowerCase();
    if (lower.includes('savant')) return 92;
    return 84;
  }
  if (provider === 'coarena' || id.startsWith('coarena:')) {
    const lower = id.toLowerCase();
    if (/(opus|sonnet|gpt-5|gpt-6|o3|o4|r1|reasoning|pro|large|flagship)/.test(lower)) return 88;
    return 82;
  }
  if (provider === 'crowllm' || id.startsWith('crowllm:')) {
    const lower = id.toLowerCase();
    if (/:free$/i.test(lower)) return 86;
    if (/(opus|sonnet|gpt-5|o3|o4|r1|reasoning|pro|large|flagship)/.test(lower)) return 85;
    return 80;
  }
  const lower = id.toLowerCase();
  if (lower.startsWith('gemini-4')) return 84;
  if (lower.startsWith('gemini-3.5')) return 78;
  if (lower.startsWith('gemini-3.1-pro')) return 76;
  if (lower.startsWith('gemini-3.1')) return 74;
  if (lower.startsWith('gemini-3')) return 70;
  if (lower.startsWith('gemini-2.5-pro')) return 65;
  if (lower.startsWith('gemini-2.5-flash')) return 62;
  if (lower.startsWith('gemini-2.5')) return 58;
  return 40;
}

function formatShortLabel(id: string, displayName?: string, provider: LlmProviderId = 'gemini'): string {
  const curated = CURATED_BY_ID.get(id);
  if (curated) return curated.shortLabel;
  if (displayName?.trim()) {
    return displayName.trim().slice(0, 40);
  }
  const cleanId = provider !== 'gemini' ? stripProviderPrefix(id).split('/').pop() ?? id : id;
  return cleanId
    .split(/[-_]/)
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ')
    .slice(0, 40);
}

function inferPaidKey(id: string, provider: LlmProviderId = 'gemini'): boolean {
  if (provider !== 'gemini') return false;
  const curated = CURATED_BY_ID.get(id);
  if (curated) return curated.requiresPaidKey;
  const lower = id.toLowerCase();
  return (
    lower.includes('carbon') ||
    lower.includes('neon') ||
    lower.includes('argon') ||
    lower.includes('-pro')
  );
}

export function clampVisibleModelIds(
  requestedIds: string[] | undefined,
  catalogIds: string[],
  max = MAX_VISIBLE_CHAT_MODELS,
): string[] {
  const validSet = new Set(catalogIds);
  const picked: string[] = [];

  if (Array.isArray(requestedIds)) {
    for (const id of requestedIds) {
      if (validSet.has(id) && !picked.includes(id)) {
        picked.push(id);
        if (picked.length >= max) break;
      }
    }
  }

  if (picked.length === 0) {
    for (const id of catalogIds) {
      if (!picked.includes(id)) {
        picked.push(id);
        if (picked.length >= max) break;
      }
    }
  }

  return picked;
}

export function buildDynamicModelCatalog(params: {
  liveModels: RawLiveModel[];
  subqModels?: RawLiveModel[];
  coarenaModels?: RawLiveModel[];
  crowllmModels?: RawLiveModel[];
  hasGeminiKey: boolean;
  hasSubqKey?: boolean;
  hasCoarenaKey?: boolean;
  hasCrowllmKey?: boolean;
  preferredVisibleIds?: string[];
  lastRefreshedAt?: string;
  refreshError?: string;
  modelsDevSource?: 'live_cache' | 'snapshot' | 'none';
  modelsDevUpdatedAt?: string | null;
  resolveReasoning?: (input: {
    providerId: LlmProviderId;
    modelId: string;
    rawProviderMeta?: Record<string, unknown>;
  }) => { support: ReasoningSupport; override?: ReasoningOverrideEntry };
}): ModelCatalogSnapshot {
  const now = params.lastRefreshedAt ?? new Date().toISOString();
  const hasSubqKey = Boolean(params.hasSubqKey);
  const hasCoarenaKey = Boolean(params.hasCoarenaKey);
  const hasCrowllmKey = Boolean(params.hasCrowllmKey);
  const discoveredGeminiMap = new Map<string, RawLiveModel>();
  const discoveredSubqMap = new Map<string, RawLiveModel>();
  const discoveredCoarenaMap = new Map<string, RawLiveModel>();
  const discoveredCrowllmMap = new Map<string, RawLiveModel>();

  for (const raw of params.liveModels) {
    const id = normalizeModelId(raw.name || raw.baseModelId);
    if (!isEligibleCouncilTextModel(id, raw.supportedActions, 'gemini')) continue;
    if (!discoveredGeminiMap.has(id)) {
      discoveredGeminiMap.set(id, raw);
    }
  }

  for (const raw of params.subqModels ?? []) {
    const rawId = normalizeModelId(raw.name || raw.baseModelId);
    if (!rawId) continue;
    const namespaced = rawId.startsWith('subq:') ? rawId : `subq:${rawId}`;
    if (!isEligibleCouncilTextModel(namespaced, undefined, 'subq')) continue;
    if (!discoveredSubqMap.has(namespaced)) {
      discoveredSubqMap.set(namespaced, raw);
    }
  }

  for (const raw of params.coarenaModels ?? []) {
    const rawId = normalizeModelId(raw.name || raw.baseModelId);
    if (!rawId) continue;
    const namespaced = rawId.startsWith('coarena:') ? rawId : `coarena:${rawId}`;
    if (!isEligibleCouncilTextModel(namespaced, undefined, 'coarena')) continue;
    if (!discoveredCoarenaMap.has(namespaced)) {
      discoveredCoarenaMap.set(namespaced, raw);
    }
  }

  for (const raw of params.crowllmModels ?? []) {
    const rawId = normalizeModelId(raw.name || raw.baseModelId);
    if (!rawId) continue;
    const namespaced = rawId.startsWith('crowllm:') ? rawId : `crowllm:${rawId}`;
    if (!isEligibleCouncilTextModel(namespaced, undefined, 'crowllm')) continue;
    if (!discoveredCrowllmMap.has(namespaced)) {
      discoveredCrowllmMap.set(namespaced, raw);
    }
  }

  const combinedGeminiIds = new Set<string>([
    ...CURATED_MODEL_SEEDS.map((s) => s.id),
    ...discoveredGeminiMap.keys(),
  ]);

  const attachReasoning = (
    providerId: LlmProviderId,
    modelId: string,
    rawMeta?: Record<string, unknown>,
    fallbackLevels?: ThinkingLevelOption[],
    fallbackDefault?: ThinkingLevelOption,
  ): {
    reasoningSupport?: ReasoningSupport;
    reasoningOverride?: ReasoningOverrideEntry;
    supportedThinkingLevels: ThinkingLevelOption[];
    defaultThinkingLevel: ThinkingLevelOption;
  } => {
    if (params.resolveReasoning) {
      const resolved = params.resolveReasoning({
        providerId,
        modelId,
        rawProviderMeta: rawMeta,
      });
      const levelsUpper = resolved.support.levels.map((l) => l.toUpperCase() as ThinkingLevelOption);
      const defUpper = resolved.support.default
        ? (resolved.support.default.toUpperCase() as ThinkingLevelOption)
        : fallbackDefault ?? 'AUTO';
      return {
        reasoningSupport: resolved.support,
        reasoningOverride: resolved.override,
        supportedThinkingLevels: levelsUpper.length > 0 ? levelsUpper : fallbackLevels ?? [],
        defaultThinkingLevel: defUpper,
      };
    }
    return {
      supportedThinkingLevels: fallbackLevels ?? getSupportedThinkingLevels(modelId),
      defaultThinkingLevel: fallbackDefault ?? getDefaultThinkingLevel(modelId),
    };
  };

  const entries: ModelCatalogEntry[] = [];
  for (const id of combinedGeminiIds) {
    const curated = CURATED_BY_ID.get(id);
    const live = discoveredGeminiMap.get(id);
    const reasoning = attachReasoning(
      'gemini',
      id,
      live?.rawMeta,
      getSupportedThinkingLevels(id),
      getDefaultThinkingLevel(id),
    );
    const shortLabel = formatShortLabel(id, live?.displayName, 'gemini');
    const tier = curated?.tier ?? inferTier(id);
    const requiresPaidKey = inferPaidKey(id, 'gemini');

    entries.push({
      id,
      provider: 'gemini',
      shortLabel,
      label: curated?.label ?? (live?.displayName ? `${live.displayName}` : shortLabel),
      description: live?.description?.trim() || curated?.quotaNote,
      tier,
      requiresPaidKey,
      isFree: !requiresPaidKey,
      supportedThinkingLevels: reasoning.supportedThinkingLevels,
      defaultThinkingLevel: reasoning.defaultThinkingLevel,
      ...(reasoning.reasoningSupport ? { reasoningSupport: reasoning.reasoningSupport } : {}),
      ...(reasoning.reasoningOverride ? { reasoningOverride: reasoning.reasoningOverride } : {}),
      quotaRemaining: params.hasGeminiKey ? (live ? 100 : 90) : 0,
      quotaResets: live ? 'Live Gemini API' : 'Rolling window',
      quotaNote: !params.hasGeminiKey
        ? 'Attach GEMINI_API_KEY in Sources > API Vault'
        : live
          ? `Verified live via Gemini API${live.inputTokenLimit ? ` · ${Math.round(live.inputTokenLimit / 1000)}k ctx` : ''}`
          : curated?.quotaNote ?? 'Active via Gemini API',
      available: params.hasGeminiKey,
      discoveredLive: Boolean(live),
      inputTokenLimit: live?.inputTokenLimit,
      outputTokenLimit: live?.outputTokenLimit,
      visibleInChat: false,
    });
  }

  const pushOpenAiEntries = (
    providerId: 'subq' | 'coarena' | 'crowllm',
    providerLabel: string,
    hasKey: boolean,
    map: Map<string, RawLiveModel>,
  ) => {
    for (const [id, raw] of map.entries()) {
      const shortLabel = formatShortLabel(id, raw.displayName, providerId);
      const tier = inferTier(id);
      const ownerTag = raw.ownedBy ? ` · ${raw.ownedBy}` : '';
      const isFree =
        typeof raw.isFree === 'boolean'
          ? raw.isFree
          : providerId === 'crowllm'
            ? /:free$/i.test(id)
            : providerId === 'coarena'
              ? /:free$/i.test(id) || /flash|lite|mini|free/i.test(id)
              : false;
      const reasoning = attachReasoning(providerId, id, raw.rawMeta, ['LOW', 'MEDIUM', 'HIGH'], 'AUTO');
      entries.push({
        id,
        provider: providerId,
        shortLabel,
        label: raw.displayName ? `${raw.displayName} (${providerLabel})` : `${shortLabel} (${providerLabel})`,
        description: raw.description?.trim() || `${providerLabel} model${ownerTag}`,
        tier,
        requiresPaidKey: false,
        isFree,
        supportedThinkingLevels: reasoning.supportedThinkingLevels,
        defaultThinkingLevel: reasoning.defaultThinkingLevel,
        ...(reasoning.reasoningSupport ? { reasoningSupport: reasoning.reasoningSupport } : {}),
        ...(reasoning.reasoningOverride ? { reasoningOverride: reasoning.reasoningOverride } : {}),
        quotaRemaining: hasKey ? 100 : 0,
        quotaResets: `Live ${providerLabel} API`,
        quotaNote: `Verified live via ${providerLabel}${ownerTag}${raw.inputTokenLimit ? ` · ${Math.round(raw.inputTokenLimit / 1000)}k ctx` : ''}`,
        available: hasKey,
        discoveredLive: true,
        inputTokenLimit: raw.inputTokenLimit,
        outputTokenLimit: raw.outputTokenLimit,
        visibleInChat: false,
      });
    }
  };

  pushOpenAiEntries('subq', 'SubQ.AI', hasSubqKey, discoveredSubqMap);
  pushOpenAiEntries('coarena', 'Coarena.ai', hasCoarenaKey, discoveredCoarenaMap);
  pushOpenAiEntries('crowllm', 'CrowLLM', hasCrowllmKey, discoveredCrowllmMap);

  entries.sort((a, b) => {
    const pDiff = inferPriority(b.id, b.provider) - inferPriority(a.id, a.provider);
    if (pDiff !== 0) return pDiff;
    if (a.discoveredLive !== b.discoveredLive) return a.discoveredLive ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  const orderedIds = entries.map((e) => e.id);
  const visibleModelIds = clampVisibleModelIds(
    params.preferredVisibleIds,
    orderedIds,
    MAX_VISIBLE_CHAT_MODELS,
  );
  const visibleSet = new Set(visibleModelIds);
  for (const entry of entries) {
    entry.visibleInChat = visibleSet.has(entry.id);
  }

  const totalDiscovered =
    discoveredGeminiMap.size +
    discoveredSubqMap.size +
    discoveredCoarenaMap.size +
    discoveredCrowllmMap.size;
  return {
    models: entries,
    visibleModelIds,
    maxVisibleModels: MAX_VISIBLE_CHAT_MODELS,
    lastRefreshedAt: now,
    source: totalDiscovered > 0 ? 'live_api' : 'curated_fallback',
    totalDiscovered,
    geminiConfigured: params.hasGeminiKey,
    subqConfigured: hasSubqKey,
    subqCount: discoveredSubqMap.size,
    coarenaConfigured: hasCoarenaKey,
    coarenaCount: discoveredCoarenaMap.size,
    crowllmConfigured: hasCrowllmKey,
    crowllmCount: discoveredCrowllmMap.size,
    modelsDevSource: params.modelsDevSource,
    modelsDevUpdatedAt: params.modelsDevUpdatedAt,
    refreshError: params.refreshError,
  };
}
