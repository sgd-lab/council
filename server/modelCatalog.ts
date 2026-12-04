import fs from 'node:fs';
import path from 'node:path';
import {
  buildDynamicModelCatalog,
  clampVisibleModelIds,
  MAX_VISIBLE_CHAT_MODELS,
  type ModelCatalogSnapshot,
  type RawLiveModel,
} from '../src/council/modelCapabilities';
import { getGeminiClient, isCoarenaConfigured, isProviderConfigured } from './researchMesh';
import { atomicWriteFile, ensureRootDir } from './workspaceStore';

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
const MODEL_PREFS_PATH = path.join(WORKSPACES_ROOT, 'model_prefs.json');
const CACHE_TTL_MS = 60_000;

let cachedSnapshot: ModelCatalogSnapshot | null = null;
let cachedAtMs = 0;
let cachedLiveModels: RawLiveModel[] = [];
let cachedCoarenaModels: RawLiveModel[] = [];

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
  cachedSnapshot = buildDynamicModelCatalog({
    liveModels: cachedLiveModels,
    coarenaModels: cachedCoarenaModels,
    hasGeminiKey: isProviderConfigured('google_search'),
    hasCoarenaKey: isCoarenaConfigured(),
    preferredVisibleIds: clamped,
    lastRefreshedAt: cachedSnapshot?.lastRefreshedAt ?? new Date().toISOString(),
    refreshError: cachedSnapshot?.refreshError,
  });
  return clamped;
}

export function getCachedModelCatalog(): ModelCatalogSnapshot {
  const hasGeminiKey = isProviderConfigured('google_search');
  const hasCoarenaKey = isCoarenaConfigured();
  if (cachedSnapshot) {
    return cachedSnapshot;
  }
  cachedSnapshot = buildDynamicModelCatalog({
    liveModels: cachedLiveModels,
    coarenaModels: cachedCoarenaModels,
    hasGeminiKey,
    hasCoarenaKey,
    preferredVisibleIds: loadVisibleModelPreferences(),
  });
  return cachedSnapshot;
}

async function fetchCoarenaLiveModels(): Promise<RawLiveModel[]> {
  const key = process.env.COARENA_API_KEY?.trim();
  if (!key) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch('https://coarena.ai/api/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Coarena.ai HTTP ${res.status}`);
    }
    const payload = (await res.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        description?: string;
        owned_by?: string;
        context_length?: number;
        max_output_tokens?: number;
      }>;
    };
    const rows = Array.isArray(payload.data) ? payload.data : [];
    return rows
      .filter((r) => Boolean(r.id))
      .slice(0, 60)
      .map((r) => ({
        name: String(r.id),
        displayName: r.name ? String(r.name) : undefined,
        description: r.description ? String(r.description) : undefined,
        ownedBy: r.owned_by ? String(r.owned_by) : undefined,
        inputTokenLimit: typeof r.context_length === 'number' ? r.context_length : undefined,
        outputTokenLimit: typeof r.max_output_tokens === 'number' ? r.max_output_tokens : undefined,
        provider: 'coarena' as const,
      }));
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshLiveModelCatalog(force = false): Promise<ModelCatalogSnapshot> {
  const hasGeminiKey = isProviderConfigured('google_search');
  const hasCoarenaKey = isCoarenaConfigured();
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
  let coarenaModels: RawLiveModel[] = [];
  const errors: string[] = [];

  await Promise.all([
    (async () => {
      if (!hasGeminiKey) return;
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
      if (!hasCoarenaKey) {
        cachedCoarenaModels = [];
        return;
      }
      try {
        const collected = await fetchCoarenaLiveModels();
        coarenaModels = collected;
        cachedCoarenaModels = collected;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Unable to fetch Coarena.ai models.');
        coarenaModels = cachedCoarenaModels;
      }
    })(),
  ]);

  if (!hasGeminiKey && !hasCoarenaKey) {
    errors.push('Configure GEMINI_API_KEY or COARENA_API_KEY in Settings > Secrets.');
  }

  cachedAtMs = Date.now();
  cachedSnapshot = buildDynamicModelCatalog({
    liveModels,
    coarenaModels,
    hasGeminiKey,
    hasCoarenaKey,
    preferredVisibleIds: loadVisibleModelPreferences(),
    lastRefreshedAt: new Date(cachedAtMs).toISOString(),
    refreshError: errors.length > 0 ? errors.join(' · ') : undefined,
  });
  return cachedSnapshot;
}
