import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ModelsDevSnapshotModel {
  id: string;
  canonical_model_id?: string;
  name?: string;
  reasoning?: boolean;
  reasoning_options?: unknown;
  limit?: {
    context?: number;
    output?: number;
  };
  cost?: {
    input?: number;
    output?: number;
    cache_read?: number;
    cache_write?: number;
  };
}

export interface ModelsDevSnapshotProvider {
  id: string;
  name?: string;
  models: Record<string, ModelsDevSnapshotModel>;
}

export interface ModelsDevSnapshot {
  version: number;
  generatedAt: string;
  sourceUrl: string;
  providers: Record<string, ModelsDevSnapshotProvider>;
}

const MODELS_DEV_URL = 'https://models.dev/api.json';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_PATH = path.resolve(__dirname, '..', 'server', 'data', 'models_dev_snapshot.json');

export function compactModelsDevPayload(raw: unknown): ModelsDevSnapshot {
  const providers: Record<string, ModelsDevSnapshotProvider> = {};
  if (!raw || typeof raw !== 'object') {
    return {
      version: 1,
      generatedAt: new Date().toISOString(),
      sourceUrl: MODELS_DEV_URL,
      providers,
    };
  }

  for (const [providerKey, providerVal] of Object.entries(raw as Record<string, unknown>)) {
    if (!providerVal || typeof providerVal !== 'object') continue;
    const pObj = providerVal as Record<string, unknown>;
    const rawModels = pObj.models;
    if (!rawModels || typeof rawModels !== 'object') continue;

    const models: Record<string, ModelsDevSnapshotModel> = {};
    for (const [modelKey, modelVal] of Object.entries(rawModels as Record<string, unknown>)) {
      if (!modelVal || typeof modelVal !== 'object') continue;
      const mObj = modelVal as Record<string, unknown>;
      const id = typeof mObj.id === 'string' && mObj.id.trim() ? mObj.id.trim() : modelKey;
      const entry: ModelsDevSnapshotModel = { id };
      if (typeof mObj.canonical_model_id === 'string' && mObj.canonical_model_id.trim()) {
        entry.canonical_model_id = mObj.canonical_model_id.trim();
      }
      if (typeof mObj.reasoning === 'boolean') {
        entry.reasoning = mObj.reasoning;
      }
      if ('reasoning_options' in mObj && mObj.reasoning_options !== undefined) {
        entry.reasoning_options = mObj.reasoning_options;
      }
      if (mObj.limit && typeof mObj.limit === 'object') {
        const lim = mObj.limit as Record<string, unknown>;
        const ctx = typeof lim.context === 'number' && Number.isFinite(lim.context) && lim.context > 0 ? Math.floor(lim.context) : undefined;
        const out = typeof lim.output === 'number' && Number.isFinite(lim.output) && lim.output > 0 ? Math.floor(lim.output) : undefined;
        if (ctx !== undefined || out !== undefined) {
          entry.limit = {
            ...(ctx !== undefined ? { context: ctx } : {}),
            ...(out !== undefined ? { output: out } : {}),
          };
        }
      }
      if (mObj.cost && typeof mObj.cost === 'object') {
        const cst = mObj.cost as Record<string, unknown>;
        const input = typeof cst.input === 'number' && Number.isFinite(cst.input) && cst.input >= 0 ? cst.input : undefined;
        const output = typeof cst.output === 'number' && Number.isFinite(cst.output) && cst.output >= 0 ? cst.output : undefined;
        const cacheRead = typeof cst.cache_read === 'number' && Number.isFinite(cst.cache_read) && cst.cache_read >= 0 ? cst.cache_read : undefined;
        const cacheWrite = typeof cst.cache_write === 'number' && Number.isFinite(cst.cache_write) && cst.cache_write >= 0 ? cst.cache_write : undefined;
        if (input !== undefined || output !== undefined || cacheRead !== undefined || cacheWrite !== undefined) {
          entry.cost = {
            ...(input !== undefined ? { input } : {}),
            ...(output !== undefined ? { output } : {}),
            ...(cacheRead !== undefined ? { cache_read: cacheRead } : {}),
            ...(cacheWrite !== undefined ? { cache_write: cacheWrite } : {}),
          };
        }
      }
      models[modelKey] = entry;
    }

    if (Object.keys(models).length > 0) {
      providers[providerKey] = {
        id: typeof pObj.id === 'string' && pObj.id.trim() ? pObj.id.trim() : providerKey,
        ...(typeof pObj.name === 'string' && pObj.name.trim() ? { name: pObj.name.trim() } : {}),
        models,
      };
    }
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    sourceUrl: MODELS_DEV_URL,
    providers,
  };
}

async function main(): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(MODELS_DEV_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${MODELS_DEV_URL}`);
    }
    const raw = (await res.json()) as unknown;
    const compact = compactModelsDevPayload(raw);
    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(compact) + '\n', 'utf8');
    const providerCount = Object.keys(compact.providers).length;
    const modelCount = Object.values(compact.providers).reduce(
      (sum, p) => sum + Object.keys(p.models).length,
      0,
    );
    console.log(
      `Updated ${OUTPUT_PATH} (${providerCount} providers, ${modelCount} models)`,
    );
  } finally {
    clearTimeout(timer);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error('Failed to update models.dev snapshot:', err);
    process.exitCode = 1;
  });
}
