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
  providerCounts?: Partial<Record<LlmProviderId, { configured: boolean; count: number }>>;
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
  /(image|imagen|veo|omni|genie|lyria|tts|transcribe|translate|live|audio|embedding|embed|aqa|bison|gecko|learnlm|robotics|computer-use|decision|nano-banana|whisper|dall-e|moderation|rerank|flux|sdxl|sora|realtime|davinci|babbage|curie|text-search|text-similarity|code-search)/i;

const PROVIDER_PREFIX_RE =
  /^(gemini|openai|anthropic|openrouter|ollama|lmstudio|custom|subq|coarena|crowllm):/i;

export function isCoarenaModelId(id: string): boolean {
  return id.startsWith('coarena:');
}

export function isSubqModelId(id: string): boolean {
  return id.startsWith('subq:');
}

export function isCrowllmModelId(id: string): boolean {
  return id.startsWith('crowllm:');
}

export function isOpenAiModelId(id: string): boolean {
  return id.startsWith('openai:') || /^(gpt-|o[134](?:-|$)|chatgpt-)/i.test(id);
}

export function isAnthropicModelId(id: string): boolean {
  return id.startsWith('anthropic:') || /^claude-/i.test(id);
}

export function isOpenRouterModelId(id: string): boolean {
  return id.startsWith('openrouter:');
}

export function isOllamaModelId(id: string): boolean {
  return id.startsWith('ollama:');
}

export function isLmStudioModelId(id: string): boolean {
  return id.startsWith('lmstudio:');
}

export function isCustomModelId(id: string): boolean {
  return id.startsWith('custom:');
}

export function isOpenAiCompatModelId(id: string): boolean {
  const provider = getProviderFromModelId(id);
  return (
    provider === 'openai' ||
    provider === 'openrouter' ||
    provider === 'ollama' ||
    provider === 'lmstudio' ||
    provider === 'custom' ||
    provider === 'subq' ||
    provider === 'coarena' ||
    provider === 'crowllm'
  );
}

export function isNonGeminiModelId(id: string): boolean {
  return getProviderFromModelId(id) !== 'gemini';
}

export function getProviderFromModelId(id: string, explicit?: LlmProviderId): LlmProviderId {
  if (explicit) return explicit;
  const lower = id.toLowerCase();
  if (lower.startsWith('openai:')) return 'openai';
  if (lower.startsWith('anthropic:')) return 'anthropic';
  if (lower.startsWith('openrouter:')) return 'openrouter';
  if (lower.startsWith('ollama:')) return 'ollama';
  if (lower.startsWith('lmstudio:')) return 'lmstudio';
  if (lower.startsWith('custom:')) return 'custom';
  if (lower.startsWith('subq:')) return 'subq';
  if (lower.startsWith('coarena:')) return 'coarena';
  if (lower.startsWith('crowllm:')) return 'crowllm';
  if (lower.startsWith('gemini:')) return 'gemini';
  if (lower.startsWith('claude-')) return 'anthropic';
  if (/^(gpt-|o[134](?:-|$)|chatgpt-)/.test(lower)) return 'openai';
  return 'gemini';
}

export function stripCoarenaPrefix(id: string): string {
  return id.replace(/^coarena:/i, '').trim();
}

export function stripProviderPrefix(id: string): string {
  return id.replace(PROVIDER_PREFIX_RE, '').trim();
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

  const effectiveProvider = getProviderFromModelId(id, provider !== 'gemini' ? provider : undefined);
  if (effectiveProvider !== 'gemini') {
    const clean = id.replace(PROVIDER_PREFIX_RE, '').trim();
    if (clean.length < 2 || EXCLUDED_MODALITIES_RE.test(clean)) return false;
    if (effectiveProvider === 'openai' && /^ft:/.test(clean)) return false;
    return true;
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
    lower.includes('nano') ||
    lower.includes('haiku') ||
    lower.includes('snap') ||
    /\b[1-8]b\b/i.test(lower)
  ) {
    return 'fast';
  }
  return 'deep';
}

function inferPriority(id: string, provider: LlmProviderId = 'gemini'): number {
  const curated = CURATED_BY_ID.get(id);
  if (curated) return curated.priority;
  const effectiveProvider = getProviderFromModelId(id, provider);
  const lower = id.toLowerCase();
  if (effectiveProvider === 'anthropic') {
    if (lower.includes('opus')) return 96;
    if (lower.includes('sonnet')) return 94;
    if (lower.includes('haiku')) return 84;
    return 82;
  }
  if (effectiveProvider === 'openai') {
    if (/(gpt-5|o3|o4)/.test(lower)) return 95;
    if (lower.includes('gpt-4.1') || lower.includes('gpt-4o')) return 91;
    if (lower.includes('mini') || lower.includes('nano')) return 84;
    return 82;
  }
  if (effectiveProvider === 'openrouter') {
    if (/:free$/i.test(lower)) return 87;
    if (/(opus|sonnet|gpt-5|o3|o4|r1|reasoning|pro|flagship)/.test(lower)) return 89;
    return 81;
  }
  if (effectiveProvider === 'ollama' || effectiveProvider === 'lmstudio') {
    if (/(r1|qwq|deepseek|qwen3|llama3\.3|llama4|gemma3|mistral)/.test(lower)) return 86;
    return 79;
  }
  if (effectiveProvider === 'custom') {
    return 83;
  }
  if (effectiveProvider === 'subq') {
    if (lower.includes('savant')) return 92;
    return 84;
  }
  if (effectiveProvider === 'coarena') {
    if (/(opus|sonnet|gpt-5|gpt-6|o3|o4|r1|reasoning|pro|large|flagship)/.test(lower)) return 88;
    return 82;
  }
  if (effectiveProvider === 'crowllm') {
    if (/:free$/i.test(lower)) return 86;
    if (/(opus|sonnet|gpt-5|o3|o4|r1|reasoning|pro|large|flagship)/.test(lower)) return 85;
    return 80;
  }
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
  openaiModels?: RawLiveModel[];
  anthropicModels?: RawLiveModel[];
  openrouterModels?: RawLiveModel[];
  ollamaModels?: RawLiveModel[];
  lmstudioModels?: RawLiveModel[];
  customModels?: RawLiveModel[];
  subqModels?: RawLiveModel[];
  coarenaModels?: RawLiveModel[];
  crowllmModels?: RawLiveModel[];
  hasGeminiKey: boolean;
  hasOpenaiKey?: boolean;
  hasAnthropicKey?: boolean;
  hasOpenrouterKey?: boolean;
  hasOllama?: boolean;
  hasLmstudio?: boolean;
  hasCustom?: boolean;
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
  const hasOpenaiKey = Boolean(params.hasOpenaiKey);
  const hasAnthropicKey = Boolean(params.hasAnthropicKey);
  const hasOpenrouterKey = Boolean(params.hasOpenrouterKey);
  const hasOllama = Boolean(params.hasOllama);
  const hasLmstudio = Boolean(params.hasLmstudio);
  const hasCustom = Boolean(params.hasCustom);
  const hasSubqKey = Boolean(params.hasSubqKey);
  const hasCoarenaKey = Boolean(params.hasCoarenaKey);
  const hasCrowllmKey = Boolean(params.hasCrowllmKey);

  const discoveredGeminiMap = new Map<string, RawLiveModel>();
  for (const raw of params.liveModels) {
    const id = normalizeModelId(raw.name || raw.baseModelId);
    if (!isEligibleCouncilTextModel(id, raw.supportedActions, 'gemini')) continue;
    if (!discoveredGeminiMap.has(id)) {
      discoveredGeminiMap.set(id, raw);
    }
  }

  const collectNamespaced = (
    providerId: Exclude<LlmProviderId, 'gemini'>,
    raws: RawLiveModel[] | undefined,
  ): Map<string, RawLiveModel> => {
    const map = new Map<string, RawLiveModel>();
    const prefix = `${providerId}:`;
    for (const raw of raws ?? []) {
      const rawId = normalizeModelId(raw.name || raw.baseModelId);
      if (!rawId) continue;
      const namespaced = rawId.toLowerCase().startsWith(prefix) ? rawId : `${prefix}${rawId}`;
      if (!isEligibleCouncilTextModel(namespaced, undefined, providerId)) continue;
      if (!map.has(namespaced)) {
        map.set(namespaced, raw);
      }
    }
    return map;
  };

  const discoveredOpenaiMap = collectNamespaced('openai', params.openaiModels);
  const discoveredAnthropicMap = collectNamespaced('anthropic', params.anthropicModels);
  const discoveredOpenrouterMap = collectNamespaced('openrouter', params.openrouterModels);
  const discoveredOllamaMap = collectNamespaced('ollama', params.ollamaModels);
  const discoveredLmstudioMap = collectNamespaced('lmstudio', params.lmstudioModels);
  const discoveredCustomMap = collectNamespaced('custom', params.customModels);
  const discoveredSubqMap = collectNamespaced('subq', params.subqModels);
  const discoveredCoarenaMap = collectNamespaced('coarena', params.coarenaModels);
  const discoveredCrowllmMap = collectNamespaced('crowllm', params.crowllmModels);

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

  const pushExternalEntries = (
    providerId: Exclude<LlmProviderId, 'gemini'>,
    providerLabel: string,
    isConfigured: boolean,
    map: Map<string, RawLiveModel>,
  ) => {
    const isLocal = providerId === 'ollama' || providerId === 'lmstudio';
    for (const [id, raw] of map.entries()) {
      const shortLabel = formatShortLabel(id, raw.displayName, providerId);
      const tier = inferTier(id);
      const ownerTag = raw.ownedBy ? ` · ${raw.ownedBy}` : '';
      const isFree =
        typeof raw.isFree === 'boolean'
          ? raw.isFree
          : isLocal
            ? true
            : providerId === 'crowllm' || providerId === 'openrouter'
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
        requiresPaidKey: !isFree && !isLocal,
        isFree,
        supportedThinkingLevels: reasoning.supportedThinkingLevels,
        defaultThinkingLevel: reasoning.defaultThinkingLevel,
        ...(reasoning.reasoningSupport ? { reasoningSupport: reasoning.reasoningSupport } : {}),
        ...(reasoning.reasoningOverride ? { reasoningOverride: reasoning.reasoningOverride } : {}),
        quotaRemaining: isConfigured ? 100 : 0,
        quotaResets: isLocal ? `Local ${providerLabel}` : `Live ${providerLabel} API`,
        quotaNote: isLocal
          ? `Local ${providerLabel} · $0 cost${raw.inputTokenLimit ? ` · ${Math.round(raw.inputTokenLimit / 1000)}k ctx` : ''}`
          : `Verified via ${providerLabel}${ownerTag}${raw.inputTokenLimit ? ` · ${Math.round(raw.inputTokenLimit / 1000)}k ctx` : ''}`,
        available: isConfigured,
        discoveredLive: true,
        inputTokenLimit: raw.inputTokenLimit,
        outputTokenLimit: raw.outputTokenLimit,
        visibleInChat: false,
      });
    }
  };

  pushExternalEntries('openai', 'OpenAI', hasOpenaiKey, discoveredOpenaiMap);
  pushExternalEntries('anthropic', 'Anthropic', hasAnthropicKey, discoveredAnthropicMap);
  pushExternalEntries('openrouter', 'OpenRouter', hasOpenrouterKey, discoveredOpenrouterMap);
  pushExternalEntries('ollama', 'Ollama', hasOllama, discoveredOllamaMap);
  pushExternalEntries('lmstudio', 'LM Studio', hasLmstudio, discoveredLmstudioMap);
  pushExternalEntries('custom', 'Custom', hasCustom, discoveredCustomMap);
  pushExternalEntries('subq', 'SubQ.AI', hasSubqKey, discoveredSubqMap);
  pushExternalEntries('coarena', 'Coarena.ai', hasCoarenaKey, discoveredCoarenaMap);
  pushExternalEntries('crowllm', 'CrowLLM', hasCrowllmKey, discoveredCrowllmMap);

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
    discoveredOpenaiMap.size +
    discoveredAnthropicMap.size +
    discoveredOpenrouterMap.size +
    discoveredOllamaMap.size +
    discoveredLmstudioMap.size +
    discoveredCustomMap.size +
    discoveredSubqMap.size +
    discoveredCoarenaMap.size +
    discoveredCrowllmMap.size;

  const providerCounts: Partial<Record<LlmProviderId, { configured: boolean; count: number }>> = {
    gemini: { configured: params.hasGeminiKey, count: discoveredGeminiMap.size },
    openai: { configured: hasOpenaiKey, count: discoveredOpenaiMap.size },
    anthropic: { configured: hasAnthropicKey, count: discoveredAnthropicMap.size },
    openrouter: { configured: hasOpenrouterKey, count: discoveredOpenrouterMap.size },
    ollama: { configured: hasOllama, count: discoveredOllamaMap.size },
    lmstudio: { configured: hasLmstudio, count: discoveredLmstudioMap.size },
    custom: { configured: hasCustom, count: discoveredCustomMap.size },
    subq: { configured: hasSubqKey, count: discoveredSubqMap.size },
    coarena: { configured: hasCoarenaKey, count: discoveredCoarenaMap.size },
    crowllm: { configured: hasCrowllmKey, count: discoveredCrowllmMap.size },
  };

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
    providerCounts,
    modelsDevSource: params.modelsDevSource,
    modelsDevUpdatedAt: params.modelsDevUpdatedAt,
    refreshError: params.refreshError,
  };
}
