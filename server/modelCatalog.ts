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
import { getResolvedApiKey } from './providerKeyStore';
import {
  getModelsDevMeta,
  getReasoningOverride,
  resolveReasoningSupport,
} from './reasoningRegistry';
import { getOpenAiProviderBaseUrl, llmRateScheduler } from './llmProviderClient';
import { atomicWriteFile, ensureRootDir } from './workspaceStore';

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
const MODEL_PREFS_PATH = path.join(WORKSPACES_ROOT, 'model_prefs.json');
const CACHE_TTL_MS = 60_000;

let cachedSnapshot: ModelCatalogSnapshot | null = null;
let cachedAtMs = 0;
let cachedLiveModels: RawLiveModel[] = [];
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
    // ignore corrupt prefs file
  }
  return undefined;
}

function buildCurrentSnapshot(params: {
  liveModels: RawLiveModel[];
  subqModels: RawLiveModel[];
  coarenaModels: RawLiveModel[];
  crowllmModels: RawLiveModel[];
  preferredVisibleIds?: string[];
  lastRefreshedAt?: string;
  refreshError?: string;
}): ModelCatalogSnapshot {
  const hasGeminiKey = Boolean(getResolvedApiKey('gemini'));
  const hasSubqKey = Boolean(getResolvedApiKey('subq'));
  const hasCoarenaKey = Boolean(getResolvedApiKey('coarena'));
  const hasCrowllmKey = Boolean(getResolvedApiKey('crowllm'));
  const mdMeta = getModelsDevMeta();

  return buildDynamicModelCatalog({
    liveModels: params.liveModels,
    subqModels: params.subqModels,
    coarenaModels: params.coarenaModels,
    crowllmModels: params.crowllmModels,
    hasGeminiKey,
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
  cachedSnapshot = buildCurrentSnapshot({
    liveModels: cachedLiveModels,
    subqModels: cachedSubqModels,
    coarenaModels: cachedCoarenaModels,
    crowllmModels: cachedCrowllmModels,
    preferredVisibleIds: clamped,
    lastRefreshedAt: cachedSnapshot?.lastRefreshedAt ?? new Date().toISOString(),
    refreshError: cachedSnapshot?.refreshError,
  });
  return clamped;
}

export function rebuildCachedModelCatalog(): ModelCatalogSnapshot {
  cachedSnapshot = buildCurrentSnapshot({
    liveModels: cachedLiveModels,
    subqModels: cachedSubqModels,
    coarenaModels: cachedCoarenaModels,
    crowllmModels: cachedCrowllmModels,
    preferredVisibleIds: loadVisibleModelPreferences(),
    lastRefreshedAt: cachedSnapshot?.lastRefreshedAt ?? new Date().toISOString(),
    refreshError: cachedSnapshot?.refreshError,
  });
  return cachedSnapshot;
}

export function getCachedModelCatalog(): ModelCatalogSnapshot {
  if (cachedSnapshot) {
    return cachedSnapshot;
  }
  cachedSnapshot = buildCurrentSnapshot({
    liveModels: cachedLiveModels,
    subqModels: cachedSubqModels,
    coarenaModels: cachedCoarenaModels,
    crowllmModels: cachedCrowllmModels,
    preferredVisibleIds: loadVisibleModelPreferences(),
  });
  return cachedSnapshot;
}

async function fetchOpenAiCompatModels(
  provider: 'subq' | 'coarena' | 'crowllm',
): Promise<RawLiveModel[]> {
  const key = getResolvedApiKey(provider);
  if (!key) return [];
  const baseUrl = getOpenAiProviderBaseUrl(provider);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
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
    const mapped: RawLiveModel[] = rows
      .filter((r) => Boolean(r && (r.id || r.name)))
      .slice(0, 80)
      .map((r) => {
        const id = String(r.id ?? r.name ?? '').trim();
        const pricing = r.pricing as Record<string, unknown> | undefined;
        const pricingFree =
          pricing &&
          (String(pricing.prompt ?? '') === '0' || Number(pricing.prompt) === 0) &&
          (String(pricing.completion ?? '') === '0' || Number(pricing.completion) === 0);
        const isFree =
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

export async function refreshLiveModelCatalog(force = false): Promise<ModelCatalogSnapshot> {
  const hasGeminiKey = Boolean(getResolvedApiKey('gemini'));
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
        const pager = await ai.models.list({
          config: { pageSize: 100 },
        });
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

  if (!hasGeminiKey && !hasSubqKey && !hasCoarenaKey && !hasCrowllmKey) {
    errors.push('Configure an LLM API key (Gemini, SubQ.AI, Coarena.ai, or CrowLLM) in Sources > API Vault.');
  }

  cachedAtMs = Date.now();
  cachedSnapshot = buildCurrentSnapshot({
    liveModels,
    subqModels,
    coarenaModels,
    crowllmModels,
    preferredVisibleIds: loadVisibleModelPreferences(),
    lastRefreshedAt: new Date(cachedAtMs).toISOString(),
    refreshError: errors.length > 0 ? errors.join(' · ') : undefined,
  });
  return cachedSnapshot;
}
