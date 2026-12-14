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
  buildOpenAiCompatHeaders,
  discoverOllamaModels,
  extractOpenAiModelRows,
  getAnthropicBaseUrl,
  getOpenAiProviderBaseUrl,
  llmRateScheduler,
} from './llmProviderClient';
import { atomicWriteFile, ensureRootDir } from './workspaceStore';

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
const MODEL_PREFS_PATH = path.join(WORKSPACES_ROOT, 'model_prefs.json');
const CACHE_TTL_MS = 60_000;

interface ProviderBuckets {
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
}

const emptyBuckets = (): ProviderBuckets => ({
  liveModels: [],
  openaiModels: [],
  anthropicModels: [],
  openrouterModels: [],
  ollamaModels: [],
  lmstudioModels: [],
  customModels: [],
  subqModels: [],
  coarenaModels: [],
  crowllmModels: [],
});

let cachedSnapshot: ModelCatalogSnapshot | null = null;
let cachedAtMs = 0;
const cachedBuckets: ProviderBuckets = emptyBuckets();

const SUBQ_FALLBACK_MODELS: RawLiveModel[] = (
  [
    ['subq-savant-latest', 'SubQ Savant Latest', 'SubQ.AI flagship deep reasoning model (effort: low / high / max)'],
    ['subq-savant-1.4', 'SubQ Savant 1.4', 'SubQ.AI deep reasoning model (effort: low / high / max)'],
  ] as const
).map(([name, displayName, description]) => ({
  name,
  displayName,
  description,
  ownedBy: 'SubQ.AI',
  provider: 'subq',
  isFree: false,
}));

const ANTHROPIC_FALLBACK_MODELS: RawLiveModel[] = (
  [
    ['claude-opus-4-5', 'Claude Opus 4.5', 'Anthropic flagship model with extended thinking', 32_000],
    ['claude-sonnet-4-5', 'Claude Sonnet 4.5', 'Balanced high-intelligence Claude model with extended thinking', 16_000],
    ['claude-haiku-4-5', 'Claude Haiku 4.5', 'Fast, low-cost Claude model for rapid scans & extraction', 8_192],
  ] as const
).map(([name, displayName, description, outputTokenLimit]) => ({
  name,
  displayName,
  description,
  ownedBy: 'Anthropic',
  provider: 'anthropic',
  inputTokenLimit: 200_000,
  outputTokenLimit,
  isFree: false,
}));

export function invalidateModelCatalogCache(): void {
  cachedSnapshot = null;
  cachedAtMs = 0;
}

export function loadVisibleModelPreferences(): string[] | undefined {
  try {
    if (!fs.existsSync(MODEL_PREFS_PATH)) return undefined;
    const raw = JSON.parse(fs.readFileSync(MODEL_PREFS_PATH, 'utf8')) as { visibleModelIds?: unknown };
    if (Array.isArray(raw.visibleModelIds)) {
      return raw.visibleModelIds.map(String).filter(Boolean).slice(0, MAX_VISIBLE_CHAT_MODELS);
    }
  } catch {
  }
  return undefined;
}

function buildCurrentSnapshot(
  buckets: ProviderBuckets,
  meta?: { preferredVisibleIds?: string[]; lastRefreshedAt?: string; refreshError?: string },
): ModelCatalogSnapshot {
  const mdMeta = getModelsDevMeta();
  return buildDynamicModelCatalog({
    ...buckets,
    hasGeminiKey: Boolean(getResolvedApiKey('gemini')),
    hasOpenaiKey: Boolean(getResolvedApiKey('openai')),
    hasAnthropicKey: Boolean(getResolvedApiKey('anthropic')),
    hasOpenrouterKey: Boolean(getResolvedApiKey('openrouter')),
    hasOllama: buckets.ollamaModels.length > 0 || isProviderConfiguredInStore('ollama'),
    hasLmstudio: buckets.lmstudioModels.length > 0 || isProviderConfiguredInStore('lmstudio'),
    hasCustom: Boolean(getResolvedProviderBaseUrl('custom')),
    hasSubqKey: Boolean(getResolvedApiKey('subq')),
    hasCoarenaKey: Boolean(getResolvedApiKey('coarena')),
    hasCrowllmKey: Boolean(getResolvedApiKey('crowllm')),
    preferredVisibleIds: meta?.preferredVisibleIds ?? loadVisibleModelPreferences(),
    lastRefreshedAt: meta?.lastRefreshedAt ?? cachedSnapshot?.lastRefreshedAt,
    refreshError: meta?.refreshError ?? cachedSnapshot?.refreshError,
    modelsDevSource: mdMeta.source,
    modelsDevUpdatedAt: mdMeta.lastSyncedAt,
    resolveReasoning: ({ providerId, modelId, rawProviderMeta }) => {
      const override = getReasoningOverride(modelId);
      return {
        support: resolveReasoningSupport({ providerId, modelId, rawProviderMeta, userOverride: override }),
        override,
      };
    },
  });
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
    JSON.stringify({ visibleModelIds: clamped, updatedAt: new Date().toISOString() }, null, 2),
  );
  cachedSnapshot = buildCurrentSnapshot(cachedBuckets, {
    preferredVisibleIds: clamped,
    lastRefreshedAt: cachedSnapshot?.lastRefreshedAt ?? new Date().toISOString(),
  });
  return clamped;
}

export function rebuildCachedModelCatalog(): ModelCatalogSnapshot {
  cachedSnapshot = buildCurrentSnapshot(cachedBuckets, {
    lastRefreshedAt: cachedSnapshot?.lastRefreshedAt ?? new Date().toISOString(),
  });
  return cachedSnapshot;
}

export function getCachedModelCatalog(): ModelCatalogSnapshot {
  if (!cachedSnapshot) cachedSnapshot = buildCurrentSnapshot(cachedBuckets);
  return cachedSnapshot;
}

type OpenAiCatalogProvider = 'openai' | 'openrouter' | 'lmstudio' | 'custom' | 'subq' | 'coarena' | 'crowllm';

async function fetchOpenAiCompatModels(
  provider: OpenAiCatalogProvider,
  timeoutMs = 8_000,
): Promise<RawLiveModel[]> {
  const key = getResolvedApiKey(provider);
  if (provider !== 'lmstudio' && provider !== 'custom' && !key) return [];
  if (provider === 'custom' && !getResolvedProviderBaseUrl('custom')) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${getOpenAiProviderBaseUrl(provider)}/models`, {
      method: 'GET',
      headers: buildOpenAiCompatHeaders(provider, key, { Accept: 'application/json' }),
      signal: controller.signal,
    });
    llmRateScheduler.recordHeaders(provider, res.headers);
    if (!res.ok) throw new Error(`${provider} HTTP ${res.status}`);

    const maxCount = provider === 'openrouter' ? 120 : 80;
    const mapped: RawLiveModel[] = extractOpenAiModelRows(await res.json())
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
      const chatOnly = mapped.filter((m) => !/^subq-snap(?:[-_.].*)?$/i.test((m.name ?? '').trim()));
      const seen = new Set(chatOnly.map((m) => (m.name ?? '').toLowerCase()));
      for (const fallback of SUBQ_FALLBACK_MODELS) {
        if (fallback.name && !seen.has(fallback.name.toLowerCase())) chatOnly.push(fallback);
      }
      return chatOnly;
    }
    return mapped;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAnthropicModels(): Promise<RawLiveModel[]> {
  const key = getResolvedApiKey('anthropic');
  if (!key) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${getAnthropicBaseUrl()}/v1/models`, {
      method: 'GET',
      headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_API_VERSION, Accept: 'application/json' },
      signal: controller.signal,
    });
    llmRateScheduler.recordHeaders('anthropic', res.headers);
    if (!res.ok) throw new Error(`anthropic HTTP ${res.status}`);
    const mapped: RawLiveModel[] = extractOpenAiModelRows(await res.json())
      .filter((r) => Boolean(r && r.id))
      .slice(0, 60)
      .map((r) => ({
        name: String(r.id).trim(),
        displayName: typeof r.display_name === 'string' ? r.display_name : undefined,
        ownedBy: 'Anthropic',
        provider: 'anthropic' as LlmProviderId,
        isFree: false,
        inputTokenLimit: 200_000,
        rawMeta: r,
      }));
    return mapped.length > 0 ? mapped : [...ANTHROPIC_FALLBACK_MODELS];
  } finally {
    clearTimeout(timer);
  }
}

const OPENAI_REFRESH_SPECS: Array<{
  provider: OpenAiCatalogProvider;
  bucket: keyof ProviderBuckets;
  label: string;
  checkConfigured: () => boolean;
  fallback?: RawLiveModel[];
}> = [
  { provider: 'openai', bucket: 'openaiModels', label: 'OpenAI', checkConfigured: () => Boolean(getResolvedApiKey('openai')) },
  { provider: 'openrouter', bucket: 'openrouterModels', label: 'OpenRouter', checkConfigured: () => Boolean(getResolvedApiKey('openrouter')) },
  { provider: 'custom', bucket: 'customModels', label: 'Custom endpoint', checkConfigured: () => Boolean(getResolvedProviderBaseUrl('custom')) },
  { provider: 'subq', bucket: 'subqModels', label: 'SubQ.AI', checkConfigured: () => Boolean(getResolvedApiKey('subq')), fallback: SUBQ_FALLBACK_MODELS },
  { provider: 'coarena', bucket: 'coarenaModels', label: 'Coarena.ai', checkConfigured: () => Boolean(getResolvedApiKey('coarena')) },
  { provider: 'crowllm', bucket: 'crowllmModels', label: 'CrowLLM', checkConfigured: () => Boolean(getResolvedApiKey('crowllm')) },
];

export async function refreshLiveModelCatalog(force = false): Promise<ModelCatalogSnapshot> {
  const now = Date.now();
  if (!force && cachedSnapshot && now - cachedAtMs < CACHE_TTL_MS && cachedSnapshot.source === 'live_api') {
    return cachedSnapshot;
  }

  const next = emptyBuckets();
  const errors: string[] = [];

  const runBucket = async (
    bucket: keyof ProviderBuckets,
    configured: boolean,
    label: string,
    fetcher: () => Promise<RawLiveModel[]>,
    fallback?: RawLiveModel[],
  ) => {
    if (!configured) {
      cachedBuckets[bucket] = [];
      return;
    }
    try {
      const collected = await fetcher();
      next[bucket] = collected;
      cachedBuckets[bucket] = collected;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : `Unable to fetch ${label} models.`);
      next[bucket] = cachedBuckets[bucket].length > 0 ? cachedBuckets[bucket] : fallback ? [...fallback] : [];
    }
  };

  await Promise.all([
    runBucket('liveModels', Boolean(getResolvedApiKey('gemini')), 'Gemini', async () => {
      const pager = await getGeminiClient().models.list({ config: { pageSize: 100 } });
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
      return collected;
    }),
    runBucket('anthropicModels', Boolean(getResolvedApiKey('anthropic')), 'Anthropic', fetchAnthropicModels, ANTHROPIC_FALLBACK_MODELS),
    ...OPENAI_REFRESH_SPECS.map((spec) =>
      runBucket(spec.bucket, spec.checkConfigured(), spec.label, () => fetchOpenAiCompatModels(spec.provider), spec.fallback),
    ),
    (async () => {
      try {
        const disc = await discoverOllamaModels();
        next.ollamaModels = disc.reachable
          ? disc.models.map((m) => ({
              name: m.name,
              displayName: m.name,
              description: [m.family, m.parameterSize].filter(Boolean).join(' · ') || 'Local Ollama model',
              ownedBy: 'Ollama (Local)',
              provider: 'ollama',
              isFree: true,
            }))
          : [];
      } catch {
        next.ollamaModels = [];
      }
      cachedBuckets.ollamaModels = next.ollamaModels;
    })(),
    (async () => {
      try {
        next.lmstudioModels = await fetchOpenAiCompatModels('lmstudio', 2_000);
      } catch {
        next.lmstudioModels = [];
      }
      cachedBuckets.lmstudioModels = next.lmstudioModels;
    })(),
  ]);

  const anyConfigured =
    Boolean(getResolvedApiKey('gemini')) ||
    Boolean(getResolvedApiKey('anthropic')) ||
    OPENAI_REFRESH_SPECS.some((s) => s.checkConfigured()) ||
    next.ollamaModels.length > 0 ||
    next.lmstudioModels.length > 0;

  if (!anyConfigured) {
    errors.push(
      'Configure an LLM provider (OpenAI, Anthropic, Gemini, OpenRouter, Ollama, LM Studio, or Custom) in Settings > Providers.',
    );
  }

  cachedAtMs = Date.now();
  cachedSnapshot = buildCurrentSnapshot(next, {
    preferredVisibleIds: loadVisibleModelPreferences(),
    lastRefreshedAt: new Date(cachedAtMs).toISOString(),
    refreshError: errors.length > 0 ? errors.join(' · ') : undefined,
  });
  return cachedSnapshot;
}
