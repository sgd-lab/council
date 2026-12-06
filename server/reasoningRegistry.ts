import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeEffortToken,
  type ReasoningMode,
  type ReasoningOverrideEntry,
  type ReasoningSource,
  type ReasoningSupport,
} from '../src/council/reasoningSupport';
import { isSafeExternalUrl } from '../src/council/protocol';
import { atomicWriteFile, ensureRootDir } from './workspaceStore';
import {
  compactModelsDevPayload,
  type ModelsDevSnapshot,
  type ModelsDevSnapshotModel,
} from '../scripts/update_models_dev_snapshot';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MODELS_DEV_URL = 'https://models.dev/api.json';
export const MODELS_DEV_TTL_MS = 24 * 60 * 60 * 1000;
export const MODELS_DEV_TIMEOUT_MS = 8_000;

const DEFAULT_CACHE_PATH = path.resolve(
  process.cwd(),
  '.council-workspaces',
  'cache',
  'models_dev.json',
);
const DEFAULT_OVERRIDES_PATH = path.resolve(
  process.cwd(),
  '.council-workspaces',
  'model_reasoning_overrides.json',
);
const DEFAULT_SNAPSHOT_PATH = path.resolve(__dirname, 'data', 'models_dev_snapshot.json');

export interface ModelsDevMeta {
  source: 'live_cache' | 'snapshot' | 'none';
  lastSyncedAt: string | null;
  cacheAgeMs: number | null;
  stale: boolean;
  providerCount: number;
  modelCount: number;
  syncing: boolean;
  lastError?: string;
}

export interface ResolveReasoningSupportInput {
  providerId: string;
  modelId: string;
  rawProviderMeta?: Record<string, unknown>;
  userOverride?: ReasoningOverrideEntry;
}

export const LOCAL_REASONING_OVERLAY: Record<string, Omit<ReasoningSupport, 'source'>> = {
  'gemini-4-hydrogen': {
    supported: true,
    mode: 'effort',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    default: 'high',
  },
  'gemini-4-neon': {
    supported: true,
    mode: 'effort',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    default: 'high',
  },
  'gemini-4-carbon': {
    supported: true,
    mode: 'effort',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    default: 'high',
  },
  'gemini-4-argon': {
    supported: true,
    mode: 'effort',
    levels: ['low', 'medium', 'high'],
    default: 'high',
  },
  'gemini-3.1-pro-preview': {
    supported: true,
    mode: 'effort',
    levels: ['low', 'medium', 'high'],
    default: 'high',
  },
  'gemini-3-flash-preview': {
    supported: true,
    mode: 'effort',
    levels: ['minimal', 'low', 'medium', 'high'],
    default: 'high',
  },
  'gemini-3.1-flash-lite': {
    supported: true,
    mode: 'effort',
    levels: ['minimal', 'low', 'medium', 'high'],
    default: 'minimal',
  },
  'gemini-2.5-pro': {
    supported: true,
    mode: 'effort',
    levels: ['low', 'medium', 'high'],
    default: 'high',
  },
  'gemini-2.5-flash': {
    supported: true,
    mode: 'effort',
    levels: ['minimal', 'low', 'medium', 'high'],
    default: 'medium',
  },
  'subq-savant-1.4': {
    supported: true,
    mode: 'effort',
    levels: ['low', 'high', 'max'],
    default: 'high',
  },
  'subq-savant-latest': {
    supported: true,
    mode: 'effort',
    levels: ['low', 'high', 'max'],
    default: 'high',
  },
  'subq-snap-1.3': {
    supported: false,
    mode: 'none',
    levels: [],
    default: null,
  },
  'subq-snap-latest': {
    supported: false,
    mode: 'none',
    levels: [],
    default: null,
  },
  'deepseek-r1': {
    supported: true,
    mode: 'fixed',
    levels: [],
    default: null,
  },
  'deepseek-reasoner': {
    supported: true,
    mode: 'fixed',
    levels: [],
    default: null,
  },
};

const EFFORT_CAPABLE_PROVIDERS = new Set([
  'openai',
  'google',
  'gemini',
  'anthropic',
  'subq',
  'coarena',
  'crowllm',
  'openrouter',
  'xai',
  'x-ai',
  'groq',
  'together',
  'fireworks',
  'cerebras',
]);

const AGGREGATOR_PREFIX_RE =
  /^(?:models\/|subq:|coarena:|crowllm:|openrouter:|openai\/|anthropic\/|google\/|deepseek\/|x-ai\/|xai\/|meta-llama\/|qwen\/|mistralai\/|z-ai\/|moonshotai\/|minimax\/|nvidia\/|cohere\/)/i;

const VARIANT_SUFFIX_RE = /:(?:free|thinking|exacto|extended|beta|nitro|floor|online)$/i;
const DATE_SUFFIX_RE = /-(?:\d{4}-\d{2}-\d{2}|\d{8})$/;

interface SnapshotIndex {
  byProviderAndModel: Map<string, ModelsDevSnapshotModel>;
  byModelId: Map<string, ModelsDevSnapshotModel>;
  byCanonicalId: Map<string, ModelsDevSnapshotModel>;
  providerCount: number;
  modelCount: number;
  generatedAt: string | null;
}

let cachePathOverride: string | null = null;
let overridesPathOverride: string | null = null;
let snapshotPathOverride: string | null = null;

let liveCacheData: ModelsDevSnapshot | null = null;
let liveCacheIndex: SnapshotIndex | null = null;
let liveCacheLoadedFromDisk = false;
let liveCacheMtimeMs: number | null = null;

let snapshotData: ModelsDevSnapshot | null = null;
let snapshotIndex: SnapshotIndex | null = null;
let snapshotLoaded = false;

let inFlightSync: Promise<ModelsDevMeta> | null = null;
let lastSyncError: string | undefined;

export function configureReasoningRegistryPathsForTests(paths: {
  cachePath?: string | null;
  overridesPath?: string | null;
  snapshotPath?: string | null;
}): void {
  if ('cachePath' in paths) cachePathOverride = paths.cachePath ?? null;
  if ('overridesPath' in paths) overridesPathOverride = paths.overridesPath ?? null;
  if ('snapshotPath' in paths) snapshotPathOverride = paths.snapshotPath ?? null;
  resetReasoningRegistryMemoryForTests();
}

export function resetReasoningRegistryMemoryForTests(): void {
  liveCacheData = null;
  liveCacheIndex = null;
  liveCacheLoadedFromDisk = false;
  liveCacheMtimeMs = null;
  snapshotData = null;
  snapshotIndex = null;
  snapshotLoaded = false;
  inFlightSync = null;
  lastSyncError = undefined;
}

function getCachePath(): string {
  return cachePathOverride ?? DEFAULT_CACHE_PATH;
}

function getOverridesPath(): string {
  return overridesPathOverride ?? DEFAULT_OVERRIDES_PATH;
}

function getSnapshotPath(): string {
  return snapshotPathOverride ?? DEFAULT_SNAPSHOT_PATH;
}

function buildIndex(data: ModelsDevSnapshot): SnapshotIndex {
  const byProviderAndModel = new Map<string, ModelsDevSnapshotModel>();
  const byModelId = new Map<string, ModelsDevSnapshotModel>();
  const byCanonicalId = new Map<string, ModelsDevSnapshotModel>();
  let modelCount = 0;

  const providerEntries = Object.entries(data.providers ?? {});
  for (const [providerKey, provider] of providerEntries) {
    const pKey = providerKey.toLowerCase();
    for (const [modelKey, model] of Object.entries(provider.models ?? {})) {
      modelCount += 1;
      const keyLower = modelKey.toLowerCase();
      const idLower = (model.id || modelKey).toLowerCase();
      byProviderAndModel.set(`${pKey}::${keyLower}`, model);
      byProviderAndModel.set(`${pKey}::${idLower}`, model);

      if (!byModelId.has(keyLower) || hasExplicitReasoningOptions(model)) {
        byModelId.set(keyLower, model);
      }
      if (!byModelId.has(idLower) || hasExplicitReasoningOptions(model)) {
        byModelId.set(idLower, model);
      }

      if (model.canonical_model_id) {
        const canonLower = model.canonical_model_id.toLowerCase();
        if (!byCanonicalId.has(canonLower) || hasExplicitReasoningOptions(model)) {
          byCanonicalId.set(canonLower, model);
        }
      }
    }
  }

  return {
    byProviderAndModel,
    byModelId,
    byCanonicalId,
    providerCount: providerEntries.length,
    modelCount,
    generatedAt: data.generatedAt ?? null,
  };
}

function hasExplicitReasoningOptions(entry: ModelsDevSnapshotModel): boolean {
  return 'reasoning_options' in entry && entry.reasoning_options !== undefined;
}

function ensureLiveCacheLoaded(): SnapshotIndex | null {
  if (liveCacheLoadedFromDisk) return liveCacheIndex;
  liveCacheLoadedFromDisk = true;
  const cachePath = getCachePath();
  try {
    if (!fs.existsSync(cachePath)) return null;
    const stat = fs.statSync(cachePath);
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as ModelsDevSnapshot;
    if (parsed && typeof parsed === 'object' && parsed.providers) {
      liveCacheData = parsed;
      liveCacheIndex = buildIndex(parsed);
      liveCacheMtimeMs = stat.mtimeMs;
      return liveCacheIndex;
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function ensureSnapshotLoaded(): SnapshotIndex | null {
  if (snapshotLoaded) return snapshotIndex;
  snapshotLoaded = true;
  const snapPath = getSnapshotPath();
  try {
    if (!fs.existsSync(snapPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(snapPath, 'utf8')) as ModelsDevSnapshot;
    if (parsed && typeof parsed === 'object' && parsed.providers) {
      snapshotData = parsed;
      snapshotIndex = buildIndex(parsed);
      return snapshotIndex;
    }
  } catch {
    // ignore corrupt snapshot
  }
  return null;
}

function isAllowedModelsDevUrl(url: string): boolean {
  if (!isSafeExternalUrl(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'models.dev';
  } catch {
    return false;
  }
}

export function getModelsDevMeta(): ModelsDevMeta {
  const live = ensureLiveCacheLoaded();
  if (live) {
    const syncedAtMs = live.generatedAt ? Date.parse(live.generatedAt) : liveCacheMtimeMs;
    const ageMs =
      syncedAtMs && Number.isFinite(syncedAtMs) ? Math.max(0, Date.now() - syncedAtMs) : null;
    return {
      source: 'live_cache',
      lastSyncedAt: live.generatedAt ?? (liveCacheMtimeMs ? new Date(liveCacheMtimeMs).toISOString() : null),
      cacheAgeMs: ageMs,
      stale: ageMs !== null ? ageMs > MODELS_DEV_TTL_MS : false,
      providerCount: live.providerCount,
      modelCount: live.modelCount,
      syncing: Boolean(inFlightSync),
      ...(lastSyncError ? { lastError: lastSyncError } : {}),
    };
  }

  const snap = ensureSnapshotLoaded();
  if (snap) {
    return {
      source: 'snapshot',
      lastSyncedAt: snap.generatedAt,
      cacheAgeMs: null,
      stale: true,
      providerCount: snap.providerCount,
      modelCount: snap.modelCount,
      syncing: Boolean(inFlightSync),
      ...(lastSyncError ? { lastError: lastSyncError } : {}),
    };
  }

  return {
    source: 'none',
    lastSyncedAt: null,
    cacheAgeMs: null,
    stale: true,
    providerCount: 0,
    modelCount: 0,
    syncing: Boolean(inFlightSync),
    ...(lastSyncError ? { lastError: lastSyncError } : {}),
  };
}

export async function syncModelsDevCache(
  force = false,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelsDevMeta> {
  if (inFlightSync) return inFlightSync;

  const currentMeta = getModelsDevMeta();
  if (!force && currentMeta.source === 'live_cache' && !currentMeta.stale) {
    return currentMeta;
  }

  if (!isAllowedModelsDevUrl(MODELS_DEV_URL)) {
    lastSyncError = 'Blocked unsafe models.dev URL';
    return getModelsDevMeta();
  }

  inFlightSync = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODELS_DEV_TIMEOUT_MS);
    try {
      const res = await fetchImpl(MODELS_DEV_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`models.dev HTTP ${res.status}`);
      }
      const raw = (await res.json()) as unknown;
      const compact = compactModelsDevPayload(raw);
      const cachePath = getCachePath();
      if (!cachePathOverride) {
        ensureRootDir();
      }
      atomicWriteFile(cachePath, JSON.stringify(compact, null, 2));
      liveCacheData = compact;
      liveCacheIndex = buildIndex(compact);
      liveCacheLoadedFromDisk = true;
      liveCacheMtimeMs = Date.now();
      lastSyncError = undefined;
    } catch (err) {
      lastSyncError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
      inFlightSync = null;
    }
    return getModelsDevMeta();
  })();

  return inFlightSync;
}

export function normalizeModelIdCandidates(modelId: string): string[] {
  const candidates: string[] = [];
  const add = (val: string) => {
    const cleaned = val.trim().toLowerCase();
    if (cleaned && !candidates.includes(cleaned)) {
      candidates.push(cleaned);
    }
  };

  const initial = modelId.trim().toLowerCase();
  if (!initial) return [];
  add(initial);

  // Strip aggregator/provider prefixes iteratively (e.g. crowllm:deepseek/deepseek-r1:free)
  let stripped = initial;
  for (let i = 0; i < 3; i++) {
    const next = stripped.replace(AGGREGATOR_PREFIX_RE, '');
    if (next === stripped) break;
    stripped = next;
    add(stripped);
  }

  // Strip variant suffixes (:free, :thinking, :exacto, etc.)
  const currentSnapshot = [...candidates];
  for (const c of currentSnapshot) {
    const noVariant = c.replace(VARIANT_SUFFIX_RE, '');
    if (noVariant !== c) {
      add(noVariant);
      // Also strip prefix again if needed
      const noPrefixVariant = noVariant.replace(AGGREGATOR_PREFIX_RE, '');
      add(noPrefixVariant);
    }
  }

  // Strip date suffixes (-20260514, -2025-04-14)
  const afterVariant = [...candidates];
  for (const c of afterVariant) {
    const noDate = c.replace(DATE_SUFFIX_RE, '');
    if (noDate !== c) {
      add(noDate);
    }
    // Handle short MMDD suffix on known families (e.g. deepseek-r1-0528 -> deepseek-r1)
    const noShortDate = c.replace(/-\d{4}$/, '');
    if (noShortDate !== c && noShortDate.length >= 6) {
      add(noShortDate);
    }
  }

  return candidates;
}

function normalizeEffortList(rawValues: unknown[]): string[] {
  const levels: string[] = [];
  const seen = new Set<string>();
  for (const item of rawValues) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const normalized = normalizeEffortToken(trimmed) ?? trimmed.toLowerCase();
    if (normalized === 'auto' || seen.has(normalized)) continue;
    seen.add(normalized);
    levels.push(normalized);
  }
  return levels;
}

function pickDefaultEffort(levels: string[], explicitDefault?: unknown): string | null {
  if (levels.length === 0) return null;
  if (typeof explicitDefault === 'string') {
    const norm = normalizeEffortToken(explicitDefault) ?? explicitDefault.trim().toLowerCase();
    if (levels.includes(norm)) return norm;
  }
  if (levels.includes('high')) return 'high';
  if (levels.includes('medium')) return 'medium';
  return levels[0];
}

export function parseReasoningOptionsField(
  reasoningOptions: unknown,
  reasoningFlag: boolean | undefined,
  source: ReasoningSource,
  providerId: string,
): ReasoningSupport | null {
  if (reasoningFlag === false) {
    return {
      supported: false,
      mode: 'none',
      levels: [],
      default: null,
      source,
    };
  }

  // Explicit array form
  if (Array.isArray(reasoningOptions)) {
    // CRITICAL: explicit empty array [] with reasoning: true means FIXED thinking, NOT missing!
    if (reasoningOptions.length === 0) {
      if (reasoningFlag === true) {
        return {
          supported: true,
          mode: 'fixed',
          levels: [],
          default: null,
          source,
        };
      }
      return {
        supported: false,
        mode: 'none',
        levels: [],
        default: null,
        source,
      };
    }

    const levels = normalizeEffortList(reasoningOptions);
    if (levels.length === 0) {
      return reasoningFlag === true
        ? { supported: true, mode: 'fixed', levels: [], default: null, source }
        : { supported: false, mode: 'none', levels: [], default: null, source };
    }

    const isToggleOnly =
      levels.length === 2 && levels.includes('on') && levels.includes('off');
    if (isToggleOnly) {
      return {
        supported: true,
        mode: 'toggle',
        levels: ['off', 'on'],
        default: 'on',
        source,
      };
    }

    return {
      supported: true,
      mode: 'effort',
      levels,
      default: pickDefaultEffort(levels),
      source,
    };
  }

  // Structured object form: { type: 'effort' | 'toggle' | 'fixed' | 'none', values?: string[], levels?: string[], default?: string }
  if (reasoningOptions && typeof reasoningOptions === 'object') {
    const obj = reasoningOptions as Record<string, unknown>;
    const rawType = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : '';
    const rawValues = Array.isArray(obj.values)
      ? obj.values
      : Array.isArray(obj.levels)
        ? obj.levels
        : Array.isArray(obj.options)
          ? obj.options
          : undefined;

    if (rawType === 'none') {
      return { supported: false, mode: 'none', levels: [], default: null, source };
    }
    if (rawType === 'fixed') {
      return { supported: true, mode: 'fixed', levels: [], default: null, source };
    }
    if (rawType === 'toggle' || rawType === 'boolean') {
      const def =
        typeof obj.default === 'boolean'
          ? obj.default
            ? 'on'
            : 'off'
          : typeof obj.default === 'string' && normalizeEffortToken(obj.default) === 'off'
            ? 'off'
            : 'on';
      return {
        supported: true,
        mode: 'toggle',
        levels: ['off', 'on'],
        default: def,
        source,
      };
    }
    if (rawType === 'effort' || rawValues !== undefined) {
      if (rawValues && rawValues.length === 0) {
        return { supported: true, mode: 'fixed', levels: [], default: null, source };
      }
      const levels = rawValues ? normalizeEffortList(rawValues) : ['low', 'medium', 'high'];
      return {
        supported: true,
        mode: 'effort',
        levels,
        default: pickDefaultEffort(levels, obj.default),
        source,
      };
    }
  }

  // reasoning: true with missing/undefined reasoning_options
  if (reasoningFlag === true && reasoningOptions === undefined) {
    const p = providerId.trim().toLowerCase();
    if (EFFORT_CAPABLE_PROVIDERS.has(p)) {
      return {
        supported: true,
        mode: 'effort',
        levels: ['low', 'medium', 'high'],
        default: 'medium',
        source,
      };
    }
    return {
      supported: true,
      mode: 'fixed',
      levels: [],
      default: null,
      source,
    };
  }

  return null;
}

function parseProviderApiReasoning(
  rawProviderMeta: Record<string, unknown> | undefined,
  providerId: string,
): ReasoningSupport | null {
  if (!rawProviderMeta || typeof rawProviderMeta !== 'object') return null;

  // 1. Explicit reasoning_options on provider metadata
  if ('reasoning_options' in rawProviderMeta && rawProviderMeta.reasoning_options !== undefined) {
    const parsed = parseReasoningOptionsField(
      rawProviderMeta.reasoning_options,
      typeof rawProviderMeta.reasoning === 'boolean' ? rawProviderMeta.reasoning : true,
      'provider_api',
      providerId,
    );
    if (parsed) return parsed;
  }

  // 2. Explicit thinking_levels / supportedThinkingLevels / reasoning_effort array
  const explicitArray =
    (Array.isArray(rawProviderMeta.thinking_levels) && rawProviderMeta.thinking_levels) ||
    (Array.isArray(rawProviderMeta.supportedThinkingLevels) &&
      rawProviderMeta.supportedThinkingLevels) ||
    (Array.isArray(rawProviderMeta.reasoning_effort) && rawProviderMeta.reasoning_effort) ||
    null;

  if (explicitArray) {
    if (explicitArray.length === 0) {
      return {
        supported: rawProviderMeta.reasoning === true,
        mode: rawProviderMeta.reasoning === true ? 'fixed' : 'none',
        levels: [],
        default: null,
        source: 'provider_api',
      };
    }
    const levels = normalizeEffortList(explicitArray);
    if (levels.length > 0) {
      return {
        supported: true,
        mode: 'effort',
        levels,
        default: pickDefaultEffort(levels),
        source: 'provider_api',
      };
    }
  }

  // 3. supported_parameters (OpenRouter / Coarena / CrowLLM / OpenAI-compatible schema)
  if (Array.isArray(rawProviderMeta.supported_parameters)) {
    const params = rawProviderMeta.supported_parameters
      .filter((p): p is string => typeof p === 'string')
      .map((p) => p.trim().toLowerCase());
    if (params.includes('reasoning_effort')) {
      return {
        supported: true,
        mode: 'effort',
        levels: ['low', 'medium', 'high'],
        default: 'medium',
        source: 'provider_api',
      };
    }
    if (params.includes('enable_thinking')) {
      return {
        supported: true,
        mode: 'toggle',
        levels: ['off', 'on'],
        default: 'on',
        source: 'provider_api',
      };
    }
    if (params.includes('reasoning') || params.includes('include_reasoning')) {
      return {
        supported: true,
        mode: 'effort',
        levels: ['low', 'medium', 'high'],
        default: 'medium',
        source: 'provider_api',
      };
    }
  }

  // 4. capabilities object
  if (rawProviderMeta.capabilities && typeof rawProviderMeta.capabilities === 'object') {
    const caps = rawProviderMeta.capabilities as Record<string, unknown>;
    if (caps.reasoning === false || caps.thinking === false) {
      return {
        supported: false,
        mode: 'none',
        levels: [],
        default: null,
        source: 'provider_api',
      };
    }
    if (Array.isArray(caps.reasoning_effort) && caps.reasoning_effort.length > 0) {
      const levels = normalizeEffortList(caps.reasoning_effort);
      if (levels.length > 0) {
        return {
          supported: true,
          mode: 'effort',
          levels,
          default: pickDefaultEffort(levels),
          source: 'provider_api',
        };
      }
    }
    if (caps.reasoning === true || caps.thinking === true) {
      return {
        supported: true,
        mode: 'effort',
        levels: ['low', 'medium', 'high'],
        default: 'medium',
        source: 'provider_api',
      };
    }
  }

  // 5. Direct reasoning boolean or object
  if (typeof rawProviderMeta.reasoning === 'boolean') {
    if (rawProviderMeta.reasoning === false) {
      return {
        supported: false,
        mode: 'none',
        levels: [],
        default: null,
        source: 'provider_api',
      };
    }
    return parseReasoningOptionsField(undefined, true, 'provider_api', providerId);
  }

  if (rawProviderMeta.reasoning && typeof rawProviderMeta.reasoning === 'object') {
    return parseReasoningOptionsField(rawProviderMeta.reasoning, true, 'provider_api', providerId);
  }

  return null;
}

function lookupInIndex(
  index: SnapshotIndex,
  providerId: string,
  candidates: string[],
): ModelsDevSnapshotModel | null {
  const providerAliases = [providerId.trim().toLowerCase()];
  if (providerAliases[0] === 'gemini') providerAliases.push('google');
  if (providerAliases[0] === 'xai') providerAliases.push('x-ai');

  // 1. Direct (provider, model) match
  for (const p of providerAliases) {
    for (const c of candidates) {
      const hit = index.byProviderAndModel.get(`${p}::${c}`);
      if (hit) return hit;
    }
  }

  // 2. Cross-provider model ID match
  for (const c of candidates) {
    const hit = index.byModelId.get(c);
    if (hit) return hit;
  }

  // 3. Canonical model ID match
  for (const c of candidates) {
    const hit = index.byCanonicalId.get(c);
    if (hit) return hit;
  }

  return null;
}

function lookupLocalOverlay(candidates: string[]): Omit<ReasoningSupport, 'source'> | null {
  for (const c of candidates) {
    if (Object.prototype.hasOwnProperty.call(LOCAL_REASONING_OVERLAY, c)) {
      return LOCAL_REASONING_OVERLAY[c];
    }
  }
  return null;
}

function resolveUserOverride(override: ReasoningOverrideEntry): ReasoningSupport | null {
  if (!override || override.mode === 'auto') return null;

  if (override.mode === 'none') {
    return {
      supported: false,
      mode: 'none',
      levels: [],
      default: null,
      source: 'user_override',
    };
  }
  if (override.mode === 'fixed') {
    return {
      supported: true,
      mode: 'fixed',
      levels: [],
      default: null,
      source: 'user_override',
    };
  }
  if (override.mode === 'toggle') {
    return {
      supported: true,
      mode: 'toggle',
      levels: ['off', 'on'],
      default: 'on',
      source: 'user_override',
    };
  }
  // effort
  const levels =
    override.levels && override.levels.length > 0
      ? normalizeEffortList(override.levels)
      : ['low', 'medium', 'high'];
  return {
    supported: true,
    mode: 'effort',
    levels,
    default: pickDefaultEffort(levels),
    source: 'user_override',
  };
}

export function resolveReasoningSupport(input: ResolveReasoningSupportInput): ReasoningSupport {
  const { providerId, modelId, rawProviderMeta } = input;

  // Step 1: User override (explicit arg or persisted override)
  const effectiveOverride = input.userOverride ?? getReasoningOverride(modelId);
  if (effectiveOverride && effectiveOverride.mode !== 'auto') {
    const fromOverride = resolveUserOverride(effectiveOverride);
    if (fromOverride) return fromOverride;
  }

  // Step 2: Provider API metadata signals
  const fromProviderApi = parseProviderApiReasoning(rawProviderMeta, providerId);
  if (fromProviderApi) return fromProviderApi;

  const candidates = normalizeModelIdCandidates(modelId);

  // Step 3a: Live models.dev cache (prefer when it has explicit reasoning_options or reasoning: false)
  const liveIndex = ensureLiveCacheLoaded();
  let liveFallbackWithoutOptions: ReasoningSupport | null = null;
  if (liveIndex) {
    const liveHit = lookupInIndex(liveIndex, providerId, candidates);
    if (liveHit) {
      const parsed = parseReasoningOptionsField(
        liveHit.reasoning_options,
        liveHit.reasoning,
        'models_dev',
        providerId,
      );
      if (parsed) {
        if (hasExplicitReasoningOptions(liveHit) || liveHit.reasoning === false) {
          return parsed;
        }
        liveFallbackWithoutOptions = parsed;
      }
    }
  }

  // Step 3b: Day-0 LOCAL_REASONING_OVERLAY (protects brand-new models & known fixed-thinking quirks)
  const overlayHit = lookupLocalOverlay(candidates);
  if (overlayHit) {
    return {
      ...overlayHit,
      levels: [...overlayHit.levels],
      source: 'snapshot',
    };
  }

  // If live models.dev matched with reasoning: true (no explicit options) and overlay didn't specialize it
  if (liveFallbackWithoutOptions) {
    return liveFallbackWithoutOptions;
  }

  // Step 3c: Checked-in offline snapshot fallback
  const snapIndex = ensureSnapshotLoaded();
  if (snapIndex) {
    const snapHit = lookupInIndex(snapIndex, providerId, candidates);
    if (snapHit) {
      const parsed = parseReasoningOptionsField(
        snapHit.reasoning_options,
        snapHit.reasoning,
        'snapshot',
        providerId,
      );
      if (parsed) return parsed;
    }
  }

  // Step 4: Safe fallback
  return {
    supported: false,
    mode: 'none',
    levels: [],
    default: null,
    source: 'unknown',
  };
}

// Per-model reasoning overrides persistence
interface OverridesFileSchema {
  version: number;
  overrides: Record<string, ReasoningOverrideEntry>;
}

export function loadReasoningOverrides(filePath = getOverridesPath()): Record<string, ReasoningOverrideEntry> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<OverridesFileSchema>;
    if (parsed && typeof parsed === 'object' && parsed.overrides && typeof parsed.overrides === 'object') {
      return { ...parsed.overrides };
    }
  } catch {
    // ignore corrupt overrides file
  }
  return {};
}

export function getReasoningOverride(
  modelId: string,
  filePath = getOverridesPath(),
): ReasoningOverrideEntry | undefined {
  const overrides = loadReasoningOverrides(filePath);
  return overrides[modelId] ?? overrides[modelId.toLowerCase()];
}

export function saveReasoningOverride(
  modelId: string,
  entry: Omit<ReasoningOverrideEntry, 'updatedAt'> & { updatedAt?: string },
  filePath = getOverridesPath(),
): Record<string, ReasoningOverrideEntry> {
  const key = modelId.trim();
  if (!key) {
    throw new Error('modelId is required for reasoning override');
  }
  const overrides = loadReasoningOverrides(filePath);
  if (entry.mode === 'auto') {
    delete overrides[key];
    delete overrides[key.toLowerCase()];
  } else {
    overrides[key] = {
      mode: entry.mode,
      ...(entry.levels && entry.levels.length > 0 ? { levels: normalizeEffortList(entry.levels) } : {}),
      updatedAt: entry.updatedAt ?? new Date().toISOString(),
    };
  }

  if (!overridesPathOverride && filePath === DEFAULT_OVERRIDES_PATH) {
    ensureRootDir();
  }
  const payload: OverridesFileSchema = {
    version: 1,
    overrides,
  };
  atomicWriteFile(filePath, JSON.stringify(payload, null, 2));
  return overrides;
}
