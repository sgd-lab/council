import fs from 'node:fs';
import path from 'node:path';
import type { LlmProviderId } from '../src/council/types';
import {
  buildDynamicModelCatalog,
  clampVisibleModelIds,
  MAX_VISIBLE_CHAT_MODELS,
  type ModelCatalogSnapshot,
  type RawLiveModel,
} from '../src/council/modelCapabilities';
import { getGeminiClient } from './researchMesh';
import {
  getResolvedApiKey,
  getResolvedProviderBaseUrl,
  isProviderConfiguredInStore,
} from './providerKeyStore';
import {
  getModelsDevMeta,
  getReasoningOverride,
  resolveReasoningSupport,
} from './reasoningRegistry';
import {
  ANTHROPIC_API_VERSION,
  discoverOllamaModels,
  getAnthropicBaseUrl,
  getOpenAiProviderBaseUrl,
  llmRateScheduler,
} from './llmProviderClient';
import { atomicWriteFile, ensureRootDir } from './workspaceStore';

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
const MODEL_PREFS_PATH = path.join(WORKSPACES_ROOT, 'model_prefs.json');
const CACHE_TTL_MS = 60_000;

let cachedSnapshot: ModelCatalogSnapshot | null = null;
let cachedAtMs = 0;
let cachedLiveModels: RawLiveModel[] = [];
let cachedOpenaiModels: RawLiveModel[] = [];
let cachedAnthropicModels: RawLiveModel[] = [];
let cachedOpenrouterModels: RawLiveModel[] = [];
let cachedOllamaModels: RawLiveModel[] = [];
let cachedLmstudioModels: RawLiveModel[] = [];
let cachedCustomModels: RawLiveModel[] = [];
let cachedSubqModels: RawLiveModel[] = [];
let cachedCoarenaModels: RawLiveModel[] = [];
let cachedCrowllmModels: RawLiveModel[] = [];

const SUBQ_FALLBACK_MODELS: RawLiveModel[] = [
  {
    name: 'subq-savant-1.4',
    displayName: 'SubQ Savant 1.4',
    description: 'SubQ.AI flagship deep reasoning model (effort: low / high / max)',
    ownedBy: 'SubQ.AI',
    provider: 'subq',
    isFree: false,
  },
  {
    name: 'subq-snap-1.3',
    displayName: 'SubQ Snap 1.3',
    description: 'SubQ.AI ultra-fast low-latency model',
    ownedBy: 'SubQ.AI',
    provider: 'subq',
    isFree: false,
  },
];

const ANTHROPIC_FALLBACK_MODELS: RawLiveModel[] = [
  {
    name: 'claude-opus-4-5',
    displayName: 'Claude Opus 4.5',
    description: 'Anthropic flagship model with extended thinking',
    ownedBy: 'Anthropic',
    provider: 'anthropic',
    inputTokenLimit: 200_000,
    outputTokenLimit: 32_000,
    isFree: false,
  },
  {
    name: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    description: 'Balanced high-intelligence Claude model with extended thinking',
    ownedBy: 'Anthropic',
    provider: 'anthropic',
    inputTokenLimit: 200_000,
    outputTokenLimit: 16_000,
    isFree: false,
  },
  {
    name: 'claude-haiku-4-5',
    displayName: 'Claude Haiku 4.5',
    description: 'Fast, low-cost Claude model for rapid scans & extraction',
    ownedBy: 'Anthropic',
    provider: 'anthropic',
    inputTokenLimit: 200_000,
    outputTokenLimit: 8_192,
    isFree: false,
  },
];

export function invalidateModelCatalogCache(): void {
  cachedSnapshot = null;
  cachedAtMs = 0;
}

export function loadVisibleModelPreferences(): string[] | undefined {
  try {
    if (!fs.existsSync(MODEL_PREFS_PATH)) return undefined;
    const raw = JSON.parse(fs.readFileSync(MODEL_PREFS_PATH, 'utf8')) as {
      visibleModelIds?: unknown;
    };
    if (Array.isArray(raw.visibleModelIds)) {
      return raw.visibleModelIds.map(String).filter(Boolean).slice(0, MAX_VISIBLE_CHAT_MODELS);
    }
  } catch {
  }
  return undefined;
}

function buildCurrentSnapshot(params: {
  liveModels: RawLiveModel[];
  openaiModels: RawLiveModel[];
  anthropicModels: RawLiveModel[];
  openrouterModels: RawLiveModel[];
  ollamaModels: RawLiveModel[];
  lmstudioModels: RawLiveModel[];
  customModels: RawLiveModel[];
  subqModels: RawLiveModel[];
  coarenaModels: RawLiveModel[];
  crowllmModels: RawLiveModel[];
  preferredVisibleIds?: string[];
  lastRefreshedAt?: string;
  refreshError?: string;
}): ModelCatalogSnapshot {
  const hasGeminiKey = Boolean(getResolvedApiKey('gemini'));
  const hasOpenaiKey = Boolean(getResolvedApiKey('openai'));
  const hasAnthropicKey = Boolean(getResolvedApiKey('anthropic'));
  const hasOpenrouterKey = Boolean(getResolvedApiKey('openrouter'));
  const hasOllama = params.ollamaModels.length > 0 || isProviderConfiguredInStore('ollama');
  const hasLmstudio = params.lmstudioModels.length > 0 || isProviderConfiguredInStore('lmstudio');
  const hasCustom = Boolean(getResolvedProviderBaseUrl('custom'));
  const hasSubqKey = Boolean(getResolvedApiKey('subq'));
  const hasCoarenaKey = Boolean(getResolvedApiKey('coarena'));
  const hasCrowllmKey = Boolean(getResolvedApiKey('crowllm'));
  const mdMeta = getModelsDevMeta();

  return buildDynamicModelCatalog({
    liveModels: params.liveModels,
    openaiModels: params.openaiModels,
    anthropicModels: params.anthropicModels,
    openrouterModels: params.openrouterModels,
    ollamaModels: params.ollamaModels,
    lmstudioModels: params.lmstudioModels,
    customModels: params.customModels,
    subqModels: params.subqModels,
    coarenaModels: params.coarenaModels,
    crowllmModels: params.crowllmModels,
    hasGeminiKey,
    hasOpenaiKey,
    hasAnthropicKey,
    hasOpenrouterKey,
    hasOllama,
    hasLmstudio,
    hasCustom,
    hasSubqKey,
    hasCoarenaKey,
    hasCrowllmKey,
    preferredVisibleIds: params.preferredVisibleIds,
    lastRefreshedAt: params.lastRefreshedAt,
    refreshError: params.refreshError,
    modelsDevSource: mdMeta.source,
    modelsDevUpdatedAt: mdMeta.lastSyncedAt,
    resolveReasoning: ({ providerId, modelId, rawProviderMeta }) => {
      const override = getReasoningOverride(modelId);
      const support = resolveReasoningSupport({
        providerId,
        modelId,
        rawProviderMeta,
        userOverride: override,
      });
      return { support, override };
    },
  });
}

function getAllCachedInput(overrides?: {
  preferredVisibleIds?: string[];
  lastRefreshedAt?: string;
  refreshError?: string;
}) {
  return {
    liveModels: cachedLiveModels,
    openaiModels: cachedOpenaiModels,
    anthropicModels: cachedAnthropicModels,
    openrouterModels: cachedOpenrouterModels,
    ollamaModels: cachedOllamaModels,
    lmstudioModels: cachedLmstudioModels,
    customModels: cachedCustomModels,
    subqModels: cachedSubqModels,
    coarenaModels: cachedCoarenaModels,
    crowllmModels: cachedCrowllmModels,
    preferredVisibleIds: overrides?.preferredVisibleIds ?? loadVisibleModelPreferences(),
    lastRefreshedAt: overrides?.lastRefreshedAt ?? cachedSnapshot?.lastRefreshedAt,
    refreshError: overrides?.refreshError ?? cachedSnapshot?.refreshError,
  };
}

export function saveVisibleModelPreferences(modelIds: string[]): string[] {
  ensureRootDir();
  const snapshot = getCachedModelCatalog();
  const clamped = clampVisibleModelIds(
    modelIds,
    snapshot.models.map((m) => m.id),
    MAX_VISIBLE_CHAT_MODELS,
  );
  atomicWriteFile(
    MODEL_PREFS_PATH,
    JSON.stringify(
      {
        visibleModelIds: clamped,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  cachedSnapshot = buildCurrentSnapshot(
    getAllCachedInput({
      preferredVisibleIds: clamped,
      lastRefreshedAt: cachedSnapshot?.lastRefreshedAt ?? new Date().toISOString(),
    }),
  );
  return clamped;
}

export function rebuildCachedModelCatalog(): ModelCatalogSnapshot {
  cachedSnapshot = buildCurrentSnapshot(
    getAllCachedInput({
      lastRefreshedAt: cachedSnapshot?.lastRefreshedAt ?? new Date().toISOString(),
    }),
  );
  return cachedSnapshot;
}

export function getCachedModelCatalog(): ModelCatalogSnapshot {
  if (cachedSnapshot) {
    return cachedSnapshot;
  }
  cachedSnapshot = buildCurrentSnapshot(getAllCachedInput());
  return cachedSnapshot;
}

async function fetchOpenAiCompatModels(
  provider: 'openai' | 'openrouter' | 'lmstudio' | 'custom' | 'subq' | 'coarena' | 'crowllm',
  timeoutMs = 8_000,
): Promise<RawLiveModel[]> {
  const key = getResolvedApiKey(provider);
  const requiresKey = provider !== 'lmstudio' && provider !== 'custom';
  if (requiresKey && !key) return [];
  if (provider === 'custom' && !getResolvedProviderBaseUrl('custom')) return [];

  const baseUrl = getOpenAiProviderBaseUrl(provider);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(provider === 'openrouter'
        ? {
            'HTTP-Referer': process.env.OPENROUTER_REFERER?.trim() || 'https://council.local',
            'X-Title': process.env.OPENROUTER_APP_TITLE?.trim() || 'Council Research Studio',
          }
        : {}),
    };
    const res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    llmRateScheduler.recordHeaders(provider, res.headers);
    if (!res.ok) {
      throw new Error(`${provider} HTTP ${res.status}`);
    }
    const payload = (await res.json()) as {
      data?: Array<Record<string, unknown>>;
      models?: Array<Record<string, unknown>>;
    };
    const rows = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];
    const maxCount = provider === 'openrouter' ? 120 : 80;
    const mapped: RawLiveModel[] = rows
      .filter((r) => Boolean(r && (r.id || r.name)))
      .slice(0, maxCount)
      .map((r) => {
        const id = String(r.id ?? r.name ?? '').trim();
        const pricing = r.pricing as Record<string, unknown> | undefined;
        const pricingFree =
          pricing &&
          (String(pricing.prompt ?? '') === '0' || Number(pricing.prompt) === 0) &&
          (String(pricing.completion ?? '') === '0' || Number(pricing.completion) === 0);
        const isFree =
          provider === 'lmstudio' ||
          Boolean(r.is_free) ||
          Boolean(pricingFree) ||
          /:free$/i.test(id) ||
          (provider === 'coarena' && /flash|lite|mini|free/i.test(id));
        return {
          name: id,
          displayName: typeof r.name === 'string' && r.name !== id ? r.name : undefined,
          description: typeof r.description === 'string' ? r.description : undefined,
          ownedBy: typeof r.owned_by === 'string' ? r.owned_by : undefined,
          inputTokenLimit:
            typeof r.context_length === 'number'
              ? r.context_length
              : typeof r.input_token_limit === 'number'
                ? r.input_token_limit
                : undefined,
          outputTokenLimit:
            typeof r.max_output_tokens === 'number'
              ? r.max_output_tokens
              : typeof r.output_token_limit === 'number'
                ? r.output_token_limit
                : undefined,
          provider: provider as LlmProviderId,
          isFree,
          rawMeta: r,
        };
      });

    if (provider === 'subq') {
      const seen = new Set(mapped.map((m) => (m.name ?? '').toLowerCase()));
      for (const fallback of SUBQ_FALLBACK_MODELS) {
        if (fallback.name && !seen.has(fallback.name.toLowerCase())) {
          mapped.push(fallback);
        }
      }
    }

    return mapped;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAnthropicModels(): Promise<RawLiveModel[]> {
  const key = getResolvedApiKey('anthropic');
  if (!key) return [];
  const baseUrl = getAnthropicBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${baseUrl}/v1/models`, {
      method: 'GET',
      headers: {
        'x-api-key': key,
        'anthropic-version': ANTHROPIC_API_VERSION,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    llmRateScheduler.recordHeaders('anthropic', res.headers);
    if (!res.ok) {
      throw new Error(`anthropic HTTP ${res.status}`);
    }
    const payload = (await res.json()) as {
      data?: Array<Record<string, unknown>>;
    };
    const rows = Array.isArray(payload.data) ? payload.data : [];
    const mapped: RawLiveModel[] = rows
      .filter((r) => Boolean(r && r.id))
      .slice(0, 60)
      .map((r) => {
        const id = String(r.id).trim();
        return {
          name: id,
          displayName: typeof r.display_name === 'string' ? r.display_name : undefined,
          ownedBy: 'Anthropic',
          provider: 'anthropic' as LlmProviderId,
          isFree: false,
          inputTokenLimit: 200_000,
          rawMeta: r,
        };
      });
    return mapped.length > 0 ? mapped : [...ANTHROPIC_FALLBACK_MODELS];
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshLiveModelCatalog(force = false): Promise<ModelCatalogSnapshot> {
  const hasGeminiKey = Boolean(getResolvedApiKey('gemini'));
  const hasOpenaiKey = Boolean(getResolvedApiKey('openai'));
  const hasAnthropicKey = Boolean(getResolvedApiKey('anthropic'));
  const hasOpenrouterKey = Boolean(getResolvedApiKey('openrouter'));
  const hasCustom = Boolean(getResolvedProviderBaseUrl('custom'));
  const hasSubqKey = Boolean(getResolvedApiKey('subq'));
  const hasCoarenaKey = Boolean(getResolvedApiKey('coarena'));
  const hasCrowllmKey = Boolean(getResolvedApiKey('crowllm'));

  const now = Date.now();
  if (
    !force &&
    cachedSnapshot &&
    now - cachedAtMs < CACHE_TTL_MS &&
    cachedSnapshot.source === 'live_api'
  ) {
    return cachedSnapshot;
  }

  let liveModels: RawLiveModel[] = [];
  let openaiModels: RawLiveModel[] = [];
  let anthropicModels: RawLiveModel[] = [];
  let openrouterModels: RawLiveModel[] = [];
  let ollamaModels: RawLiveModel[] = [];
  let lmstudioModels: RawLiveModel[] = [];
  let customModels: RawLiveModel[] = [];
  let subqModels: RawLiveModel[] = [];
  let coarenaModels: RawLiveModel[] = [];
  let crowllmModels: RawLiveModel[] = [];
  const errors: string[] = [];

  await Promise.all([
    (async () => {
      if (!hasGeminiKey) {
        cachedLiveModels = [];
        return;
      }
      try {
        const ai = getGeminiClient();
        const pager = await ai.models.list({ config: { pageSize: 100 } });
        const collected: RawLiveModel[] = [];
        for await (const model of pager) {
          collected.push({
            name: model.name,
            baseModelId: (model as unknown as { baseModelId?: string }).baseModelId,
            displayName: model.displayName,
            description: model.description,
            supportedActions: model.supportedActions,
            inputTokenLimit: model.inputTokenLimit,
            outputTokenLimit: model.outputTokenLimit,
            provider: 'gemini',
          });
          if (collected.length >= 120) break;
        }
        liveModels = collected;
        cachedLiveModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch Gemini models.');
        liveModels = cachedLiveModels;
      }
    })(),
    (async () => {
      if (!hasOpenaiKey) {
        cachedOpenaiModels = [];
        return;
      }
      try {
        const collected = await fetchOpenAiCompatModels('openai');
        openaiModels = collected;
        cachedOpenaiModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch OpenAI models.');
        openaiModels = cachedOpenaiModels;
      }
    })(),
    (async () => {
      if (!hasAnthropicKey) {
        cachedAnthropicModels = [];
        return;
      }
      try {
        const collected = await fetchAnthropicModels();
        anthropicModels = collected;
        cachedAnthropicModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch Anthropic models.');
        anthropicModels =
          cachedAnthropicModels.length > 0 ? cachedAnthropicModels : [...ANTHROPIC_FALLBACK_MODELS];
      }
    })(),
    (async () => {
      if (!hasOpenrouterKey) {
        cachedOpenrouterModels = [];
        return;
      }
      try {
        const collected = await fetchOpenAiCompatModels('openrouter');
        openrouterModels = collected;
        cachedOpenrouterModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch OpenRouter models.');
        openrouterModels = cachedOpenrouterModels;
      }
    })(),
    (async () => {
      // Quietly probe local Ollama without raising refresh errors if Ollama isn't running
      try {
        const disc = await discoverOllamaModels();
        if (disc.reachable) {
          ollamaModels = disc.models.map((m) => ({
            name: m.name,
            displayName: m.name,
            description: [m.family, m.parameterSize].filter(Boolean).join(' · ') || 'Local Ollama model',
            ownedBy: 'Ollama (Local)',
            provider: 'ollama',
            isFree: true,
          }));
          cachedOllamaModels = ollamaModels;
        } else {
          ollamaModels = [];
          cachedOllamaModels = [];
        }
      } catch {
        ollamaModels = [];
        cachedOllamaModels = [];
      }
    })(),
    (async () => {
      // Quietly probe local LM Studio with a short 2s timeout
      try {
        const collected = await fetchOpenAiCompatModels('lmstudio', 2_000);
        lmstudioModels = collected;
        cachedLmstudioModels = collected;
      } catch {
        lmstudioModels = [];
        cachedLmstudioModels = [];
      }
    })(),
    (async () => {
      if (!hasCustom) {
        cachedCustomModels = [];
        return;
      }
      try {
        const collected = await fetchOpenAiCompatModels('custom');
        customModels = collected;
        cachedCustomModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch Custom endpoint models.');
        customModels = cachedCustomModels;
      }
    })(),
    (async () => {
      if (!hasSubqKey) {
        cachedSubqModels = [];
        return;
      }
      try {
        const collected = await fetchOpenAiCompatModels('subq');
        subqModels = collected;
        cachedSubqModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch SubQ.AI models.');
        subqModels = cachedSubqModels.length > 0 ? cachedSubqModels : [...SUBQ_FALLBACK_MODELS];
      }
    })(),
    (async () => {
      if (!hasCoarenaKey) {
        cachedCoarenaModels = [];
        return;
      }
      try {
        const collected = await fetchOpenAiCompatModels('coarena');
        coarenaModels = collected;
        cachedCoarenaModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch Coarena.ai models.');
        coarenaModels = cachedCoarenaModels;
      }
    })(),
    (async () => {
      if (!hasCrowllmKey) {
        cachedCrowllmModels = [];
        return;
      }
      try {
        const collected = await fetchOpenAiCompatModels('crowllm');
        crowllmModels = collected;
        cachedCrowllmModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch CrowLLM models.');
        crowllmModels = cachedCrowllmModels;
      }
    })(),
  ]);

  const anyCloudOrCustom =
    hasGeminiKey ||
    hasOpenaiKey ||
    hasAnthropicKey ||
    hasOpenrouterKey ||
    hasCustom ||
    hasSubqKey ||
    hasCoarenaKey ||
    hasCrowllmKey ||
    ollamaModels.length > 0 ||
    lmstudioModels.length > 0;

  if (!anyCloudOrCustom) {
    errors.push(
      'Configure an LLM provider (OpenAI, Anthropic, Gemini, OpenRouter, Ollama, LM Studio, or Custom) in Settings > Providers.',
    );
  }

  cachedAtMs = Date.now();
  cachedSnapshot = buildCurrentSnapshot({
    liveModels,
    openaiModels,
    anthropicModels,
    openrouterModels,
    ollamaModels,
    lmstudioModels,
    customModels,
    subqModels,
    coarenaModels,
    crowllmModels,
    preferredVisibleIds: loadVisibleModelPreferences(),
    lastRefreshedAt: new Date(cachedAtMs).toISOString(),
    refreshError: errors.length > 0 ? errors.join(' · ') : undefined,
  });
  return cachedSnapshot;
}
